// The player backpack capacity check against real PostgreSQL: every grant that writes into a backpack, or sends a live item to
// one, asks the same decision. A refusal carries the numbers, is marked as a capacity refusal, and writes nothing; a backpack
// whose stored limit is 0 is not limited by it.
import test from "node:test";
import assert from "node:assert/strict";
import { checkPlayerGrantCapacity, giveItemToPlayer } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const PLAYER_ACTOR = 123;
const BACKPACK = 9001;

function withBackpack(t, { slots, volume = 0 }, run) {
  return withIsolatedDatabase(t, { namePrefix: "dune_player_backpack_capacity", unavailableLabel: "the player backpack capacity integration test" }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.actors(id bigint primary key, class text, owner_account_id bigint, properties jsonb);
      create table dune.player_state(id bigint, player_pawn_id bigint, account_id bigint, player_controller_id bigint, online_status text);
      create table dune.inventories (id bigint primary key, actor_id bigint not null, inventory_type integer not null default 0,
        max_item_count integer, max_item_volume real);
      create table dune.items (id bigint generated always as identity primary key, inventory_id bigint not null references dune.inventories(id) on delete cascade,
        template_id text not null, stack_size bigint not null check (stack_size > 0), quality_level bigint not null default 0,
        position_index bigint not null check (position_index >= 0), stats jsonb not null, volume_override real);
      insert into dune.actors values (${PLAYER_ACTOR}, 'PlayerCharacter', 44, '{}'::jsonb);
      insert into dune.player_state values (5, ${PLAYER_ACTOR}, 44, 55, 'Offline');
      insert into dune.inventories (id, actor_id, inventory_type, max_item_count, max_item_volume) values (${BACKPACK}, ${PLAYER_ACTOR}, 0, ${slots}, ${volume});
    `);
    return run(pool, pgTransactionalDb(pool));
  });
}

const addRows = (pool, count, { template = "Stone", volumeOverride = null } = {}) => pool.query(
  "insert into dune.items (inventory_id, template_id, stack_size, position_index, stats, volume_override) select $1, $2, 1, g, '{}'::jsonb, $3 from generate_series(0, $4::int - 1) g",
  [BACKPACK, template, volumeOverride, count]);
const rowCount = async (pool) => Number((await pool.query("select count(*) as n from dune.items")).rows[0].n);

test("real PostgreSQL: a full backpack refuses with the free and used slots, marked as a capacity refusal, and reads only", async (t) => {
  await withBackpack(t, { slots: 4 }, async (pool, db) => {
    await addRows(pool, 4);
    await assert.rejects(
      checkPlayerGrantCapacity(db, PLAYER_ACTOR, [{ templateId: "ScrapMetal", quantity: 10 }]),
      (error) => error.capacity === true && error.message === "Not enough free backpack slots for ScrapMetal: it needs 1 slot and 0 are free (4 of 4 used)."
    );
    assert.equal(await rowCount(pool), 4);
  });
});

test("real PostgreSQL: a grant that needs more rows than are free names how many it needs", async (t) => {
  await withBackpack(t, { slots: 5 }, async (pool, db) => {
    await addRows(pool, 3);
    await assert.rejects(
      checkPlayerGrantCapacity(db, PLAYER_ACTOR, [{ templateId: "ScrapMetal", quantity: 1200 }]),
      /it needs 3 slots and 2 are free \(3 of 5 used\)\./
    );
    await checkPlayerGrantCapacity(db, PLAYER_ACTOR, [{ templateId: "ScrapMetal", quantity: 1000 }]);
  });
});

test("real PostgreSQL: a backpack full by volume refuses with the volume it needs, the free volume and the used volume", async (t) => {
  await withBackpack(t, { slots: 40, volume: 40 }, async (pool, db) => {
    await addRows(pool, 2, { volumeOverride: 15 });
    await assert.rejects(
      checkPlayerGrantCapacity(db, PLAYER_ACTOR, [{ templateId: "ScrapMetal", quantity: 100 }]),
      (error) => error.capacity === true && error.message === "Not enough backpack volume for ScrapMetal: it needs 15 and 10 is free (30 of 40 used)."
    );
    await checkPlayerGrantCapacity(db, PLAYER_ACTOR, [{ templateId: "ScrapMetal", quantity: 66 }]);
  });
});

test("real PostgreSQL: a backpack with a stored limit of 0 or none is not limited by it", async (t) => {
  for (const [slots, volume] of [[0, 0], ["null", "null"]]) {
    await withBackpack(t, { slots, volume }, async (pool, db) => {
      await addRows(pool, 60, { volumeOverride: 99 });
      await checkPlayerGrantCapacity(db, PLAYER_ACTOR, [{ templateId: "ScrapMetal", quantity: 5000 }]);
    });
  }
});

test("real PostgreSQL: a player with no backpack row is a read error, not a capacity refusal", async (t) => {
  await withBackpack(t, { slots: 4 }, async (pool, db) => {
    await pool.query("delete from dune.inventories");
    await assert.rejects(
      checkPlayerGrantCapacity(db, PLAYER_ACTOR, [{ templateId: "ScrapMetal", quantity: 1 }]),
      (error) => error.capacity !== true && /Player backpack was not found/.test(error.message)
    );
  });
});

test("real PostgreSQL: the database give into a full backpack is refused with the same text and writes no row", async (t) => {
  await withBackpack(t, { slots: 4 }, async (pool, db) => {
    await addRows(pool, 4);
    await assert.rejects(
      giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 10 }),
      /Not enough free backpack slots for ScrapMetal: it needs 1 slot and 0 are free \(4 of 4 used\)\./
    );
    assert.equal(await rowCount(pool), 4);
  });
});

test("real PostgreSQL: the database give that fits writes the stacks the decision planned", async (t) => {
  await withBackpack(t, { slots: 6 }, async (pool, db) => {
    await addRows(pool, 3);
    await giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 1200 });
    const rows = (await pool.query("select stack_size::int as n from dune.items where template_id = 'ScrapMetal' order by position_index")).rows.map((row) => row.n);
    assert.deepEqual(rows, [500, 500, 200]);
    await assert.rejects(giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 1 }), /0 are free \(6 of 6 used\)/);
    assert.equal(await rowCount(pool), 6);
  });
});
