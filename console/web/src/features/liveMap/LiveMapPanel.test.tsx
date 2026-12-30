import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Task } from "../../api/setup";
import { liveMapApi } from "../../api/liveMap";
import { LiveMapPanel, liveMapMarkerMatchesSearch, mergeLiveMapRows } from "./LiveMapPanel";

function fakeTask(status: Task["status"]): Task {
  return {
    id: "t1",
    type: "map",
    operation: "teleport-player",
    status,
    currentStep: "",
    progressMessage: "",
    logLines: [],
    warnings: [],
    startedAt: "2026-08-24T00:00:00.000Z",
    finishedAt: null,
    errorMessage: null
  };
}

// The real component needs WebGL2, which jsdom has not got, so it would always
// fall back. `ready` is controllable because the panel now keeps the flat image
// up until the canvas reports it has something to paint.
//
// It also hands the panel a fake 3D API: a settable pick and flat sand.
const terrain = vi.hoisted(() => ({
  signalsReady: true,
  picked: null as { x: number; y: number; z: number } | null,
  pickCalls: [] as number[][],
  sandHeight: 1000,
  // Height above which the fake terrain "hides" a point: nothing, unless a test sets it.
  hidesBelow: -Infinity,
  props: [] as { tilt?: number; yaw?: number; sectorGrid?: boolean }[]
}));
vi.mock("./terrain/DeepDesertTerrain", () => ({
  default: ({ onReady, onTerrainApi, tilt, yaw, sectorGrid }: { onReady?: () => void; onTerrainApi?: (api: unknown) => void; tilt?: number; yaw?: number; sectorGrid?: boolean }) => {
    terrain.props.push({ tilt, yaw, sectorGrid });
    useEffect(() => {
      if (!terrain.signalsReady) return undefined;
      onTerrainApi?.({
        pick: (sx: number, sy: number) => { terrain.pickCalls.push([sx, sy]); return terrain.picked; },
        heightAt: () => terrain.sandHeight,
        pivotZ: terrain.sandHeight,
        topZ: 140000,
        occluded: (_x: number, _y: number, z: number) => z < terrain.hidesBelow
      });
      onReady?.();
      return () => onTerrainApi?.(null);
    }, [onReady, onTerrainApi]);
    return <canvas className="live-map-terrain" />;
  }
}));

vi.mock("../../api/liveMap", () => ({
  liveMapApi: {
    markers: vi.fn(),
    shipwrecks: vi.fn(),
    teleportPlayer: vi.fn()
  }
}));

const map = {
  key: "HaggaBasin",
  label: "Hagga Basin",
  actorMap: "HaggaBasin",
  image: "",
  width: 1000,
  height: 1000,
  minX: 0,
  maxX: 1000,
  minY: 0,
  maxY: 1000,
  flipY: false,
  defaultPartitionId: 1
};

beforeEach(() => {
  vi.clearAllMocks();
  terrain.signalsReady = true;
  terrain.picked = null;
  terrain.hidesBelow = -Infinity;
  terrain.pickCalls.length = 0;
  terrain.props.length = 0;
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [
      { id: 31573, type: "base", name: "Desert Home", base_type: "Sub-Fief", owner_name: "Chani", map: "HaggaBasin", partition_id: 1, x: 500, y: 500, z: 20 },
      { id: 31574, type: "base", name: "Second Base", base_type: "Sub-Fief", owner_name: "Paul", map: "HaggaBasin", partition_id: 1, x: 600, y: 600, z: 20 },
      { id: 500, action_player_id: "FLS500", type: "player", name: "Liet", online_status: "online", map: "HaggaBasin", partition_id: 1, x: 10, y: 10 },
      { id: 501, type: "player", name: "Duncan", online_status: "offline", map: "HaggaBasin", partition_id: 1, x: 20, y: 20 },
      { id: 502, type: "player", name: "Farok", online_status: "online", map: "HaggaBasin", partition_id: 2, x: 30, y: 30 },
      { id: 700, type: "spice_active", name: "Active Small Spice", map: "HaggaBasin", x: 300, y: 300 },
      { id: 800, type: "house_representative", name: "HouseRepresentativeVernius", map: "HaggaBasin", partition_id: 1, x: 400, y: 400 },
      { id: 801, type: "trainer", name: "TrainerBeneGesserit", map: "HaggaBasin", partition_id: 1, x: 450, y: 450 },
      { id: 900, type: "vehicle", name: "BP_Sandbike_CHOAM_C", owner_name: "Stilgar", map: "HaggaBasin", partition_id: 1, x: 700, y: 700, z: 10 }
    ],
    overlays: {},
    capabilities: { bases: true },
    map,
    maps: { HaggaBasin: map },
    defaultMap: "HaggaBasin",
    partitions: [{ map: "HaggaBasin", partition_id: 1, name: "Sietch New", marker_count: 4 }]
  });
});

const partitionButton = () => document.querySelector(".sp-live-top [aria-haspopup=menu]") as HTMLElement;

function enableWrecks() {
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    map, maps: { HaggaBasin: map }, defaultMap: "HaggaBasin",
    rows: [{ id: "scrap", name: "Salvaged Metal", type: "scrap", subtype: "ScrapMetalWreckage", x: 300, y: 300 }],
    overlays: {}, capabilities: { shipwreck_active: true },
    partitions: [1, 2].map(id => ({
      map: "HaggaBasin", partition_id: id, name: "Sietch " + id, marker_count: 1, alive: true, ready: true
    }))
  });
}

const crash = { id: "wreck-1", type: "shipwreck_active" as const, name: "Crashed Ship",
  map: "HaggaBasin", partition_id: 1, x: 500, y: 500, z: 120 };

it("plots live wrecks independently of scrap, with a position and a usable empty layer", async () => {
  enableWrecks();
  vi.mocked(liveMapApi.shipwrecks).mockResolvedValueOnce({ status: "ready", rows: [crash] })
    .mockResolvedValue({ status: "ready", rows: [] });
  const { container } = renderPanel();
  const marker = await screen.findByRole("button", { name: "Active Shipwrecks: Crashed Ship" }, { timeout: 5000 });
  expect(liveMapApi.shipwrecks).toHaveBeenCalledWith("1");
  expect(screen.getByText("Scrap & Wrecks")).toBeInTheDocument();
  expect(liveMapMarkerMatchesSearch(crash, "active shipwreck")).toBe(true);
  expect(container.querySelector(".live-map-legend-dot.marker-shipwreck_active")).toBeInTheDocument();
  fireEvent.keyDown(marker, { key: "Enter" });
  expect(screen.getByText("500, 500, 120")).toBeInTheDocument();
  const layer = screen.getByRole("checkbox", { name: /Active Shipwrecks/ });
  fireEvent.click(layer);
  expect(marker).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(layer);
  await waitFor(() => expect(layer.closest("label")).toHaveTextContent("Active Shipwrecks0"), { timeout: 5000 });
  expect(screen.queryByRole("button", { name: /Crashed Ship/ })).toBeNull();
});

it("discards a late wreck from another sietch and distinguishes an unsupported build from zero", async () => {
  enableWrecks();
  let finish!: (value: Awaited<ReturnType<typeof liveMapApi.shipwrecks>>) => void;
  vi.mocked(liveMapApi.shipwrecks).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ status: "unsupported", rows: [] });
  const { container } = renderPanel();
  await waitFor(() => expect(liveMapApi.shipwrecks).toHaveBeenCalledWith("1"));
  fireEvent.click(partitionButton());
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /Sietch 2/ }));
  const note = await screen.findByText("Unsupported game build");
  finish({ status: "ready", rows: [crash] });
  await act(async () => { await Promise.resolve(); });
  expect(note.closest("label")).toHaveTextContent("—");
  expect(container.querySelector(".live-map-marker.marker-shipwreck_active")).toBeNull();
});

it("removes expired wrecks on auto-refresh and pauses reads with the rest of the map", async () => {
  enableWrecks();
  vi.useFakeTimers();
  try {
    vi.mocked(liveMapApi.shipwrecks).mockResolvedValueOnce({ status: "ready", rows: [crash] })
      .mockRejectedValue(new Error("unavailable"));
    const { container } = renderPanel();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    const marker = container.querySelector(".live-map-marker.marker-shipwreck_active")!;
    fireEvent.click(marker);
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(marker).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Live positions unavailable")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Auto Refresh" }));
    const count = vi.mocked(liveMapApi.shipwrecks).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(41000); });
    expect(liveMapApi.shipwrecks).toHaveBeenCalledTimes(count);
  } finally {
    vi.useRealTimers();
  }
});

