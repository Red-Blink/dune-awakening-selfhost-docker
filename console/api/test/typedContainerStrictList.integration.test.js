import test from "node:test";
import assert from "node:assert/strict";
import { addBaseContainerItem, fillItemToBaseContainer, giveItemToBaseContainer, giveMultipleItemsToBaseContainer, requireFillToCapacityBasis } from "../src/duneDb.js";
import { typedContainerAcceptedIds, containerAcceptsItem } from "../src/duneDb/typedContainerRules.js";
import { pgTransactionalDb } from "../test-support/pgIntegrationDb.js";
import { BUILDING_ACTOR, CHEST, itemsIn, withBaseContainerDatabase } from "../test-support/baseContainerFixture.js";

// Issues 497 and 498: a type-restricted 1.6.0 container takes only the items on its own list, every other item of the
// catalog is refused, and so is an id the catalog does not carry. A plain container takes any catalog item. Real
// PostgreSQL: every refusal must leave the inventory byte-identical.
const CHEST_INVENTORY = CHEST * 10;
const TYPES = [
  "C4SchematicContainer_Placeable",
  "C4OreContainer_Placeable",
  "C4SandContainer_Placeable",
  "C4ComponentsContainer_Placeable",
  "C4MedicalContainer_Placeable",
  "C4AmmoContainer_Placeable"
];
const UNKNOWN_ID = "NotInTheItemCatalogAtAll";

function withDatabase(t, run) {
  return withBaseContainerDatabase(t, { namePrefix: "dune_typed_strict", unavailableLabel: "the typed container strict-list test" }, run);
}

async function prepare(pool, buildingType) {
  await pool.query("update dune.placeables set building_type = $1 where id = $2", [buildingType, CHEST]);
  await pool.query("alter table dune.items add column if not exists volume_override real");
  await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
}

// An id from another typed container's list that this container does not take (and the catalog carries).
function foreignItem(type) {
  for (const other of TYPES.filter((candidate) => candidate !== type)) {
    const id = typedContainerAcceptedIds(other).find((candidate) => candidate !== "B1C4_Unique_Consumable" && !containerAcceptsItem(type, candidate).accepted);
    if (id) return id;
  }
  throw new Error(`no foreign item for ${type}`);
}

for (const type of TYPES) {
  test(`real PostgreSQL: ${type} refuses a foreign item and an uncatalogued id on every write route, nothing written`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      await prepare(pool, type);
      const before = await itemsIn(pool, CHEST_INVENTORY);
      for (const templateId of [foreignItem(type), UNKNOWN_ID]) {
        const item = { templateId, quantity: 3 };
        const give = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, item);
        assert.deepEqual(give.skippedNotAccepted?.map((entry) => entry.templateId), [templateId], `give ${templateId}`);
        const fill = await fillItemToBaseContainer(db, process.cwd(), BUILDING_ACTOR, CHEST, item);
        assert.deepEqual(fill.skippedNotAccepted?.map((entry) => entry.templateId), [templateId], `fill ${templateId}`);
        const add = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: templateId, quantity: 3 });
        assert.deepEqual(add.skippedNotAccepted?.map((entry) => entry.templateId), [templateId], `add ${templateId}`);
        await assert.rejects(giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, { items: [item] }), /Nothing was given/);
        assert.deepEqual(await itemsIn(pool, CHEST_INVENTORY), before, `${templateId}: a refused item must write nothing`);
      }
    });
  });
}

test("real PostgreSQL: a container's own item is accepted by Give and Add (Schematic Archive)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await prepare(pool, "C4SchematicContainer_Placeable");
    const own = typedContainerAcceptedIds("C4SchematicContainer_Placeable")[0];
    const before = (await itemsIn(pool, CHEST_INVENTORY)).length;
    const add = await addBaseContainerItem(db, BUILDING_ACTOR, CHEST, { itemId: own, quantity: 1 });
    assert.equal(add.skippedNotAccepted, undefined);
    const give = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: own, quantity: 1 });
    assert.equal(give.skippedNotAccepted, undefined);
    assert.ok((await itemsIn(pool, CHEST_INVENTORY)).length >= before + 2, "both writes added a row");
  });
});

