import { useEffect, useLayoutEffect, useState } from "react";
import { visibleLiveMapTiles, type TileView } from "./liveMapTileSet";

/** How long a tile that failed to load is left out before it is tried again. */
const RETRY_FAILED_MS = 60_000;

type ReadView = TileView & { mapWidth: number; mapHeight: number };

/**
 * Detail tiles over a flat map's base image. A tile that cannot load -- a browser
 * without AVIF, a failed fetch -- is left out for a while, and the base image shows there.
 */
export function LiveMapTiles({ mapKey, mapWidth, mapHeight, frameRef, onPendingChange }: {
  mapKey: string;
  mapWidth: number;
  mapHeight: number;
  frameRef: React.RefObject<HTMLDivElement | null>;
  onPendingChange?: (pending: boolean) => void;
}) {
  const [view, setView] = useState<ReadView | null>(null);
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<ReadonlyMap<string, number>>(new Map());
  const [dprChanges, setDprChanges] = useState(0);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let callback = 0;
    const read = () => {
      callback = 0;
      const next = { scrollLeft: frame.scrollLeft, scrollTop: frame.scrollTop, width: frame.clientWidth, height: frame.clientHeight, mapWidth, mapHeight };
      setView((current) => {
        if (!current || current.mapWidth !== mapWidth || current.mapHeight !== mapHeight) return next;
        // Scrolling fires every frame; re-render only when the set of tiles changes.
        const keys = (v: TileView) => visibleLiveMapTiles(mapKey, mapWidth, mapHeight, v, window.devicePixelRatio || 1).map((tile) => tile.key).join();
        return keys(current) === keys(next) ? current : next;
      });
    };
    const schedule = () => {
      if (!callback) callback = window.requestAnimationFrame(read);
    };
    // Next frame, not now: a zoom change re-anchors the scroll in the panel's own
    // layout effect, which runs after this one, and reading first would fetch the
    // tiles around the old scroll position.
    schedule();
    frame.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(frame);
    // A window moved to another screen, or browser zoom, changes the pixel ratio.
    const ratio = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    const ratioChanged = () => setDprChanges((n) => n + 1);
    ratio?.addEventListener?.("change", ratioChanged);
    return () => {
      frame.removeEventListener("scroll", schedule);
      observer.disconnect();
      ratio?.removeEventListener?.("change", ratioChanged);
      if (callback) window.cancelAnimationFrame(callback);
    };
  }, [frameRef, mapKey, mapWidth, mapHeight, dprChanges]);

  // Until the view is read at this size, its scroll belongs to the last one.
  const now = Date.now();
  const tiles = view && view.mapWidth === mapWidth && view.mapHeight === mapHeight
    ? visibleLiveMapTiles(mapKey, mapWidth, mapHeight, view, window.devicePixelRatio || 1)
        .filter((tile) => now - (failed.get(tile.url) ?? -Infinity) >= RETRY_FAILED_MS)
    : [];
  // Wait only for requested tiles still in view. Cached details and quick pans
  // should not flash a progress label over an already usable base map.
  const pending = tiles.some((tile) => !loaded.has(tile.url));
  useEffect(() => {
    if (!pending || !onPendingChange) return;
    const timer = window.setTimeout(() => onPendingChange(true), 200);
    return () => {
      window.clearTimeout(timer);
      onPendingChange(false);
    };
  }, [pending, onPendingChange]);
  return <>
    {tiles.map((tile) => <img key={tile.key} className="live-map-tile" src={tile.url} alt="" draggable={false} decoding="async"
        style={{ left: tile.left, top: tile.top, width: tile.width, height: tile.height }}
        onLoad={() => setLoaded((current) => current.has(tile.url) ? current : new Set(current).add(tile.url))}
        onError={() => setFailed((current) => new Map(current).set(tile.url, Date.now()))} />)}
  </>;
}
