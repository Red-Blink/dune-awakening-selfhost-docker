import { useEffect, useRef } from "react";
import { titleCase } from "../../lib/display";

// Categories that expand into individual sub-types (e.g. Ores & Metals ->
// RhyoliteOre/AzuriteOre/...; Active Spice Fields -> Small/Medium/Large).
// Sub-type lists combine the backend's supported-type registry with values
// discovered in the loaded markers. This keeps known resources visible at a
// zero count while still admitting new game-added marker types automatically.
export const EXPANDABLE_KEYS = new Set(["spice", "spice_active", "ore", "scrap", "flora", "poi", "house_representative", "trainer", "fortress", "hazard", "enemy", "vehicle"]);

// Optional third tier within an expanded category's sublist -- a function
// from subtype name to { group, label } (label is what renders instead of
// the raw subtype -- e.g. stripping a group's own name back off so it
// isn't repeated). Returning null leaves that subtype rendered flat,
// alongside the parent category's other ungrouped items -- "ore" groups
// every subtype (all Ore/Pickup). A resolver can also return
// `group: null` to supply a stripped label WITHOUT introducing a subgroup
// nesting tier -- e.g. "fortress" strips the "Fortress" suffix but still
// renders Atreides/Harkonnen as flat siblings, not nested one level deeper.
export const SUBGROUP_RESOLVERS: Record<string, (subtype: string) => { group: string | null; label: string } | null> = {
  ore: (subtype) => ({ group: subtype.endsWith("Pickup") ? "Pickup" : "Ore", label: subtype.replace(/(Ore|Pickup|Rock)$/, "") || subtype }),
  scrap: (subtype) => {
    if (subtype.endsWith("Wreckage")) return { group: "Wreckage", label: subtype.slice(0, -"Wreckage".length) || subtype };
    if (subtype.endsWith("Part")) return { group: "Part", label: subtype.slice(0, -"Part".length) || subtype };
    return null;
  },
  house_representative: (subtype) => ({ group: null, label: subtype.startsWith("HouseRepresentative") ? subtype.slice("HouseRepresentative".length) : subtype }),
  trainer: (subtype) => ({ group: null, label: subtype.startsWith("Trainer") ? subtype.slice("Trainer".length) : subtype }),
  fortress: (subtype) => ({ group: null, label: subtype.endsWith("Fortress") ? subtype.slice(0, -"Fortress".length) : subtype }),
  // Light/Medium/Transport/Assault/bare Ornithopter all share one icon (no
  // per-variant art), so they cluster under one "Ornithopter" group the
  // same way the icon-less Ore/Pickup split does -- everything else
  // (Sandbike, Buggy, SandCrawler, TreadWheel, ContainerVehicle, Tank,
  // Other) stays flat since each already has (or deliberately lacks) its
  // own distinct icon.
  vehicle: (subtype) => (subtype.endsWith("Ornithopter") ? { group: "Ornithopter", label: subtype.replace(/Ornithopter$/, "") || "Ornithopter" } : null)
};
export const SUBGROUP_ORDER = ["Ore", "Pickup", "Wreckage", "Part"];

// Maps whose servers run the crashing-ship encounter.
export const WRECK_MAPS = new Set(["HaggaBasin", "DeepDesert"]);

type LegendItem =
  | { header: string }
  | { key: string };

// Static layout for the Layers legend: existing live-actor types stay
// ungrouped at top, then themed clusters matching the naming/grouping of
// https://lafamilia-gaming.eu/livemap.
export const LEGEND_LAYOUT: LegendItem[] = [
  { key: "player" }, { key: "vehicle" }, { key: "base" }, { key: "storage" },
  { header: "Spice & Resources" },
  { key: "spice" }, { key: "spice_active" }, { key: "flour_sand" }, { key: "shipwreck_active" },
  { key: "ore" }, { key: "scrap" }, { key: "flora" },
  { header: "World" },
  { key: "poi" }, { key: "house_representative" }, { key: "trainer" }, { key: "fortress" }, { key: "hazard" }, { key: "enemy" }
];

// HTML checkboxes have no declarative `indeterminate` prop -- it has to be
// set imperatively on the DOM node.
export function IndeterminateCheckbox({ checked, indeterminate, onChange, label }: { label?: string; checked: boolean; indeterminate: boolean; onChange: () => void }) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={checked} onChange={onChange} />;
}

export function spaceWords(text: string) {
  return text.replaceAll("_", " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim();
}

export function friendlyMarkerType(type: string) {
  return {
    player: "Player",
    vehicle: "Vehicle",
    base: "Base",
    storage: "Storage",
    service: "Service",
    spice: "Possible Spice Locations",
    spice_active: "Active Spice Fields",
    flour_sand: "Flour Sand",
    shipwreck_active: "Active Shipwrecks",
    ore: "Ores & Metals",
    scrap: "Scrap & Wrecks",
    flora: "Plants & Fibers",
    poi: "POI's",
    house_representative: "House Representative",
    trainer: "Trainer",
    fortress: "Fortress",
    hazard: "Hazard Zones",
    enemy: "Enemy Camp/Outpost"
  }[type.toLowerCase()] || titleCase(type.replaceAll("_", " "));
}

export function subtypeGroups(key: string, subtypes: string[]) {
  const resolveSubgroup = SUBGROUP_RESOLVERS[key];
  const ungrouped: { subtype: string; label: string }[] = [];
  const subtypesByGroup = new Map<string, { subtype: string; label: string }[]>();
  for (const subtype of subtypes) {
    const resolved = resolveSubgroup?.(subtype);
    if (!resolved || !resolved.group) { ungrouped.push({ subtype, label: resolved?.label ?? subtype }); continue; }
    if (!subtypesByGroup.has(resolved.group)) subtypesByGroup.set(resolved.group, []);
    subtypesByGroup.get(resolved.group)!.push({ subtype, label: resolved.label });
  }
  const groupNames = [...subtypesByGroup.keys()].sort((a, b) => {
    const orderA = SUBGROUP_ORDER.indexOf(a);
    const orderB = SUBGROUP_ORDER.indexOf(b);
    if (orderA === -1 && orderB === -1) return a.localeCompare(b);
    if (orderA === -1) return 1;
    if (orderB === -1) return -1;
    return orderA - orderB;
  });
  return { ungrouped, subtypesByGroup, groupNames };
}
