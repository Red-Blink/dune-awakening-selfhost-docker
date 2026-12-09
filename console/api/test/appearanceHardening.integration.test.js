import test from "node:test";
import assert from "node:assert/strict";
import {
  AppearanceError,
  BASE_GROUP_CAP,
  PART_DYE_CAP,
  QUERY_TIMEOUT_MS,
  WORN_CAP,
  baseAppearance,
  isSafeName,
  playerAppearance,
  vehicleAppearance
} from "../src/appearance.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { assertClean } from "../test-support/appearanceWalker.js";
import { BASE_1, BASE_EMPTY, BUGGY, PLAYER_A, SCHEMA, SEED, STORED_RECOVERED, bigBaseSql } from "../test-support/appearanceFixture.js";

// Real PostgreSQL cases added by the independent review of the leaves: the
// snapshot discipline of each leaf, a character removed mid-read, stored-look
// sanitising, schema branches, list order and caps, and the base query's cut
// order and name filter. Ids here start at 9800 and 900000, clear of the
// shared fixture.

async function withDatabase(t, run, { prepare } = {}) {
  return withIsolatedDatabase(t, {
    namePrefix: "dune_appearance_hats",
    unavailableLabel: "the appearance review integration test"
  }, async (pool) => {
    await pool.query(SCHEMA);
    await pool.query(SEED);
    if (prepare) await prepare(pool);
    return run(pgTransactionalDb(pool), pool);
  });
}

