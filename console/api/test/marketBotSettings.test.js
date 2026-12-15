import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildMarketSeedSql, executeSeedRun, executeUnseedRun, loadMarketSeedPlan } from "../src/addonSeedJob.js";
import { loadBuybackSeedPlan, probeBuybackEligibility, readSeedSchedule, saveBuybackSchedule } from "../src/addonJobs.js";
import {
  marketContentPackStatus,
  mergeBuybackSeedPlanWithOverrides,
  mergeMarketSeedPlanWithOverrides,
  readExcludedTemplateIds,
  readMarketItemOverrides,
  readUnsafeTemplateIds,
  saveMarketItemOverrides
} from "../src/services/marketItemOverrides.js";
import { MARKET_CONTENT_PACKS, marketCategoryMaskForBuild } from "../src/services/marketContentPacks.js";
import { actionForRoute } from "../src/actions.js";
import { importMarketSeedPlanFromCsv, marketBotStatus, saveMarketSeedSchedule } from "../src/services/exchangeMarket.js";
import {
  MARKET_BOT_DISABLE_BACKUPS_PHRASE,
  marketBotSafetyBackupsEnabled,
  marketBotSettingsPath,
  readMarketBotSettings,
  saveMarketBotSettings
} from "../src/services/marketBotSettings.js";

const SAMPLE_PLAN = {
  panel_version: "0.14.0-test",
  generated_at: "2026-08-01T00:00:00+00:00",
  price_multiplier: 5,
  rows: [
    { template_id: "PolarThing", display_name: "Polar Thing", kind: "resource", stack_size: 10, price: 1000, category_mask: 1, category_depth: 1, quality_level: 0, listings: 4, content: "1.6.0" },
    { template_id: "WaterBottle", display_name: "Water Bottle", kind: "resource", stack_size: 10, price: 1000, category_mask: 1, category_depth: 1, quality_level: 0, listings: 4 }
  ]
};

function makeRepoRoot() {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-market-bot-settings-"));
  mkdirSync(join(repoRoot, "runtime/data"), { recursive: true });
  mkdirSync(join(repoRoot, "runtime/generated"));
  writeFileSync(join(repoRoot, "runtime/generated/image-tags.env"), "DUNE_WORLD_IMAGE_TAG=2194562-0-shipping\n");
  writeFileSync(join(repoRoot, "runtime/data/market-seed-plan.json"), JSON.stringify(SAMPLE_PLAN));
  return repoRoot;
}

function withRepo(fn) {
  return async () => {
    const repoRoot = makeRepoRoot();
    try {
      await fn({ repoRoot, mockMode: false });
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  };
}

function writeRawSettings(config, text) {
  mkdirSync(join(config.repoRoot, "runtime/generated/market-bot"), { recursive: true });
  writeFileSync(marketBotSettingsPath(config), text);
}

function disableBackups(config) {
  saveMarketBotSettings(config, { safetyBackups: false, confirmation: MARKET_BOT_DISABLE_BACKUPS_PHRASE });
}

// Stubs for the run helpers: record backup origins, answer every SQL call.
function runDeps(backups, sqlRow) {
  return {
    runDuneImpl: async (_config, _args, options) => { backups.push(options?.env?.DB_BACKUP_ORIGIN); return { code: 0 }; },
    buildDuneArgs: (name) => [name],
    runSql: async (_db, sql) => (/bot_listings/.test(sql) ? { rows: [{ bot_listings: "3" }] } : { rows: [sqlRow] })
  };
}

const fakeDb = { query: async () => ({ rows: [] }), transaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) };

test("safety backups default on when the settings file is missing, corrupt, or not an explicit false", withRepo((config) => {
  assert.deepEqual(readMarketBotSettings(config), { safetyBackups: true, contentPacks: [], vendorOnlyBuyback: false });
  writeRawSettings(config, "{not json");
  assert.equal(marketBotSafetyBackupsEnabled(config), true);
  writeRawSettings(config, JSON.stringify({ safetyBackups: "false" }));
  assert.equal(marketBotSafetyBackupsEnabled(config), true);
  writeRawSettings(config, JSON.stringify({ safetyBackups: false }));
  assert.equal(marketBotSafetyBackupsEnabled(config), false);
}));

