import type { ReactNode } from "react";

// World pictures of the floating frame. Hagga Basin, the Deep Desert and Polar Sink have a map
// picture; the other three are drawn in the theme's own colors. Other maps stay a plain row.
const PHOTOS: Record<string, { src: string; position: string }> = {
  survival_1: { src: "/images/maps/cards/hagga-basin.webp", position: "60% 52%" },
  deepdesert_1: { src: "/images/maps/cards/deep-desert.webp", position: "50% 96%" },
  polarcap_1: { src: "/images/maps/cards/polar-sink.webp", position: "75% 78%" }
};

// One wavy contour line around a point.
function contour(cx: number, cy: number, radius: number, seed: number) {
  const points = Array.from({ length: 24 }, (_, index) => {
    const angle = index / 24 * Math.PI * 2;
    const reach = radius * (1 + .13 * Math.sin(angle * 3 + seed) + .08 * Math.sin(angle * 5 + seed * 2));
    return `${(cx + Math.cos(angle) * reach * 1.5).toFixed(1)} ${(cy + Math.sin(angle) * reach).toFixed(1)}`;
  });
  return `M${points.join("L")}Z`;
}
const tower = (x: number, width: number, top: number, lean: number) => `M${x} 200L${x + lean} ${top}H${x + width - lean}L${x + width} 200Z`;

const DRAWN: Record<string, ReactNode> = {
  overmap: <>
    <rect width="400" height="200" className="sand-1" />
    <g className="contours">{([[90, 70, 1], [285, 130, 4], [330, 20, 2]] as const).flatMap(([x, y, seed]) => [14, 26, 39, 53, 68].map((radius, index) => <path key={`${x}-${radius}`} opacity={.55 - index * .09} d={contour(x, y, radius, seed + index * .25)} />))}</g>
    <g className="routes"><path d="M90 70Q180 30 285 130" /><path d="M285 130Q350 100 330 24" /><path d="M90 70Q60 140 150 176" /></g>
    <g className="stops"><circle cx="90" cy="70" r="5" /><circle cx="285" cy="130" r="5" /><circle cx="330" cy="24" r="4" /><circle cx="150" cy="176" r="4" /></g>
  </>,
  sh_arrakeen: <>
    <rect width="400" height="200" className="sand-4" /><circle cx="292" cy="62" r="26" className="sun" />
    <path className="sand-3" d="M0 200V118Q60 96 120 112T250 104T400 120V200Z" />
    <path className="sand-2" d={tower(18, 70, 104, 9) + tower(96, 44, 84, 7) + tower(150, 92, 66, 16) + tower(254, 50, 92, 7) + tower(312, 76, 108, 10)} />
    <path className="sand-1" d={`M176 66Q196 34 216 66Z${tower(0, 58, 142, 6)}${tower(66, 58, 128, 7)}${tower(210, 66, 122, 8)}${tower(286, 48, 138, 5)}${tower(342, 60, 130, 7)}`} />
    <path className="windows" d="M176 104H222M180 118H218M80 146H112M224 142H262M352 150H392M14 158H44" />
  </>,
  sh_harkovillage: <>
    <rect width="400" height="200" className="sand-2" />
    <path className="smoke" d="M58 74Q90 40 140 54T230 34T330 44T400 20V0H40Q30 40 58 74Z" />
    <path className="sand-1" d="M20 200V96H52V200ZM70 200V58H88V200ZM96 200V76H112V200ZM150 200V88H236V200ZM262 200V48H282V200ZM290 200V66H306V200ZM330 200V100H392V200Z" />
    <path className="night" d="M0 200V134H34V120H62V200ZM62 200V146L84 126L106 146L128 126L150 146V200ZM166 200V112H200V130H222V200ZM222 200V150H300V126H326V200ZM326 200V140L360 118L400 140V200Z" />
    <path className="windows" d="M74 170H142M176 146H214M236 172H292M336 164H390M10 160H50" />
  </>
};

export function WorldArt({ mapId }: { mapId: string }) {
  const key = mapId.toLowerCase();
  if (Object.hasOwn(PHOTOS, key)) return <span className="sp-maps-art"><img src={PHOTOS[key].src} style={{ objectPosition: PHOTOS[key].position }} alt="" loading="lazy" decoding="async" /></span>;
  if (Object.hasOwn(DRAWN, key)) return <span className="sp-maps-art"><svg viewBox="0 0 400 200" preserveAspectRatio={key === "overmap" ? "xMidYMid slice" : "xMidYMax slice"} aria-hidden="true">{DRAWN[key]}</svg></span>;
  return null;
}
