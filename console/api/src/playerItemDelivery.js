// The one entry point that delivers an item to a player for the Care Package and for the add-on item grant.
//
// It owns three things:
//   1. The capacity policy. The caller must name it, from what the caller knows (is the player's actor id known, is the database
//      known, is this mock mode), never from whether a check happens to be present; there is no default. The entry point refuses
//      "lenient" without a function to check with, and a check passed with any other word.
//        "lenient"  the backpack is read before anything is announced or sent, as the live grants do (liveGrantCapacity.js): a
//                   real capacity refusal blocks, an error in reading the backpack does not. The caller passes the check.
//        "in-write" the database write decides inside its own transaction (giveItemToPlayer), so nothing is checked here. A
//                   database item is delivered "lenient" instead when game commands are pending or a welcome message is
//                   waiting (the write still checks again inside its transaction).
//        "none"     no backpack can be read (no actor id, no database, mock mode); nothing is checked.
//      What a word proves and does not: it names the policy the caller chose. "in-write" asserts nothing about what `send` does
//      (the entry point cannot see that the write checks, and in mock mode the write is skipped); "lenient" proves a check ran
//      before the send, not that the check is the shared one (src/duneDb/capacityDecision.js through liveGrantCapacity.js);
//      "none" is only as explicit as the caller's reason for it.
//   2. The order: the check, then the caller's `beforeSend` (the Care Package's welcome whisper), then the delivery. A refusal
//      stops before `beforeSend`, so a package that could not give anything does not whisper.
//   3. The items the package has already had accepted (`run.accepted`), so the next live item is checked together with them: the
//      game has not written them to the database yet. Only an item `accepted(result)` approves is counted.
//
// What it does not own: the command or the write itself (the caller builds it and passes `send`), and the capacity decision
// (src/duneDb/capacityDecision.js, liveGrantCapacity.js). grantPlayerItem in server.js, which the player routes, the add-on reward
// deliveries and the unlock routes share, is not moved here, and neither are the list route's own planning (giveItemsSet.js) and
// the player routes' strict checks: they keep their own paths on purpose. The player routes check strictly, and the rewards and
// unlocks must stay unchecked.

const POLICIES = new Set(["lenient", "in-write", "none"]);

// A delivery run: one Care Package grant. `accepted` is the live demand the game has taken so far.
export function newDeliveryRun() {
  return { accepted: [] };
}

// capacity   "lenient" | "in-write" | "none", required.
// check      lenient only: async (items) => void, called with the accepted demand and then this item's demand; it throws the
//            capacity refusal (error.capacity === true) or returns.
// demand     optional { templateId, quantity }, this item's demand; a check that reads its own grant (the add-on's) passes none.
// run        optional newDeliveryRun(); without it nothing is remembered between items.
// accepted   optional (result) => boolean, true when the delivery's answer means the game took the item.
// beforeSend optional async step after the check and before the delivery.
// send       async () => result: the delivery itself. Its answer is returned as it is.
// A refused policy is a programming error in the caller, not a failed delivery: the error says so (`deliveryPolicy`) so a caller that
// turns a failed delivery into a failed item can let this one out instead.
const policyError = (message) => Object.assign(new TypeError(message), { deliveryPolicy: true });

export async function deliverPlayerItem({ capacity, check = null, demand, run = null, accepted = null, beforeSend = null, send }) {
  if (!POLICIES.has(capacity)) throw policyError(`capacity must be "lenient", "in-write" or "none", not ${JSON.stringify(capacity)}.`);
  if (typeof send !== "function") throw policyError("send must be a function.");
  if (capacity === "lenient") {
    if (typeof check !== "function") throw policyError('capacity "lenient" needs a check.');
    await check(demand ? [...(run?.accepted || []), demand] : [...(run?.accepted || [])]);
  } else if (check) {
    throw policyError(`capacity "${capacity}" takes no check.`);
  }
  if (beforeSend) await beforeSend();
  const result = await send();
  if (run && accepted && demand && accepted(result)) run.accepted.push(demand);
  return result;
}
