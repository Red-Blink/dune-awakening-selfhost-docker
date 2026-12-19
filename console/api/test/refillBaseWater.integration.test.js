import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE_REFILL_BACKED_UP_MESSAGE, baseWater, baseWaterCargo, baseWaterFuelLevels, cancelQueuedWaterRefill, flushWaterRefills, listQueuedWaterRefills, queueWaterRefill, refillBaseWater, refillBaseWaterCargo } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

test("owned water cargo is readable while live and only refillable when its map is down", async (t) => {
  await withIsolatedDatabase(t, {
    namePrefix: "dune_cargo_water",
    unavailableLabel: "the cargo water test",
    createFailLabel: "the cargo water test"
  }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.buildings (id bigint primary key);
      create table dune.building_instances (building_id bigint, owner_entity_id bigint, instance_id bigint);
      create type dune.vec2 as (x float8, y float8);
      create type dune.test_transform as (location dune.vec2);
      create table dune.actor_fgl_entities (entity_id bigint, actor_id bigint, slot_name text);
      create table dune.fgl_entities (entity_id bigint primary key, components jsonb);
      create table dune.totems (id bigint primary key);
      create table dune.actors (id bigint primary key, map text, partition_id int, state text, class text,
        dimension_index int, transform dune.test_transform);
      create table dune.map_names (map_name text, map_name_id int);
      create table dune.permission_actor (actor_id bigint primary key, actor_name text);
      create table dune.permission_actor_rank (permission_actor_id bigint, player_id bigint, rank int);
      create table dune.vehicles (id bigint primary key);
      create table dune.vehicle_modules (id bigint primary key, vehicle_id bigint, template_id text, stats jsonb);
      create table dune.world_partition (partition_id int primary key, server_id text);
      insert into dune.buildings values (482), (483);
      insert into dune.building_instances values (482, 100, 1), (483, 101, 1);
      insert into dune.actor_fgl_entities values (100, 200, 'Actor'), (101, 207, 'Actor');
      insert into dune.totems values (200), (207);
      insert into dune.fgl_entities
      select entity_id, '{"FTotemLandclaimComponent":[[],{"m_BoundingCircleRadius":100}]}'::jsonb
      from dune.actor_fgl_entities;
      insert into dune.actors
      select id, 'HaggaBasin', case when id=205 then 2 else 1 end, 'Default',
             '/Game/Dune/Systems/Vehicles/Blueprints/GroundVehicles/BP_WaterContainerVehicle.BP_WaterContainerVehicle_C',
             0, row(row(case when id in (207,208) then 1000 else id-200 end, 0)::dune.vec2)::dune.test_transform
      from generate_series(200, 208) id;
      insert into dune.permission_actor
      select id, case when id=203 then 'Cistern Tender' else '##WaterContainerVehicle' end from generate_series(200, 208) id;
      insert into dune.permission_actor_rank
      select id, case when id=206 then 81 else 80 end, 1 from generate_series(200, 208) id;
      insert into dune.vehicles select id from generate_series(201, 208) id where id <> 207;
      insert into dune.vehicle_modules
      select id+100, id, 'WaterContainerVehicle', jsonb_build_object(
        'FVehicleModuleWaterStorageStats', jsonb_build_array('[]'::jsonb,
          case when id=201 then '{}'::jsonb else jsonb_build_object(
            'CurrentWater', case id when 202 then 75150 when 203 then 3000000 when 204 then 3200000 else 8 end) end),
        'FVehicleModuleDurabilityStats', '[[], {"Health":50}]'::jsonb)
      from generate_series(201, 208) id where id <> 207;
      insert into dune.world_partition values (1, 'cargo-test'), (2, '');
    `);
    const db = pgTransactionalDb(pool);
    const owned = await baseWaterCargo(db, 482);
    assert.deepEqual(owned.map(({ vehicleId, stored }) => [vehicleId, stored]), [
      [201, 0], [202, 75150], [203, 3000000], [204, 3200000]
    ]);
    assert.equal(owned.find((row) => row.vehicleId === 202).name, "Carrier Ornithopter Water Container");
    assert.equal(owned.find((row) => row.vehicleId === 203).name, "Cistern Tender");
    assert.deepEqual((await baseWaterCargo(db, 483)).map((row) => row.vehicleId), [208]);
    for (const excluded of [205, 206, 208]) {
      await assert.rejects(refillBaseWaterCargo(db, 482, excluded), /no longer inside/);
    }
    const game = await pool.connect();
    try {
      await game.query("set application_name = 'DuneSandbox - cargo-test'");
      await assert.rejects(refillBaseWaterCargo(db, 482, 202, { trustedDownPartitionIds: new Set([1]) }), /still running/);
    } finally {
      await game.query("reset application_name");
      game.release();
    }
    await pool.query("update dune.world_partition set server_id = '' where partition_id = 1");
    for (const [vehicleId, before, after] of [
      [201, 0, 3000000], [202, 75150, 3000000], [203, 3000000, 3000000], [204, 3200000, 3200000]
    ]) {
      const result = await refillBaseWaterCargo(db, 482, vehicleId);
      assert.equal(result.before, before);
      assert.equal(result.after, after);
      assert.equal(result.totalAdded, after - before);
    }
    const saved = await pool.query("select stats from dune.vehicle_modules where vehicle_id in (201,202) order by vehicle_id");
    for (const row of saved.rows) {
      assert.deepEqual(row.stats, {
        FVehicleModuleWaterStorageStats: [[], { CurrentWater: 3000000 }],
        FVehicleModuleDurabilityStats: [[], { Health: 50 }]
      });
    }

    const repoRoot = mkdtempSync(join(tmpdir(), "dune-cargo-refill-"));
    t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
    await pool.query("update dune.vehicle_modules set stats = jsonb_set(stats, '{FVehicleModuleWaterStorageStats,1,CurrentWater}', '1'::jsonb) where vehicle_id = 202");
    queueWaterRefill(repoRoot, { baseId: 482, partitionId: 1 });
    queueWaterRefill(repoRoot, { baseId: 482, partitionId: 1, vehicleId: 202 });
    assert.equal(listQueuedWaterRefills(repoRoot).length, 2);
    cancelQueuedWaterRefill(repoRoot, 482);
    const flushed = await flushWaterRefills(db, repoRoot);
    assert.equal(flushed.pending, 0);
    assert.equal(flushed.flushed[0].vehicleId, 202);
    assert.equal(flushed.flushed[0].totalAdded, 2999999);
  });
});

// Mirrors generatorRefill.integration.test.js -- a throwaway real-Postgres
// database rather than a mock, because the behaviour under test (a guarded
// lateral join avoiding the ContainerInventory fan-out, and a jsonb_set that
// must touch water and never blood) is exactly the kind of thing a fake
// query layer would let pass silently wrong.

test("real PostgreSQL refillBaseWater tops water to capacity, leaves blood untouched, and avoids the ContainerInventory fan-out", async (t) => {
  await withIsolatedDatabase(t, {
    namePrefix: "dune_water_refill",
    unavailableLabel: "the water refill test",
    createFailLabel: "the water refill test"
  }, async (pool) => {
    await pool.query(`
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

      -- A Water Cistern (capacity 5000), partially filled.
      insert into dune.placeables values (5001, 100, 'WaterCistern_Placeable');
      insert into dune.actors values (5001, '{}'::jsonb);
      insert into dune.fgl_entities values (9001, '{"FWaterStorageComponent": [0, {"m_WaterStored": 1250}]}'::jsonb);
      -- actor_fgl_entities columns are (entity_id, actor_id, slot_name):
      -- entity_id=9001 (the fgl_entities row above), actor_id=5001 (the placeable).
      insert into dune.actor_fgl_entities values (9001, 5001, 'Actor');
      -- Same placeable also carries a ContainerInventory-slot entity with no
      -- water component -- the exact fan-out shape confirmed live on dune2.
      -- An unguarded join must not double the container or overwrite the
      -- wrong entity.
      insert into dune.fgl_entities values (9002, '{}'::jsonb);
      insert into dune.actor_fgl_entities values (9002, 5001, 'ContainerInventory');

      -- A Blood Purifier (water capacity 1000, blood capacity 6000), with
      -- both water and blood partially filled.
      insert into dune.placeables values (5002, 100, 'BloodWaterExtractor_Placeable');
      insert into dune.actors values (5002, '{"BP_BloodWaterExtractor_C": {"m_CurrentAmount": 3114.6}}'::jsonb);
      insert into dune.fgl_entities values (9003, '{"FWaterStorageComponent": [0, {"m_WaterStored": 200}]}'::jsonb);
      insert into dune.actor_fgl_entities values (9003, 5002, 'Actor');
    `);

    const db = pgTransactionalDb(pool);

    const before = await baseWater(db, 482);
    const cisternBefore = before.containers.find((c) => c.type === "waterCistern");
    const bloodBefore = before.containers.find((c) => c.type === "bloodWaterExtractor");
    assert.equal(cisternBefore.stored, 1250);
    assert.equal(cisternBefore.count, 1);
    assert.equal(bloodBefore.stored, 200);
    assert.equal(bloodBefore.bloodStored, 3115); // rounded

    const result = await refillBaseWater(db, 482);
    assert.equal(result.ok, true);
    assert.equal(result.totalAdded, (5000 - 1250) + (1000 - 200));

    const after = await baseWater(db, 482);
    const cisternAfter = after.containers.find((c) => c.type === "waterCistern");
    const bloodAfter = after.containers.find((c) => c.type === "bloodWaterExtractor");
    assert.equal(cisternAfter.stored, 5000);
    // The fan-out guard means exactly one container, not two.
    assert.equal(cisternAfter.count, 1);
    assert.equal(bloodAfter.stored, 1000);
    // Blood is never touched by a refill -- only the water component.
    assert.equal(bloodAfter.bloodStored, 3115);

    const bloodProperty = await pool.query("select properties->'BP_BloodWaterExtractor_C'->>'m_CurrentAmount' as amount from dune.actors where id = 5002");
    assert.equal(Number(bloodProperty.rows[0].amount), 3114.6);

    // A second refill on an already-full base adds nothing.
    const again = await refillBaseWater(db, 482);
    assert.equal(again.totalAdded, 0);
  });
});

// The pickup shape baseIsBackedUp keys on: no permission_actor row for the
// claim actor, and the claim actor registered in base_backup_linked_actors.
// The refill routes refuse such a base up front, but a queued refill reaches
// this write later, and a picked-up base resolves to partition 0, so the flush
// would apply it immediately. The refusal has to come from the write itself.
test("real PostgreSQL refillBaseWater refuses a base that was picked up into a backup", async (t) => {
  await withIsolatedDatabase(t, {
    namePrefix: "dune_water_refill_backup",
    unavailableLabel: "the backed-up water refill test",
    createFailLabel: "the backed-up water refill test"
  }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.buildings (id bigint primary key);
      create table dune.building_instances (building_id bigint not null, owner_entity_id bigint not null);
      create table dune.actor_fgl_entities (entity_id bigint not null, actor_id bigint not null, slot_name text);
      create table dune.placeables (id bigint primary key, owner_entity_id bigint not null, building_type text not null, is_hologram boolean not null default false);
      create table dune.actors (id bigint primary key, properties jsonb not null default '{}'::jsonb);
      create table dune.fgl_entities (entity_id bigint primary key, components jsonb not null default '{}'::jsonb);
      create table dune.permission_actor (actor_id bigint primary key);
      create table dune.base_backup_linked_actors (id bigint not null, actor_id bigint not null);

      insert into dune.buildings values (482);
      insert into dune.building_instances values (482, 100);
      insert into dune.actor_fgl_entities values (100, 200);
      insert into dune.actors values (200, '{}'::jsonb);
      insert into dune.base_backup_linked_actors values (1, 200);

      insert into dune.placeables values (5001, 100, 'WaterCistern_Placeable');
      insert into dune.actors values (5001, '{}'::jsonb);
      insert into dune.fgl_entities values (9001, '{"FWaterStorageComponent": [0, {"m_WaterStored": 1250}]}'::jsonb);
      insert into dune.actor_fgl_entities values (9001, 5001, 'Actor');
    `);

    const db = pgTransactionalDb(pool);
    await assert.rejects(() => refillBaseWater(db, 482), { message: BASE_REFILL_BACKED_UP_MESSAGE });
    const stored = await pool.query("select components->'FWaterStorageComponent'->1->>'m_WaterStored' as stored from dune.fgl_entities where entity_id = 9001");
    assert.equal(Number(stored.rows[0].stored), 1250);

    // Redeployed: the claim is back, so the same base refills normally.
    await pool.query("insert into dune.permission_actor values (200)");
    const result = await refillBaseWater(db, 482);
    assert.equal(result.totalAdded, 5000 - 1250);
  });
});

