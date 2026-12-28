import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actionForRoute } from "../src/actions.js";
import { buildInstantBuybackProbeSql, buildInstantBuybackSql, createInstantBuybackRunner, instantBuybackView, listInstantBuybackCatalog } from "../src/services/instantBuyback.js";
import { LEDGER_MISSING } from "../src/services/instantBuybackLedger.js";
import { activeInstantBuybackItems, checkInstantBuyback, instantBuybackPath, instantBuybackRevision, readInstantBuyback, saveInstantBuyback } from "../src/services/instantBuybackConfig.js";

const ITEM = { templateId: "KnownItem", qualityLevel: 0, price: 100, enabled: true };
const ON = { enabled: true, exchangeId: "77", dailyLimit: 1000, hourlyPurchases: 100, items: [ITEM] };
const LIMITS = { dailyLimit: 1000, hourlyPurchases: 100 };

function withRepo(fn) {
  return async () => {
    const repoRoot = mkdtempSync(join(tmpdir(), "dune-instant-buyback-"));
    mkdirSync(join(repoRoot, "runtime/data"), { recursive: true });
    const data = (name, value) => writeFileSync(join(repoRoot, "runtime/data", name), JSON.stringify(value));
    data("admin-items.json", [
      { id: "KnownItem", name: "Known Item", category: "resources", source: "Resources" },
      { id: "ProcessedIce", name: "Processed Ice", category: "resources", source: "Resources" },
      { id: "SolarisCoin", name: "Solari", category: "resources", source: "Resources" },
      { id: "GameBlocked", name: "Game Blocked", category: "resources", source: "Resources" },
      { id: "SomeContract", name: "Some Contract", category: "contracts", source: "Contracts" }
    ]);
    data("market-seed-plan.json", { price_multiplier: 1, unsafe_template_ids: ["PlanUnsafe"], rows: [] });
    data("market-exchange-exclusions.json", { game: ["GameBlocked"], consoleAdditions: [{ id: "ProcessedIce" }, { id: "SolarisCoin" }] });
    try { await fn({ repoRoot, mockMode: false }, data); } finally { rmSync(repoRoot, { recursive: true, force: true }); }
  };
}

const row = (id, price, stack) => ({ order_id: String(id), seller_actor_id: "5", template_id: "KnownItem", quality_level: 0, item_price: String(price), stack_size: String(stack) });

function fakeDb(batches = []) {
  const db = {
    probes: [], sweeps: [], error: null, guard: true, pause: "",
    async query(sql) {
      if (sql.includes("to_regclass")) return { rows: [{ missing: db.dropped === true }], fields: [] };
      if (db.error) throw db.error;
      db.probes.push(sql);
      return { rows: db.guard ? [{ found: !db.pause && batches.length > 0 }] : [], fields: [] };
    },
    async transaction(fn) {
      return fn({ query: async (sql) => {
        if (sql.startsWith("SELECT pause_reason")) return { rows: db.pause ? [{ pause_reason: db.pause }] : [], fields: [] };
        if (!sql.includes("instant_buy_log")) return { rows: [{ exists: false }], fields: [] };
        db.sweeps.push(sql);
        return { rows: batches.shift() || [], fields: [] };
      } });
    }
  };
  return db;
}

function runnerFor(config, db, extra = {}) {
  const clock = { at: Date.parse("2026-12-22T10:00:00Z") };
  const audits = [];
  const runner = createInstantBuybackRunner(config, { getDb: () => db, now: () => clock.at, auditImpl: (_c, _r, _a, detail) => audits.push(detail), log: { error() {} }, ...extra });
  return { runner, clock, audits };
}