it("shows Deep Desert wrecks for the selected partition, and no layer on the Polar Sink", async () => {
  const maps = { HaggaBasin: map, DeepDesert: deepDesert, PolarCap: polarSink };
  vi.mocked(liveMapApi.markers).mockImplementation(async key => ({
    map: maps[key as keyof typeof maps] || map, maps, defaultMap: "HaggaBasin", rows: [], overlays: {},
    // True everywhere: the panel itself must keep the layer off the Polar Sink.
    capabilities: { shipwreck_active: true },
    partitions: [["HaggaBasin", 1], ["DeepDesert", 8], ["DeepDesert", 36], ["PolarCap_1", 70]].map(([name, id]) => ({
      map: String(name), partition_id: Number(id), name: "Partition " + id, marker_count: 1, alive: true, ready: true
    }))
  }));
  // A point one fifth across and four fifths down the Deep Desert, outside Hagga's bounds.
  const wreck = { ...crash, id: "wreck-8", map: "DeepDesert", partition_id: 8, x: -783080, y: 680046, z: 5700 };
  vi.mocked(liveMapApi.shipwrecks).mockImplementation(async id => ({ status: "ready", rows: id === "8" ? [wreck] : [] }));
  const { container } = renderPanel();
  fireEvent.click(await screen.findByRole("tab", { name: /Deep Desert/ }));
  const pin = await screen.findByRole("button", { name: "Active Shipwrecks: Crashed Ship" });
  expect(liveMapApi.shipwrecks).toHaveBeenLastCalledWith("8");
  const canvas = container.querySelector<HTMLElement>(".live-map-canvas")!;
  // The canvas rounds its dimensions down to whole CSS pixels.
  expect(Math.abs(parseFloat(pin.style.left) - parseFloat(canvas.style.width) * 0.2)).toBeLessThan(1);
  expect(Math.abs(parseFloat(pin.style.top) - parseFloat(canvas.style.height) * 0.8)).toBeLessThan(1);
  fireEvent.keyDown(pin, { key: "Enter" });
  expect(screen.getByText("-783080, 680046, 5700")).toBeInTheDocument();
  fireEvent.click(partitionButton());
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /Partition 36/ }));
  await waitFor(() => expect(liveMapApi.shipwrecks).toHaveBeenLastCalledWith("36"));
  expect(screen.queryByRole("button", { name: /Crashed Ship/ })).toBeNull();
  expect(screen.queryByText("-783080, 680046, 5700")).toBeNull();
  const calls = vi.mocked(liveMapApi.shipwrecks).mock.calls.length;
  fireEvent.click(screen.getByRole("tab", { name: "Polar Sink" }));
  // Judge the Polar Sink only once it has loaded, not while the maps switch.
  await waitFor(() => expect(partitionButton()).toHaveTextContent("Partition 70"));
  await screen.findByText("Ready");
  expect(screen.queryByRole("checkbox", { name: /Active Shipwrecks/ })).toBeNull();
  expect(liveMapApi.shipwrecks).toHaveBeenCalledTimes(calls);
});

it("offers no wreck layer when the server does not report the capability", async () => {
  renderPanel();
  await screen.findByRole("button", { name: "Base: Desert Home" });
  expect(screen.queryByRole("checkbox", { name: /Active Shipwrecks/ })).toBeNull();
  expect(liveMapApi.shipwrecks).not.toHaveBeenCalled();
});

it("retains static markers during live-only refreshes without carrying them across maps", () => {
  const previous = [
    { id: "ore-1", type: "ore" as const, map: "HaggaBasin", x: 1, y: 1 },
    { id: "ore-2", type: "ore" as const, map: "DeepDesert", x: 2, y: 2 },
    { id: "player-old", type: "player" as const, map: "HaggaBasin", x: 3, y: 3 }
  ];
  const incoming = [{ id: "player-new", type: "player" as const, map: "HaggaBasin", x: 4, y: 4 }];
  expect(mergeLiveMapRows(previous, incoming, false, "HaggaBasin").map((row) => row.id)).toEqual(["ore-1", "player-new"]);
  expect(mergeLiveMapRows(previous, incoming, true, "HaggaBasin")).toEqual(incoming);
});

it("matches players by name and bases or vehicles by owner", () => {
  expect(liveMapMarkerMatchesSearch({ id: 1, type: "player", name: "Liet Kynes" }, "kynes")).toBe(true);
  expect(liveMapMarkerMatchesSearch({ id: 2, type: "base", name: "Desert Home", owner_name: "Chani" }, "chani")).toBe(true);
  expect(liveMapMarkerMatchesSearch({ id: 3, type: "vehicle", name: "BP_Sandbike_C", owner_name: "Stilgar" }, "stilgar")).toBe(true);
  expect(liveMapMarkerMatchesSearch({ id: 3, type: "vehicle", name: "BP_Sandbike_C", owner_name: "Stilgar" }, "duncan")).toBe(false);
});

it("uses centered vector plus/minus icons as layer sections toggle", async () => {
  renderPanel();
  // Layer headers appear only after the marker data arrives.
  const toggle = await screen.findByRole("button", { name: "Spice & Resources" });
  expect(toggle).toHaveClass("live-map-layer-group-header-toggle");
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(toggle.querySelector(".live-map-layer-expand > svg.lucide-minus")).toHaveAttribute("width", "12");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle.querySelector(".live-map-layer-expand > svg.lucide-plus")).toHaveAttribute("height", "12");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
});

it("filters map markers by player, marker, and owner names", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  const search = await screen.findByRole("searchbox", { name: "Find on Map" });
  fireEvent.change(search, { target: { value: "Chani" } });
  expect(await screen.findByRole("button", { name: "Base: Desert Home" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Base: Second Base" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Vehicle: Sandbike" })).not.toBeInTheDocument();

  fireEvent.change(search, { target: { value: "Stilgar" } });
  expect(screen.getByRole("button", { name: "Vehicle: Sandbike" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Base: Desert Home" })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Clear Search" }));
  expect(screen.getByRole("button", { name: "Player: Liet" })).toBeInTheDocument();
});

it("shares the Tank icon subtype between its map marker and layer swatch", async () => {
  const response = await liveMapApi.markers({} as never);
  vi.mocked(liveMapApi.markers).mockResolvedValue({ ...response, knownSubtypes: { vehicle: ["Tank"] }, rows: [
    { id: 901, type: "vehicle", subtype: "Tank", name: "BP_Regis_Tank_C", map: "HaggaBasin", partition_id: 1, x: 700, y: 700, z: 10 }
  ] });
  const { container } = render(<LiveMapPanel onError={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} waitForTask={vi.fn()} taskTechnicalDetails={vi.fn()} onOpenBase={vi.fn()} onOpenVehicle={vi.fn()} />);
  expect(await screen.findByRole("button", { name: "Vehicle: Tank" })).toHaveClass("marker-vehicle", "subtype-tank");
  fireEvent.click(screen.getByRole("button", { name: /^Expand$/ }));
  expect(container.querySelector(".live-map-legend-dot.marker-vehicle.subtype-tank")).toBeInTheDocument();
});

it("splits the Player layer into Online and Offline child layers", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  await screen.findByRole("button", { name: "Player: Liet" });
  fireEvent.click(screen.getByRole("button", { name: "Expand Player" }));
  const offline = screen.getByRole("checkbox", { name: /Offline/ });
  expect(offline).toBeChecked();
  fireEvent.click(offline);
  expect(screen.queryByRole("button", { name: "Player: Duncan" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Player: Liet" })).toBeInTheDocument();
});

it("opens an overlay on the picked point, with its coordinates and a teleport action", async () => {
  const { container } = render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  await screen.findByRole("button", { name: "Base: Desert Home" });
  expect(container.querySelector(".live-map-target")).toBeNull();

  const frame = container.querySelector(".live-map-frame");
  fireEvent.doubleClick(frame!, { clientX: 100, clientY: 100 });

  // The same overlay a marker gets, not a readout in the sidebar.
  const overlay = screen.getByRole("dialog", { name: "Picked location" });
  expect(overlay).toBeInTheDocument();
  expect(overlay.textContent).toContain("Picked Location");
  expect(overlay.querySelector(".live-map-marker-overlay-facts")?.textContent).toContain("X");
  expect(screen.getByRole("button", { name: "Teleport" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog", { name: "Picked location" })).toBeNull();
  expect(container.querySelector(".live-map-target")).toBeNull();
});

it("picks nothing past the map's teleport bounds", async () => {
  // World units equal map pixels here; teleports stop at the left half.
  const bounded = { ...map, width: 4096, height: 4096, minX: 0, maxX: 4096, minY: 0, maxY: 4096, teleportBounds: { minX: 0, maxX: 2048, minY: 0, maxY: 2048 } };
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [{ id: 1, type: "base", name: "Desert Home", base_type: "Sub-Fief", owner_name: "A", map: "HaggaBasin", partition_id: 1, x: 100, y: 100, z: 0 }],
    overlays: {}, capabilities: { bases: true }, map: bounded, maps: { HaggaBasin: bounded }, defaultMap: "HaggaBasin",
    partitions: [{ map: "HaggaBasin", partition_id: 1, name: "One", marker_count: 1 }]
  } as never);
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Desert Home" });
  const frame = container.querySelector(".live-map-frame")!;
  // Far past the bounds at any zoom the panel allows.
  fireEvent.doubleClick(frame, { clientX: 100000, clientY: 100000 });
  expect(screen.queryByRole("dialog", { name: "Picked location" })).toBeNull();
  fireEvent.doubleClick(frame, { clientX: 1, clientY: 1 });
  expect(screen.getByRole("dialog", { name: "Picked location" })).toBeInTheDocument();
});

it("snaps a player dragged past the teleport bounds back, without asking to teleport", async () => {
  const bounded = { ...map, width: 4096, height: 4096, minX: 0, maxX: 4096, minY: 0, maxY: 4096, teleportBounds: { minX: 0, maxX: 2048, minY: 0, maxY: 2048 } };
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [{ id: 500, action_player_id: "FLS500", type: "player", name: "Liet", online_status: "online", map: "HaggaBasin", partition_id: 1, x: 10, y: 10 }],
    overlays: {}, capabilities: { players: true }, map: bounded, maps: { HaggaBasin: bounded }, defaultMap: "HaggaBasin",
    partitions: [{ map: "HaggaBasin", partition_id: 1, name: "One", marker_count: 1 }]
  } as never);
  const confirmAction = vi.fn().mockResolvedValue(false);
  render(<LiveMapPanel onError={vi.fn()} confirmAction={confirmAction} waitForTask={vi.fn()} taskTechnicalDetails={vi.fn().mockReturnValue("")} onOpenBase={vi.fn()} onOpenVehicle={vi.fn()} />);
  const liet = await screen.findByRole("button", { name: "Player: Liet" });
  fireEvent.mouseDown(liet, { button: 0, clientX: 5, clientY: 5 });
  fireEvent.mouseUp(window, { clientX: 100000, clientY: 100000 });
  expect(confirmAction).not.toHaveBeenCalled();
  fireEvent.mouseDown(liet, { button: 0, clientX: 5, clientY: 5 });
  fireEvent.mouseUp(window, { clientX: 60, clientY: 60 });
  await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
});

it("shows a base owner and opens that exact base from the marker drawer", async () => {
  const onOpenBase = vi.fn();
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={onOpenBase}
    onOpenVehicle={vi.fn()}
  />);

  fireEvent.click(await screen.findByRole("button", { name: "Base: Desert Home" }));
  expect(screen.getByText("Sub-Fief")).toBeInTheDocument();
  expect(screen.getByText("Owner")).toBeInTheDocument();
  expect(screen.getByText("Chani")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open in Bases" }));
  await waitFor(() => expect(onOpenBase).toHaveBeenCalledWith("31573"));
});

it("hovering a marker previews the overlay, and leaving without clicking closes it", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  const marker = await screen.findByRole("button", { name: "Base: Desert Home" });
  expect(screen.queryByText("Chani")).not.toBeInTheDocument();

  fireEvent.mouseEnter(marker);
  expect(screen.getByText("Chani")).toBeInTheDocument();

  fireEvent.mouseLeave(marker);
  expect(screen.queryByText("Chani")).not.toBeInTheDocument();
});

