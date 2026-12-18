import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkLiveGrantCapacity } from "../src/liveGrantCapacity.js";

// A live grant (the game command that puts an item in a backpack) takes the same
// capacity decision as a database grant. The check is best effort: the game can change the backpack between the check and
// the delivery, and the Console never keeps a lock open across a game command.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const serverSource = readFileSync(resolve(repoRoot, "console/api/src/server.js"), "utf8");
const grantBody = () => {
  const start = serverSource.indexOf("async function grantPlayerItem(");
  assert.notEqual(start, -1);
  return serverSource.slice(start, serverSource.indexOf("\n}\n", start));
};

const spy = () => {
  const calls = [];
  return { calls, check: async (...args) => { calls.push(args); } };
};

test("a live grant asks the shared decision for the item and quantity it is about to deliver", async () => {
  const { calls, check } = spy();
  const db = { name: "db" };
  await checkLiveGrantCapacity({ check, db, mockMode: false, target: { actorId: "9001" }, templateId: "ScrapMetal", quantity: 25 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], db);
  assert.equal(calls[0][1], "9001");
  assert.deepEqual(calls[0][2], [{ templateId: "ScrapMetal", quantity: 25 }]);
  assert.equal(calls[0][3], undefined, "no lock: a live grant is written by the game, not by this transaction");
});

test("a refusal from the decision reaches the caller unchanged", async () => {
  const refusal = Object.assign(new Error("Not enough free backpack slots for ScrapMetal: it needs 1 slot and 0 are free (2 of 2 used)."), { capacity: true });
  await assert.rejects(
    () => checkLiveGrantCapacity({ check: async () => { throw refusal; }, db: {}, mockMode: false, target: { actorId: "9001" }, templateId: "ScrapMetal", quantity: 5 }),
    (error) => error === refusal
  );
});

test("an error in reading the backpack is logged and the grant goes on; only a full backpack refuses", async () => {
  const refusal = Object.assign(new Error("Not enough free backpack slots for ScrapMetal: it needs 1 slot and 0 are free (2 of 2 used)."), { capacity: true });
  const lines = [];
  const base = { db: {}, mockMode: false, target: { actorId: "9001" }, templateId: "ScrapMetal", quantity: 5, warn: (line) => lines.push(line) };
  for (const unreadable of [new Error("Player backpack was not found for the selected actor"), new Error("column \"max_item_volume\" does not exist"), new Error("connection terminated")]) {
    await checkLiveGrantCapacity({ ...base, check: async () => { throw unreadable; } });
  }
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^live grant capacity check skipped: Player backpack was not found/);
  await assert.rejects(() => checkLiveGrantCapacity({ ...base, check: async () => { throw refusal; } }), (error) => error === refusal);
  assert.equal(lines.length, 3, "a refusal is not logged as a skip");
  await checkLiveGrantCapacity({ ...base, check: async () => { throw new Error("x"); }, warn: () => { throw new Error("logger broke"); } });
});

test("mock mode and a player with no backpack actor skip the check", async () => {
  const { calls, check } = spy();
  await checkLiveGrantCapacity({ check, db: {}, mockMode: true, target: { actorId: "9001" }, templateId: "ScrapMetal", quantity: 1 });
  await checkLiveGrantCapacity({ check, db: {}, mockMode: false, target: { actorId: "" }, templateId: "ScrapMetal", quantity: 1 });
  await checkLiveGrantCapacity({ check, db: {}, mockMode: false, target: null, templateId: "ScrapMetal", quantity: 1 });
  assert.equal(calls.length, 0);
});

test("a quantity that is not a number is checked as one item, like the route's own default", async () => {
  const { calls, check } = spy();
  await checkLiveGrantCapacity({ check, db: {}, mockMode: false, target: { actorId: "9001" }, templateId: "ScrapMetal", quantity: undefined });
  assert.deepEqual(calls[0][2], [{ templateId: "ScrapMetal", quantity: 1 }]);
});

// server.js is an entrypoint, so the callers are pinned structurally (the same way giveItemsPreflightRoute.test.js does):
// every non-route caller reaches the game only through grantPlayerItem, and grantPlayerItem checks before it sends the command.
test("grantPlayerItem checks capacity in its live branch, before the game command is built or run", () => {
  const body = grantBody();
  const check = body.indexOf("checkLiveGrantCapacity(");
  const command = body.indexOf("buildDuneArgs(");
  const run = body.indexOf("runDune(");
  assert.notEqual(check, -1, "the live branch must call checkLiveGrantCapacity");
  assert.ok(command !== -1 && run !== -1 && check < command && command < run, "the check comes before the command is built and run");
  assert.ok(check > body.indexOf("if (usesDatabaseGrant)"), "the database grant keeps its own locked check inside giveItemToPlayer");
});

test("each non-route caller of the live give goes through grantPlayerItem", () => {
  // addon item reward, addon building unlock, single building unlock, bulk building unlock, customization unlock
  for (const marker of [
    "const result = await grantPlayerItem(payload.playerId, {\n      itemId: payload.itemId,",
    "const result = await grantPlayerItem(payload.playerId, { itemId: resolved.itemId, quantity: 1 }, target);",
    "const result = await grantPlayerItem(playerId, { itemId: resolved.itemId, quantity: 1 }, target);",
    "const result = await grantPlayerItem(playerId, { itemId: item.itemId, quantity: 1 }, target);"
  ]) {
    assert.ok(serverSource.includes(marker), `caller present: ${marker.slice(0, 70)}`);
  }
});

test("the single-item route keeps its own strict check before the grant (an unreadable backpack still stops it there)", () => {
  const start = serverSource.indexOf("const plan = planPlayerItemGrant(grantContext(), playerId, item, target);");
  assert.notEqual(start, -1);
  const section = serverSource.slice(start, start + 400);
  assert.match(section, /await duneDb\.checkPlayerGrantCapacity\(db, target\.actorId,/);
});

test("a list of items is checked as one demand, in the order given", async () => {
  const seen = [];
  const check = async (_db, actorId, items) => { seen.push({ actorId, items }); };
  await checkLiveGrantCapacity({ check, db: {}, mockMode: false, target: { actorId: "9001" }, items: [{ templateId: "A", quantity: 2 }, { templateId: "B", quantity: 3 }], templateId: "ignored", quantity: 99 });
  assert.deepEqual(seen, [{ actorId: "9001", items: [{ templateId: "A", quantity: 2 }, { templateId: "B", quantity: 3 }] }]);
});
