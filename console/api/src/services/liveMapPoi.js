import { liveMapPoiAllMarkers, liveMapPoiMarkers } from "../duneDb.js";
import { withLiveMapSector } from "../liveMapSector.js";
import { POLAR_SINK_MARKERS } from "./polarSinkMarkers.js";
import { loadPoiYields, poiYieldGroup, poiYieldGroups } from "./poiYields.js";

// The registry of dune.markers-backed live map categories -- one source of
// truth for both the backend aggregation below and the frontend's Layers
// legend. Adding a new category once it has a real data source is: add one
// entry here, add its ILIKE patterns to duneDb.js's POI_CATEGORY_PATTERNS,
// done -- no new query function, no new orchestration code.
export const POI_CATEGORIES = [
  { key: "ore", label: "Ores & Metals", group: "Spice & Resources" },
  { key: "scrap", label: "Scrap & Wrecks", group: "Spice & Resources" },
  { key: "flora", label: "Plants & Fibers", group: "Spice & Resources" },
  { key: "poi", label: "POI's", group: "World" },
  { key: "house_representative", label: "House Representative", group: "World" },
  { key: "trainer", label: "Trainer", group: "World" },
  { key: "fortress", label: "Fortress", group: "World" },
  { key: "hazard", label: "Hazard Zones", group: "World" },
  { key: "enemy", label: "Enemy Camp/Outpost", group: "World" }
];

// Known game marker identifiers keep the layer controls stable even before a
// player has rediscovered a resource in the current Coriolis cycle. Unknown
// future identifiers are still appended dynamically from dune.markers.
export const LIVE_MAP_KNOWN_SUBTYPES = Object.freeze({
  ore: Object.freeze([
    "AzuriteOre", "AzuritePickup",
    "BasaltOre", "BasaltPickup",
    "BauxiteOre", "BauxitePickup",
    "DolomiteRock", "DolomitePickup",
    "ErythriteOre", "ErythritePickup",
    "JasmiumOre", "JasmiumPickup",
    "MagnetiteOre", "MagnetitePickup",
    "RhyoliteOre", "RhyolitePickup",
    "StravidiumOre", "StravidiumPickup",
    "TitaniumOre", "TitaniumPickup"
  ])
});

const RESOURCE_DISPLAY_NAMES = Object.freeze({
  Azurite: "Copper",
  Basalt: "Basalt",
  Bauxite: "Aluminium",
  Dolomite: "Carbon",
  Erythrite: "Erythrite",
  Jasmium: "Jasmium",
  Magnetite: "Iron",
  Rhyolite: "Granite",
  Stravidium: "Stravidium",
  Titanium: "Titanium",
  // Polar Sink (1.6.0) resource nodes carry no Ore/Pickup/Rock suffix.
  GlacialIce: "Glacial Ice",
  SalvagedPlastic: "Salvaged Plastic",
  IrradiatedParts: "Irradiated Parts"
});

const POI_DISPLAY_NAMES = Object.freeze({
  ExplorationPointOfInterest: "Exploration Point of Interest",
  HeatSource: "Heat Source"
});

export function liveMapSubtypeLabel(category, subtype) {
  const raw = String(subtype || "");
  if (category === "poi" && Object.hasOwn(POI_DISPLAY_NAMES, raw)) return POI_DISPLAY_NAMES[raw];
  if (category !== "ore") return raw;
  const material = raw.replace(/(Ore|Pickup|Rock)$/, "");
  return RESOURCE_DISPLAY_NAMES[material] || material || raw;
}

export const LIVE_MAP_SUBTYPE_LABELS = Object.freeze(Object.fromEntries(
  Object.entries(LIVE_MAP_KNOWN_SUBTYPES).map(([category, subtypes]) => [
    category,
    Object.freeze(Object.fromEntries(subtypes.map((subtype) => [subtype, liveMapSubtypeLabel(category, subtype)])))
  ])
));

const POLAR_SINK_MAP = "PolarCap_1";
// Same place, for a marker the server also reports. No two file markers of one
// type are this close (heat sources come nearest, 192 uu).
const SAME_PLACE_UU = 90;

