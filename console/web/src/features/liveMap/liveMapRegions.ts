import type { LiveMapConfig } from "../../api/liveMap";
import { worldToLiveMapPoint } from "./liveMapGeometry";

export type LiveMapRegionShape = { name: string; points: string; px: number; py: number };

/** The map's regions in map pixels, ready for an SVG polygon and its label. */
export function regionShapesFor(config: LiveMapConfig): LiveMapRegionShape[] {
  return (config.regions || []).flatMap((region) => {
    const label = worldToLiveMapPoint({ x: region.label[0], y: region.label[1] }, config);
    const points = region.points.map(([x, y]) => worldToLiveMapPoint({ x, y }, config));
    if (!label || points.length < 3 || points.some((point) => !point)) return [];
    return [{
      name: region.name,
      points: points.map((point) => `${Math.round(point!.px)},${Math.round(point!.py)}`).join(" "),
      px: Math.round(label.px),
      py: Math.round(label.py)
    }];
  });
}
