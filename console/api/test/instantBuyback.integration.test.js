import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInstantBuybackRunner, instantBuybackView } from "../src/services/instantBuyback.js";
import { createInstantBuybackLedger, listInstantBuybackPurchases, pauseInstantBuyback, resumeInstantBuyback } from "../src/services/instantBuybackLedger.js";
import { marketBotSettingsPath } from "../src/services/marketBotSettings.js";
import { saveInstantBuyback } from "../src/services/instantBuybackConfig.js";
import { probeBuybackEligibility, refreshBuybackLog } from "../src/addonJobs.js";
import { createDb } from "../src/db.js";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { startTestConsole } from "../test-support/consoleHttp.js";

const SCHEMA = `
  create schema dune;
  create table dune.world_partition (partition_id bigint primary key);
  insert into dune.world_partition values (1);
  create table dune.actors (id bigserial primary key, class text not null, serial int, gas_attributes jsonb, properties jsonb, dimension_index int, partition_id bigint);
  create table dune.items (id bigint primary key, quality_level bigint, stack_size bigint not null);
  create table dune.dune_exchange_users (id bigserial primary key, owner_id bigint not null unique, solari_balance bigint not null default 0);
  create table dune.dune_exchange_orders (
    id bigserial primary key, revision bigint not null default 1, exchange_id bigint not null, owner_id bigint not null, item_id bigint,
    template_id text not null, category_mask int not null default 0, category_depth smallint not null default 0, access_point_id bigint not null default 1,
    is_npc_order boolean not null default false, item_price bigint not null, expiration_time bigint, durability_cur real not null default 1,
    durability_max real not null default 1, quality_level bigint not null default 0);
  create table dune.dune_exchange_sell_orders (order_id bigint primary key references dune.dune_exchange_orders(id) on delete cascade, initial_stack_size bigint not null);
  create table dune.dune_exchange_fulfilled_orders (order_id bigint not null references dune.dune_exchange_orders(id) on delete cascade, completion_type int not null, stack_size bigint not null, source_order_id bigint, original_order_id bigint);
  create function dune.dune_exchange_retrieve_solari_balance(bigint) returns bigint language sql as 'select solari_balance from dune.dune_exchange_users where owner_id = $1';
  create function dune.dune_exchange_modify_user_solari_balance(bigint, bigint) returns void language sql as
    'insert into dune.dune_exchange_users (owner_id, solari_balance) values ($1, $2) on conflict (owner_id) do update set solari_balance = dune.dune_exchange_users.solari_balance + $2';
`;

