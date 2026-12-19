import test from "node:test";
import assert from "node:assert/strict";
import { createListedMarketUnitPrice, createListedPriceFactor } from "../src/addonSeedJob.js";

const row = (templateId, price, extra = {}) => ({ templateId, price, qualityLevel: 0, kind: "equippable", categoryMask: 0x05000000, ...extra });
const schematic = row("T6_Augment_Grip1_Schematic", 2400000, { kind: "schematic" });
const plan = { sourceMultiplier: 5, rows: [row("AluminiumBar", 1200), schematic, row("T6_Augment_Grip1", 23500000), row("T6_Augment_Lone1", 20000000)] };

test("the price factor reproduces the reseed price for every row it covers", () => {
  const schedules = [
    { priceMultiplier: 5 },
    { priceMultiplier: 4, augmentPricing: "original", augmentMultiplier: 3 },
    { priceMultiplier: 8, augmentPricing: "discounted", augmentMultiplier: 1.5, rankedWeaponMultiplier: 2 }
  ];
  const ranked = row("Rifle", 50000, { qualityLevel: 2, categoryMask: 0x01000000 });
  for (const schedule of schedules) {
    const unitPrice = createListedMarketUnitPrice(plan, schedule);
    const factorOf = createListedPriceFactor(plan, schedule);
    for (const entry of [...plan.rows, ranked]) {
      const factor = factorOf(entry);
      if (factor === null) continue;
      // unitPrice rounds to at most 1% steps.
      assert.ok(Math.abs(entry.price * factor / unitPrice(entry) - 1) < 0.01, `${entry.templateId} at ${JSON.stringify(schedule)}`);
    }
  }
});

test("a discounted augment priced from its schematic has no factor of its own", () => {
  const discounted = createListedPriceFactor(plan, { priceMultiplier: 5, augmentPricing: "discounted" });
  assert.equal(discounted(plan.rows[2]), null);
  assert.notEqual(discounted(plan.rows[3]), null, "without a schematic the own price still counts");
  assert.notEqual(createListedPriceFactor(plan, { priceMultiplier: 5, augmentPricing: "original" })(plan.rows[2]), null);
});
