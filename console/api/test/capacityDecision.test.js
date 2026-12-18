import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_STACK_ROWS_PER_OPERATION,
  decideBackpackGrant,
  effectiveBackpackLimits,
  planStackRows,
  quantityThatFitsByVolume
} from "../src/duneDb/capacityDecision.js";

// The shared backpack capacity decision: pure numbers in, one stack plan per item or a refusal that carries the numbers out.
// The routes that use it are tested against real PostgreSQL (giveCareAddonCapacity.integration.test.js and
// playerBackpackCapacity.integration.test.js).

test("backpack limits: a stored 0, negative or missing limit is not enforced", () => {
  const none = { maxSlots: 0, maxVolume: 0, slotsEnforced: false, volumeEnforced: false };
  assert.deepEqual(effectiveBackpackLimits({ max_item_count: 0, max_item_volume: 0 }), none);
  assert.deepEqual(effectiveBackpackLimits({ max_item_count: -1, max_item_volume: -5 }), none);
  assert.deepEqual(effectiveBackpackLimits(undefined), none);
  assert.deepEqual(effectiveBackpackLimits({ max_item_count: 60, max_item_volume: 350 }), {
    maxSlots: 60, maxVolume: 350, slotsEnforced: true, volumeEnforced: true
  });
});

test("backpack: a grant that fits returns one plan per item", () => {
  const plans = decideBackpackGrant({
    limits: { maxSlots: 40, maxVolume: 225 }, usedSlots: 2, usedVolume: 30,
    items: [{ templateId: "ScrapMetal", quantity: 1200, stackSize: 500, unitVolume: 0.15 }]
  });
  assert.equal(plans.length, 1);
  assert.deepEqual(plans[0].stacks, [500, 500, 200]);
});

test("backpack: too few slots refuses with the slots it needs, the free slots and the used slots", () => {
  assert.throws(
    () => decideBackpackGrant({
      limits: { maxSlots: 4, maxVolume: 0 }, usedSlots: 2, usedVolume: 0,
      items: [{ templateId: "ScrapMetal", quantity: 1200, stackSize: 500, unitVolume: 0.15 }]
    }),
    /^Error: Not enough free backpack slots for ScrapMetal: it needs 3 slots and 2 are free \(2 of 4 used\)\.$/
  );
  assert.throws(
    () => decideBackpackGrant({
      limits: { maxSlots: 2, maxVolume: 0 }, usedSlots: 2, usedVolume: 0,
      items: [{ templateId: "ScrapMetal", quantity: 5, stackSize: 500, unitVolume: 0 }]
    }),
    /^Error: Not enough free backpack slots for ScrapMetal: it needs 1 slot and 0 are free \(2 of 2 used\)\.$/
  );
});

test("backpack: too little volume refuses with the volume it needs, the free volume and the used volume", () => {
  assert.throws(
    () => decideBackpackGrant({
      limits: { maxSlots: 40, maxVolume: 40 }, usedSlots: 2, usedVolume: 30,
      items: [{ templateId: "ScrapMetal", quantity: 100, stackSize: 500, unitVolume: 0.15 }]
    }),
    /^Error: Not enough backpack volume for ScrapMetal: it needs 15 and 10 is free \(30 of 40 used\)\.$/
  );
});

test("backpack: the second item sees the slots and volume the first one uses", () => {
  assert.throws(
    () => decideBackpackGrant({
      limits: { maxSlots: 3, maxVolume: 0 }, usedSlots: 1, usedVolume: 0,
      items: [
        { templateId: "ScrapMetal", quantity: 1000, stackSize: 500, unitVolume: 0 },
        { templateId: "MagnetiteOre", quantity: 10, stackSize: 500, unitVolume: 0 }
      ]
    }),
    /^Error: Not enough free backpack slots for MagnetiteOre: it needs 1 slot and 0 are free \(3 of 3 used\)\.$/
  );
  assert.throws(
    () => decideBackpackGrant({
      limits: { maxSlots: 0, maxVolume: 40 }, usedSlots: 0, usedVolume: 30,
      items: [
        { templateId: "ScrapMetal", quantity: 40, stackSize: 500, unitVolume: 0.15 },
        { templateId: "MagnetiteOre", quantity: 40, stackSize: 500, unitVolume: 0.15 }
      ]
    }),
    /^Error: Not enough backpack volume for MagnetiteOre: /
  );
});