async function list(pool, id, { template = "KnownItem", price = 50, stack = 10, initial = stack, exchange = 77, grade = 0, npc = false, revision = 1 } = {}) {
  await pool.query("insert into dune.items values ($1, $2, $3)", [id + 1000, grade, stack]);
  await pool.query("insert into dune.dune_exchange_orders (id, revision, exchange_id, owner_id, item_id, template_id, is_npc_order, item_price, quality_level) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [id, revision, exchange, 2000 + id, id + 1000, template, npc, price, grade]);
  await pool.query("insert into dune.dune_exchange_sell_orders values ($1, $2)", [id, initial]);
}

const ITEMS = [{ templateId: "KnownItem", qualityLevel: 0, price: 100, enabled: true }];

function databaseUrl(database) {
  const cfg = pgConnectionConfig(database);
  const url = new URL(cfg.connectionString || `postgres://${encodeURIComponent(cfg.user)}:${encodeURIComponent(cfg.password)}@${cfg.host}:${cfg.port}`);
  url.pathname = `/${database}`;
  return url.toString();
}

// The Console's own database layer: it replaces errors and drops their codes.
function consoleDb(database, repoRoot) {
  const before = process.env.ADMIN_DATABASE_URL;
  process.env.ADMIN_DATABASE_URL = databaseUrl(database);
  try { return createDb({ repoRoot }); } finally {
    if (before === undefined) delete process.env.ADMIN_DATABASE_URL; else process.env.ADMIN_DATABASE_URL = before;
  }
}

// A bot with money, one catalog item, and a clean spending record.
async function market(t, namePrefix, run) {
  await withIsolatedDatabase(t, { namePrefix, unavailableLabel: "the Instant Buyback test", createFailLabel: "the Instant Buyback test" }, async (pool, database) => {
    await pool.query(SCHEMA);
    await pool.query("select setval('dune.dune_exchange_orders_id_seq', 5000)");
    await pool.query("insert into dune.actors (id, class) values (999, 'Revy')");
    await pool.query("insert into dune.dune_exchange_users (owner_id, solari_balance) values (999, 9000000000000)");
    const repoRoot = mkdtempSync(join(tmpdir(), "dune-instant-pg-"));
    mkdirSync(join(repoRoot, "runtime/data"), { recursive: true });
    writeFileSync(join(repoRoot, "runtime/data/admin-items.json"), JSON.stringify(["KnownItem", "SecondItem", "OtherItem"].map((id) => ({ id, name: id, category: "resources" }))));
    writeFileSync(join(repoRoot, "runtime/data/market-seed-plan.json"), JSON.stringify({ price_multiplier: 1, rows: ["KnownItem", "OtherItem"].map((id) => ({ template_id: id, display_name: id, kind: "resource", stack_size: 10, price: 100, category_mask: 1, category_depth: 1, quality_level: 0, listings: 1 })) }));
    const config = { repoRoot, mockMode: false };
    const db = consoleDb(database, repoRoot);
    const clock = { at: Date.parse("2026-12-22T10:00:00Z") };
    const errors = [];
    const context = {
      pool, db, config, clock, errors,
      save: (patch = {}) => saveInstantBuyback(config, { enabled: true, exchangeId: "77", dailyLimit: 1_000_000, hourlyPurchases: 100, items: ITEMS, ...patch }),
      runner: (over = db) => createInstantBuybackRunner(config, { getDb: () => over, now: () => clock.at, auditImpl() {}, log: { error: (message) => errors.push(message) } }),
      orders: async () => (await pool.query("select order_id::int as id from dune.dune_exchange_sell_orders order by 1")).rows.map((entry) => entry.id),
      paid: async () => (await pool.query("select f.original_order_id::int as id, o.owner_id::int as owner, o.item_price::int as price, f.stack_size::int as units from dune.dune_exchange_fulfilled_orders f join dune.dune_exchange_orders o on o.id = f.order_id order by 1")).rows,
      // What really left the bot's account, independent of the record.
      spent: async () => 9000000000000 - Number((await pool.query("select solari_balance::text as left from dune.dune_exchange_users where owner_id = 999")).rows[0].left),
      view: () => instantBuybackView(config, db)
    };
    try {
      await createInstantBuybackLedger(db);
      await run(context);
    } finally {
      await db.close();
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });
}

test("real PostgreSQL: Instant Buyback buys exactly the matching player listings", async (t) => {
  await market(t, "dune_instant_buyback", async ({ pool, db, config, save, runner, orders, paid, spent, view, errors }) => {
    await list(pool, 1);
    await list(pool, 2, { price: 101 });
    await list(pool, 3, { grade: 1 });
    await list(pool, 4, { exchange: 78 });
    await list(pool, 5, { npc: true });
    await list(pool, 6, { template: "OtherItem" });
    await list(pool, 7, { template: "SecondItem", price: 3, stack: 5000 });
    await list(pool, 8, { stack: 1, initial: 40 });
    await list(pool, 9, { stack: 4, initial: 100, revision: 2 });
    await list(pool, 10, { stack: 1, initial: 100, revision: 3 });
    save({ items: [...ITEMS, { templateId: "SecondItem", qualityLevel: 0, price: 3, enabled: true }] });

    // The scheduled buyback leaves the instant items alone and says why.
    const settings = { exchangeId: "77", priceMultiplier: 1, buybackPercent: 100, buybackPriceBasis: "seeded", maxBuys: 10 };
    const probe = await probeBuybackEligibility(config, db, settings);
    assert.equal(probe.eligible, 2, "OtherItem and the grade that is not on the instant list");
    assert.equal(probe.unknownTemplate, 0);
    const log = await refreshBuybackLog(config, db, settings);
    const first = log.entries.find((entry) => entry.orderId === "1");
    assert.deepEqual([first.resultLabel, first.maxUnitPrice], ["instant buyback", "100"]);

    // Two consoles racing for the same rows still buy each listing once.
    await Promise.all([runner().tick(), runner().tick()]);
    assert.deepEqual(await orders(), [2, 3, 4, 5, 6, 10]);
    assert.deepEqual(await paid(), [
      { id: 1, owner: 2001, price: 50, units: 10 },
      { id: 7, owner: 2007, price: 3, units: 5000 },
      { id: 8, owner: 2008, price: 50, units: 40 },
      { id: 9, owner: 2009, price: 50, units: 4 }
    ], "the asked price for the units that are really left");
    assert.equal((await pool.query("select count(*)::int as n from dune.items where id in (1001,1007,1008,1009)")).rows[0].n, 0);
    assert.equal(await spent(), 500 + 15000 + 2000 + 200);
    const shown = await view();
    assert.deepEqual(shown.today, { spent: "17700", purchases: 4, lastHour: 4 });
    assert.deepEqual([shown.recent.length, "sellerActorId" in shown.recent[0]], [4, false]);
    assert.deepEqual(shown.elsewhere, { exchangeId: "78", listings: 1 }, "listing 4 would match on its own exchange");
    save({ exchangeId: "78" });
    assert.equal((await view()).elsewhere, null, "what is left on 77 is too expensive, another grade or an NPC listing");
    const exported = await listInstantBuybackPurchases(db, 1);
    assert.deepEqual(exported.rows.map((entry) => entry.orderId).sort(), ["1", "7", "8", "9"]);
    assert.deepEqual([exported.rows.at(-1).sellerActorId, exported.rows.at(-1).maxUnitPrice], ["2001", "100"]);
    assert.deepEqual(errors, []);
  });
});

test("real PostgreSQL: the daily limit holds across restarts, concurrent runners and failed purchases", async (t) => {
  await market(t, "dune_instant_limit", async ({ pool, db, save, runner, orders, spent, view, clock, errors }) => {
    save({ dailyLimit: 500 });
    await list(pool, 1, { price: 100, stack: 3 });
    await runner().tick();
    assert.equal(await spent(), 300);

    // A new process has nothing but the database to go by.
    await list(pool, 2, { price: 100, stack: 3 });
    await runner().tick();
    await Promise.all(Array.from({ length: 4 }, () => runner().tick()));
    assert.equal(await spent(), 300, "300 more would exceed the limit of 500");
    assert.deepEqual(await orders(), [2]);

    // The connection dies after the purchase but before the commit.
    await list(pool, 3, { price: 100, stack: 1 });
    const dying = { ...db, transaction: (fn) => db.transaction(async (tx) => { await fn(tx); throw new Error("connection lost"); }) };
    await runner(dying).tick();
    assert.equal(await spent(), 300, "neither bought nor recorded");
    assert.equal((await view()).today.spent, "300");
    assert.deepEqual(await orders(), [2, 3]);
    assert.match(errors.at(-1), /connection lost/);

    // Many runners and listings: exactly up to the limit, never above it.
    for (let id = 10; id < 20; id += 1) await list(pool, id, { price: 50, stack: 1 });
    await Promise.all(Array.from({ length: 6 }, () => runner().tick()));
    clock.at += 60_000;
    await runner().tick();
    assert.equal(await spent(), 500);
    assert.equal((await view()).today.spent, "500");

    // The next UTC day starts a new budget.
    await pool.query("update console_instant_buyback.purchases set day = day - 1");
    await pool.query("update console_instant_buyback.days set day = day - 1");
    await runner().tick();
    assert.equal(await spent(), 1000);
    assert.equal((await view()).today.spent, "500");
  });
});

test("real PostgreSQL: a missing or wrong spending record stops purchases until an admin acts", async (t) => {
  await market(t, "dune_instant_record", async ({ pool, db, save, runner, spent, view }) => {
    save({ dailyLimit: 500 });
    await list(pool, 1, { price: 100, stack: 3 });
    await runner().tick();
    await list(pool, 2, { price: 100, stack: 1 });

    await pool.query("update console_instant_buyback.days set spent = 0");
    await runner().tick();
    assert.equal(await spent(), 300);
    assert.equal((await view()).paused.reason, "mismatch");
    await resumeInstantBuyback(db);
    assert.equal((await view()).today.spent, "300", "resuming counts the recorded purchases");
    await runner().tick();
    assert.equal(await spent(), 400);

    await list(pool, 3, { price: 100, stack: 1 });
    await pool.query("delete from console_instant_buyback.days");
    await runner().tick();
    assert.equal(await spent(), 400);
    assert.equal((await view()).paused.reason, "mismatch");

    await pool.query("drop schema console_instant_buyback cascade");
    const stopped = runner();
    await stopped.tick();
    assert.equal(await spent(), 400);
    assert.match(stopped.problem().lastError, /spending record .* missing/);
    const shown = await view();
    assert.deepEqual([shown.ledger, shown.today], ["missing", null]);
    await assert.rejects(resumeInstantBuyback(db), /spending record .* missing/);
    await assert.rejects(pauseInstantBuyback(db), /spending record .* missing/);
    assert.deepEqual(await listInstantBuybackPurchases(db, 7), { truncated: false, rows: [] });
  });
});

test("real PostgreSQL: reaching the hourly limit pauses immediately even on the last listing", async (t) => {
  await market(t, "dune_instant_boundary", async ({ pool, save, runner, spent, orders, view }) => {
    save({ hourlyPurchases: 1 });
    await list(pool, 1, { price: 10, stack: 1 });
    await runner().tick();
    assert.equal(await spent(), 10);
    assert.equal((await view()).paused?.reason, "burst");
    await pool.query("update console_instant_buyback.purchases set bought_at = clock_timestamp() - interval '2 hours'");
    await list(pool, 2, { price: 10, stack: 1 });
    await runner().tick();
    assert.deepEqual(await orders(), [2], "waiting an hour is not a substitute for Resume");
  });
});

test("real PostgreSQL: a burst pauses the bot, and Pause waits for a running purchase", async (t) => {
  await market(t, "dune_instant_pause", async ({ pool, db, save, runner, spent, orders, view }) => {
    save({ hourlyPurchases: 3 });
    for (let id = 1; id <= 5; id += 1) await list(pool, id, { price: 10, stack: 1 });
    await runner().tick();
    assert.equal(await spent(), 30);
    assert.equal((await view()).paused.reason, "burst");
    await runner().tick();
    assert.deepEqual(await orders(), [4, 5]);
    await resumeInstantBuyback(db);
    assert.equal((await view()).paused, null);
    await runner().tick();
    assert.deepEqual(await orders(), []);

    // A purchase holds its transaction open while an admin presses Pause.
    await list(pool, 20, { price: 10, stack: 1 });
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let bought;
    const reached = new Promise((resolve) => { bought = resolve; });
    const slow = { ...db, transaction: (fn) => db.transaction(async (tx) => { const result = await fn(tx); bought(); await held; return result; }) };
    const purchase = runner(slow).tick();
    await reached;
    let paused = false;
    const pausing = pauseInstantBuyback(db).then(() => { paused = true; });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(paused, false, "Pause has to wait");
    release();
    await Promise.all([purchase, pausing]);
    assert.equal(await spent(), 60);
    await list(pool, 21, { price: 10, stack: 1 });
    await runner().tick();
    assert.deepEqual(await orders(), [21], "nothing is bought once Pause has answered");
    assert.equal((await view()).paused.reason, "operator");
  });
});

test("real PostgreSQL: restore blocks new and in-flight purchases until a verified pause and Resume", async (t) => {
  await market(t, "dune_instant_restore", async ({ pool, db, config, save, runner, orders, view }) => {
    save();
    await list(pool, 1);
    const marker = join(config.repoRoot, "runtime/backups/.instant-buyback-restore");
    mkdirSync(join(config.repoRoot, "runtime/backups"));
    const previous = (await view()).revision;
    // Begin the restore between the probe and the guarded write.
    const worker = runner({ ...db, transaction(fn) {
      writeFileSync(marker, "pending firstRestore");
      return db.transaction(fn);
    } });
    await worker.tick();
    assert.deepEqual(await orders(), [1]);
    for (const state of ["pending firstRestore", "", "broken"]) {
      writeFileSync(marker, state);
      await runner().tick();
      assert.deepEqual(await orders(), [1], "a fresh runner must stay stopped");
      assert.equal((await view()).ledger, "restore-pending");
    }

    // Exercise the exact restore SQL including its pre-ledger and empty-row paths.
    const script = readFileSync(new URL("../../../runtime/scripts/db.sh", import.meta.url), "utf8");
    const sql = script.split("pause_instant_buyback_after_restore() {")[1].split("-q -c '")[1].split("' >/dev/null")[0];
    await pool.query(sql);
    writeFileSync(marker, "ready firstRestore");
    assert.notEqual((await view()).revision, previous);
    assert.equal((await view()).paused.reason, "restore");
    await runner().tick();
    assert.deepEqual(await orders(), [1]);
    await resumeInstantBuyback(db);
    await runner().tick();
    assert.deepEqual(await orders(), []);
    await pool.query("delete from console_instant_buyback.guard");
    await assert.rejects(pool.query(sql), /Missing Instant Buyback guard row/);
    await pool.query("drop schema console_instant_buyback cascade");
    await pool.query(sql);
    await list(pool, 2);
    await runner().tick();
    assert.equal((await view()).ledger, "missing");
    assert.deepEqual(await orders(), [2]);
  });
});

test("real HTTP: turning on takes one backup first, and nothing starts when it fails", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_instant_http", unavailableLabel: "the Instant Buyback HTTP test", createFailLabel: "the Instant Buyback HTTP test" }, async (pool, database) => {
    await pool.query(SCHEMA);
    await pool.query("select setval('dune.dune_exchange_orders_id_seq', 5000)");
    await pool.query("insert into dune.actors (id, class) values (999, 'Revy')");
    await pool.query("insert into dune.dune_exchange_users (owner_id, solari_balance) values (999, 1000000)");
    await list(pool, 1, { price: 100, stack: 3 });
    const repoRoot = mkdtempSync(join(tmpdir(), "dune-instant-http-"));
    for (const dir of ["runtime/data", "runtime/scripts", "console/web/dist"]) mkdirSync(join(repoRoot, dir), { recursive: true });
    writeFileSync(join(repoRoot, "VERSION"), "test\n");
    writeFileSync(join(repoRoot, "runtime/data/admin-items.json"), JSON.stringify([{ id: "KnownItem", name: "KnownItem", category: "resources" }]));
    writeFileSync(join(repoRoot, "runtime/data/market-seed-plan.json"), JSON.stringify({ price_multiplier: 1, rows: [] }));
    // Stands in for the dune command: logs each backup and fails on request.
    const script = join(repoRoot, "runtime/scripts/dune");
    writeFileSync(script, '#!/bin/sh\n[ "$1 $2" = "db backup" ] || exit 0\necho "$DB_BACKUP_ORIGIN" >> backups.log\n[ ! -e fail-backup ]\n');
    chmodSync(script, 0o755);
    const backups = () => existsSync(join(repoRoot, "backups.log")) ? readFileSync(join(repoRoot, "backups.log"), "utf8").trim().split("\n") : [];
    const orders = async () => (await pool.query("select order_id::int as id from dune.dune_exchange_sell_orders order by 1")).rows.map((entry) => entry.id);

    const { ready, stop, getOutput } = startTestConsole({
      DUNE_DOCKER_DIR: repoRoot, ADMIN_AUTH_DISABLED: "1", ADMIN_STATIC_DIR: join(repoRoot, "console/web/dist"),
      ADMIN_DATABASE_URL: databaseUrl(database)
    });
    try {
      const base = await ready;
      const call = async (path, body) => {
        const response = await fetch(`${base}/api/exchange/market/instant-buyback${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
      };
      const until = async (check) => {
        for (let i = 0; i < 60; i += 1) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
        assert.fail(`Condition not met.\n${getOutput()}`);
      };
      const settings = { enabled: true, exchangeId: "77", dailyLimit: 500, hourlyPurchases: 100, items: ITEMS };

      const initial = await call("");
      assert.deepEqual([initial.status, initial.body.enabled], [200, false], "off by default");
      assert.equal((await call("", { ...settings, dailyLimit: 0 })).status, 400);
      assert.deepEqual(backups(), [], "refused settings take no backup");

      writeFileSync(join(repoRoot, "fail-backup"), "");
      assert.ok((await call("", settings)).status >= 400);
      assert.equal((await call("")).body.enabled, false);
      assert.deepEqual(await orders(), [1]);

      assert.equal((await call("")).body.ledger, "missing", "a failed backup does not initialize the ledger");
      rmSync(join(repoRoot, "fail-backup"));
      const on = await call("", settings);
      assert.equal(on.status, 200, JSON.stringify(on.body));
      assert.deepEqual([on.body.enabled, on.body.ledger], [true, "ready"]);
      assert.deepEqual(backups(), ["instant-buyback", "instant-buyback"]);
      await until(async () => (await orders()).length === 0);

      const stale = initial.body.revision;
      assert.equal((await call("", { ...settings, revision: stale })).status, 409);
      assert.equal((await call("", { ...settings, dailyLimit: 5000 })).status, 200);
      assert.equal(backups().length, 2, "changing settings while it runs takes no further backup");

      assert.equal((await call("/pause", {})).body.paused.reason, "operator");
      await list(pool, 2, { price: 100, stack: 1 });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.deepEqual(await orders(), [2]);
      assert.equal((await call("/resume", {})).body.paused, null);
      await until(async () => (await orders()).length === 0);
      assert.equal(backups().length, 2, "purchases and Resume do not take backups");
      const { rows } = (await call("/purchases?days=1")).body;
      assert.deepEqual(rows.map((entry) => [entry.orderId, entry.total]), [["2", "100"], ["1", "300"]]);

      assert.equal((await call("", { ...settings, enabled: false })).body.enabled, false);
      await list(pool, 3, { price: 100, stack: 1 });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.deepEqual(await orders(), [3], "nothing is bought once it is off");

      // Hold activation between the safety backup and the settings write.
      // A parallel edit must survive even if the first request passed its
      // initial revision check and is now waiting for the ledger.
      const off = (await call("")).body;
      const lock = await pool.connect();
      let enabling;
      try {
        await lock.query("begin");
        await lock.query("select pg_advisory_xact_lock(hashtext('console_instant_buyback'))");
        enabling = call("", { ...settings, revision: off.revision });
        await until(async () => (await pool.query(
          "select 1 from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())"
        )).rowCount > 0);
        // A second admin enabling the same revision must not start another
        // dump or wait for the ledger. Make a stray dump fail immediately.
        const attempts = backups().length;
        writeFileSync(join(repoRoot, "fail-backup"), "");
        const duplicate = await call("", { ...settings, revision: off.revision });
        rmSync(join(repoRoot, "fail-backup"));
        assert.equal(duplicate.status, 409);
        assert.equal(backups().length, attempts, "only the first activation takes a backup");
        const changed = await call("", { ...settings, revision: off.revision, enabled: false, dailyLimit: 150 });
        assert.equal(changed.status, 200);
      } finally {
        await lock.query("rollback");
        lock.release();
      }
      assert.equal((await enabling).status, 409);
      const latest = (await call("")).body;
      assert.deepEqual([latest.enabled, latest.dailyLimit], [false, 150]);

      const marker = join(repoRoot, "runtime/backups/.instant-buyback-restore");
      mkdirSync(join(repoRoot, "runtime/backups"), { recursive: true });
      writeFileSync(marker, "pending firstRestore");
      const count = backups().length;
      assert.equal((await call("", settings)).status, 409);
      assert.equal((await call("/resume", {})).status, 409);
      assert.equal(backups().length, count);
      writeFileSync(marker, "ready firstRestore");
      assert.equal((await call("", { ...settings, revision: latest.revision })).status, 409, "reject pre-restore settings");
      writeFileSync(marketBotSettingsPath({ repoRoot }), JSON.stringify({ safetyBackups: false }));
      assert.equal((await call("", settings)).status, 200);
      assert.equal(backups().length, count, "the global opt-out also covers activation");
    } finally {
      await stop();
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});
