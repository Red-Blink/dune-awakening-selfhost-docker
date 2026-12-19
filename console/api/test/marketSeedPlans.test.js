import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveMarketSeedPlanPath } from "../src/addonJobs.js";
import {
  BUNDLED_SEED_PLAN_ID,
  SEED_PLAN_CSV_COLUMNS,
  csvToPlanRows,
  decodeSeedPlanCsvUpload,
  exportMarketSeedPlanCsv,
  importMarketSeedPlanFromCsv,
  listMarketSeedPlans,
  marketSeedPlanSummary,
  marketItemsRevision,
  parseCsv,
  renameMarketSeedPlan,
  saveMarketSeedPlanAs,
  setActiveMarketSeedPlan,
  stringifySeedPlanCsv
} from "../src/services/marketSeedPlans.js";
import { mergeMarketSeedPlanWithOverrides } from "../src/services/marketItemOverrides.js";

// Stored rows only carry `enabled` when it is false.
const STORED_ENABLED_ROW_KEYS = SEED_PLAN_CSV_COLUMNS.filter((column) => column !== "enabled").sort();

function writeItemOverrides(repoRoot, state) {
  mkdirSync(join(repoRoot, "runtime/generated/market-bot"), { recursive: true });
  writeFileSync(join(repoRoot, "runtime/generated/market-bot/items.json"), JSON.stringify(state));
}

function csvRecords(csv) {
  const [header, ...rows] = parseCsv(csv);
  return rows.map((values) => Object.fromEntries(header.map((key, index) => [key, values[index]])));
}

const EDITOR_STATE = {
  overrides: {
    WaterBottle: { 0: { enabled: false } },
    Sword: { 1: { price: 9999, listings: 7 } }
  },
  newItems: {
    Mural_Memory: { name: "Mural: The Maker''s Memory", category: "misc", qualityLevel: 0, kind: "utility", stackSize: 1, price: 500, listings: 1, enabled: true, durabilityMax: 100, durabilityCur: 100 }
  }
};

