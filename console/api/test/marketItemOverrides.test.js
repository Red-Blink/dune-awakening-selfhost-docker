import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  readMarketItemOverrides,
  saveMarketItemOverrides,
  readUnsafeTemplateIds,
  readBaseMarketTemplateIds,
  readContentByTemplate,
  readMarketVendorCaps,
  readExchangeExclusionIds,
  readVendorOnlyTemplateIds,
  mergeMarketSeedPlanWithOverrides,
  mergeBuybackSeedPlanWithOverrides,
  listBotItemCatalogPickerItems
} from "../src/services/marketItemOverrides.js";
import { loadMarketSeedPlan } from "../src/addonSeedJob.js";

test("bundled plan ships vendor-only Polar Cap schematics switched off, tagged with their content pack", () => {
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const basePlan = loadMarketSeedPlan({ repoRoot });
  const { vendor_pricing: pricing } = JSON.parse(readFileSync(join(repoRoot, "runtime/data/market-seed-plan.json"), "utf8"));
  const contents = readContentByTemplate(repoRoot, { bundledOnly: true });
  const vendorOnly = new Set(readVendorOnlyTemplateIds(repoRoot));
  assert.equal(pricing.polar_cap_scrip_or_ice_templates.length, 33);
  assert.equal(vendorOnly.size, 33);
  for (const templateId of pricing.polar_cap_scrip_or_ice_templates) {
    const rows = basePlan.rows.filter(row => row.templateId === templateId);
    assert.ok(rows.length > 0, templateId);
    for (const row of rows) assert.equal(row.enabled, false, `${templateId} q${row.qualityLevel}`);
    assert.equal(contents.get(templateId), "1.6.0", templateId);
  }
  assert.ok(basePlan.rows.filter(row => row.enabled === false).every(row => vendorOnly.has(row.templateId)), "only vendor-only rows start off");
  const seeded = new Set(mergeMarketSeedPlanWithOverrides(basePlan, {}).rows.map(row => row.templateId));
  for (const templateId of vendorOnly) assert.equal(seeded.has(templateId), false, templateId);
  assert.ok(seeded.has("CobaltBar"));
  assert.ok(seeded.has("Silicone"));
});

test("native vendor prices apply to the reference build and explicitly listed compatible builds", () => {
  withRepo(repo => {
    const dir = join(repo, "runtime/generated");
    mkdirSync(dir, { recursive: true });
    seedPlanFile(repo);
    const path = join(repo, "runtime/data/market-seed-plan.json");
    const plan = JSON.parse(readFileSync(path, "utf8"));
    plan.vendor_pricing = {
      world_image_build: 2196818,
      assumed_compatible_world_image_builds: [2201293],
      solari_prices: [["Existing1", 2, 20]]
    };
    writeFileSync(path, JSON.stringify(plan));
    assert.equal(readMarketVendorCaps(repo).size, 0);
    for (const [build, expected] of [[2194562, undefined], [2196818, 19], [2196819, undefined], [2201293, 19], [2201294, undefined]]) {
      writeFileSync(join(dir, "image-tags.env"), `DUNE_WORLD_IMAGE_TAG=${build}-0-shipping\n`);
      const caps = readMarketVendorCaps(repo);
      assert.equal(caps.get("Existing1\0" + "2"), expected);
      assert.equal(caps.get("Existing1\0" + "0"), undefined);
    }
  });
});

test("bundled prices keep 1.6.05 mural offers separate from older and unknown builds", () => {
  withRepo(repo => {
    const dir = join(repo, "runtime/generated");
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(repo, "runtime/data"), { recursive: true });
    const source = new URL("../../../runtime/data/market-seed-plan.json", import.meta.url);
    writeFileSync(join(repo, "runtime/data/market-seed-plan.json"), readFileSync(source));
    function capsFor(build) {
      writeFileSync(join(dir, "image-tags.env"), `DUNE_WORLD_IMAGE_TAG=${build}-0-shipping\n`);
      return readMarketVendorCaps(repo);
    }
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const excluded = new Set(readExchangeExclusionIds(root));
    const previous = capsFor(2201293);
    assert.equal(previous.size, 305);
    for (const build of [2205802, 2207598]) {
      const current = capsFor(build);
      assert.equal(current.size, 307, String(build));
      for (const [key, cap] of previous) assert.equal(current.get(key), cap);
      for (const id of ["MTX_Atre_Troopship_Relief_Placeable_Patent", "MTX_Neut_MuralPainting_01_Patent"]) {
        assert.equal(current.get(id + "\0" + "0"), 9999);
        assert.equal(current.has(id + "\0" + "1"), false);
        assert.equal(previous.has(id + "\0" + "0"), false);
        assert.ok(excluded.has(id), id + " must remain excluded from the Exchange");
      }
    }
    assert.equal(capsFor(2205803).size, 0);
  });
});

