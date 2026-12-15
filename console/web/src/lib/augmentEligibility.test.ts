import { describe, expect, it } from "vitest";
import catalog from "../../../../runtime/data/augment-compatibility.json";
import adminItems from "../../../../runtime/data/admin-items.json";
import {
  augmentEffectSummary,
  augmentItemKind,
  augmentLimitForItem,
  augmentMinQuality,
  augmentOptionEffects,
  augmentUnavailableReason,
  filterAugmentsForItem,
  itemCanUseAugments
} from "./augmentEligibility";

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

  it.each(["HoltzmanShieldActiveDrain4", "PowerPack4", "PowerPack_Unique_Regen_05", "PowerPack_Unique_PoisRadMitigation_06", "BuggyGenerator_PolarCap_6", "BuggyGenerator_PolarCap_6_Unique_Schematic"])(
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

describe("Blood and Ice augment effects and minimum quality", () => {
  it("gives every shield, power pack and vehicle augment an effect text", () => {
    for (const augment of augments) {
      expect(augmentEffectSummary(augment.id, 5), augment.id).not.toBe("");
    }
  });

  it("carries the game's MinQualityLevel and never shows a grade below it", () => {
    expect(augmentMinQuality("T6_Augment_Shield3")).toBe(3);
    expect(augmentMinQuality("T6_Augment_Lmg1")).toBe(1);
    expect(augmentMinQuality("NotAnAugment")).toBe(1);
    expect(augmentEffectSummary("T6_Augment_Shield3", 1)).toBe(augmentEffectSummary("T6_Augment_Shield3", 3));
    expect(augmentEffectSummary("T6_Augment_Shield3", 5)).not.toBe(augmentEffectSummary("T6_Augment_Shield3", 3));
  });

  it("reads shield drain and refresh time in the right direction", () => {
    const [drain, refresh] = augmentOptionEffects("T6_Augment_Shield3", 5);
    expect(drain.tone).toBe("positive");
    expect(refresh.label).toBe("Shield Refresh Time");
    expect(refresh.value).toBe("+50%");
    expect(refresh.tone).toBe("negative");
  });
});

describe("Blood and Ice unique gear coverage", () => {
  const all = [{ id: "T6_Augment_Ch5_Scattergun1", name: "Scattergun augment" }, { id: "T6_Augment_Armor1", name: "Armor augment" }];

  it.each(["B1C4_Unique_Dirk1", "B1C6_Unique_Sword1", "B1C4_Unique_Scattergun1"])("treats %s as an augmentable weapon", (templateId) => {
    expect(itemCanUseAugments({ templateId, category: "weapons" })).toBe(true);
  });

  it.each(["B1C4_Unique_Dirk2_Schematic", "B1C4_Unique_Sword2_Schematic"])("keeps the schematic %s closed", (templateId) => {
    expect(itemCanUseAugments({ templateId, category: "schematics" })).toBe(false);
  });

  it("offers the scattergun augment on light and heavy Blood and Ice shotguns", () => {
    for (const templateId of ["B1C4_Unique_Scattergun1", "B1C4_Unique_Shotgun1"]) {
      expect(filterAugmentsForItem({ templateId, category: "weapons" }, all).map((a) => a.id), templateId).toContain("T6_Augment_Ch5_Scattergun1");
    }
  });
});

// Issue #436: the API grant check reads the same itemAliases table (console/api/test/augmentAliasParity.test.js walks
// it too). Every alias row must give the picker exactly the augments whose tags match, so a row one layer cannot
// resolve fails in that layer's test.
describe("item alias coverage", () => {
  const augmentCatalog = catalog as unknown as { augments: Record<string, { name: string; tags?: string[] }>; itemAliases: Record<string, string[]> };
  const everyAugment = Object.entries(augmentCatalog.augments).map(([id, entry]) => ({ id, name: entry.name }));
  const matches = (itemTags: string[], augmentTags: string[]) => augmentTags.some((tag) => itemTags.some((itemTag) => itemTag === tag || itemTag.startsWith(`${tag}.`)));

  it("walks a populated alias table", () => {
    expect(Object.keys(augmentCatalog.itemAliases).length).toBeGreaterThan(100);
  });

  it("offers every alias item exactly the augments that match its tags", () => {
    const problems: string[] = [];
    for (const [templateId, itemTags] of Object.entries(augmentCatalog.itemAliases)) {
      const expected = itemTags.length === 0 ? [] : everyAugment.filter((a) => matches(itemTags, augmentCatalog.augments[a.id].tags || [])).map((a) => a.id);
      const item = { templateId };
      const offered = filterAugmentsForItem(item, everyAugment).map((a) => a.id);
      const kind = augmentItemKind(item);
      if (kind === "schematic") {
        if (offered.length > 0) problems.push(`${templateId} is a schematic but is offered augments`);
        continue;
      }
      if (JSON.stringify(offered) !== JSON.stringify(expected)) problems.push(`${templateId}: offered ${offered.length}, expected ${expected.length}`);
      if (itemCanUseAugments(item) !== (expected.length > 0)) problems.push(`${templateId}: itemCanUseAugments disagrees with its tags`);
    }
    expect(problems).toEqual([]);
  });
});

// When the picker offers nothing for a weapon or garment, say why, so an operator is not left guessing whether the
// item is unsupported or simply missing from the compatibility data. Nothing is said for any other kind of item.
describe("augmentUnavailableReason", () => {
  it("is empty for the four alias-only Hannivar pieces, which the picker does offer augments for", () => {
    for (const piece of ["Mask", "Gloves", "Boots", "Top"]) {
      expect(augmentUnavailableReason({ templateId: `ExplorationSuit_Choam_06_Unique_${piece}`, category: "clothing", source: "Clothing" }), piece).toBe("");
    }
  });

  it("says when a garment or weapon from the catalog has no augment compatibility data", () => {
    const garment = { templateId: "Stillsuit_Choam_Unique_Dashed06_Top", name: "Dashed Stillsuit Top", category: "clothing", source: "Clothing" };
    expect(itemCanUseAugments(garment)).toBe(false);
    expect(augmentUnavailableReason(garment)).toMatch(/not in the augment compatibility data/i);
  });

  it("says nothing for items that are not garments or weapons, even when their names look like gear", () => {
    const rows = [
      { templateId: "T6_Augment_Acuracy1", name: "Precision Barrel Adjuster", category: "weapons", source: "Augments" },
      { templateId: "SpiceSand", name: "Spice Sand", category: "resources", source: "Resources" },
      { templateId: "Chest", name: "Chest", category: "buildings", source: "BuildingSets" },
      { templateId: "B1C4_Unique_Dirk2_Schematic", name: "Dirk Schematic", category: "schematics", source: "Schematics" }
    ];
    for (const row of rows) expect(augmentUnavailableReason(row), row.templateId).toBe("");
  });

  it("only speaks for catalog rows of the Weapons and Clothing sources that really have no data", () => {
    const rows = adminItems as unknown as { id: string; name: string; category: string; source: string }[];
    expect(rows.length).toBeGreaterThan(1000);
    const problems: string[] = [];
    for (const row of rows) {
      const item = { templateId: row.id, name: row.name, category: row.category, source: row.source };
      const reason = augmentUnavailableReason(item);
      const gear = ["weapons", "clothing"].includes(String(row.source).toLowerCase());
      const kind = augmentItemKind(item);
      const expected = gear && (kind === "clothing" || kind === "weapon") && !itemCanUseAugments(item);
      if (Boolean(reason) !== expected) problems.push(`${row.id} (${row.category}|${row.source}): reason "${reason}", expected ${expected}`);
    }
    expect(problems).toEqual([]);
    expect(rows.filter((row) => !["weapons", "clothing"].includes(String(row.source).toLowerCase())).some((row) => augmentUnavailableReason({ templateId: row.id, name: row.name, category: row.category, source: row.source }))).toBe(false);
  });
});
