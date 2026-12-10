import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapsApi } from "../../api/maps";
import { MapsPanel } from "./MapsPanel";
import { setConsoleAccess } from "../../lib/consoleAccess";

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
  "1          Sietch Abbir                     (set)",
  "2          The Kulon Show                   (unset)"
].join("\n");
const IDS = "1\n31\n32\n";

const MAPS_JSON = JSON.stringify({
  maps: [{ map: "Survival_1", status: "Ready", mode: "Core Map", memory: "12 GB", partitionId: "" }]
});

function stubMapsApi() {
  const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
  api.memory.mockResolvedValue({ stdout: "" });
  api.liveMemory.mockResolvedValue({ rows: [] });
  api.status.mockResolvedValue({
    maps: { stdout: MAPS_JSON },
    services: { stdout: "" },
    readiness: { stdout: "" }
  });
  api.sietchDimensions.mockImplementation((_map?: string, ids?: boolean) =>
    Promise.resolve({ stdout: ids ? IDS : TABLE, exitCode: 0 }));
  api.updateSietches.mockResolvedValue({ task: { id: "save-1", status: "succeeded" } });
  api.restartSietch.mockResolvedValue({ task: { id: "restart-1", status: "running" } });
  return api;
}

// The Maps page remembers its tab and open groups per viewer; every test
// starts on the Overview tab with all map groups open.
function resetMapsPageStorage() {
  localStorage.removeItem("arrakis.mapsTab");
  sessionStorage.removeItem("arrakis.mapsModeDrafts");
  localStorage.setItem("arrakis.mapsOpenGroups", JSON.stringify(["core", "worlds", "hubs", "dungeons", "story", "dlc", "ecolab", "overland", "events"]));
}

function renderMapsPanel() {
  resetMapsPageStorage();
  const props = {
    onError: vi.fn(),
    confirmAction: vi.fn().mockResolvedValue(true),
    confirmSettingsRestart: vi.fn().mockResolvedValue("immediate"),
    waitForTaskWithUpdates: vi.fn().mockImplementation((task: { id: string }) =>
      Promise.resolve({ ...task, status: "succeeded" })),
    taskTechnicalDetails: vi.fn().mockReturnValue(""),
    restartGate: vi.fn().mockResolvedValue("immediate")
  };
  render(<MapsPanel {...props} />);
  return props;
}

// A read-only role must see what it can read and no controls that return 403.
// test/setup.ts grants "*" to every other test, so these are the only renders of
// the Maps page under a limited role.
afterEach(() => { cleanup(); setConsoleAccess("ready", { username: "owner", displayName: "Owner", tier: "owner" }, ["*"]); });

function stubReadOnly() {
  const api = stubMapsApi();
  api.status.mockResolvedValue({
    maps: { stdout: MAPS_JSON }, services: { stdout: "" }, readiness: { stdout: "" }
  });
  return api;
}