async function rejectsWith(promise, statusCode, label) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof AppearanceError, `${label}: expected an AppearanceError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.statusCode, statusCode, label);
    return true;
  });
}

// Records what each leaf sends inside its transactions.
function recordingDb(db) {
  const transactions = [];
  return {
    transactions,
    query: db.query,
    transaction(fn, options) {
      const record = { options, statements: [] };
      transactions.push(record);
      return db.transaction((tx) => fn({
        query: (text, values) => { record.statements.push(String(text).trim()); return tx.query(text, values); }
      }), options);
    }
  };
}

const VEHICLE_CLASS = "/Game/Vehicles/BP_Test.BP_Test_C";
const actorSql = (id, klass, props) => `(${id}, '${klass}', '${JSON.stringify(props)}'::jsonb, null, 'HaggaBasin', 1)`;
const customization = (swatch) => JSON.stringify({ FCustomizationStats: [[], { SwatchId: swatch }] });

// ------------------------------------------------------- snapshot discipline

test("real PostgreSQL: every leaf reads inside one read-only, repeatable-read snapshot opened with the time limits", async (t) => {
  await withDatabase(t, async (db) => {
    for (const [label, call] of [
      ["player", (d) => playerAppearance(d, String(PLAYER_A.pawn))],
      ["vehicle", (d) => vehicleAppearance(d, String(BUGGY))],
      ["base", (d) => baseAppearance(d, String(BASE_1))]
    ]) {
      const recording = recordingDb(db);
      await call(recording);
      assert.equal(recording.transactions.length, 1, `${label}: exactly one snapshot per answer`);
      const { options, statements } = recording.transactions[0];
      assert.equal(statements[0], "set transaction isolation level repeatable read, read only", `${label}: first statement of the transaction`);
      assert.match(statements[1], /^set local statement_timeout = \d+$/, label);
      assert.equal(options?.queryTimeoutMs, QUERY_TIMEOUT_MS, `${label}: client-side bound passed to the transaction`);
      if (label === "player") {
        assert.ok(statements.some((sql) => /dune\.player_state/.test(sql)), "the identity check runs inside the snapshot with the data");
      }
    }
  });
});

test("real PostgreSQL: a character removed after the capability probes answers 404, not a 200 with nothing in it", async (t) => {
  await withDatabase(t, async (db, pool) => {
    const racing = {
      query: db.query,
      async transaction(fn, options) {
        await pool.query("delete from dune.player_state where player_pawn_id = $1", [PLAYER_A.pawn]);
        return db.transaction(fn, options);
      }
    };
    await rejectsWith(playerAppearance(racing, String(PLAYER_A.pawn)), 404, "removed between probe and snapshot");
  });
});

// --------------------------------------------------- stored look is sanitised

test("real PostgreSQL: a stored look that is not a safe name is not served", async (t) => {
  await withDatabase(t, async (db) => {
    for (const [id, expected] of [[9801, null], [9802, null], [9803, null], [9804, "Stored_Look_Good"]]) {
      const body = await vehicleAppearance(db, String(id));
      assert.equal(body.look, expected, `vehicle ${id}`);
      assertClean(assert, body, `stored vehicle ${id}`);
    }
  }, {
    prepare: (pool) => pool.query(`
      insert into dune.actors (id, class, properties, owner_account_id, map, partition_id) values
        ${[9801, 9802, 9803, 9804].map((id) => actorSql(id, VEHICLE_CLASS, { BP_Test_C: { m_CustomizationId: "WorldLook_Fine" } })).join(",\n")};
      insert into dune.vehicles (id) values (9801), (9802), (9803), (9804);
      insert into dune.recovered_vehicles (vehicle_id, time_stored, customization_id) values
        (9801, now(), 'has/slash'), (9802, now(), '1234567890123456'), (9803, now(), 'None'), (9804, now(), 'Stored_Look_Good');`)
  });
});

// ------------------------------------------------------------ schema branches

test("real PostgreSQL: with no stored-vehicle tables the look comes from the world copy and nothing fails", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await vehicleAppearance(db, String(BUGGY));
    assert.deepEqual(body.capabilities, { look: true, partDyes: true });
    assert.equal(body.look, "MTX_Buggy_Nomad");
    assert.equal(body.capabilityReasons, undefined);
    assert.equal(body.partDyes.length, 2);
  }, { prepare: (pool) => pool.query("drop table dune.recovered_vehicles; drop table dune.backup_vehicles;") });
});

test("real PostgreSQL: a stored table without vehicle_id is ignored, not trusted", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await vehicleAppearance(db, String(STORED_RECOVERED));
    assert.equal(body.look, "WorldLook_A");
  }, { prepare: (pool) => pool.query("alter table dune.recovered_vehicles rename column vehicle_id to vid; alter table dune.backup_vehicles rename column vehicle_id to vid;") });
});

test("real PostgreSQL: actors without a class column still answers from the stored tables; a world-only vehicle has no readable look", async (t) => {
  await withDatabase(t, async (db) => {
    const world = await vehicleAppearance(db, String(BUGGY));
    assert.deepEqual(world.capabilities, { look: true, partDyes: true }, "stored tables carry a look column, so the look section stays supported");
    assert.equal(world.look, null, "a vehicle with no stored record has no readable look");
    const stored = await vehicleAppearance(db, String(STORED_RECOVERED));
    assert.ok(typeof stored.look === "string" || stored.look === null);
    await rejectsWith(vehicleAppearance(db, "999999"), 404, "unknown vehicle");
  }, { prepare: (pool) => pool.query("alter table dune.actors drop column class") });
});

test("real PostgreSQL: when neither vehicle section can be read, a known vehicle still answers and an unknown one is 404", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await vehicleAppearance(db, String(BUGGY));
    assert.deepEqual(body.capabilities, { look: false, partDyes: false });
    assert.equal(body.look, undefined);
    assert.equal(body.partDyes, undefined);
    assert.ok(body.capabilityReasons.look && body.capabilityReasons.partDyes);
    await rejectsWith(vehicleAppearance(db, "999999"), 404, "unknown vehicle");
    await rejectsWith(vehicleAppearance(db, String(PLAYER_A.pawn)), 404, "a player id on the vehicle leaf");
  }, { prepare: (pool) => pool.query("drop table dune.recovered_vehicles; drop table dune.backup_vehicles; drop table dune.vehicle_modules; alter table dune.actors drop column class;") });
});

test("real PostgreSQL: without actors.properties the flags are unsupported and the worn list still answers", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await playerAppearance(db, String(PLAYER_A.pawn));
    assert.deepEqual(body.capabilities, { helmetShown: false, eyesOfIbadVisible: false, worn: true });
    assert.equal(body.helmetShown, undefined);
    assert.equal(body.eyesOfIbadVisible, undefined);
    assert.equal(body.worn.length, 10);
    assert.ok(body.capabilityReasons.helmetShown);
  }, { prepare: (pool) => pool.query("alter table dune.actors drop column properties") });
});

test("real PostgreSQL: with neither the flags nor the worn list readable, a known player answers and an unknown one is 404", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await playerAppearance(db, String(PLAYER_A.pawn));
    assert.deepEqual(body.capabilities, { helmetShown: false, eyesOfIbadVisible: false, worn: false });
    assert.equal(body.worn, undefined);
    await rejectsWith(playerAppearance(db, "999999"), 404, "unknown player");
  }, { prepare: (pool) => pool.query("alter table dune.actors drop column properties; drop table dune.inventories cascade;") });
});

// --------------------------------------------------------- order and the caps

test("real PostgreSQL: the worn list is ordered worn-then-loadout by position and capped at the limit", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await playerAppearance(db, "9811");
    assert.equal(body.worn.length, WORN_CAP);
    const expected = [
      ...Array.from({ length: 150 }, (_, i) => ({ slot: "worn", template: `Worn_${String(i + 1).padStart(3, "0")}` })),
      ...Array.from({ length: WORN_CAP - 150 }, (_, i) => ({ slot: "loadout", template: `Load_${String(i + 1).padStart(3, "0")}` }))
    ];
    assert.deepEqual(body.worn.map((entry) => ({ slot: entry.slot, template: entry.template })), expected);
  }, {
    prepare: (pool) => pool.query(`
      insert into dune.actors (id, class, properties, owner_account_id, map, partition_id) values
        (9811, '/Game/Dune/Characters/Player/BP_DunePlayerCharacter.BP_DunePlayerCharacter_C', '{}'::jsonb, 7811, 'HaggaBasin', 1);
      insert into dune.player_state (id, account_id, player_controller_id, player_pawn_id, character_name) values (811, 7811, 9812, 9811, 'Cap Test');
      insert into dune.inventories (id, actor_id, inventory_type) values (9813, 9811, 1), (9814, 9811, 15);
      -- inserted loadout-first and out of position order: the answer must not depend on insertion order
      insert into dune.items (id, inventory_id, position_index, template_id, stats)
        select 910000 + n, 9814, n, 'Load_' || lpad(n::text, 3, '0'), '{}'::jsonb from generate_series(1, 60) n;
      insert into dune.items (id, inventory_id, position_index, template_id, stats)
        select 920000 + n, 9813, 151 - n, 'Worn_' || lpad((151 - n)::text, 3, '0'), '{}'::jsonb from generate_series(1, 150) n;`)
  });
});

for (const modules of [PART_DYE_CAP, PART_DYE_CAP + 1]) {
  test(`real PostgreSQL: part dyes with ${modules} distinct dyes are capped at ${PART_DYE_CAP}, biggest first then by name`, async (t) => {
    await withDatabase(t, async (db) => {
      const body = await vehicleAppearance(db, "9821");
      assert.equal(body.partDyes.length, PART_DYE_CAP);
      assert.deepEqual(body.partDyes[0], { swatch: "TieDye001", parts: 1 });
      assert.deepEqual(body.partDyes[PART_DYE_CAP - 1], { swatch: `TieDye${String(PART_DYE_CAP).padStart(3, "0")}`, parts: 1 });
    }, {
      prepare: (pool) => pool.query(`
        insert into dune.actors (id, class, properties, owner_account_id, map, partition_id) values ${actorSql(9821, VEHICLE_CLASS, {})};
        insert into dune.vehicles (id) values (9821);
        insert into dune.vehicle_modules (id, vehicle_id, template_id, stats)
          select 930000 + n, 9821, 'Module_' || n, ('${customization("PLACEHOLDER")}')::jsonb
          from generate_series(1, ${modules}) n;
        update dune.vehicle_modules
           set stats = jsonb_build_object('FCustomizationStats', jsonb_build_array('[]'::jsonb, jsonb_build_object('SwatchId', 'TieDye' || lpad((id - 930000)::text, 3, '0'))))
         where vehicle_id = 9821;`)
    });
  });
}

// ----------------------------------------------------------- the base query

test("real PostgreSQL: unusable building types merge into one Unknown Building row per dye", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await baseAppearance(db, String(BASE_EMPTY));
    assert.deepEqual(body.dyed, [{ name: "Unknown Building", swatch: "PlaceableDyePackAtreides", count: 3 }]);
    assert.deepEqual(body.dyes, [{ swatch: "PlaceableDyePackAtreides", count: 3 }]);
    assertClean(assert, body, "unknown building rows");
  }, {
    prepare: (pool) => pool.query(`
      insert into dune.actors (id, class, properties, owner_account_id, map, partition_id) values
        ${[9831, 9832, 9833].map((id) => actorSql(id, "/Game/Placeables/BP_X.BP_X_C", { BP_X_C: { m_CurrentSwatchCustomization: "PlaceableDyePackAtreides" } })).join(",\n")};
      insert into dune.placeables (id, owner_entity_id, building_type, is_hologram) values
        (9831, ${BASE_EMPTY + 2000}, 'has/slash', false), (9832, ${BASE_EMPTY + 2000}, '', false), (9833, ${BASE_EMPTY + 2000}, '12345678901234', false);`)
  });
});

test("real PostgreSQL: the SQL and the JavaScript name rule agree on the boundary values", async (t) => {
  const swatches = [
    "A".repeat(128), "A".repeat(129), "one two three four", "one two three four five", "one  two", "trailing ",
    "a1b2c3d4-e5f6-a7b8-c9d0-e1f2a3b4c5d6", "1234 5678 9012", "Dye_1234567", "Dye_12345678", "Plain_Dye", "with/slash", "None"
  ];
  await withDatabase(t, async (db) => {
    const body = await baseAppearance(db, String(BASE_EMPTY));
    const served = body.dyes.map((entry) => entry.swatch).sort();
    const rule = swatches.filter((value) => isSafeName(value) && value.toLowerCase() !== "none").sort();
    assert.deepEqual(served, rule, "a value served by SQL must be exactly a value the JavaScript rule accepts");
  }, {
    prepare: (pool) => pool.query(`
      insert into dune.actors (id, class, properties, owner_account_id, map, partition_id) values
        ${swatches.map((value, index) => actorSql(9840 + index, "/Game/Placeables/BP_X.BP_X_C", { BP_X_C: { m_CurrentSwatchCustomization: value } })).join(",\n")};
      insert into dune.placeables (id, owner_entity_id, building_type, is_hologram) values
        ${swatches.map((_, index) => `(${9840 + index}, ${BASE_EMPTY + 2000}, 'Fabricator_Placeable', false)`).join(",\n")};`)
  });
});

test("real PostgreSQL: when the groups are cut, the kept ones are the biggest and ties go by byte order, not by collation", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await baseAppearance(db, "9306");
    assert.equal(body.dyedTruncated, true);
    assert.equal(body.dyed.length, BASE_GROUP_CAP);
    const names = new Set(body.dyed.map((entry) => entry.name));
    // 501 types tie at one piece each. In byte order the greatest type name is
    // GenType9_Placeable ('_' sorts above every digit), so exactly that group is cut.
    assert.equal(names.has("GenType9_Placeable"), false, "the byte-order last group is the one dropped");
    assert.equal(names.has("GenType501_Placeable"), true);
    assert.equal(names.has("GenType1_Placeable"), true);
  }, { prepare: (pool) => pool.query(bigBaseSql({ types: BASE_GROUP_CAP + 1, dyes: 1 })) });
});

test("real PostgreSQL: an empty base that has a link says nothing; a base without a link says why", async (t) => {
  await withDatabase(t, async (db) => {
    const linked = await baseAppearance(db, String(BASE_EMPTY));
    assert.equal(linked.capabilityReasons, undefined);
    assert.deepEqual(linked.dyed, []);
    const broken = await baseAppearance(db, "9304");
    assert.match(broken.capabilityReasons.dyed, /no building link/i);
  });
});
