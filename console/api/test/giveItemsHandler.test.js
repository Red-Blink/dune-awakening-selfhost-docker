// Runs the give-items route handler with stubbed dependencies and a spy grant. Asserts the arguments the handler passes, that a refused set grants nothing, the 400 body, the audit
// line, the admin-history row, and that the player's online state is read again before the grants.
import test from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { handleGiveItems } from "../src/giveItemsSet.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const HANNIVAR = ["ExplorationSuit_Choam_06_Unique_Mask", "ExplorationSuit_Choam_06_Unique_Gloves", "ExplorationSuit_Choam_06_Unique_Boots", "ExplorationSuit_Choam_06_Unique_Top"];
const good = (n) => ({ itemId: HANNIVAR[n], quantity: 1, quality: 5, augments: ["T6_Augment_Ch5_Armor1"], augmentQuality: 5 });
const targetOf = (online) => ({ online, actorId: 7001, actionId: "7001" });

function rig({ body, onlineAnswers = [false], rateLimited = false, rereadThrows = false, rereadError = null, actorIds = [] }) {
  const calls = { grants: [], json: [], audit: [], history: [], tasks: [], resolve: [] };
  let resolveCount = 0;
  const deps = {
    readJson: async () => body,
    applyMutationRateLimit: () => !rateLimited,
    resolvePlayerGrantTarget: async (playerId) => {
      calls.resolve.push(playerId);
      if ((rereadThrows || rereadError) && calls.resolve.length === 2) throw rereadError || new Error("database unavailable");
      const online = onlineAnswers[Math.min(resolveCount, onlineAnswers.length - 1)];
      resolveCount += 1;
      const target = targetOf(online);
      const actorId = actorIds[resolveCount - 1];
      return actorId === undefined ? target : { ...target, actorId };
    },
    task: (req, res, kind, name, payload) => { calls.tasks.push({ kind, name, payload }); return "task"; },
    json: (res, status, payload) => { calls.json.push({ status, payload }); return "json"; },
    audit: (name, data) => calls.audit.push({ name, data }),
    recordAdminHistory: (entry) => calls.history.push(entry),
    redact: (message) => message,
    grantContext: { repoRoot, mockMode: false },
    grant: async (playerId, item, target, plan) => { calls.grants.push({ playerId, item, target, plan }); return { ok: true }; }
  };
  return { deps, calls };
}
const run = (rigged) => handleGiveItems(rigged.deps, {}, {}, "/api/players/7001/give-items");

test("a refused set answers 400 with the item named, grants nothing, audits the refusal and records a failed history row", async () => {
  const items = [good(0), good(1), { itemName: "No Such Item Name", quantity: 1 }, good(3)];
  const rigged = rig({ body: { items, historyScope: "admin-tools", historyFriendly: "Grant Items" } });
  await run(rigged);
  assert.equal(rigged.calls.grants.length, 0);
  assert.equal(rigged.calls.json.length, 1);
  const { status, payload } = rigged.calls.json[0];
  assert.equal(status, 400);
  assert.equal(payload.ok, false);
  assert.equal(payload.failedIndex, 2);
  assert.deepEqual(payload.results, []);
  assert.match(payload.error, /^Item 3 .*Nothing was granted\.$/);
  assert.equal(rigged.calls.audit.length, 1);
  assert.equal(rigged.calls.audit[0].name, "players.give-items");
  assert.equal(rigged.calls.audit[0].data.ok, false);
  assert.equal(rigged.calls.audit[0].data.count, 4);
  assert.equal(rigged.calls.history.length, 1);
  assert.equal(rigged.calls.history[0].result, "failed");
  assert.equal(rigged.calls.history[0].path, "players.give-items");
  assert.match(rigged.calls.history[0].message, /Grant Items for 7001 was refused before anything was granted/);
});

test("a refused set records no history row unless the request came from Admin Tools", async () => {
  const rigged = rig({ body: { items: [good(0), { itemName: "No Such Item Name", quantity: 1 }] } });
  await run(rigged);
  assert.equal(rigged.calls.history.length, 0);
  assert.equal(rigged.calls.json[0].status, 400);
});

test("a good set resolves the target from the decoded player id, grants each item with that target and its plan, and answers 200", async () => {
  const rigged = rig({ body: { items: [good(0), good(1), good(2), good(3)], historyScope: "admin-tools" } });
  await run(rigged);
  assert.deepEqual(rigged.calls.resolve.slice(0, 1), ["7001"]);
  assert.equal(rigged.calls.grants.length, 4);
  assert.deepEqual(rigged.calls.grants.map((g) => g.item.itemId), HANNIVAR);
  assert.ok(rigged.calls.grants.every((g) => g.playerId === "7001" && g.target.actorId === 7001 && g.target.online === false && g.plan.usesDatabaseGrant === true));
  assert.equal(rigged.calls.json[0].status, 200);
  assert.equal(rigged.calls.json[0].payload.ok, true);
  assert.equal(rigged.calls.json[0].payload.results.length, 4);
  assert.equal(rigged.calls.audit[0].data.ok, true);
  assert.equal(rigged.calls.history[0].result, "published");
});

test("a request without an items array goes to the single-item task, and a set outside 1 to 25 items is refused", async () => {
  const single = rig({ body: { itemName: "Water" } });
  await run(single);
  assert.equal(single.calls.tasks.length, 1);
  assert.equal(single.calls.tasks[0].name, "adminGiveItems");
  assert.equal(single.calls.tasks[0].payload.playerId, "7001");
  const empty = rig({ body: { items: [] } });
  await run(empty);
  assert.equal(empty.calls.json[0].status, 400);
  assert.match(empty.calls.json[0].payload.error, /1-25 items/);
  const tooMany = rig({ body: { items: Array.from({ length: 26 }, () => good(0)) } });
  await run(tooMany);
  assert.equal(tooMany.calls.json[0].status, 400);
  assert.equal(tooMany.calls.grants.length, 0);
});

