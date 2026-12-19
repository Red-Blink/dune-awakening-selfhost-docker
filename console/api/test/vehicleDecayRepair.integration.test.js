import test from "node:test";
import assert from "node:assert/strict";
import { repairVehicleDecay } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const SCHEMA = `
  create schema dune;

  create table dune.actors (
    id bigint primary key,
    class text,
    owner_account_id bigint
  );

  create table dune.player_state (
    id bigint primary key,
    account_id bigint,
    player_controller_id bigint,
    player_pawn_id bigint,
    online_status text
  );

  create table dune.vehicle_modules (
    id bigint primary key,
    vehicle_id bigint not null,
    template_id text not null,
    stats jsonb
  );
`;

function durability(current, decayed, max) {
  const values = {};
  if (current !== undefined) values.CurrentDurability = current;
  if (decayed !== undefined) values.DecayedMaxDurability = decayed;
  if (max !== undefined) values.MaxDurability = max;
  return JSON.stringify({ FVehicleModuleDurabilityStats: [[], values] });
}

async function withDatabase(t, run) {
  return withIsolatedDatabase(t, {
    namePrefix: "vehicle_decay_repair",
    unavailableLabel: "the vehicle decay repair integration test"
  }, async (pool) => {
    await pool.query(SCHEMA);
    await pool.query(`
      insert into dune.actors (id, class, owner_account_id) values
        (100, '/Game/PlayerCharacter', 10),
        (200, '/Game/Vehicle', 10),
        (201, '/Game/Vehicle', 10),
        (300, '/Game/Vehicle', 20);
      insert into dune.player_state
        (id, account_id, player_controller_id, player_pawn_id, online_status)
        values (1, 10, 110, 100, 'Offline');
    `);
    return run(pool);
  });
}

test("real PostgreSQL: vehicle durability repair uses current durability and infers missing maxima conservatively", async (t) => {
  await withDatabase(t, async (pool) => {
    const rows = [
      [1, 200, "Common", durability(30, 40)],
      [2, 201, "Common", durability(100, 100)],
      [3, 200, "Boundary", durability(50, 50)],
      [4, 201, "Boundary", durability(100, 100)],
      [5, 200, "SingleSample", durability(5, 10)],
      [6, 300, "Common", durability(1, 1)],
      [7, 200, "StoredMaximum", durability(50, 50, 200)],
      [8, 200, "ZeroStoredMaximum", durability(10, 20, 0)],
      [9, 201, "ZeroStoredMaximum", durability(100, 100)],
      [10, 200, "CurrentOnly", durability(20)],
      [11, 201, "CurrentOnly", durability(100)],
      [12, 200, "MissingCurrent", durability(undefined, 10)],
      [13, 201, "MissingCurrent", durability(undefined, 100)],
      // Historical Console repairs could infer the already-inflated current
      // value as the cap for these exact Mk6 modules. Their verified in-game
      // maximum is 2000, even if the row says 3557 (178%).
      [14, 200, "OrnithopterMediumEngine_6", durability(3557, 3557, 3557)],
      [15, 200, "ORNITHOPTERMEDIUMGENERATOR_6", durability(500, 3557, 3557)]
    ];
    for (const row of rows) {
      await pool.query(
        "insert into dune.vehicle_modules (id, vehicle_id, template_id, stats) values ($1, $2, $3, $4::jsonb)",
        row
      );
    }

    const result = await repairVehicleDecay(pgTransactionalDb(pool), 100, { thresholdPercent: 50 });

    assert.equal(result.scanned, 14);
    assert.equal(result.vehicles, 2);
    assert.equal(result.comparable, 11);
    assert.equal(result.missingMaximum, 1);
    assert.equal(result.missingCurrent, 2);
    assert.equal(result.repaired, 6);
    assert.equal(result.repairedVehicles, 1);

    const repaired = await pool.query(`
      select id,
             (stats->'FVehicleModuleDurabilityStats'->1->>'CurrentDurability')::numeric as current,
             (stats->'FVehicleModuleDurabilityStats'->1->>'DecayedMaxDurability')::numeric as decayed
      from dune.vehicle_modules
      order by id
    `);
    const values = new Map(repaired.rows.map((row) => [Number(row.id), {
      current: Number(row.current),
      decayed: Number(row.decayed)
    }]));

    assert.deepEqual(values.get(1), { current: 100, decayed: 100 });
    assert.deepEqual(values.get(7), { current: 200, decayed: 200 });
    assert.deepEqual(values.get(8), { current: 100, decayed: 100 });
    assert.deepEqual(values.get(10), { current: 100, decayed: 0 });
    assert.deepEqual(values.get(14), { current: 2000, decayed: 2000 });
    assert.deepEqual(values.get(15), { current: 2000, decayed: 2000 });
    assert.deepEqual(values.get(3), { current: 50, decayed: 50 });
    assert.deepEqual(values.get(5), { current: 5, decayed: 10 });
    assert.deepEqual(values.get(6), { current: 1, decayed: 1 });

    const currentOnly = await pool.query("select stats from dune.vehicle_modules where id in (10, 12) order by id");
    assert.deepEqual(currentOnly.rows[0].stats.FVehicleModuleDurabilityStats[1], { CurrentDurability: 100 });
    assert.deepEqual(currentOnly.rows[1].stats.FVehicleModuleDurabilityStats[1], { DecayedMaxDurability: 10 });
  });
});

test("real PostgreSQL: vehicle durability repair uses samples of the same module grade", async (t) => {
  await withDatabase(t, async (pool) => {
    await pool.query("alter table dune.vehicle_modules add column quality_level integer not null default 0");
    const rows = [
      [1, 200, "Motor", 0, durability(20, 30)],
      [2, 201, "Motor", 0, durability(100, 100)],
      [3, 200, "Motor", 2, durability(80, 90)],
      [4, 300, "Motor", 2, durability(200, 200)],
      [5, 200, "Motor", 3, durability(40, 50)],
      [6, 200, "OrnithopterMediumEngine_6", 2, durability(500, 800, 2600)]
    ];
    for (const row of rows) {
      await pool.query("insert into dune.vehicle_modules values ($1, $2, $3, $5::jsonb, $4)", row);
    }

    const result = await repairVehicleDecay(pgTransactionalDb(pool), 100);
    assert.equal(result.repaired, 3);
    assert.equal(result.missingMaximum, 1);

    const repaired = await pool.query(`
      select id::integer, quality_level, (stats->'FVehicleModuleDurabilityStats'->1->>'CurrentDurability')::integer as current
      from dune.vehicle_modules order by id
    `);
    assert.deepEqual(repaired.rows.map(({ id, quality_level, current }) => [id, quality_level, current]), [
      [1, 0, 100], [2, 0, 100], [3, 2, 200], [4, 2, 200], [5, 3, 40], [6, 2, 2600]
    ]);
  });
});
