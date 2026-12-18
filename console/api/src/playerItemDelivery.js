// The one entry point that delivers an item to a player for the Care Package and for the add-on item grant.
//
// It owns three things:
//   1. The capacity policy. The caller must name it; there is no default, so a new caller cannot get a check or skip one by
//      accident.
//        "lenient"  the backpack is read before anything is announced or sent, as the live grants do (liveGrantCapacity.js): a
//                   real capacity refusal blocks, an error in reading the backpack does not. The caller passes the check.
//        "in-write" the database write decides inside its own transaction (giveItemToPlayer), so nothing is checked here.
//        "none"     no backpack is known (no actor id, nothing to read); nothing is checked.
//   2. The order: the check, then the caller's `beforeSend` (the Care Package's welcome whisper), then the delivery. A refusal
//      stops before `beforeSend`, so a package that could not give anything does not whisper.
//   3. The items the package has already had accepted (`run.accepted`), so the next live item is checked together with them: the
//      game has not written them to the database yet. Only an item `accepted(result)` approves is counted.
//
// What it does not own: the command or the write itself (the caller builds it and passes `send`), and the capacity decision
// (capacityDecision.js, liveGrantCapacity.js). grantPlayerItem in server.js, which the player routes, the add-on reward
// deliveries and the unlock routes share, is not moved here: the routes make their own strict checks and the rewards and
// unlocks must stay unchecked.

const POLICIES = new Set(["lenient", "in-write", "none"]);

// A delivery run: one Care Package grant. `accepted` is the live demand the game has taken so far.
export function newDeliveryRun() {
  return { accepted: [] };
}

// capacity   "lenient" | "in-write" | "none", required.
// check      lenient only: async (items) => void, called with the accepted demand and then this item's demand; it throws the
//            capacity refusal (error.capacity === true) or returns.
// demand     { templateId, quantity }.
// run        optional newDeliveryRun(); without it nothing is remembered between items.
// accepted   optional (result) => boolean, true when the delivery's answer means the game took the item.
// beforeSend optional async step after the check and before the delivery.
// send       async () => result: the delivery itself. Its answer is returned as it is.
export async function deliverPlayerItem({ capacity, check = null, demand, run = null, accepted = null, beforeSend = null, send }) {
  if (!POLICIES.has(capacity)) throw new TypeError(`capacity must be "lenient", "in-write" or "none", not ${JSON.stringify(capacity)}.`);
  if (typeof send !== "function") throw new TypeError("send must be a function.");
  if (capacity === "lenient") {
    if (typeof check !== "function") throw new TypeError('capacity "lenient" needs a check.');
    await check([...(run?.accepted || []), demand]);
  } else if (check) {
    throw new TypeError(`capacity "${capacity}" takes no check.`);
  }
  if (beforeSend) await beforeSend();
  const result = await send();
  if (run && accepted && accepted(result)) run.accepted.push(demand);
  return result;
}
