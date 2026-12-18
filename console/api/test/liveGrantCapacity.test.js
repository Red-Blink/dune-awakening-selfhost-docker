import test from "node:test";
import assert from "node:assert/strict";
import { checkLiveGrantCapacity } from "../src/liveGrantCapacity.js";

// A live grant (the game command that puts an item in a backpack) takes the same
// capacity decision as a database grant. The check is best effort: the game can change the backpack between the check and
// the delivery, and the Console never keeps a lock open across a game command.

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
  assert.deepEqual(lines, Array(3).fill("Live grant capacity check skipped because the backpack could not be read."));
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

test("a list of items is checked as one demand, in the order given", async () => {
  const seen = [];
  const check = async (_db, actorId, items) => { seen.push({ actorId, items }); };
  await checkLiveGrantCapacity({ check, db: {}, mockMode: false, target: { actorId: "9001" }, items: [{ templateId: "A", quantity: 2 }, { templateId: "B", quantity: 3 }], templateId: "ignored", quantity: 99 });
  assert.deepEqual(seen, [{ actorId: "9001", items: [{ templateId: "A", quantity: 2 }, { templateId: "B", quantity: 3 }] }]);
});
