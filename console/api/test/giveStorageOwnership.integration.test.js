import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fillItemToStorage, giveItemToStorage } from "../src/duneDb.js";
import { pgTransactionalDb } from "../test-support/pgIntegrationDb.js";
import { CHEST, GENERATOR, ORPHAN_PLACEABLE, REFINERY, withBaseContainerDatabase } from "../test-support/baseContainerFixture.js";

// Fork issue #1638 (decision 5 of #1615): the Storage-tab give and fill take a bare actor id. Like the
// base routes they must prove what the id is before they write: only what the Storage tab itself lists
// is a target: a Storage-group placeable that is no ghost, has an owner entity and resolves to a base through
// the claim chain (the same proof the base routes use), or a vehicle. On the live-copy database every one of the
// 1143 Storage placeables the tab lists resolves, so the claim chain refuses nothing real.
// Real PostgreSQL, the shared base-container fixture: CHEST is a storage chest at a base, GENERATOR and
// REFINERY are other kinds of placeable at the same base, ORPHAN_PLACEABLE is a storage chest whose owner
// entity is tied to no base. A player's backpack is an inventory of an actor
// that is no placeable and no vehicle.
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const PLAYER_ACTOR = 9100;
const VEHICLE_ACTOR = 9200;
const OWNERLESS_CHEST = 9300;

function withDatabase(t, run) {
  return withBaseContainerDatabase(t, {
    namePrefix: "dune_give_storage_owner",
    unavailableLabel: "the Storage give ownership integration test"
  }, async (pool) => {
    await pool.query("alter table dune.items add column if not exists volume_override real");
    await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
    // A real database has inventory_type; a vehicle on one without it is refused, so the vehicle's cargo hold is typed 0 here.
    await pool.query("alter table dune.inventories add column if not exists inventory_type integer");
    await pool.query(`
      insert into dune.actors (id, map, partition_id) values (${PLAYER_ACTOR}, 'HaggaBasin', 3);
      insert into dune.inventories (id, actor_id, max_item_count) values (${PLAYER_ACTOR} * 10, ${PLAYER_ACTOR}, 40);
    `);
    await pool.query(`
      create table dune.vehicles (id bigint primary key references dune.actors(id) on delete cascade);
      insert into dune.actors (id, map, partition_id) values (${VEHICLE_ACTOR}, 'HaggaBasin', 3);
      insert into dune.vehicles (id) values (${VEHICLE_ACTOR});
      insert into dune.inventories (id, actor_id, max_item_count, inventory_type) values (${VEHICLE_ACTOR} * 10, ${VEHICLE_ACTOR}, 20, 0);
      insert into dune.actors (id, map, partition_id) values (${OWNERLESS_CHEST}, 'HaggaBasin', 3);
      insert into dune.placeables (id, owner_entity_id, building_type) values (${OWNERLESS_CHEST}, null, 'storagecontainer_placeable');
      insert into dune.inventories (id, actor_id, max_item_count) values (${OWNERLESS_CHEST} * 10, ${OWNERLESS_CHEST}, 20);
    `);
    return run(pool);
  });
}

const countIn = async (pool, actor) => Number((await pool.query(
  "select count(*) as n from dune.items i join dune.inventories inv on inv.id = i.inventory_id where inv.actor_id = $1", [actor])).rows[0].n);

const GIVE = { templateId: "ScrapMetal", quantity: 5 };

for (const [label, actor] of [
  ["a storage chest at a base", CHEST],
  ["a vehicle (the tab lists vehicles too)", VEHICLE_ACTOR]
]) {
  test(`real PostgreSQL: the Storage give and fill still work on ${label}`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      const before = await countIn(pool, actor);
      assert.equal((await giveItemToStorage(db, actor, GIVE)).given, 5);
      assert.equal((await fillItemToStorage(db, REPO_ROOT, actor, GIVE)).given, 5);
      assert.equal(await countIn(pool, actor), before + 2);
    });
  });
}

for (const [label, actor] of [
  ["a generator at the base (not a Storage container)", GENERATOR],
  ["a refinery at the base (Refining, not Storage)", REFINERY],
  ["a storage chest with no owner entity (the tab does not list it)", OWNERLESS_CHEST],
  ["a storage chest whose owner entity is tied to no base through the claim chain", ORPHAN_PLACEABLE],
  ["a player's backpack (an actor that is no placeable)", PLAYER_ACTOR]
]) {
  test(`real PostgreSQL: the Storage give refuses ${label} and writes nothing`, async (t) => {
    await withDatabase(t, async (pool) => {
      const before = await countIn(pool, actor);
      await assert.rejects(() => giveItemToStorage(pgTransactionalDb(pool), actor, GIVE), /Storage container|not found|base/i);
      assert.equal(await countIn(pool, actor), before);
    });
  });

  test(`real PostgreSQL: the Storage fill refuses ${label} and writes nothing`, async (t) => {
    await withDatabase(t, async (pool) => {
      const before = await countIn(pool, actor);
      await assert.rejects(() => fillItemToStorage(pgTransactionalDb(pool), REPO_ROOT, actor, GIVE), /Storage container|not found|base/i);
      assert.equal(await countIn(pool, actor), before);
    });
  });
}

test("real PostgreSQL: the Storage give refuses a hologram (a ghost placeable) of a storage chest", async (t) => {
  await withDatabase(t, async (pool) => {
    await pool.query("update dune.placeables set is_hologram = true where id = $1", [CHEST]);
    const before = await countIn(pool, CHEST);
    await assert.rejects(() => giveItemToStorage(pgTransactionalDb(pool), CHEST, GIVE), /Storage container|not found|base/i);
    assert.equal(await countIn(pool, CHEST), before);
  });
});
