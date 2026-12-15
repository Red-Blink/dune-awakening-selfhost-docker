// Behavioural tests for the Give Multiple Items set.
// The set is all-or-nothing for every refusal that can be known before the first write. These tests RUN the set
// logic with a spy in place of the grant and prove that a refusal at any position grants nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { planPlayerItemGrant, runGiveItemsSet } from "../src/giveItemsSet.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ctx = { repoRoot, mockMode: false };
const OFFLINE = { online: false, actorId: 7001, actionId: "7001" };
const ONLINE = { online: true, actorId: 7001, actionId: "7001" };
const HANNIVAR = ["ExplorationSuit_Choam_06_Unique_Mask", "ExplorationSuit_Choam_06_Unique_Gloves", "ExplorationSuit_Choam_06_Unique_Boots", "ExplorationSuit_Choam_06_Unique_Top"];
const FUR_FILLED_LAYER = "T6_Augment_Ch5_Armor1";
const good = (n = 0) => ({ itemId: HANNIVAR[n % 4], quantity: 1, quality: 5, augments: [FUR_FILLED_LAYER], augmentQuality: 5 });

function spyGrant() {
  const calls = [];
  const grant = async (playerId, item, target, plan) => {
    calls.push({ playerId, item, target, plan });
    return { ok: true, operation: "dbGiveItemToPlayer" };
  };
  return { calls, grant };
}

// One entry per refusal that is deterministic before any write .
const REFUSALS = [
  ["an item name the catalog cannot resolve", { itemName: "No Such Item Name", quantity: 1 }, OFFLINE, /No item found/],
  ["an ambiguous item name", { itemName: "Helm Spires", quantity: 1 }, OFFLINE, /Ambiguous item name/],
  ["a grade 0 physical schematic for an offline player", { itemId: "ChoamHeavyLasgunSchematic", quantity: 1 }, OFFLINE, /Grade 0 physical schematic/],
  ["an event cosmetic", { itemId: "Halloween2026_Radsuit_Variant", quantity: 1 }, OFFLINE, /Event cosmetics/],
  ["a graded item with no actor id", { itemId: HANNIVAR[0], quantity: 1, quality: 3 }, { online: false, actorId: null, actionId: "7001" }, /database actor ID/],
  ["a null item grade", { itemId: HANNIVAR[0], quantity: 1, quality: null }, OFFLINE, /Expected item grade 0-5/],
  ["an augmented item for an online player", good(0), ONLINE, /offline/i],
  ["an out-of-range augment grade", { ...good(0), augmentQuality: 0 }, OFFLINE, /augment grade 1-5/],
  // The write refuses these too; the plan has to find them first or earlier items of the set would already be granted.
  ["a quantity of zero", { ...good(0), quantity: 0 }, OFFLINE, /quantity/i],
  ["a fractional quantity", { ...good(0), quantity: 1.5 }, OFFLINE, /quantity/i],
  ["a quantity that is not a number", { ...good(0), quantity: "abc" }, OFFLINE, /quantity/i],
  ["a quantity above one million", { ...good(0), quantity: 2000000 }, OFFLINE, /quantity/i],
  ["an item id with a space", { itemId: "Scrap Metal", quantity: 1 }, OFFLINE, /item id/i]
];

test("planPlayerItemGrant refuses each deterministic refusal before any write", () => {
  for (const [label, item, target, message] of REFUSALS) {
    assert.throws(() => planPlayerItemGrant(ctx, "7001", item, target), message, label);
  }
});

test("planPlayerItemGrant accepts a ranked schematic, an online grade 0 schematic and an augmented offline item", () => {
  assert.equal(planPlayerItemGrant(ctx, "7001", { itemId: "ChoamHeavyLasgunSchematic", quantity: 1, quality: 3 }, OFFLINE).usesDatabaseGrant, true);
  assert.equal(planPlayerItemGrant(ctx, "7001", { itemId: "ChoamHeavyLasgunSchematic", quantity: 1 }, ONLINE).usesDatabaseGrant, false);
  assert.equal(planPlayerItemGrant(ctx, "7001", good(1), OFFLINE).usesDatabaseGrant, true);
});

test("a refusal at any position of the set grants nothing and names the item", async () => {
  for (const [label, refused, target, message] of REFUSALS) {
    for (const position of [0, 2, 3]) {
      const items = [good(0), good(1), good(2), good(3)];
      items[position] = refused;
      const { calls, grant } = spyGrant();
      const outcome = await runGiveItemsSet({ ctx, playerId: "7001", items, target, grant });
      assert.equal(calls.length, 0, `${label} at ${position}: nothing may be granted`);
      assert.equal(outcome.status, 400, label);
      assert.equal(outcome.body.ok, false, label);
      assert.deepEqual(outcome.body.results, [], label);
      // A target that cannot take the valid items either (online, or no actor id) refuses at the first of them, whatever the position of the refused one.
      const sharedTarget = target === OFFLINE;
      if (sharedTarget) assert.equal(outcome.body.failedIndex, position, `${label} at ${position}`);
      assert.match(outcome.body.error, /Nothing was granted\./, label);
      if (sharedTarget) {
        assert.match(outcome.body.error, new RegExp(`^Item ${position + 1} `), label);
        assert.match(outcome.body.error, message, label);
      }
    }
  }
});

test("a set of valid items is granted in order, one grant each, and answers 200", async () => {
  const items = [good(0), good(1), good(2), good(3)];
  const { calls, grant } = spyGrant();
  const outcome = await runGiveItemsSet({ ctx, playerId: "7001", items, target: OFFLINE, grant });
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map((call) => call.item.itemId), HANNIVAR);
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.ok, true);
  assert.equal(outcome.body.results.length, 4);
  assert.ok(calls.every((call) => call.plan && call.plan.usesDatabaseGrant === true), "the grant receives the plan it was checked against");
});

test("a refusal that can only be known at write time still answers 207 with the earlier items granted (the stated limit)", async () => {
  const items = [good(0), good(1), good(2)];
  const calls = [];
  const grant = async (playerId, item) => {
    calls.push(item.itemId);
    if (calls.length === 2) throw new Error("Inventory is full");
    return { ok: true };
  };
  const outcome = await runGiveItemsSet({ ctx, playerId: "7001", items, target: OFFLINE, grant });
  assert.equal(outcome.status, 207);
  assert.equal(outcome.body.ok, false);
  assert.deepEqual(outcome.body.results.map((entry) => entry.ok), [true, false, true]);
  assert.match(outcome.body.results[1].error, /Inventory is full/);
});

test("an augment that does not fit its item refuses the whole set before any grant", async () => {
  const items = [good(0), { itemId: HANNIVAR[1], quantity: 1, quality: 5, augments: ["NotARealAugment"], augmentQuality: 5 }, good(2)];
  const { calls, grant } = spyGrant();
  const outcome = await runGiveItemsSet({ ctx, playerId: "7001", items, target: OFFLINE, grant });
  assert.equal(calls.length, 0);
  assert.equal(outcome.status, 400);
  assert.equal(outcome.body.failedIndex, 1);
});
