import test from "node:test";
import assert from "node:assert/strict";
import { addBaseContainerItem, deleteBaseContainerItem, fillItemToBaseContainer, giveItemToBaseContainer, giveItemToStorage, giveMultipleItemsToBaseContainer } from "../src/duneDb.js";
import { pgConnectionConfig, pgTransactionalDb } from "../test-support/pgIntegrationDb.js";
import pg from "pg";
import {
  BUILDING_ACTOR,
  CHEST,
  GENERATOR,
  ORPHAN_PLACEABLE,
  OTHER_CHEST,
  REFINERY,
  itemsIn,
  retryOnTransientDisconnect,
  waitUntilBlockedOnLock,
  withBaseContainerDatabase
} from "../test-support/baseContainerFixture.js";

// Real PostgreSQL rather than a mocked db. Three of the guarantees this feature
// rests on cannot be proved by string-matching SQL: that the ownership query
// actually isolates one base's containers from another's and from the fuel
// inventories the Power tab owns, that `for update of inv` actually serializes
// two adds onto distinct slots when the schema has no unique constraint to
// catch a collision, and that an add genuinely blocks on the lock a delete
// holds rather than racing past it.
//
// The schema and seed are shared with the delete suite; see
// test-support/baseContainerFixture.js.
const CHEST_INVENTORY = CHEST * 10;
const GENERATOR_INVENTORY = GENERATOR * 10;
const OTHER_CHEST_INVENTORY = OTHER_CHEST * 10;
const REFINERY_INVENTORY = REFINERY * 10;
const ORPHAN_INVENTORY = ORPHAN_PLACEABLE * 10;

function withDatabase(t, run) {
  return withBaseContainerDatabase(t, {
    namePrefix: "dune_container_item_add",
    unavailableLabel: "the base container item add integration test"
  }, run);
}

const SCRAP = { itemId: "ScrapMetal", quantity: 25 };

test("real PostgreSQL: an add lands in the highest free slot and leaves every existing row untouched", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const before = await itemsIn(pool, CHEST_INVENTORY);
    assert.deepEqual(before.map((row) => Number(row.position_index)), [0, 1, 2]);

    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, SCRAP);
    assert.equal(result.ok, true);
    assert.equal(result.added.positionIndex, 44);
    assert.equal(result.group, "storage");

    const after = await itemsIn(pool, CHEST_INVENTORY);
    assert.equal(after.length, 4);
    // The three pre-existing rows are byte-identical -- an add must not
    // renumber, reorder or restack anything already in the box.
    assert.deepEqual(after.slice(0, 3), before);
    assert.equal(Number(after[3].position_index), 44);
    assert.equal(Number(after[3].stack_size), 25);
  });
});

test("real PostgreSQL: an add to an empty container starts at the top of its grid", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await pool.query("delete from dune.items where inventory_id = $1", [CHEST_INVENTORY]);
    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, SCRAP);
    assert.equal(result.added.positionIndex, 44);
    const rows = await itemsIn(pool, CHEST_INVENTORY);
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].position_index), 44);
  });
});

test("real PostgreSQL: another base's container cannot be reached through this base", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    // A real placeable with a real inventory -- just not one whose entity chain
    // resolves to BUILDING_ACTOR's claim.
    await assert.rejects(
      () => addBaseContainerItem(db, BUILDING_ACTOR, OTHER_CHEST, SCRAP),
      /not found at the selected base/
    );
    const rows = await itemsIn(pool, OTHER_CHEST_INVENTORY);
    assert.equal(rows.length, 1, "the other base's chest is unchanged");
    assert.equal(rows[0].template_id, "Spice");
  });
});

test("real PostgreSQL: a generator's fuel inventory cannot be reached", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    // Same base, same entity, real inventory -- excluded only by the
    // inventory_types allowlist join. This is the case that join buys, and the
    // Power tab owns this inventory.
    await assert.rejects(
      () => addBaseContainerItem(db, BUILDING_ACTOR, GENERATOR, SCRAP),
      /not found at the selected base/
    );
    const rows = await itemsIn(pool, GENERATOR_INVENTORY);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].template_id, "Oil");
    assert.equal(Number(rows[0].stack_size), 900);
  });
});

