import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fillItemToStorage, giveItemToStorage, queueBaseDelete, queueVehicleDelete } from "../src/duneDb.js";
import { pgTransactionalDb } from "../test-support/pgIntegrationDb.js";
import { INJECTED, failingOnInsert } from "../test-support/failingInsertDb.js";
import { BUILDING_ACTOR, CLAIM_ACTOR, CHEST, ENTITY_ID, withBaseContainerDatabase } from "../test-support/baseContainerFixture.js";

// Give and Fill must resolve one valid destination before writing. Real PostgreSQL on
// the shared base-container fixture, plus vehicles.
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
const SECOND_CHEST = CHEST + 20;

function withDatabase(t, run, { inventoryType = true } = {}) {
  return withBaseContainerDatabase(t, {
    namePrefix: "dune_give_storage_target",
    unavailableLabel: "the Storage target integration test"
  }, async (pool) => {
    await pool.query("alter table dune.items add column if not exists volume_override real");
    await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
    await pool.query("alter table dune.actors add column state text");
    if (inventoryType) await pool.query("alter table dune.inventories add column inventory_type integer");
    await pool.query(`
      create table dune.vehicles (id bigint primary key references dune.actors(id) on delete cascade);
      insert into dune.actors (id, map, partition_id) values
        (${VEHICLE}, 'HaggaBasin', 3),
        (${ONLY_COMPONENTS_VEHICLE}, 'HaggaBasin', 3),
        (${TWO_CARGO_VEHICLE}, 'HaggaBasin', 3);
      insert into dune.vehicles (id) values (${VEHICLE}), (${ONLY_COMPONENTS_VEHICLE}), (${TWO_CARGO_VEHICLE});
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
    // An additional chest at the same base for ambiguous inventory tests.
    await pool.query(`
      insert into dune.actors (id, map, partition_id) values (${SECOND_CHEST}, 'HaggaBasin', 3);
      insert into dune.placeables (id, owner_entity_id, building_type) values (${SECOND_CHEST}, ${ENTITY_ID}, 'storagecontainer_placeable');
      insert into dune.inventories (id, actor_id, max_item_count${inventoryType ? ", inventory_type" : ""})
        values (${SECOND_CHEST * 10 + 1}, ${SECOND_CHEST}, 30${inventoryType ? ", 0" : ""});
    `);
    return run(pool, await allRows(pool));
  });
}

const rowsIn = async (pool, inventoryId) => Number((await pool.query("select count(*) as n from dune.items where inventory_id = $1", [inventoryId])).rows[0].n);
const allRows = async (pool) => Number((await pool.query("select count(*) as n from dune.items")).rows[0].n);
const GIVE = { templateId: "ScrapMetal", quantity: 5 };
const MODES = [
  ["give", (db, id, repoRoot = REPO_ROOT, request = GIVE) => giveItemToStorage(db, id, request, repoRoot)],
  ["fill", (db, id, repoRoot = REPO_ROOT, request = GIVE) => fillItemToStorage(db, repoRoot, id, request)]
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
      await pool.query("update dune.inventories set inventory_type = 3 where actor_id = $1", [SECOND_CHEST]);
      const answer = await run(pgTransactionalDb(pool), SECOND_CHEST);
      assert.equal(answer.given, 5);
      assert.equal(await rowsIn(pool, SECOND_CHEST * 10 + 1), 1);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses a placeable with two inventories and none of type 0, and writes nothing`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      await pool.query("update dune.inventories set inventory_type = 3 where actor_id = $1", [SECOND_CHEST]);
      await pool.query("insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values ($1, $2, 12, 10)", [SECOND_CHEST * 10 + 2, SECOND_CHEST]);
      await assert.rejects(() => run(pgTransactionalDb(pool), SECOND_CHEST), /separate storage inventories/i);
      assert.equal(await allRows(pool), baseline);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses a placeable with a type 0 inventory next to another one, and writes nothing`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      // Type 0 is how a vehicle's cargo hold is told from its component holds; a placeable's storage inventory is not picked that way,
      // so a placeable with two inventories is never guessed at, whatever their types.
      await pool.query("update dune.inventories set inventory_type = 0 where actor_id = $1", [SECOND_CHEST]);
      await pool.query("insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values ($1, $2, 4, 45)", [SECOND_CHEST * 10 + 2, SECOND_CHEST]);
      await assert.rejects(() => run(pgTransactionalDb(pool), SECOND_CHEST), /separate storage inventories/i);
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


function isolatedRepoRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "dune-storage-target-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

for (const [mode, run] of MODES) {
  test(`real PostgreSQL: the Storage ${mode} refuses a pending vehicle delete`, async (t) => {
    const root = isolatedRepoRoot(t);
    await withDatabase(t, async (pool, baseline) => {
      queueVehicleDelete(root, { vehicleId: VEHICLE });
      await assert.rejects(() => run(pgTransactionalDb(pool), VEHICLE, root), /pending delete queued/);
      assert.equal(await allRows(pool), baseline);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses a pending base delete`, async (t) => {
    const root = isolatedRepoRoot(t);
    await withDatabase(t, async (pool, baseline) => {
      queueBaseDelete(root, { baseId: BUILDING_ACTOR });
      await assert.rejects(() => run(pgTransactionalDb(pool), CHEST, root), /pending delete queued/);
      assert.equal(await allRows(pool), baseline);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} rolls back when a vehicle delete is queued during the insert`, async (t) => {
    const root = isolatedRepoRoot(t);
    await withDatabase(t, async (pool, baseline) => {
      const original = pgTransactionalDb(pool);
      const db = {
        query: original.query.bind(original),
        transaction: (fn) => original.transaction((tx) => fn({
          query: async (sql, params) => {
            const result = await tx.query(sql, params);
            if (/insert into dune\.items/i.test(sql)) queueVehicleDelete(root, { vehicleId: VEHICLE });
            return result;
          }
        }))
      };
      await assert.rejects(() => run(db, VEHICLE, root), /pending delete queued/);
      assert.equal(await allRows(pool), baseline);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses inaccessible vehicle cargo`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      for (const state of ["Travel", "VehicleBackup", "VehicleRecovery"]) {
        await pool.query("update dune.actors set state = $1 where id = $2", [state, VEHICLE]);
        await assert.rejects(() => run(pgTransactionalDb(pool), VEHICLE), /cargo cannot be changed/);
        assert.equal(await allRows(pool), baseline);
      }
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses a picked-up base`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      await pool.query("create table dune.base_backup_linked_actors (actor_id bigint)");
      await pool.query("insert into dune.base_backup_linked_actors values ($1)", [CLAIM_ACTOR]);
      await pool.query("delete from dune.permission_actor where actor_id = $1", [CLAIM_ACTOR]);
      await assert.rejects(() => run(pgTransactionalDb(pool), CHEST), /picked up into a backup/);
      assert.equal(await allRows(pool), baseline);
    });
  });

  test(`real PostgreSQL: the Storage ${mode} refuses a placeable with two inventories even on a legacy schema`, async (t) => {
    await withDatabase(t, async (pool, baseline) => {
      await pool.query("insert into dune.inventories (id, actor_id, max_item_count) values ($1, $2, 45)", [SECOND_CHEST * 10 + 2, SECOND_CHEST]);
      await assert.rejects(() => run(pgTransactionalDb(pool), SECOND_CHEST), /separate storage inventories/);
      assert.equal(await allRows(pool), baseline);
    }, { inventoryType: false });
  });
}
