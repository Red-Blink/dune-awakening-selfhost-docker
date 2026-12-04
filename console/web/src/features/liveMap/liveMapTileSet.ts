/// <reference types="vite/client" />

// Detail tiles drawn over a map's base image once that is being magnified.
// Imported through Vite rather than served from public/: the hashed URLs earn the
// immutable cache, and /images/ is revalidated with no validator, so every visit
// would download them again.
const tileUrls = import.meta.glob("./tiles/*/*.avif", { query: "?url", import: "default", eager: true }) as Record<string, string>;

/** Map key -> tile folder and tiles per side. The tiles cover the map's base image exactly. */
const TILE_SETS: Record<string, { folder: string; perSide: number; basePx: number }> = {
  HaggaBasin: { folder: "hagga-basin", perSide: 4, basePx: 4096 }
};

/** How far past the frame, CSS px, a tile is fetched, so a pan does not outrun it. */
const TILE_MARGIN_PX = 256;

export type LiveMapTile = { key: string; url: string; left: number; top: number; width: number; height: number };
export type TileView = { scrollLeft: number; scrollTop: number; width: number; height: number };

export function hasLiveMapTiles(mapKey: string | undefined): boolean {
  return Boolean(mapKey && TILE_SETS[mapKey]);
}

/**
 * The tiles to show for a view: none while the base image has at least one pixel
 * per device pixel, then only those in view. Together they decode to 285 MB, so
 * never all of them at once.
 *
 * `mapWidth`/`mapHeight` are the drawn map's CSS size. Edges are rounded from the
 * same expression on both sides of a border, so neighbours never leave a gap.
 */
export function visibleLiveMapTiles(mapKey: string | undefined, mapWidth: number, mapHeight: number, view: TileView, devicePixelRatio: number): LiveMapTile[] {
  const set = mapKey ? TILE_SETS[mapKey] : undefined;
  if (!set || view.width <= 0 || view.height <= 0) return [];
  if (mapWidth * devicePixelRatio <= set.basePx) return [];
  const n = set.perSide;
  const tiles: LiveMapTile[] = [];
  for (let row = 0; row < n; row++) {
    const top = Math.round((row * mapHeight) / n);
    const bottom = Math.round(((row + 1) * mapHeight) / n);
    if (bottom < view.scrollTop - TILE_MARGIN_PX || top > view.scrollTop + view.height + TILE_MARGIN_PX) continue;
    for (let col = 0; col < n; col++) {
      const left = Math.round((col * mapWidth) / n);
      const right = Math.round(((col + 1) * mapWidth) / n);
      if (right < view.scrollLeft - TILE_MARGIN_PX || left > view.scrollLeft + view.width + TILE_MARGIN_PX) continue;
      const url = tileUrls[`./tiles/${set.folder}/${col}-${row}.avif`];
      if (url) tiles.push({ key: `${col}-${row}`, url, left, top, width: right - left, height: bottom - top });
    }
  }
  return tiles;
}