it("lists what a point of interest yields on hover, and nothing for one without a group", async () => {
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [
      { id: "c1", type: "poi", name: "Cave", subtype: "Cave", subtypeLabel: "Cave", map: "HaggaBasin", partition_id: 1, x: 100, y: 100, z: 5, yieldGroup: "cave" },
      { id: "t1", type: "poi", name: "TradingPost", subtype: "TradingPost", subtypeLabel: "Trading Post", map: "HaggaBasin", partition_id: 1, x: 200, y: 200, z: 5, yieldGroup: "trade-post" },
      { id: "d1", type: "poi", name: "Dojo", subtype: "Dojo", subtypeLabel: "Dojo", map: "HaggaBasin", partition_id: 1, x: 300, y: 300, z: 5 }
    ],
    overlays: {},
    capabilities: { poi: true },
    poiYields: {
      cave: [{ id: "FremenComponent2", name: "Micro-sandwich Fabric", image: "/images/items/FremenComponent2.png" }, { id: "FremenComponent1", name: "EMF Generator" }],
      "trade-post": [{ name: "Vendor" }, { name: "Contract Board" }]
    },
    map,
    maps: { HaggaBasin: map },
    defaultMap: "HaggaBasin",
    partitions: [{ map: "HaggaBasin", partition_id: 1, name: "Sietch New", marker_count: 3 }]
  });
  renderPanel();

  const cave = await screen.findByRole("button", { name: "POI's: Cave" });
  expect(screen.queryByText("Found here")).not.toBeInTheDocument();
  fireEvent.mouseEnter(cave);
  const list = screen.getByText("Found here").parentElement!;
  expect(list.querySelectorAll("li")).toHaveLength(2);
  expect(screen.getByText("Micro-sandwich Fabric")).toBeInTheDocument();
  expect(screen.getByText("EMF Generator")).toBeInTheDocument();
  // A picture only where the API sent one.
  expect(list.querySelectorAll("img")).toHaveLength(1);
  expect(list.querySelector("img")).toHaveAttribute("src", "/images/items/FremenComponent2.png");
  fireEvent.mouseLeave(cave);
  expect(screen.queryByText("Found here")).not.toBeInTheDocument();

  const post = screen.getByRole("button", { name: "POI's: Trading Post" });
  fireEvent.mouseEnter(post);
  expect(screen.getByText("Vendor")).toBeInTheDocument();
  expect(screen.getByText("Contract Board")).toBeInTheDocument();
  fireEvent.mouseLeave(post);

  const dojo = screen.getByRole("button", { name: "POI's: Dojo" });
  fireEvent.mouseEnter(dojo);
  expect(screen.getByText("Dojo", { selector: "strong" })).toBeInTheDocument();
  expect(screen.queryByText("Found here")).not.toBeInTheDocument();
  fireEvent.mouseLeave(dojo);

  // Keyboard: Enter pins the overlay, which carries the same list.
  fireEvent.keyDown(cave, { key: "Enter" });
  expect(screen.getByText("Found here")).toBeInTheDocument();
});

it("shows player status beside the player name with distinct online and offline tones", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  const onlineMarker = await screen.findByRole("button", { name: "Player: Liet" });
  fireEvent.mouseEnter(onlineMarker);
  const onlineDialog = screen.getByRole("dialog", { name: "Player: Liet" });
  const onlineHeader = onlineDialog.querySelector(".live-map-marker-overlay-header");
  expect(onlineHeader?.querySelector("strong")?.textContent).toBe("Liet");
  expect(onlineHeader?.querySelector(".live-map-player-status.online")?.textContent).toBe("Online");
  expect(onlineDialog.querySelector(".live-map-marker-overlay-subtitle")).toBeNull();
  fireEvent.mouseLeave(onlineMarker);

  const offlineMarker = screen.getByRole("button", { name: "Player: Duncan" });
  fireEvent.mouseEnter(offlineMarker);
  const offlineDialog = screen.getByRole("dialog", { name: "Player: Duncan" });
  const offlineHeader = offlineDialog.querySelector(".live-map-marker-overlay-header");
  expect(offlineHeader?.querySelector("strong")?.textContent).toBe("Duncan");
  expect(offlineHeader?.querySelector(".live-map-player-status.offline")?.textContent).toBe("Offline");
  expect(offlineDialog.querySelector(".live-map-marker-overlay-subtitle")).toBeNull();
});

it("clicking pins the overlay open even after the mouse leaves, until a click lands outside every marker", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  const marker = await screen.findByRole("button", { name: "Base: Desert Home" });
  fireEvent.click(marker);
  fireEvent.mouseLeave(marker);
  expect(screen.getByText("Chani")).toBeInTheDocument();

  fireEvent.mouseDown(document.body);
  expect(screen.queryByText("Chani")).not.toBeInTheDocument();
});

it("the overlay's own close button unpins it without the outside-click needing to fire", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  const marker = await screen.findByRole("button", { name: "Base: Desert Home" });
  fireEvent.click(marker);
  expect(screen.getByText("Chani")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByText("Chani")).not.toBeInTheDocument();
});

it("clicking a second marker while one is pinned re-pins to the new marker instead of stacking both", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  fireEvent.click(await screen.findByRole("button", { name: "Base: Desert Home" }));
  expect(screen.getByText("Chani")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Base: Second Base" }));
  expect(screen.queryByText("Chani")).not.toBeInTheDocument();
  expect(screen.getByText("Paul")).toBeInTheDocument();
});

it("the Teleport picker only lists online players on the marker's own map and partition", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  fireEvent.click(await screen.findByRole("button", { name: "Base: Desert Home" }));
  fireEvent.click(screen.getByRole("button", { name: "Teleport" }));

  const select = screen.getByRole("combobox", { name: "Teleport destination player" });
  expect(select).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Liet" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Duncan" })).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Farok" })).not.toBeInTheDocument();
});