test("real PostgreSQL: a refinery at the same base is refused as a non-storage group", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    // On the allowlist, so the ownership query resolves it -- and then the
    // group check is what refuses it. A refining slot can be referenced by an
    // active job, so it stays read-only even with the map stopped.
    await assert.rejects(
      () => addBaseContainerItem(db, BUILDING_ACTOR, REFINERY, SCRAP),
      /only be added to Storage containers/
    );
    assert.equal((await itemsIn(pool, REFINERY_INVENTORY)).length, 0);
  });
});

test("real PostgreSQL: a placeable that belongs to no base is refused", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await assert.rejects(
      () => addBaseContainerItem(db, BUILDING_ACTOR, ORPHAN_PLACEABLE, SCRAP),
      /not found at the selected base/
    );
    assert.equal((await itemsIn(pool, ORPHAN_INVENTORY)).length, 0);
  });
});

test("real PostgreSQL: a full container refuses the add and inserts nothing", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    // Fill the 45-slot chest exactly. count(*) counts rows, so this is full at
    // 45 regardless of how large the stacks are.
    await pool.query(`
      insert into dune.items (inventory_id, template_id, stack_size, position_index, stats)
      select $1, 'Filler', 1, generate_series(3, 44), '{}'::jsonb`, [CHEST_INVENTORY]);
    assert.equal((await itemsIn(pool, CHEST_INVENTORY)).length, 45);

    await assert.rejects(
      () => addBaseContainerItem(db, BUILDING_ACTOR, CHEST, SCRAP),
      /full: 45 of 45/
    );
    assert.equal((await itemsIn(pool, CHEST_INVENTORY)).length, 45, "nothing was inserted");
  });
});

test("real PostgreSQL: an add never merges into an existing stack of the same template", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    // Slot 0 already holds 500 ScrapMetal. Adding more must be a new row, not a
    // top-up -- the add panel states this contract to the operator out loud.
    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "ScrapMetal", quantity: 300 });
    assert.equal(result.added.positionIndex, 44);

    const rows = await itemsIn(pool, CHEST_INVENTORY);
    const scrap = rows.filter((row) => row.template_id === "ScrapMetal");
    assert.equal(scrap.length, 3, "three separate ScrapMetal rows, not two");
    assert.equal(Number(rows[0].stack_size), 500, "slot 0 is untouched");
    assert.deepEqual(scrap.map((row) => Number(row.stack_size)).sort((a, b) => a - b), [300, 400, 500]);
  });
});

test("real PostgreSQL: the inserted row always carries non-null stats", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    // dune.items.stats is NOT NULL with NO default in production, so an insert
    // that omitted it would raise rather than default -- this pins that the
    // column is always in the insert list.
    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, SCRAP);
    const { rows } = await pool.query("select stats from dune.items where id = $1", [result.added.itemId]);
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].stats, null);
    // A resource gets an empty stat block, not invented durability.
    assert.deepEqual(rows[0].stats.FItemStackAndDurabilityStats, [[], {}]);
  });
});

test("real PostgreSQL: an item id above Number.MAX_SAFE_INTEGER survives as a string", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await pool.query("select setval('dune.items_id_seq', 9007199254740993)");
    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, SCRAP);
    assert.equal(typeof result.added.itemId, "string");
    // Round-trips exactly: a Number cast anywhere in the path would have
    // rounded this to an id that does not exist.
    const { rows } = await pool.query("select id::text as id from dune.items where id = $1", [result.added.itemId]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, result.added.itemId);
    assert.ok(Number(result.added.itemId) > Number.MAX_SAFE_INTEGER);
  });
});

// The two locking tests below open a second connection deliberately, so they
// cannot use the shared pool's transactional wrapper for both sides.
async function withSecondConnection(database, run) {
  const client = new pg.Client(pgConnectionConfig(database));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end().catch(() => {});
  }
}