describe("Maps page for a role that can only read maps", () => {
  beforeEach(() => setConsoleAccess("ready", { username: "viewer", displayName: "Viewer", tier: "moderator" }, ["maps:read"]));

  it("shows the map list and says why modes cannot be changed", async () => {
    stubReadOnly();
    renderMapsPanel();
    const fixed = await waitFor(() => {
      const node = document.querySelector(".map-mode-fixed");
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expect(fixed).toHaveAttribute("title", "Your role cannot change map modes");
    expect(screen.queryByRole("button", { name: /Run mode for/ })).toBeNull();
  });

  it("offers no save controls", async () => {
    stubReadOnly();
    renderMapsPanel();
    await waitFor(() => expect(document.querySelector(".map-mode-fixed")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Save Map Settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Save Sietch Settings/ })).toBeNull();
  });

  it("does not ask for the Sietch list it may not read", async () => {
    const api = stubReadOnly();
    renderMapsPanel();
    await waitFor(() => expect(document.querySelector(".map-mode-fixed")).toBeTruthy());
    expect(api.sietches).not.toHaveBeenCalled();
    expect(api.sietchDimensions).not.toHaveBeenCalled();
  });

  it("asks for the Sietch list once the role may read it", async () => {
    setConsoleAccess("ready", { username: "viewer", displayName: "Viewer", tier: "moderator" }, ["maps:read", "sietches:read"]);
    const api = stubReadOnly();
    renderMapsPanel();
    await waitFor(() => expect(api.sietches).toHaveBeenCalled());
  });
});

describe("Map editor controls follow the write grants", () => {
  function stubMap(map: string, services: string) {
    const api = stubMapsApi();
    api.status.mockResolvedValue({
      maps: { stdout: JSON.stringify({ maps: [{ map, status: "Ready", mode: "Dynamic", memory: "16 GB" }] }) },
      services: { stdout: services }, readiness: { stdout: "" }
    });
    return api;
  }
  async function openEditor(rowText: string) {
    const row = (await screen.findAllByText(rowText)).map((node) => node.closest("tr")).find(Boolean) as HTMLElement;
    fireEvent.click(await within(row).findByRole("button", { name: "Edit" }));
    return document.querySelector(".inline-edit-panel") as HTMLElement;
  }

  it("shows no GB unit beside a memory field the role cannot see", async () => {
    setConsoleAccess("ready", { username: "viewer", displayName: "Viewer", tier: "moderator" }, ["maps:read"]);
    stubMap("Survival_1", "1 | Survival_1 | 0 | Hagga Basin | survival-1 | 7781 | 7891 | t | t");
    renderMapsPanel();
    const editor = await openEditor("Survival_1");
    expect(editor).toBeTruthy();
    expect(editor.querySelector(".memory-number-field")).toBeNull();
    expect(editor.querySelector(".unit-label")).toBeNull();
  });

  it("keeps the GB unit with the memory field for a role that can edit it", async () => {
    setConsoleAccess("ready", { username: "ops", displayName: "Ops", tier: "admin" }, ["maps:read", "maps:write-config"]);
    stubMap("Survival_1", "1 | Survival_1 | 0 | Hagga Basin | survival-1 | 7781 | 7891 | t | t");
    renderMapsPanel();
    const editor = await openEditor("Survival_1");
    expect(editor.querySelector(".memory-number-field")).toBeTruthy();
    expect(editor.querySelector(".unit-label")).toHaveTextContent("GB");
  });

  it("disables the Deep Desert layout choices without deepdesert:write", async () => {
    setConsoleAccess("ready", { username: "viewer", displayName: "Viewer", tier: "moderator" }, ["maps:read"]);
    stubMap("DeepDesert_1", "8 | DeepDesert_1 | 0 | DeepDesert_0 | a1 | 7780 | 7890 | t | t");
    renderMapsPanel();
    const editor = await openEditor("Deep Desert");
    const group = within(editor).getByRole("radiogroup", { name: "Deep Desert instances" });
    const choices = within(group).getAllByRole("radio");
    expect(choices).toHaveLength(3);
    for (const choice of choices) expect(choice).toBeDisabled();
    expect(within(editor).queryByRole("button", { name: "Apply Layout" })).toBeNull();
  });

  it("lets a role with deepdesert:write pick a Deep Desert layout", async () => {
    setConsoleAccess("ready", { username: "ops", displayName: "Ops", tier: "admin" }, ["maps:read", "deepdesert:write"]);
    stubMap("DeepDesert_1", "8 | DeepDesert_1 | 0 | DeepDesert_0 | a1 | 7780 | 7890 | t | t");
    renderMapsPanel();
    const editor = await openEditor("Deep Desert");
    const group = within(editor).getByRole("radiogroup", { name: "Deep Desert instances" });
    for (const choice of within(group).getAllByRole("radio")) expect(choice).toBeEnabled();
  });
});