test("Instant Buyback routes use the market permissions", () => {
  assert.equal(actionForRoute("/api/exchange/market/instant-buyback", "GET"), "exchange:market");
  assert.equal(actionForRoute("/api/exchange/market/instant-buyback/catalog", "GET"), "exchange:market");
  assert.equal(actionForRoute("/api/exchange/market/instant-buyback/purchases", "GET"), "exchange:market");
  for (const path of ["", "/pause", "/resume"]) assert.equal(actionForRoute(`/api/exchange/market/instant-buyback${path}`, "POST"), "exchange:market-write");
});

test("settings are off by default and a damaged file buys nothing", withRepo((config) => {
  assert.equal(readInstantBuyback(config).enabled, false);
  saveInstantBuyback(config, ON);
  assert.equal(activeInstantBuybackItems(config, "77").length, 1);
  assert.equal(activeInstantBuybackItems(config, "78").length, 0, "another exchange keeps the scheduled buyback");
  writeFileSync(instantBuybackPath(config), JSON.stringify({ ...ON, items: [{ ...ITEM, price: "1; drop table" }] }));
  assert.deepEqual(readInstantBuyback(config), { enabled: false, exchangeId: "", dailyLimit: 0, hourlyPurchases: 100, items: [] });
}));

test("currencies and items the game keeps off the Exchange cannot be bought", withRepo(async (config, data) => {
  assert.deepEqual(listInstantBuybackCatalog(config).map((item) => item.id), ["KnownItem"]);
  for (const templateId of ["ProcessedIce", "SolarisCoin", "GameBlocked", "PlanUnsafe"]) {
    assert.throws(() => saveInstantBuyback(config, { ...ON, items: [{ ...ITEM, templateId }] }), /cannot be traded/, templateId);
  }
  assert.throws(() => saveInstantBuyback(config, { ...ON, items: [{ ...ITEM, templateId: "SomeContract" }] }), /category/);
  assert.throws(() => saveInstantBuyback(config, { ...ON, items: [{ ...ITEM, templateId: "Nope" }] }), /not found/);

  saveInstantBuyback(config, ON);
  data("market-exchange-exclusions.json", { game: ["GameBlocked", "KnownItem"], consoleAdditions: [] });
  assert.deepEqual(activeInstantBuybackItems(config), [], "a later game build that blocks it wins over the saved list");
  assert.equal((await instantBuybackView(config, fakeDb())).items[0].blocked, true);
  assert.equal(saveInstantBuyback(config, { ...ON, items: [{ ...ITEM, enabled: false }] }).items.length, 1, "it may stay in the list while it is off");
}));

test("the runner and tab also block saved items that have become ineligible in the catalog", withRepo(async (config, data) => {
  saveInstantBuyback(config, ON);
  data("admin-items.json", [{ id: "KnownItem", name: "Known Item", category: "contracts" }]);
  assert.deepEqual(activeInstantBuybackItems(config), []);
  assert.equal((await instantBuybackView(config, fakeDb())).items[0].blocked, true);
  assert.doesNotThrow(() => saveInstantBuyback(config, { ...ON, enabled: false, items: [{ ...ITEM, enabled: false }] }));
  data("admin-items.json", [{ id: "AnotherItem", name: "Another Item", category: "resources" }]);
  writeFileSync(instantBuybackPath(config), JSON.stringify(ON));
  assert.deepEqual(activeInstantBuybackItems(config), []);
  assert.equal((await instantBuybackView(config, fakeDb())).items[0].blocked, true);
}));

test("vendor-only schematics need the same switch as in the scheduled buyback", withRepo(async (config, data) => {
  data("market-seed-plan.json", { price_multiplier: 1, rows: [], vendor_pricing: { polar_cap_scrip_or_ice_templates: ["KnownItem"] } });
  const allow = (value) => { mkdirSync(join(config.repoRoot, "runtime/generated/market-bot"), { recursive: true }); writeFileSync(join(config.repoRoot, "runtime/generated/market-bot/settings.json"), JSON.stringify({ vendorOnlyBuyback: value })); };
  assert.throws(() => saveInstantBuyback(config, ON), /only for Processed Ice or House Scrip/);
  assert.deepEqual(listInstantBuybackCatalog(config), []);
  allow(true);
  saveInstantBuyback(config, ON);
  assert.equal(listInstantBuybackCatalog(config).length, 1);
  assert.equal(activeInstantBuybackItems(config).length, 1);
  allow(false);
  assert.deepEqual(activeInstantBuybackItems(config), [], "switching it off later stops purchases");
  const [item] = (await instantBuybackView(config, fakeDb())).items;
  assert.deepEqual([item.blocked, item.vendorOnly], [true, true]);
}));