it("a static-pool marker with no partition of its own falls back to the partition currently being viewed, not every partition", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  fireEvent.click(await screen.findByRole("button", { name: "Active Spice Fields: Active Small Spice" }));
  fireEvent.click(screen.getByRole("button", { name: "Teleport" }));

  expect(screen.getByRole("option", { name: "Liet" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Farok" })).not.toBeInTheDocument();
});

it("strips the redundant category prefix from House Representative and Trainer names, since the subtitle already shows the category", async () => {
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  fireEvent.click(await screen.findByRole("button", { name: "House Representative: Vernius" }));
  expect(screen.getByText("Vernius")).toBeInTheDocument();
  expect(screen.queryByText("HouseRepresentativeVernius")).not.toBeInTheDocument();

  fireEvent.click(await screen.findByRole("button", { name: "Trainer: Bene Gesserit" }));
  expect(screen.getByText("Bene Gesserit")).toBeInTheDocument();
  expect(screen.queryByText("TrainerBeneGesserit")).not.toBeInTheDocument();
});

it("a vehicle overlay shows its Owner like a base does, and Open in Vehicles opens that exact vehicle", async () => {
  const onOpenVehicle = vi.fn();
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={onOpenVehicle}
  />);

  fireEvent.click(await screen.findByRole("button", { name: "Vehicle: Sandbike" }));
  expect(screen.getByText("Owner")).toBeInTheDocument();
  expect(screen.getByText("Stilgar")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Open in Vehicles" }));
  expect(onOpenVehicle).toHaveBeenCalledWith("900");
});

it("disables Teleport when no online player is inside the running map partition", async () => {
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [
      { id: 31573, type: "base", name: "Desert Home", base_type: "Sub-Fief", owner_name: "Chani", map: "HaggaBasin", partition_id: 1, x: 500, y: 500, z: 20 },
      { id: 501, type: "player", name: "Duncan", online_status: "offline", map: "HaggaBasin", partition_id: 1, x: 20, y: 20 }
    ],
    overlays: {},
    capabilities: { bases: true },
    map,
    maps: { HaggaBasin: map },
    defaultMap: "HaggaBasin",
    partitions: [{ map: "HaggaBasin", partition_id: 1, name: "Sietch New", marker_count: 2 }]
  });
  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  fireEvent.click(await screen.findByRole("button", { name: "Base: Desert Home" }));
  const teleport = screen.getByRole("button", { name: "Teleport" });
  expect(teleport).toBeDisabled();
  expect(teleport).toHaveAttribute("title", expect.stringMatching(/online player is already inside/i));
  expect(screen.queryByRole("combobox", { name: "Teleport destination player" })).not.toBeInTheDocument();
});

it("confirming a Teleport sends the picked player to the overlay marker's coordinates", async () => {
  const confirmAction = vi.fn().mockResolvedValue(true);
  const waitForTask = vi.fn().mockResolvedValue(fakeTask("succeeded"));
  vi.mocked(liveMapApi.teleportPlayer).mockResolvedValue({ task: fakeTask("running") });

  render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={confirmAction}
    waitForTask={waitForTask}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);

  fireEvent.click(await screen.findByRole("button", { name: "Base: Desert Home" }));
  fireEvent.click(screen.getByRole("button", { name: "Teleport" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

  await waitFor(() => expect(confirmAction).toHaveBeenCalled());
  expect(confirmAction.mock.calls[0][0]).toMatch(/Teleport Liet to Desert Home/);

  await waitFor(() => expect(liveMapApi.teleportPlayer).toHaveBeenCalledWith({
    playerId: "FLS500",
    x: 500,
    y: 500,
    z: 20,
    partitionId: 1,
    yaw: 0,
    online: true
  }));
  await waitFor(() => expect(waitForTask).toHaveBeenCalledWith(fakeTask("running")));
  expect(await screen.findByText(/Liet was teleported to Desert Home/)).toBeInTheDocument();
});

function renderPanel() {
  return render(<LiveMapPanel
    onError={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    onOpenBase={vi.fn()}
    onOpenVehicle={vi.fn()}
  />);
}

it("fits the map to its heading and closes the layers only when switching to a narrow viewport", () => {
  const narrow = new EventTarget();
  vi.stubGlobal("matchMedia", (query: string) => query === "(max-width: 760px)" ? narrow : { matches: false });
  try {
    vi.mocked(liveMapApi.markers).mockImplementationOnce(() => new Promise(() => {}));
    const { container, unmount } = renderPanel();
    const card = container.querySelector<HTMLElement>(".sp-live")!;
    const layers = screen.getByRole("button", { name: "Layers" });
    expect(layers).toHaveAttribute("aria-expanded", "true");
    act(() => { narrow.dispatchEvent(Object.assign(new Event("change"), { matches: true })); });
    expect(layers).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(layers);
    Object.defineProperty(card, "offsetTop", { value: 281 });
    fireEvent.resize(window);
    expect(card.style.getPropertyValue("--sp-live-offset")).toBe("281px");
    expect(layers).toHaveAttribute("aria-expanded", "true");
    unmount();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps one loading status by the title on compact screens and skips empty selectors", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-height") }));
  try {
    vi.mocked(liveMapApi.markers).mockImplementationOnce(() => new Promise(() => {}));
    const { container, unmount } = renderPanel();
    expect(screen.getByText("Loading Map").closest(".sp-page-head")).not.toBeNull();
    expect(container.querySelector(".sp-live-progress")).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Map" })).toBeNull();
    expect(screen.queryByRole("button", { name: "No Partition" })).toBeNull();
    unmount();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("tracks the first request and map image without covering a later refresh", async () => {
  const initial = { map: { ...map, image: "/images/maps/hagga.png" }, rows: [], partitions: [] };
  let resolve!: () => void;
  const pending = () => new Promise<typeof initial>((done) => { resolve = () => done(initial); });
  vi.mocked(liveMapApi.markers).mockImplementationOnce(() => pending() as never);
  const { container } = renderPanel();
  expect(screen.getByText("Loading Map")).toBeVisible();
  expect(container.querySelectorAll(".sp-loading-status[role=status]")).toHaveLength(1);
  await act(async () => resolve());
  expect(screen.getByText("Loading Map Image")).toBeVisible();
  fireEvent.load(container.querySelector(".live-map-image")!);
  expect(container.querySelector(".sp-live-progress")).toBeNull();
  vi.mocked(liveMapApi.markers).mockImplementationOnce(() => pending() as never);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(screen.getByRole("button", { name: "Refreshing…" })).toBeDisabled();
  expect(container.querySelector(".sp-live-progress")).toBeNull();
  await act(async () => resolve());
  expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
});

it("stops waiting after a failed request and lets Refresh retry a failed map image", async () => {
  const initial = { map: { ...map, image: "/images/maps/hagga.png" }, rows: [], partitions: [] };
  vi.mocked(liveMapApi.markers).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(initial as never);
  const { container } = renderPanel();
  expect(await screen.findByText(/Map unavailable/)).toBeVisible();
  expect(screen.queryByText("Loading Map")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Loading Map Image");
  const original = container.querySelector(".live-map-image")!;
  fireEvent.error(original);
  expect(screen.getByText(/Map image unavailable/)).toBeVisible();
  expect(screen.getByText(/Map image unavailable/).closest(".sp-live-progress, .sp-page-head")).not.toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Refresh" })); });
  const retried = container.querySelector(".live-map-image")!;
  expect(retried).not.toBe(original);
  fireEvent.load(retried);
  expect(screen.queryByText(/Map image unavailable/)).toBeNull();
  expect(container.querySelector(".sp-live-progress")).toBeNull();
});

it("offers no All Partitions choice -- a real partition is always selected", async () => {
  renderPanel();
  await screen.findByRole("button", { name: "Base: Desert Home" });

  // The button names the partition in view; its menu holds only real ones.
  fireEvent.click(partitionButton());
  const options = screen.getAllByRole("menuitemradio");
  expect(options.some((option) => /all partitions/i.test(option.textContent || ""))).toBe(false);
  expect(options.filter((option) => option.getAttribute("aria-checked") === "true")).toHaveLength(1);
  expect(options.find((option) => option.getAttribute("aria-checked") === "true")).toHaveTextContent("Partition 1,");
});

it("falls back to an available partition when the map's default is not one of them", async () => {
  // The invariant that matters now that there is no neutral "All Partitions"
  // entry: whatever the select shows must be one of the options, never an
  // unmatched value that leaves it blank while the markers filter by something
  // else. Here the map asks for partition 1 and the farm only serves 7.
  const moved = { ...map, defaultPartitionId: 1 };
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [{ id: 31573, type: "base", name: "Desert Home", base_type: "Sub-Fief", owner_name: "Chani", map: "HaggaBasin", partition_id: 7, x: 500, y: 500, z: 20 }],
    overlays: {},
    capabilities: { bases: true },
    map: moved,
    maps: { HaggaBasin: moved },
    defaultMap: "HaggaBasin",
    partitions: [{ map: "HaggaBasin", partition_id: 7, name: "Sietch Tabr", marker_count: 1 }]
  } as never);

  renderPanel();
  await screen.findByRole("button", { name: "Base: Desert Home" });

  await waitFor(() => expect(document.querySelector(".sp-live-top [aria-haspopup=menu]")).toHaveTextContent("Sietch Tabr"));
  fireEvent.click(partitionButton());
  expect(screen.getByRole("menuitemradio")).toHaveAttribute("aria-checked", "true");
});

it("keeps supported ore filters visible before rediscovery and uses player-facing names", async () => {
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [],
    overlays: {},
    capabilities: { ore: true },
    knownSubtypes: { ore: ["AzuriteOre", "JasmiumOre", "StravidiumOre", "TitaniumOre"] },
    subtypeLabels: { ore: { AzuriteOre: "Copper", JasmiumOre: "Jasmium", StravidiumOre: "Stravidium", TitaniumOre: "Titanium" } },
    map,
    maps: { HaggaBasin: map },
    defaultMap: "HaggaBasin",
    partitions: [{ map: "HaggaBasin", partition_id: 1, name: "Sietch New", marker_count: 0 }]
  });
  const { container } = renderPanel();
  const label = await screen.findByText("Ores & Metals");
  expect(label.parentElement?.textContent).toContain("0");
  fireEvent.click(label.parentElement!.querySelector("button")!);
  const oreGroup = screen.getByText("Ore");
  fireEvent.click(oreGroup.parentElement!.querySelector("button")!);
  expect(screen.getByText("Copper")).toBeInTheDocument();
  expect(screen.getByText("Jasmium")).toBeInTheDocument();
  expect(screen.getByText("Stravidium")).toBeInTheDocument();
  expect(screen.getByText("Titanium")).toBeInTheDocument();
  expect(container.querySelectorAll(".live-map-layer-sub").length).toBe(4);
});

