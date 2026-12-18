import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fillItemToStorage, giveItemToStorage } from "../src/duneDb.js";
import { pgTransactionalDb } from "../test-support/pgIntegrationDb.js";
import { INJECTED, failingOnInsert } from "../test-support/failingInsertDb.js";
import { CHEST, ENTITY_ID, withBaseContainerDatabase } from "../test-support/baseContainerFixture.js";

// The Storage give and fill pick the inventory of an actor, tell the caller what they picked, and can be
// told what to expect. Real PostgreSQL on the shared base-container fixture, plus vehicles.
//
// The case behind the first tests: a vehicle's actor owns several inventories. The cargo hold is inventory_type 0; the
// per-component holds are inventory_type NULL with no capacity (see vehicleStorageFixture.js, transcribed from a real dump).
// The give and fill took "the lowest inventory id of the actor", so a component hold with a lower id than the cargo hold
// received the item. These tests fail on main for that reason.
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

const VEHICLE = 9500;
const COMPONENT_HOLDS = [95001, 95002]; // inventory_type NULL, lower ids than the cargo hold
const CARGO_HOLD = 95009; // inventory_type 0
const ONLY_COMPONENTS_VEHICLE = 9501;
const TWO_CARGO_VEHICLE = 9502;
const LOOSE_CHEST = CHEST * 10; // an actor id equal to the chest's INVENTORY id: the id that is valid both ways

function withDatabase(t, run, { inventoryType = true } = {}) {
  return withBaseContainerDatabase(t, {
    namePrefix: "dune_give_storage_target",
    unavailableLabel: "the Storage target integration test"
  }, async (pool) => {
    await pool.query("alter table dune.items add column if not exists volume_override real");
    await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
    await pool.query("alter table dune.actors add column if not exists class text");
    if (inventoryType) await pool.query("alter table dune.inventories add column inventory_type integer");
    await pool.query(`
      create table dune.vehicles (id bigint primary key references dune.actors(id) on delete cascade);
      insert into dune.actors (id, map, partition_id, class) values
        (${VEHICLE}, 'HaggaBasin', 3, 'BP_Buggy_C'),
        (${ONLY_COMPONENTS_VEHICLE}, 'HaggaBasin', 3, 'BP_Buggy_C'),
        (${TWO_CARGO_VEHICLE}, 'HaggaBasin', 3, 'BP_Buggy_C');
      insert into dune.vehicles (id) values (${VEHICLE}), (${ONLY_COMPONENTS_VEHICLE}), (${TWO_CARGO_VEHICLE});
      insert into dune.permission_actor (actor_id, actor_name) values (${VEHICLE}, 'Sandy Buggy'), (${CHEST}, 'Ore Locker');
    `);
    if (inventoryType) {
      await pool.query(`
        insert into dune.inventories (id, actor_id, inventory_type, max_item_count, max_item_volume) values
          (${COMPONENT_HOLDS[0]}, ${VEHICLE}, null, null, null),
          (${COMPONENT_HOLDS[1]}, ${VEHICLE}, null, null, null),
          (${CARGO_HOLD}, ${VEHICLE}, 0, 20, 2000),
          (95101, ${ONLY_COMPONENTS_VEHICLE}, null, null, null),
          (95102, ${ONLY_COMPONENTS_VEHICLE}, null, null, null),
          (95201, ${TWO_CARGO_VEHICLE}, 0, 20, 2000),
          (95202, ${TWO_CARGO_VEHICLE}, 0, 20, 2000);
        update dune.inventories set inventory_type = 0 where actor_id = ${CHEST};
      `);
    } else {
      await pool.query(`
        insert into dune.inventories (id, actor_id, max_item_count, max_item_volume) values
          (${CARGO_HOLD}, ${VEHICLE}, 20, 2000);
      `);
    }
    // A second chest at the same base whose ACTOR id equals the first chest's INVENTORY id. A bare integer cannot say which
    // of the two it means; the typed target must say what it resolved to.
    await pool.query(`
      insert into dune.actors (id, map, partition_id) values (${LOOSE_CHEST}, 'HaggaBasin', 3);
      insert into dune.placeables (id, owner_entity_id, building_type) values (${LOOSE_CHEST}, ${ENTITY_ID}, 'storagecontainer_placeable');
      insert into dune.inventories (id, actor_id, max_item_count${inventoryType ? ", inventory_type" : ""})
        values (${LOOSE_CHEST * 10 + 1}, ${LOOSE_CHEST}, 30${inventoryType ? ", 0" : ""});
      insert into dune.permission_actor (actor_id, actor_name) values (${LOOSE_CHEST}, 'Dump Box');
    `);
    return run(pool, await allRows(pool));
  });
}

