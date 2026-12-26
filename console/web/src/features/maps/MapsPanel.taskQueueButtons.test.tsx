import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { mapsApi } from "../../api/maps";
import { MapsPanel } from "./MapsPanel";
import { invalidateInstanceNames } from "./instanceNames";
import { setConsoleAccess } from "../../lib/consoleAccess";

// Save and Restart share one per-target queue slot, so both are disabled while
// either runs. Only the button that started the task may show its progress
// label: restarting a Sietch used to relabel that Sietch's "Save Sietch
// Settings" button too, which read as a save the operator never asked for.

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
  api.idle.mockResolvedValue({ defaultSeconds: 300, overrides: {}, countdowns: [], now: Math.floor(Date.now() / 1000) });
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

function sietchRow(partitionId: string) {
  const meta = [...document.querySelectorAll(".sietch-child-meta")]
    .find((node) => node.textContent?.startsWith(`Partition ${partitionId} /`));
  return meta?.closest("tr") as HTMLElement;
}

async function openSietch(partitionId: string) {
  const row = await waitFor(() => {
    const found = sietchRow(partitionId);
    expect(found).toBeTruthy();
    return found;
  });
  fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
}

function nameInput() {
  const label = [...document.querySelectorAll(".inline-edit-panel label")]
    .find((node) => node.textContent?.startsWith("Name"));
  return label?.querySelector("input") as HTMLInputElement;
}

// The inline panel's buttons in DOM order: Save is the first action, Restart
// the one titled for this Sietch. Matched by title/position rather than by
// label, because the label is exactly what is under test.
function saveButton() {
  return [...document.querySelectorAll(".inline-edit-panel .action-line button")]
    .find((node) => !node.getAttribute("title")) as HTMLButtonElement;
}
function restartButton() {
  return document.querySelector(".inline-edit-panel .action-line button[title='Restart only this Sietch']") as HTMLButtonElement;
}

it.each([
  ["dormant", false, "cancel"],
  ["running, restart later", true, "cancel"],
  ["running, restart now", true, "immediate"]
] as const)("saves a single Deep Desert role when %s", async (_name, running, choice) => {
  const api = stubMapsApi();
  let role = "PVE";
  const partition = "83";
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "DeepDesert_1", mode: "Dynamic", status: running ? "Ready" : "Not Running" }] }) },
    services: { stdout: [partition, "DeepDesert_1", "0", "", running ? "server-test" : "", "", "", running ? "t" : "f", running ? "t" : "f"].join(" | ") },
    readiness: { stdout: "" }
  });
  api.combatState.mockImplementation(async (map: string) => ({ partitions: map === "DeepDesert_1" ? [{ partitionId: partition, configuredState: role }] : [] }));
  api.updateDeepdesert.mockImplementation(async () => { role = "PVP"; return { task: { id: "role", status: "succeeded" } }; });
  api.respawn.mockResolvedValue({ task: { id: "restart-desert", status: "succeeded" } });
  const props = renderMapsPanel();
  props.restartGate.mockResolvedValue(choice);
  const edit = await screen.findByRole("button", { name: "Edit" });
  fireEvent.click(edit);
  const roles = await screen.findByRole("radiogroup", { name: "Single Deep Desert role" });
  expect(within(roles).getByRole("radio", { name: "PvE" })).toHaveAttribute("aria-checked", "true");
  const save = screen.getByRole("button", { name: "Save Role" });
  expect(save).toBeDisabled();
  fireEvent.click(within(roles).getByRole("radio", { name: "PvP" }));
  fireEvent.click(save);
  await waitFor(() => expect(api.updateDeepdesert).toHaveBeenCalledWith({ instances: 1, fromInstances: 1, singleRole: "pvp", confirmation: "UPDATE DEEP DESERT" }));
  await waitFor(() => expect(save).toBeDisabled());
  if (running) await waitFor(() => expect(props.restartGate).toHaveBeenCalledWith(expect.objectContaining({ label: "Deep Desert", mapScoped: true })));
  else expect(props.restartGate).not.toHaveBeenCalled();
  if (choice === "immediate") await waitFor(() => expect(api.respawn).toHaveBeenCalledWith(partition, "RESTART MAP", expect.objectContaining({ map: "DeepDesert_1" })));
  else expect(api.respawn).not.toHaveBeenCalled();
  expect(api.spawn).not.toHaveBeenCalled();
});

