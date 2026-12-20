import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  addBaseContainerItem,
  fillItemToBaseContainer,
  fillItemToStorage,
  giveItemToBaseContainer,
  giveItemToStorage,
  giveMultipleItemsToBaseContainer
} from "../src/duneDb.js";
import { pgTransactionalDb } from "../test-support/pgIntegrationDb.js";
import { BUILDING_ACTOR, CHEST, REFINERY, withBaseContainerDatabase } from "../test-support/baseContainerFixture.js";

// Characterisation of every Give, Fill and Add write function on real PostgreSQL: the same requests, on the same
// container states, through the six functions the existing routes call. The expected answers in
// fixtures/giveFillAddCharacterization.json were recorded from these functions as they were before the three were
// moved onto one shared implementation, so a difference between the two is a change of behaviour that the change has
// to account for. Each record holds the answer (or the refusal) with row ids left out, and the rows the container
// holds afterwards (template, stack size, slot, quality, per-unit volume, a hash of the stats).
// No repo root: these answers do not depend on a delete queue (the refusal tests cover that).
const REPO_ROOT = "";
const GOLDEN = new URL("./fixtures/giveFillAddCharacterization.json", import.meta.url);
const CHEST_INVENTORY = CHEST * 10;
const REFINERY_INVENTORY = REFINERY * 10;
const VEHICLE = 9500;
const CARGO_HOLD = 95009;
const STORAGE_TYPE = "storagecontainer_placeable";

// 195 volume = ScrapMetal 500 x 0.15 (75) + MagnetiteOre 200 x 0.3 (60) ... see RESIDENTS; the numbers below follow from it.
const RESIDENTS = [
  { template: "ScrapMetal", stack: 500, position: 0 },
  { template: "MagnetiteOre", stack: 200, position: 1 }
];
const RESIDENT_VOLUME = 135; // 500 x 0.15 + 200 x 0.3

const SCRAP = { templateId: "ScrapMetal", itemVolume: 0.15 };
const NO_VOLUME_ITEM = "ContractItem"; // catalogued, no volume, no stack size
const ONE_PER_STACK = "BuildingBlueprint_CopyDevice"; // catalogued, stack size 1, volume 0.2