// dune.markers names only a marker's type. Where the server reports one of the
// file's locations, its own row stays and gains the location's name; the rest
// are added, so the map is complete before and after the server fills its atlas.
export function withPolarSinkMarkers(payload, map, yields = null) {
  if (map !== POLAR_SINK_MAP) return payload;
  const rows = [...payload.rows];
  const capabilities = { ...payload.capabilities };
  const matched = new Set();
  POLAR_SINK_MARKERS.forEach(([subtype, name, x, y, z], index) => {
    const type = subtype.startsWith("Enemy") ? "enemy" : "poi";
    capabilities[type] = true;
    const yieldGroup = poiYieldGroup(yields, map, subtype, `${subtype}|${x},${y}`);
    const yieldField = yieldGroup ? { yieldGroup } : {};
    const found = payload.rows.findIndex((row, rowIndex) => row.subtype === subtype && !matched.has(rowIndex)
      && Math.hypot(Number(row.x) - x, Number(row.y) - y) <= SAME_PLACE_UU
      && Math.abs(Number(row.z) - z) <= SAME_PLACE_UU);
    if (found >= 0) {
      matched.add(found);
      rows[found] = { ...rows[found], name, subtypeLabel: name, ...yieldField };
    } else {
      rows.push({ id: `polar-sink-${index}`, type, name, subtype, subtypeLabel: name, map, x, y, z, ...yieldField });
    }
  });
  return { ...payload, capabilities, rows };
}

// Polar Sink locations, then each row's yield group and the group lists the
// hover overlay shows (none when the data file is missing: no repoRoot).
function finishPoi(payload, map, repoRoot) {
  const yields = loadPoiYields(repoRoot);
  const withPolar = withPolarSinkMarkers(payload, map, yields);
  if (!yields) return withPolar;
  const rows = withPolar.rows.map((row) => {
    if (row.yieldGroup || map === POLAR_SINK_MAP) return row;
    const yieldGroup = poiYieldGroup(yields, map, row.subtype);
    return yieldGroup ? { ...row, yieldGroup } : row;
  });
  return { ...withPolar, rows, poiYields: poiYieldGroups(repoRoot, yields, rows) };
}

export async function liveMapPoi(db, map = "", { fetchCategory = liveMapPoiMarkers, repoRoot = "" } = {}) {
  if (fetchCategory === liveMapPoiMarkers) {
    try {
      const combined = await liveMapPoiAllMarkers(db, map);
      const capabilities = {};
      const rows = [];
      for (const { key } of POI_CATEGORIES) {
        capabilities[key] = Boolean(combined.capabilities?.[key]);
        for (const row of combined.byCategory?.[key] || []) {
          rows.push(withLiveMapSector({
            id: row.id,
            type: key,
            name: row.marker_type,
            subtype: row.marker_type,
            subtypeLabel: liveMapSubtypeLabel(key, row.marker_type),
            map: row.map,
            x: row.x,
            y: row.y,
            z: row.z
          }));
        }
      }
      const payload = { capabilities, knownSubtypes: LIVE_MAP_KNOWN_SUBTYPES, subtypeLabels: LIVE_MAP_SUBTYPE_LABELS, rows };
      return finishPoi(payload, map, repoRoot);
    } catch {
      const capabilities = Object.fromEntries(POI_CATEGORIES.map(({ key }) => [key, false]));
      return finishPoi({ capabilities, knownSubtypes: LIVE_MAP_KNOWN_SUBTYPES, subtypeLabels: LIVE_MAP_SUBTYPE_LABELS, rows: [] }, map, repoRoot);
    }
  }

  const results = await Promise.all(POI_CATEGORIES.map(({ key }) =>
    fetchCategory(db, map, key).catch(() => ({ capabilities: { [key]: false }, rows: [] }))));
  const capabilities = {};
  const rows = [];
  results.forEach((result, index) => {
    const key = POI_CATEGORIES[index].key;
    capabilities[key] = Boolean(result.capabilities?.[key]);
    for (const row of result.rows || []) {
      rows.push(withLiveMapSector({
        id: row.id,
        type: key,
        name: row.marker_type,
        subtype: row.marker_type,
        subtypeLabel: liveMapSubtypeLabel(key, row.marker_type),
        map: row.map,
        x: row.x,
        y: row.y,
        z: row.z
      }));
    }
  });
  return finishPoi({ capabilities, knownSubtypes: LIVE_MAP_KNOWN_SUBTYPES, subtypeLabels: LIVE_MAP_SUBTYPE_LABELS, rows }, map, repoRoot);
}