// jsdom has no ResizeObserver, and the sector-grid label effect observes the
// map frame with one. No Hagga Basin test reaches that effect, so nothing here
// needed it before.
if (!("ResizeObserver" in globalThis)) {
  (globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Every fixture above is Hagga Basin, so the Deep Desert half of this panel --
// the sector grid, its toggle, the terrain gate and the Terrain readout -- had
// no panel-level coverage at all.
const deepDesert = {
  key: "DeepDesert",
  label: "The Deep Desert",
  actorMap: "DeepDesert",
  image: "/images/maps/deep-desert.png",
  width: 4096,
  height: 4096,
  minX: -1268450,
  maxX: 1158400,
  minY: -1261434,
  maxY: 1165416,
  flipY: false,
  defaultPartitionId: 8
};

function useDeepDesert(extra: Record<string, unknown> = {}) {
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [
      { id: 4242, type: "base", name: "Sietch Tabr", base_type: "Sub-Fief", owner_name: "Stilgar", map: "DeepDesert", partition_id: 8, x: -52656, y: -52066, z: 30 }
    ],
    overlays: {},
    capabilities: { bases: true },
    map: deepDesert,
    maps: { DeepDesert: deepDesert },
    defaultMap: "DeepDesert",
    partitions: [{ map: "DeepDesert", partition_id: 8, name: "PvP", marker_count: 1 }],
    ...extra
  } as never);
}

// Polar Sink (game update 1.6.0) is configured ahead of the server; its tab
// must stay hidden until a PolarCap_1 partition exists.
const polarSink = { ...map, key: "PolarCap", label: "Polar Sink", actorMap: "PolarCap_1", defaultPartitionId: 0, requiresPartition: true };

it("hides a map that requires a partition until one exists, then shows its tab", async () => {
  const base = await vi.mocked(liveMapApi.markers)() as unknown as Record<string, unknown>;
  vi.mocked(liveMapApi.markers).mockResolvedValue({ ...base, maps: { HaggaBasin: map, PolarCap: polarSink } } as never);
  const first = renderPanel();
  await screen.findByRole("tab", { name: "Hagga Basin" });
  expect(screen.queryByRole("tab", { name: "Polar Sink" })).not.toBeInTheDocument();
  first.unmount();

  vi.mocked(liveMapApi.markers).mockResolvedValue({
    ...base,
    maps: { HaggaBasin: map, PolarCap: polarSink },
    partitions: [...(base.partitions as unknown[]), { map: "PolarCap_1", partition_id: 70, name: "Polar Sink", marker_count: 0 }]
  } as never);
  renderPanel();
  expect(await screen.findByRole("tab", { name: "Polar Sink" })).toBeInTheDocument();
});

it("draws the Polar Sink ice shelf over the map and lets the legend switch it off", async () => {
  const iceMap = { ...polarSink, image: "/images/maps/polar-sink.webp", iceShelfImage: "/images/maps/polar-sink-ice-shelf.webp" };
  const base = await vi.mocked(liveMapApi.markers)() as unknown as Record<string, unknown>;
  vi.mocked(liveMapApi.markers).mockImplementation(async (key) => ({
    ...base,
    map: key === "PolarCap" ? iceMap : map,
    maps: { HaggaBasin: map, PolarCap: iceMap },
    partitions: [...(base.partitions as unknown[]), { map: "PolarCap_1", partition_id: 70, name: "Polar Sink", marker_count: 0 }]
  }) as never);
  const { container } = renderPanel();

  // Not on a map without the layer.
  const tab = await screen.findByRole("tab", { name: "Polar Sink" });
  expect(screen.queryByRole("checkbox", { name: "Ice Shelf" })).toBeNull();
  expect(container.querySelector(".live-map-ice-shelf")).toBeNull();

  fireEvent.click(tab);
  const toggle = await screen.findByRole("checkbox", { name: "Ice Shelf" });
  expect(toggle).toBeChecked();
  const images = () => [...container.querySelectorAll("img.live-map-image")].map((img) => img.getAttribute("src"));
  // Drawn after the map image, so it sits on top.
  expect(images()).toEqual(["/images/maps/polar-sink.webp", "/images/maps/polar-sink-ice-shelf.webp"]);

  fireEvent.click(toggle);
  expect(images()).toEqual(["/images/maps/polar-sink.webp"]);
  fireEvent.click(toggle);
  expect(images()).toHaveLength(2);
});

it("outlines the Polar Sink regions and lets the legend switch them off", async () => {
  const regionMap = { ...polarSink, regions: [{ areaId: 1, name: "Ice Cap", label: [0, 0], points: [[-100, -100], [100, -100], [0, 100]] }] };
  const base = await vi.mocked(liveMapApi.markers)() as unknown as Record<string, unknown>;
  vi.mocked(liveMapApi.markers).mockImplementation(async (key) => ({
    ...base,
    map: key === "PolarCap" ? regionMap : map,
    maps: { HaggaBasin: map, PolarCap: regionMap },
    partitions: [...(base.partitions as unknown[]), { map: "PolarCap_1", partition_id: 70, name: "Polar Sink", marker_count: 0 }]
  }) as never);
  const { container } = renderPanel();
  const tab = await screen.findByRole("tab", { name: "Polar Sink" });
  expect(screen.queryByRole("checkbox", { name: "Regions" })).toBeNull();

  fireEvent.click(tab);
  const toggle = await screen.findByRole("checkbox", { name: "Regions" });
  expect(toggle).toBeChecked();
  expect(container.querySelector(".live-map-regions text")?.textContent).toBe("Ice Cap");
  fireEvent.click(toggle);
  expect(container.querySelector(".live-map-regions")).toBeNull();
});

it("labels an offline dynamic Deep Desert as saved data and keeps teleport unavailable", async () => {
  useDeepDesert({
    partitions: [{ map: "DeepDesert", partition_id: 8, name: "PvP", marker_count: 1, alive: false, ready: false }]
  });
  renderPanel();

  fireEvent.click(await screen.findByRole("button", { name: "Base: Sietch Tabr" }));
  expect(screen.getByText("Partition Status")).toBeInTheDocument();
  expect(screen.getByText("Offline")).toBeInTheDocument();
  expect(screen.getByText("Saved Map Data")).toBeInTheDocument();
  expect(screen.getByText(/normal in-game travel starts the partition/i)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Teleport" })).toBeDisabled();
});

it("draws the sector grid on the Deep Desert, with a full 9x9 of labels", async () => {
  useDeepDesert({ coriolisLayout: 3 });
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  const grid = container.querySelector("svg.live-map-sector-grid");
  expect(grid).not.toBeNull();
  // 10 lines each way, and a label per cell.
  expect(grid!.querySelectorAll("line")).toHaveLength(20);
  expect(grid!.querySelectorAll("text")).toHaveLength(81);
  // The corners the game's own map art carries, the letter running up the screen.
  const labels = [...grid!.querySelectorAll("text")].map((node) => node.textContent);
  expect(labels).toContain("A1");
  expect(labels).toContain("I9");
});

it("hides the grid when the Sector Grid toggle is switched off", async () => {
  useDeepDesert({ coriolisLayout: 3 });
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  const toggle = screen.getByRole("checkbox", { name: "Sector Grid" });
  // On by default: the terrain carries no grid of its own.
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  expect(toggle).not.toBeChecked();
  expect(container.querySelector("svg.live-map-sector-grid")).toBeNull();
});

it("offers no sector grid on Hagga Basin, which has no lettered sectors", async () => {
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Desert Home" });
  expect(screen.queryByRole("checkbox", { name: "Sector Grid" })).toBeNull();
  expect(container.querySelector("svg.live-map-sector-grid")).toBeNull();
});

it("falls back to the flat image and says so when the layout is unknown", async () => {
  useDeepDesert({ coriolisLayout: null });
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  expect(container.querySelector("img.live-map-image")).not.toBeNull();
  expect(screen.getByText("Flat Map (Layout Unknown)")).toBeInTheDocument();
});

it("capitalizes the stale Coriolis seed status", async () => {
  useDeepDesert({ coriolisSeed: null, coriolisSeedStaleSince: "2026-09-01T05:00:00.000Z" });
  renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  expect(screen.getByText("Awaiting Restart")).toBeInTheDocument();
});

it("reports the layout once one is known", async () => {
  useDeepDesert({ coriolisLayout: 3 });
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });
  // The canvas mounts before its asynchronously loaded terrain is ready. Wait
  // for the readiness signal reflected by removal of the temporary flat image,
  // rather than merely observing the canvas element and racing onReady().
  await waitFor(() => expect(container.querySelector("img.live-map-image")).toBeNull());
  expect(screen.queryByText("Preparing 3D Terrain")).toBeNull();
  expect(container.querySelector("canvas.live-map-terrain")).not.toBeNull();
  expect(screen.getByText("Layout 3")).toBeInTheDocument();
});