const rowsIn = async (pool, inventoryId) => Number((await pool.query("select count(*) as n from dune.items where inventory_id = $1", [inventoryId])).rows[0].n);
const allRows = async (pool) => Number((await pool.query("select count(*) as n from dune.items")).rows[0].n);
const GIVE = { templateId: "ScrapMetal", quantity: 5 };
const MODES = [
  ["give", (db, id, options, request = GIVE) => giveItemToStorage(db, id, request, options)],
  ["fill", (db, id, options, request = GIVE) => fillItemToStorage(db, REPO_ROOT, id, request, options)]
];
const THREE_STACKS = { templateId: "ScrapMetal", quantity: 1200 }; // stack size 500: three rows

for (const [mode, run] of MODES) {
  test(`real PostgreSQL: the Storage ${mode} writes a vehicle's item into its cargo hold, not into a lower-id component hold`, async (t) => {
    await withDatabase(t, async (pool) => {
      const before = await allRows(pool);
      const answer = await run(pgTransactionalDb(pool), VEHICLE);
      assert.equal(answer.given, 5);
      assert.equal(await rowsIn(pool, CARGO_HOLD), 1, "the cargo hold received the row");
      for (const hold of COMPONENT_HOLDS) assert.equal(await rowsIn(pool, hold), 0, `component hold ${hold} stays empty`);
      assert.equal(await allRows(pool), before + 1);
      assert.equal(String(answer.storage.id), String(CARGO_HOLD));
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses a vehicle that has only component holds and writes nothing`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      await assert.rejects(() => run(pgTransactionalDb(pool), ONLY_COMPONENTS_VEHICLE), /no storage inventory|cargo hold|storage module/i);
      assert.equal(await allRows(pool), baseline);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses a vehicle with two cargo holds and writes nothing`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      await assert.rejects(() => run(pgTransactionalDb(pool), TWO_CARGO_VEHICLE), /more than one|separate/i);
      assert.equal(await allRows(pool), baseline);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} into a placeable chest is unchanged by the inventory type`, async (t) => {
    await withDatabase(t, async (pool) => {
      const before = await rowsIn(pool, CHEST * 10);
      const answer = await run(pgTransactionalDb(pool), CHEST);
      assert.equal(answer.given, 5);
      assert.equal(await rowsIn(pool, CHEST * 10), before + 1);
      assert.equal(String(answer.storage.id), String(CHEST * 10));
    });
  });

  test(`real PostgreSQL: the Storage ${mode} still works on a database whose inventories have no inventory_type column`, async (t) => {
    await withDatabase(t, async (pool) => {
      const before = await rowsIn(pool, CHEST * 10);
      const answer = await run(pgTransactionalDb(pool), CHEST);
      assert.equal(answer.given, 5);
      assert.equal(await rowsIn(pool, CHEST * 10), before + 1);
    }, { inventoryType: false });
  });

  // Fail closed: without inventory_type the cargo hold cannot be told from a component hold, so a vehicle is
  // refused rather than given the lowest-id inventory, which can be a component hold.
  test(`real PostgreSQL: the Storage ${mode} refuses a vehicle on a database without the inventory_type column and writes nothing`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      await assert.rejects(() => run(pgTransactionalDb(pool), VEHICLE), /cargo hold|inventory_type|not supported/i);
      assert.equal(await allRows(pool), baseline);
    }, { inventoryType: false });
  });

  test(`real PostgreSQL: the Storage ${mode} says what it resolved: the actor, its kind, name and class`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      const vehicle = await run(db, VEHICLE);
      assert.deepEqual(vehicle.target, { actorId: String(VEHICLE), kind: "vehicle", name: "Sandy Buggy", class: "BP_Buggy_C" });
      const chest = await run(db, CHEST);
      assert.deepEqual(chest.target, { actorId: String(CHEST), kind: "placeable", name: "Ore Locker", class: "storagecontainer_placeable" });
    });
  });

  test(`real PostgreSQL: the Storage ${mode} writes to the ACTOR a bare id names, and the answer shows which container that was`, async (t) => {
    await withDatabase(t, async (pool) => {
      // LOOSE_CHEST is the actor id AND the id of the first chest's inventory. The id means the actor; the answer must make
      // that visible, so a caller who meant the other container sees the mismatch at once.
      const chestBefore = await rowsIn(pool, CHEST * 10);
      const answer = await run(pgTransactionalDb(pool), LOOSE_CHEST);
      assert.equal(await rowsIn(pool, CHEST * 10), chestBefore, "the chest whose inventory id equals the number is untouched");
      assert.equal(await rowsIn(pool, LOOSE_CHEST * 10 + 1), 1);
      assert.equal(answer.target.name, "Dump Box");
      assert.equal(answer.target.actorId, String(LOOSE_CHEST));
    });
  });

  test(`real PostgreSQL: the Storage ${mode} with expect refuses a target of another kind and writes nothing`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      const db = pgTransactionalDb(pool);
      await assert.rejects(() => run(db, CHEST, { expect: "vehicle" }), /placeable.*not a vehicle|not a vehicle/i);
      await assert.rejects(() => run(db, VEHICLE, { expect: "placeable" }), /vehicle.*not a placeable|not a placeable/i);
      assert.equal(await allRows(pool), baseline);
      assert.equal((await run(db, VEHICLE, { expect: "vehicle" })).given, 5);
      assert.equal((await run(db, CHEST, { expect: "placeable" })).given, 5);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} with expectName refuses another name (case and spaces ignored) and writes nothing`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      const db = pgTransactionalDb(pool);
      await assert.rejects(() => run(db, LOOSE_CHEST, { expectName: "Ore Locker" }), /named .*Dump Box|not .*Ore Locker/i);
      assert.equal(await allRows(pool), baseline);
      assert.equal((await run(db, LOOSE_CHEST, { expectName: "  dump BOX " })).given, 5);
    });
  });
}