it("shows the observed idle countdown and saves or clears a map-level delay without a restart", async () => {
  const api = stubMapsApi();
  const now = Math.floor(Date.now() / 1000);
  api.idle.mockResolvedValue({
    defaultSeconds: 300, overrides: {}, now,
    countdowns: [{ map: "CB_Overland_S_08", partitionId: "45", deadline: now + 75, observedAt: now }]
  });
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [
      { map: "CB_Overland_S_08", status: "Ready", mode: "Dynamic", memory: "8 GB", partitionId: "45" }
    ] }) },
    services: { stdout: "" }, readiness: { stdout: "" }
  });
  api.saveMapSettings.mockResolvedValue({ task: { id: "idle-1", status: "succeeded" } });
  const props = renderMapsPanel();
  const row = (await screen.findByText("Unloads in")).closest("tr") as HTMLElement;
  expect(within(row).getByText("0 Players")).toBeVisible();
  fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
  const field = await screen.findByRole("spinbutton", { name: "Idle Unload Delay" });
  expect(field).toHaveAttribute("placeholder", "300");
  const save = screen.getByRole("button", { name: "Save Map Settings" });
  expect(save).toBeDisabled();
  fireEvent.change(field, { target: { value: "20" } });
  fireEvent.click(save);
  expect(props.onError).toHaveBeenCalledWith("Enter an idle unload delay between 30 and 3600 seconds.");

  fireEvent.change(field, { target: { value: "60" } });
  api.idle.mockResolvedValue({ defaultSeconds: 300, overrides: { CB_Overland_S_08: 60 }, countdowns: [], now });
  fireEvent.click(save);
  await waitFor(() => expect(api.saveMapSettings).toHaveBeenLastCalledWith(expect.objectContaining({
    map: "CB_Overland_S_08", idleSeconds: 60, modeChanged: false, memoryChanged: false
  })));
  await waitFor(() => expect(screen.queryByText("Unloads in")).toBeNull());
  await waitFor(() => expect(save).toHaveTextContent("Save Map Settings"));
  expect(save).toBeDisabled();

  fireEvent.change(field, { target: { value: "" } });
  api.idle.mockResolvedValue({ defaultSeconds: 300, overrides: {}, countdowns: [], now });
  fireEvent.click(save);
  await waitFor(() => expect(api.saveMapSettings).toHaveBeenLastCalledWith(expect.objectContaining({ idleSeconds: null })));
  await waitFor(() => expect(save).toHaveTextContent("Save Map Settings"));
  expect(save).toBeDisabled();
  expect(props.restartGate).not.toHaveBeenCalled();
});

it("shows the pinned Polar Sink world count only in Always On mode and registers new worlds on save", async () => {
  const api = stubMapsApi();
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "PolarCap_1", status: "Not Running", mode: "Dynamic", memory: "14 GB" }] }) },
    services: { stdout: "" }, readiness: { stdout: "" }
  });
  api.sietches.mockResolvedValue({ stdout: "PolarCap_1 1 1 14Gi Shared Worlds", exitCode: 0 });
  const props = renderMapsPanel();
  const row = (await screen.findByText("Polar Sink")).closest("tr") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Edit" }));

  const maximum = await screen.findByLabelText("Maximum Worlds");
  expect(screen.queryByLabelText("Always On Worlds")).toBeNull();
  // The mode is picked in the table; the open editor follows it.
  const pickPolarMode = (name: RegExp) => {
    fireEvent.click(within(row).getByRole("button", { name: /Run mode for Polar Sink/ }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name }));
  };
  pickPolarMode(/Always On/);
  const alwaysOn = screen.getByRole("spinbutton", { name: "Always On Worlds" });
  expect(alwaysOn).toBeVisible();
  expect(maximum.compareDocumentPosition(alwaysOn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(alwaysOn.parentElement?.firstElementChild).toHaveTextContent("Always On Worlds");
  expect(maximum.parentElement?.firstElementChild).toHaveTextContent("Maximum Worlds");
  const info = screen.getByRole("button", { name: "About Always On Worlds" });
  expect(info.closest(".polar-world-field")).toBe(alwaysOn.parentElement);
  expect(info).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(info);
  expect(info).toHaveAttribute("aria-expanded", "true");
  const tooltip = document.getElementById(info.getAttribute("aria-describedby")!);
  expect(tooltip).toHaveAttribute("role", "tooltip");
  expect(tooltip).toHaveTextContent("Always On Worlds stay running. Extra worlds start on demand and stop when idle.");
  pickPolarMode(/Dynamic/);
  expect(screen.queryByLabelText("Always On Worlds")).toBeNull();
  expect(screen.queryByRole("button", { name: "About Always On Worlds" })).toBeNull();

  fireEvent.change(maximum, { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Map Settings" }));
  await waitFor(() => expect(api.updateSietches).toHaveBeenCalledWith({ action: "set-max", map: "PolarCap_1", count: 2, confirmation: "UPDATE SIETCHES" }));
  expect(props.confirmAction).toHaveBeenCalledWith(expect.stringContaining("refresh the server automatically"));
});

it("offers the Polar Sink world counts and Save only to someone who may write Sietches, because the save uses that endpoint", async () => {
  setConsoleAccess("ready", { username: "ops", displayName: "Ops", tier: "admin" }, ["maps:read", "maps:write-config"]);
  const api = stubMapsApi();
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "PolarCap_1", status: "Not Running", mode: "Dynamic", memory: "14 GB" }] }) },
    services: { stdout: "" }, readiness: { stdout: "" }
  });
  api.sietches.mockResolvedValue({ stdout: "PolarCap_1 1 1 14Gi Shared Worlds", exitCode: 0 });
  renderMapsPanel();
  const row = (await screen.findByText("Polar Sink")).closest("tr") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
  await screen.findByLabelText(/Memory per World/);
  expect(screen.queryByLabelText("Maximum Worlds")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save Map Settings" })).toBeNull();
});