// Finding 9: the API caps the layout at 63 so a future Layout_12 is reported
// truthfully rather than nulled, but only 0-11 ship meshes. The render gate and
// the readout used to decide separately, so an unshipped layout drew the flat
// image while the strip announced it as rendered.
it("says a layout it cannot draw is not shipped, rather than claiming it rendered", async () => {
  useDeepDesert({ coriolisLayout: 12 });
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  expect(container.querySelector("img.live-map-image")).not.toBeNull();
  expect(container.querySelector("canvas.live-map-terrain")).toBeNull();
  expect(screen.getByText("Flat Map (Layout 12 Not Shipped)")).toBeInTheDocument();
  expect(screen.queryByText("layout 12")).toBeNull();
});

// Finding 8 was that the overlay drew a second 9x9 grid about a third of a cell
// off the one burned into the flat PNG. That was the bounds being ~8% too wide,
// not the overlay: with the rect corrected to the square the image covers, the
// two coincide and the overlay is welcome on the fallback again -- it carries
// crisp, zoom-stable labels the picture cannot.
it("still draws the grid over the flat image, now that the two agree", async () => {
  useDeepDesert({ coriolisLayout: null });
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  expect(container.querySelector("img.live-map-image")).not.toBeNull();
  expect(container.querySelector("svg.live-map-sector-grid")).not.toBeNull();
  expect(screen.getByRole("checkbox", { name: "Sector Grid" })).toBeInTheDocument();
});

// Elevation Lines is a shader effect, so it is offered only with the rendered
// terrain; Sector Grid draws over either. Both sit in one group above the legend.
it("groups Elevation Lines with Sector Grid, above the marker legend", async () => {
  useDeepDesert({ coriolisLayout: 3 });
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  const grid = screen.getByRole("checkbox", { name: "Sector Grid" }).closest(".live-map-overlay-group");
  const elevation = screen.getByRole("checkbox", { name: "Elevation Lines" }).closest(".live-map-overlay-group");
  expect(grid).not.toBeNull();
  expect(elevation).toBe(grid);

  // ...and a marker layer is outside that group, so the divider separates them.
  const group = container.querySelector(".live-map-overlay-group");
  const markerRows = [...container.querySelectorAll(".live-map-layer")].filter((row) => !group?.contains(row));
  expect(markerRows.length).toBeGreaterThan(0);
});

it("offers Elevation Lines only while the terrain canvas is the one drawing", async () => {
  useDeepDesert({ coriolisLayout: 3 });
  renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });
  const toggle = screen.getByRole("checkbox", { name: "Elevation Lines" });
  expect(toggle).toBeInTheDocument();
  expect(toggle).not.toBeChecked();
});

it("hides Elevation Lines when the map has fallen back to the flat image", async () => {
  useDeepDesert({ coriolisLayout: null });
  renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  expect(screen.queryByRole("checkbox", { name: "Elevation Lines" })).toBeNull();
  // ...while the grid, which is drawn over either, stays available.
  expect(screen.getByRole("checkbox", { name: "Sector Grid" })).toBeInTheDocument();
});

// Finding 5 of the branch review: the grid geometry was rebuilt on every render
// and is a dependency of the label-placement effect, so the scroll listener and
// the ResizeObserver were torn down and re-added on every marker hover and
// every five-second poll.
it("does not re-subscribe the grid's scroll listener on an unrelated re-render", async () => {
  useDeepDesert({ coriolisLayout: 3 });
  const { container } = renderPanel();
  const marker = await screen.findByRole("button", { name: "Base: Sietch Tabr" });
  const frame = container.querySelector(".live-map-frame") as HTMLDivElement;
  expect(frame).not.toBeNull();

  // Watch this one element rather than HTMLDivElement.prototype, and watch it
  // only once mounting has settled. Counting every div's scroll listeners from
  // a snapshot taken mid-mount made this flaky: anything subscribing later, for
  // any reason, looked like the grid re-subscribing.
  //
  // Removals are the assertion because a re-subscription cannot avoid one --
  // React tears an effect down before running it again -- so a removal means
  // churn and nothing else can fake it.
  const removed: string[] = [];
  const realRemove = frame.removeEventListener.bind(frame);
  frame.removeEventListener = ((type: string, ...rest: unknown[]) => {
    if (type === "scroll") removed.push(type);
    return (realRemove as (...args: unknown[]) => void)(type, ...rest);
  }) as typeof frame.removeEventListener;

  try {
    // Re-renders that have nothing to do with the map, the zoom or the grid.
    fireEvent.mouseEnter(marker);
    fireEvent.mouseLeave(marker);
    fireEvent.mouseEnter(marker);
    fireEvent.mouseLeave(marker);

    expect(removed).toEqual([]);
  } finally {
    delete (frame as Partial<HTMLDivElement>).removeEventListener;
  }
});

// Finding 7: the canvas is mounted well before it can paint -- the shared
// library alone is 6.4 MB -- so dropping the flat image when the lazy chunk
// resolved left a window with neither, markers floating over bare background.
it("keeps the flat image up until the terrain reports it can paint", async () => {
  terrain.signalsReady = false;
  useDeepDesert({ coriolisLayout: 3 });
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  expect(await screen.findByText("Preparing 3D Terrain")).toBeVisible();
  // Canvas mounted, but nothing on it yet -- the image is still carrying the map.
  expect(container.querySelector("canvas.live-map-terrain")).not.toBeNull();
  expect(container.querySelector("img.live-map-image")).not.toBeNull();
});

it("drops the flat image once the terrain has painted", async () => {
  useDeepDesert({ coriolisLayout: 3 });
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });

  await waitFor(() => expect(container.querySelector("img.live-map-image")).toBeNull());
  expect(container.querySelector("canvas.live-map-terrain")).not.toBeNull();
});

// ---- 3D: tilt, rotation, and markers placed by projection --------------------

/** jsdom lays nothing out, so the frame has no size until it is given one. */
function sizeFrame(container: HTMLElement, width = 800, height = 600) {
  const frame = container.querySelector(".live-map-frame") as HTMLDivElement;
  Object.defineProperty(frame, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(frame, "clientHeight", { configurable: true, value: height });
  return frame;
}

function useTwoHeights() {
  useDeepDesert({
    coriolisLayout: 3,
    rows: [
      { id: 1, type: "base", name: "Low", base_type: "Sub-Fief", owner_name: "A", map: "DeepDesert", partition_id: 8, x: -52656, y: -52066, z: 200 },
      { id: 2, type: "base", name: "High", base_type: "Sub-Fief", owner_name: "B", map: "DeepDesert", partition_id: 8, x: -52656, y: -52066, z: 20000 }
    ]
  });
}

it("draws Hagga Basin's detail tiles only once its base image is magnified, and never on the Deep Desert", async () => {
  const hagga = { ...map, image: "/images/maps/hagga-basin.webp", width: 4096, height: 4096, minX: -469392, maxX: 367792, minY: -469392, maxY: 367792 };
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [{ id: 1, type: "base", name: "Desert Home", base_type: "Sub-Fief", owner_name: "A", map: "HaggaBasin", partition_id: 1, x: 0, y: 0, z: 0 }],
    overlays: {}, capabilities: { bases: true }, map: hagga, maps: { HaggaBasin: hagga }, defaultMap: "HaggaBasin",
    partitions: [{ map: "HaggaBasin", partition_id: 1, name: "One", marker_count: 1 }]
  } as never);
  const first = renderPanel();
  await screen.findByRole("button", { name: "Base: Desert Home" });
  sizeFrame(first.container);
  const canvasWidth = (container: HTMLElement) => (container.querySelector(".live-map-canvas") as HTMLElement).style.width;
  // The first look covers the frame; Fit Map then shows the whole map. At both, the base image is all there is.
  await waitFor(() => expect(canvasWidth(first.container)).toBe("800px"));
  fireEvent.click(screen.getByRole("button", { name: "Fit Map" }));
  await waitFor(() => expect(canvasWidth(first.container)).toBe("600px"));
  expect(first.container.querySelector("img.live-map-image")).not.toBeNull();
  expect(first.container.querySelectorAll("img.live-map-tile")).toHaveLength(0);
  fireEvent.change(screen.getByRole("slider", { name: "Zoom" }), { target: { value: "100" } });
  await waitFor(() => expect(first.container.querySelectorAll("img.live-map-tile").length).toBeGreaterThan(0));
  expect(first.container.querySelector("img.live-map-image")).not.toBeNull();
  // Screen readers hear the zoom, not the slider's position.
  expect(screen.getByRole("slider", { name: "Zoom" }).getAttribute("aria-valuetext")).toBe("600%");
  // The limit is Hagga's own: 4096 px at 6x, not 8x.
  expect(canvasWidth(first.container)).toBe("24576px");
  first.unmount();

  useDeepDesert({ coriolisLayout: null });
  const second = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });
  sizeFrame(second.container);
  await waitFor(() => expect(canvasWidth(second.container)).toBe("800px"));
  fireEvent.change(screen.getByRole("slider", { name: "Zoom" }), { target: { value: "100" } });
  await waitFor(() => expect(canvasWidth(second.container)).toBe("32768px"));
  expect(second.container.querySelectorAll("img.live-map-tile")).toHaveLength(0);
});

