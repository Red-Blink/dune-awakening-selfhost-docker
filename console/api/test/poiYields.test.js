import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hasPlaceholderName } from "../src/adminCatalog.js";
import { liveMapPoi } from "../src/services/liveMapPoi.js";
import { loadPoiYields, poiYieldGroup } from "../src/services/poiYields.js";
import { POLAR_SINK_MARKERS } from "../src/services/polarSinkMarkers.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const yields = JSON.parse(readFileSync(new URL("../../../runtime/data/map-poi-yields.json", import.meta.url), "utf8"));
const catalog = new Map(JSON.parse(readFileSync(new URL("../../../runtime/data/admin-items.json", import.meta.url), "utf8")).map((item) => [item.id, item]));
const noRows = async (db, map, category) => ({ capabilities: { [category]: true }, rows: [] });

test("every yielded item id is in the item catalog, with its catalog name, and a real one", () => {
  for (const [group, entries] of Object.entries(yields.groups)) {
    assert.ok(entries.length > 0, group);
    for (const entry of entries) {
      assert.ok(entry.name, group);
      if (!entry.id) continue; // a service such as Vendor, not an item
      const item = catalog.get(entry.id);
      assert.ok(item, `${entry.id} is not in the item catalog`);
      assert.equal(entry.name, item.name, entry.id);
      assert.equal(hasPlaceholderName(item), false, `${entry.id} has a placeholder name`);
    }
  }
});

test("every group has a game tag, and every mapped marker points at a group", () => {
  for (const group of Object.keys(yields.groups)) {
    assert.match(String(yields.tags?.[group] || ""), /^Exploration\.[A-Za-z.]+$/, `${group} has no game tag`);
  }
  assert.deepEqual(Object.keys(yields.tags).sort(), Object.keys(yields.groups).sort());
  const used = new Set([...Object.values(yields.markerTypes), ...Object.values(yields.polarSink)]);
  for (const group of used) assert.ok(yields.groups[group], `${group} has no entries`);
  for (const group of Object.keys(yields.groups)) assert.ok(used.has(group), `${group} is used by no marker`);
  for (const type of Object.keys(yields.markerTypes)) assert.equal(type, type.toLowerCase());
});

test("each Polar Sink place is one of the file's locations, never a heat source", () => {
  for (const key of Object.keys(yields.polarSink)) {
    const places = POLAR_SINK_MARKERS.filter(([type, , x, y]) => `${type}|${x},${y}` === key);
    assert.equal(places.length, 1, key);
    assert.notEqual(places[0][0], "HeatSource", key);
  }
  // A heat source can sit on the same x,y as a location (Cairn Manor): the type is part of the key.
  assert.equal(yields.polarSink["EnemyOutpost|-158352,-100857"], "watershipper-mansion");
  const byName = (name) => POLAR_SINK_MARKERS.filter((marker) => marker[1] === name).map(([type, , x, y]) => yields.polarSink[`${type}|${x},${y}`]);
  assert.deepEqual(byName("Ice Processing Quarry"), ["ice-quarry", "ice-quarry", "ice-quarry"]);
  assert.deepEqual(byName("The Facility"), ["facility"]);
  // Five factories, one of them on no ice-quarry actor in the game data.
  assert.equal(byName("Polar-cap Factory").filter((group) => group === "ice-quarry").length, 4);
  assert.equal(byName("Polar-cap Factory").filter((group) => !group).length, 1);
});

test("marker kinds map as the game's default tags do, and only outside the Polar Sink", () => {
  const data = loadPoiYields(REPO_ROOT);
  assert.equal(poiYieldGroup(data, "HaggaBasin", "Cave"), "cave");
  assert.equal(poiYieldGroup(data, "DeepDesert", "EcoLab"), "ecolab");
  assert.equal(poiYieldGroup(data, "HaggaBasin", "Ecolab"), "ecolab");
  assert.equal(poiYieldGroup(data, "HaggaBasin", "TradingPost"), "trade-post");
  assert.equal(poiYieldGroup(data, "HaggaBasin", "Shipwreck"), "shipwreck");
  assert.equal(poiYieldGroup(data, "HaggaBasin", "PolarCave"), "");
  assert.equal(poiYieldGroup(data, "HaggaBasin", "EnemyOutpost"), "");
  assert.equal(poiYieldGroup(data, "PolarCap_1", "Cave", ""), "");
  assert.equal(poiYieldGroup(null, "HaggaBasin", "Cave"), "");
});