test("settings saved while a purchase waits for its lock win", withRepo(async (config) => {
  saveInstantBuyback(config, ON);
  const db = fakeDb([[row(1, 60, 10)]]);
  const transaction = db.transaction;
  db.transaction = async (fn) => { saveInstantBuyback(config, { ...ON, enabled: false }); return transaction(fn); };
  const { runner, audits } = runnerFor(config, db);
  await runner.tick();
  assert.deepEqual([db.sweeps.length, audits.length], [0, 0]);
}));

test("invalid settings are refused", withRepo((config) => {
  const refuse = (patch, message) => assert.throws(() => saveInstantBuyback(config, { ...ON, ...patch }), message);
  refuse({ exchangeId: "" }, /Select an exchange/);
  refuse({ exchangeId: "1 or 1=1" }, /exchangeId/);
  refuse({ enabled: "yes" }, /true or false/);
  refuse({ dailyLimit: -1 }, /Daily Solari limit/);
  refuse({ dailyLimit: 0 }, /Set a daily Solari limit/);
  refuse({ hourlyPurchases: 0 }, /Purchases per hour/);
  assert.throws(() => checkInstantBuyback(config, { ...ON, dailyLimit: undefined }), /Set a daily Solari limit/);
  refuse({ items: [ITEM, ITEM] }, /listed twice/);
  refuse({ items: [{ ...ITEM, price: 0 }] }, /price/);
  refuse({ items: [{ ...ITEM, price: 1.5 }] }, /price/);
  refuse({ items: [{ ...ITEM, qualityLevel: 6 }] }, /grade/);
  assert.throws(() => saveInstantBuyback(config, null), /JSON object/);
  assert.equal(existsSync(instantBuybackPath(config)), false);
}));

test("the runner touches the database only while there is something to buy for", withRepo(async (config) => {
  const db = fakeDb();
  const { runner } = runnerFor(config, db);
  await runner.tick();
  assert.equal(db.probes.length, 0, "off");
  saveInstantBuyback(config, { ...ON, items: [{ ...ITEM, enabled: false }] });
  await runner.tick();
  assert.equal(db.probes.length, 0, "no active item");
  saveInstantBuyback(config, ON);
  await runner.tick();
  assert.equal(db.probes.length, 1, "a save takes effect on the next tick");
  assert.equal(db.sweeps.length, 0, "nothing listed, so nothing is written");
}));

test("purchases are audited, and an automatic pause is reported once", withRepo(async (config) => {
  saveInstantBuyback(config, ON);
  const db = fakeDb([[row(1, 60, 10)], [], [], []]);
  let purchases = 0;
  const { runner, clock, audits } = runnerFor(config, db, { onPurchase: () => { purchases += 1; } });
  await runner.tick();
  assert.equal(purchases, 1);
  assert.deepEqual(audits.map((entry) => [entry.purchased, entry.totalSolari, entry.backupSkipped]), [[1, "600", true]]);

  // The purchase itself finds the hourly limit reached and pauses.
  const transaction = db.transaction;
  db.transaction = async (fn) => { db.pause = "burst"; return transaction(fn); };
  for (let second = 0; second < 3; second += 1) { clock.at += 1000; await runner.tick(); }
  assert.deepEqual(audits.slice(1).map((entry) => entry.paused), ["burst"]);
  assert.equal(db.sweeps.length, 2, "only the probe runs while it is paused");
}));