it("shows each Polar Sink memory sample but edits memory only on the main row", async () => {
  const api = stubMapsApi();
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "PolarCap_1", status: "Ready", mode: "Always On", memory: "6 GB" }] }) },
    services: { stdout: [
      "69 | PolarCap_1 | 0 | PolarCap_1_0 | a1 | 7779 | 7889 | t | t",
      "71 | PolarCap_1 | 1 | PolarCap_1_1 | a2 | 7780 | 7890 | t | t",
      "73 | PolarCap_1 | 2 | PolarCap_1_2 | | | | f | f"
    ].join("\n") },
    readiness: { stdout: "" }
  });
  api.sietches.mockResolvedValue({ stdout: "PolarCap_1 3 1 6Gi Shared Worlds", exitCode: 0 });
  api.combatState.mockImplementation(async (map: string) => ({ partitions: map === "PolarCap_1" ? [
    { partitionId: "69", configuredState: "PVE" },
    { partitionId: "71", configuredState: "PVP" },
    { partitionId: "73", configuredState: "PVE" }
  ] : [] }));
  api.memory.mockResolvedValue({ stdout: "PolarCap_1 6g\nPolarCap_1:71 8g" });
  const gib = 1024 ** 3;
  api.liveMemory.mockResolvedValue({ rows: [
    { container: "dune-server-polarcap-1-69", map: "PolarCap_1", usedBytes: 3 * gib, limitBytes: 6 * gib },
    { container: "dune-server-polarcap-1-71", map: "PolarCap_1", usedBytes: 2 * gib, limitBytes: 6 * gib }
  ] });
  for (const operation of ["saveMapSettings", "respawn", "despawn", "spawn", "unsetMemory"]) {
    api[operation].mockResolvedValue({ task: { id: operation, status: "succeeded" } });
  }
  const props = renderMapsPanel();
  const parent = (await screen.findByText("Polar Sink")).closest("tr") as HTMLElement;
  const second = screen.getByText("Polar Sink World 2").closest("tr") as HTMLElement;
  const third = screen.getByText("Polar Sink World 3").closest("tr") as HTMLElement;
  await waitFor(() => expect(within(parent).getByText("5.0 GB / 12.0 GB")).toBeVisible());
  expect(within(parent).getByText("World 1")).toBeVisible();
  expect(within(parent).getByText("PvE")).toBeVisible();
  expect(within(second).getByText("PvP")).toBeVisible();
  expect(within(second).getByText("2.0 GB / 6.0 GB")).toBeVisible();
  expect(within(third).queryByRole("progressbar")).toBeNull();
  expect(screen.queryByRole("button", { name: /Force Spawn World/ })).toBeNull();

  fireEvent.click(within(parent).getByRole("button", { name: "Edit" }));
  expect(screen.queryByRole("button", { name: "World 1 Settings" })).toBeNull();
  expect(within(second).queryByRole("button", { name: "Edit" })).toBeNull();
  expect(within(third).queryByRole("button", { name: "Edit" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Memory per World"), { target: { value: "9" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Map Settings" }));
  await waitFor(() => expect(api.saveMapSettings).toHaveBeenCalledWith(expect.objectContaining({ map: "PolarCap_1", partitionId: undefined, memory: "9g" })));
  expect(await screen.findByText("Map Settings Saved.")).toBeVisible();
  await waitFor(() => expect(within(second).getByRole("button", { name: "Restart" })).toBeEnabled());
  fireEvent.click(within(second).getByRole("button", { name: "Restart" }));
  await waitFor(() => expect(api.respawn).toHaveBeenCalledWith("71", "RESTART MAP", expect.anything()));
  await waitFor(() => expect(within(second).getByRole("button", { name: "Force Despawn" })).toBeEnabled());
  fireEvent.click(within(second).getByRole("button", { name: "Force Despawn" }));
  await waitFor(() => expect(api.despawn).toHaveBeenCalledWith("71", "DESPAWN MAP"));

  expect(within(third).queryByRole("button", { name: /Force Spawn/ })).toBeNull();
  const combatModes = screen.getByRole("region", { name: "Combat Modes" });
  expect(within(combatModes).queryByRole("button", { name: "Force Spawn World 2" })).toBeNull();
  const worldThreeMode = within(combatModes).getByLabelText("World 3 Combat Mode");
  const worldThreeSpawn = within(combatModes).getByRole("button", { name: "Force Spawn World 3" });
  expect(worldThreeMode.closest(".polar-combat-row")).toContainElement(worldThreeSpawn);
  fireEvent.click(worldThreeSpawn);
  await waitFor(() => expect(api.spawn).toHaveBeenCalledWith("73", "SPAWN MAP"));
  expect(screen.getByLabelText("Memory per World")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Restart All Worlds" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Restart All Worlds" }));
  await waitFor(() => expect(api.respawn).toHaveBeenCalledWith("PolarCap_1", "RESTART MAP", expect.anything()));
  expect(props.restartGate).toHaveBeenLastCalledWith(expect.objectContaining({ label: "All Polar Sink Worlds", mapScoped: true }));
});

it("gives someone who may only read maps no Polar Sink world actions and a read-only combat mode", async () => {
  setConsoleAccess("ready", { username: "viewer", displayName: "Viewer", tier: "viewer" }, ["maps:read"]);
  const api = stubMapsApi();
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "PolarCap_1", status: "Ready", mode: "Always On", memory: "6 GB" }] }) },
    services: { stdout: [
      "69 | PolarCap_1 | 0 | PolarCap_1_0 | a1 | 7779 | 7889 | t | t",
      "71 | PolarCap_1 | 1 | PolarCap_1_1 | a2 | 7780 | 7890 | t | t",
      "73 | PolarCap_1 | 2 | PolarCap_1_2 | | | | f | f"
    ].join("\n") },
    readiness: { stdout: "" }
  });
  api.sietches.mockResolvedValue({ stdout: "PolarCap_1 3 1 6Gi Shared Worlds", exitCode: 0 });
  api.combatState.mockImplementation(async (map: string) => ({ partitions: map === "PolarCap_1" ? [
    { partitionId: "69", configuredState: "PVE" },
    { partitionId: "71", configuredState: "PVP" },
    { partitionId: "73", configuredState: "PVE" }
  ] : [] }));
  renderMapsPanel();
  const second = (await screen.findByText("Polar Sink World 2")).closest("tr") as HTMLElement;
  expect(within(second).queryByRole("button", { name: "Restart" })).toBeNull();
  expect(within(second).queryByRole("button", { name: "Force Despawn" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Restart All Worlds" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Force Spawn World/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save Map Settings" })).toBeNull();
  const combatModes = screen.queryByRole("region", { name: "Combat Modes" });
  if (combatModes) expect(within(combatModes).getByLabelText("World 2 Combat Mode")).toBeDisabled();
});