// Issue #433: the 1.6.0 Water Tower (750000, from m_WaterCapacity) is refilled with the cisterns, under
// both building-type spellings, never above its capacity, and a base with only towers is refillable too.
const TOWER_SCHEMA = `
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

function placeWater(id, entity, buildingType, stored) {
  return `
    insert into dune.placeables values (${id}, 100, '${buildingType}');
    insert into dune.actors values (${id}, '{}'::jsonb);
    insert into dune.fgl_entities values (${entity}, '{"FWaterStorageComponent": [0, {"m_WaterStored": ${stored}}]}'::jsonb);
    insert into dune.actor_fgl_entities values (${entity}, ${id}, 'Actor');`;
}

test("real PostgreSQL refillBaseWater fills Water Towers (both building types) with the cisterns and never above 750000", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_water_tower", unavailableLabel: "the water tower refill test", createFailLabel: "the water tower refill test" }, async (pool) => {
    await pool.query(TOWER_SCHEMA
      + placeWater(5001, 9001, "WaterCistern_Placeable", 1250)
      + placeWater(5002, 9002, "WaterTower_Placeable", 100000)
      + placeWater(5003, 9003, "B1C4_WaterTower_Placeable", 0)
      + placeWater(5004, 9004, "WaterTower_Placeable", 750000)
      + placeWater(5005, 9005, "WaterTower_Placeable", 800000));
    const db = pgTransactionalDb(pool);

    const levels = await baseWaterFuelLevels(db, 482);
    assert.equal(levels.deviceCount, 5, "every cistern and tower is a device");
    assert.equal(levels.lowestPercent, 0, "the empty tower is the lowest, as a fraction of 750000");

    const result = await refillBaseWater(db, 482);
    assert.equal(result.totalAdded, (5000 - 1250) + (750000 - 100000) + 750000);
    const stored = Object.fromEntries((await pool.query("select entity_id::text as id, components->'FWaterStorageComponent'->1->>'m_WaterStored' as stored from dune.fgl_entities")).rows.map((row) => [row.id, Number(row.stored)]));
    assert.deepEqual(stored, { 9001: 5000, 9002: 750000, 9003: 750000, 9004: 750000, 9005: 800000 }, "full stays, over-cap stays (never lowered, never raised past 750000)");

    const tab = await baseWater(db, 482);
    const tower = tab.containers.find((entry) => entry.type === "waterTower");
    assert.equal(tower.count, 4);
    assert.equal(tower.capacity, 4 * 750000);

    assert.equal((await refillBaseWater(db, 482)).totalAdded, 0, "a second refill adds nothing");
  });
});

test("real PostgreSQL a base with only Water Towers is refilled, partial and empty", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_water_tower_only", unavailableLabel: "the tower-only refill test", createFailLabel: "the tower-only refill test" }, async (pool) => {
    await pool.query(TOWER_SCHEMA + placeWater(5002, 9002, "WaterTower_Placeable", 375000) + placeWater(5003, 9003, "B1C4_WaterTower_Placeable", 0));
    const db = pgTransactionalDb(pool);
    assert.equal((await baseWaterFuelLevels(db, 482)).lowestPercent, 0);
    const result = await refillBaseWater(db, 482);
    assert.equal(result.totalAdded, 375000 + 750000);
    assert.equal((await baseWaterFuelLevels(db, 482)).lowestPercent, 100);
  });
});
