// The Care Package and the add-on item grant API ask the shared backpack capacity check before a live item,
// against real PostgreSQL: a full backpack refuses and writes nothing, an item that fits is unchanged, a package whose items
// together do not fit is refused from the item that no longer fits, and a failure in the middle of a package leaves exactly
// what each item's own path leaves (the live items are commands, the database item is one transaction).
//
// The live command is a stub script that records every call, so "never sent" is observable. The capacity check is the real one
// (checkPlayerGrantCapacity), not an injected one.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPlayerGrantCapacity, giveItemToPlayer } from "../src/duneDb.js";
import * as addonGrants from "../src/addonItemGrants.js";
const { grantAddonItem } = addonGrants;
import { grantCarePackage, saveCarePackageConfig } from "../src/carePackage.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { INJECTED, failingOnInsert } from "../test-support/failingInsertDb.js";

const PLAYER_ACTOR = 123;
const BACKPACK = 9001;

function withDatabase(t, optionsOrRun, maybeRun) {
  const { slots = 40 } = typeof optionsOrRun === "function" ? {} : optionsOrRun;
  const run = typeof optionsOrRun === "function" ? optionsOrRun : maybeRun;
  return withIsolatedDatabase(t, { namePrefix: "dune_give_care_addon", unavailableLabel: "the Care Package and add-on capacity integration test" }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.actors(id bigint primary key, class text, owner_account_id bigint, properties jsonb);
      create table dune.player_state(id bigint, player_pawn_id bigint, account_id bigint, player_controller_id bigint, online_status text);
      create table dune.inventories (id bigint primary key, actor_id bigint not null, inventory_type integer not null default 0,
        max_item_count integer not null, max_item_volume real not null default 0);
      create table dune.items (id bigint generated always as identity primary key, inventory_id bigint not null references dune.inventories(id) on delete cascade,
        template_id text not null, stack_size bigint not null check (stack_size > 0), quality_level bigint not null default 0,
        position_index bigint not null check (position_index >= 0), stats jsonb not null, volume_override real);
      insert into dune.actors values (${PLAYER_ACTOR}, 'PlayerCharacter', 44, '{}'::jsonb);
      insert into dune.player_state values (5, ${PLAYER_ACTOR}, 44, 55, 'Online');
      insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (${BACKPACK}, ${PLAYER_ACTOR}, 0, ${slots});
    `);
    return run(pool);
  });
}

const fillSlots = (pool, count) => pool.query(
  "insert into dune.items (inventory_id, template_id, stack_size, position_index, stats) select $1, 'ScrapMetal', 1, g, '{}'::jsonb from generate_series(0, $2::int - 1) g", [BACKPACK, count]);
const itemRows = async (pool) => (await pool.query("select template_id, stack_size::int as n, position_index::int as p from dune.items order by id")).rows;

function careConfig(t, { fail = false } = {}) {
  const repoRoot = mkdtempSync(join(tmpdir(), "care-addon-capacity-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  mkdirSync(join(repoRoot, "runtime/data"), { recursive: true });
  mkdirSync(join(repoRoot, "runtime/scripts"), { recursive: true });
  writeFileSync(join(repoRoot, "runtime/data/admin-items.json"), JSON.stringify([
    { id: "ScrapMetal", name: "Scrap Metal", category: "materials" },
    { id: "Stone", name: "Stone", category: "materials" },
    { id: "ArmorPiercingAugment", name: "Armor Piercing Augment", category: "augments", source: "Items" }
  ]));
  const duneScript = join(repoRoot, "runtime/scripts/dune");
  writeFileSync(duneScript, `#!/bin/sh\necho "$*" >> "${repoRoot}/calls.log"\n${fail ? 'echo "the game refused" >&2; exit 1\n' : 'echo "grant item command published"\nexit 0\n'}`, { mode: 0o700 });
  return { repoRoot, generatedDir: resolve(repoRoot, "runtime/generated"), duneScript, commandTimeoutMs: 10000, mockMode: false };
}

const sentCommands = (config) => (existsSync(join(config.repoRoot, "calls.log")) ? readFileSync(join(config.repoRoot, "calls.log"), "utf8").trim().split("\n").filter(Boolean) : []);
const kit = (items) => ({ enabled: true, activeKitId: "kit", kits: [{ id: "kit", name: "Kit", xp: 0, items }] });
const grant = (config, db, extra = {}, context = {}) => grantCarePackage(config, "Player#1",
  { confirmation: "GRANT CARE PACKAGE", kitId: "kit", actorId: PLAYER_ACTOR, onlineStatus: "Online", ...extra }, { db, ...context });

test("real PostgreSQL: the Care Package refuses a plain item when the backpack is full, sends nothing and writes nothing", async (t) => {
  await withDatabase(t, { slots: 3 }, async (pool) => {
    await fillSlots(pool, 3);
    const before = await itemRows(pool);
    const config = careConfig(t);
    saveCarePackageConfig(config, kit([{ itemId: "ScrapMetal", itemName: "Scrap Metal", quantity: 2 }, { itemId: "Stone", itemName: "Stone", quantity: 5 }]));
    const result = await grant(config, pgTransactionalDb(pool));
    const items = result.results.filter((entry) => entry.item);
    assert.deepEqual(items.map((entry) => entry.ok), [false, false]);
    assert.match(items[0].error, /slot|room|fit|full/i);
    assert.equal(result.ok, false);
    assert.match(result.summary, /Scrap Metal x2 failed/);
    assert.deepEqual(sentCommands(config), [], "the game was never asked");
    assert.deepEqual(await itemRows(pool), before, "the check only reads");
  });
});

test("real PostgreSQL: a Care Package that fits is unchanged: every plain item is sent, status granted", async (t) => {
  await withDatabase(t, async (pool) => {
    const before = await itemRows(pool);
    const config = careConfig(t);
    saveCarePackageConfig(config, kit([{ itemId: "ScrapMetal", itemName: "Scrap Metal", quantity: 2 }, { itemId: "Stone", itemName: "Stone", quantity: 5 }]));
    const result = await grant(config, pgTransactionalDb(pool));
    assert.equal(result.status, "granted");
    assert.equal(sentCommands(config).length, 2);
    assert.deepEqual(await itemRows(pool), before, "live items are the game's to write");
  });
});

test("real PostgreSQL: items that fit one at a time but not together are refused from the first one that no longer fits", async (t) => {
  await withDatabase(t, { slots: 3 }, async (pool) => {
    await fillSlots(pool, 2); // one free slot
    const config = careConfig(t);
    saveCarePackageConfig(config, kit([
      { itemId: "ScrapMetal", itemName: "Scrap Metal", quantity: 2 },
      { itemId: "Stone", itemName: "Stone", quantity: 3 }
    ]));
    const result = await grant(config, pgTransactionalDb(pool));
    const items = result.results.filter((entry) => entry.item);
    assert.deepEqual(items.map((entry) => entry.ok), [true, false], "the first takes the only free slot (the game has not written it yet), the second no longer fits");
    assert.equal(result.status, "partial_failed");
    assert.equal(sentCommands(config).length, 1);
    assert.match(sentCommands(config)[0], /ScrapMetal/);
  });
});

const scrap = { itemId: "ScrapMetal", itemName: "Scrap Metal", quantity: 1 };
const augment = { itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1 };

// Publish the game write between commands, without depending on a timer.
for (const scenario of ["slots", "volume", "unrelated pickup", "existing stack", "repeated item"]) {
  test("a game write between Care Package items is counted once: " + scenario, async (t) => {
    const existing = scenario === "existing stack";
    await withDatabase(t, { slots: scenario === "volume" ? 10 : 2 }, async (pool) => {
      const config = careConfig(t);
      if (existing) await fillSlots(pool, 1);
      if (scenario === "volume") await pool.query("update dune.inventories set max_item_volume = 0.3");
      const items = scenario === "repeated item" ? [scrap, scrap, scrap] : [scrap, scrap];
      saveCarePackageConfig(config, kit(items));
      const db = pgTransactionalDb(pool);
      const query = db.query.bind(db);
      let persisted = false;
      db.query = async (...args) => {
        if (!persisted && sentCommands(config).length === 1) {
          persisted = true;
          if (!existing) {
            await fillSlots(pool, 1);
            if (scenario === "unrelated pickup") await pool.query("update dune.items set template_id = 'Stone'");
          }
        }
        return query(...args);
      };
      const result = await grant(config, db);
      assert.equal(persisted, true);
      const expected = existing || scenario === "unrelated pickup" ? [true, false]
        : items.length === 3 ? [true, true, false] : [true, true];
      assert.deepEqual(result.results.filter(row => row.item).map(row => row.ok), expected);
      assert.equal(sentCommands(config).length, expected.filter(Boolean).length);
    });
  });
}

test("a pending live grant reserves the last slot before a database item", async (t) => {
  await withDatabase(t, { slots: 1 }, async pool => {
    const config = careConfig(t);
    saveCarePackageConfig(config, kit([scrap, augment]));
    const result = await grant(config, pgTransactionalDb(pool));
    assert.deepEqual(result.results.map(row => row.ok), [true, false]);
    assert.match(result.results[1].error, /free backpack slots/);
    assert.equal(sentCommands(config).length, 1);
    assert.deepEqual(await itemRows(pool), []);
  });
});

test("a full backpack blocks a database-only package before the welcome whisper", async (t) => {
  await withDatabase(t, { slots: 1 }, async pool => {
    await fillSlots(pool, 1);
    const config = careConfig(t);
    const plan = kit([augment]);
    plan.kits[0].sendMessage = "Welcome";
    saveCarePackageConfig(config, plan);
    const result = await grant(config, pgTransactionalDb(pool));
    assert.equal(result.status, "failed");
    assert.equal(result.results.length, 1);
    assert.match(result.results[0].error, /free backpack slots/);
    assert.equal(sentCommands(config).length, 0);
  });
});

test("real PostgreSQL: the game refusing a live item is that item's failure and the rest of the package still runs", async (t) => {
  await withDatabase(t, async (pool) => {
    const config = careConfig(t, { fail: true });
    saveCarePackageConfig(config, kit([{ itemId: "ScrapMetal", itemName: "Scrap Metal", quantity: 2 }, { itemId: "Stone", itemName: "Stone", quantity: 5 }]));
    const result = await grant(config, pgTransactionalDb(pool));
    const items = result.results.filter((entry) => entry.item);
    assert.equal(items.length, 2);
    for (const entry of items) {
      assert.equal(entry.ok, false);
      assert.match(entry.error, /failed with exit 1/);
      assert.equal(entry.stdout, undefined);
    }
    assert.equal(result.status, "failed");
    assert.equal(sentCommands(config).length, 2, "both were attempted: one failure does not stop the package");
  });
});

test("real PostgreSQL: a player with no backpack row is not blocked: the read error is not a refusal and the items are sent", async (t) => {
  await withDatabase(t, async (pool) => {
    const config = careConfig(t);
    saveCarePackageConfig(config, kit([{ itemId: "ScrapMetal", itemName: "Scrap Metal", quantity: 2 }]));
    const result = await grant(config, pgTransactionalDb(pool), { actorId: 999 });
    assert.equal(result.status, "granted");
    assert.equal(sentCommands(config).length, 1);
  });
});

test("real PostgreSQL: a database item of a package that fails mid-write leaves no row and the live items around it are unaffected", async (t) => {
  await withDatabase(t, async (pool) => {
    const config = careConfig(t);
    saveCarePackageConfig(config, kit([
      { itemId: "ScrapMetal", itemName: "Scrap Metal", quantity: 2 },
      { itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1 },
      { itemId: "Stone", itemName: "Stone", quantity: 5 }
    ]));
    const { db, seen } = failingOnInsert(pool, 1);
    const result = await grant(config, pgTransactionalDb(pool), {}, {
      dbGiveItemToPlayer: (actorId, payload) => giveItemToPlayer(db, actorId, payload)
    });
    assert.equal(seen.fired, true, "the failure really fired inside the database item's write");
    const items = result.results.filter((entry) => entry.item);
    assert.deepEqual(items.map((entry) => entry.ok), [true, false, true]);
    assert.match(items[1].error, new RegExp(INJECTED));
    assert.deepEqual(await itemRows(pool), [], "the database item's transaction rolled back");
    assert.equal(sentCommands(config).length, 2, "the two live items were sent");
  });
});

const ADDON = { requestId: "reward-1", playerId: "FLS_TEST", itemId: "ScrapMetal", quantity: 2 };

test("real PostgreSQL: the add-on item grant refuses when the backpack is full, sends nothing, writes no receipt and no row", async (t) => {
  await withDatabase(t, { slots: 3 }, async (pool) => {
    await fillSlots(pool, 3);
    const before = await itemRows(pool);
    const repoRoot = mkdtempSync(join(tmpdir(), "addon-capacity-"));
    t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
    const sent = [];
    const options = {
      runDuneImpl: async (_config, args) => { sent.push(args); return { code: 0, stdout: "ok", stderr: "" }; },
      capacity: "lenient",
      checkCapacity: addonGrants.addonGrantCapacityCheck({
        resolveTarget: async () => ({ actorId: String(PLAYER_ACTOR) }),
        check: checkPlayerGrantCapacity,
        db: pgTransactionalDb(pool),
        mockMode: false
      })
    };
    await assert.rejects(() => grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", ADDON, options), /slot|room|fit|full/i);
    assert.deepEqual(sent, []);
    assert.equal(existsSync(join(repoRoot, "runtime/addons/grant-receipts/airdrop-addon.json")), false);
    assert.deepEqual(await itemRows(pool), before);
    // Room appears: the same requestId is granted, once.
    await pool.query("update dune.inventories set max_item_count = 40 where id = $1", [BACKPACK]);
    const later = await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", ADDON, options);
    assert.equal(later.duplicate, false);
    assert.equal(sent.length, 1);
  });
});
