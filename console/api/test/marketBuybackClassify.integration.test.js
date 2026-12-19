import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBuybackSql, loadBuybackSeedPlan, probeBuybackEligibility, refreshBuybackLog } from "../src/addonJobs.js";
import { mergeBuybackSeedPlanWithOverrides, readMarketItemOverrides, readMarketVendorCaps, saveMarketItemOverrides } from "../src/services/marketItemOverrides.js";
import { importMarketSeedPlanFromCsv } from "../src/services/marketSeedPlans.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const PLAN = {
  price_multiplier: 1,
  rows: [
    {
      template_id: "KnownItem",
      display_name: "Known Item",
      kind: "resource",
      stack_size: 10,
      price: 100,
      category_mask: 1,
      category_depth: 1,
      quality_level: 0,
      listings: 1
    }
  ]
};

function temporaryRepo() {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-market-classify-"));
  mkdirSync(join(repoRoot, "runtime/data"), { recursive: true });
  writeFileSync(join(repoRoot, "runtime/data/market-seed-plan.json"), `${JSON.stringify(PLAN)}\n`);
  return repoRoot;
}

test("real PostgreSQL runs Probe followed by Refresh Log across eligible and skipped listings", async (t) => {
  await withIsolatedDatabase(t, {
    namePrefix: "dune_market_classify",
    unavailableLabel: "the Market Bot classification test",
    createFailLabel: "the Market Bot classification test"
  }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.actors (
        id bigint primary key,
        class text not null
      );
      create table dune.items (
        id bigint primary key,
        quality_level bigint,
        stack_size bigint
      );
      create table dune.dune_exchange_orders (
        id bigint primary key,
        exchange_id bigint not null,
        owner_id bigint not null,
        template_id text,
        quality_level bigint,
        item_price bigint,
        item_id bigint,
        is_npc_order boolean
      );
      create table dune.dune_exchange_sell_orders (
        order_id bigint primary key,
        initial_stack_size bigint
      );

      insert into dune.actors values (999, 'Revy');
      insert into dune.items values
        (1002, 0, 1),
        (1010, 0, 1),
        (1020, 0, 1);
      insert into dune.dune_exchange_orders values
        (2, 77, 2002, 'KnownItem', 0, 20, 1002, false),
        (10, 77, 2010, 'KnownItem', 0, 200, 1010, false),
        (20, 77, 2020, 'UnknownItem', 0, 5, 1020, false);
      insert into dune.dune_exchange_sell_orders values
        (2, 10),
        (10, 10),
        (20, 10);
    `);

    const repoRoot = temporaryRepo();
    try {
      const db = pgTransactionalDb(pool);
      const settings = {
        exchangeId: "77",
        priceMultiplier: 1,
        buybackPercent: 100,
        buybackPriceBasis: "seeded",
        maxBuys: 10
      };

      const probe = await probeBuybackEligibility({ repoRoot, mockMode: false }, db, settings);
      assert.equal(probe.playerListings, 3);
      assert.equal(probe.eligible, 1);
      assert.equal(probe.aboveThreshold, 1);
      assert.equal(probe.unknownTemplate, 1);

      const refreshed = await refreshBuybackLog({ repoRoot, mockMode: false }, db, settings);
      assert.deepEqual(
        refreshed.entries.map((entry) => [entry.orderId, entry.resultCode]),
        [["2", 0], ["10", 1], ["20", 2]]
      );
      assert.equal(refreshed.batches.length, 1);
      assert.equal(refreshed.batches[0].source, "Dry-run classify");

      mkdirSync(join(repoRoot, "runtime/generated"), { recursive: true });
      writeFileSync(join(repoRoot, "runtime/generated/image-tags.env"), "DUNE_WORLD_IMAGE_TAG=2196818-0-shipping\n");
      writeFileSync(join(repoRoot, "runtime/data/market-seed-plan.json"), JSON.stringify({
        ...PLAN,
        vendor_pricing: { world_image_build: 2196818, solari_prices: [["KnownItem", 2, 30]] }
      }));
      await pool.query(`
        insert into dune.items values (1030, 2, 1), (1031, 2, 1);
        insert into dune.dune_exchange_orders values
          (30, 77, 2030, 'KnownItem', 0, 30, 1030, false),
          (31, 77, 2031, 'KnownItem', 0, 29, 1031, false);
        insert into dune.dune_exchange_sell_orders values (30, 10), (31, 10);
      `);

      for (const buybackPriceBasis of ["seeded", "lowest", "average"]) {
        const cappedProbe = await probeBuybackEligibility({ repoRoot, mockMode: false }, db, { ...settings, buybackPriceBasis });
        assert.equal(cappedProbe.eligible, 2, buybackPriceBasis);
        const capped = await refreshBuybackLog({ repoRoot, mockMode: false }, db, { ...settings, buybackPriceBasis });
        const byOrder = new Map(capped.entries.map(entry => [entry.orderId, entry]));
        assert.equal(byOrder.get("30").resultCode, 1, buybackPriceBasis);
        assert.equal(byOrder.get("30").maxUnitPrice, "29", buybackPriceBasis);
        assert.equal(byOrder.get("31").resultCode, 0, buybackPriceBasis);
        assert.equal(byOrder.get("2").resultCode, 0, buybackPriceBasis);
      }

      const config = { repoRoot, mockMode: false };
      importMarketSeedPlanFromCsv(config, {
        name: "Imported Grade Switches",
        csvText: "template_id,price,quality_level,enabled\nKnownItem,100,0,true\nGradeItem,100,0,true\nGradeItem,100,1,false\n"
      });
      await pool.query(`
        insert into dune.items values (1040, 1, 1), (1041, 2, 1);
        insert into dune.dune_exchange_orders values
          (40, 77, 2040, 'GradeItem', 0, 1, 1040, false),
          (41, 77, 2041, 'GradeItem', 0, 40, 1041, false);
        insert into dune.dune_exchange_sell_orders values (40, 1), (41, 1);
      `);
      for (const buybackPriceBasis of ["seeded", "lowest", "average"]) {
        const preview = await refreshBuybackLog(config, db, { ...settings, buybackPriceBasis });
        const byOrder = new Map(preview.entries.map(entry => [entry.orderId, entry]));
        assert.equal(byOrder.get("40").resultCode, 2, `${buybackPriceBasis}: disabled grade cannot use a reference price`);
        assert.equal(byOrder.get("41").resultCode, 0, `${buybackPriceBasis}: unspecified grade can still fall back`);
      }
      saveMarketItemOverrides(repoRoot, { overrides: { GradeItem: { 1: { enabled: true } } } });
      const reenabled = await refreshBuybackLog(config, db, settings);
      assert.equal(reenabled.entries.find(entry => entry.orderId === "40").resultCode, 0);
      saveMarketItemOverrides(repoRoot, { overrides: { GradeItem: { 1: {} } } });

      await pool.query(`
        alter table dune.dune_exchange_orders
          alter column id add generated by default as identity (start with 100),
          add column access_point_id bigint not null default 1,
          add column expiration_time bigint,
          add column durability_cur real,
          add column durability_max real,
          add column category_mask bigint,
          add column category_depth smallint;
        create table dune.dune_exchange_fulfilled_orders (
          order_id bigint primary key,
          source_order_id bigint,
          completion_type int,
          stack_size bigint,
          original_order_id bigint
        );
        create table dune.dune_exchange_users (owner_id bigint primary key, solari_balance bigint);
        insert into dune.dune_exchange_users values (999, 1000000000000);
        create function dune.dune_exchange_retrieve_solari_balance(bigint) returns bigint
          language sql as 'select solari_balance from dune.dune_exchange_users where owner_id = $1';
      `);
      const plan = {
        ...mergeBuybackSeedPlanWithOverrides(loadBuybackSeedPlan(config), readMarketItemOverrides(repoRoot)),
        vendorCaps: readMarketVendorCaps(repoRoot)
      };
      const sweepSql = buildBuybackSql(plan, { ...settings, buybackPriceBasis: "average" });
      await db.transaction(tx => tx.query(sweepSql));
      const sold = await pool.query("select original_order_id from dune.dune_exchange_fulfilled_orders order by original_order_id");
      assert.deepEqual(sold.rows.map(row => row.original_order_id), ["2", "31", "41"]);
      const skipped = await pool.query("select id from dune.dune_exchange_orders where id in (30, 40) order by id");
      assert.deepEqual(skipped.rows, [{ id: "30" }, { id: "40" }], "keeps the listing at the vendor's price and the disabled grade");
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});
