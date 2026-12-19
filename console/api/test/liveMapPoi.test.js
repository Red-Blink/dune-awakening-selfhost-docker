import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { liveMapPoi, liveMapSubtypeLabel, POI_CATEGORIES } from "../src/services/liveMapPoi.js";
import { POLAR_SINK_MARKERS } from "../src/services/polarSinkMarkers.js";

test("liveMapPoi runs every registered category and merges rows/capabilities", async () => {
  const fetchCategory = async (db, map, category) => {
    if (category === "ore") return { capabilities: { ore: true }, rows: [{ id: "1", marker_type: "RhyoliteOre", map: "HaggaBasin", x: 100, y: 200, z: 300 }] };
    return { capabilities: { [category]: false }, rows: [] };
  };
  const result = await liveMapPoi(null, "HaggaBasin", { fetchCategory });
  assert.equal(result.capabilities.ore, true);
  assert.equal(result.capabilities.scrap, false);
  assert.equal(result.rows.length, 1);
  assert.deepEqual(result.rows[0], { id: "1", type: "ore", name: "RhyoliteOre", subtype: "RhyoliteOre", subtypeLabel: "Granite", map: "HaggaBasin", x: 100, y: 200, z: 300 });
  assert.ok(result.knownSubtypes.ore.includes("JasmiumOre"));
  assert.ok(result.knownSubtypes.ore.includes("StravidiumOre"));
  assert.ok(result.knownSubtypes.ore.includes("TitaniumOre"));
});

test("ore marker identifiers receive their player-facing resource names", () => {
  assert.equal(liveMapSubtypeLabel("ore", "AzuriteOre"), "Copper");
  assert.equal(liveMapSubtypeLabel("ore", "BauxitePickup"), "Aluminium");
  assert.equal(liveMapSubtypeLabel("ore", "DolomiteRock"), "Carbon");
  assert.equal(liveMapSubtypeLabel("ore", "MagnetiteOre"), "Iron");
  assert.equal(liveMapSubtypeLabel("ore", "RhyoliteOre"), "Granite");
  assert.equal(liveMapSubtypeLabel("ore", "FutureiumOre"), "Futureium");
  // Polar Sink (1.6.0) resource nodes have no Ore/Pickup/Rock suffix.
  assert.equal(liveMapSubtypeLabel("ore", "GlacialIce"), "Glacial Ice");
  assert.equal(liveMapSubtypeLabel("ore", "SalvagedPlastic"), "Salvaged Plastic");
  assert.equal(liveMapSubtypeLabel("ore", "IrradiatedParts"), "Irradiated Parts");
});

test("Deep Desert POI rows include their grid sector", async () => {
  const fetchCategory = async (db, map, category) => category === "poi"
    ? { capabilities: { poi: true }, rows: [{ id: "dd-poi", marker_type: "TestPoi", map, x: -52656, y: -52066, z: 0 }] }
    : { capabilities: { [category]: false }, rows: [] };
  const result = await liveMapPoi(null, "DeepDesert", { fetchCategory });
  assert.equal(result.rows[0].sector, "E5");
});

test("one category failing doesn't take down the others", async () => {
  const fetchCategory = async (db, map, category) => {
    if (category === "scrap") throw new Error("boom");
    return { capabilities: { [category]: true }, rows: [{ id: category, marker_type: category, map: "HaggaBasin", x: 0, y: 0, z: 0 }] };
  };
  const result = await liveMapPoi(null, "HaggaBasin", { fetchCategory });
  assert.equal(result.capabilities.scrap, false);
  assert.equal(result.capabilities.ore, true);
  assert.equal(result.rows.filter((r) => r.type === "scrap").length, 0);
  assert.equal(result.rows.filter((r) => r.type === "ore").length, 1);
});

test("POI_CATEGORIES registry has the 9 expected real categories", () => {
  assert.deepEqual(POI_CATEGORIES.map((c) => c.key).sort(), [
    "enemy", "flora", "fortress", "hazard", "house_representative", "ore", "poi", "scrap", "trainer"
  ]);
});

test("Polar Sink shows its file locations and heat sources, and only on Polar Sink", async () => {
  const fetchCategory = async (db, map, category) => ({ capabilities: { [category]: false }, rows: [] });
  const polar = await liveMapPoi(null, "PolarCap_1", { fetchCategory });
  assert.equal(polar.rows.length, POLAR_SINK_MARKERS.length);
  assert.equal(polar.capabilities.poi, true);
  assert.equal(polar.capabilities.enemy, true);
  assert.equal(polar.capabilities.ore, false);
  assert.equal(new Set(polar.rows.map((row) => row.id)).size, polar.rows.length);
  const post = polar.rows.find((row) => row.subtype === "TradingPost");
  assert.equal(post.type, "poi");
  assert.equal(post.map, "PolarCap_1");
  assert.equal(polar.rows.find((row) => row.subtypeLabel === "Katabic Gate").type, "enemy");
  assert.equal(polar.rows.filter((row) => row.subtype === "HeatSource").length, 141);
  const camps = polar.rows.filter((row) => row.subtype === "EnemyCamp");
  assert.equal(camps.length, 52);
  assert.ok(camps.every((row) => row.type === "enemy" && row.subtypeLabel === "Enemy Camp"));

  for (const map of ["HaggaBasin", "DeepDesert", ""]) {
    assert.deepEqual((await liveMapPoi(null, map, { fetchCategory })).rows, []);
  }
});