it.each([1, 2])("shows Deep Desert combat only in the badges with %i world(s)", async (count) => {
  const api = stubMapsApi();
  const partitions = [
    { partitionId: "8", configuredState: "PVE" },
    { partitionId: "59", configuredState: "PVP", serverDisplayName: "Deep Desert PvP" }
  ].slice(0, count);
  api.combatState.mockImplementation(async (map: string) => ({ partitions: map === "DeepDesert_1" ? partitions : [] }));
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "DeepDesert_1", status: "Ready", mode: "Dynamic", memory: "16 GB" }] }) },
    services: { stdout: partitions.map(({ partitionId }, index) => `${partitionId} | DeepDesert_1 | ${index} | DeepDesert_${index} | a1 | 7780 | 7890 | t | t`).join("\n") },
    readiness: { stdout: "" }
  });
  renderMapsPanel();
  const pve = await screen.findByText("PvE");
  const primary = pve.closest("tr") as HTMLElement;
  expect(within(primary).getByText("Deep Desert")).toBeVisible();
  expect(within(primary).getByText("DeepDesert_1: Deep Desert 1")).toBeVisible();
  expect(primary).not.toHaveTextContent("(PvE)");
  if (count === 2) {
    const pvp = (await screen.findByText("PvP")).closest("tr") as HTMLElement;
    expect(within(pvp).getByText("DeepDesert_1: Deep Desert 2")).toBeVisible();
    expect(pvp).not.toHaveTextContent("Deep Desert PvP");
  }
});