it("draws Hagga Basin's hazards as areas in place of their markers, with the Hazard Zones layer", async () => {
  const hagga = { ...map, image: "/images/maps/hagga-basin.webp", width: 4096, height: 4096, minX: -469392, maxX: 367792, minY: -469392, maxY: 367792 };
  vi.mocked(liveMapApi.markers).mockResolvedValue({
    rows: [
      { id: 1, type: "base", name: "Desert Home", base_type: "Sub-Fief", owner_name: "A", map: "HaggaBasin", partition_id: 1, x: 0, y: 0, z: 0 },
      { id: 2, type: "hazard", name: "Hazard_Drumsand", subtype: "Hazard_Drumsand", map: "HaggaBasin", x: 154732, y: 14877, z: 0 }
    ],
    overlays: {}, capabilities: { bases: true, hazard: true }, map: hagga, maps: { HaggaBasin: hagga }, defaultMap: "HaggaBasin",
    knownSubtypes: { hazard: ["Hazard_Drumsand", "Hazard_Quicksand", "Hazard_Radiation"] },
    partitions: [{ map: "HaggaBasin", partition_id: 1, name: "One", marker_count: 1 }]
  } as never);
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Desert Home" });
  // Off by default, like the markers were.
  expect(container.querySelector("svg.live-map-hazards")).toBeNull();
  const hazardRow = [...container.querySelectorAll(".live-map-layer")].find((row) => row.textContent?.startsWith("Hazard Zones"))!;
  fireEvent.click(hazardRow.querySelector("input[type=checkbox]")!);
  await waitFor(() => expect(container.querySelector("svg.live-map-hazards")).not.toBeNull());
  expect(container.querySelector(".live-map-hazards .hazard-drumsand")).not.toBeNull();
  expect(screen.queryByRole("button", { name: /^Hazard Zones?:/ })).toBeNull();
  // The legend counts and draws the areas, not the one marker.
  expect(hazardRow.querySelector(".muted")!.textContent).toBe("150");
  fireEvent.click(hazardRow.querySelector("button.live-map-layer-expand")!);
  const subRow = (name: RegExp) => [...container.querySelectorAll(".live-map-layer-sub")].find((row) => name.test(row.textContent || ""))!;
  expect([/Drumsand/, /Quicksand/, /Radiation/].map((name) => [subRow(name).querySelector(".muted")!.textContent, subRow(name).querySelector(".live-map-legend-dot")!.className.match(/hazard-area-\w+/)?.[0]]))
    .toEqual([["34", "hazard-area-drumsand"], ["113", "hazard-area-quicksand"], ["3", "hazard-area-radiation"]]);
  // A sub-type switches its own kind off.
  const drumRow = subRow(/Drumsand/);
  fireEvent.click(drumRow.querySelector("input[type=checkbox]")!);
  await waitFor(() => expect(container.querySelector(".live-map-hazards .hazard-drumsand")).toBeNull());
  expect(container.querySelector(".live-map-hazards .hazard-quicksand")).not.toBeNull();
});

it("offers tilt only while the rendered terrain is drawing", async () => {
  // Hagga Basin: a flat image, which cannot tilt.
  const hagga = renderPanel();
  await screen.findByRole("button", { name: "Base: Desert Home" });
  expect(screen.queryByRole("slider", { name: "Tilt" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Top-Down" })).toBeNull();
  hagga.unmount();

  // Deep Desert, terrain mounted but not painting yet.
  terrain.signalsReady = false;
  useDeepDesert({ coriolisLayout: 3 });
  const waiting = renderPanel();
  await screen.findByRole("button", { name: "Base: Sietch Tabr" });
  expect(screen.queryByRole("slider", { name: "Tilt" })).toBeNull();
  waiting.unmount();

  terrain.signalsReady = true;
  renderPanel();
  expect(await screen.findByRole("slider", { name: "Tilt" })).toHaveValue("0");
  // Nothing to reset while the view is already top-down.
  expect(screen.getByRole("button", { name: "Top-Down" })).toBeDisabled();
});

it("places markers by height once tilted, and exactly as before while top-down", async () => {
  useTwoHeights();
  const { container } = renderPanel();
  const low = await screen.findByRole("button", { name: "Base: Low" });
  const high = screen.getByRole("button", { name: "Base: High" });
  const slider = await screen.findByRole("slider", { name: "Tilt" });
  sizeFrame(container);

  // Top-down: two markers over the same ground sit on the same pixel, whatever their height.
  expect(low.style.top).toBe(high.style.top);
  expect(low.style.left).toBe(high.style.left);
  const flatTop = parseFloat(low.style.top);

  fireEvent.change(slider, { target: { value: "45" } });
  // Tilted: the higher one is drawn further up the screen, by its height.
  expect(parseFloat(high.style.top)).toBeLessThan(parseFloat(low.style.top) - 1);
  expect(terrain.props.at(-1)!.tilt).toBeCloseTo(Math.PI / 4, 9);

  // Back to top-down: back to the very same position.
  fireEvent.click(screen.getByRole("button", { name: "Top-Down" }));
  expect(parseFloat(low.style.top)).toBe(flatTop);
  expect(high.style.top).toBe(low.style.top);
  expect(terrain.props.at(-1)).toMatchObject({ tilt: 0, yaw: 0 });
});

it("picks a location from the terrain under the cursor when tilted", async () => {
  useTwoHeights();
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Low" });
  const slider = await screen.findByRole("slider", { name: "Tilt" });
  const frame = sizeFrame(container);
  fireEvent.change(slider, { target: { value: "50" } });
  // The map is narrower than the frame, so the CSS centres it; tilted, the terrain still spans the frame.
  const canvas = container.querySelector(".live-map-canvas") as HTMLDivElement;
  const margin = (800 - parseFloat(canvas.style.width)) / 2;
  expect(margin).toBeGreaterThan(0);
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(margin, 0, 800 - 2 * margin, 600));

  terrain.picked = { x: -60000, y: -40000, z: 15000 };
  terrain.pickCalls.length = 0;
  fireEvent.doubleClick(frame, { clientX: 120, clientY: 90 });
  expect(terrain.pickCalls).toEqual([[120, 90]]);
  const overlay = screen.getByRole("dialog", { name: "Picked location" });
  expect(overlay).toHaveTextContent("-60000");
  expect(overlay).toHaveTextContent("-40000");
});

it("picks nothing past the edge of the map, which a tilted view runs beyond", async () => {
  useTwoHeights();
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Low" });
  const slider = await screen.findByRole("slider", { name: "Tilt" });
  const frame = sizeFrame(container);
  fireEvent.change(slider, { target: { value: "50" } });

  terrain.picked = { x: deepDesert.maxX + 5000, y: -40000, z: 3000 };
  fireEvent.doubleClick(frame, { clientX: 120, clientY: 90 });
  expect(screen.queryByRole("dialog", { name: "Picked location" })).toBeNull();
});

it("falls back to the sand under the cursor where the terrain cannot be read", async () => {
  useTwoHeights();
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Low" });
  const slider = await screen.findByRole("slider", { name: "Tilt" });
  const frame = sizeFrame(container);
  fireEvent.change(slider, { target: { value: "50" } });

  terrain.picked = null;
  // The centre of the view is the camera's centre, at the pivot height the sand sits at.
  fireEvent.doubleClick(frame, { clientX: 400, clientY: 300 });
  const overlay = screen.getByRole("dialog", { name: "Picked location" });
  const numbers = [...overlay.querySelectorAll("strong")].map((node) => Number(node.textContent));
  expect(numbers.filter(Number.isFinite).length).toBeGreaterThanOrEqual(2);
});

it("tilts and rotates on a right-drag, and leaves a left-drag panning", async () => {
  useTwoHeights();
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Low" });
  const slider = await screen.findByRole("slider", { name: "Tilt" });
  const frame = sizeFrame(container);

  // Left-drag: no tilt.
  fireEvent.mouseDown(frame, { button: 0, clientX: 300, clientY: 300 });
  fireEvent.mouseMove(frame, { clientX: 340, clientY: 200 });
  fireEvent.mouseUp(frame);
  expect(slider).toHaveValue("0");

  // Right-drag up 100 px leans the map back 30 degrees; across 50 px turns it 15.
  fireEvent.mouseDown(frame, { button: 2, clientX: 300, clientY: 300 });
  fireEvent.mouseMove(frame, { clientX: 350, clientY: 200 });
  fireEvent.mouseUp(frame);
  expect(slider).toHaveValue("30");
  expect(terrain.props.at(-1)!.yaw).toBeCloseTo((15 * Math.PI) / 180, 9);

  // It stops at the limit rather than going past it.
  fireEvent.mouseDown(frame, { button: 2, clientX: 300, clientY: 300 });
  fireEvent.mouseMove(frame, { clientX: 300, clientY: -900 });
  fireEvent.mouseUp(frame);
  expect(slider).toHaveValue("60");
});

it("shows a compass only off top-down, which turns the view back to north", async () => {
  useTwoHeights();
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Low" });
  const slider = await screen.findByRole("slider", { name: "Tilt" });
  const frame = sizeFrame(container);
  expect(screen.queryByRole("button", { name: /^Facing/ })).toBeNull();

  // Across 300 px turns the view 90 degrees; up 100 px leans it back 30.
  fireEvent.mouseDown(frame, { button: 2, clientX: 300, clientY: 300 });
  fireEvent.mouseMove(frame, { clientX: 600, clientY: 200 });
  fireEvent.mouseUp(frame);
  fireEvent.click(screen.getByRole("button", { name: /^Facing E \(90°\)/ }));
  expect(terrain.props.at(-1)!.yaw).toBe(0);
  expect(slider).toHaveValue("30");
  expect(screen.getByRole("button", { name: /^Facing N \(0°\)/ })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Top-Down" }));
  expect(screen.queryByRole("button", { name: /^Facing/ })).toBeNull();
});

it("hands the sector grid's lines to the terrain while tilted, keeps its labels, and puts the flat one back after", async () => {
  useTwoHeights();
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Low" });
  const slider = await screen.findByRole("slider", { name: "Tilt" });
  sizeFrame(container);
  expect(container.querySelectorAll("svg.live-map-sector-grid line")).toHaveLength(20);

  fireEvent.change(slider, { target: { value: "45" } });
  const tilted = container.querySelector("svg.live-map-sector-grid.is-3d");
  expect(tilted).not.toBeNull();
  // The terrain draws the lines; the overlay keeps only the labels.
  expect(terrain.props.at(-1)!.sectorGrid).toBe(true);
  expect(container.querySelectorAll("svg.live-map-sector-grid line, svg.live-map-sector-grid path")).toHaveLength(0);
  expect(tilted!.querySelectorAll("text").length).toBeGreaterThan(0);
  // Sized to the viewport, not to the scaled map.
  expect(Number(tilted!.getAttribute("width"))).toBeGreaterThan(0);
  expect(Number(tilted!.getAttribute("width"))).toBeLessThanOrEqual(800);
  expect(tilted!.getAttribute("viewBox")).toBeNull();

  // The toggle still governs it.
  fireEvent.click(screen.getByRole("checkbox", { name: "Sector Grid" }));
  expect(container.querySelector("svg.live-map-sector-grid")).toBeNull();
  expect(terrain.props.at(-1)!.sectorGrid).toBe(false);
  fireEvent.click(screen.getByRole("checkbox", { name: "Sector Grid" }));

  fireEvent.click(screen.getByRole("button", { name: "Top-Down" }));
  expect(container.querySelector("svg.live-map-sector-grid.is-3d")).toBeNull();
  expect(container.querySelectorAll("svg.live-map-sector-grid line")).toHaveLength(20);
  expect(container.querySelectorAll("svg.live-map-sector-grid text")).toHaveLength(81);
});

it("hides a marker the tilted terrain stands in front of, but never top-down or while selected", async () => {
  useTwoHeights();
  // The fake terrain hides anything below 5,000: "Low" (z 200), not "High" (z 20,000).
  terrain.hidesBelow = 5000;
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Low" });
  const slider = await screen.findByRole("slider", { name: "Tilt" });
  sizeFrame(container);

  // Top-down nothing is behind anything.
  expect(screen.getByRole("button", { name: "Base: Low" })).toBeInTheDocument();

  fireEvent.change(slider, { target: { value: "45" } });
  expect(screen.queryByRole("button", { name: "Base: Low" })).toBeNull();
  expect(screen.getByRole("button", { name: "Base: High" })).toBeInTheDocument();

  // Back to top-down: it is back.
  fireEvent.click(screen.getByRole("button", { name: "Top-Down" }));
  const low = screen.getByRole("button", { name: "Base: Low" });

  // Selected, it stays through the tilt: its overlay is open on it.
  fireEvent.click(low);
  fireEvent.change(slider, { target: { value: "45" } });
  expect(screen.getByRole("button", { name: "Base: Low" })).toBeInTheDocument();
});

it("shows a marker the terrain is covering once it is searched for", async () => {
  useTwoHeights();
  terrain.hidesBelow = 5000;
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Low" });
  const slider = await screen.findByRole("slider", { name: "Tilt" });
  sizeFrame(container);
  fireEvent.change(slider, { target: { value: "45" } });
  expect(screen.queryByRole("button", { name: "Base: Low" })).toBeNull();

  // A search asks where it is: behind the rock is an answer.
  const search = screen.getByPlaceholderText("Find on Map");
  fireEvent.change(search, { target: { value: "Low" } });
  expect(screen.getByRole("button", { name: "Base: Low" })).toBeInTheDocument();

  fireEvent.change(search, { target: { value: "" } });
  expect(screen.queryByRole("button", { name: "Base: Low" })).toBeNull();
});

it("switches a whole layer from the panel and keeps the finer list below it", async () => {
  renderPanel();
  expect(await screen.findByRole("button", { name: "Base: Desert Home" })).toBeInTheDocument();
  const bases = screen.getByRole("switch", { name: "Bases" });
  expect(bases).toHaveAttribute("aria-checked", "true");
  fireEvent.click(bases);
  expect(screen.queryByRole("button", { name: "Base: Desert Home" })).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: /^Base/ })).not.toBeChecked();
  fireEvent.click(bases);
  expect(screen.getByRole("button", { name: "Base: Desert Home" })).toBeInTheDocument();
});

