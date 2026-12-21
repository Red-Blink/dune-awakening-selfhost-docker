import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addBaseContainerItem,
  fillItemToBaseContainer,
  giveItemToBaseContainer,
  giveItemToStorage,
  giveMultipleItemsToBaseContainer,
  queueBaseDelete
} from "../src/duneDb.js";
import { pgTransactionalDb } from "../test-support/pgIntegrationDb.js";
import { BUILDING_ACTOR, ENTITY_ID, CHEST, withBaseContainerDatabase } from "../test-support/baseContainerFixture.js";

// Two refusals that Give, Fill and Add must make the same way for a base container. Real PostgreSQL.
//
//  1. A base with a delete queued is frozen from every other write. The route checks that before it reads the request
//     body and opens the write; a delete queued in between used to be written through, because only the Storage-tab
//     writes checked again inside the transaction. Every base-container write now does, and rolls back.
//  2. A container that backs two inventories has no single destination. Give and Fill refuse it; Add used to pick the
//     lower inventory id and write there.
const CHEST_INVENTORY = CHEST * 10;
const TWO_INVENTORY_CHEST = CHEST + 30;
const SCRAP = { templateId: "ScrapMetal", quantity: 5, itemVolume: 0.15 };

function withDatabase(t, run) {
  return withBaseContainerDatabase(t, { namePrefix: "dune_give_refusals", unavailableLabel: "the Give, Fill and Add refusal test" }, async (pool) => {
    await pool.query("alter table dune.items add column if not exists volume_override real");
    await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
    await pool.query(`
      insert into dune.actors (id, map, partition_id) values (${TWO_INVENTORY_CHEST}, 'HaggaBasin', 3);
      insert into dune.placeables (id, owner_entity_id, building_type) values (${TWO_INVENTORY_CHEST}, ${ENTITY_ID}, 'storagecontainer_placeable');
      insert into dune.inventories (id, actor_id, max_item_count) values (${TWO_INVENTORY_CHEST * 10 + 1}, ${TWO_INVENTORY_CHEST}, 45), (${TWO_INVENTORY_CHEST * 10 + 2}, ${TWO_INVENTORY_CHEST}, 45);
    `);
    return run(pool);
  });
}

function isolatedRepoRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "dune-give-refusals-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const allRows = async (pool) => Number((await pool.query("select count(*) as n from dune.items")).rows[0].n);

// The base-container writes: each takes the repo root last (Fill takes it first, as it always has).
const WRITES = [
  ["Give", (db, container, root, req = SCRAP) => giveItemToBaseContainer(db, BUILDING_ACTOR, container, req, root)],
  ["Give several", (db, container, root, req = SCRAP) => giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, container, { items: [req] }, root)],
  ["Fill", (db, container, root, req = SCRAP) => fillItemToBaseContainer(db, root, BUILDING_ACTOR, container, req)],
  ["Add", (db, container, root, req = SCRAP) => addBaseContainerItem(db, BUILDING_ACTOR, container, { templateId: req.templateId, quantity: req.quantity }, root)]
];

for (const [name, run] of WRITES) {
  test(`real PostgreSQL: base ${name} refuses a base with a delete already queued and writes nothing`, async (t) => {
    const root = isolatedRepoRoot(t);
    await withDatabase(t, async (pool) => {
      queueBaseDelete(root, { baseId: BUILDING_ACTOR });
      const before = await allRows(pool);
      await assert.rejects(() => run(pgTransactionalDb(pool), CHEST, root), (error) => /pending delete queued/.test(error.message) && error.conflict === true);
      assert.equal(await allRows(pool), before);
    });
  });

  test(`real PostgreSQL: base ${name} rolls back when a delete of the base is queued while it writes`, async (t) => {
    const root = isolatedRepoRoot(t);
    await withDatabase(t, async (pool) => {
      const original = pgTransactionalDb(pool);
      const db = {
        query: original.query.bind(original),
        transaction: (fn) => original.transaction((tx) => fn({
          query: async (sql, params) => {
            const result = await tx.query(sql, params);
            if (/insert into dune\.items/i.test(sql)) queueBaseDelete(root, { baseId: BUILDING_ACTOR });
            return result;
          }
        }))
      };
      const before = await allRows(pool);
      await assert.rejects(() => run(db, CHEST, root), (error) => /pending delete queued/.test(error.message) && error.conflict === true);
      assert.equal(await allRows(pool), before, "the write was rolled back");
    });
  });

  test(`real PostgreSQL: base ${name} without a queued delete still writes, with or without a repo root`, async (t) => {
    const root = isolatedRepoRoot(t);
    await withDatabase(t, async (pool) => {
      const before = await allRows(pool);
      await run(pgTransactionalDb(pool), CHEST, root);
      assert.equal(await allRows(pool), before + 1);
      await run(pgTransactionalDb(pool), CHEST, "");
      assert.equal(await allRows(pool), before + 2);
    });
  });

  test(`real PostgreSQL: base ${name} refuses a container that backs two inventories and writes nothing`, async (t) => {
    await withDatabase(t, async (pool) => {
      const before = await allRows(pool);
      await assert.rejects(() => run(pgTransactionalDb(pool), TWO_INVENTORY_CHEST, ""), /separate inventories/);
      assert.equal(await allRows(pool), before, "nothing was written to either inventory");
    });
  });
}

// The refusal comes before anything else the write would say: on a base with a delete queued, an item that is not on the
// container's list is refused for the queued delete, not answered "not given" with ok.
for (const [name, run] of WRITES.filter(([label]) => label !== "Give several")) {
  test(`real PostgreSQL: base ${name} checks the queued delete before the container's item list`, async (t) => {
    const root = isolatedRepoRoot(t);
    await withDatabase(t, async (pool) => {
      await pool.query("update dune.placeables set building_type = 'C4OreContainer_Placeable' where id = $1", [CHEST]);
      queueBaseDelete(root, { baseId: BUILDING_ACTOR });
      const off = (db, container, repoRoot) => run(db, container, repoRoot, { templateId: "SpiceSand", itemVolume: 0.15, quantity: 1 });
      await assert.rejects(() => off(pgTransactionalDb(pool), CHEST, root), /pending delete queued/);
    });
  });
}

// V2 round 2, N5: the Storage tab looks up the base of a container before it opens the write (to track it). A lookup that
// fails for a reason of its own (a dropped connection) says so; it is not reported as "the container changed".
test("real PostgreSQL: Storage give into a base chest reports a failed base lookup as itself and writes nothing", async (t) => {
  await withDatabase(t, async (pool) => {
    const original = pgTransactionalDb(pool);
    let failed = false;
    const db = {
      query: async (sql, params) => {
        if (!failed && /dune\.placeables p/.test(sql)) {
          failed = true;
          throw new Error("terminating connection due to a test failure");
        }
        return original.query(sql, params);
      },
      transaction: original.transaction.bind(original)
    };
    const before = await allRows(pool);
    await assert.rejects(() => giveItemToStorage(db, CHEST, SCRAP, ""), /terminating connection due to a test failure/);
    assert.equal(failed, true, "the lookup ran and failed");
    assert.equal(await allRows(pool), before, "nothing was written");
  });
});
