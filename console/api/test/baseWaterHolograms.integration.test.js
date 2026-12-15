import test from "node:test";
import assert from "node:assert/strict";
import { baseWater, baseWaterDevices, baseWaterFuelLevels, refillBaseWater } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

// Issues 1607 and 1608 against a real throwaway Postgres: the hologram filter and the unknown-type scan are SQL, so a
// fake query layer would let a wrong join pass. One base (482) owned through entity 100.

const SCHEMA = `
  create schema dune;
  create table dune.buildings (id bigint primary key);
  create table dune.building_instances (building_id bigint not null, owner_entity_id bigint not null);
  create table dune.actor_fgl_entities (entity_id bigint not null, actor_id bigint not null, slot_name text);
  create table dune.placeables (id bigint primary key, owner_entity_id bigint not null, building_type text not null, is_hologram boolean not null default false);
  create table dune.actors (id bigint primary key, properties jsonb not null default '{}'::jsonb);
  create table dune.fgl_entities (entity_id bigint primary key, components jsonb not null default '{}'::jsonb);
  insert into dune.buildings values (482);
  insert into dune.building_instances values (482, 100);
  insert into dune.actor_fgl_entities values (100, 200);
`;

let nextEntity = 9000;
// A placeable owned by the base. stored === null means it has no water component at all.
function place(id, buildingType, { stored = null, hologram = false } = {}) {
  const entity = ++nextEntity;
  const component = stored === null ? "'{}'::jsonb" : `'{"FWaterStorageComponent": [0, {"m_WaterStored": ${stored}}]}'::jsonb`;
  return `
    insert into dune.placeables values (${id}, 100, '${buildingType}', ${hologram});
    insert into dune.actors values (${id}, '{}'::jsonb);
    insert into dune.fgl_entities values (${entity}, ${component});
    insert into dune.actor_fgl_entities values (${entity}, ${id}, 'Actor');`;
}

const entry = (tab, type) => tab.containers.find((container) => container.type === type);
const storedOf = async (pool, placeableId) => Number((await pool.query(
  `select fe.components->'FWaterStorageComponent'->1->>'m_WaterStored' as stored
   from dune.actor_fgl_entities afe join dune.fgl_entities fe on fe.entity_id = afe.entity_id
   where afe.actor_id = $1`, [placeableId])).rows[0].stored);

function open(t, name, body) {
  return withIsolatedDatabase(t, { namePrefix: name, unavailableLabel: `the ${name} test`, createFailLabel: `the ${name} test` }, body);
}

test("real PostgreSQL: a hologram cistern with a water component adds no capacity, no device and is never refilled", async (t) => {
  await open(t, "dune_water_holo_comp", async (pool) => {
    await pool.query(SCHEMA
      + place(5001, "LargeWaterCistern_Placeable", { stored: 40000 })
      + place(5002, "LargeWaterCistern_Placeable", { stored: 0, hologram: true }));
    const db = pgTransactionalDb(pool);

    const tab = await baseWater(db, 482);
    const large = entry(tab, "largeWaterCistern");
    assert.equal(large.count, 1, "the unbuilt cistern is not counted");
    assert.equal(large.capacity, 100000);
    assert.equal(large.stored, 40000);

    assert.deepEqual((await baseWaterDevices(db, 482)).map((device) => device.placeable_id), ["5001"]);
    assert.equal((await baseWaterFuelLevels(db, 482)).deviceCount, 1);

    const result = await refillBaseWater(db, 482);
    assert.equal(result.totalAdded, 60000);
    assert.equal(await storedOf(pool, 5002), 0, "the hologram's water component is not written");
  });
});

test("real PostgreSQL: a hologram cistern without a water component adds no capacity and no empty row", async (t) => {
  await open(t, "dune_water_holo_nocomp", async (pool) => {
    await pool.query(SCHEMA
      + place(5001, "WaterCistern_Placeable", { stored: 5000 })
      + place(5002, "WaterCistern_Placeable", { stored: null, hologram: true })
      + place(5003, "MediumWaterCistern_Placeable", { stored: null, hologram: true }));
    const db = pgTransactionalDb(pool);

    const tab = await baseWater(db, 482);
    assert.deepEqual(tab.containers.map((container) => container.type), ["waterCistern"]);
    assert.equal(entry(tab, "waterCistern").count, 1);
    assert.equal(entry(tab, "waterCistern").capacity, 5000);
    assert.deepEqual((await baseWaterDevices(db, 482)).map((device) => device.placeable_id), ["5001"]);

    // A base whose only water placeables are unbuilt has nothing to refill and nothing to list.
    await pool.query("delete from dune.placeables where id = 5001");
    assert.deepEqual((await baseWater(db, 482)).containers, []);
    await assert.rejects(() => refillBaseWater(db, 482), { message: "No water storage was found at this base" });
  });
});