test("real PostgreSQL: two concurrent adds serialize onto distinct slots", async (t) => {
  await retryOnTransientDisconnect(() => withDatabase(t, async (pool) => {
    return withSecondConnection(await currentDatabase(pool), async (client) => {
      // A holds the inventory row. B's ownership query must block on it rather
      // than racing ahead to claim the same slot.
      await client.query("begin");
      await client.query("select id from dune.inventories where id = $1 for update", [CHEST_INVENTORY]);

      const db = pgTransactionalDb(pool);
      const pending = addBaseContainerItem(db, BUILDING_ACTOR, CHEST, SCRAP);
      assert.equal(await waitUntilBlockedOnLock(pool), true, "the add must block on the held row lock");

      // A inserts at slot 44 and commits. B then re-evaluates under READ
      // COMMITTED, sees the committed row, and must compute 43 -- not 44.
      await client.query(`
        insert into dune.items (inventory_id, template_id, stack_size, position_index, stats)
        values ($1, 'Water', 10, 44, '{}'::jsonb)`, [CHEST_INVENTORY]);
      await client.query("commit");

      const result = await pending;
      assert.equal(result.added.positionIndex, 43, "the waiter must not reuse the slot taken while it blocked");

      const rows = await itemsIn(pool, CHEST_INVENTORY);
      const indices = rows.map((row) => Number(row.position_index));
      assert.deepEqual(indices, [0, 1, 2, 43, 44]);
      assert.equal(new Set(indices).size, indices.length, "no two rows share a slot");
    });
  }));
});

test("real PostgreSQL: an add blocks while a delete holds its item and inventory lock", async (t) => {
  await retryOnTransientDisconnect(() => withDatabase(t, async (pool) => {
    return withSecondConnection(await currentDatabase(pool), async (client) => {
      // What this proves, precisely: WHEN a transaction holds the lock
      // deleteBaseContainerItem takes, an add blocks on it and then reads
      // the occupied positions afresh. That is a statement about the ADD's
      // locking, and it was verified by mutation -- removing the add's
      // `for update of inv` makes this test fail.
      //
      // What it does NOT prove: that the delete still takes `inv` in its lock
      // list. The lock below is this test's own SQL, so trimming production's
      // to `for update of i` leaves this green -- also confirmed by mutation.
      // The guard for that is the unit assertion in db.test.js, "container
      // item delete locks the item and its inventory rather than the CTE".
      // Both are needed; neither covers the other.
      await pool.query("update dune.items set position_index=44 where inventory_id=$1 and position_index=2", [CHEST_INVENTORY]);
      const target = (await itemsIn(pool, CHEST_INVENTORY)).find((row) => Number(row.position_index) === 44);
      await client.query("begin");
      await client.query(
        "select i.id from dune.items i join dune.inventories inv on inv.id = i.inventory_id where i.id = $1 for update of i, inv",
        [target.id]);

      const db = pgTransactionalDb(pool);
      const pending = addBaseContainerItem(db, BUILDING_ACTOR, CHEST, SCRAP);
      assert.equal(await waitUntilBlockedOnLock(pool), true, "the add must block on the delete's inventory lock");

      // Release by deleting the top slot, exactly as the real delete would.
      await client.query("delete from dune.items where id = $1", [target.id]);
      await client.query("commit");

      const result = await pending;
      // The waiter sees the committed delete and reuses the newly freed high slot.
      assert.equal(result.added.positionIndex, 44);
      const indices = (await itemsIn(pool, CHEST_INVENTORY)).map((row) => Number(row.position_index));
      assert.deepEqual(indices, [0, 1, 44]);
      assert.equal(new Set(indices).size, indices.length);
    });
  }));
});

// The delete is imported so the suite fails to load if the two functions ever
// drift apart in signature; it is exercised for real by its own suite.
assert.equal(typeof deleteBaseContainerItem, "function");

async function currentDatabase(pool) {
  const { rows } = await pool.query("select current_database() as name");
  return rows[0].name;
}

