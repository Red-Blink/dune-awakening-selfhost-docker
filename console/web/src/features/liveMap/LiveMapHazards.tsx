import { useId, useMemo } from "react";
import type { LiveMapConfig } from "../../api/liveMap";
import { HAZARD_KINDS, hazardShapesFor, type HazardKind, type HazardShape } from "./liveMapHazardSet";

function drawShapes(shapes: HazardShape[], kind: string) {
  return shapes.map((shape, index) => shape.type === "circle"
    ? <ellipse key={`${kind}-${index}`} cx={shape.cx} cy={shape.cy} rx={shape.rx} ry={shape.ry} />
    : <polygon key={`${kind}-${index}`} points={shape.points.map((point) => point.join(",")).join(" ")} />);
}

/**
 * Hazard areas in the style of the game's map legend: quicksand striped, drumsand
 * filled with a dotted edge, radiation tinted with a dashed edge. Each kind is the
 * union of overlapping circles and boxes, so its fill sits in one group (an even
 * tint where shapes overlap) and its edge is masked to the outside of the union.
 * Line widths and stripe spacing are divided by zoom to stay constant on screen.
 */
export function LiveMapHazards({ config, zoom, kinds }: { config: LiveMapConfig; zoom: number; kinds: ReadonlySet<HazardKind> }) {
  const id = useId().replace(/:/g, "");
  // Keyed on the geometry, not the object: every poll delivers a new config, and
  // rebuilding some 3,400 SVG elements every five seconds is wasted work.
  const { key, width, height, minX, maxX, minY, maxY, flipY } = config;
  const shapes = useMemo(() => hazardShapesFor({ key, width, height, minX, maxX, minY, maxY, flipY } as LiveMapConfig), [key, width, height, minX, maxX, minY, maxY, flipY]);
  const drawn = useMemo(() => Object.fromEntries(HAZARD_KINDS.map((kind) => [kind, drawShapes(shapes[kind], kind)])) as Record<HazardKind, React.ReactNode[]>, [shapes]);
  const px = 1 / Math.max(zoom, 0.01);
  const shown = HAZARD_KINDS.filter((kind) => kinds.has(kind) && shapes[kind].length > 0);
  if (shown.length === 0) return null;
  return <svg className="live-map-hazards" viewBox={`0 0 ${config.width} ${config.height}`} width={Math.floor(config.width * zoom)} height={Math.floor(config.height * zoom)} aria-hidden="true">
    <defs>
      <pattern id={`${id}-stripes`} patternUnits="userSpaceOnUse" width={8 * px} height={8 * px} patternTransform="rotate(45)">
        <rect className="stripe" width={2 * px} height={8 * px} />
      </pattern>
      {shown.map((kind) => <mask key={kind} id={`${id}-${kind}-outside`} maskUnits="userSpaceOnUse" x={0} y={0} width={config.width} height={config.height}>
        <rect width={config.width} height={config.height} fill="white" />
        <g fill="black">{drawn[kind]}</g>
      </mask>)}
    </defs>
    {shown.map((kind) => <g key={kind} className={`hazard-${kind}`} data-kind={kind}>
      <g className="fill">{drawn[kind]}</g>
      {kind === "quicksand" && <g className="stripes" fill={`url(#${id}-stripes)`}>{drawn[kind]}</g>}
      {/* Twice the width, masked to the outside half, so only the union's edge shows. */}
      <g className="edge" mask={`url(#${id}-${kind}-outside)`} strokeWidth={(kind === "drumsand" ? 6 : 3.2) * px}
        strokeDasharray={kind === "drumsand" ? `0 ${9 * px}` : kind.startsWith("radiation") ? `${10 * px} ${6 * px}` : undefined}>
        {drawn[kind]}
      </g>
    </g>)}
  </svg>;
}