test("real PostgreSQL: a plain container takes an item the old group filter refused", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await pool.query("alter table dune.items add column if not exists volume_override real");
    await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
    const schematic = typedContainerAcceptedIds("C4SchematicContainer_Placeable")[0];
    const before = (await itemsIn(pool, CHEST_INVENTORY)).length;
    const give = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: schematic, quantity: 1 });
    assert.equal(give.skippedNotAccepted, undefined);
    assert.equal((await itemsIn(pool, CHEST_INVENTORY)).length, before + 1);
  });
});

test("fill to capacity needs a stack size or a volume, either one", () => {
  assert.throws(() => requireFillToCapacityBasis(UNKNOWN_ID, 0), /cannot be filled to capacity/);
  assert.doesNotThrow(() => requireFillToCapacityBasis(UNKNOWN_ID, 0.5), "a volume is a basis");
  assert.doesNotThrow(() => requireFillToCapacityBasis("ScrapMetal", 0), "a catalogued stack size is a basis");
});

test("real PostgreSQL: an item the catalog gives no stack size is written one unit per row, on Give, Fill and Give Multiple", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await prepare(pool, "StorageContainer_Placeable");
    const unique = "Combat_Light_B1C4_Unique_Helmet1";
    const rowsOf = async () => (await itemsIn(pool, CHEST_INVENTORY)).filter((row) => row.template_id === unique);
    const give = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: unique, quantity: 3 });
    assert.equal(give.skippedNotAccepted, undefined);
    assert.deepEqual((await rowsOf()).map((row) => Number(row.stack_size)), [1, 1, 1], "give: one row per unit");
    await fillItemToBaseContainer(db, process.cwd(), BUILDING_ACTOR, CHEST, { templateId: unique, quantity: 2 });
    assert.equal((await rowsOf()).length, 5, "fill: two more rows");
    await giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, { items: [{ templateId: unique, quantity: 2 }] });
    const rows = await rowsOf();
    assert.equal(rows.length, 7, "batch: two more rows");
    assert.ok(rows.every((row) => Number(row.stack_size) === 1), "no row carries more than one unit");
    await assert.rejects(fillItemToBaseContainer(db, process.cwd(), BUILDING_ACTOR, CHEST, { templateId: unique, quantity: 0 }), /cannot be filled to capacity/);
    assert.equal((await rowsOf()).length, 7, "the refused fill to capacity wrote nothing");
  });
});

test("real PostgreSQL: a volume-capped container refuses an item of unknown catalogued volume on Give, Fill and Give Multiple, and still takes ore afterwards", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await prepare(pool, "StorageContainer_Placeable");
    await pool.query("update dune.inventories set max_item_volume = 500 where id = $1", [CHEST_INVENTORY]);
    const unknownVolume = "Combat_Heavy_B1C4_Unique_Top1";
    const before = await itemsIn(pool, CHEST_INVENTORY);
    await assert.rejects(giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: unknownVolume, quantity: 1 }), /missing catalogued volume data/);
    await assert.rejects(fillItemToBaseContainer(db, process.cwd(), BUILDING_ACTOR, CHEST, { templateId: unknownVolume, quantity: 1 }), /missing catalogued volume data/);
    await assert.rejects(giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, { items: [{ templateId: unknownVolume, quantity: 1 }] }), /Nothing was given.*missing catalogued volume data/);
    assert.deepEqual(await itemsIn(pool, CHEST_INVENTORY), before, "a refused item writes nothing, so the container never holds an unknown-volume row");
    const ore = await giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, { templateId: "CopperBar", quantity: 5, itemVolume: 0.25 });
    assert.equal(ore.skippedNotAccepted, undefined);
    assert.equal((await itemsIn(pool, CHEST_INVENTORY)).length, before.length + 1);
  });
});
