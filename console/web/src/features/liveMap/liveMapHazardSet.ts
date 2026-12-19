import type { LiveMapConfig } from "../../api/liveMap";
import haggaBasin from "./hazards/hagga-basin.json";

export type HazardKind = "quicksand" | "drumsand" | "radiation-low" | "radiation-high";
type HazardArea = { kind: string; circles: number[][]; boxes: number[][] };

/** Hazard areas as the game's own map draws them, by map key. */
const HAZARD_SETS: Record<string, HazardArea[]> = { HaggaBasin: haggaBasin.hazards };

/** The Hazard Zones sub-type (a dune.markers marker_type) each kind is toggled with. */
export const HAZARD_SUBTYPE: Record<HazardKind, string> = {
  quicksand: "Hazard_Quicksand",
  drumsand: "Hazard_Drumsand",
  "radiation-low": "Hazard_Radiation",
  "radiation-high": "Hazard_Radiation"
};

/** Bottom to top: the large radiation areas first, quicksand last. */
export const HAZARD_KINDS: HazardKind[] = ["radiation-low", "radiation-high", "drumsand", "quicksand"];

export type HazardShape =
  // An ellipse only where a map's pixels are not square in world units.
  | { type: "circle"; cx: number; cy: number; rx: number; ry: number }
  // A box as its four corners: drawn with no transform, so the stripe pattern stays level.
  | { type: "box"; points: [number, number][]; cx: number; cy: number };

/** Areas per Hazard Zones sub-type, for the legend: on a map with areas they are what is drawn, not the markers. */
export function hazardAreaCounts(mapKey: string | undefined): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const area of (mapKey && HAZARD_SETS[mapKey]) || []) {
    const subtype = HAZARD_SUBTYPE[area.kind as HazardKind];
    if (subtype) counts[subtype] = (counts[subtype] || 0) + 1;
  }
  return counts;
}

/** The legend swatch class for a Hazard Zones sub-type: radiation's two kinds share one. */
export function hazardSwatchKind(subtype: string): string | null {
  const kind = (Object.keys(HAZARD_SUBTYPE) as HazardKind[]).find((k) => HAZARD_SUBTYPE[k] === subtype);
  return kind ? kind.replace(/-(low|high)$/, "") : null;
}

export function hasLiveMapHazards(mapKey: string | undefined): boolean {
  return Boolean(mapKey && HAZARD_SETS[mapKey]);
}

/** Each kind's shapes in map pixels. A kind is drawn as the union of its shapes. */
export function hazardShapesFor(config: LiveMapConfig): Record<HazardKind, HazardShape[]> {
  const shapes: Record<HazardKind, HazardShape[]> = { quicksand: [], drumsand: [], "radiation-low": [], "radiation-high": [] };
  const areas = HAZARD_SETS[config.key];
  if (!areas) return shapes;
  const sx = config.width / (config.maxX - config.minX);
  const sy = config.height / (config.maxY - config.minY);
  const px = (x: number) => (x - config.minX) * sx;
  const py = (y: number) => (config.flipY ? config.maxY - y : y - config.minY) * sy;
  for (const area of areas) {
    const list = shapes[area.kind as HazardKind];
    if (!list) continue;
    for (const [x, y, r] of area.circles) list.push({ type: "circle", cx: px(x), cy: py(y), rx: r * sx, ry: r * sy });
    // Yaw turns a box's own X toward world +Y.
    for (const [x, y, w, h, yaw] of area.boxes) {
      const a = (yaw * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
      const points = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([u, v]): [number, number] => {
        const lx = (u * w) / 2, ly = (v * h) / 2;
        return [px(x + lx * cos - ly * sin), py(y + lx * sin + ly * cos)];
      });
      list.push({ type: "box", points, cx: px(x), cy: py(y) });
    }
  }
  return shapes;
}
