import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mapsApi } from "../../api/maps";
import { playersApi } from "../../api/players";
import { MapsPanel } from "./MapsPanel";
import { openWorld, rowOf } from "./mapsTestHelpers";

// Online player counts per map and per Sietch partition (feedback: show
// how many players are on each Sietch and on the other maps).

vi.mock("../../api/maps", () => ({
  mapsApi: new Proxy({} as Record<string, unknown>, {
    get: (target, prop: string) => {
      if (!target[prop]) {
        target[prop] = vi.fn().mockResolvedValue({
          stdout: "", exitCode: 0,
          rows: [], placements: [], tradeCenters: [], partitions: [], fields: [],
          partition: [], game: [], engine: [], global: [],
          capabilities: {}, values: {}, sampledAt: ""
        });
      }
      return target[prop];
    }
  })
}));
vi.mock("../../api/players", () => ({
  playersApi: {
    online: vi.fn().mockResolvedValue({ rows: [
      { partitionMap: "Survival_1", partition_id: 1 },
      { partitionMap: "Survival_1", partition_id: 31 },
      { partitionMap: "Survival_1", partition_id: 31 },
      { partitionMap: "SH_Arrakeen", partition_id: 40 }
    ] })
  }
}));
vi.mock("../../api/setup", () => ({ setupApi: new Proxy({} as Record<string, unknown>, {
  get: (target, prop: string) => {
    if (!target[prop]) target[prop] = vi.fn().mockResolvedValue({});
    return target[prop];
  }
}) }));
// runGatedRestart reads the queue status and the pending-write queues before it
// shows the dialog; none of them may reach the network from a component test.
vi.mock("../../api/server", () => ({
  serverApi: {
    restartQueue: vi.fn().mockResolvedValue(null),
    restart: vi.fn().mockResolvedValue({}),
    restartHistory: vi.fn().mockResolvedValue({ rows: [], lastBattlegroupRestart: null })
  }
}));
vi.mock("../../api/bases", () => ({ basesApi: new Proxy({} as Record<string, unknown>, {
  get: (target, prop: string) => {
    if (!target[prop]) target[prop] = vi.fn().mockResolvedValue(null);
    return target[prop];
  }
}) }));
vi.mock("../../api/vehicles", () => ({ vehiclesApi: new Proxy({} as Record<string, unknown>, {
  get: (target, prop: string) => {
    if (!target[prop]) target[prop] = vi.fn().mockResolvedValue(null);
    return target[prop];
  }
}) }));
vi.mock("../../lib/usePendingRefills", () => ({
  usePendingRefills: () => ({ pending: null, refresh: () => {} }),
  usePendingQueues: () => ({
    fuel: { pending: null, refresh: () => {} },
    water: { pending: null, refresh: () => {} },
    deletes: { pending: null, refresh: () => {} },
    vehicleDeletes: { pending: null, refresh: () => {} },
    permissions: { pending: null, refresh: () => {} }
  }),
  pendingRefillCountForMap: () => 0,
  pendingRefillCountForPartition: () => 0,
  vehicleDeleteCountForMap: () => 0,
  vehicleDeleteCountForPartition: () => 0,
  childAccessPieceCountForMap: () => 0,
  childAccessPieceCountForPartition: () => 0
}));

const TABLE = [
  "DIMENSION  DISPLAY NAME                     PASSWORD",
  "0          Hagga Basin                      (unset)",
  "1          Sietch Abbir                     (set)"
].join("\n");

