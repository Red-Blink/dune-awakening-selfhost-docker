import type { liveMapApi } from "../../api/liveMap";
import { EXPANDABLE_KEYS } from "./liveMapLayers";

export const GLOBAL_SCOPE = "all";
export type LayerFlags = Record<string, boolean>;
export type LayerSubtypes = Record<string, LayerFlags>;
export type LayerPreset = { filters: LayerFlags; subtypes: LayerSubtypes };
export type LayerCatalog = { names: Record<string, string[]>; labels: Record<string, Record<string, string>>; capabilities: Record<string, unknown> };

const DEFAULT_LAYER_FILTERS: Record<string, boolean> = {
  player: true, player_online: true, player_offline: true, vehicle: true, base: true, storage: false,
  spice: true, spice_active: true, flour_sand: true, shipwreck_active: true, ore: false, scrap: false, flora: false,
  poi: true, house_representative: true, trainer: true, fortress: false, hazard: false, enemy: false
};

export function builtInPreset(): LayerPreset {
  return { filters: { ...DEFAULT_LAYER_FILTERS }, subtypes: {} };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function flags(value: unknown): LayerFlags {
  return isObject(value) ? Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === "boolean")) as LayerFlags : {};
}

function subtypeFlags(value: unknown): LayerSubtypes {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, group]) => [key, flags(group)] as const)
    .filter(([key, group]) => EXPANDABLE_KEYS.has(key) && Object.keys(group).length));
}

function read(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

const STORAGE_KEY = "duneLiveMapLayerPresets";
export type LayerPresets = Record<string, LayerPreset>;

export function loadPresets(): LayerPresets {
  // Previous versions saved two global preferences. Leave these intact
  // and use them for browsers that haven't saved a preset yet.
  const presets: LayerPresets = { [GLOBAL_SCOPE]: {
    filters: { ...DEFAULT_LAYER_FILTERS, ...flags(read("duneLiveMapDefaultLayers")) },
    subtypes: subtypeFlags(read("duneLiveMapDefaultSubtypeLayers"))
  } };
  const stored = read(STORAGE_KEY);
  if (isObject(stored)) {
    for (const [scope, raw] of Object.entries(stored)) {
      if (!isObject(raw) || !isObject(raw.filters) || !isObject(raw.subtypes) || Object.prototype.hasOwnProperty.call(Object.prototype, scope)) continue;
      const filters = flags(raw.filters);
      if (!Object.keys(DEFAULT_LAYER_FILTERS).some(key => Object.prototype.hasOwnProperty.call(filters, key))) continue;
      presets[scope] = { filters: { ...DEFAULT_LAYER_FILTERS, ...filters }, subtypes: subtypeFlags(raw.subtypes) };
    }
  }
  return presets;
}

export type PresetEdits = Record<string, LayerPreset | null>;

// One localStorage write commits all edited scopes or none of them. Merge
// against fresh data so a save in another tab for a different map survives.
export function savePresets(edits: PresetEdits): LayerPresets | null {
  const next = loadPresets();
  for (const [key, value] of Object.entries(edits)) {
    if (value) next[key] = value;
    else if (key !== GLOBAL_SCOPE) delete next[key];
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

export function toggleLayers(preset: LayerPreset, keys: string[], selected: boolean): LayerPreset {
  const filters = { ...preset.filters };
  const subtypes = { ...preset.subtypes };
  for (const key of keys) {
    filters[key] = selected;
    if (key === "player") filters.player_online = filters.player_offline = selected;
    // A category-wide toggle also applies to types discovered in a later poll.
    delete subtypes[key];
  }
  return { filters, subtypes };
}

export function toggleTypes(preset: LayerPreset, key: string, choices: LayerFlags, types: string[], selected: boolean): LayerPreset {
  const changed = { ...choices };
  for (const type of types) changed[type] = selected;
  const filters = { ...preset.filters, [key]: Object.values(changed).some(Boolean) };
  if (key === "player") {
    for (const [status, value] of Object.entries(changed)) filters["player_" + status] = value;
    return { ...preset, filters };
  }
  return { filters, subtypes: { ...preset.subtypes, [key]: { ...preset.subtypes[key], ...changed } } };
}

type MarkerResult = Awaited<ReturnType<typeof liveMapApi.markers>>;

export function layerCatalog(result: MarkerResult, previous?: LayerCatalog): LayerCatalog {
  const names = { ...previous?.names };
  const additions = new Map<string, Set<string>>();
  function add(key: string, value: string) {
    if (!EXPANDABLE_KEYS.has(key) || !value) return;
    if (!additions.has(key)) additions.set(key, new Set(names[key]));
    additions.get(key)!.add(value);
  }
  for (const [key, types] of Object.entries(result.knownSubtypes || {})) for (const type of types) add(key, type);
  for (const row of result.rows || []) if (row.subtype) add(row.type, row.subtype);
  for (const [key, types] of additions) names[key] = [...types].sort();
  return { names, labels: { ...previous?.labels, ...result.subtypeLabels }, capabilities: { ...previous?.capabilities, ...result.capabilities } };
}

// Discovering a new type must respect the parent toggle, including temporary
// changes. Only catalogued names belong in the live legend for this map.
export function visibleSubtypes(preset: LayerPreset, names: LayerCatalog["names"]): LayerSubtypes {
  return Object.fromEntries(Object.entries(names).map(([key, types]) => [
    key, Object.fromEntries(types.map(type => [type, preset.filters[key] !== false && (preset.subtypes[key]?.[type] ?? true)]))
  ]));
}