it("folds a single Polar Sink world into the map row and saves only edited combat modes", async () => {
  const api = stubMapsApi();
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "PolarCap_1", status: "Not Running", mode: "Dynamic", memory: "14 GB" }] }) },
    services: { stdout: "45 | PolarCap_1 | 0 | PolarCap_1_0 | | | | f | f" },
    readiness: { stdout: "" }
  });
  api.sietches.mockResolvedValue({ stdout: "PolarCap_1 1 1 14Gi Shared Worlds", exitCode: 0 });
  api.combatState.mockImplementation(async (map: string) => ({ partitions: map === "PolarCap_1" ? [{ partitionId: "45", configuredState: "PVP" }] : [] }));
  api.updateSietches.mockResolvedValue({ task: { id: "polar-save", status: "succeeded" } });
  renderMapsPanel();
  const mapRow = (await screen.findByText("Polar Sink")).closest("tr") as HTMLElement;
  expect(within(mapRow).getByText("PvP")).toBeVisible();
  expect(screen.queryByText("PolarCap_1")).toBeNull();
  expect(screen.queryByText("Polar Sink World 1")).toBeNull();
  expect(screen.queryByRole("button", { name: "Force Spawn World 1" })).toBeNull();
  fireEvent.click(within(mapRow).getByRole("button", { name: "Edit" }));
  expect(screen.getByLabelText("Combat Mode")).toHaveValue("pvp");
  expect(screen.getByRole("button", { name: "Force Spawn World 1" })).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Maximum Worlds"), { target: { value: "2" } });
  expect(screen.queryByRole("button", { name: "Force Spawn World 2" })).toBeNull();
  fireEvent.change(screen.getByLabelText("World 2 Combat Mode"), { target: { value: "pve" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Map Settings" }));
  await waitFor(() => expect(api.updateSietches).toHaveBeenCalledWith({
    action: "set-max", map: "PolarCap_1", count: 2, combatModes: [{ world: 2, mode: "pve" }], confirmation: "UPDATE SIETCHES"
  }));
});

it("keeps the Polar Sink save visible until every queued world starts loading", async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const api = stubMapsApi();
  const maps = { stdout: JSON.stringify({ maps: [{ map: "PolarCap_1", status: "Not Running", mode: "Always On", memory: "14 GB" }] }) };
  function runtime(firstAlive: boolean, secondAssigned: boolean, secondAlive: boolean) {
    api.status.mockResolvedValue({
      maps,
      services: { stdout: [
        "1 | Survival_1 | 0 | Hagga Basin | hagga | 7778 | 7888 | f | t",
        `45 | PolarCap_1 | 0 | PolarCap_1_0 | ${firstAlive ? "polar-1" : ""} | 7781 | 7891 | f | ${firstAlive ? "t" : "f"}`,
        `46 | PolarCap_1 | 1 | PolarCap_1_1 | ${secondAssigned ? "polar-2" : ""} | 7782 | 7892 | f | ${secondAlive ? "t" : "f"}`
      ].join("\n") },
      readiness: { stdout: "" }
    });
  }
  runtime(false, false, false);
  api.sietches.mockResolvedValue({ stdout: "PolarCap_1 2 1 14Gi Shared Worlds", exitCode: 0 });
  const props = renderMapsPanel();
  let finishTask!: () => void;
  const taskCompletion = new Promise<void>((resolve) => { finishTask = resolve; });
  props.waitForTaskWithUpdates.mockImplementation(async (task, update) => {
    update({ ...task, status: "running", progressMessage: "Restarting Survival_1 so it registers with the new Director..." });
    await taskCompletion;
    return { ...task, status: "succeeded" };
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const parent = screen.getByText("Polar Sink").closest("tr") as HTMLElement;
  fireEvent.click(within(parent).getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByLabelText("Always On Worlds"), { target: { value: "2" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save Map Settings" })); });
  expect(screen.getByText("Saving Polar Sink Settings")).toBeVisible();
  expect(screen.queryByText("Map Settings Saved.")).toBeNull();
  await act(async () => { finishTask(); });
  const waitingMessage = "Waiting for map startup.";
  expect(screen.getByText(waitingMessage)).toBeVisible();
  expect(JSON.parse(localStorage.getItem("dune.maps.result") || "{}").result?.startupTargets).toHaveLength(2);

  fireEvent.click(within(parent).getByRole("button", { name: "Close" }));
  expect(screen.getByText(waitingMessage).closest(".home-task-result")).toBeVisible();
  runtime(true, true, false);
  // Drive the warmup poll after the save's initial refresh has settled.
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(JSON.parse(localStorage.getItem("dune.maps.result") || "{}").result?.startupTargets).toEqual([
    expect.objectContaining({ map: "PolarCap_1", worldIndex: 1 })
  ]);
  expect(screen.getByText(waitingMessage).closest(".map-result-fading")).toBeNull();

  runtime(true, true, true);
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByText(waitingMessage).closest(".map-result-fading")).toBeTruthy();
  expect(localStorage.getItem("dune.maps.result")).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(450); });
  expect(screen.queryByText(waitingMessage)).toBeNull();
});

it("waits for the selected map to start after switching it to Always On", async () => {
  const api = stubMapsApi();
  const map = "CB_Dungeon_ThePit";
  function runtime(alive: boolean) {
    api.status.mockResolvedValue({
      maps: { stdout: JSON.stringify({ maps: [{ map, status: alive ? "Loading" : "Not Running", mode: alive ? "Always On" : "Dynamic", memory: "4 GB" }] }) },
      services: { stdout: `30 | ${map} | 0 | The Pit | ${alive ? "the-pit" : ""} | 7781 | 7891 | f | ${alive ? "t" : "f"}` },
      readiness: { stdout: "" }
    });
  }
  runtime(false);
  api.saveMapSettings.mockResolvedValue({ task: { id: "the-pit-save", status: "succeeded" } });
  renderMapsPanel();
  const mapRow = (await screen.findByText("The Old Quarry")).closest("tr") as HTMLElement;
  fireEvent.click(within(mapRow).getByRole("button", { name: "Edit" }));
  fireEvent.click(within(mapRow).getByRole("button", { name: /Run mode for The Old Quarry/ }));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: /Always On/ }));
  // With the editor open, Save Map Settings saves the picked mode too.
  fireEvent.click(screen.getByRole("button", { name: "Save Map Settings" }));
  expect(await screen.findByText("Waiting for map startup.")).toBeVisible();
  runtime(true);
  fireEvent(window, new Event("focus"));
  // The focus refresh shares a status request that is already in flight, and that request can still
  // carry the old status; the warm-up poll (every 1.5 s) then fetches the new one. waitFor's default
  // 1 s ends before that poll, so wait for two poll periods.
  await waitFor(() => expect(screen.getByText("Waiting for map startup.").closest(".map-result-fading")).toBeTruthy(), { timeout: 3000 });
  // Real time passes in this test (the poll), so it gets a longer limit than the 5 s default: a slow host then
  // fails on the assertion, not on a generic test timeout.
}, 10000);

it("collects run mode picks and saves them together from the changes bar", async () => {
  const api = stubMapsApi();
  const map = "CB_Dungeon_ThePit";
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [
      { map: "Survival_1", status: "Ready", mode: "Core Map", memory: "12 GB" },
      { map, status: "Not Running", mode: "Dynamic", memory: "4 GB" },
      { map: "SH_Arrakeen", status: "Ready", mode: "Always On", memory: "5 GB" }
    ] }) },
    services: { stdout: "" },
    readiness: { stdout: "" }
  });
  api.saveMapSettings.mockResolvedValue({ task: { id: "mode-save", status: "succeeded" } });
  const props = renderMapsPanel();
  const mapRow = (await screen.findByText("The Old Quarry")).closest("tr") as HTMLElement;
  // Core maps keep their mode: no menu is offered for them.
  expect(screen.queryByRole("button", { name: /Run mode for Hagga Basin/ })).toBeNull();
  fireEvent.click(within(mapRow).getByRole("button", { name: "Run mode for The Old Quarry: Dynamic. Change mode" }));
  const menu = screen.getByRole("menu", { name: "Run mode for The Old Quarry" });
  // Compact options: the short summary only, the full meaning stays in the guide.
  expect(within(menu).getByText("Follows Overmap Players")).toBeVisible();
  expect(within(menu).queryByText(/waits 5 minutes/)).toBeNull();
  fireEvent.click(within(menu).getByRole("menuitemradio", { name: /Overmap Active/ }));
  // Picking only marks the change; nothing is saved yet.
  expect(api.saveMapSettings).not.toHaveBeenCalled();
  expect(within(mapRow).getByText("Unsaved")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Run mode for Arrakeen/ }));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: /Disabled/ }));
  const bar = screen.getByRole("region", { name: "Run mode changes" });
  expect(within(bar).getByText("2 unsaved mode changes")).toBeVisible();
  fireEvent.click(within(bar).getByRole("button", { name: "Save Mode Changes" }));
  await waitFor(() => expect(api.saveMapSettings).toHaveBeenCalledTimes(2));
  expect(props.confirmAction).toHaveBeenCalledWith("Save 2 run mode changes?", expect.objectContaining({ title: "Save Mode Changes", danger: true }));
  expect(api.saveMapSettings).toHaveBeenCalledWith(expect.objectContaining({ map, mode: "overmap-active", modeChanged: true, memoryChanged: false, confirmation: "SAVE MAP SETTINGS" }));
  expect(api.saveMapSettings).toHaveBeenCalledWith(expect.objectContaining({ map: "SH_Arrakeen", mode: "disabled", modeChanged: true, memoryChanged: false }));
  expect((await within(screen.getByRole("region", { name: "Run mode changes" })).findAllByText(/Mode Changes Saved/))[0]).toBeVisible();
  await waitFor(() => expect(within(mapRow).queryByText("Unsaved")).toBeNull());
});