// Type-restricted 1.6.0 containers (issue 1418): the building type has to come
// back through the real ownership query, and a refused item must leave the
// inventory untouched.
test("real PostgreSQL: a Mineral Vault refuses an item off its list and takes one on it", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await pool.query("update dune.placeables set building_type = 'C4OreContainer_Placeable' where id = $1", [CHEST]);
    // Give needs the volume columns this shared fixture's minimal schema omits.
    await pool.query("alter table dune.items add column if not exists volume_override real");
    await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
    const before = await itemsIn(pool, CHEST_INVENTORY);

    const added = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "SpiceSand", quantity: 5 });
    assert.deepEqual(added.skippedNotAccepted.map((entry) => entry.templateId), ["SpiceSand"]);
    assert.equal(added.added, undefined);
    const given = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: "SpiceSand", quantity: 5 });
    assert.deepEqual(given.skippedNotAccepted.map((entry) => entry.templateId), ["SpiceSand"]);
    await assert.rejects(giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, {
      items: [{ templateId: "SpiceSand", quantity: 5 }]
    }), /Nothing was given.*SpiceSand/);
    const direct = await giveItemToStorage(db, CHEST, { templateId: "SpiceSand", quantity: 5 });
    assert.deepEqual(direct.skippedNotAccepted.map((entry) => entry.templateId), ["SpiceSand"]);
    const unknown = await giveItemToStorage(db, CHEST, { templateId: "FixtureCustomOre", quantity: 5 });
    assert.deepEqual(unknown.skippedNotAccepted.map((entry) => entry.templateId), ["FixtureCustomOre"]);
    assert.deepEqual(await itemsIn(pool, CHEST_INVENTORY), before, "a refused item must write nothing");

    const accepted = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "CopperBar", quantity: 5 });
    assert.equal(accepted.skippedNotAccepted, undefined);
    assert.equal(accepted.added.templateId, "CopperBar");
    assert.equal((await itemsIn(pool, CHEST_INVENTORY)).length, before.length + 1);

    // The game lists the tag Items.RawResources.Metal for this container as well
    // as 15 ids, so ScrapMetal (a member of that tag, not one of the 15) goes in.
    const scrap = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, SCRAP);
    assert.equal(scrap.skippedNotAccepted, undefined, "ScrapMetal carries the metal tag the Mineral Vault accepts");
    assert.equal(scrap.added.templateId, "ScrapMetal");

    // Give and the standalone Storage give take a metal-tag item the same way.
    const before2 = (await itemsIn(pool, CHEST_INVENTORY)).length;
    const givenScrap = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: "ScrapMetal", quantity: 5 });
    assert.equal(givenScrap.skippedNotAccepted, undefined);
    const storedScrap = await giveItemToStorage(db, CHEST, { templateId: "ScrapMetal", quantity: 5 });
    assert.equal(storedScrap.skippedNotAccepted, undefined);
    assert.ok((await itemsIn(pool, CHEST_INVENTORY)).length > before2, "both gives wrote a row");
  });
});

test("container writes use catalog spelling before applying stack and volume limits", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await withVolumeColumns(pool, 0);
    await pool.query("update dune.placeables set building_type = 'C4OreContainer_Placeable' where id = $1", [CHEST]);
    await pool.query("delete from dune.items where inventory_id = $1", [CHEST_INVENTORY]);
    const item = { itemId: "scrapmetal", quantity: 5 };
    const add = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { ...item, quantity: 600 });
    assert.equal(add.added.templateId, "ScrapMetal");
    const give = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, item);
    assert.equal(give.inserted.template_id, "ScrapMetal");
    const fill = await fillItemToBaseContainer(db, process.cwd(), BUILDING_ACTOR, CHEST, item);
    assert.equal(fill.inserted.template_id, "ScrapMetal");
    await giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, { items: [item] });
    await giveItemToStorage(db, CHEST, item);
    const rows = await itemsIn(pool, CHEST_INVENTORY);
    assert.deepEqual(rows.map(row => row.template_id), Array(5).fill("ScrapMetal"));
    assert.deepEqual(rows.map(row => Number(row.stack_size)).sort((a, b) => a - b), [5, 5, 5, 5, 500]);
    await pool.query("update dune.placeables set building_type = 'C4ComponentsContainer_Placeable' where id = $1", [CHEST]);
    const refused = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, item);
    assert.equal(refused.skippedNotAccepted[0].templateId, "ScrapMetal");
    assert.match(refused.message, /ScrapMetal/);
    assert.deepEqual(await itemsIn(pool, CHEST_INVENTORY), rows);
    // An id the catalog does not carry is refused by a typed container unless its own list names it.
    const custom = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "CustomUnlistedId", quantity: 1 });
    assert.equal(custom.skippedNotAccepted[0].templateId, "CustomUnlistedId");
    assert.deepEqual(await itemsIn(pool, CHEST_INVENTORY), rows);
  });
});

