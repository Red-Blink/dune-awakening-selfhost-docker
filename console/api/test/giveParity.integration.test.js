import test from "node:test";
import assert from "node:assert/strict";
import { giveItemToBaseContainer, giveItemToStorage, giveMultipleItemsToBaseContainer } from "../src/duneDb.js";
import { pgTransactionalDb } from "../test-support/pgIntegrationDb.js";
import { BUILDING_ACTOR, CHEST, withBaseContainerDatabase } from "../test-support/baseContainerFixture.js";

// Characterisation tests that hold today's behaviour of the give functions
// still, so a later change that folds them into one core can be checked.
// Real PostgreSQL, the same container reached through the Storage-tab path
// (giveItemToStorage, raw actor id) and the base path (giveItemToBaseContainer,
// ownership proved). For an item both accept, the stored rows must be the same
// apart from ids and slot numbers. A failure after a row was inserted must roll
// the whole give back, on every path.
const CHEST_INVENTORY = CHEST * 10;

function withDatabase(t, run) {
  return withBaseContainerDatabase(t, {
    namePrefix: "dune_give_parity",
    unavailableLabel: "the give parity integration test"
  }, async (pool) => {
    // Give needs the volume columns the shared fixture's minimal schema omits.
    await pool.query("alter table dune.items add column if not exists volume_override real");
    await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
    return run(pool);
  });
}

// What a give stores, without the ids and slot numbers that legitimately differ.
async function storedShape(pool) {
  const { rows } = await pool.query(
    `select template_id, stack_size::text as stack_size, quality_level::text as quality_level,
            stats::text as stats, volume_override::text as volume_override
       from dune.items where inventory_id = $1
      order by template_id, stack_size, stats, position_index`, [CHEST_INVENTORY]);
  return rows;
}

async function emptyChest(pool) {
  await pool.query("delete from dune.items where inventory_id = $1", [CHEST_INVENTORY]);
}

const CASES = [
  { name: "one stack of a resource", request: { templateId: "ScrapMetal", quantity: 25 } },
  { name: "a quantity that needs more than one stack", request: { templateId: "ScrapMetal", quantity: 4000 } },
  { name: "a resource with an explicit quality", request: { templateId: "ScrapMetal", quantity: 7, quality: 3 } }
];

for (const { name, request } of CASES) {
  test(`real PostgreSQL: Storage give and base give store the same rows for ${name}`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      await emptyChest(pool);
      const viaBase = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, request);
      assert.equal(viaBase.skippedNotAccepted, undefined, "the base path accepts this item");
      const baseRows = await storedShape(pool);
      assert.ok(baseRows.length > 0, "the base path stored something");

      await emptyChest(pool);
      const viaStorage = await giveItemToStorage(db, CHEST, request);
      assert.equal(viaStorage.skippedNotAccepted, undefined, "the Storage path accepts this item");
      assert.deepEqual(await storedShape(pool), baseRows, "same item, same request: same stored rows");
    });
  });
}

test("real PostgreSQL: a one-item batch stores what a single give stores", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await emptyChest(pool);
    await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: "ScrapMetal", quantity: 25 });
    const single = await storedShape(pool);
    await emptyChest(pool);
    const batch = await giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, { items: [{ templateId: "ScrapMetal", quantity: 25 }] });
    assert.equal(batch.skippedNotAccepted, undefined);
    assert.deepEqual(await storedShape(pool), single);
  });
});

// A database whose next statement after the first inserted item fails: the
// failure lands in the middle of a give, with one row already written in the
// transaction. Whatever the path, nothing may stay behind.
function failingAfterFirstInsert(pool) {
  const real = pgTransactionalDb(pool);
  return {
    query: real.query,
    transaction: (fn) => real.transaction(async (tx) => {
      let inserted = false;
      return fn({
        query: async (text, values) => {
          if (inserted) throw new Error("injected failure after the first inserted row");
          const result = await tx.query(text, values);
          // Fail right after the insert ran: the row is in the transaction when the error lands.
          if (String(text).includes("insert into dune.items")) { inserted = true; throw new Error("injected failure after the first inserted row"); }
          return result;
        }
      });
    })
  };
}

const PATHS = [
  ["Storage give", (db) => giveItemToStorage(db, CHEST, { templateId: "ScrapMetal", quantity: 25 })],
  ["base give", (db) => giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: "ScrapMetal", quantity: 25 })],
  ["base batch give", (db) => giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, { items: [{ templateId: "ScrapMetal", quantity: 25 }, { templateId: "ScrapMetal", quantity: 3 }] })]
];

for (const [label, run] of PATHS) {
  test(`real PostgreSQL: a failure after the first inserted row rolls the ${label} back completely`, async (t) => {
    await withDatabase(t, async (pool) => {
      await emptyChest(pool);
      const before = await storedShape(pool);
      await assert.rejects(() => run(failingAfterFirstInsert(pool)), /injected failure|transaction/i);
      assert.deepEqual(await storedShape(pool), before, "a failed give leaves no partial rows");
      const { rows } = await pool.query("select count(*)::int as n from dune.items where inventory_id = $1", [CHEST_INVENTORY]);
      assert.equal(rows[0].n, 0);
    });
  });
}
