import test from "node:test";
import assert from "node:assert/strict";
import { baseWater, baseWaterDevices } from "../src/duneDb.js";

// Every table the query touches, including fgl_entities inside the lateral.
// buildings/building_instances/actor_fgl_entities/actors overlap listBases's
// probe set; placeables and fgl_entities do not, which is why a schema can
// list bases fine and still be unable to answer this one.
const REQUIRED_TABLES = [
  "dune.buildings", "dune.building_instances", "dune.actor_fgl_entities",
  "dune.placeables", "dune.actors", "dune.fgl_entities"
];
const BASE_ID = 482;

function createDb({ rows = [], missingTable = "" } = {}) {
  const calls = [];
  return {
    calls,
    query: async (text, values = []) => {
      calls.push({ text, values });
      if (text.includes("to_regclass")) {
        const table = String(values[0] || "");
        return { rows: [{ exists: REQUIRED_TABLES.includes(table) && table !== missingTable }] };
      }
      return { rows };
    }
  };
}

function mainQuery(db) {
  return db.calls.find((call) => call.text.includes("requested_claims"));
}

// A capability response, not a throw. Before this, a missing table reached the
// route as a plain Error, so the 501 arm never fired and the tab rendered a
// redacted "relation ... does not exist" beside a Retry button that could only
// ever fail the same way.
test("baseWater reports unsupported when a required table is missing", async () => {
  for (const table of REQUIRED_TABLES) {
    const db = createDb({ missingTable: table });
    const result = await baseWater(db, BASE_ID);

    assert.equal(result.supported, false);
    assert.match(result.reason, new RegExp(table.replace(".", "\\.")));
    assert.equal(result.baseId, BASE_ID);
    // Still shaped like a real response, so the tab reads containers without
    // guarding it first.
    assert.deepEqual(result.containers, []);
    // The point of probing is to never run the query that would have raised.
    assert.equal(mainQuery(db), undefined);
  }
});

test("baseWater runs the query and reports supported when every table is present", async () => {
  const db = createDb({
    rows: [
      { water_type: "largeWindtrap", container_count: 2, water_stored: 1000, blood_stored: null },
      { water_type: "windtrap", container_count: 4, water_stored: 6000, blood_stored: null },
      { water_type: "waterCistern", container_count: 1, water_stored: 1250, blood_stored: null }
    ]
  });

  const result = await baseWater(db, BASE_ID);

  assert.equal(result.supported, true);
  assert.equal(result.baseId, BASE_ID);
  assert.ok(mainQuery(db), "the real query must still run on a supported schema");
  // WATER_TYPE_ORDER puts cisterns ahead of windtraps regardless of row order.
  assert.deepEqual(result.containers.map((entry) => entry.type), ["waterCistern", "windtrap", "largeWindtrap"]);
  assert.equal(result.containers[0].stored, 1250);
  assert.equal(result.containers[2].capacity, 1000);
  assert.equal(result.containers[2].percent, 100);
  const [, , buildingTypes] = mainQuery(db).values;
  assert.ok(buildingTypes.includes("largewindtrap_placeable"));
});

test("baseWater lists the 1.6.0 Water Tower after the cisterns at 750,000 capacity", async () => {
  const db = createDb({
    rows: [
      { water_type: "windtrap", container_count: 1, water_stored: 100, blood_stored: null },
      { water_type: "waterTower", container_count: 1, water_stored: 375000, blood_stored: null },
      { water_type: "largeWaterCistern", container_count: 1, water_stored: 50000, blood_stored: null }
    ]
  });

  const result = await baseWater(db, BASE_ID);

  assert.deepEqual(result.containers.map((entry) => entry.type), ["largeWaterCistern", "waterTower", "windtrap"]);
  const tower = result.containers[1];
  assert.equal(tower.capacity, 750000);
  assert.equal(tower.percent, 50);
  const [, types, buildingTypes] = mainQuery(db).values;
  for (const key of ["watertower_placeable", "b1c4_watertower_placeable"]) {
    assert.equal(types[buildingTypes.indexOf(key)], "waterTower", key);
  }
});

// Issue #433: towers were listed but skipped by refill and auto-refill (refillable: false). The test client's placeable data gives
// the tower's m_WaterCapacity as 750000, the same field that gives the cistern capacities.
test("the Water Tower is offered to refill and auto-refill next to the cisterns, both building-type spellings", async () => {
  const rows = [
    { placeable_id: "1", water_type: "waterTower", entity_id: "11" },
    { placeable_id: "2", water_type: "waterCistern", entity_id: "12" },
    { placeable_id: "3", water_type: "waterTower", entity_id: "13" }
  ];
  const db = { query: async () => ({ rows }) };
  const devices = await baseWaterDevices(db, BASE_ID);
  assert.deepEqual(devices.map((device) => device.water_type), ["waterTower", "waterCistern", "waterTower"]);
});

test("a base with only Water Towers still has refillable water devices", async () => {
  const devices = await baseWaterDevices({ query: async () => ({ rows: [{ placeable_id: "1", water_type: "waterTower", entity_id: "11" }] }) }, BASE_ID);
  assert.equal(devices.length, 1);
});

test("baseWater rejects an invalid base id", async () => {
  const db = createDb();
  await assert.rejects(() => baseWater(db, 0));
  await assert.rejects(() => baseWater(db, "not-a-base"));
});