// An uncatalogued id is refused by the Components container too (only its own list is accepted). A catalogued ID
// written in another case must follow its existing rule.
test("real PostgreSQL: case variants of refused IDs write nothing to a Components container", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await pool.query("update dune.placeables set building_type = 'C4ComponentsContainer_Placeable' where id = $1", [CHEST]);
    await pool.query("alter table dune.items add column if not exists volume_override real");
    await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
    const before = await itemsIn(pool, CHEST_INVENTORY);
    const added = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "spicesand", quantity: 5 });
    assert.deepEqual(added.skippedNotAccepted.map((entry) => entry.templateId), ["SpiceSand"]);
    const given = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: "SPICESAND", quantity: 5 });
    assert.deepEqual(given.skippedNotAccepted.map((entry) => entry.templateId), ["SpiceSand"]);
    assert.deepEqual(await itemsIn(pool, CHEST_INVENTORY), before, "a refused item must write nothing");
  });
});

// Issue #439: the add checked the row COUNT against the slot count but never
// the container's volume limit.

async function withVolumeColumns(pool, maxVolume) {
  // The shared fixture's minimal schema omits the volume columns; production
  // has both. Created here so the suite also keeps covering the no-column path.
  await pool.query("alter table dune.items add column if not exists volume_override real");
  await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
  await pool.query("update dune.inventories set max_item_volume = $2 where id = $1", [CHEST_INVENTORY, maxVolume]);
}

// The seed chest holds ScrapMetal 500 (0.15 each), MagnetiteOre 200 (0.3 each)
// and ScrapMetal 400: 75 + 60 + 60 = 195 volume.
const SEED_CHEST_VOLUME = 195;

test("real PostgreSQL (439): an add that fits the remaining volume is written whole", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await withVolumeColumns(pool, SEED_CHEST_VOLUME + 3);
    // 20 x 0.15 = 3.0 exactly fills the container.
    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "sCrApMeTaL", quantity: 20 });
    assert.equal(result.added.templateId, "ScrapMetal");
    assert.equal(result.added.quantity, 20);
    assert.equal(result.clamped, false);
    assert.equal((await itemsIn(pool, CHEST_INVENTORY)).length, 4);
  });
});

test("real PostgreSQL (439): an add larger than the remaining volume is clamped to what fits and says so", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await withVolumeColumns(pool, SEED_CHEST_VOLUME + 3);
    // 3.0 volume left at 0.15 each = 20 units.
    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "ScrapMetal", quantity: 100 });
    assert.equal(result.added.quantity, 20);
    assert.equal(result.requested, 100);
    assert.equal(result.clamped, true);
    assert.equal(result.clampReason, "volume");
    assert.match(result.message, /remaining volume/);
    const rows = await itemsIn(pool, CHEST_INVENTORY);
    assert.equal(rows.length, 4);
    assert.equal(Number(rows[3].stack_size), 20);
    // The container is now exactly full by volume: one more unit is refused.
    await assert.rejects(
      () => addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "ScrapMetal", quantity: 1 }),
      /full by volume/
    );
    assert.equal((await itemsIn(pool, CHEST_INVENTORY)).length, 4, "the refused add inserted nothing");
  });
});

