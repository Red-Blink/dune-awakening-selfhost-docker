import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerPanel, type HomeTaskResult, type StorageCleanupOperation } from "./ServerPanels";
import { setConsoleAccess } from "../../lib/consoleAccess";

const mocks = vi.hoisted(() => ({
  task: vi.fn(), images: vi.fn(), cache: vi.fn(), doctor: vi.fn().mockResolvedValue({ stdout: "WARN Docker has 6 reclaimable images" }),
  schedule: vi.fn(), saveSchedule: vi.fn(), setStatus: vi.fn()
}));
const confirmation = vi.fn().mockResolvedValue(true);
const disabledSchedule = { enabled: false, canConfigure: true, running: false, lastRunAt: null, nextRunAt: null, lastStatus: null };
vi.mock("../../api/server", () => ({ serverApi: {
  status: vi.fn().mockResolvedValue({ stdout: "" }), readiness: vi.fn().mockResolvedValue({ stdout: "READY: all checks passed" }),
  ports: vi.fn().mockResolvedValue({ stdout: "" }), doctor: mocks.doctor,
  restartSchedule: vi.fn().mockResolvedValue({ stdout: "" }), restartHistory: vi.fn().mockResolvedValue({ rows: [] }),
  cleanupDockerImages: mocks.images, cleanupDockerBuildCache: mocks.cache, dockerCleanupSchedule: mocks.schedule,
  saveDockerCleanupSchedule: mocks.saveSchedule, saveConfig: vi.fn()
} }));
vi.mock("../../api/setup", () => ({ setupApi: { task: mocks.task } }));
vi.mock("./ServerHostnameSetting", () => ({ useServerHostname: () => ({ ready: true, valid: true }), ServerHostnameSetting: () => null }));
vi.mock("../../lib/usePendingRefills", async (importOriginal) => ({ ...await importOriginal<typeof import("../../lib/usePendingRefills")>(), usePendingQueues: () => ({ fuel: {}, water: {}, deletes: {}, vehicleDeletes: {}, permissions: {} }) }));

function Harness() {
  const [doctor, setDoctor] = useState("WARN Docker has 6 reclaimable images\nWARN Docker has 11.05GB of reclaimable build cache\nWARN Keep this unrelated diagnostic");
  const [visible, setVisible] = useState(true);
  const [result, setResult] = useState<HomeTaskResult | null>(null);
  const [configResult, setConfigResult] = useState<HomeTaskResult | null>(null);
  const [operation, setOperation] = useState<StorageCleanupOperation>("");
  return <><button onClick={() => setVisible(!visible)}>Navigate</button>{visible && <ServerPanel
    status="" readiness="READY: all checks passed" ports="" doctor={doctor}
    setTask={vi.fn()} setStatus={mocks.setStatus} setReadiness={vi.fn()} setPorts={vi.fn()} setDoctor={setDoctor}
    storageCleanupResult={result} setStorageCleanupResult={setResult} storageCleanupOperation={operation} setStorageCleanupOperation={setOperation}
    serverConfigResult={configResult} setServerConfigResult={setConfigResult}
    taskResult={null} setTaskResult={vi.fn()} funcomTokenResult={null} setFuncomTokenResult={vi.fn()}
    runningAction="" setRunningAction={vi.fn()} restartStartObserved={false} onError={vi.fn()} onRedeploy={vi.fn()}
    confirmAction={confirmation} restartGate={vi.fn()}
  />}</>;
}

// test/setup.ts grants "*" to every other test, so these are the only renders of
// Server Control under a limited role: each control appears only with its action.
afterEach(() => { cleanup(); window.localStorage.clear(); setConsoleAccess("ready", { username: "owner", displayName: "Owner", tier: "owner" }, ["*"]); });
function actAs(actions: string[]) { setConsoleAccess("ready", { username: "role", displayName: "Role", tier: "admin" }, actions); }
async function renderPanel() { await act(async () => { render(<Harness />); }); }
const CONTROLS = ["Start", "Stop", "Restart Battlegroup", "Redeploy", "Restart Service", "Save Settings", "Save Token"];

describe("Server Control for a limited role", () => {
  beforeEach(() => window.localStorage.setItem("arrakis.serverControlTab", "manage"));

  it("shows no control to a role that can only read the server", async () => {
    actAs(["server:read"]);
    await renderPanel();
    for (const name of CONTROLS) expect(screen.queryByRole("button", { name }), name).toBeNull();
    expect(screen.queryByLabelText("Restart Service")).toBeNull();
    expect(screen.queryByLabelText("Current Server Title")).toBeNull();
    expect(screen.queryByLabelText("Funcom token")).toBeNull();
  });

  it.each([
    ["server:start", "Start"],
    ["server:stop", "Stop"],
    ["server:restart", "Restart Battlegroup"],
    ["setup:write", "Redeploy"],
    ["server:restart-service", "Restart Service"],
    ["server:write-config", "Save Settings"]
  ])("shows only the %s control for a role that holds just that action", async (action, shown) => {
    actAs(["server:read", action]);
    await renderPanel();
    expect(screen.getByRole("button", { name: shown })).toBeVisible();
    for (const name of CONTROLS.filter((control) => control !== shown)) expect(screen.queryByRole("button", { name }), name).toBeNull();
  });

  it("shows the Restart Service select only with its button", async () => {
    actAs(["server:read", "server:restart-service"]);
    await renderPanel();
    expect(screen.getByLabelText("Restart Service")).toBeVisible();
    cleanup();
    actAs(["server:read"]);
    await renderPanel();
    expect(screen.queryByLabelText("Restart Service")).toBeNull();
  });

  it("offers the Private Network tab only with the credential action, as the server does", async () => {
    actAs(["server:read", "server:write-config"]);
    await renderPanel();
    expect(screen.queryByRole("tab", { name: "Private Network" })).toBeNull();
    cleanup();
    actAs(["server:read", "server:write-config", "server:write-credentials"]);
    await renderPanel();
    expect(screen.getByRole("tab", { name: "Private Network" })).toBeVisible();
  });

  it("needs both credential and config rights for the Funcom token", async () => {
    actAs(["server:read", "server:write-credentials"]);
    await renderPanel();
    expect(screen.queryByRole("button", { name: "Save Token" })).toBeNull();
    cleanup();
    actAs(["server:read", "server:write-credentials", "server:write-config"]);
    await renderPanel();
    expect(screen.getByLabelText("Funcom token")).toBeVisible();
  });
});
