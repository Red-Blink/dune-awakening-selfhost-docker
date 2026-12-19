import test from "node:test";
import assert from "node:assert/strict";
import { ensureExchangeHistory, exchangeHistoryInternals, exchangeTransactionOverview, listExchangeTransactions } from "../src/services/exchangeHistory.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const SCHEMA = `
  create schema dune;
  create table dune.actors (
    id bigint primary key,
    owner_account_id bigint,
    class text
  );
  create table dune.player_state (
    account_id bigint primary key,
    character_name text
  );
  create table dune.dune_exchange_orders (
    id bigint primary key,
    exchange_id bigint not null,
    owner_id bigint not null references dune.actors(id),
    template_id text not null,
    item_price bigint not null,
    quality_level bigint not null default 0,
    durability_cur real not null default 1,
    durability_max real not null default 1,
    is_npc_order boolean not null default false
  );
  create table dune.dune_exchange_fulfilled_orders (
    order_id bigint not null references dune.dune_exchange_orders(id) on delete cascade,
    completion_type integer not null,
    stack_size bigint not null check (stack_size > 0),
    source_order_id bigint references dune.dune_exchange_orders(id) on delete set null,
    original_order_id bigint
  );
  insert into dune.actors values (100, 1000, 'Player'), (200, 2000, 'Player');
  insert into dune.player_state values (1000, 'Seller One'), (2000, 'Buyer Two');
  insert into dune.dune_exchange_orders
    (id, exchange_id, owner_id, template_id, item_price, quality_level, durability_cur, durability_max, is_npc_order)
  values
    (10, 77, 100, 'SpiceResidue', 100, 2, 0.75, 1, false),
    (20, 77, 100, 'SpiceResidue', 100, 2, 0.75, 1, false),
    (21, 77, 200, 'WaterBottle', 50, 0, 1, 1, false);