function withRepo(run) {
  const repo = mkdtempSync(join(tmpdir(), "market-item-overrides-"));
  try {
    return run(repo);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

function seedAdminItems(repo, items) {
  mkdirSync(join(repo, "runtime/data"), { recursive: true });
  writeFileSync(join(repo, "runtime/data/admin-items.json"), JSON.stringify(items));
}

function seedPlanFile(repo, { unsafeTemplateIds = [] } = {}) {
  mkdirSync(join(repo, "runtime/data"), { recursive: true });
  writeFileSync(join(repo, "runtime/data/market-seed-plan.json"), JSON.stringify({
    price_multiplier: 1,
    rows: [{ template_id: "Existing1", price: 10, quality_level: 0 }],
    unsafe_template_ids: unsafeTemplateIds
  }));
}

test('cached market lists cannot be changed by callers and follow plan updates', () => {
  withRepo(repo => {
    seedPlanFile(repo, { unsafeTemplateIds: ['BadItem1'] });
    readUnsafeTemplateIds(repo).splice(0);
    readBaseMarketTemplateIds(repo).push('Injected');
    assert.deepEqual(readUnsafeTemplateIds(repo).sort(), ['BadItem1', 'ProcessedIce', 'SolarisCoin']);
    assert.deepEqual(readBaseMarketTemplateIds(repo), ['Existing1']);
    const path = join(repo, 'runtime/data/market-seed-plan.json');
    const before = statSync(path);
    const next = readFileSync(path, 'utf8').replace('BadItem1', 'BadItem2');
    writeFileSync(`${path}.new`, next);
    utimesSync(`${path}.new`, before.atime, before.mtime);
    renameSync(`${path}.new`, path);
    assert.deepEqual(readUnsafeTemplateIds(repo).sort(), ['BadItem2', 'ProcessedIce', 'SolarisCoin']);
  });
});

test("readMarketItemOverrides returns empty defaults when no file exists", () => {
  withRepo((repo) => {
    assert.deepEqual(readMarketItemOverrides(repo), { overrides: {}, newItems: {} });
  });
});

test("readUnsafeTemplateIds returns only the Console's always-excluded currency ids when no plan file exists, and adds the plan's list when present", () => {
  const ALWAYS = ["ProcessedIce", "SolarisCoin"];
  withRepo((repo) => {
    assert.deepEqual(readUnsafeTemplateIds(repo).sort(), ALWAYS);
    seedPlanFile(repo, { unsafeTemplateIds: ["BadItem1"] });
    assert.deepEqual(readUnsafeTemplateIds(repo).sort(), ["BadItem1", ...ALWAYS]);
  });
});

test("readBaseMarketTemplateIds reads both bundled and normalized row keys", () => {
  withRepo((repo) => {
    seedPlanFile(repo);
    assert.deepEqual(readBaseMarketTemplateIds(repo), ["Existing1"]);
  });
});

test("saveMarketItemOverrides validates and persists an override keyed by quality level, round-tripping through readMarketItemOverrides", () => {
  withRepo((repo) => {
    seedPlanFile(repo);
    const saved = saveMarketItemOverrides(repo, { overrides: { Existing1: { 0: { price: 500, listings: 3, enabled: true } } } });
    assert.deepEqual(saved.overrides.Existing1["0"], { price: 500, listings: 3, enabled: true });
    assert.deepEqual(readMarketItemOverrides(repo).overrides.Existing1["0"], { price: 500, listings: 3, enabled: true });
    const raw = JSON.parse(readFileSync(join(repo, "runtime/generated/market-bot/items.json"), "utf8"));
    assert.equal(raw.overrides.Existing1["0"].price, 500);
  });
});

test("saveMarketItemOverrides keeps separate grades of the same template independent", () => {
  withRepo((repo) => {
    seedPlanFile(repo);
    saveMarketItemOverrides(repo, { overrides: { Existing1: { 0: { price: 500 } } } });
    const saved = saveMarketItemOverrides(repo, { overrides: { Existing1: { 3: { price: 900 } } } });
    assert.equal(saved.overrides.Existing1["0"].price, 500);
    assert.equal(saved.overrides.Existing1["3"].price, 900);
  });
});

test("saveMarketItemOverrides rejects an out-of-range price and listings count, and an invalid quality level key", () => {
  withRepo((repo) => {
    seedPlanFile(repo);
    assert.throws(() => saveMarketItemOverrides(repo, { overrides: { Existing1: { 0: { price: -5 } } } }), /price/);
    assert.throws(() => saveMarketItemOverrides(repo, { overrides: { Existing1: { 0: { listings: 0 } } } }), /listings/);
    assert.throws(() => saveMarketItemOverrides(repo, { overrides: { Existing1: { 0: { listings: 100 } } } }), /listings/);
    assert.throws(() => saveMarketItemOverrides(repo, { overrides: { Existing1: { 9: { price: 10 } } } }), /quality level/);
  });
});

test("saveMarketItemOverrides hard-blocks unsafe template ids from being edited or added", () => {
  withRepo((repo) => {
    seedPlanFile(repo, { unsafeTemplateIds: ["Existing1"] });
    assert.throws(() => saveMarketItemOverrides(repo, { overrides: { Existing1: { 0: { enabled: false } } } }), /unsafe/);
    seedAdminItems(repo, [{ id: "Unsafe2", name: "Unsafe Two", category: "weapons", source: "Weapons" }]);
    const plan = JSON.parse(readFileSync(join(repo, "runtime/data/market-seed-plan.json"), "utf8"));
    plan.unsafe_template_ids.push("Unsafe2");
    writeFileSync(join(repo, "runtime/data/market-seed-plan.json"), JSON.stringify(plan));
    assert.throws(() => saveMarketItemOverrides(repo, { newItems: { Unsafe2: { price: 10, listings: 1 } } }), /unsafe/);
  });
});

test("saveMarketItemOverrides only accepts new items that resolve in admin-items.json, and blocks excluded categories", () => {
  withRepo((repo) => {
    seedPlanFile(repo);
    seedAdminItems(repo, [
      { id: "GoodWeapon", name: "Good Weapon", category: "weapons", source: "Weapons" },
      { id: "SomeBuilding", name: "Some Building", category: "buildings", source: "BuildingSets" }
    ]);
    assert.throws(() => saveMarketItemOverrides(repo, { newItems: { NotInCatalog: { price: 10, listings: 1 } } }), /not found/);
    assert.throws(() => saveMarketItemOverrides(repo, { newItems: { SomeBuilding: { price: 10, listings: 1 } } }), /excluded category/);
    const saved = saveMarketItemOverrides(repo, { newItems: { GoodWeapon: { price: 250, listings: 2, qualityLevel: 3 } } });
    assert.equal(saved.newItems.GoodWeapon.name, "Good Weapon");
    assert.equal(saved.newItems.GoodWeapon.category, "weapons");
    assert.equal(saved.newItems.GoodWeapon.price, 250);
    assert.equal(saved.newItems.GoodWeapon.qualityLevel, 3);
  });
});

test("a price-only update of an existing custom item preserves its seed metadata and creation time", () => {
  withRepo(repo => {
    seedPlanFile(repo);
    mkdirSync(join(repo, "runtime/data"), { recursive: true });
    writeFileSync(join(repo, "runtime/data/admin-items.json"), JSON.stringify([{ id: "FixtureCustom", name: "Fixture Custom", category: "weapons" }]));
    const original = saveMarketItemOverrides(repo, { newItems: { FixtureCustom: {
      price: 100, listings: 2, kind: "commodity", stackSize: 7, durabilityMax: 180, durabilityCur: 145,
      qualityLevel: 3, categoryMask: 42, categoryDepth: 2, enabled: true
    } } }).newItems.FixtureCustom;
    const updated = saveMarketItemOverrides(repo, { newItems: { FixtureCustom: { name: "Fixture Custom", price: 200, listings: 2, qualityLevel: 3, stackSize: 7, enabled: true } } });
    assert.deepEqual(updated.newItems.FixtureCustom, { ...original, price: 200 });
    assert.deepEqual(readMarketItemOverrides(repo).newItems.FixtureCustom, updated.newItems.FixtureCustom);
    const seeded = mergeMarketSeedPlanWithOverrides({ rows: [] }, updated).rows.find(row => row.templateId === "FixtureCustom");
    assert.equal(seeded.kind, "commodity");
    assert.equal(seeded.stackSize, 7);
    assert.equal(seeded.price, 200);
    assert.equal(seeded.qualityLevel, 3);
    assert.deepEqual(JSON.parse(seeded.itemStats).FItemStackAndDurabilityStats[1], {
      CurrentDurability: 145, MaxDurability: 180, DecayedMaxDurability: 180
    });
    assert.throws(() => saveMarketItemOverrides(repo, { newItems: { FixtureCustom: { price: -1 } } }), /price/);
    assert.deepEqual(readMarketItemOverrides(repo).newItems.FixtureCustom, updated.newItems.FixtureCustom);
  });
});

test("saveMarketItemOverrides remaps Treadwheel vehicle masks on new items", () => {
  withRepo((repo) => {
    seedPlanFile(repo);
    seedAdminItems(repo, [{ id: "TreadwheelChassis_9", name: "Treadwheel Chassis Mk9", category: "vehicles", source: "Vehicles" }]);
    const saved = saveMarketItemOverrides(repo, {
      newItems: {
        TreadwheelChassis_9: {
          price: 100,
          listings: 1,
          categoryMask: 0x02050000,
          categoryDepth: 3,
          kind: "equippable"
        }
      }
    });
    assert.equal(saved.newItems.TreadwheelChassis_9.categoryMask, 0x02000000);
    assert.equal(saved.newItems.TreadwheelChassis_9.categoryDepth, 3);
  });
});

test("saveMarketItemOverrides remaps legacy depth-2 ranged masks on new items", () => {
  withRepo((repo) => {
    seedPlanFile(repo);
    seedAdminItems(repo, [{ id: "ChoamSda9", name: "Maula Pistol Mk9", category: "weapons", source: "Weapons" }]);
    const saved = saveMarketItemOverrides(repo, {
      newItems: {
        ChoamSda9: {
          price: 100,
          listings: 1,
          categoryMask: 0x01020000,
          categoryDepth: 2,
          kind: "equippable"
        }
      }
    });
    assert.equal(saved.newItems.ChoamSda9.categoryMask, 0x01010000);
    assert.equal(saved.newItems.ChoamSda9.categoryDepth, 3);
  });
});

test("saveMarketItemOverrides rejects a base-plan item even when it has no existing override", () => {
  withRepo((repo) => {
    seedPlanFile(repo);
    seedAdminItems(repo, [{ id: "Existing1", name: "Existing One", category: "weapons", source: "Weapons" }]);
    assert.throws(
      () => saveMarketItemOverrides(repo, { newItems: { Existing1: { price: 250, listings: 2 } } }),
      /already in the base catalog/);
  });
});

test("saveMarketItemOverrides removes a single grade's override when its patch normalizes empty, and supports removedNewItems", () => {
  withRepo((repo) => {
    seedPlanFile(repo);
    seedAdminItems(repo, [{ id: "GoodWeapon", name: "Good Weapon", category: "weapons", source: "Weapons" }]);
    saveMarketItemOverrides(repo, { overrides: { Existing1: { 0: { price: 500 }, 3: { price: 900 } } } });
    const cleared = saveMarketItemOverrides(repo, { overrides: { Existing1: { 0: {} } } });
    assert.equal(cleared.overrides.Existing1["0"], undefined);
    assert.equal(cleared.overrides.Existing1["3"].price, 900);

    saveMarketItemOverrides(repo, { newItems: { GoodWeapon: { price: 100, listings: 1 } } });
    const afterRemoval = saveMarketItemOverrides(repo, { removedNewItems: ["GoodWeapon"] });
    assert.equal(afterRemoval.newItems.GoodWeapon, undefined);
  });
});

test("mergeMarketSeedPlanWithOverrides applies overrides per grade, not per template, drops disabled and unsafe rows, and appends new items", () => {
  const plan = {
    sourceMultiplier: 1,
    rows: [
      { templateId: "A", price: 10, listings: 1, stackSize: 1, categoryMask: 0, categoryDepth: 0, qualityLevel: 0, kind: "equippable" },
      { templateId: "A", price: 20, listings: 1, stackSize: 1, categoryMask: 0, categoryDepth: 0, qualityLevel: 3, kind: "equippable" },
      { templateId: "B", price: 20, listings: 2, stackSize: 1, categoryMask: 0, categoryDepth: 0, qualityLevel: 0, kind: "equippable" },
      { templateId: "Unsafe", price: 30, listings: 1, stackSize: 1, categoryMask: 0, categoryDepth: 0, qualityLevel: 0, kind: "equippable" }
    ]
  };
  const overrides = {
    overrides: { A: { 0: { price: 999 } }, B: { 0: { enabled: false } } },
    newItems: { NewOne: { price: 55, listings: 4, stackSize: 1, categoryMask: 0, categoryDepth: 0, qualityLevel: 1, kind: "equippable", enabled: true, durabilityCur: 100, durabilityMax: 100 } }
  };
  const merged = mergeMarketSeedPlanWithOverrides(plan, overrides, ["Unsafe"]);
  const aRows = merged.rows.filter((row) => row.templateId === "A");
  assert.equal(aRows.find((row) => row.qualityLevel === 0).price, 999);
  assert.equal(aRows.find((row) => row.qualityLevel === 3).price, 20, "grade 3 must be untouched by the grade-0 override");
  assert.deepEqual(merged.rows.map((row) => row.templateId).sort(), ["A", "A", "NewOne"]);
  assert.equal(merged.rows.find((row) => row.templateId === "NewOne").listings, 4);
});

test("mergeBuybackSeedPlanWithOverrides applies price overrides per grade and appends new items without a listings field", () => {
  const plan = {
    sourceMultiplier: 1,
    rows: [
      { templateId: "A", displayName: "A", price: 10, qualityLevel: 0, categoryMask: 0, kind: "equippable" },
      { templateId: "A", displayName: "A", price: 20, qualityLevel: 2, categoryMask: 0, kind: "equippable" }
    ]
  };
  const overrides = {
    overrides: { A: { 0: { price: 777 } } },
    newItems: { NewOne: { name: "New One", price: 88, qualityLevel: 0, categoryMask: 0, kind: "equippable", enabled: true } }
  };
  const merged = mergeBuybackSeedPlanWithOverrides(plan, overrides, []);
  assert.equal(merged.rows.find((row) => row.templateId === "A" && row.qualityLevel === 0).price, 777);
  assert.equal(merged.rows.find((row) => row.templateId === "A" && row.qualityLevel === 2).price, 20);
  assert.equal(merged.rows.find((row) => row.templateId === "NewOne").price, 88);
});

test("listBotItemCatalogPickerItems excludes base-plan, buildings/contracts/emotes, and unsafe ids", () => {
  withRepo((repo) => {
    seedPlanFile(repo, { unsafeTemplateIds: ["UnsafeWeapon"] });
    seedAdminItems(repo, [
      { id: "GoodWeapon", name: "Good Weapon", category: "weapons", source: "Weapons" },
      { id: "Existing1", name: "Existing Weapon", category: "weapons", source: "Weapons" },
      { id: "UnsafeWeapon", name: "Unsafe Weapon", category: "weapons", source: "Weapons" },
      { id: "SomeBuilding", name: "Some Building", category: "buildings", source: "BuildingSets" },
      { id: "SomeContract", name: "Some Contract", category: "contracts", source: "Contracts" },
      { id: "SomeEmote", name: "Some Emote", category: "emotes", source: "Emotes" }
    ]);
    const rows = listBotItemCatalogPickerItems(repo, {});
    const ids = rows.map((row) => row.itemId).sort();
    assert.deepEqual(ids, ["GoodWeapon"]);
  });
});
