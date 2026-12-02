import { describe, expect, it } from "vitest";
import { augmentLimitForItem, filterAugmentsForItem, itemCanUseAugments } from "./augmentEligibility";

const augments = [
  { id: "T6_Augment_Shield1", name: "Field Reinforcement Module" },
  { id: "T6_Augment_Powerpack1", name: "Rapid-Cycle Regulator" },
  { id: "T6_Augment_Vehicle_Armor1", name: "Hardcase Plating" },
  { id: "T6_Augment_Vehicle_AirHandling1", name: "Slipstream Handling Kit" }
];

describe("Blood and Ice augment slots", () => {
  it.each([
    ["HoltzmanShieldActiveDrain_Unique_01", 1, [0]],
    ["PowerPack_Unique_Regen_06", 1, [1]],
    ["BuggyGenerator_PolarCap_6_Unique", 2, [2]],
    ["OrnithopterLightGenerator_PolarCap_6_Unique", 2, [2, 3]]
  ] as const)("filters augments for %s", (templateId, slots, allowed) => {
    const item = { templateId };
    expect(itemCanUseAugments(item)).toBe(true);
    expect(augmentLimitForItem(item)).toBe(slots);
    expect(filterAugmentsForItem(item, augments)).toEqual(allowed.map((index) => augments[index]));
  });

  it.each(["HoltzmanShieldActiveDrain4", "PowerPack4", "PowerPack_Unique_Regen_05", "BuggyGenerator_PolarCap_6", "BuggyGenerator_PolarCap_6_Unique_Schematic"])(
    "does not enable slots on %s", (templateId) => {
      expect(itemCanUseAugments({ templateId })).toBe(false);
      expect(filterAugmentsForItem({ templateId }, augments)).toEqual([]);
    }
  );
});