it("picks the place under a right-click", async () => {
  const { container } = renderPanel();
  await screen.findByRole("button", { name: "Base: Desert Home" });
  fireEvent.contextMenu(container.querySelector(".live-map-frame") as HTMLElement, { clientX: 10, clientY: 10 });
  expect(screen.getByRole("dialog", { name: "Picked location" })).toBeInTheDocument();
});

function presetMaps() {
  const maps = { HaggaBasin: map, DeepDesert: deepDesert, PolarCap: { ...polarSink, defaultPartitionId: 70 } };
  const partitions = Object.values(maps).map(m => ({ map: m.actorMap, partition_id: m.defaultPartitionId, name: m.label, marker_count: 1 }));
  const response = (key = "HaggaBasin") => {
    const current = maps[key as keyof typeof maps];
    return {
      map: current, maps, partitions, defaultMap: "HaggaBasin", capabilities: { shipwreck_active: true }, overlays: {},
      knownSubtypes: { vehicle: key === "PolarCap" ? ["PolarVehicle"] : ["Tank", "Sandbike"] },
      rows: [{ id: 1, type: "base" as const, name: current.label + " Home", map: current.actorMap, partition_id: current.defaultPartitionId, x: 10, y: 10 }]
    };
  };
  vi.mocked(liveMapApi.markers).mockImplementation(async key => response(key));
  return response;
}

it("saves several scopes at once, applies them on map switches, and discards cancelled edits", async () => {
  presetMaps();
  const { container } = renderPanel();
  const open = () => {
    fireEvent.click(screen.getByRole("button", { name: "Default layer settings" }));
    return within(screen.getByRole("dialog", { name: "Layer Presets" }));
  };
  const base = () => Array.from(container.querySelectorAll("label.live-map-layer"))
    .find(el => el.querySelector(".live-map-layer-label")?.textContent === "Base")?.querySelector("input");
  try {
    const dd = await screen.findByRole("tab", { name: "The Deep Desert" });
    const dialog = open();
    fireEvent.click(dialog.getByRole("checkbox", { name: "Base" }));
    fireEvent.click(dialog.getByRole("button", { name: "Polar Sink" }));
    fireEvent.click(await dialog.findByRole("button", { name: "Vehicle" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: "Polar Vehicle" }));
    expect(dialog.queryByText("Active Shipwrecks")).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Deep Desert" }));
    expect(await dialog.findByText("Active Shipwrecks")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Save Changes" }));
    expect(base()).not.toBeChecked();
    fireEvent.click(dd);
    await waitFor(() => expect(base()).toBeChecked());
    fireEvent.click(screen.getByRole("tab", { name: "Hagga Basin" }));
    await waitFor(() => expect(base()).not.toBeChecked());
    const again = open();
    fireEvent.click(again.getByText("Use Global Defaults"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(base()).not.toBeChecked();
    const revert = open();
    fireEvent.click(revert.getByText("Use Global Defaults"));
    fireEvent.click(revert.getByText("Save Changes"));
    expect(base()).toBeChecked();
    expect(JSON.parse(localStorage.getItem("duneLiveMapLayerPresets")!).PolarCap.filters.vehicle).toBe(false);
  } finally {
    localStorage.removeItem("duneLiveMapLayerPresets");
  }
});

it("ignores a late marker response after switching maps", async () => {
  const response = presetMaps();
  const { container } = renderPanel();
  const dd = await screen.findByRole("tab", { name: "The Deep Desert" });
  let finish!: (value: ReturnType<typeof response>) => void;
  vi.mocked(liveMapApi.markers).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(dd);
  fireEvent.click(screen.getByRole("tab", { name: "Polar Sink" }));
  const selection = () => partitionButton().textContent;
  await waitFor(() => expect(selection()).toContain("Polar Sink"));
  await act(async () => finish(response("DeepDesert")));
  expect(selection()).toContain("Polar Sink");
  expect(container.querySelector(".live-map-loading-overlay")).toBeNull();
});
