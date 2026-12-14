import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { inspectVehiclePsuAugments, updateVehiclePsuAugments } from "../src/duneDb.js";
import { startTestConsole } from "../test-support/consoleHttp.js";
import { pgConnectionConfig, pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const TEMPLATE = "BuggyGenerator_PolarCap_6_Unique";
const FREIGHTMASTER = "T6_Augment_Vehicle_InventorySlots1";
const HARDCASE = "T6_Augment_Vehicle_Armor1";
const ORIGINAL = {
  FVehicleModuleDurabilityStats: [[], { CurrentDurability: 42, MaxDurability: 55 }],
  FAugmentedItemStats: [["Native"], {
    AppliedAugments: [{ Name: FREIGHTMASTER }],
    AppliedAugmentQualities: [4],
    AppliedAugmentRollData: [{ RelativeModifierValues: [0.75] }],
    OtherNativeField: true
  }]
};

async function withVehicle(t, run) {
  return withIsolatedDatabase(t, {
    namePrefix: "vehicle_psu_augments", unavailableLabel: "the vehicle PSU augment integration test"
  }, async (pool, database) => {
    await pool.query(`
      create schema dune;
      create table dune.actors (id bigint primary key, map text, partition_id bigint, state text);
      create table dune.vehicles (id bigint primary key);
      create table dune.vehicle_modules (id bigint primary key, vehicle_id bigint, template_id text, stats jsonb);
      create table dune.permission_actor_rank (permission_actor_id bigint, player_id bigint, rank integer);
      create table dune.player_state (player_controller_id bigint primary key, online_status text);
      create table dune.world_partition (partition_id bigint primary key, map text, server_id text);
      create table dune.specialization_keystones_map (id smallint primary key, name text);
      create table dune.purchased_specialization_keystones (player_id bigint, keystone_id smallint);
      create table dune.items (id bigint primary key, template_id text, quality_level int, stats jsonb);

      insert into dune.actors values (100, 'HaggaBasin', 31, 'Default');
      insert into dune.vehicles values (100);
      insert into dune.permission_actor_rank values (100, 400, 1);
      insert into dune.player_state values (400, 'Offline');
      insert into dune.world_partition values (31, 'Survival_1', null);
      insert into dune.specialization_keystones_map values
        (222, 'Crafting_CraftingKeystone_VehicleAugmentSlots9'),
        (228, 'Crafting_CraftingKeystone_VehicleAugmentSlots81');
      insert into dune.purchased_specialization_keystones values (400, 222), (400, 228);
    `);
    await pool.query("insert into dune.vehicle_modules values (200, 100, $1, $2)", [TEMPLATE, ORIGINAL]);
    return run(pool, pgTransactionalDb(pool), database);
  });
}

const edit = (augments, expectedAugments = [FREIGHTMASTER]) => ({ augments, expectedAugments, augmentQuality: 3 });
async function readStats(pool) {
  return (await pool.query("select stats from dune.vehicle_modules where id = 200")).rows[0].stats;
}

test("vehicle PSU augments retain native rolls, support replacement and removal, and preserve unrelated stats", async (t) => {
  await withVehicle(t, async (pool, db) => {
    const noOp = await inspectVehiclePsuAugments(db, 100, 200, edit([FREIGHTMASTER]));
    assert.equal(noOp.changed, false);
    const add = edit([FREIGHTMASTER, HARDCASE]);
    const plan = await inspectVehiclePsuAugments(db, 100, 200, add);
    assert.equal(plan.partitionId, 31);
    assert.deepEqual((await updateVehiclePsuAugments(db, 100, 200, add, plan)).augments, add.augments);
    const stats = await readStats(pool);
    assert.deepEqual(stats.FVehicleModuleDurabilityStats, ORIGINAL.FVehicleModuleDurabilityStats);
    assert.deepEqual(stats.FAugmentedItemStats[0], ["Native"]);
    const native = stats.FAugmentedItemStats[1];
    assert.equal(native.OtherNativeField, true);
    assert.deepEqual(native.AppliedAugments, [{ Name: FREIGHTMASTER }, { Name: HARDCASE }]);
    assert.deepEqual(native.AppliedAugmentQualities, [4, 3]);
    assert.deepEqual(native.AppliedAugmentRollData[0], ORIGINAL.FAugmentedItemStats[1].AppliedAugmentRollData[0]);
    assert.equal(typeof native.AppliedAugmentRollData[1], "object");
    await assert.rejects(updateVehiclePsuAugments(db, 100, 200, add, plan), /saved augments changed/);

    const replace = edit([HARDCASE], add.augments);
    await updateVehiclePsuAugments(db, 100, 200, replace, await inspectVehiclePsuAugments(db, 100, 200, replace));
    assert.deepEqual((await readStats(pool)).FAugmentedItemStats[1].AppliedAugments, [{ Name: HARDCASE }]);
    const clear = edit([], [HARDCASE]);
    await updateVehiclePsuAugments(db, 100, 200, clear, await inspectVehiclePsuAugments(db, 100, 200, clear));
    assert.deepEqual((await readStats(pool)).FAugmentedItemStats[1], {
      OtherNativeField: true, AppliedAugments: [], AppliedAugmentQualities: [], AppliedAugmentRollData: []
    });
  });
});

test("vehicle PSU augments require a matching module, offline owner, unlocked slots and disconnected map", async (t) => {
  await withVehicle(t, async (pool, db) => {
    const add = edit([FREIGHTMASTER, HARDCASE]);
    await assert.rejects(inspectVehiclePsuAugments(db, 101, 200, add), /choose an installed power supply/i);
    await assert.rejects(inspectVehiclePsuAugments(db, 100, 200, edit([FREIGHTMASTER, FREIGHTMASTER])), /select each/i);
    await assert.rejects(inspectVehiclePsuAugments(db, 100, 200, edit(["Unknown_Augment"])), /augment/i);
    await pool.query("delete from dune.purchased_specialization_keystones where keystone_id = 228");
    await assert.rejects(inspectVehiclePsuAugments(db, 100, 200, add), /Crafting keystones/);
    await pool.query("insert into dune.purchased_specialization_keystones values (400, 228)");
    await pool.query("update dune.player_state set online_status = 'Online'");
    await assert.rejects(inspectVehiclePsuAugments(db, 100, 200, add), /owner must log out/);
    await pool.query("update dune.player_state set online_status = 'Offline'");
    const plan = await inspectVehiclePsuAugments(db, 100, 200, add);
    await pool.query("update dune.world_partition set server_id = current_database()");
    const game = await pool.connect();
    try {
      await game.query("select set_config('application_name', 'DuneSandbox - ' || current_database(), false)");
      await assert.rejects(updateVehiclePsuAugments(db, 100, 200, add, plan, { stoppedByOperation: true }), /map must be stopped/);
      assert.deepEqual(await readStats(pool), ORIGINAL);
      await game.query("reset application_name");
    } finally {
      game.release();
    }
    await updateVehiclePsuAugments(db, 100, 200, add, plan, { stoppedByOperation: true });
    assert.deepEqual((await readStats(pool)).FAugmentedItemStats[1].AppliedAugments, [{ Name: FREIGHTMASTER }, { Name: HARDCASE }]);
  });
});

test("vehicle PSU HTTP edit backs up first, waits for a disconnected map, and restarts after saving", async (t) => {
  await withVehicle(t, async (pool, _db, database) => {
    const root = mkdtempSync(join(tmpdir(), "dune-vehicle-psu-http-"));
    const cliLog = join(root, "operations");
    writeFileSync(cliLog, "");
    mkdirSync(join(root, "runtime/scripts"), { recursive: true });
    writeFileSync(join(root, "VERSION"), "test\n");
    writeFileSync(join(root, "runtime/scripts/dune"), `#!/bin/sh
printf '%s\\n' "$*" >> operations
case "$*" in
  "db backup") [ ! -f fail-backup ] ;;
  "sietches stop-partition 31")
    for attempt in $(seq 1 120); do
      if [ -f disconnected ]; then exit 0; fi
      sleep 0.05
    done
    exit 1 ;;
  "sietches start-partition 31") exit 0 ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
    const cfg = pgConnectionConfig(database);
    const server = startTestConsole({
      DUNE_DOCKER_DIR: root, ADMIN_AUTH_DISABLED: "1",
      ...(cfg.connectionString ? { ADMIN_DATABASE_URL: cfg.connectionString } : {
        DUNE_DB_HOST: cfg.host, DUNE_DB_PORT: String(cfg.port), DUNE_DB_NAME: database,
        DUNE_DB_USER: cfg.user, DUNE_DB_PASSWORD: cfg.password
      })
    });
    const game = await pool.connect();
    try {
      const base = await server.ready;
      const editPsu = (body) => fetch(`${base}/api/vehicles/100/modules/200/augments`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
      });
      const commands = () => readFileSync(cliLog, "utf8").trim().split("\n").filter(Boolean);
      const change = edit([FREIGHTMASTER, HARDCASE]);
      const unconfirmed = await editPsu(change);
      assert.equal(unconfirmed.status, 400);
      assert.match((await unconfirmed.json()).error, /Confirmation phrase required/);
      assert.deepEqual(commands(), []);

      const request = { ...change, confirmation: "EDIT VEHICLE AUGMENTS" };
      writeFileSync(join(root, "fail-backup"), "");
      const noBackup = await editPsu(request);
      assert.equal(noBackup.status, 400);
      assert.deepEqual(await readStats(pool), ORIGINAL);
      assert.deepEqual(commands(), ["db backup"]);
      rmSync(join(root, "fail-backup"));
      writeFileSync(cliLog, "");

      await pool.query("update dune.world_partition set server_id = current_database()");
      await game.query("select set_config('application_name', 'DuneSandbox - ' || current_database(), false)");
      const saving = editPsu(request);
      for (let attempt = 0; attempt < 100 && commands().length < 2; attempt++) await delay(40);
      assert.deepEqual(commands(), ["db backup", "sietches stop-partition 31"]);
      assert.deepEqual(await readStats(pool), ORIGINAL);
      await game.query("reset application_name");
      writeFileSync(join(root, "disconnected"), "");
      const response = await saving;
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.backupCreated, true);
      assert.equal(body.result.mapRestarted, true);
      assert.deepEqual(commands(), ["db backup", "sietches stop-partition 31", "sietches start-partition 31"]);
      assert.deepEqual((await readStats(pool)).FAugmentedItemStats[1].AppliedAugments, [{ Name: FREIGHTMASTER }, { Name: HARDCASE }]);
    } finally {
      game.release();
      await server.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
