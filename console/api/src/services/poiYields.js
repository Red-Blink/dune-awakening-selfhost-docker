import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { itemImagePath, resolveCatalogItem } from "../adminCatalog.js";

// What a map point of interest yields, from the 1.6.0 fullscreen map tooltip
// data (runtime/data/map-poi-yields.json): an id-and-name-only extract, with
// every item id tied to the item catalog by test. A marker gets a group in two
// ways: by its marker kind (Cave, EcoLab, Shipwreck, TradingPost -- the game's
// own default tag per kind, on every map except the Polar Sink), or, on the
// Polar Sink where one kind covers different places, by the exact place.
const POLAR_SINK_MAP = "PolarCap_1";
const cache = new Map();

export function loadPoiYields(repoRoot) {
  if (!repoRoot) return null;
  if (cache.has(repoRoot)) return cache.get(repoRoot);
  let data = null;
  try {
    data = JSON.parse(readFileSync(resolve(repoRoot, "runtime/data/map-poi-yields.json"), "utf8"));
  } catch {
    data = null;
  }
  cache.set(repoRoot, data);
  return data;
}

// The group a marker belongs to, or "" when the game's data gives it none.
export function poiYieldGroup(yields, map, subtype, polarPlace) {
  if (!yields) return "";
  if (map === POLAR_SINK_MAP) return (polarPlace && yields.polarSink?.[polarPlace]) || "";
  return yields.markerTypes?.[String(subtype || "").toLowerCase()] || "";
}

// The yield lists for the groups the rows use. Names come from the item
// catalog; an entry with no id (a service such as Vendor) keeps its own name.
export function poiYieldGroups(repoRoot, yields, rows) {
  const used = new Set(rows.map((row) => row.yieldGroup).filter(Boolean));
  const groups = {};
  for (const key of used) {
    const entries = yields?.groups?.[key];
    if (!entries) continue;
    groups[key] = entries.map((entry) => {
      if (!entry.id) return { name: entry.name };
      const item = resolveCatalogItem(repoRoot, { itemId: entry.id });
      const image = itemImagePath(repoRoot, entry.id);
      return { id: entry.id, name: item.name || entry.name, ...(image.endsWith("/image-unavailable.png") ? {} : { image }) };
    });
  }
  return groups;
}
