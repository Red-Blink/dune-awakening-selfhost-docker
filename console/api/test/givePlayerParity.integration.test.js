import test from "node:test";
import assert from "node:assert/strict";
import { giveItemToPlayer, giveItemToStorage } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { INJECTED, failingOnInsert } from "../test-support/failingInsertDb.js";

// Compare the stored rows in two eligible, independent inventories.
// KNOWN DIFFERENCE 1 (today): the Storage give writes volume_override from the volume in the request (NULL when the
// request carries none, even for an item that has a catalog volume), the player give does not write the column at all.
const VEHICLE_ACTOR = 321;
const PLAYER_ACTOR = 123;
const BACKPACK = 9001;

function withDatabase(t, run) {
  return withIsolatedDatabase(t, {
    namePrefix: "dune_give_player_parity",
    unavailableLabel: "the player give parity integration test"
  }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.actors(id bigint primary key, class text, owner_account_id bigint, properties jsonb);
      create table dune.player_state(id bigint, player_pawn_id bigint, account_id bigint, player_controller_id bigint, online_status text);
      create table dune.inventories (
        id bigint primary key,
        actor_id bigint not null,
        inventory_type integer not null default 0,
        max_item_count integer not null,
        max_item_volume real not null default 0
      );
      create table dune.items (
        id bigint generated always as identity primary key,
        inventory_id bigint not null references dune.inventories(id) on delete cascade,
        template_id text not null,
        stack_size bigint not null check (stack_size > 0),
        quality_level bigint not null default 0,
        position_index bigint not null check (position_index >= 0),
        stats jsonb not null,
        volume_override real
      );
      create table dune.vehicles(id bigint primary key references dune.actors(id));
      insert into dune.actors values (321, 'Vehicle', 44, '{}'::jsonb);
      insert into dune.vehicles values (321);
      insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (9002, 321, 0, 40);
      insert into dune.actors values (${PLAYER_ACTOR}, 'PlayerCharacter', 44, '{}'::jsonb);
      insert into dune.player_state values (5, ${PLAYER_ACTOR}, 44, 55, 'Offline');
      insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (${BACKPACK}, ${PLAYER_ACTOR}, 0, 40);
    `);
    return run(pool);
  });
}

async function shape(pool, { withVolume = false, withStats = false } = {}) {
  const { rows } = await pool.query(
    `select template_id, stack_size::text as stack_size, quality_level::text as quality_level
            ${withStats ? ", stats::text as stats" : ""}
            ${withVolume ? ", volume_override::text as volume_override" : ""}
       from dune.items where inventory_id in ($1, 9002)
      order by template_id, stack_size, position_index`, [BACKPACK]);
  return rows;
}

const empty = (pool) => pool.query("delete from dune.items where inventory_id in ($1, 9002)", [BACKPACK]);

const CASES = [
  { name: "one stack", request: { templateId: "ScrapMetal", quantity: 25, quality: 3 }, rows: 1 },
  // The catalog stack size of ScrapMetal is 500, so 4000 is 8 stacks. If that catalog entry changes, `rows` fails first.
  { name: "a quantity that needs more than one stack", request: { templateId: "ScrapMetal", quantity: 4000, quality: 3 }, rows: 8 }
];

for (const { name, request, rows } of CASES) {
  test(`real PostgreSQL: player give and Storage give store the same rows for ${name}`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      await giveItemToPlayer(db, PLAYER_ACTOR, request);
      const viaPlayer = await shape(pool, { withStats: true });
      assert.equal(viaPlayer.length, rows, "the player path stored the expected number of stacks");
      await empty(pool);
      await giveItemToStorage(db, VEHICLE_ACTOR, request);
      const viaStorage = await shape(pool, { withStats: true });
      assert.deepEqual(viaStorage, viaPlayer, "same item and grade, including all stats");
    });
  });
}

test("real PostgreSQL: KNOWN DIFFERENCE 1: the Storage give writes volume_override, the player give leaves it unset", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 25, quality: 3 });
    const viaPlayer = (await shape(pool, { withVolume: true })).map((row) => row.volume_override);
    await empty(pool);
    await giveItemToStorage(db, VEHICLE_ACTOR, { templateId: "ScrapMetal", quantity: 25, quality: 3, itemVolume: 0.5 });
    const viaStorage = (await shape(pool, { withVolume: true })).map((row) => row.volume_override);
    assert.deepEqual(viaPlayer, [null], "the player give never writes volume_override");
    assert.deepEqual(viaStorage, ["0.5"], "the Storage give records the volume it was given");
  });
});

test("real PostgreSQL: the default grade is zero for both grants", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 5 });
    const viaPlayer = (await shape(pool)).map((row) => row.quality_level);
    await empty(pool);
    await giveItemToStorage(db, VEHICLE_ACTOR, { templateId: "ScrapMetal", quantity: 5 });
    const viaStorage = (await shape(pool)).map((row) => row.quality_level);
    assert.deepEqual(viaPlayer, ["0"]);
    assert.deepEqual(viaStorage, ["0"]);
  });
});

for (const [label, nth, request] of [["one stack, failing on row 1", 1, { templateId: "ScrapMetal", quantity: 25, quality: 3 }], ["several stacks, failing on stack 3", 3, { templateId: "ScrapMetal", quantity: 4000, quality: 3 }]]) {
  test(`real PostgreSQL: a failure after inserted row ${nth} rolls the player give back completely (${label})`, async (t) => {
    await withDatabase(t, async (pool) => {
      const { db, seen } = failingOnInsert(pool, nth);
      await assert.rejects(() => giveItemToPlayer(db, PLAYER_ACTOR, request), new RegExp(INJECTED));
      assert.equal(seen.fired, true, `the failure was injected after insert statement ${nth} (saw ${seen.inserts})`);
      assert.deepEqual(await shape(pool), [], "a failed give leaves no partial rows");
    });
  });
}

test("real PostgreSQL: both paths reject grades above 5 before insertion", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await assert.rejects(() => giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 1, quality: 6 }), /grade/i);
    await assert.rejects(() => giveItemToStorage(db, VEHICLE_ACTOR, { templateId: "ScrapMetal", quantity: 1, quality: 6 }), /grade/i);
    assert.deepEqual(await shape(pool), []);
  });
});

test("a resource loses its grade on both database paths and the result identifies the ignored grade", async t => {
  await withDatabase(t, async pool => {
    const db = pgTransactionalDb(pool);
    for (const give of [giveItemToPlayer, giveItemToStorage]) {
      const result = await give(db, give === giveItemToStorage ? VEHICLE_ACTOR : PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 3, quality: 5 });
      assert.equal(Number(result.inserted.quality_level), 0);
      assert.equal(result.gradeIgnored, 5);
    }
    const sword = await giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "UniqueSword_05", quantity: 1, quality: 5 });
    assert.equal(Number(sword.inserted.quality_level), 5);
    assert.equal(sword.gradeIgnored, undefined);
  });
});

test("backpack refuses an entire oversized grant and respects fractional volume, existing overrides and exact fits", async t => {
  await withDatabase(t, async pool => {
    const db = pgTransactionalDb(pool);
    const give = quantity => giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity });
    await pool.query("update dune.inventories set max_item_count=1");
    await assert.rejects(give(501), /slot/i);
    assert.equal((await shape(pool)).length, 0);
    await pool.query("update dune.inventories set max_item_count=4, max_item_volume=0.55");
    await pool.query("insert into dune.items(inventory_id,template_id,stack_size,position_index,quality_level,stats,volume_override) values ($1,'ScrapMetal',1,0,0,'{}',0.25)", [BACKPACK]);
    await assert.rejects(give(3), /volume/i);
    assert.equal((await shape(pool)).length, 1);
    assert.equal((await give(2)).given, 2);
    await pool.query("update dune.inventories set max_item_volume=0, max_item_count=0");
    assert.equal((await give(501)).given, 501);
  });
});

const FULL = { CurrentDurability: 100, MaxDurability: 100, DecayedMaxDurability: 100 };
const NONE = {};
const DURABILITY_CASES = [
  ["clothing", "Assassin_Light06_Unique_Top", FULL],
  ["a weapon", "AtreLMG1", FULL],
  ["a vehicle item", "BuggyBoost_0", FULL],
  ["misc equipment", "FullStabilizationBelt", FULL],
  ["a consumable that wears", "ArmorPack_Mentat", FULL],
  ["a resource", "ScrapMetal", NONE],
  ["a weapon-table row without durability", "BasicBuildingTool", NONE],
  ["a consumable without durability", "AntiRadiationPill", NONE],
  ["a schematic", "Assassin_Light06_Unique_Top_Schematic", NONE]
];

for (const [label, templateId, expected] of DURABILITY_CASES) {
  test(`real PostgreSQL: both gives store the game's durability for ${label} (${templateId})`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      const durabilityOf = async () => (await shape(pool, { withStats: true }))
        .map((row) => JSON.parse(row.stats).FItemStackAndDurabilityStats?.[1]);
      await giveItemToPlayer(db, PLAYER_ACTOR, { templateId, quantity: 1, quality: 0 });
      assert.deepEqual(await durabilityOf(), [expected], "player give");
      await empty(pool);
      await giveItemToStorage(db, VEHICLE_ACTOR, { templateId, quantity: 1, quality: 0 });
      assert.deepEqual(await durabilityOf(), [expected], "Storage give");
      if (templateId === "BasicBuildingTool") {
        const [row] = await shape(pool, { withStats: true });
        assert.equal(JSON.parse(row.stats).FWeaponItemStats, undefined);
      }
    });
  });
}