it("discards picks, keeps them when the save is cancelled, and keeps a pick while the editor is open", async () => {
  const api = stubMapsApi();
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "SH_Arrakeen", status: "Ready", mode: "Always On", memory: "5 GB" }] }) },
    services: { stdout: "" },
    readiness: { stdout: "" }
  });
  const props = renderMapsPanel();
  props.confirmAction.mockResolvedValue(false);
  const pick = async (mode: RegExp) => {
    fireEvent.click(await screen.findByRole("button", { name: /Run mode for Arrakeen/ }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: mode }));
  };
  await pick(/Dynamic/);
  fireEvent.click(screen.getByRole("button", { name: "Save Mode Changes" }));
  await waitFor(() => expect(props.confirmAction).toHaveBeenCalled());
  expect(api.saveMapSettings).not.toHaveBeenCalled();
  expect(screen.getByText("1 unsaved mode change")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Discard Changes" }));
  expect(screen.queryByRole("region", { name: "Run mode changes" })).toBeNull();
  await pick(/Disabled/);
  const row = screen.getByText("Arrakeen").closest("tr") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
  // The editor has no second mode picker; the table menu stays usable and the
  // pick stays listed, so either Save path applies it.
  expect(screen.queryByLabelText("Mode")).toBeNull();
  expect(within(row).getByRole("button", { name: /Run mode for Arrakeen/ })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Save Map Settings" })).toBeEnabled();
  expect(screen.getByText("1 unsaved mode change")).toBeVisible();
  fireEvent.click(within(row).getByRole("button", { name: "Close" }));
  expect(screen.getByText("1 unsaved mode change")).toBeVisible();
  // Other tabs say a pick is waiting, and picks survive leaving the page.
  fireEvent.click(screen.getByRole("tab", { name: "Modifiers" }));
  expect(screen.getByText("1 run mode change is not saved yet.")).toBeVisible();
  expect(JSON.parse(sessionStorage.getItem("arrakis.mapsModeDrafts") || "{}")).toEqual({ SH_Arrakeen: "disabled" });
});

it("offers only Dynamic and Disabled for maps that need a fresh process", async () => {
  const api = stubMapsApi();
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "CB_Overland_S_06", status: "Not Running", mode: "Dynamic", memory: "3 GB" }] }) },
    services: { stdout: "" },
    readiness: { stdout: "" }
  });
  renderMapsPanel();
  fireEvent.click(await screen.findByRole("button", { name: /Run mode for Smugglers Run/ }));
  const menu = screen.getByRole("menu");
  expect(within(menu).getAllByRole("menuitemradio").map((item) => item.querySelector("strong")?.textContent)).toEqual(["Dynamic", "Disabled"]);
});

function stubTwoGroups(api: Record<string, ReturnType<typeof vi.fn>>) {
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [
      { map: "Survival_1", status: "Ready", mode: "Core Map", memory: "12 GB" },
      { map: "CB_Dungeon_ThePit", status: "Not Running", mode: "Dynamic", memory: "4 GB" }
    ] }) },
    services: { stdout: "" },
    readiness: { stdout: "" }
  });
}

it("keeps groups open and their toggles locked while a filter is active", async () => {
  const api = stubMapsApi();
  stubTwoGroups(api);
  renderMapsPanel();
  const dungeons = await screen.findByRole("button", { name: /Dungeons/ });
  expect(dungeons).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: /^Dynamic/, pressed: false }));
  expect(dungeons).toBeDisabled();
  expect(dungeons).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "Collapse All" })).toBeDisabled();
  fireEvent.click(dungeons);
  fireEvent.click(screen.getByRole("button", { name: /^All/ }));
  expect(screen.getByRole("button", { name: /Dungeons/ })).toHaveAttribute("aria-expanded", "true");
});

