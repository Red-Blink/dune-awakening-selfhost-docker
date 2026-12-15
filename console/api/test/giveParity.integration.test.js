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
  { name: "one stack of a resource", request: { templateId: "ScrapMetal", quantity: 25 }, rows: 1 },
  // The catalog stack size of ScrapMetal is 500, so 4000 is 8 stacks. If that catalog entry changes, `rows` fails first.
  { name: "a quantity that needs more than one stack", request: { templateId: "ScrapMetal", quantity: 4000 }, rows: 8 },
  { name: "a resource with an explicit quality", request: { templateId: "ScrapMetal", quantity: 7, quality: 3 }, rows: 1 }
];

for (const { name, request, rows } of CASES) {
  test(`real PostgreSQL: Storage give and base give store the same rows for ${name}`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      await emptyChest(pool);
      const viaBase = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, request);
      assert.equal(viaBase.skippedNotAccepted, undefined, "the base path accepts this item");
      const baseRows = await storedShape(pool);
      assert.equal(baseRows.length, rows, "the base path stored the expected number of stacks");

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

// A database whose statement after the Nth `insert into dune.items` fails: the failure lands in the middle of a give
// (or of a batch), with N inserts already run in the transaction. Whatever the path, nothing may stay behind. `seen`
// says whether the failure really fired, so a path that issues fewer inserts cannot pass without being tested.
// The rollback itself is done by the transaction helper of test-support, as in the other integration suites: these
// tests show that every write of a give goes through the transaction handle and that its error propagates.
const INJECTED = "injected failure after an inserted row";
function failingOnInsert(pool, nth) {
  const real = pgTransactionalDb(pool);
  const seen = { inserts: 0, fired: false };
  const db = {
    query: real.query,
    transaction: (fn) => real.transaction(async (tx) => fn({
      query: async (text, values) => {
        if (seen.fired) throw new Error(INJECTED);
        const result = await tx.query(text, values);
        if (/insert\s+into\s+dune\.items/i.test(String(text))) {
          seen.inserts += 1;
          if (seen.inserts === nth) { seen.fired = true; throw new Error(INJECTED); }
        }
        return result;
      }
    }))
  };
  return { db, seen };
}

const PATHS = [
  ["Storage give", 1, (db) => giveItemToStorage(db, CHEST, { templateId: "ScrapMetal", quantity: 25 })],
  ["Storage give of several stacks", 1, (db) => giveItemToStorage(db, CHEST, { templateId: "ScrapMetal", quantity: 4000 })],
  ["base give", 1, (db) => giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: "ScrapMetal", quantity: 25 })],
  ["base batch give, first item", 1, (db) => giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, { items: [{ templateId: "ScrapMetal", quantity: 25 }, { templateId: "ScrapMetal", quantity: 3 }] })],
  ["base batch give, second item", 2, (db) => giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, { items: [{ templateId: "ScrapMetal", quantity: 25 }, { templateId: "ScrapMetal", quantity: 3 }] })]
];

for (const [label, nth, run] of PATHS) {
  test(`real PostgreSQL: a failure after inserted row ${nth} rolls the ${label} back completely`, async (t) => {
    await withDatabase(t, async (pool) => {
      await emptyChest(pool);
      const before = await storedShape(pool);
      const { db, seen } = failingOnInsert(pool, nth);
      await assert.rejects(() => run(db), new RegExp(INJECTED));
      assert.equal(seen.fired, true, `the ${label} issued ${nth} insert statements, so the failure was injected where intended (saw ${seen.inserts})`);
      assert.deepEqual(await storedShape(pool), before, "a failed give leaves no partial rows");
      const { rows } = await pool.query("select count(*)::int as n from dune.items where inventory_id = $1", [CHEST_INVENTORY]);
      assert.equal(rows[0].n, 0);
    });
  });
}
