import type { LiveMapMemoryRow } from "../../api/maps";
import { friendlyMapName } from "./mapNames";

// Grouping, run-mode tones and filters for the Maps overview table. Kept out of
// MapsPanel.tsx so the rules are testable without rendering the panel.

export type MapGroupKey = "core" | "worlds" | "hubs" | "dungeons" | "story" | "dlc" | "ecolab" | "overland" | "events";
export type MapModeTone = "active" | "dynamic" | "overmap" | "disabled";
export type MapModeFilter = "all" | "always-on" | "dynamic" | "overmap-active" | "disabled";
export type MapModeValue = "always-on" | "dynamic" | "overmap-active" | "disabled";

export const MAP_GROUPS: { key: MapGroupKey; title: string; hint: string }[] = [
  { key: "core", title: "Core World", hint: "Required for login and travel" },
  { key: "worlds", title: "Large Worlds", hint: "Deep Desert and Polar Sink" },
  { key: "hubs", title: "Social Hubs", hint: "Cities players gather in" },
  { key: "dungeons", title: "Dungeons", hint: "Instanced, start on demand" },
  { key: "story", title: "Story", hint: "Story missions and private rooms" },
  { key: "dlc", title: "DLC", hint: "Expansion story maps" },
  { key: "ecolab", title: "Ecolabs", hint: "Research labs" },
  { key: "overland", title: "Overland Sites", hint: "Wrecks, caverns and passes" },
  { key: "events", title: "Events", hint: "Seasonal maps" }
];

// Groups shown open on first visit; the rest start collapsed to keep the
// page short on servers with dozens of dynamic maps.
export const DEFAULT_OPEN_MAP_GROUPS: MapGroupKey[] = ["core", "worlds", "hubs"];

export function mapGroupKey(mapId: string): MapGroupKey {
  const id = String(mapId || "").trim();
  if (/^(Survival_\d+|Overmap)$/i.test(id)) return "core";
  if (/^(DeepDesert_|PolarCap_)/i.test(id)) return "worlds";
  if (/^SH_/i.test(id)) return "hubs";
  if (/^DLC_/i.test(id)) return "dlc";
  if (/(Halloween|_Event_)/i.test(id)) return "events";
  if (/^CB_Dungeon_/i.test(id) || /^FacilityDungeon$/i.test(id)) return "dungeons";
  if (/^CB_Ecolab_Bronze/i.test(id)) return "ecolab";
  if (/^CB_Overland_/i.test(id)) return "overland";
  return "story";
}

export const MAP_MODE_OPTIONS: { value: MapModeValue; label: string; tone: MapModeTone; summary: string; detail: string }[] = [
  { value: "always-on", tone: "active", label: "Always On", summary: "Kept Running", detail: "The map remains online all the time, even when no players are currently using it." },
  { value: "dynamic", tone: "dynamic", label: "Dynamic", summary: "Starts On Demand", detail: "The map starts when players travel to it, then shuts down after it becomes idle." },
  { value: "overmap-active", tone: "overmap", label: "Overmap Active", summary: "Follows Overmap Players", detail: "The map starts while players are online in Overmap. When Overmap is empty, it waits 5 minutes before shutting down if no one is using it." },
  { value: "disabled", tone: "disabled", label: "Disabled", summary: "Blocked From Deployment", detail: "The map stays offline and will not auto-start, even if travel demand appears in-world." }
];

export function mapModeValue(mode: unknown): MapModeValue {
  const normalized = String(mode || "").toLowerCase();
  if (/core|always/.test(normalized)) return "always-on";
  if (/overmap/.test(normalized)) return "overmap-active";
  if (/disabled/.test(normalized)) return "disabled";
  return "dynamic";
}

export function mapModeOption(value: MapModeValue) {
  return MAP_MODE_OPTIONS.find((option) => option.value === value) || MAP_MODE_OPTIONS[1];
}

export function mapModeLabel(value: MapModeValue) {
  return mapModeOption(value).label;
}

// The dot before a map's name. Core maps and Sietches always run, so they
// share the Always On colour; partitions shown under a map follow its mode.
export function mapModeTone(mode: unknown): MapModeTone {
  const normalized = String(mode || "").toLowerCase();
  if (/core|always|sietch/.test(normalized)) return "active";
  if (/overmap/.test(normalized)) return "overmap";
  if (/disabled/.test(normalized)) return "disabled";
  return "dynamic";
}

export function isCoreMapId(mapId: string) {
  return mapGroupKey(mapId) === "core";
}

// Core maps (Survival_1, Overmap) and Sietches always run; their mode is fixed.
export function mapModeEditable(mode: unknown, mapId = "") {
  return !/core|sietch/i.test(String(mode || "")) && !(mapId && isCoreMapId(mapId));
}

export function mapMatchesModeFilter(mode: unknown, filter: MapModeFilter) {
  return filter === "all" || mapModeValue(mode) === filter;
}

// childNames: the map's Sietch and partition names, so a search for one
// keeps its map row (and the child rows under it) visible.
export function mapMatchesQuery(mapId: string, query: string, childNames: string[] = []) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return true;
  return [mapId, friendlyMapName(mapId), ...childNames].some((name) => String(name || "").toLowerCase().includes(needle));
}

export function groupMapRows<T extends Record<string, unknown>>(rows: T[]) {
  const byGroup = new Map<MapGroupKey, T[]>();
  for (const row of rows) {
    const key = mapGroupKey(String(row.map || ""));
    byGroup.set(key, [...(byGroup.get(key) || []), row]);
  }
  return MAP_GROUPS.flatMap((group) => byGroup.has(group.key) ? [{ ...group, rows: byGroup.get(group.key) as T[] }] : []);
}

export function countMapModes(rows: Record<string, unknown>[]) {
  const counts: Record<MapModeFilter, number> = { all: rows.length, "always-on": 0, dynamic: 0, "overmap-active": 0, disabled: 0 };
  for (const row of rows) counts[mapModeValue(row.mode)] += 1;
  return counts;
}

// Totals over live memory samples; each sample is one running server container.
export function liveMemoryTotals(liveMemory: LiveMapMemoryRow[]) {
  let usedBytes = 0;
  let limitBytes = 0;
  let instances = 0;
  for (const row of liveMemory) {
    instances += 1;
    usedBytes += Number(row.usedBytes) || 0;
    limitBytes += Number(row.limitBytes) || 0;
  }
  return { usedBytes, limitBytes, instances };
}

export function memoryTone(percent: number) {
  if (percent >= 85) return "high";
  if (percent < 50) return "low";
  return "medium";
}
