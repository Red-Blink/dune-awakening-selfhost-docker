import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

function renderMapsPanel() {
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
  const mode = screen.getByLabelText("Mode");
  fireEvent.change(mode, { target: { value: "always-on" } });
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
  fireEvent.change(mode, { target: { value: "dynamic" } });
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
  await screen.findByLabelText("Mode");
  expect(screen.queryByLabelText("Maximum Worlds")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save Map Settings" })).toBeNull();
});

it("shows each Polar Sink memory sample and scopes world controls", async () => {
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
  api.memory.mockResolvedValue({ stdout: "PolarCap_1 6g\nPolarCap_1:71 8g" });
  const gib = 1024 ** 3;
  api.liveMemory.mockResolvedValue({ rows: [
    { container: "dune-server-polarcap-1-69", map: "PolarCap_1", usedBytes: 3 * gib, limitBytes: 6 * gib },
    { container: "dune-server-polarcap-1-71", map: "PolarCap_1", usedBytes: 2 * gib, limitBytes: 8 * gib }
  ] });
  for (const operation of ["saveMapSettings", "respawn", "despawn", "spawn", "unsetMemory"]) {
    api[operation].mockResolvedValue({ task: { id: operation, status: "succeeded" } });
  }
  const props = renderMapsPanel();
  const parent = (await screen.findByText("Polar Sink")).closest("tr") as HTMLElement;
  const first = (await screen.findByText("Polar Sink World 1")).closest("tr") as HTMLElement;
  const second = screen.getByText("Polar Sink World 2").closest("tr") as HTMLElement;
  const third = screen.getByText("Polar Sink World 3").closest("tr") as HTMLElement;
  await waitFor(() => expect(within(parent).getByText("5.0 GB / 14.0 GB")).toBeVisible());
  expect(within(first).getByText("3.0 GB / 6.0 GB")).toBeVisible();
  expect(within(second).getByText("2.0 GB / 8.0 GB")).toBeVisible();
  expect(within(third).queryByRole("progressbar")).toBeNull();

  fireEvent.click(within(first).getByRole("button", { name: "Edit" }));
  expect(screen.queryByRole("button", { name: "Force Despawn" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  await waitFor(() => expect(api.respawn).toHaveBeenCalledWith("69", "RESTART MAP", expect.anything()));

  fireEvent.click(within(second).getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByLabelText("Memory"), { target: { value: "9" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(api.saveMapSettings).toHaveBeenCalledWith(expect.objectContaining({ map: "PolarCap_1", partitionId: "71", memory: "9g" })));
  await waitFor(() => expect(screen.getByRole("button", { name: "Use Default Memory" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Use Default Memory" }));
  await waitFor(() => expect(api.unsetMemory).toHaveBeenCalledWith("partition:71"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Force Despawn" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Force Despawn" }));
  await waitFor(() => expect(api.despawn).toHaveBeenCalledWith("71", "DESPAWN MAP"));

  fireEvent.click(within(third).getByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "Force Spawn" }));
  await waitFor(() => expect(api.spawn).toHaveBeenCalledWith("73", "SPAWN MAP"));
  fireEvent.click(within(parent).getByRole("button", { name: "Edit" }));
  expect(screen.getByLabelText("Memory per World")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Restart All Worlds" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Restart All Worlds" }));
  await waitFor(() => expect(api.respawn).toHaveBeenCalledWith("PolarCap_1", "RESTART MAP", expect.anything()));
  expect(props.restartGate).toHaveBeenLastCalledWith(expect.objectContaining({ label: "All Polar Sink Worlds", mapScoped: true }));
});

beforeEach(() => {
  vi.clearAllMocks();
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