test("real PostgreSQL (439): an add with no room for even one unit is refused and writes nothing", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await withVolumeColumns(pool, SEED_CHEST_VOLUME);
    const before = await itemsIn(pool, CHEST_INVENTORY);
    await assert.rejects(
      () => addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "ScrapMetal", quantity: 1 }),
      /full by volume/
    );
    assert.deepEqual(await itemsIn(pool, CHEST_INVENTORY), before);
  });
});

test("real PostgreSQL (439): an explicit per-unit volume_override on a resident row counts times its stack", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await withVolumeColumns(pool, 10);
    await pool.query("delete from dune.items where inventory_id = $1", [CHEST_INVENTORY]);
    // 8 units at 1.0 each = 8 of 10 used; 2 left = 13 ScrapMetal at 0.15.
    await pool.query(`
      insert into dune.items (inventory_id, template_id, stack_size, position_index, stats, volume_override)
      values ($1, 'ScrapMetal', 8, 0, '{}'::jsonb, 1.0)`, [CHEST_INVENTORY]);
    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "ScrapMetal", quantity: 50 });
    assert.equal(result.added.quantity, 13);
    assert.equal(result.clampReason, "volume");
  });
});

test("real PostgreSQL (439): a max_item_volume of zero means no volume limit", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await withVolumeColumns(pool, 0);
    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "ScrapMetal", quantity: 500 });
    assert.equal(result.added.quantity, 500);
    assert.equal(result.clamped, false);
  });
});

test("real PostgreSQL (439): an item with no catalogued volume is refused without changing inventory", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await withVolumeColumns(pool, 1);
    const before = await itemsIn(pool, CHEST_INVENTORY);
    await assert.rejects(
      () => addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "TotallyUncataloguedTestItem", quantity: 3 }),
      /missing catalogued volume data/
    );
    assert.deepEqual(await itemsIn(pool, CHEST_INVENTORY), before);
  });
});

test("real PostgreSQL (439): a container holding an item of unknown volume refuses a volume-tracked add rather than guessing", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await withVolumeColumns(pool, 1000);
    await pool.query(`
      insert into dune.items (inventory_id, template_id, stack_size, position_index, stats)
      values ($1, 'TotallyUncataloguedTestItem', 5, 10, '{}'::jsonb)`, [CHEST_INVENTORY]);
    const before = await itemsIn(pool, CHEST_INVENTORY);
    await assert.rejects(
      () => addBaseContainerItem(db, BUILDING_ACTOR, CHEST, SCRAP),
      /volume cannot be calculated safely/
    );
    assert.deepEqual(await itemsIn(pool, CHEST_INVENTORY), before);
  });
});

test("real PostgreSQL (439): a stack-limit clamp and a volume clamp report the volume reason", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await withVolumeColumns(pool, SEED_CHEST_VOLUME + 3);
    // ScrapMetal stacks to 500; asking for 1200 is cut to 500 by the stack limit
    // and then to 20 by the volume.
    const result = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: "ScrapMetal", quantity: 1200 });
    assert.equal(result.added.quantity, 20);
    assert.equal(result.requested, 1200);
    assert.equal(result.clampReason, "volume");
  });
});

test("Add skips occupied high slots and keeps low holes free", async t => {
  await withDatabase(t, async pool => {
    await pool.query("update dune.items set position_index=44 where inventory_id=$1 and position_index=1", [CHEST_INVENTORY]);
    const result = await addBaseContainerItem(pgTransactionalDb(pool), BUILDING_ACTOR, CHEST, { ...SCRAP, quality: 4 });
    assert.equal(result.added.positionIndex, 43);
    assert.equal(result.added.qualityLevel, 0);
    assert.equal(result.gradeIgnored, 4);
    assert.deepEqual((await itemsIn(pool, CHEST_INVENTORY)).map(row => Number(row.position_index)), [0, 2, 43, 44]);
  });
});
