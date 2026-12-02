import { describe, expect, it } from "vitest";
import { augmentItemKind, augmentLimitForItem, filterAugmentsForItem, itemCanUseAugments } from "./augmentEligibility";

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


const augment = { id: "T6_Augment_Lmg1", name: "Vulcan GAU-92 Expander" };

// Two Filmic Archive customization variants lost the word "armor" from their
// names in the 1.6.0 release ("Sardaukar Velites Armor" is now "Sardaukar
// Velites Corslet", "Aegis of an Unwalked Path Armor" is now "Aegis of an
// Unwalked Path"). The clothing check reads the id and the name, so this pins
// what the rename changes: nothing that matters, because neither variant is a
// wearable with augment slots.
describe("augment eligibility after the 1.6.0 renames", () => {
  const sardaukar = { id: "MTX_Sard_Scout_SetVariant", name: "Sardaukar Velites Corslet", category: "customizations", source: "Customizations" };
  const aegis = { id: "MTX_Fremen_FedaykinArmor_SetVariant", name: "Aegis of an Unwalked Path", category: "customizations", source: "Customizations" };

  it("offers no augments for the customization variants, old name or new", () => {
    for (const item of [sardaukar, aegis, { ...sardaukar, name: "Sardaukar Velites Armor" }, { ...aegis, name: "Aegis of an Unwalked Path Armor" }]) {
      expect(itemCanUseAugments(item), item.name).toBe(false);
      expect(filterAugmentsForItem(item, [augment]), item.name).toEqual([]);
    }
  });

  it("classifies the id-bearing variant the same way as before and the other one as plain customization", () => {
    expect(augmentItemKind(aegis)).toBe("clothing");
    expect(augmentItemKind(sardaukar)).toBe("other");
  });

  it("still treats the renamed stillsuit pieces as clothing", () => {
    const boots = { id: "ExplorationSuit_Choam_06_Boots", name: "Insulated Stillsuit Boots", category: "clothing", source: "Clothing" };
    expect(augmentItemKind(boots)).toBe("clothing");
  });
});