test("a rate-limited request grants and answers nothing", async () => {
  const rigged = rig({ body: { items: [good(0)] }, rateLimited: true });
  await run(rigged);
  assert.equal(rigged.calls.grants.length, 0);
  assert.equal(rigged.calls.json.length, 0);
  assert.equal(rigged.calls.resolve.length, 0);
});

// The player's online state is read again after the plan and before each database grant of an augmented item.
test("a player who came online between the plan and the first grant refuses the whole set, with nothing granted", async () => {
  const rigged = rig({ body: { items: [good(0), good(1)] }, onlineAnswers: [false, true] });
  await run(rigged);
  assert.equal(rigged.calls.grants.length, 0);
  assert.equal(rigged.calls.json[0].status, 400);
  assert.match(rigged.calls.json[0].payload.error, /offline/i);
});

test("a player who comes online during the set stops the augmented items after that point and reports them", async () => {
  // reads: initial, before the first grant, before item 1, before item 2 (now online)
  const rigged = rig({ body: { items: [good(0), good(1)] }, onlineAnswers: [false, false, false, true] });
  await run(rigged);
  assert.equal(rigged.calls.grants.length, 1);
  const { status, payload } = rigged.calls.json[0];
  assert.equal(status, 207);
  assert.deepEqual(payload.results.map((entry) => entry.ok), [true, false]);
  assert.match(payload.results[1].error, /came online/i);
});

// An error from the read after the plan must not escape the handler with no audit line.
test("a failed re-read of the player's state after the plan refuses the set, grants nothing, and leaves an audit line and a failed history row", async () => {
  const rigged = rig({ body: { items: [good(0), good(1)], historyScope: "admin-tools" }, rereadThrows: true });
  await assert.doesNotReject(() => run(rigged));
  assert.equal(rigged.calls.grants.length, 0);
  assert.equal(rigged.calls.json.length, 1);
  assert.equal(rigged.calls.json[0].status, 503);
  assert.equal(rigged.calls.json[0].payload.ok, false);
  assert.deepEqual(rigged.calls.json[0].payload.results, []);
  assert.match(rigged.calls.json[0].payload.error, /online state could not be read.*Nothing was granted/);
  assert.equal(rigged.calls.audit.length, 1);
  assert.equal(rigged.calls.audit[0].data.ok, false);
  assert.equal(rigged.calls.history.length, 1);
  assert.equal(rigged.calls.history[0].result, "failed");
});

// A read that fails because the player is gone keeps its status (404); any other read failure is a server fault (503).
test("a failed re-read keeps the error's own status, and answers 503 when it has none", async () => {
  const gone = rig({ body: { items: [good(0)] }, rereadError: Object.assign(new Error("Player not found."), { statusCode: 404 }) });
  await run(gone);
  assert.equal(gone.calls.json[0].status, 404);
  assert.equal(gone.calls.grants.length, 0);
  assert.equal(gone.calls.audit.length, 1);
  const down = rig({ body: { items: [good(0)] }, rereadThrows: true });
  await run(down);
  assert.equal(down.calls.json[0].status, 503);
  assert.equal(Object.hasOwn(down.calls.json[0].payload, "failedIndex"), false);
});

// Only an error status (400 to 599) is passed through; a success or redirect status on a failed read must not make a
// refused set look successful.
test("a failed re-read with a non-error status answers 503", async () => {
  for (const statusCode of [200, 207, 302]) {
    const rigged = rig({ body: { items: [good(0)] }, rereadError: Object.assign(new Error("odd"), { statusCode }) });
    await run(rigged);
    assert.equal(rigged.calls.json[0].status, 503, `status ${statusCode} is not passed through`);
    assert.equal(rigged.calls.grants.length, 0);
  }
});

// The per-item read compares the actor id as well: a character recreated mid-set must not receive the augmented items.
test("a character that changes actor id during the set stops the augmented items after that point and reports them", async () => {
  // reads: initial, before the first grant, before item 1 (a new actor id)
  const rigged = rig({ body: { items: [good(0)] }, onlineAnswers: [false], actorIds: [undefined, undefined, 9999] });
  await run(rigged);
  assert.equal(rigged.calls.grants.length, 0);
  const { status, payload } = rigged.calls.json[0];
  assert.equal(status, 207);
  assert.equal(payload.results[0].ok, false);
  assert.match(payload.results[0].error, /character changed/i);
});

// The audit line of a refused set says which item refused and what was asked for.
test("the audit line of a refused set carries the failed index and the requested items", async () => {
  const items = [good(0), { itemName: "No Such Item Name", quantity: 1 }];
  const rigged = rig({ body: { items } });
  await run(rigged);
  const { data } = rigged.calls.audit[0];
  assert.equal(data.failedIndex, 1);
  assert.deepEqual(data.items, [good(0).itemId, "No Such Item Name"]);
});

// A character recreated between the two reads has a new actor id: the set is planned again against it, so no item is
// written to the old actor.
test("a changed actor id after the plan re-plans the set and grants to the new actor", async () => {
  const plain = (n) => ({ itemId: HANNIVAR[n], quantity: 1, quality: 5 });
  const rigged = rig({ body: { items: [plain(0), plain(1)] }, actorIds: [7001, 7002] });
  await run(rigged);
  assert.equal(rigged.calls.json[0].status, 200);
  assert.deepEqual(rigged.calls.grants.map((grant) => grant.target.actorId), [7002, 7002]);
});