test("without its spending record the runner buys nothing and says so", withRepo(async (config) => {
  saveInstantBuyback(config, ON);
  for (const breakIt of [(db) => { db.guard = false; }, (db) => { db.error = new Error("relation does not exist"); db.dropped = true; }]) {
    const db = fakeDb([[row(1, 1, 1)]]);
    breakIt(db);
    const { runner } = runnerFor(config, db);
    await runner.tick();
    assert.equal(db.sweeps.length, 0);
    assert.equal(runner.problem().lastError, LEDGER_MISSING);
    const view = await instantBuybackView(config, db, { problem: runner.problem() });
    assert.deepEqual([view.ledger, view.today, view.enabled], ["missing", null, true], "unknown spending is never shown as zero");
  }
}));

test("a database problem is reported once, backs off and clears itself", withRepo(async (config) => {
  saveInstantBuyback(config, ON);
  const db = fakeDb();
  db.error = new Error("connect ECONNREFUSED");
  const { runner, clock, audits } = runnerFor(config, db);
  await runner.tick();
  clock.at += 1000;
  db.error = null;
  await runner.tick();
  assert.equal(db.probes.length, 0, "still backing off");
  assert.match(runner.problem().lastError, /ECONNREFUSED/);
  db.error = new Error("connect ECONNREFUSED");
  clock.at += 30_000;
  await runner.tick();
  assert.equal(audits.length, 1);
  db.error = null;
  clock.at += 30_000;
  await runner.tick();
  assert.equal(runner.problem().lastError, "");
}));

test("a locked listing is tried again on the next tick, and slower only if it stays locked", withRepo(async (config) => {
  saveInstantBuyback(config, ON);
  const once = fakeDb([[], [row(1, 1, 1)]]);
  const first = runnerFor(config, once);
  await first.runner.tick();
  first.clock.at += 1000;
  await first.runner.tick();
  assert.equal(first.audits.filter((entry) => entry.purchased === 1).length, 1);

  const stuck = fakeDb(Array.from({ length: 10 }, () => []));
  const { runner, clock } = runnerFor(config, stuck);
  for (let second = 0; second < 8; second += 1) {
    await runner.tick();
    clock.at += 1000;
  }
  assert.equal(stuck.sweeps.length, 5, "pauses after five empty runs");
  clock.at += 5000;
  await runner.tick();
  assert.equal(stuck.sweeps.length, 6);
}));

test("a running reseed only delays the purchase until the bot exists", withRepo(async (config) => {
  saveInstantBuyback(config, ON);
  const db = fakeDb([[row(1, 1, 1)]]);
  let hasBot = false;
  const query = db.query;
  db.query = async (sql) => sql.includes("'Revy'") ? { rows: [{ found: hasBot }], fields: [] } : query(sql);
  const { runner } = runnerFor(config, db, { marketJobRunning: () => true });
  await runner.tick();
  assert.equal(db.sweeps.length, 0);
  hasBot = true;
  await runner.tick();
  assert.equal(db.sweeps.length, 1);
}));

test("the revision follows the settings and the SQL quotes and validates its input", withRepo((config) => {
  const before = instantBuybackRevision(readInstantBuyback(config));
  saveInstantBuyback(config, ON);
  assert.notEqual(instantBuybackRevision(readInstantBuyback(config)), before);
  assert.match(buildInstantBuybackSql([{ ...ITEM, templateId: "O'Item" }], "77", LIMITS), /'O''Item'::text/);
  assert.throws(() => buildInstantBuybackProbeSql([ITEM], "77; drop", LIMITS), /exchangeId/);
  for (const build of [buildInstantBuybackProbeSql, buildInstantBuybackSql]) {
    assert.throws(() => build([ITEM], "77", { dailyLimit: 0, hourlyPurchases: 100 }), /daily limit/, "there is no unlimited mode");
  }
}));