test("backpack: a limit stored as 0 is not enforced, so a large grant passes", () => {
  const plans = decideBackpackGrant({
    limits: { maxSlots: 0, maxVolume: 0 }, usedSlots: 500, usedVolume: 9999,
    items: [{ templateId: "ScrapMetal", quantity: 5000, stackSize: 500, unitVolume: 0.15 }]
  });
  assert.equal(plans[0].stacks.length, 10);
});

test("backpack refusals are marked as capacity refusals, so a live grant can tell them from a read error", () => {
  const refusals = [
    () => decideBackpackGrant({ limits: { maxSlots: 2, maxVolume: 0 }, usedSlots: 2, usedVolume: 0, items: [{ templateId: "ScrapMetal", quantity: 5, stackSize: 500, unitVolume: 0 }] }),
    () => decideBackpackGrant({ limits: { maxSlots: 0, maxVolume: 40 }, usedSlots: 0, usedVolume: 40, items: [{ templateId: "ScrapMetal", quantity: 5, stackSize: 500, unitVolume: 0.15 }] }),
    () => decideBackpackGrant({ limits: { maxSlots: 0, maxVolume: 0 }, usedSlots: 0, usedVolume: 0, items: [{ templateId: "Spice", quantity: 5000, stackSize: 1, unitVolume: 0 }] })
  ];
  for (const refuse of refusals) assert.throws(refuse, (error) => error.capacity === true);
});

test("backpack: a grant over the per-operation row cap is refused with the stack limit text", () => {
  assert.equal(MAX_STACK_ROWS_PER_OPERATION, 1000);
  assert.throws(
    () => decideBackpackGrant({
      limits: { maxSlots: 0, maxVolume: 0 }, usedSlots: 0, usedVolume: 0,
      items: [{ templateId: "Spice", quantity: 5000, stackSize: 1, unitVolume: 0 }]
    }),
    /^Error: This grant exceeds the 1000 stack limit\. Try a smaller quantity\.$/
  );
});

test("backpack: the last unit that fits by volume is accepted, the next is refused", () => {
  const items = (quantity) => [{ templateId: "ScrapMetal", quantity, stackSize: 500, unitVolume: 0.15 }];
  const limits = { maxSlots: 0, maxVolume: 40 };
  assert.equal(decideBackpackGrant({ limits, usedSlots: 0, usedVolume: 30, items: items(66) }).length, 1);
  assert.throws(() => decideBackpackGrant({ limits, usedSlots: 0, usedVolume: 30, items: items(67) }), /^Error: Not enough backpack volume for ScrapMetal: /);
});

test("an item with no catalogued stack size is one row of the whole quantity", () => {
  const [plan] = decideBackpackGrant({ limits: { maxSlots: 5, maxVolume: 0 }, usedSlots: 0, usedVolume: 0, items: [{ templateId: "Odd", quantity: 7, stackSize: 0, unitVolume: 0 }] });
  assert.deepEqual(plan.stacks, [7]);
});

test("the stack and volume arithmetic moved here keeps its behaviour", () => {
  assert.deepEqual(planStackRows(1200, 500, Infinity).stacks, [500, 500, 200]);
  assert.deepEqual(planStackRows(1200, 500, 2), { stacks: [500, 500], total: 1000, clamped: true, clampReason: "slots" });
  assert.equal(planStackRows(5000, 1, Infinity).clampReason, "stack-rows");
  assert.deepEqual(planStackRows(9, 0, 3), { stacks: [9], total: 9, clamped: false, clampReason: null });
  assert.equal(quantityThatFitsByVolume(40, 30, 0.15), 66);
  assert.equal(quantityThatFitsByVolume(10, 20, 0.15), 0);
  assert.equal(quantityThatFitsByVolume(10, 0, 0), Number.MAX_SAFE_INTEGER);
});