// set: container state before the call. count, volume: max_item_count and max_item_volume; residents: rows already there.
const SCENARIOS = [
  { name: "one small stack", set: { count: 45, volume: 0 }, req: { ...SCRAP, quantity: 25 } },
  { name: "a quantity that needs three stacks", set: { count: 45, volume: 0 }, req: { ...SCRAP, quantity: 1200 } },
  { name: "quality on a resource", set: { count: 45, volume: 0 }, req: { ...SCRAP, quantity: 7, quality: 3 } },
  { name: "case variant of the id", set: { count: 45, volume: 0 }, req: { templateId: "sCrApMeTaL", itemVolume: 0.15, quantity: 5 } },
  { name: "item id given as itemId", set: { count: 45, volume: 0 }, req: { itemId: "ScrapMetal", itemVolume: 0.15, quantity: 5 } },
  { name: "room for two more rows only", set: { count: 4, volume: 0, residents: RESIDENTS }, req: { ...SCRAP, quantity: 1200 } },
  { name: "no slot left", set: { count: 2, volume: 0, residents: RESIDENTS }, req: { ...SCRAP, quantity: 5 } },
  { name: "no slot left and an id that only a typed container takes", set: { count: 2, volume: 0, residents: RESIDENTS }, req: { templateId: "B1C4_Unique_Consumable", quantity: 1 } },
  { name: "no slot left and an id the catalog does not carry", set: { count: 2, volume: 0, residents: RESIDENTS }, req: { templateId: "TotallyUncataloguedTestItem", quantity: 1 } },
  { name: "no slot left and no catalogued volume in a volume-capped container", set: { count: 2, volume: 1000, residents: RESIDENTS }, req: { templateId: NO_VOLUME_ITEM, itemVolume: 0, quantity: 1 } },
  { name: "volume for 20 units left", set: { count: 45, volume: RESIDENT_VOLUME + 3, residents: RESIDENTS }, req: { ...SCRAP, quantity: 100 } },
  { name: "volume for exactly the quantity", set: { count: 45, volume: RESIDENT_VOLUME + 3, residents: RESIDENTS }, req: { ...SCRAP, quantity: 20 } },
  { name: "no volume left", set: { count: 45, volume: RESIDENT_VOLUME, residents: RESIDENTS }, req: { ...SCRAP, quantity: 1 } },
  { name: "a resident of unknown volume", set: { count: 45, volume: 1000, residents: [{ template: "TotallyUncataloguedTestItem", stack: 5, position: 3 }] }, req: { ...SCRAP, quantity: 5 } },
  { name: "a resident with an explicit per-unit volume", set: { count: 45, volume: 10, residents: [{ template: "ScrapMetal", stack: 8, position: 0, override: 1.0 }] }, req: { ...SCRAP, quantity: 50 } },
  { name: "an uncapped container", set: { count: 0, volume: 0 }, req: { ...SCRAP, quantity: 3 } },
  { name: "quantity zero", set: { count: 45, volume: 100 }, req: { ...SCRAP, quantity: 0 } },
  { name: "quantity zero in an uncapped container", set: { count: 0, volume: 0 }, req: { ...SCRAP, quantity: 0 } },
  { name: "quantity zero with a slot cap and no volume cap", set: { count: 45, volume: 0 }, req: { ...SCRAP, quantity: 0 } },
  { name: "quantity above the limit", set: { count: 45, volume: 0 }, req: { ...SCRAP, quantity: 1000001 } },
  { name: "an id the catalog does not carry", set: { count: 45, volume: 0 }, req: { templateId: "TotallyUncataloguedTestItem", quantity: 1 } },
  { name: "an item with no catalogued volume, volume-capped container", set: { count: 45, volume: 1000 }, req: { templateId: NO_VOLUME_ITEM, itemVolume: 0, quantity: 1 } },
  { name: "an item with no catalogued volume, uncapped volume", set: { count: 45, volume: 0 }, req: { templateId: NO_VOLUME_ITEM, itemVolume: 0, quantity: 1 } },
  { name: "an item with no catalogued volume, a quantity of 50", set: { count: 45, volume: 0 }, req: { templateId: NO_VOLUME_ITEM, itemVolume: 0, quantity: 50 } },
  { name: "a one-per-stack item, three of them", set: { count: 45, volume: 0 }, req: { templateId: ONE_PER_STACK, itemVolume: 0.2, quantity: 3 } },
  { name: "a one-per-stack item, more than the per-operation row limit", set: { count: 0, volume: 0 }, req: { templateId: ONE_PER_STACK, itemVolume: 0.2, quantity: 2000 } },
  { name: "a one-per-stack item, fill to capacity by volume", set: { count: 0, volume: 3 }, req: { templateId: ONE_PER_STACK, itemVolume: 0.2, quantity: 0 } },
  { name: "a mineral vault, an item off its list", set: { count: 45, volume: 0, type: "C4OreContainer_Placeable" }, req: { templateId: "SpiceSand", itemVolume: 0.15, quantity: 5 } },
  { name: "a mineral vault, an item on its list", set: { count: 45, volume: 0, type: "C4OreContainer_Placeable" }, req: { templateId: "CopperBar", itemVolume: 0.25, quantity: 5 } },
  { name: "augment ids on a resource", set: { count: 45, volume: 0 }, req: { ...SCRAP, quantity: 1, augments: ["NotAnAugment"] } },
  { name: "no item at all", set: { count: 45, volume: 0 }, req: { quantity: 1 } }
];