test("real PostgreSQL: capacity is unchanged for a base with built water holders only", async (t) => {
  await open(t, "dune_water_built_only", async (pool) => {
    let sql = SCHEMA;
    for (let index = 0; index < 41; index += 1) sql += place(6000 + index, "LargeWaterCistern_Placeable", { stored: 100000 });
    sql += place(6100, "Windtrap_Placeable", { stored: 200 });
    await pool.query(sql);
    const tab = await baseWater(pgTransactionalDb(pool), 482);
    const large = entry(tab, "largeWaterCistern");
    assert.equal(large.count, 41);
    assert.equal(large.capacity, 4100000);
    assert.equal(large.stored, 4100000);
    assert.equal(large.percent, 100);
    assert.equal(entry(tab, "windtrap").capacity, 500);
    assert.equal(tab.containers.length, 2);
  });
});

test("real PostgreSQL: the Ice Refinery is listed at 5,000 under both spellings and never refilled", async (t) => {
  await open(t, "dune_water_ice_refinery", async (pool) => {
    await pool.query(SCHEMA
      + place(5001, "IceRefinery_Placeable", { stored: 1200 })
      + place(5002, "C4IceRefinery_Placeable", { stored: 5000 })
      + place(5003, "IceRefinery_Placeable", { stored: 0, hologram: true })
      + place(5004, "WaterCistern_Placeable", { stored: 0 }));
    const db = pgTransactionalDb(pool);

    const tab = await baseWater(db, 482);
    const refinery = entry(tab, "iceRefinery");
    assert.equal(refinery.name, "Ice Refinery");
    assert.equal(refinery.count, 2);
    assert.equal(refinery.capacity, 10000);
    assert.equal(refinery.stored, 6200);

    assert.deepEqual((await baseWaterDevices(db, 482)).map((device) => device.placeable_id), ["5004"], "refill stays off for the Ice Refinery");
    const result = await refillBaseWater(db, 482);
    assert.equal(result.totalAdded, 5000);
    assert.equal(await storedOf(pool, 5001), 1200, "the refinery's water is not written");
  });
});

test("real PostgreSQL: an unknown water holder is listed as capacity unknown, built ones only, with a water component only", async (t) => {
  await open(t, "dune_water_unknown", async (pool) => {
    await pool.query(SCHEMA
      + place(5001, "WaterCistern_Placeable", { stored: 5000 })
      + place(5002, "SmallInsulatedCistern_Placeable", { stored: 700 })
      + place(5003, "SmallInsulatedCistern_Placeable", { stored: 300 })
      + place(5004, "Deathstill_Placeable", { stored: 0 })
      + place(5005, "Deathstill_Placeable", { stored: 50, hologram: true })
      + place(5006, "GenericContainer_Placeable", { stored: null })
      + place(5007, "Stilltent_Placeable", { stored: 100 })
      + place(5008, "CamouflagedStilltent_Placeable", { stored: 100 })
      + place(5009, "ProtectiveStilltent_Placeable", { stored: 100 })
      + place(5010, "Stilltent_Placeable_Unique_01", { stored: 100 }));
    const db = pgTransactionalDb(pool);

    const tab = await baseWater(db, 482);
    assert.deepEqual(tab.containers.map((container) => container.type), [
      "waterCistern", "unknown:deathstill_placeable", "unknown:smallinsulatedcistern_placeable"
    ]);
    const insulated = entry(tab, "unknown:smallinsulatedcistern_placeable");
    assert.equal(insulated.name, "Small Insulated Cistern");
    assert.equal(insulated.count, 2);
    assert.equal(insulated.stored, 1000);
    assert.equal(insulated.capacityKnown, false);
    assert.equal(entry(tab, "unknown:deathstill_placeable").count, 1, "the unbuilt Deathstill is not counted");
    assert.equal(entry(tab, "waterCistern").capacity, 5000, "an unknown holder adds nothing to a known type");

    assert.deepEqual((await baseWaterDevices(db, 482)).map((device) => device.placeable_id), ["5001"], "refill stays off for unknown types");
    assert.equal((await refillBaseWater(db, 482)).totalAdded, 0);
    assert.equal(await storedOf(pool, 5002), 700);
  });
});