it("filters to running maps and shows group values only while a group is collapsed", async () => {
  const api = stubMapsApi();
  stubTwoGroups(api);
  renderMapsPanel();
  await screen.findByText("The Old Quarry");
  // Open groups show only title, count and running state; the mode counts sit
  // in the collapsed header instead.
  const dungeons = screen.getByRole("button", { name: /Dungeons/ }).closest("tr") as HTMLElement;
  expect(within(dungeons).queryByLabelText("1 Dynamic")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Dungeons/ }));
  expect(within(screen.getByRole("button", { name: /Dungeons/ }).closest("tr") as HTMLElement).getByLabelText("1 Dynamic")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Dungeons/ }));
  // Running Only hides the stopped dungeon and keeps the running core map.
  fireEvent.click(screen.getByRole("button", { name: /^Running Only/ }));
  expect(screen.queryByText("The Old Quarry")).toBeNull();
  expect(screen.getAllByText(/Hagga Basin/).length).toBeGreaterThan(0);
  // Not-ready states explain themselves; Ready does not need an info button.
  fireEvent.click(screen.getByRole("button", { name: /^Running Only/ }));
  expect(screen.getByRole("button", { name: "About status Not Running" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "About status Ready" })).toBeNull();
});

it("counts Wind Pass once in Overland Sites when two of its server instances are running", async () => {
  const api = stubMapsApi();
  const stopped = ["CB_Overland_M_01", "CB_Overland_S_04", "CB_Overland_S_06", "CB_Overland_S_07"];
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [
      ...stopped.map((map) => ({ map, status: "Not Running", mode: "Dynamic" })),
      { map: "CB_Overland_S_08", status: "Ready", mode: "Dynamic" }
    ] }) },
    services: { stdout: [
      "45 | CB_Overland_S_08 | 0 | Wind Pass | wind-pass-45 | 7780 | 7890 | t | t",
      "46 | CB_Overland_S_08 | 1 | Wind Pass | wind-pass-46 | 7781 | 7891 | t | t"
    ].join("\n") },
    readiness: { stdout: "" }
  });
  api.liveMemory.mockResolvedValue({ rows: [45, 46].map((id) => ({
    container: `dune-server-cb-overland-s-08-${id}`, map: "CB_Overland_S_08",
    usedBytes: 1024 ** 3, limitBytes: 4 * 1024 ** 3, percent: 25, raw: ""
  })) });
  renderMapsPanel();

  const header = await screen.findByRole("button", { name: /Overland Sites/ });
  const group = header.closest("tr") as HTMLElement;
  const windPass = screen.getByText("Wind Pass").closest("tr") as HTMLElement;
  expect(within(windPass).getByText(/^Ready$/i)).toBeVisible();
  expect(screen.getAllByRole("button", { name: "About status Not Running" })).toHaveLength(4);
  await waitFor(() => expect(screen.getByText("Server Instances Running").parentElement).toHaveTextContent("2across 1 map"));
  expect(within(group).getByText("1 Running")).toBeVisible();

  fireEvent.click(header);
  expect(within(group).getByText("1 Running")).toBeVisible();
  expect(within(group).getByText("2.0 GB / 8.0 GB")).toBeVisible();
});

it("counts a visible Polar Sink world that is loading before its first memory sample", async () => {
  const api = stubMapsApi();
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "PolarCap_1", status: "Loading", mode: "Dynamic" }] }) },
    services: { stdout: [
      "69 | PolarCap_1 | 0 | PolarCap_1_0 | | | | f | f",
      "71 | PolarCap_1 | 1 | PolarCap_1_1 | a2 | 7780 | 7890 | f | t"
    ].join("\n") },
    readiness: { stdout: "" }
  });
  api.sietches.mockResolvedValue({ stdout: "PolarCap_1 2 1 6Gi Shared Worlds", exitCode: 0 });
  renderMapsPanel();

  const parent = (await screen.findByText("Polar Sink")).closest("tr") as HTMLElement;
  const child = screen.getByText("Polar Sink World 2").closest("tr") as HTMLElement;
  const header = screen.getByRole("button", { name: /Large Worlds/ });
  const group = header.closest("tr") as HTMLElement;
  expect(within(parent).getByRole("button", { name: "About status Not Running" })).toBeVisible();
  expect(within(child).getByRole("button", { name: "About status Loading" })).toBeVisible();
  expect(within(group).getByText("1 Running")).toBeVisible();

  fireEvent.click(header);
  expect(within(group).getByText("Waiting for Sample")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^Running Only/ }));
  expect(screen.getByText("Polar Sink World 2")).toBeVisible();
  expect(within(group).getByText("1 Running")).toBeVisible();
});

it("finds a map by the name of one of its Sietches", async () => {
  stubMapsApi();
  renderMapsPanel();
  await waitFor(() => expect(sietchRow("31")).toBeTruthy());
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "abbir" } });
  expect(sietchRow("31")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no such map" } });
  expect(screen.getByText("No maps match this filter.")).toBeVisible();
});