const FUNCTIONS = {
  "Storage give": (db, req) => giveItemToStorage(db, CHEST, req),
  "base give": (db, req) => giveItemToBaseContainer(db, BUILDING_ACTOR, CHEST, req),
  "batch of one": (db, req) => giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, CHEST, { items: [req] }),
  "Storage fill": (db, req) => fillItemToStorage(db, REPO_ROOT, CHEST, req),
  "base fill": (db, req) => fillItemToBaseContainer(db, REPO_ROOT, BUILDING_ACTOR, CHEST, req),
  "base add": (db, req) => addBaseContainerItem(db, BUILDING_ACTOR, CHEST, req)
};

// Ids are database sequence values; keep the shape and drop the numbers.
// The inserted rows are recorded separately (rowsOf), so they are left out of the answer.
const withoutIds = (value) => JSON.parse(JSON.stringify(value ?? null, (key, inner) => (key === "id" || key === "itemId" ? "#" : inner)), (key, inner) => (key === "inserted" || key === "insertedStacks" ? undefined : inner));
// Key order is not part of an answer; compare with the keys sorted.
const canon = (value) => JSON.stringify(value, (key, inner) => (inner && typeof inner === "object" && !Array.isArray(inner)
  ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : inner));
const failure = (error) => ({ error: String(error?.message ?? error) });

async function rowsOf(pool, inventoryId) {
  const { rows } = await pool.query(
    `select template_id, stack_size::text as stack_size, position_index::text as position_index, quality_level::text as quality_level,
            volume_override::text as volume_override, md5(stats::text) as stats
       from dune.items where inventory_id = $1 order by position_index, id`, [inventoryId]);
  // A long list (the per-operation row limit writes 1000) is kept as its size, a hash of all rows and its ends.
  if (rows.length <= 12) return rows;
  return { count: rows.length, hash: createHash("md5").update(JSON.stringify(rows)).digest("hex"), first: rows.slice(0, 3), last: rows.slice(-3) };
}

async function arrange(pool, inventoryId, placeableId, set) {
  await pool.query("delete from dune.items where inventory_id = $1", [inventoryId]);
  await pool.query("update dune.inventories set max_item_count = $2, max_item_volume = $3 where id = $1", [inventoryId, set.count, set.volume]);
  await pool.query("update dune.placeables set building_type = $2 where id = $1", [placeableId, set.type ?? STORAGE_TYPE]);
  for (const resident of set.residents ?? []) {
    await pool.query(
      `insert into dune.items (inventory_id, template_id, stack_size, position_index, stats, volume_override)
       values ($1, $2, $3, $4, '{}'::jsonb, $5)`, [inventoryId, resident.template, resident.stack, resident.position, resident.override ?? null]);
  }
}

async function record(pool, inventoryId, run) {
  let out;
  try { out = withoutIds(await run(pgTransactionalDb(pool))); } catch (error) { out = failure(error); }
  return { out, rows: await rowsOf(pool, inventoryId) };
}