test("disabling safety backups requires the confirmation phrase; re-enabling does not", withRepo((config) => {
  assert.throws(() => saveMarketBotSettings(config, { safetyBackups: false }), /Confirmation phrase required: DISABLE MARKET BOT BACKUPS/);
  assert.throws(() => saveMarketBotSettings(config, { safetyBackups: false, confirmation: "disable" }), /Confirmation phrase required/);
  assert.equal(marketBotSafetyBackupsEnabled(config), true, "a rejected save leaves backups on");

  disableBackups(config);
  assert.equal(marketBotSafetyBackupsEnabled(config), false);
  assert.deepEqual(JSON.parse(readFileSync(marketBotSettingsPath(config), "utf8")), { safetyBackups: false, contentPacks: [], vendorOnlyBuyback: false });

  assert.deepEqual(saveMarketBotSettings(config, { safetyBackups: true }), { safetyBackups: true, contentPacks: [], vendorOnlyBuyback: false });
  assert.equal(marketBotSafetyBackupsEnabled(config), true);
}));

test("settings saves reject non-boolean values and non-object payloads", withRepo((config) => {
  assert.throws(() => saveMarketBotSettings(config, { safetyBackups: "no" }), /true or false/);
  assert.throws(() => saveMarketBotSettings(config, []), /JSON object/);
  assert.equal(marketBotSafetyBackupsEnabled(config), true);
}));

test("content packs default off and fail closed on anything but a known id", withRepo((config) => {
  for (const bad of ['{"contentPacks":"1.6.0"}', '{"contentPacks":true}', '{"contentPacks":["9.9.9"]}', "{not json"]) {
    writeRawSettings(config, bad);
    assert.deepEqual(readMarketBotSettings(config).contentPacks, [], bad);
  }
  for (const bad of ["1.6.0", true, ["9.9.9"], ["1.6.0", "9.9.9"], [null]]) {
    assert.throws(() => saveMarketBotSettings(config, { contentPacks: bad }), /known content pack ids/);
  }
  assert.deepEqual(saveMarketBotSettings(config, { contentPacks: ["1.6.0", "1.6.0"] }).contentPacks, ["1.6.0"]);
}));

test("saving one setting keeps the other", withRepo((config) => {
  saveMarketBotSettings(config, { contentPacks: ["1.6.0"] });
  disableBackups(config);
  assert.deepEqual(readMarketBotSettings(config), { safetyBackups: false, contentPacks: ["1.6.0"], vendorOnlyBuyback: false });
  saveMarketBotSettings(config, { contentPacks: [] });
  assert.deepEqual(readMarketBotSettings(config), { safetyBackups: false, contentPacks: [], vendorOnlyBuyback: false });
}));

test("reseed and buyback leave out a content pack until it is switched on", withRepo(async (config) => {
  saveMarketSeedSchedule(config, { exchangeId: "42" });
  const schedule = readSeedSchedule(config);
  const seededSql = async () => {
    const statements = [];
    const deps = runDeps([], { listing_count: "4" });
    await executeSeedRun(config, fakeDb, schedule, { ...deps, runSql: async (_db, sql) => { statements.push(sql); return { rows: [{ listing_count: "4" }] }; } });
    return statements.join("\n");
  };
  const buybackIds = () => mergeBuybackSeedPlanWithOverrides(loadBuybackSeedPlan(config), {}, readExcludedTemplateIds(config)).rows.map((row) => row.templateId);

  const off = await seededSql();
  assert.match(off, /'WaterBottle'/);
  assert.doesNotMatch(off, /PolarThing/);
  assert.deepEqual(buybackIds(), ["WaterBottle"]);
  assert.deepEqual(marketContentPackStatus(config), [{ id: "1.6.0", label: "Polar Cap (1.6.0)", items: 1, enabled: false }]);

  saveMarketBotSettings(config, { contentPacks: ["1.6.0"] });
  assert.match(await seededSql(), /'PolarThing'/);
  assert.deepEqual(buybackIds().sort(), ["PolarThing", "WaterBottle"]);
  assert.equal(marketContentPackStatus(config)[0].enabled, true);
  // Only the Console's always-excluded currencies (#1649) are unsafe here; a content pack is not.
  assert.deepEqual(readUnsafeTemplateIds(config.repoRoot).sort(), ["ProcessedIce", "SolarisCoin"], "a content pack is not an unsafe item");
}));