test("a Polar Sink location the server reports is named, not drawn twice", async () => {
  const [subtype, name, x, y, z] = POLAR_SINK_MARKERS.find((marker) => marker[0] === "PolarCave");
  const fetchCategory = async (db, map, category) => ({
    capabilities: { [category]: true },
    rows: category !== "poi" ? [] : [
      { id: "77", marker_type: subtype, map, x: x + 5, y: y - 5, z },
      // A cave the file does not know stays, and a same-spot marker of another type is not taken for it.
      { id: "78", marker_type: subtype, map, x: x + 5000, y, z },
      { id: "79", marker_type: "Vendor", map, x, y, z }
    ]
  });
  const { rows } = await liveMapPoi(null, "PolarCap_1", { fetchCategory });
  assert.equal(rows.length, POLAR_SINK_MARKERS.length + 2);
  assert.equal(rows.find((row) => row.id === "77").subtypeLabel, name);
  assert.equal(rows.filter((row) => row.subtype === subtype && Math.hypot(row.x - x, row.y - y) < 90).length, 1);
  assert.equal(rows.find((row) => row.id === "78").subtypeLabel, "PolarCave");
  assert.equal(rows.find((row) => row.id === "79").subtypeLabel, "Vendor");
});

test("Polar Sink locations are inside the map and far enough apart to match by place", () => {
  POLAR_SINK_MARKERS.forEach(([subtype, name, x, y, z], index) => {
    assert.ok(name && [x, y, z].every(Number.isInteger), `${subtype} ${name}`);
    assert.ok(Math.abs(x) <= 203200 && Math.abs(y) <= 203200, name);
    for (const other of POLAR_SINK_MARKERS.slice(index + 1)) {
      if (other[0] === subtype) assert.ok(Math.hypot(other[2] - x, other[3] - y) > 180, `${name} / ${other[1]}`);
    }
  });
});

test("Polar Sink regions hold the locations they should, and their own labels", async () => {
  const { POLAR_SINK_REGIONS } = await import("../src/polarSinkRegions.js");
  const inside = ([px, py], points) => points.reduce((odd, [x1, y1], index) => {
    const [x2, y2] = points[(index + 1) % points.length];
    return (y1 > py) !== (y2 > py) && px < (x2 - x1) * (py - y1) / (y2 - y1) + x1 ? !odd : odd;
  }, false);
  const regionOf = (name) => {
    const marker = POLAR_SINK_MARKERS.find((row) => row[1] === name);
    return POLAR_SINK_REGIONS.find((region) => inside([marker[2], marker[3]], region.points))?.name;
  };
  assert.deepEqual(POLAR_SINK_REGIONS.map((region) => [region.areaId, region.name]), [[1, "Ice Cap"], [2, "Polar Tundra"], [3, "Shakkad's Concession"]]);
  assert.equal(regionOf("Ice Processing Quarry"), "Ice Cap");
  assert.equal(regionOf("Bewt Mansion"), "Polar Tundra");
  assert.equal(regionOf("Breakers Yard"), "Shakkad's Concession");
  for (const region of POLAR_SINK_REGIONS) assert.ok(inside(region.label, region.points), region.name);
});

test("Hagga Basin regions are the game's twelve areas, each holding only its own label", async () => {
  const { HAGGA_BASIN_REGIONS } = await import("../src/haggaBasinRegions.js");
  const names = JSON.parse(readFileSync(new URL("../../../runtime/data/hagga-regions.json", import.meta.url), "utf8")).HaggaBasin;
  const inside = ([px, py], points) => points.reduce((odd, [x1, y1], index) => {
    const [x2, y2] = points[(index + 1) % points.length];
    return (y1 > py) !== (y2 > py) && px < (x2 - x1) * (py - y1) / (y2 - y1) + x1 ? !odd : odd;
  }, false);
  assert.equal(HAGGA_BASIN_REGIONS.length, 12);
  for (const region of HAGGA_BASIN_REGIONS) {
    // Same area ids and names the vehicle region labels use.
    assert.equal(names[String(region.areaId)], region.name);
    assert.ok(region.points.length >= 3 && region.points.flat().every((v) => Number.isInteger(v) && v >= -457200 && v <= 355600), region.name);
    assert.deepEqual(HAGGA_BASIN_REGIONS.filter((other) => inside(region.label, other.points)).map((other) => other.name), [region.name]);
  }
});