test("liveMapPoi gives cave rows their yield group and sends the lists with names and pictures", async () => {
  const fetchCategory = async (db, map, category) => category === "poi"
    ? { capabilities: { poi: true }, rows: [
      { id: "1", marker_type: "Cave", map, x: 1, y: 2, z: 3 },
      { id: "2", marker_type: "TradingPost", map, x: 4, y: 5, z: 6 },
      { id: "3", marker_type: "Dojo", map, x: 7, y: 8, z: 9 }
    ] }
    : { capabilities: { [category]: true }, rows: [] };
  const result = await liveMapPoi(null, "HaggaBasin", { fetchCategory, repoRoot: REPO_ROOT });
  assert.deepEqual(result.rows.map((row) => row.yieldGroup), ["cave", "trade-post", undefined]);
  assert.deepEqual(Object.keys(result.poiYields).sort(), ["cave", "trade-post"]);
  assert.deepEqual(result.poiYields.cave, [
    { id: "FremenComponent2", name: "Micro-sandwich Fabric", image: "/images/items/FremenComponent2.png" },
    { id: "FremenComponent1", name: "EMF Generator", image: "/images/items/FremenComponent1.png" }
  ]);
  assert.deepEqual(result.poiYields["trade-post"], [{ name: "Vendor" }, { name: "Contract Board" }, { name: "Taxi Service" }]);

  const without = await liveMapPoi(null, "HaggaBasin", { fetchCategory });
  assert.equal(without.poiYields, undefined);
  assert.ok(without.rows.every((row) => row.yieldGroup === undefined));
});

test("Polar Sink groups follow the exact place, for the file's rows and for the server's", async () => {
  const facility = POLAR_SINK_MARKERS.find((marker) => marker[1] === "The Facility");
  const lonelyFactory = POLAR_SINK_MARKERS.find((marker) => marker[1] === "Polar-cap Factory" && marker[2] === 94165);
  const fetchCategory = async (db, map, category) => ({
    capabilities: { [category]: true },
    rows: category !== "poi" ? [] : [
      { id: "77", marker_type: "Dungeon", map, x: facility[2] + 5, y: facility[3], z: facility[4] },
      { id: "78", marker_type: "TradingPost", map, x: 1, y: 1, z: 1 },
      { id: "79", marker_type: "Cave", map, x: 2, y: 2, z: 2 }
    ]
  });
  const { rows, poiYields } = await liveMapPoi(null, "PolarCap_1", { fetchCategory, repoRoot: REPO_ROOT });
  assert.equal(rows.find((row) => row.id === "77").yieldGroup, "facility");
  assert.equal(rows.find((row) => row.id === "78").yieldGroup, undefined);
  assert.equal(rows.find((row) => row.id === "79").yieldGroup, undefined);
  assert.equal(rows.filter((row) => row.subtypeLabel === "Ice Processing Quarry" && row.yieldGroup === "ice-quarry").length, 3);
  assert.equal(rows.filter((row) => row.subtype === "HeatSource" && row.yieldGroup).length, 0);
  assert.equal(rows.find((row) => row.subtypeLabel === "Cairn Manor").yieldGroup, "watershipper-mansion");
  assert.equal(rows.find((row) => row.x === lonelyFactory[2] && row.y === lonelyFactory[3]).yieldGroup, undefined);
  assert.deepEqual(poiYields.facility, [{ id: "PolarCapComponent5", name: "Cryo Adapters", image: "/images/items/PolarCapComponent5.png" }]);
  assert.deepEqual(poiYields["scrap-yard"], [{ name: "Scrap Metals" }, { name: "Scrap Components" }]);
});
