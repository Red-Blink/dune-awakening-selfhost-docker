// What a render of the Live Map costs, and what must not change while it is made cheaper:
// who a marker can be teleported to, the Coriolis countdown, and the two readouts that used to follow
// the frame because the countdown rendered the whole panel every second.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { liveMapApi, type LiveMapMarker } from "../../api/liveMap";
import { LiveMapPanel } from "./LiveMapPanel";

vi.mock("../../api/liveMap", () => ({ liveMapApi: { markers: vi.fn(), shipwrecks: vi.fn(), teleportPlayer: vi.fn() } }));
// The real terrain needs WebGL2. This one is ready at once, over flat sand.
vi.mock("./terrain/DeepDesertTerrain", () => ({
  default: ({ onReady, onTerrainApi }: { onReady?: () => void; onTerrainApi?: (api: unknown) => void }) => {
    useEffect(() => {
      onTerrainApi?.({ pick: () => null, heightAt: () => 1000, pivotZ: 1000, topZ: 140000, occluded: () => false });
      onReady?.();
    }, [onReady, onTerrainApi]);
    return <canvas className="live-map-terrain" />;
  }
}));
vi.mock("../../api/maps", () => ({ mapsApi: { combatState: vi.fn().mockResolvedValue({ partitions: [] }) } }));

const START = new Date("2027-01-01T00:00:00.000Z").getTime();
const after = (ms: number) => new Date(START + ms).toISOString();
const map = { key: "HaggaBasin", label: "Hagga Basin", actorMap: "HaggaBasin", image: "", width: 1000, height: 1000, minX: 0, maxX: 1000, minY: 0, maxY: 1000, flipY: false, defaultPartitionId: 1 };
const partitions = [
  { map: "HaggaBasin", partition_id: 1, name: "One", marker_count: 1, ready: true },
  { map: "HaggaBasin", partition_id: 2, name: "Two", marker_count: 1, ready: true },
  { map: "HaggaBasin", partition_id: 3, name: "Empty", marker_count: 1, ready: true },
  { map: "HaggaBasin", partition_id: 4, name: "Stopped", marker_count: 1, ready: false },
  { map: "HaggaBasin", partition_id: 5, name: "Unreported", marker_count: 1 }
];

const player = (id: number, name: string, partition_id: number | undefined, online_status: string, extra: Record<string, unknown> = {}) =>
  ({ id, type: "player", name, online_status, map: "HaggaBasin", partition_id, x: 100, y: 100, ...extra }) as LiveMapMarker;
const base = (name: string, partition_id: number) =>
  ({ id: `base-${name}`, type: "base", name, map: "HaggaBasin", partition_id, x: 500, y: 500 }) as LiveMapMarker;
const cave = { id: "cave", type: "poi", name: "Cave", map: "HaggaBasin", x: 600, y: 600 } as LiveMapMarker;

const everyone = () => [
  player(500, "Liet", 1, "online"),
  player(501, "Duncan", 1, "offline"),
  player(502, "Stilgar", 1, "Online", { type: "Player" }),
  player(503, "Farok", 2, "online"),
  player(504, "Harah", 4, "online"),
  player(505, "Korba", 5, "online"),
  player(506, "Otheym", 1, "online", { map: "DeepDesert" }),
  player(507, "Idaho", undefined, "online"),
  base("First", 1), base("Second", 2), base("Third", 3), base("Fourth", 4), base("Fifth", 5),
  cave
];

const deepDesert = { ...map, key: "DeepDesert", label: "The Deep Desert", actorMap: "DeepDesert", width: 4096, height: 4096, minX: -1268450, maxX: 1158400, minY: -1261434, maxY: 1165416, defaultPartitionId: 8 };