test("real PostgreSQL: every Give, Fill and Add function answers and writes as it did before they shared one implementation", async (t) => {
  await withBaseContainerDatabase(t, { namePrefix: "dune_give_characterization", unavailableLabel: "the Give, Fill and Add characterisation test" }, async (pool) => {
    await pool.query("alter table dune.items add column if not exists volume_override real");
    await pool.query("alter table dune.inventories add column if not exists max_item_volume real");
    await pool.query("alter table dune.inventories add column if not exists inventory_type integer");
    await pool.query("alter table dune.actors add column if not exists state text");
    await pool.query(`
      create table dune.vehicles (id bigint primary key references dune.actors(id) on delete cascade);
      insert into dune.actors (id, map, partition_id) values (${VEHICLE}, 'HaggaBasin', 3);
      insert into dune.vehicles (id) values (${VEHICLE});
      insert into dune.inventories (id, actor_id, inventory_type, max_item_count, max_item_volume) values (${CARGO_HOLD}, ${VEHICLE}, 0, 20, 2000);
      update dune.inventories set inventory_type = 0 where actor_id = ${CHEST};
    `);

    const actual = {};
    for (const scenario of SCENARIOS) {
      for (const [name, call] of Object.entries(FUNCTIONS)) {
        await arrange(pool, CHEST_INVENTORY, CHEST, scenario.set);
        actual[`${scenario.name} | ${name}`] = await record(pool, CHEST_INVENTORY, (db) => call(db, { ...scenario.req }));
      }
    }

    // A refinery at the same base is not a Storage container; the base functions name that, the Storage functions refuse it too.
    for (const [name, call] of [["base give", (db) => giveItemToBaseContainer(db, BUILDING_ACTOR, REFINERY, { ...SCRAP, quantity: 5 })],
      ["base fill", (db) => fillItemToBaseContainer(db, REPO_ROOT, BUILDING_ACTOR, REFINERY, { ...SCRAP, quantity: 5 })],
      ["batch of one", (db) => giveMultipleItemsToBaseContainer(db, BUILDING_ACTOR, REFINERY, { items: [{ ...SCRAP, quantity: 5 }] })],
      ["base add", (db) => addBaseContainerItem(db, BUILDING_ACTOR, REFINERY, { templateId: "ScrapMetal", quantity: 5 })],
      ["Storage give", (db) => giveItemToStorage(db, REFINERY, { ...SCRAP, quantity: 5 })],
      ["Storage fill", (db) => fillItemToStorage(db, REPO_ROOT, REFINERY, { ...SCRAP, quantity: 5 })]]) {
      actual[`a refinery | ${name}`] = await record(pool, REFINERY_INVENTORY, call);
    }

    // A vehicle's cargo hold, through the two Storage functions.
    for (const scenario of [
      { name: "one small stack", set: { count: 20, volume: 2000 }, req: { ...SCRAP, quantity: 25 } },
      { name: "a quantity that needs three stacks", set: { count: 20, volume: 2000 }, req: { ...SCRAP, quantity: 1200 } },
      { name: "no slot left", set: { count: 1, volume: 2000, residents: [{ template: "ScrapMetal", stack: 5, position: 0 }] }, req: { ...SCRAP, quantity: 5 } },
      { name: "volume for 20 units left", set: { count: 20, volume: 3, residents: [] }, req: { ...SCRAP, quantity: 100 } },
      { name: "quantity zero", set: { count: 20, volume: 100 }, req: { ...SCRAP, quantity: 0 } }
    ]) {
      for (const [name, call] of [["Storage give", (db, req) => giveItemToStorage(db, VEHICLE, req)], ["Storage fill", (db, req) => fillItemToStorage(db, REPO_ROOT, VEHICLE, req)]]) {
        await arrange(pool, CARGO_HOLD, CHEST, { ...scenario.set, type: STORAGE_TYPE });
        actual[`a vehicle cargo hold: ${scenario.name} | ${name}`] = await record(pool, CARGO_HOLD, (db) => call(db, { ...scenario.req }));
      }
    }

    if (!existsSync(GOLDEN)) {
      // No recorded answers yet: print them, gzipped and split in parts a test report prints whole.
      const packed = gzipSync(JSON.stringify(actual)).toString("base64");
      const parts = packed.match(/.{1,7000}/gs);
      for (const [index, part] of parts.entries()) {
        await t.test(`recorded answers, part ${index + 1} of ${parts.length}`, () => assert.fail(`GOLDENPART ${index + 1}/${parts.length} ${part}`));
      }
      assert.fail("no recorded answers yet");
    }
    const expected = JSON.parse(readFileSync(GOLDEN, "utf8"));
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), "the same cases are recorded");
    const differing = Object.keys(expected).filter((key) => canon(actual[key]) !== canon(expected[key]));
    assert.deepEqual(differing, [], `behaviour changed for: ${differing.join("; ")}`);
  });
});