it("shows online players per map, per Sietch and in total", async () => {
  const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
  api.memory.mockResolvedValue({ stdout: "" });
  api.liveMemory.mockResolvedValue({ rows: [] });
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [
      { map: "Survival_1", status: "Ready", mode: "Core Map", memory: "12 GB" },
      { map: "SH_Arrakeen", status: "Ready", mode: "Always On", memory: "5 GB", partitionId: "40" },
      { map: "SH_HarkoVillage", status: "Ready", mode: "Always On", memory: "5 GB", partitionId: "41" }
    ] }) },
    services: { stdout: "1 | Survival_1 | 0 | Hagga Basin | survival-1 | 7781 | 7891 | t | t\n31 | Survival_1 | 1 | Sietch Abbir | survival-1-31 | 7782 | 7892 | t | t\n40 | SH_Arrakeen | 0 | Arrakeen | arrakeen | 7783 | 7893 | t | t\n41 | SH_HarkoVillage | 0 | Harko | harko | 7784 | 7894 | t | t" },
    readiness: { stdout: "" }
  });
  api.sietchDimensions.mockImplementation((_map?: string, ids?: boolean) => Promise.resolve({ stdout: ids ? "1\n31\n" : TABLE, exitCode: 0 }));
  render(<MapsPanel onError={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} confirmSettingsRestart={vi.fn().mockResolvedValue("immediate")}
    waitForTaskWithUpdates={vi.fn()} taskTechnicalDetails={vi.fn().mockReturnValue("")} restartGate={vi.fn().mockResolvedValue("immediate")} />);
  await waitFor(() => expect(screen.getByTitle(/4 players online/)).toBeVisible());
  const card = (name: string) => within(screen.getByRole("button", { name: `Open ${name}` }));
  expect(card("Arrakeen").getByLabelText("1 player online")).toBeVisible();
  expect(card("Harko Village").getByLabelText("0 players online")).toBeVisible();
  // Hagga Basin's primary Sietch (partition 1) and Sietch Abbir (partition 31) count apart.
  expect(card("Hagga Basin").getByLabelText("1 player online")).toBeVisible();
  await openWorld("Hagga Basin", "Sietches");
  expect(within(rowOf(document.querySelector(".sietch-child-meta") as Element)).getByLabelText("2 players online")).toBeVisible();
});

it("refreshes the player counts with the map status when the window regains focus", async () => {
  const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
  const online = playersApi.online as unknown as ReturnType<typeof vi.fn>;
  online.mockResolvedValue({ rows: [{ partitionMap: "SH_Arrakeen", partition_id: 40 }] });
  api.memory.mockResolvedValue({ stdout: "" });
  api.liveMemory.mockResolvedValue({ rows: [] });
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "SH_Arrakeen", status: "Ready", mode: "Always On", memory: "5 GB", partitionId: "40" }] }) },
    services: { stdout: "40 | SH_Arrakeen | 0 | Arrakeen | arrakeen | 7783 | 7893 | t | t" },
    readiness: { stdout: "" }
  });
  api.sietchDimensions.mockImplementation((_map?: string, ids?: boolean) => Promise.resolve({ stdout: ids ? "1\n" : TABLE, exitCode: 0 }));
  render(<MapsPanel onError={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} confirmSettingsRestart={vi.fn().mockResolvedValue("immediate")}
    waitForTaskWithUpdates={vi.fn()} taskTechnicalDetails={vi.fn().mockReturnValue("")} restartGate={vi.fn().mockResolvedValue("immediate")} />);
  const arrakeen = await screen.findByRole("button", { name: "Open Arrakeen" });
  await waitFor(() => expect(within(arrakeen).getByLabelText("1 player online")).toBeVisible());
  // Two more players join; the focus refresh (like the 15 s runtime poll)
  // reloads the player list along with the map status.
  online.mockResolvedValue({ rows: [
    { partitionMap: "SH_Arrakeen", partition_id: 40 },
    { partitionMap: "SH_Arrakeen", partition_id: 40 },
    { partitionMap: "SH_Arrakeen", partition_id: 40 }
  ] });
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(within(arrakeen).getByLabelText("3 players online")).toBeVisible());
});