test("a custom plan without a content column follows the switch", withRepo((config) => {
  importMarketSeedPlanFromCsv(config, { csvText: "template_id,price\nPolarThing,10\nWaterBottle,10\n", name: "Custom" });
  const ids = () => mergeMarketSeedPlanWithOverrides(loadMarketSeedPlan(config), {}, readExcludedTemplateIds(config)).rows.map((row) => row.templateId).sort();
  assert.deepEqual(ids(), ["WaterBottle"]);
  saveMarketBotSettings(config, { contentPacks: ["1.6.0"] });
  assert.deepEqual(ids(), ["PolarThing", "WaterBottle"]);
}));

test("older builds keep the pre-expansion categories and exclusions despite a saved opt-in", withRepo((config) => {
  saveMarketBotSettings(config, { contentPacks: ["1.6.0"] });
  const planPath = join(config.repoRoot, "runtime/data/market-seed-plan.json");
  writeFileSync(planPath, JSON.stringify({ ...SAMPLE_PLAN, unsafe_before_1_6: ["LegacyUnsafe"] }));
  writeFileSync(join(config.repoRoot, "runtime/generated/image-tags.env"), "DUNE_WORLD_IMAGE_TAG=2181988-0-shipping\n");
  assert.deepEqual(readExcludedTemplateIds(config).sort(), ["LegacyUnsafe", "PolarThing", "ProcessedIce", "SolarisCoin"]);
  assert.deepEqual(marketContentPackStatus(config), []);
  assert.equal(marketCategoryMaskForBuild("T6_Augment_Example_Schematic", "schematic", 0x04060000, false), 0x04040000);
  assert.equal(marketCategoryMaskForBuild("T6_Augment_Example", "equippable", 0x04050000, false), 0x04030000);
  assert.equal(marketCategoryMaskForBuild("T6_Augment_Example_Schematic", "schematic", 0x04060000, true), 0x04060000);
}));

test("switching a pack off and on keeps per-item overrides", withRepo((config) => {
  const overrides = { overrides: { PolarThing: { 0: { enabled: false } } }, newItems: {} };
  saveMarketBotSettings(config, { contentPacks: ["1.6.0"] });
  const ids = mergeMarketSeedPlanWithOverrides(loadMarketSeedPlan(config), overrides, readExcludedTemplateIds(config)).rows.map((row) => row.templateId);
  assert.deepEqual(ids, ["WaterBottle"], "an item the admin disabled stays disabled");
}));

test("every content tag in the bundled plan is a known pack and the base plan still seeds without it", () => {
  const repoRoot = resolve(import.meta.dirname, "../../..");
  const plan = JSON.parse(readFileSync(join(repoRoot, "runtime/data/market-seed-plan.json"), "utf8"));
  const known = new Set(MARKET_CONTENT_PACKS.map((pack) => pack.id));
  const packOf = new Map();
  for (const row of plan.rows) {
    if (row.content !== undefined) assert.ok(known.has(row.content), `${row.template_id} ${row.content}`);
    if (packOf.has(row.template_id)) assert.equal(packOf.get(row.template_id), row.content, `${row.template_id} grades must share a pack`);
    packOf.set(row.template_id, row.content);
  }
  const tagged = [...packOf].filter(([, pack]) => pack === "1.6.0").map(([id]) => id);
  assert.equal(tagged.length, 321);
  const excluded = [...plan.unsafe_template_ids, ...tagged];
  const merged = mergeMarketSeedPlanWithOverrides(loadMarketSeedPlan({ repoRoot }), {}, excluded);
  const sql = buildMarketSeedSql(merged, { exchangeId: "42", priceMultiplier: 5 });
  assert.equal(merged.rows.length, plan.rows.filter((row) => !row.content).length);
  for (const id of tagged) assert.ok(!sql.includes(`'${id}'`), id);
});

test("vendor-only buyback defaults off and only an explicit true turns it on", withRepo((config) => {
  for (const raw of ['{"vendorOnlyBuyback":"true"}', '{"vendorOnlyBuyback":1}', "{not json", "{}"]) {
    writeRawSettings(config, raw);
    assert.equal(readMarketBotSettings(config).vendorOnlyBuyback, false, raw);
  }
  assert.throws(() => saveMarketBotSettings(config, { vendorOnlyBuyback: "yes" }), /vendorOnlyBuyback must be true or false/);
  assert.equal(saveMarketBotSettings(config, { vendorOnlyBuyback: true }).vendorOnlyBuyback, true);
  assert.equal(saveMarketBotSettings(config, { contentPacks: ["1.6.0"] }).vendorOnlyBuyback, true, "another save keeps it");
}));