it("moves through the mode menu with the keyboard", async () => {
  const api = stubMapsApi();
  stubTwoGroups(api);
  renderMapsPanel();
  const trigger = await screen.findByRole("button", { name: /Run mode for The Old Quarry/ });
  fireEvent.click(trigger);
  const items = within(screen.getByRole("menu")).getAllByRole("menuitemradio");
  await waitFor(() => expect(items[1]).toHaveFocus());
  fireEvent.keyDown(items[1], { key: "ArrowDown" });
  expect(items[2]).toHaveFocus();
  fireEvent.keyDown(items[2], { key: "End" });
  expect(items[3]).toHaveFocus();
  fireEvent.keyDown(items[3], { key: "ArrowDown" });
  expect(items[0]).toHaveFocus();
  fireEvent.keyDown(items[0], { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
});

it("shows a Memory Balancer error on the Overview tab and opens Memory & Startup as a dialog", async () => {
  const api = stubMapsApi();
  api.memoryBalancer.mockResolvedValue({ enabled: true, lastError: "limit update failed" });
  renderMapsPanel();
  expect(await screen.findByText("Memory Balancer error: limit update failed")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Open Memory & Startup" }));
  const dialog = screen.getByRole("dialog", { name: "Memory & Startup" });
  // Opening must not focus an info button, which would pop its tooltip open.
  expect(dialog).toHaveFocus();
  expect(within(dialog).getByText(/Memory Balancer/, { selector: ".switch-label" })).toBeVisible();
  // The dialog clips what sticks out of it, so every (i) box in it is drawn
  // on <body> instead and opens there.
  const infoButtons = within(dialog).getAllByRole("button", { name: /^About / });
  expect(infoButtons.length).toBeGreaterThan(0);
  for (const button of infoButtons) {
    const box = document.getElementById(button.getAttribute("aria-describedby") || "");
    expect(box?.parentElement).toBe(document.body);
    expect(dialog.contains(box)).toBe(false);
  }
  fireEvent.pointerEnter(within(dialog).getByRole("button", { name: "About Memory Swap" }).parentElement!, { pointerType: "mouse" });
  expect(document.getElementById("memory-swap-help")).toHaveClass("open");
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  // The same settings open from the toolbar, next to Expand All and Refresh Maps.
  expect(screen.queryByRole("tab", { name: "Memory & Startup" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Memory & Startup/ }));
  expect(screen.getByRole("dialog", { name: "Memory & Startup" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close Memory & Startup" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem("dune.maps.result");
  invalidateInstanceNames();
});

describe("MapsPanel per-target task buttons", () => {
  it("updates runtime status without waiting for a slow memory sample", async () => {
    const api = stubMapsApi();
    renderMapsPanel();
    await openSietch("31");
    let finishMemory!: (value: { stdout: string; exitCode: number }) => void;
    api.memory.mockReturnValue(new Promise((resolve) => { finishMemory = resolve; }));
    api.status.mockResolvedValue({
      maps: { stdout: JSON.stringify({ maps: [{ map: "Survival_1", status: "Loading", mode: "Core Map", memory: "12 GB", partitionId: "" }] }) },
      services: { stdout: "" }, readiness: { stdout: "" }
    });
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(screen.getAllByText("Loading").length).toBeGreaterThan(0));
    finishMemory({ stdout: "", exitCode: 0 });
    api.memory.mockResolvedValue({ stdout: "", exitCode: 0 });
  });

  it("only relabels the Restart button while that Sietch restarts", async () => {
    const api = stubMapsApi();
    const props = renderMapsPanel();
    let finishTask!: () => void;
    const taskCompletion = new Promise<void>((resolve) => { finishTask = resolve; });
    props.waitForTaskWithUpdates.mockImplementation(async (task: { id: string }) => {
      await taskCompletion;
      return { ...task, status: "succeeded" };
    });

    await openSietch("31");
    // A pending edit, so the Save button is enabled by dirtiness alone and any
    // change to it comes from the restart rather than from the dirty check.
    fireEvent.change(nameInput(), { target: { value: "Renamed" } });
    expect(saveButton().textContent).toBe("Save Sietch Settings");
    expect(saveButton().disabled).toBe(false);

    fireEvent.click(restartButton());
    await waitFor(() => expect(api.restartSietch).toHaveBeenCalled());
    await waitFor(() => expect(restartButton().textContent).toBe("Restarting..."));

    // Still blocked -- one write at a time per partition -- but it must not
    // claim a save is running.
    expect(saveButton().textContent).toBe("Save Sietch Settings");
    expect(saveButton().disabled).toBe(true);

    finishTask();
    await waitFor(() => expect(restartButton().textContent).toBe("Restart"));
    await waitFor(() => expect(saveButton().disabled).toBe(false));
  });

  it("only relabels the Save button while that Sietch saves", async () => {
    const api = stubMapsApi();
    const props = renderMapsPanel();
    let finishTask!: () => void;
    const taskCompletion = new Promise<void>((resolve) => { finishTask = resolve; });
    props.waitForTaskWithUpdates.mockImplementation(async (task: { id: string }) => {
      await taskCompletion;
      return { ...task, status: "succeeded" };
    });

    await openSietch("31");
    fireEvent.change(nameInput(), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Sietch Settings" }));
    await waitFor(() => expect(api.updateSietches).toHaveBeenCalled());
    await waitFor(() => expect(saveButton().textContent).toBe("Saving..."));

    expect(restartButton().textContent).toBe("Restart");
    expect(restartButton().disabled).toBe(true);

    finishTask();
    await waitFor(() => expect(saveButton().textContent).toBe("Save Sietch Settings"));
  });

  it("leaves the other Sietch's buttons alone while one restarts", async () => {
    const api = stubMapsApi();
    const props = renderMapsPanel();
    let finishTask!: () => void;
    const taskCompletion = new Promise<void>((resolve) => { finishTask = resolve; });
    props.waitForTaskWithUpdates.mockImplementation(async (task: { id: string }) => {
      await taskCompletion;
      return { ...task, status: "succeeded" };
    });

    await openSietch("31");
    fireEvent.click(restartButton());
    await waitFor(() => expect(api.restartSietch).toHaveBeenCalled());
    await waitFor(() => expect(restartButton().textContent).toBe("Restarting..."));

    // Queue state is keyed by partition, so a different Sietch is untouched.
    await openSietch("32");
    expect(restartButton().textContent).toBe("Restart");
    expect(restartButton().disabled).toBe(false);
    finishTask();
  });
});