`;

test("real PostgreSQL records inserts and only the positive delta of partial-sale updates", async (t) => {
  await withIsolatedDatabase(t, {
    namePrefix: "dune_exchange_history",
    unavailableLabel: "the Exchange transaction-history test"
  }, async (pool) => {
    await pool.query(SCHEMA);
    const db = pgTransactionalDb(pool);
    exchangeHistoryInternals.resetMigrationState(db);

    const capability = await ensureExchangeHistory(db, { force: true, env: {} });
    assert.deepEqual(capability, { supported: true, retentionDays: 0 });
    await ensureExchangeHistory(db, { force: true, env: {} });
    const triggers = await pool.query(`
      select count(*)::int as count from pg_trigger
      where tgrelid = 'dune.dune_exchange_fulfilled_orders'::regclass
        and tgname = 'console_market_history_capture' and not tgisinternal`);
    assert.equal(triggers.rows[0].count, 1, "reconciliation must remain idempotent");

    await pool.query(`
      insert into dune.dune_exchange_fulfilled_orders
        (order_id, source_order_id, original_order_id, completion_type, stack_size)
      values (20, 10, 10, 4, 3)`);
    await pool.query(`update dune.dune_exchange_fulfilled_orders set stack_size = 8 where order_id = 20`);
    await pool.query(`update dune.dune_exchange_fulfilled_orders set stack_size = 7 where order_id = 20`);

    const captured = await pool.query(`
      select event_kind, stack_size::text, cumulative_stack_size::text,
             owner_id::text, source_owner_id::text, original_owner_id::text
      from console_market_history.transactions
      order by id`);
    assert.deepEqual(captured.rows, [
      { event_kind: "insert", stack_size: "3", cumulative_stack_size: "3", owner_id: "100", source_owner_id: "100", original_owner_id: "100" },
      { event_kind: "update", stack_size: "5", cumulative_stack_size: "8", owner_id: "100", source_owner_id: "100", original_owner_id: "100" }
    ]);

    const result = await listExchangeTransactions(db, {
      hours: 0,
      botOwnerIds: ["100"],
      blacklist: [],
      repoRoot: ""
    });
    assert.equal(result.totalCount, 2);
    assert.ok(result.summary.firstCapturedAt);
    assert.deepEqual({ ...result.summary, firstCapturedAt: null }, {
      events: 2, units: "8", solari: "800",
      playerEvents: 0, botEvents: 2, npcEvents: 0,
      firstCapturedAt: null
    });
    assert.deepEqual(result.rows.map((row) => [row.units, row.partyType, row.ownerName]), [
      ["5", "bot", "Seller One"],
      ["3", "bot", "Seller One"]
    ]);
    const hidden = await listExchangeTransactions(db, { hours: 0, botOwnerIds: [], blacklist: ["100"] });
    assert.equal(hidden.totalCount, 0, "a blacklisted participant must hide the captured event");

    await pool.query(`update console_market_history.transactions
      set captured_at = case when event_kind = 'insert' then '2026-12-12T04:03:00.123456Z'::timestamptz
                             else '2026-12-12T05:03:00.123456Z'::timestamptz end,
          source_owner_id = 200`);
    const interval = { account: "2000", from: "2026-12-12T04:03:00.123456Z", to: "2026-12-12T05:03:00.123456Z" };
    const scoped = await listExchangeTransactions(db, { interval });
    assert.equal(scoped.totalCount, 1);
    assert.equal(scoped.summary.solari, "300");
    assert.equal(scoped.rows[0].ownerId, "100");
    assert.equal((await listExchangeTransactions(db, { interval, blacklist: ["200"] })).totalCount, 0);
    assert.equal((await listExchangeTransactions(db, { interval: { ...interval, account: "3000" } })).totalCount, 0);
    await assert.rejects(listExchangeTransactions(db, { interval: { ...interval, to: "2026-12-12T08:03:00.123456Z" } }), /Invalid Exchange transaction interval/);
  });
});

test("real PostgreSQL recorder failure never rejects the game-owned fulfilled-order insert", async (t) => {
  await withIsolatedDatabase(t, {
    namePrefix: "dune_exchange_history_isolation",
    unavailableLabel: "the Exchange transaction-history isolation test"
  }, async (pool) => {
    await pool.query(SCHEMA);
    const db = pgTransactionalDb(pool);
    exchangeHistoryInternals.resetMigrationState(db);
    await ensureExchangeHistory(db, { force: true, env: {} });

    // Simulate custom-schema damage after the trigger was installed. The
    // recorder emits a warning and returns NEW; it must not roll back gameplay.
    await pool.query(`drop table console_market_history.transactions`);
    await assert.doesNotReject(() => pool.query(`
      insert into dune.dune_exchange_fulfilled_orders
        (order_id, completion_type, stack_size)
      values (21, 9, 1)`));
    const fulfilled = await pool.query(`select count(*)::int as count from dune.dune_exchange_fulfilled_orders`);
    assert.equal(fulfilled.rows[0].count, 1);
  });
});

test("market history retention is opt-in and bounded", () => {
  assert.equal(exchangeHistoryInternals.retentionDays({}), 0);
  assert.equal(exchangeHistoryInternals.retentionDays({ ADMIN_MARKET_HISTORY_RETENTION_DAYS: "180" }), 180);
  assert.equal(exchangeHistoryInternals.retentionDays({ ADMIN_MARKET_HISTORY_RETENTION_DAYS: "6" }), 0);
  assert.equal(exchangeHistoryInternals.retentionDays({ ADMIN_MARKET_HISTORY_RETENTION_DAYS: "-1" }), 0);
  assert.equal(exchangeHistoryInternals.retentionDays({ ADMIN_MARKET_HISTORY_RETENTION_DAYS: "99999" }), 0);
});

test("the transaction overview matches the list for every period and filter", async (t) => {
  await withIsolatedDatabase(t, {
    namePrefix: "dune_exchange_history_overview",
    unavailableLabel: "the Exchange transaction-overview test"
  }, async (pool) => {
    await pool.query(SCHEMA);
    const db = pgTransactionalDb(pool);
    exchangeHistoryInternals.resetMigrationState(db);
    await ensureExchangeHistory(db, { force: true, env: {} });
    const add = (ago, order, template, owner, npc, units, price, exchange = 77, quality = 0) => pool.query(`
      insert into console_market_history.transactions
        (captured_at, event_kind, order_id, completion_type, stack_size, cumulative_stack_size, template_id, unit_price, quality_level, owner_id, owner_is_npc, exchange_id)
      values (current_timestamp - $1::interval, 'insert', $2, 1, $3, $3, $4, $5, $6, $7, $8, $9)`, [ago, order, units, template, price, quality, owner, npc, exchange]);
    await add("5 minutes", 1, "SpiceResidue", 100, false, 2, 100);
    await add("23 hours 55 minutes", 2, "WaterBottle", 200, false, 1, 50, 88, 2);
    await add("30 hours", 3, "SpiceResidue", 200, false, 4, 100);
    await add("6 days", 4, "SpiceResidue", 100, true, 1, 10);
    await add("10 days", 5, "WaterBottle", 100, false, 3, 50);
    await add("70 days", 6, "WaterBottle", 100, false, 9, 50);
    // Larger than a JavaScript safe integer: totals must stay exact text.
    await add("400 days", 7, "WaterBottle", 100, false, 3000000000, 4000000001);

    for (const timeZone of ["UTC", "Europe/Berlin", "Asia/Kolkata"]) {
      for (const hours of [24, 168, 720, 2160, 0]) {
        const list = await listExchangeTransactions(db, { hours });
        const overview = await exchangeTransactionOverview(db, { hours, timeZone });
        const events = overview.buckets.reduce((sum, bucket) => sum + bucket.player.events + bucket.bot.events + bucket.npc.events, 0);
        assert.equal(events, list.totalCount, `${hours} hours in ${timeZone}: every sale is in the chart`);
        assert.equal(overview.parties.all, list.totalCount);
        let selected = 0;
        for (const bucket of overview.buckets.filter((entry) => entry.player.events + entry.npc.events > 0)) {
          selected += (await listExchangeTransactions(db, { hours, since: bucket.from, until: bucket.to })).totalCount;
        }
        assert.equal(selected, list.totalCount, `${hours} hours in ${timeZone}: selecting bars covers every sale once`);
      }
    }

    const day = await exchangeTransactionOverview(db, { hours: 24 });
    assert.equal(day.unit, "hour");
    assert.deepEqual(day.previous, { events: 1, units: "4", solari: "400" });
    assert.deepEqual(day.exchangeIds, ["77", "88"]);
    const week = await exchangeTransactionOverview(db, { hours: 168, party: "player", botOwnerIds: ["200"] });
    assert.deepEqual(week.parties, { all: 4, player: 1, bot: 2, npc: 1 });
    assert.deepEqual(week.topItems.map((item) => [item.templateId, item.solari]), [["SpiceResidue", "200"]]);
    const all = await exchangeTransactionOverview(db, { hours: 0 });
    assert.equal(all.unit, "month");
    assert.equal(all.previous, null);
    assert.equal(all.topItems[0].solari, "12000000003000000650");

    const item = await listExchangeTransactions(db, { hours: 0, templateId: "SpiceResidue", ownerId: "200" });
    assert.deepEqual(item.rows.map((row) => row.orderId), ["3"]);
    assert.equal((await listExchangeTransactions(db, { hours: 0, templateId: "WaterBottle", quality: "2" })).totalCount, 1);
    assert.equal((await exchangeTransactionOverview(db, { hours: 0, blacklist: ["100"] })).parties.all, 2);
    await assert.rejects(listExchangeTransactions(db, { ownerId: "1; drop" }), /Invalid owner id/);
    await assert.rejects(exchangeTransactionOverview(db, { since: "yesterday" }), /Invalid since time/);
    assert.equal((await exchangeTransactionOverview(db, { hours: 24, timeZone: "Not/AZone" })).parties.all, 2);

    await pool.query("update console_market_history.transactions set quality_level = null where order_id = 3");
    assert.equal((await listExchangeTransactions(db, { hours: 0, templateId: "SpiceResidue", quality: "0" })).totalCount, 3);
    assert.equal((await listExchangeTransactions(db, { hours: 0, q: "seller one" })).totalCount, 5, "search still resolves names");
    assert.equal((await exchangeTransactionOverview(db, { hours: 0, q: "seller one" })).parties.all, 5);

    // A zone that Node knows and this PostgreSQL does not.
    const picky = { ...db, query: (text, values = []) => values.includes("Europe/Kyiv")
      ? Promise.reject(Object.assign(new Error("time zone not recognized"), { code: "22023" })) : db.query(text, values) };
    const fallback = await exchangeTransactionOverview(picky, { hours: 168, timeZone: "Europe/Kyiv" });
    assert.deepEqual(fallback.buckets, (await exchangeTransactionOverview(db, { hours: 168, timeZone: "UTC" })).buckets);
  });
});

test("transaction exports use the existing filters, preserve order, and cap the snapshot", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_exchange_export", unavailableLabel: "the Exchange export test" }, async (pool) => {
    await pool.query(SCHEMA);
    const db = pgTransactionalDb(pool);
    await ensureExchangeHistory(db, { force: true, env: {} });
    await pool.query(`
      insert into console_market_history.transactions
        (captured_at, event_kind, order_id, completion_type, stack_size, cumulative_stack_size, template_id, unit_price, owner_id, owner_is_npc, exchange_id)
      select current_timestamp - make_interval(secs => n), 'insert', n, 4, 1, 1, 'SpiceResidue', 100, 100, false, 77
      from generate_series(1, 10020) n
    `);
    const filters = { hours: 168, exchangeId: "77", templateId: "SpiceResidue", party: "player" };
    await assert.rejects(listExchangeTransactions(db, { ...filters, pageSize: 10000 }), /Invalid pageSize/);
    const page = await listExchangeTransactions(db, { ...filters, pageSize: 200 });
    assert.equal(page.rows.length, 200);
    const exported = await listExchangeTransactions(db, { ...filters, exportMode: true, until: new Date().toISOString() });
    assert.equal(exported.totalCount, 10020);
    assert.equal(exported.rows.length, 10000);
    assert.deepEqual(exported.rows.slice(0, 200).map(row => row.id), page.rows.map(row => row.id));
    assert.ok(exported.rows.every(row => row.icon === null && row.exchangeId === "77" && row.partyType === "player"));
    const hidden = await listExchangeTransactions(db, { ...filters, exportMode: true, blacklist: ["100"] });
    assert.equal(hidden.totalCount, 0);
    assert.equal(hidden.rows.length, 0);
  });
});
