import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import { LiveMapTiles } from "./LiveMapTiles";
import { hasLiveMapTiles, visibleLiveMapTiles } from "./liveMapTileSet";

const at = (scrollLeft: number, scrollTop: number, width = 1000, height = 800) => ({ scrollLeft, scrollTop, width, height });
const keys = (tiles: { key: string }[]) => tiles.map((tile) => tile.key);

describe("visibleLiveMapTiles", () => {
  it("has tiles for Hagga Basin only", () => {
    expect(hasLiveMapTiles("HaggaBasin")).toBe(true);
    expect(hasLiveMapTiles("DeepDesert")).toBe(false);
    expect(hasLiveMapTiles(undefined)).toBe(false);
    expect(visibleLiveMapTiles("DeepDesert", 8192, 8192, at(0, 0), 1)).toEqual([]);
  });

  it("leaves the base image alone until it would be magnified, counting device pixels", () => {
    expect(visibleLiveMapTiles("HaggaBasin", 4096, 4096, at(0, 0), 1)).toEqual([]);
    expect(visibleLiveMapTiles("HaggaBasin", 4097, 4097, at(0, 0), 1)).not.toEqual([]);
    expect(visibleLiveMapTiles("HaggaBasin", 2048, 2048, at(0, 0), 2)).toEqual([]);
    expect(visibleLiveMapTiles("HaggaBasin", 2050, 2050, at(0, 0), 2)).not.toEqual([]);
  });

  it("shows only what is in view, plus a margin", () => {
    // 4x zoom: each tile is 4096 CSS px.
    expect(keys(visibleLiveMapTiles("HaggaBasin", 16384, 16384, at(1000, 1000), 1))).toEqual(["0-0"]);
    // 100 px short of the next column: inside the margin, so it is fetched early.
    expect(keys(visibleLiveMapTiles("HaggaBasin", 16384, 16384, at(4096 - 1000 - 100, 1000), 1))).toEqual(["0-0", "1-0"]);
    // 300 px short: outside it.
    expect(keys(visibleLiveMapTiles("HaggaBasin", 16384, 16384, at(4096 - 1000 - 300, 1000), 1))).toEqual(["0-0"]);
    // Centred on the middle corner.
    expect(keys(visibleLiveMapTiles("HaggaBasin", 16384, 16384, at(8192 - 500, 8192 - 400), 1))).toEqual(["1-1", "2-1", "1-2", "2-2"]);
    // The far corner.
    expect(keys(visibleLiveMapTiles("HaggaBasin", 16384, 16384, at(15384, 15584), 1))).toEqual(["3-3"]);
  });

  it("finds a different file for each of the sixteen tiles", () => {
    const tiles = visibleLiveMapTiles("HaggaBasin", 8192, 8192, at(0, 0, 8192, 8192), 1);
    expect(tiles).toHaveLength(16);
    expect(new Set(tiles.map((tile) => tile.url)).size).toBe(16);
  });

  it("leaves no gap or overlap between neighbours at fractional sizes", () => {
    for (const size of [4097, 4587, 10241, 24167]) {
      const tiles = visibleLiveMapTiles("HaggaBasin", size, size, at(0, 0, size, size), 1);
      const byKey = new Map(tiles.map((tile) => [tile.key, tile]));
      for (const tile of tiles) {
        const [col, row] = tile.key.split("-").map(Number);
        expect(Number.isInteger(tile.left) && Number.isInteger(tile.width)).toBe(true);
        const right = byKey.get(`${col + 1}-${row}`);
        if (right) expect(tile.left + tile.width).toBe(right.left);
        else expect(tile.left + tile.width).toBe(size);
        const below = byKey.get(`${col}-${row + 1}`);
        if (below) expect(tile.top + tile.height).toBe(below.top);
        else expect(tile.top + tile.height).toBe(size);
      }
    }
  });
});

describe("LiveMapTiles", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
    vi.stubGlobal("devicePixelRatio", 1);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function mount(size: number, scrollLeft = 0, onPendingChange?: (pending: boolean) => void) {
    const frame = document.createElement("div");
    Object.defineProperty(frame, "clientWidth", { value: 1000 });
    Object.defineProperty(frame, "clientHeight", { value: 800 });
    frame.scrollLeft = scrollLeft;
    const frameRef = createRef<HTMLDivElement>() as React.RefObject<HTMLDivElement | null>;
    frameRef.current = frame;
    const view = render(<LiveMapTiles mapKey="HaggaBasin" mapWidth={size} mapHeight={size} frameRef={frameRef} onPendingChange={onPendingChange} />);
    const tiles = () => [...view.container.querySelectorAll<HTMLImageElement>("img.live-map-tile")];
    return { frame, tiles };
  }

  it("draws nothing at a zoom the base image covers", () => {
    expect(mount(1100).tiles()).toHaveLength(0);
  });

  it("follows the scroll", () => {
    const { frame, tiles } = mount(16384);
    expect(tiles().map((tile) => tile.style.left)).toEqual(["0px"]);
    frame.scrollLeft = 12800;
    fireEvent.scroll(frame);
    expect(tiles().map((tile) => tile.style.left)).toEqual(["12288px"]);
  });

  it("only signals slow visible tiles and clears after either load or failure", () => {
    // Keep the frame reader synchronous, only advance the progress delay.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = vi.fn();
    const { frame, tiles } = mount(16384, 8192 - 500, pending);
    expect(pending).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(250); });
    expect(pending).toHaveBeenLastCalledWith(true);
    fireEvent.load(tiles()[0]);
    expect(pending).toHaveBeenLastCalledWith(true);
    fireEvent.error(tiles()[1]);
    expect(pending).toHaveBeenLastCalledWith(false);
    frame.scrollLeft = 0;
    fireEvent.scroll(frame);
    act(() => { vi.advanceTimersByTime(250); });
    expect(pending).toHaveBeenLastCalledWith(true);
    fireEvent.load(tiles()[0]);
    expect(pending).toHaveBeenLastCalledWith(false);
  });

  it("drops a tile that cannot load, so the base image shows", () => {
    const { frame, tiles } = mount(16384, 8192 - 500);
    expect(tiles()).toHaveLength(2);
    fireEvent.error(tiles()[0]);
    expect(tiles()).toHaveLength(1);
    // ...and does not ask for it again when it comes back into view.
    frame.scrollLeft = 0;
    fireEvent.scroll(frame);
    frame.scrollLeft = 8192 - 500;
    fireEvent.scroll(frame);
    expect(tiles()).toHaveLength(1);
  });

  it("tries a failed tile again after a minute", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { frame, tiles } = mount(16384, 8192 - 500);
    fireEvent.error(tiles()[0]);
    expect(tiles()).toHaveLength(1);
    now.mockReturnValue(1_000_000 + 61_000);
    // The next change of tiles in view re-renders, and the failed one is asked for again.
    frame.scrollLeft = 0;
    fireEvent.scroll(frame);
    frame.scrollLeft = 8192 - 500;
    fireEvent.scroll(frame);
    expect(tiles()).toHaveLength(2);
    now.mockRestore();
  });
});