let rows: LiveMapMarker[] = [];
let nextCycleAt = "";
/** What a read says about the map itself; a test overrides what it needs. */
let served: Record<string, unknown> = {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  rows = everyone();
  nextCycleAt = "";
  served = {};
  vi.mocked(liveMapApi.markers).mockImplementation(async (_map, _partition, includeStatic) => ({
    // The five-second read carries no static points; the panel keeps the ones it has.
    rows: includeStatic ? rows : rows.filter((row) => row.type !== "poi"),
    overlays: {}, capabilities: {}, map, maps: { HaggaBasin: map }, defaultMap: "HaggaBasin", partitions, coriolisNextCycleAt: nextCycleAt, ...served
  }) as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function settle(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function open(frameSize?: { width: number; height: number }, confirmAction: () => Promise<boolean> = async () => true) {
  const view = render(<LiveMapPanel onError={vi.fn()} confirmAction={confirmAction} waitForTask={vi.fn()} taskTechnicalDetails={vi.fn()} onOpenBase={vi.fn()} onOpenVehicle={vi.fn()} />);
  const frame = view.container.querySelector<HTMLDivElement>(".live-map-frame")!;
  if (frameSize) {
    Object.defineProperty(frame, "clientWidth", { configurable: true, get: () => frameSize.width });
    Object.defineProperty(frame, "clientHeight", { configurable: true, get: () => frameSize.height });
  }
  await settle(500);
  return { ...view, frame };
}

const autoRefreshOff = () => fireEvent.click(screen.getByRole("button", { name: /Auto-Refresh/ }));
const pin = (label: string) => fireEvent.click(screen.getByRole("button", { name: label }));
const unpin = () => fireEvent.click(screen.getByRole("button", { name: "Close" }));
const teleportButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Teleport" });
const listedPlayers = () => [...screen.getByRole("combobox", { name: "Teleport destination player" }).querySelectorAll("option")].map((option) => option.textContent);

/** The players a marker's popup offers to teleport to it; none when its button is disabled. */
function offered(label: string) {
  pin(label);
  let names: (string | null)[] = [];
  if (teleportButton().disabled) {
    expect(teleportButton().title).toBe("Teleport is available only when an online player is already inside this running partition.");
  } else {
    expect(teleportButton().title).toBe("");
    fireEvent.click(teleportButton());
    names = listedPlayers();
  }
  unpin();
  return names;
}

async function choosePartition(id: string) {
  fireEvent.change(screen.getByRole("combobox", { name: "Partition" }), { target: { value: id } });
  await settle(100);
}

it.each([
  ["1", "Base: First", ["Liet", "Stilgar"]],
  ["2", "Base: Second", ["Farok"]],
  ["3", "Base: Third", []],
  ["4", "Base: Fourth", []],
  ["5", "Base: Fifth", ["Korba"]]
])("offers, in partition %s, only the online players who are in it and on this map", async (partition, label, names) => {
  await open();
  await choosePartition(partition);
  expect(offered(label)).toEqual(names);
  // A static point has no partition of its own, so it takes the one being viewed.
  expect(offered("POI's: Cave")).toEqual(names);
});

it("offers the same players on an offline player's marker and on a picked location", async () => {
  const { container } = await open();
  expect(offered("Player: Duncan")).toEqual(["Liet", "Stilgar"]);
  fireEvent.doubleClick(container.querySelector(".live-map-canvas")!, { clientX: 5, clientY: 5 });
  fireEvent.click(teleportButton());
  expect(listedPlayers()).toEqual(["Liet", "Stilgar"]);
});

it("still offers players whose own markers a search has hidden", async () => {
  await open();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Map" }), { target: { value: "First" } });
  expect(screen.queryByRole("button", { name: "Player: Liet" })).not.toBeInTheDocument();
  expect(offered("Base: First")).toEqual(["Liet", "Stilgar"]);
});

it("follows the next read as players go offline and come back", async () => {
  await open();
  pin("Base: First");
  fireEvent.click(teleportButton());
  expect(listedPlayers()).toEqual(["Liet", "Stilgar"]);

  rows = everyone().map((row) => row.name === "Liet" ? { ...row, online_status: "offline" } : row);
  await settle(5000);
  expect(listedPlayers()).toEqual(["Stilgar"]);
  // Liet is still the choice the picker was opened with, and can no longer be sent.
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await settle(0);
  expect(screen.getByText(/No online players/i)).toBeInTheDocument();
  expect(liveMapApi.teleportPlayer).not.toHaveBeenCalled();

  rows = everyone().map((row) => String(row.type).toLowerCase() === "player" ? { ...row, online_status: "offline" } : row);
  await settle(5000);
  expect(teleportButton()).toBeDisabled();
  rows = everyone();
  await settle(5000);
  expect(teleportButton()).toBeEnabled();
});

it("blocks unbound targets until the partition list returns", async () => {
  served = { partitions: [] };
  const { container } = await open();
  expect(offered("POI's: Cave")).toEqual([]);
  expect(offered("Base: Second")).toEqual([]);
  fireEvent.doubleClick(container.querySelector(".live-map-canvas")!, { clientX: 5, clientY: 5 });
  expect(teleportButton()).toBeDisabled();
  expect(liveMapApi.teleportPlayer).not.toHaveBeenCalled();
  served = {};
  await settle(5000);
  await settle(100);
  expect(teleportButton()).toBeEnabled();
  fireEvent.click(teleportButton());
  expect(listedPlayers()).toEqual(["Liet", "Stilgar"]);
});

it("closes a stale picker if the selected partition disappears during refresh", async () => {
  await open();
  pin("POI's: Cave");
  fireEvent.click(teleportButton());
  expect(listedPlayers()).toEqual(["Liet", "Stilgar"]);
  served = { partitions: [{ ...partitions[0], map: "DeepDesert" }] };
  await settle(5000);
  expect(teleportButton()).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect(liveMapApi.teleportPlayer).not.toHaveBeenCalled();
});

it("never sends a teleport if partition data is lost during final confirmation", async () => {
  let approve!: (value: boolean) => void;
  const pending = new Promise<boolean>((resolve) => { approve = resolve; });
  const confirmAction = vi.fn(() => pending);
  await open(undefined, confirmAction);
  pin("Base: First");
  fireEvent.click(teleportButton());
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(confirmAction).toHaveBeenCalledOnce();
  served = { partitions: [] };
  await settle(5000);
  approve(true);
  await settle(0);
  expect(liveMapApi.teleportPlayer).not.toHaveBeenCalled();
});

/** A map with `count` bases and one player, counting how often that player's online status is read. */
function countedPlayer(count: number) {
  const counter = { reads: 0 };
  const liet = player(500, "Liet", 1, "online");
  Object.defineProperty(liet, "online_status", { enumerable: true, get: () => { counter.reads += 1; return "online"; } });
  rows = [liet, ...Array.from({ length: count }, (_, index) => base(`B${index}`, 1))];
  return counter;
}

it("looks at each player once per data change, not once per marker per render", async () => {
  const counter = countedPlayer(200);
  const { container } = await open();
  autoRefreshOff();
  const marker = container.querySelector('[aria-label="Base: B0"]')!;
  counter.reads = 0;
  fireEvent.mouseEnter(marker);
  expect(teleportButton()).toBeEnabled();
  fireEvent.mouseLeave(marker);
  expect(counter.reads).toBeLessThan(20);
});

const countdown = () => screen.getByText("Coriolis Countdown").nextElementSibling!.textContent;

// The panel renders, and starts the countdown, at the end of the step the read arrives in: 500 ms
// here. Every expected time below is taken after a tick, so it does not depend on the first paint.
it("ticks the countdown every second without rendering the map again", async () => {
  nextCycleAt = after(90_000_000);
  const counter = countedPlayer(3);
  await open();
  autoRefreshOff();
  await settle(1500);
  expect(countdown()).toBe("1d 00:59:58");
  counter.reads = 0;
  await settle(2000);
  expect(countdown()).toBe("1d 00:59:56");
  expect(counter.reads).toBe(0);
});

it("counts down to zero and stays there", async () => {
  nextCycleAt = after(4000);
  await open();
  await settle(1100);
  expect(countdown()).toBe("00:00:02");
  await settle(3000);
  expect(countdown()).toBe("0:00:00");
  await settle(3000);
  expect(countdown()).toBe("0:00:00");
});

it("shows the countdown when a read first brings a cycle time, and drops it when a read brings none", async () => {
  await open();
  expect(screen.queryByText("Coriolis Countdown")).not.toBeInTheDocument();
  nextCycleAt = after(3_600_000);
  await settle(5000);
  await settle(1500);
  expect(countdown()).toBe("00:59:53");
  nextCycleAt = "";
  await settle(5000);
  expect(screen.queryByText("Coriolis Countdown")).not.toBeInTheDocument();
});

it("does not render the map for a pan with no popup open", async () => {
  nextCycleAt = after(90_000_000);
  const counter = countedPlayer(3);
  const { frame } = await open({ width: 1000, height: 800 });
  autoRefreshOff();
  await settle(1000);
  counter.reads = 0;
  frame.scrollLeft = 350;
  await settle(2000);
  expect(counter.reads).toBe(0);
});

it.each([
  ["a pinned marker", "Base: First", () => pin("Base: First")],
  ["a hovered marker", "Base: First", () => fireEvent.mouseEnter(screen.getByRole("button", { name: "Base: First" }))],
  ["a picked location", "Picked location", () => fireEvent.doubleClick(document.querySelector(".live-map-canvas")!, { clientX: 400, clientY: 5 })]
])("turns the popup of %s back into view within a second of the map being scrolled", async (_what, name, openPopup) => {
  nextCycleAt = after(90_000_000);
  const { frame } = await open({ width: 1000, height: 800 });
  autoRefreshOff();
  // The map is fitted to the frame a step after it first draws; a location is picked on the fitted map.
  await settle(1000);
  openPopup();
  const popup = () => screen.getByRole("dialog", { name });
  await settle(1000);
  expect(popup()).not.toHaveClass("anchor-left");
  frame.scrollLeft = 350;
  await settle(1000);
  expect(popup()).toHaveClass("anchor-left");
});

it("picks up a moved view within a second while the map is tilted, even with no scroll event", async () => {
  nextCycleAt = after(90_000_000);
  rows = [{ ...base("Sietch", 8), map: "DeepDesert", x: -52656, y: -52066 }];
  served = { map: deepDesert, maps: { DeepDesert: deepDesert }, defaultMap: "DeepDesert", coriolisLayout: 3, partitions: [{ map: "DeepDesert", partition_id: 8, name: "PvP", marker_count: 1 }] };
  const { container, frame } = await open({ width: 1000, height: 800 });
  autoRefreshOff();
  await act(async () => { await vi.dynamicImportSettled(); });
  await settle(1000);
  // Zoomed in far enough for the map to be wider than the frame, then leaned back.
  for (let i = 0; i < 6; i++) fireEvent.click(screen.getByRole("button", { name: "Zoom In" }));
  fireEvent.change(screen.getByRole("slider", { name: "Tilt" }), { target: { value: "40" } });
  const layer = () => container.querySelector<HTMLElement>(".live-map-marker-layer")!;
  frame.scrollLeft = 100;
  fireEvent.scroll(frame);
  await settle(1000);
  expect(layer().style.left).toBe("100px");
  frame.scrollLeft = 300;
  await settle(1000);
  expect(layer().style.left).toBe("300px");
});

it("updates the zoom readout within a second of the frame changing size", async () => {
  nextCycleAt = after(90_000_000);
  const size = { width: 1000, height: 800 };
  const { container } = await open(size);
  autoRefreshOff();
  await settle(1000);
  const zoomReadout = () => [...container.querySelectorAll(".live-map-stats .key-value-item")].find((item) => item.firstElementChild?.textContent === "Zoom")!.lastElementChild!.textContent;
  expect(zoomReadout()).toBe("0%");
  Object.assign(size, { width: 400, height: 400 });
  await settle(1000);
  expect(zoomReadout()).not.toBe("0%");
});

it("leaves no timer running once it is closed", async () => {
  nextCycleAt = after(90_000_000);
  const { unmount } = await open();
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
