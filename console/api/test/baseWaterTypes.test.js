import test from "node:test";
import assert from "node:assert/strict";
import { baseWater, baseWaterDevices } from "../src/duneDb.js";

// Issues 1607 and 1608: the Water tab's type table. Unit tests with a fake query layer cover the mapping from rows to
// tab entries; the SQL itself (holograms, the unknown-type scan) is covered against a real database in
// baseWaterHolograms.integration.test.js.

const REQUIRED_TABLES = [
  "dune.buildings", "dune.building_instances", "dune.actor_fgl_entities",
  "dune.placeables", "dune.actors", "dune.fgl_entities"
];
const BASE_ID = 482;

function createDb(rows = []) {
  const calls = [];
  return {
    calls,
    query: async (text, values = []) => {
      calls.push({ text, values });
      if (text.includes("to_regclass")) return { rows: [{ exists: REQUIRED_TABLES.includes(String(values[0] || "")) }] };
      return { rows };
    }
  };
}

const mainQuery = (db) => db.calls.find((call) => call.text.includes("requested_claims"));

test("baseWater lists the Ice Refinery at 5,000 capacity under both building-type spellings", async () => {
  const db = createDb([
    { water_type: "iceRefinery", container_count: 2, water_stored: 7500, blood_stored: null }
  ]);
  const result = await baseWater(db, BASE_ID);

  assert.equal(result.containers.length, 1);
  const refinery = result.containers[0];
  assert.equal(refinery.type, "iceRefinery");
  assert.equal(refinery.name, "Ice Refinery");
  assert.equal(refinery.count, 2);
  assert.equal(refinery.stored, 7500);
  assert.equal(refinery.capacity, 10000);
  assert.equal(refinery.percent, 75);
  assert.equal(refinery.capacityKnown, undefined, "a known type carries no capacityKnown flag, so existing rows do not change shape");
  const [, types, buildingTypes] = mainQuery(db).values;
  for (const key of ["icerefinery_placeable", "c4icerefinery_placeable"]) {
    assert.equal(types[buildingTypes.indexOf(key)], "iceRefinery", key);
  }
});

test("the Ice Refinery sits after the Water Tower and before the windtraps", async () => {
  const db = createDb([
    { water_type: "windtrap", container_count: 1, water_stored: 100, blood_stored: null },
    { water_type: "iceRefinery", container_count: 1, water_stored: 10, blood_stored: null },
    { water_type: "waterTower", container_count: 1, water_stored: 10, blood_stored: null },
    { water_type: "waterCistern", container_count: 1, water_stored: 10, blood_stored: null }
  ]);
  const result = await baseWater(db, BASE_ID);
  assert.deepEqual(result.containers.map((entry) => entry.type), ["waterCistern", "waterTower", "iceRefinery", "windtrap"]);
});

test("the Ice Refinery is shown but never offered to refill or auto-refill", async () => {
  const rows = [
    { placeable_id: "1", water_type: "iceRefinery", entity_id: "11" },
    { placeable_id: "2", water_type: "waterCistern", entity_id: "12" }
  ];
  const devices = await baseWaterDevices({ query: async () => ({ rows }) }, BASE_ID);
  assert.deepEqual(devices.map((device) => device.water_type), ["waterCistern"]);
});

test("the insulated cisterns and the stilltents are not in the known type table", async () => {
  const db = createDb([]);
  await baseWater(db, BASE_ID);
  const [, , buildingTypes] = mainQuery(db).values;
  for (const key of ["smallinsulatedcistern_placeable", "mediuminsulatedcistern_placeable", "stilltent_placeable"]) {
    assert.equal(buildingTypes.includes(key), false, `${key} must not be counted`);
  }
});

test("a water holder outside the table is listed as capacity unknown, after the known types", async () => {
  const db = createDb([
    { water_type: "unknown", building_type: "SmallInsulatedCistern_Placeable", container_count: 2, water_stored: "300", blood_stored: null },
    { water_type: "windtrap", container_count: 1, water_stored: 100, blood_stored: null },
    { water_type: "unknown", building_type: "Deathstill_Placeable", container_count: 1, water_stored: "0", blood_stored: null }
  ]);
  const result = await baseWater(db, BASE_ID);

  assert.deepEqual(result.containers.map((entry) => entry.type), [
    "windtrap", "unknown:deathstill_placeable", "unknown:smallinsulatedcistern_placeable"
  ]);
  const unknown = result.containers[2];
  assert.equal(unknown.name, "Small Insulated Cistern");
  assert.equal(unknown.count, 2);
  assert.equal(unknown.stored, 300);
  assert.equal(unknown.capacityKnown, false);
  assert.equal(unknown.capacity, 0);
  assert.equal(unknown.percent, 0);
  assert.equal(result.containers[1].name, "Deathstill");
  assert.equal(result.containers[0].capacityKnown, undefined);
});

test("an unknown water holder never adds to the capacity of a known type", async () => {
  const db = createDb([
    { water_type: "largeWaterCistern", container_count: 41, water_stored: 4100000, blood_stored: null },
    { water_type: "unknown", building_type: "MediumInsulatedCistern_Placeable", container_count: 3, water_stored: "9000", blood_stored: null }
  ]);
  const result = await baseWater(db, BASE_ID);
  const cisterns = result.containers.find((entry) => entry.type === "largeWaterCistern");
  assert.equal(cisterns.capacity, 4100000);
  assert.equal(cisterns.percent, 100);
  assert.equal(result.containers.filter((entry) => entry.capacityKnown !== false).length, 1);
});

test("both water queries leave out unbuilt (hologram) placeables", async () => {
  const db = createDb([]);
  await baseWater(db, BASE_ID);
  assert.match(mainQuery(db).text, /p\.is_hologram\s*=\s*false/);

  const devicesDb = createDb([]);
  await baseWaterDevices(devicesDb, BASE_ID);
  const deviceQuery = devicesDb.calls.find((call) => call.text.includes("requested_claims"));
  assert.match(deviceQuery.text, /p\.is_hologram\s*=\s*false/);
});

test("the capacity of every existing type is unchanged", async () => {
  const rows = [
    ["waterCistern", 5000], ["mediumWaterCistern", 25000], ["largeWaterCistern", 100000], ["waterTower", 750000],
    ["windtrap", 500], ["largeWindtrap", 500], ["bloodWaterExtractor", 1000], ["bloodWaterExtractorAdvanced", 1000]
  ].map(([water_type]) => ({ water_type, container_count: 1, water_stored: 0, blood_stored: 0 }));
  const result = await baseWater(createDb(rows), BASE_ID);
  assert.deepEqual(
    Object.fromEntries(result.containers.map((entry) => [entry.type, entry.capacity])),
    {
      waterCistern: 5000, mediumWaterCistern: 25000, largeWaterCistern: 100000, waterTower: 750000,
      windtrap: 500, largeWindtrap: 500, bloodWaterExtractor: 1000, bloodWaterExtractorAdvanced: 1000
    }
  );
});