test("export carries Items editor prices, listings, disabled rows, and added items", () => {
  const { repoRoot } = makeRepo();
  try {
    writeItemOverrides(repoRoot, EDITOR_STATE);
    const records = csvRecords(exportMarketSeedPlanCsv({ repoRoot }, BUNDLED_SEED_PLAN_ID).csv);
    const water = records.find((row) => row.template_id === "WaterBottle");
    const sword1 = records.find((row) => row.template_id === "Sword" && row.quality_level === "1");
    const sword0 = records.find((row) => row.template_id === "Sword" && row.quality_level === "0");
    const mural = records.find((row) => row.template_id === "Mural_Memory");
    assert.equal(water.enabled, "false");
    assert.equal(sword1.price, "9999");
    assert.equal(sword1.listings, "7");
    assert.equal(sword1.enabled, "true");
    assert.equal(sword0.price, "2000");
    assert.equal(mural.display_name, "Mural The Maker's Memory");
    assert.equal(mural.kind, "utility");
    assert.equal(mural.price, "500");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("an export imported on another server seeds the same items and prices", () => {
  const source = makeRepo();
  const target = makeRepo();
  try {
    writeItemOverrides(source.repoRoot, EDITOR_STATE);
    const exported = exportMarketSeedPlanCsv({ repoRoot: source.repoRoot }, BUNDLED_SEED_PLAN_ID);
    const imported = importMarketSeedPlanFromCsv({ repoRoot: target.repoRoot }, { csvText: exported.csv, name: "From Prod" });
    const stored = JSON.parse(readFileSync(join(target.repoRoot, `runtime/generated/market-bot/plans/${imported.id}.json`), "utf8"));
    assert.equal(stored.rows.find((row) => row.template_id === "WaterBottle").enabled, false);
    assert.equal("enabled" in stored.rows.find((row) => row.template_id === "Sword" && row.quality_level === 1), false);

    const planRows = stored.rows.map((row) => ({ templateId: row.template_id, qualityLevel: row.quality_level, price: row.price, listings: row.listings, ...(row.enabled === false ? { enabled: false } : {}) }));
    const seeded = mergeMarketSeedPlanWithOverrides({ rows: planRows }, { overrides: {}, newItems: {} }).rows;
    assert.equal(seeded.some((row) => row.templateId === "WaterBottle"), false);
    assert.equal(seeded.find((row) => row.templateId === "Sword" && row.qualityLevel === 1).price, 9999);
    assert.ok(seeded.some((row) => row.templateId === "Mural_Memory"));
    assert.equal(seeded.some((row) => "enabled" in row), false);

    // The Items editor can turn a plan-disabled row back on.
    const reenabled = mergeMarketSeedPlanWithOverrides({ rows: planRows }, { overrides: { WaterBottle: { 0: { enabled: true } } }, newItems: {} }).rows;
    assert.ok(reenabled.some((row) => row.templateId === "WaterBottle"));

    // Re-importing on the source server must not list an added item twice.
    const withNewItem = mergeMarketSeedPlanWithOverrides({ rows: planRows }, EDITOR_STATE).rows;
    assert.equal(withNewItem.filter((row) => row.templateId === "Mural_Memory").length, 1);

    // Round trip: exporting the imported plan reproduces the same CSV body.
    const reExported = exportMarketSeedPlanCsv({ repoRoot: target.repoRoot }, imported.id);
    assert.deepEqual(csvRecords(reExported.csv), csvRecords(exported.csv));
  } finally {
    rmSync(source.repoRoot, { recursive: true, force: true });
    rmSync(target.repoRoot, { recursive: true, force: true });
  }
});

test("CSV import accepts an enabled column and rejects non-boolean values", () => {
  const rows = csvToPlanRows("template_id,quality_level,enabled\nWaterBottle,0,no\nSword,0,yes\n", SAMPLE_PLAN, []);
  assert.equal(rows[0].enabled, false);
  assert.equal("enabled" in rows[1], false);
  assert.throws(() => csvToPlanRows("template_id,enabled\nWaterBottle,maybe\n", SAMPLE_PLAN, []), /enabled must be true or false/);
});

test("editor revision changes on an active plan or saved item change", () => {
  const config = makeRepo();
  try {
    const bundled = marketItemsRevision(config);
    assert.equal(marketItemsRevision(config), bundled);
    const saved = saveMarketSeedPlanAs(config, { planId: BUNDLED_SEED_PLAN_ID, name: "Alternate" });
    assert.equal(marketItemsRevision(config), bundled);
    setActiveMarketSeedPlan(config, saved.id);
    const active = marketItemsRevision(config);
    assert.notEqual(active, bundled);
    writeItemOverrides(config.repoRoot, EDITOR_STATE);
    assert.notEqual(marketItemsRevision(config), active);
  } finally {
    rmSync(config.repoRoot, { recursive: true, force: true });
  }
});

test("saveMarketSeedPlanAs snapshots a plan with editor edits without activating it", () => {
  const { repoRoot } = makeRepo();
  try {
    const config = { repoRoot };
    writeItemOverrides(repoRoot, EDITOR_STATE);
    const saved = saveMarketSeedPlanAs(config, { planId: BUNDLED_SEED_PLAN_ID, name: "Prod Prices" });
    assert.equal(saved.name, "Prod Prices");
    assert.equal(saved.active, false);
    assert.equal(listMarketSeedPlans(config).activePlanId, BUNDLED_SEED_PLAN_ID);
    const stored = JSON.parse(readFileSync(join(repoRoot, `runtime/generated/market-bot/plans/${saved.id}.json`), "utf8"));
    assert.equal(stored.rows.find((row) => row.template_id === "Sword" && row.quality_level === 1).price, 9999);
    assert.throws(() => saveMarketSeedPlanAs(config, { planId: BUNDLED_SEED_PLAN_ID, name: "prod prices" }), /already exists/);
    assert.throws(() => saveMarketSeedPlanAs(config, { planId: BUNDLED_SEED_PLAN_ID, name: "BUNDLED" }), /already exists/);
    assert.throws(() => saveMarketSeedPlanAs(config, { planId: BUNDLED_SEED_PLAN_ID, name: "  " }), /cannot be empty/);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

const SAMPLE_PLAN = {
  panel_version: "0.14.0-test",
  generated_at: "2026-08-01T00:00:00+00:00",
  price_multiplier: 5,
  market_bot_class: "Revy",
  unsafe_template_ids: ["NpcOnlyGun"],
  rows: [
    { template_id: "WaterBottle", display_name: "Water Bottle", kind: "resource", stack_size: 10, price: 1000, category_mask: 1, category_depth: 1, quality_level: 0, special_boost: false, listings: 4, durability_cur: 100, durability_max: 100 },
    { template_id: "Sword", display_name: "Sword", kind: "equippable", stack_size: 1, price: 2000, category_mask: 2, category_depth: 2, quality_level: 0, special_boost: false, listings: 2, durability_cur: 125, durability_max: 125 },
    { template_id: "Sword", display_name: "Sword", kind: "equippable", stack_size: 1, price: 2500, category_mask: 2, category_depth: 2, quality_level: 1, special_boost: false, listings: 2, durability_cur: 130, durability_max: 130 },
    { template_id: "T6_Augment_Example", display_name: "Example Augment", kind: "equippable", stack_size: 1, price: 800, category_mask: 3, category_depth: 2, quality_level: 1, special_boost: false, listings: 2, durability_cur: 100, durability_max: 100 },
    { template_id: "T6_Augment_Example_Schematic", display_name: "Example Augment", kind: "schematic", stack_size: 1, price: 1600, category_mask: 3, category_depth: 3, quality_level: 1, special_boost: false, listings: 2, durability_cur: 100, durability_max: 100 }
  ]
};

function makeRepo() {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-seed-plans-"));
  mkdirSync(join(repoRoot, "runtime/data"), { recursive: true });
  writeFileSync(join(repoRoot, "runtime/data/market-seed-plan.json"), JSON.stringify(SAMPLE_PLAN));
  return { repoRoot };
}

test("CSV round-trip preserves seed-plan columns and quoted names", () => {
  const csv = stringifySeedPlanCsv(SAMPLE_PLAN.rows);
  assert.match(csv, /^(\uFEFF)?template_id,display_name,/);
  const rows = csvToPlanRows(csv, SAMPLE_PLAN, SAMPLE_PLAN.unsafe_template_ids);
  assert.equal(rows.length, SAMPLE_PLAN.rows.length);
  assert.equal(rows[0].template_id, "WaterBottle");
  assert.equal(rows[0].price, 1000);
  assert.equal(rows[1].display_name, "Sword");
});

test("CSV without a quality_level expands every bundled grade for that template", () => {
  const rows = csvToPlanRows("template_id,price\nSword,4000\n", SAMPLE_PLAN, []);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.quality_level), [0, 1]);
  assert.equal(rows[0].price, 4000);
  assert.equal(rows[1].display_name, "Sword");
  assert.equal(rows[1].stack_size, 1);
});

test("CSV import rejects unsafe template ids and empty files", () => {
  assert.throws(() => csvToPlanRows("template_id,price\nNpcOnlyGun,10\n", SAMPLE_PLAN, SAMPLE_PLAN.unsafe_template_ids), /unsafe template/);
  assert.throws(() => parseCsv("\"unclosed"), /unclosed quoted field/);
});

test("importing a named CSV creates a custom plan, makes it active, and is what seed/buyback resolve", () => {
  const { repoRoot } = makeRepo();
  try {
    const config = { repoRoot };
    const csv = stringifySeedPlanCsv([SAMPLE_PLAN.rows[0]]);
    const imported = importMarketSeedPlanFromCsv(config, { csvText: csv, name: "Cheap Water", fileName: "water.csv" });
    assert.equal(imported.name, "Cheap Water");
    assert.equal(imported.rows, 1);
    assert.equal(imported.active, true);
    assert.equal(imported.id, "cheap-water");

    const listed = listMarketSeedPlans(config);
    assert.equal(listed.activePlanId, "cheap-water");
    assert.equal(listed.items.length, 2);
    assert.equal(listed.items.find((item) => item.id === "cheap-water")?.active, true);

    const summary = marketSeedPlanSummary(config);
    assert.equal(summary.available, true);
    assert.equal(summary.source, "custom");
    assert.equal(summary.rows, 1);
    assert.equal(summary.name, "Cheap Water");

    assert.match(resolveMarketSeedPlanPath(config), /runtime\/generated\/market-bot\/plans\/cheap-water\.json$/);
    const stored = JSON.parse(readFileSync(join(repoRoot, "runtime/generated/market-bot/plans/cheap-water.json"), "utf8"));
    assert.equal(stored.rows[0].template_id, "WaterBottle");
    assert.equal(stored.rows[0].stack_size, 10);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("setActiveMarketSeedPlan switches back to the bundled catalog", () => {
  const { repoRoot } = makeRepo();
  try {
    const config = { repoRoot };
    importMarketSeedPlanFromCsv(config, {
      csvText: stringifySeedPlanCsv([SAMPLE_PLAN.rows[0]]),
      name: "Cheap Water"
    });
    const listed = setActiveMarketSeedPlan(config, BUNDLED_SEED_PLAN_ID);
    assert.equal(listed.activePlanId, BUNDLED_SEED_PLAN_ID);
    assert.match(resolveMarketSeedPlanPath(config), /runtime\/data\/market-seed-plan\.json$/);
    assert.equal(marketSeedPlanSummary(config).source, "bundled");
    assert.equal(marketSeedPlanSummary(config).rows, SAMPLE_PLAN.rows.length);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("renameMarketSeedPlan updates the friendly name without changing the active id", () => {
  const { repoRoot } = makeRepo();
  try {
    const config = { repoRoot };
    const imported = importMarketSeedPlanFromCsv(config, {
      csvText: stringifySeedPlanCsv([SAMPLE_PLAN.rows[0]]),
      name: "Cheap Water"
    });
    const listed = renameMarketSeedPlan(config, imported.id, "Weekend Sale");
    const renamed = listed.items.find((item) => item.id === imported.id);
    assert.equal(renamed?.name, "Weekend Sale");
    assert.equal(listed.activePlanId, imported.id);
    assert.throws(() => renameMarketSeedPlan(config, BUNDLED_SEED_PLAN_ID, "Nope"), /cannot be changed/);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("exporting CSV then re-importing onto the same named plan replaces its rows", () => {
  const { repoRoot } = makeRepo();
  try {
    const config = { repoRoot };
    importMarketSeedPlanFromCsv(config, {
      csvText: stringifySeedPlanCsv([SAMPLE_PLAN.rows[0]]),
      name: "My List"
    });
    const exported = exportMarketSeedPlanCsv(config, BUNDLED_SEED_PLAN_ID);
    assert.match(exported.filename, /market-seed-bundled\.csv$/);
    assert.ok(exported.csv.includes("WaterBottle"));

    const replaced = importMarketSeedPlanFromCsv(config, {
      csvText: stringifySeedPlanCsv([SAMPLE_PLAN.rows[1]]),
      name: "My List",
      planId: "my-list"
    });
    assert.equal(replaced.id, "my-list");
    assert.equal(replaced.rows, 1);
    const stored = JSON.parse(readFileSync(join(repoRoot, "runtime/generated/market-bot/plans/my-list.json"), "utf8"));
    assert.equal(stored.rows[0].template_id, "Sword");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("importing an augment schematic also pulls the matching bundled augment item", () => {
  const csv = "template_id,quality_level,kind\nT6_Augment_Example_Schematic,1,schematic\n";
  const rows = csvToPlanRows(csv, SAMPLE_PLAN, []);
  assert.ok(rows.some((row) => row.template_id === "T6_Augment_Example_Schematic"));
  assert.ok(rows.some((row) => row.template_id === "T6_Augment_Example" && row.quality_level === 1));
});

test("CSV import stores only seed-plan columns and fills names from the bundled plan", () => {
  const shipped = { rows: [{ ...SAMPLE_PLAN.rows[0], notes: "DROP TABLE items", extra: { sql: "1=1" } }] };
  const rows = csvToPlanRows("template_id,price\nWaterBottle,1500\n", shipped, []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].display_name, "Water Bottle");
  assert.equal(rows[0].price, 1500);
  assert.deepEqual(Object.keys(rows[0]).sort(), STORED_ENABLED_ROW_KEYS);
  assert.equal("notes" in rows[0], false);
  assert.equal("extra" in rows[0], false);
});

test("CSV import rejects extra columns, SQL payloads, formulas, and non-numeric cells", () => {
  assert.throws(() => csvToPlanRows("template_id,price,notes\nWaterBottle,10,keep\n", SAMPLE_PLAN, []), /unsupported column/);
  assert.throws(
    () => csvToPlanRows("template_id,price\nWaterBottle'; DROP TABLE items;--,10\n", SAMPLE_PLAN, []),
    /invalid template_id/
  );
  assert.throws(() => csvToPlanRows("template_id,price\nDROP,10\n", SAMPLE_PLAN, []), /invalid template_id/);
  assert.throws(() => csvToPlanRows("template_id,price\nWaterBottle,10 OR 1=1\n", SAMPLE_PLAN, []), /invalid price/);
  assert.throws(() => csvToPlanRows("template_id,price\nWaterBottle,10; DROP\n", SAMPLE_PLAN, []), /invalid price/);
  assert.throws(() => csvToPlanRows("template_id,price\nWaterBottle,1e6\n", SAMPLE_PLAN, []), /invalid price/);
  assert.throws(() => csvToPlanRows("template_id,stack_size,price\nWaterBottle,10; DROP,1000\n", SAMPLE_PLAN, []), /invalid stack_size/);
  assert.throws(() => csvToPlanRows("template_id,kind,price\nWaterBottle,not-a-kind,1000\n", SAMPLE_PLAN, []), /invalid kind/);
  assert.throws(
    () => csvToPlanRows("template_id,display_name,price\nWaterBottle,=1+1,1000\n", SAMPLE_PLAN, []),
    /display_name/
  );
  assert.throws(
    () => csvToPlanRows("INSERT INTO items VALUES ('WaterBottle',10);\n", SAMPLE_PLAN, []),
    /SQL script/
  );
  assert.throws(() => csvToPlanRows("{\"rows\":[]}\n", SAMPLE_PLAN, []), /JSON or HTML/);
  assert.throws(() => csvToPlanRows("<html><body>template_id</body></html>\n", SAMPLE_PLAN, []), /JSON or HTML/);
  assert.throws(() => csvToPlanRows("template_id,price\nWaterBottle\u0000,10\n", SAMPLE_PLAN, []), /binary data/);
  assert.throws(
    () => decodeSeedPlanCsvUpload(Buffer.from("template_id,price\nWaterBottle,10\n"), "plan.sql"),
    /CSV files/
  );
  assert.throws(
    () => decodeSeedPlanCsvUpload(Buffer.from([0xff, 0xfe, 0x74, 0x00]), "plan.csv"),
    /UTF-8/
  );
  assert.throws(
    () => decodeSeedPlanCsvUpload(Buffer.from("template_id,price\nWaterBottle,\x00\n", "utf8"), "plan.csv"),
    /binary data/
  );
});

test("CSV import remaps Treadwheel vehicle masks by template_id", () => {
  const rows = csvToPlanRows(
    "template_id,display_name,kind,price,category_mask,category_depth\nTreadwheelChassis_4,Treadwheel Chassis Mk4,equippable,6500,33882112,3\nTreadwheelEngine_Unique_Speed_4_Schematic,Swift Treadwheel Engine Mk4,schematic,4000,33948928,3\nSandcrawlerChassis_6,Sandcrawler Chassis Mk6,equippable,8000,33882112,3\n",
    SAMPLE_PLAN,
    []
  );
  const chassis = rows.find((row) => row.template_id === "TreadwheelChassis_4");
  const schematic = rows.find((row) => row.template_id === "TreadwheelEngine_Unique_Speed_4_Schematic");
  const sandcrawler = rows.find((row) => row.template_id === "SandcrawlerChassis_6");
  assert.equal(chassis.category_mask, 0x02000000);
  assert.equal(chassis.category_depth, 3);
  assert.equal(schematic.category_mask, 0x02060000);
  assert.equal(schematic.category_depth, 3);
  assert.equal(sandcrawler.category_mask, 0x02050000);
});

test("CSV import remaps legacy depth-2 ranged weapon masks", () => {
  const rows = csvToPlanRows(
    "template_id,kind,price,category_mask,category_depth\nChoamSda2,equippable,6500,16908288,2\nAmmo,ammunition,50,17694720,2\nCustomUniqueSchematic,schematic,4000,16973824,2\n",
    SAMPLE_PLAN,
    []
  );
  const maula = rows.find((row) => row.template_id === "ChoamSda2");
  const ammo = rows.find((row) => row.template_id === "Ammo");
  const schematic = rows.find((row) => row.template_id === "CustomUniqueSchematic");
  assert.equal(maula.category_mask, 0x01010000);
  assert.equal(maula.category_depth, 3);
  assert.equal(ammo.category_mask, 0x01020000);
  assert.equal(ammo.category_depth, 2);
  assert.equal(schematic.category_mask, 0x01030000);
  assert.equal(schematic.category_depth, 2);
});

test("CSV import accepts apostrophes, durability tenths, and the bundled catalog round-trip", () => {
  const named = csvToPlanRows("template_id,display_name,price\nWaterBottle,Abulurd's Rapture,10\n", SAMPLE_PLAN, []);
  assert.equal(named[0].display_name, "Abulurd's Rapture");
  const durable = csvToPlanRows("template_id,durability_cur,durability_max,price\nWaterBottle,188.0,188.0,1000\n", SAMPLE_PLAN, []);
  assert.equal(durable[0].durability_cur, 188);
  assert.equal(durable[0].durability_max, 188);

  const bundledPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../runtime/data/market-seed-plan.json");
  const bundled = JSON.parse(readFileSync(bundledPath, "utf8"));
  const rows = csvToPlanRows(stringifySeedPlanCsv(bundled.rows), bundled, bundled.unsafe_template_ids || []);
  assert.equal(rows.length, bundled.rows.length);
  assert.deepEqual(Object.keys(rows[0]).sort(), STORED_ENABLED_ROW_KEYS);
});

test("CSV limits rows and columns during parsing and after automatic row expansion", () => {
  const tooManyRows = `template_id,price\n${Array.from({ length: 20001 }, (_, index) => `Item${index},1`).join("\n")}\n`;
  assert.throws(() => parseCsv(tooManyRows), /more than 20000 rows/);

  assert.throws(
    () => parseCsv("template_id,price,,,,,,,,,,,,\nWaterBottle,10,,,,,,,,,,,,\n"),
    /more than 13 columns/
  );

  const expansionCsv = `template_id,price\n${Array.from({ length: 19999 }, (_, index) => `Item${index},1`).join("\n")}\nT6_Augment_Example_Schematic,1600\n`;
  assert.throws(
    () => csvToPlanRows(expansionCsv, SAMPLE_PLAN, []),
    /more than 20000 rows after grade and augment expansion/
  );
});