test("vendor-only schematics start off and buyback skips them until the setting allows it", withRepo(async (config) => {
  const planPath = join(config.repoRoot, "runtime/data/market-seed-plan.json");
  writeFileSync(planPath, JSON.stringify({
    ...SAMPLE_PLAN,
    rows: [
      ...SAMPLE_PLAN.rows,
      { template_id: "VendorSchem", display_name: "Vendor Schematic", kind: "schematic", stack_size: 1, price: 5000, category_mask: 1, category_depth: 1, quality_level: 1, listings: 2, content: "1.6.0", enabled: false }
    ],
    vendor_pricing: { polar_cap_scrip_or_ice_templates: ["VendorSchem"] }
  }));
  saveMarketBotSettings(config, { contentPacks: ["1.6.0"] });
  saveBuybackSchedule(config, { exchangeId: "42" });
  const probes = [];
  const db = {
    query: async (sql) => { probes.push(String(sql?.text ?? sql)); return { rows: [{ eligible: "0" }] }; },
    transaction: async (fn) => fn(db)
  };
  const seededIds = () => mergeMarketSeedPlanWithOverrides(loadMarketSeedPlan(config), readMarketItemOverrides(config.repoRoot), readExcludedTemplateIds(config)).rows.map((row) => row.templateId);
  const probe = async () => { probes.length = 0; await probeBuybackEligibility(config, db, {}); return probes.join("\n"); };

  saveMarketItemOverrides(config.repoRoot, {});
  assert.ok(!seededIds().includes("VendorSchem"), "the bundled row starts off");
  assert.doesNotMatch(await probe(), /VendorSchem/);

  saveMarketItemOverrides(config.repoRoot, { overrides: { VendorSchem: { 1: { enabled: true, price: 7000 } } } });
  assert.ok(seededIds().includes("VendorSchem"), "switching the row on lists it");
  assert.doesNotMatch(await probe(), /VendorSchem/, "buyback still skips it");

  saveMarketBotSettings(config, { vendorOnlyBuyback: true });
  assert.match(await probe(), /'VendorSchem'/);
}));

test("the settings route requires market write permission", () => {
  assert.equal(actionForRoute("/api/exchange/market/settings", "POST"), "exchange:market-write");
});

test("market bot status reports the safety backup setting", withRepo(async (config) => {
  const db = { query: async () => ({ rows: [{ exists: true }] }) };
  assert.deepEqual((await marketBotStatus(config, db)).settings, { safetyBackups: true, contentPacks: [], vendorOnlyBuyback: false });
  disableBackups(config);
  assert.deepEqual((await marketBotStatus(config, db)).settings, { safetyBackups: false, contentPacks: [], vendorOnlyBuyback: false });
}));

test("reseed backs up by default and skips the backup when disabled", withRepo(async (config) => {
  saveMarketSeedSchedule(config, { exchangeId: "42" });
  const schedule = readSeedSchedule(config);
  const backups = [];
  const row = { listing_count: "4" };

  const first = await executeSeedRun(config, fakeDb, schedule, runDeps(backups, row));
  assert.deepEqual(backups, ["market-bot-seed"]);
  assert.equal(first.backupSkipped, false);
  assert.doesNotMatch(first.detail, /Safety backup skipped/);

  disableBackups(config);
  const second = await executeSeedRun(config, fakeDb, schedule, runDeps(backups, row));
  assert.deepEqual(backups, ["market-bot-seed"], "no second backup while disabled");
  assert.equal(second.status, "seeded", "the write still runs");
  assert.equal(second.backupSkipped, true);
  assert.match(second.detail, /Safety backup skipped: disabled in Market Bot settings\./);
}));

test("manual unseed backs up by default and skips the backup when disabled", withRepo(async (config) => {
  const backups = [];
  const row = { removed_listings: "3", removed_items: "3" };

  const first = await executeUnseedRun(config, fakeDb, "42", runDeps(backups, row));
  assert.deepEqual(backups, ["market-bot-unseed"]);
  assert.equal(first.backupSkipped, false);

  disableBackups(config);
  const second = await executeUnseedRun(config, fakeDb, "42", runDeps(backups, row));
  assert.deepEqual(backups, ["market-bot-unseed"], "no second backup while disabled");
  assert.equal(second.status, "unseeded");
  assert.equal(second.backupSkipped, true);
  assert.match(second.detail, /Safety backup skipped/);
}));