for (const [mode, run] of MODES) {
  for (const [nth, request] of [[1, GIVE], [2, THREE_STACKS], [3, THREE_STACKS]]) {
    test(`real PostgreSQL: a failure after inserted row ${nth} rolls the vehicle ${mode} back completely`, async (t) => {
      await withDatabase(t, async (pool, baseline) => {
        const { db, seen } = failingOnInsert(pool, nth);
        await assert.rejects(() => run(db, VEHICLE, undefined, request), new RegExp(INJECTED));
        assert.equal(seen.fired, true, `the failure was injected after insert statement ${nth} (saw ${seen.inserts})`);
        assert.equal(await allRows(pool), baseline, "a failed give leaves no partial rows");
      });
    });
  }
}

for (const [mode, run] of MODES) {
  test(`real PostgreSQL: the Storage ${mode} keeps writing into a placeable's only inventory whatever its inventory_type`, async (t) => {
    await withDatabase(t, async (pool) => {
      await pool.query("update dune.inventories set inventory_type = 3 where actor_id = $1", [LOOSE_CHEST]);
      const answer = await run(pgTransactionalDb(pool), LOOSE_CHEST);
      assert.equal(answer.given, 5);
      assert.equal(await rowsIn(pool, LOOSE_CHEST * 10 + 1), 1);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses a placeable with two inventories and none of type 0, and writes nothing`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      await pool.query("update dune.inventories set inventory_type = 3 where actor_id = $1", [LOOSE_CHEST]);
      await pool.query("insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values ($1, $2, 12, 10)", [LOOSE_CHEST * 10 + 2, LOOSE_CHEST]);
      await assert.rejects(() => run(pgTransactionalDb(pool), LOOSE_CHEST), /separate storage inventories/i);
      assert.equal(await allRows(pool), baseline);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses a placeable with a type 0 inventory next to another one, and writes nothing`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      // Type 0 is how a vehicle's cargo hold is told from its component holds; a placeable's storage inventory is not picked that way,
      // so a placeable with two inventories is never guessed at, whatever their types.
      await pool.query("update dune.inventories set inventory_type = 0 where actor_id = $1", [LOOSE_CHEST]);
      await pool.query("insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values ($1, $2, 4, 45)", [LOOSE_CHEST * 10 + 2, LOOSE_CHEST]);
      await assert.rejects(() => run(pgTransactionalDb(pool), LOOSE_CHEST), /separate storage inventories/i);
      assert.equal(await allRows(pool), baseline);
    });
  });
}

test("real PostgreSQL: a failed Storage give leaves a vehicle's cargo hold exactly as it was", async (t) => {
  await withDatabase(t, async (pool) => {
    await pool.query("insert into dune.items (inventory_id, template_id, stack_size, position_index, stats) values ($1, 'Spice', 3, 0, '{}'::jsonb)", [CARGO_HOLD]);
    const { db } = failingOnInsert(pool, 1);
    await assert.rejects(() => giveItemToStorage(db, VEHICLE, GIVE), new RegExp(INJECTED));
    assert.deepEqual((await pool.query("select template_id, stack_size::int as n, position_index::int as p from dune.items where inventory_id = $1 order by id", [CARGO_HOLD])).rows, [{ template_id: "Spice", n: 3, p: 0 }]);
  });
});