it("keeps the six world thumbnails, controls and memory readings together when filtering", async () => {
  const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
  const worlds = ["Survival_1", "DeepDesert_1", "Overmap", "SH_Arrakeen", "SH_HarkoVillage", "PolarCap_1"];
  api.memory.mockResolvedValue({ stdout: "" });
  api.liveMemory.mockResolvedValue({ rows: [] });
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: worlds.map((map) => ({ map, status: "Ready", mode: "Always On", memory: "5 GB" })) }) },
    services: { stdout: "" }, readiness: { stdout: "" }
  });
  api.sietchDimensions.mockResolvedValue({ stdout: "", exitCode: 0 });
  const { container } = render(<MapsPanel onError={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} confirmSettingsRestart={vi.fn().mockResolvedValue("immediate")}
    waitForTaskWithUpdates={vi.fn()} taskTechnicalDetails={vi.fn().mockReturnValue("")} restartGate={vi.fn().mockResolvedValue("immediate")} />);
  const search = await screen.findByRole("searchbox", { name: "Search Maps and Sietches" });
  const cards = () => Array.from(container.querySelectorAll<HTMLElement>(".sp-maps-grid > .sp-maps-card"));
  expect(cards()).toHaveLength(6);
  expect(new Set(cards().map((card) => card.querySelector<HTMLImageElement>(".sp-maps-thumb img")?.src)).size).toBe(6);
  for (const card of cards()) {
    expect(card.querySelector(".sp-maps-thumb .sp-maps-art img")).toHaveAttribute("loading", "lazy");
    expect(within(card).getByText("Memory")).toBeVisible();
    expect(within(card).getAllByRole("button").length).toBeGreaterThan(0);
  }
  fireEvent.change(search, { target: { value: "Arrakeen" } });
  expect(cards()).toHaveLength(1);
  expect(cards()[0]).toHaveAccessibleName("Open Arrakeen");
  fireEvent.click(screen.getByRole("button", { name: "Clear Search" }));
  expect(cards()).toHaveLength(6);
});

it("totals live memory per map, once per sample, without the gateway", async () => {
  const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
  const gib = 1024 ** 3;
  api.memory.mockResolvedValue({ stdout: "" });
  api.liveMemory.mockResolvedValue({ rows: [
    { container: "dune-server-survival-1", map: "Survival_1", usedBytes: 2 * gib, limitBytes: 10 * gib, percent: 20, raw: "" },
    { container: "dune-server-survival-1-31", map: "Survival_1", usedBytes: 1 * gib, limitBytes: 10 * gib, percent: 10, raw: "" },
    { container: "dune-server-gateway", map: "gateway", usedBytes: 5 * gib, limitBytes: 50 * gib, percent: 10, raw: "" }
  ] });
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "Survival_1", status: "Ready", mode: "Core Map", memory: "10 GB" }] }) },
    services: { stdout: "" },
    readiness: { stdout: "" }
  });
  api.sietchDimensions.mockImplementation((_map?: string, ids?: boolean) => Promise.resolve({ stdout: ids ? "1\n31\n" : TABLE, exitCode: 0 }));
  render(<MapsPanel onError={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} confirmSettingsRestart={vi.fn().mockResolvedValue("immediate")}
    waitForTaskWithUpdates={vi.fn()} taskTechnicalDetails={vi.fn().mockReturnValue("")} restartGate={vi.fn().mockResolvedValue("immediate")} />);
  // Two Hagga Basin containers count; the gateway matches no map and is left out.
  const total = await screen.findByTitle(/^2 server instances, limits of 20\.0 GB/);
  expect(total).toHaveTextContent("3.0 GB for 1 running map");
  expect(screen.getByTitle("Other Services")).toHaveTextContent("5.0 GB");
  // A map in the bar opens that map.
  fireEvent.click(screen.getByRole("button", { name: "Hagga Basin, 3.0 GB" }));
  expect(screen.getByRole("dialog", { name: "Hagga Basin" })).toBeVisible();
});
