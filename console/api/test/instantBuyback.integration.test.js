import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInstantBuybackRunner, readInstantBuybackState } from "../src/services/instantBuyback.js";
import { saveInstantBuyback } from "../src/services/instantBuybackConfig.js";
import { probeBuybackEligibility, refreshBuybackLog } from "../src/addonJobs.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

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

test("real PostgreSQL: Instant Buyback buys exactly the matching player listings", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_instant_buyback", unavailableLabel: "the Instant Buyback test", createFailLabel: "the Instant Buyback test" }, async (pool) => {
    await pool.query(SCHEMA);
    await pool.query("select setval('dune.dune_exchange_orders_id_seq', 5000)");
    await pool.query("insert into dune.actors (id, class) values (999, 'Revy')");
    await pool.query("insert into dune.dune_exchange_users (owner_id, solari_balance) values (999, 9000000000000)");
    const repoRoot = mkdtempSync(join(tmpdir(), "dune-instant-pg-"));
    mkdirSync(join(repoRoot, "runtime/data"), { recursive: true });
    writeFileSync(join(repoRoot, "runtime/data/admin-items.json"), JSON.stringify(["KnownItem", "ProcessedIce", "OtherItem"].map((id) => ({ id, name: id, category: "resources" }))));
    writeFileSync(join(repoRoot, "runtime/data/market-seed-plan.json"), JSON.stringify({ price_multiplier: 1, rows: ["KnownItem", "OtherItem"].map((id) => ({ template_id: id, display_name: id, kind: "resource", stack_size: 10, price: 100, category_mask: 1, category_depth: 1, quality_level: 0, listings: 1 })) }));
    const config = { repoRoot, mockMode: false };
    const db = pgTransactionalDb(pool);
    let at = Date.parse("2026-12-22T10:00:00Z");
    const runner = () => createInstantBuybackRunner(config, { getDb: () => db, now: () => at, auditImpl() {}, log: { error: (message) => assert.fail(message) } });
    const orders = async () => (await pool.query("select order_id::int as id from dune.dune_exchange_sell_orders order by 1")).rows.map((entry) => entry.id);
    const paid = async () => (await pool.query("select f.original_order_id::int as id, o.owner_id::int as owner, o.item_price::int as price, f.stack_size::int as units from dune.dune_exchange_fulfilled_orders f join dune.dune_exchange_orders o on o.id = f.order_id order by 1")).rows;
    try {
      await list(pool, 1);
      await list(pool, 2, { price: 101 });
      await list(pool, 3, { grade: 1 });
      await list(pool, 4, { exchange: 78 });
      await list(pool, 5, { npc: true });
      await list(pool, 6, { template: "OtherItem" });
      await list(pool, 7, { template: "ProcessedIce", price: 3, stack: 5000 });
      await list(pool, 8, { stack: 1, initial: 40 });
      await list(pool, 9, { stack: 4, initial: 100, revision: 2 });
      await list(pool, 10, { stack: 1, initial: 100, revision: 3 });
      saveInstantBuyback(config, { enabled: true, exchangeId: "77", dailyLimit: 0, items: [
        { templateId: "KnownItem", qualityLevel: 0, price: 100, enabled: true }, { templateId: "ProcessedIce", qualityLevel: 0, price: 3, enabled: true }] });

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
      assert.equal((await pool.query("select solari_balance::text as left from dune.dune_exchange_users where owner_id = 999")).rows[0].left, String(9000000000000 - 500 - 15000 - 2000 - 200));

      // The daily limit skips what does not fit and still takes what does.
      await list(pool, 20, { price: 100, stack: 9 });
      await list(pool, 21, { price: 100, stack: 3 });
      await list(pool, 22, { price: 100, stack: 3 });
      rmSync(join(repoRoot, "runtime/generated/market-bot/instant-buyback-state.json"), { force: true });
      saveInstantBuyback(config, { enabled: true, exchangeId: "77", dailyLimit: 500, items: [{ templateId: "KnownItem", qualityLevel: 0, price: 100, enabled: true }] });
      const limited = runner();
      await limited.tick();
      at += 60_000;
      await limited.tick();
      assert.deepEqual(await orders(), [2, 3, 4, 5, 6, 10, 20, 22]);
      assert.equal(readInstantBuybackState(config).spentToday, "300");
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});
