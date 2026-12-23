import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerPanel, applyStorageCleanupReport, type HomeTaskResult, type StorageCleanupOperation } from "./ServerPanels";

const mocks = vi.hoisted(() => ({
  task: vi.fn(), images: vi.fn(), cache: vi.fn(), doctor: vi.fn().mockResolvedValue({ stdout: "WARN Docker has 6 reclaimable images" }),
  schedule: vi.fn(), saveSchedule: vi.fn(), setStatus: vi.fn()
}));
const confirmation = vi.fn().mockResolvedValue(true);
const disabledSchedule = { enabled: false, canConfigure: true, running: false, lastRunAt: null, nextRunAt: null, lastStatus: null };
vi.mock("../../api/server", () => ({ serverApi: {
  localIps: vi.fn().mockResolvedValue({ selected: "auto", addresses: [] }),
  status: vi.fn().mockResolvedValue({ stdout: "" }), readiness: vi.fn().mockResolvedValue({ stdout: "READY: all checks passed" }),
  ports: vi.fn().mockResolvedValue({ stdout: "" }), doctor: mocks.doctor,
  restartSchedule: vi.fn().mockResolvedValue({ stdout: "" }), restartHistory: vi.fn().mockResolvedValue({ rows: [] }),
  cleanupDockerImages: mocks.images, cleanupDockerBuildCache: mocks.cache, dockerCleanupSchedule: mocks.schedule,
  saveDockerCleanupSchedule: mocks.saveSchedule, saveConfig: vi.fn()
} }));
vi.mock("../../api/setup", () => ({ setupApi: { task: mocks.task } }));
import { serverApi } from "../../api/server";
vi.mock("../../api/client", async (original) => ({
  ...await original<typeof import("../../api/client")>(),
  api: vi.fn().mockResolvedValue({
    state: "connected", managed: true, ip: "100.90.1.5", selected: "auto",
    ports: { tcp: [31982, 31983], udp: [7777, 7840] }
  })
}));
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
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); window.localStorage.clear(); });
// Server Control is split into page tabs; the chosen tab is remembered across
// navigation, like the section a user left open.
describe("server settings save navigation", () => {
  beforeEach(() => { window.localStorage.setItem("arrakis.serverControlTab", "configuration"); });
  it.each(["controls", "configuration"])("opens Manage for the old %s tab with actions above settings", async (previousTab) => {
    window.localStorage.setItem("arrakis.serverControlTab", previousTab);
    await act(async () => { render(<Harness />); });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Manage", "Private Network", "Health", "Doctor Diagnostics", "Restart History"
    ]);
    expect(screen.getByRole("tab", { name: "Manage" })).toHaveAttribute("aria-selected", "true");
    const headings = screen.getAllByRole("heading", { level: 4 }).map((heading) => heading.textContent);
    expect(headings).toEqual(["Battlegroup & Service Controls", "Server Settings"]);
    expect(screen.getByRole("button", { name: "Redeploy" })).toBeVisible();
    expect(screen.getByLabelText("Restart Service")).toBeVisible();
    expect(screen.getByLabelText("Current Server Title")).toBeVisible();
    expect(screen.getByLabelText("Funcom token")).toBeVisible();
  });
  it("shows animated settings progress and a temporary success message on Private Network", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem("arrakis.serverControlTab", "private-network");
    const task: Awaited<ReturnType<typeof serverApi.saveConfig>>["task"] = {
      id: "network", type: "server", operation: "serverConfig", status: "succeeded",
      currentStep: "Done", progressMessage: "", logLines: [], warnings: [],
      startedAt: "2026-12-18T00:00:00Z", finishedAt: "2026-12-18T00:00:11Z", errorMessage: null
    };
    let complete!: () => void;
    vi.mocked(serverApi.saveConfig).mockImplementationOnce(() => new Promise(resolve => {
      complete = () => resolve({ task });
    }));
    await act(async () => { render(<Harness />); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Apply and Restart" })); });
    const progress = screen.getByText(/Saving Settings/);
    expect(progress).toHaveClass("loading-dots");
    expect(progress.closest('[role="status"]')).toHaveClass("inline-task-result", "result-running");
    await act(async () => { await vi.advanceTimersByTimeAsync(11000); });
    expect(progress).toBeVisible();
    await act(async () => { complete(); });
    const saved = screen.getByText(/Settings Saved Successfully/);
    expect(saved).not.toHaveClass("loading-dots");
    expect(saved.closest('[role="status"]')).toHaveClass("inline-task-result", "result-ok");
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(saved).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(saved).not.toBeInTheDocument();
  });
  it.each(["succeeded", "failed"])("keeps tracking the same save and shows its %s result after returning", async status => {
    vi.useFakeTimers();
    const task = { id: "settings", status: "running", logLines: [{ line: "Restarting director so the settings can be published..." }] };
    vi.mocked(serverApi.saveConfig).mockResolvedValue({ task } as Awaited<ReturnType<typeof serverApi.saveConfig>>);
    mocks.task.mockResolvedValue({ task: { ...task, logLines: [{ line: "Restarting Overmap so the updated network addresses can be used..." }] } });
    await act(async () => { render(<Harness />); });
    fireEvent.change(screen.getByLabelText("Current Server Title"), { target: { value: "Test Server" } });
    await act(async () => { fireEvent.change(screen.getByLabelText("Mode"), { target: { value: "local" } }); });
    expect(screen.getByLabelText("Local IP")).toHaveValue("auto");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save Settings" })); });
    expect(serverApi.saveConfig).toHaveBeenCalledWith({ title: "Test Server", mode: "local", localIp: "auto" });
    const navigate = () => fireEvent.click(screen.getByRole("button", { name: "Navigate" }));
    navigate();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    navigate();
    expect(screen.getByText(/Restarting Overmap/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save Settings" })).toBeDisabled();
    navigate();
    mocks.task.mockResolvedValue({ task: { ...task, status } });
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    navigate();
    expect(screen.getByText(status === "succeeded" ? /Settings Saved Successfully/ : /Settings Save Failed/)).toBeVisible();
    expect(serverApi.saveConfig).toHaveBeenCalledTimes(1);
  });
});
describe("storage cleanup navigation", () => {
  beforeEach(() => {
    window.localStorage.setItem("arrakis.serverControlTab", "doctor");
    mocks.schedule.mockResolvedValue(disabledSchedule);
  });
  it("places Doctor Diagnostics immediately after Health and defaults automatic cleanup to off", async () => {
    window.localStorage.setItem("arrakis.serverControlTab", "health");
    await act(async () => { render(<Harness />); });
    const health = screen.getByRole("tab", { name: "Health" });
    const doctor = screen.getByRole("tab", { name: "Doctor Diagnostics" });
    expect(health.nextElementSibling).toBe(doctor);
    expect(screen.queryByRole("heading", { name: "Doctor Diagnostics" })).toBeNull();
    expect(mocks.schedule).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(doctor); });
    expect(screen.getByRole("heading", { name: "Doctor Diagnostics" })).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Automatic Docker Cleanup" })).not.toBeChecked();
  });
  it("saves an explicit opt-in with host-wide confirmation and shows the next run", async () => {
    let schedule: { enabled: boolean; canConfigure: boolean; running: boolean; lastRunAt: null; nextRunAt: string | null; lastStatus: null } = disabledSchedule;
    mocks.schedule.mockImplementation(async () => schedule);
    mocks.saveSchedule.mockImplementation(async (enabled: boolean) => {
      schedule = { ...schedule, enabled, nextRunAt: enabled ? "2026-12-14T11:00:00.000Z" : null };
      return schedule;
    });
    await act(async () => { render(<Harness />); });
    const toggle = screen.getByRole("checkbox", { name: "Automatic Docker Cleanup" });
    confirmation.mockResolvedValueOnce(false);
    await act(async () => { fireEvent.click(toggle); });
    expect(mocks.saveSchedule).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(toggle); });
    expect(confirmation.mock.calls[0][0]).toContain("across this Docker host");
    expect(mocks.saveSchedule).toHaveBeenCalledWith(true);
    expect(toggle).toBeChecked();
    expect(screen.getByText("Next Cleanup")).toBeVisible();
    await act(async () => { fireEvent.click(toggle); });
    expect(mocks.saveSchedule).toHaveBeenCalledWith(false);
    expect(toggle).not.toBeChecked();
  });
  it("explains host-wide image removal and runs nothing when confirmation is declined", async () => {
    confirmation.mockResolvedValueOnce(false);
    await act(async () => { render(<Harness />); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clean Images" })); });
    const message = confirmation.mock.calls[0][0];
    expect(message).toContain("other projects' unused images");
    expect(message).toContain("running or stopped containers");
    expect(message).toContain("configured startup images");
    expect(mocks.images).not.toHaveBeenCalled();
  });
  it.each(["images", "cache"])("updates storage cards immediately after verified %s cleanup, ignoring an older pending scan", async (operation) => {
    let finishDoctor!: (value: { stdout: string }) => void;
    mocks.doctor.mockImplementationOnce(() => new Promise((resolve) => { finishDoctor = resolve; }));
    const report = "STORAGE_RESULT OK   No unused Docker images eligible for cleanup\nSTORAGE_RESULT OK   Reclaimable Docker build cache: 0B";
    const completed = { task: { id: "cleanup", status: "succeeded", logLines: [{ line: report }] } };
    (operation === "images" ? mocks.images : mocks.cache).mockResolvedValue(completed);
    await act(async () => { render(<Harness />); });
    expect(screen.getByRole("button", { name: "Clean Images" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clean Build Cache" })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: operation === "images" ? "Clean Images" : "Clean Build Cache" })); });
    expect(screen.queryByRole("button", { name: "Clean Images" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clean Build Cache" })).toBeNull();
    expect(screen.getByText("Keep this unrelated diagnostic")).toBeTruthy();
    expect(mocks.doctor).toHaveBeenCalledTimes(1);
    await act(async () => { finishDoctor({ stdout: "WARN Docker has 6 reclaimable images" }); });
    expect(screen.queryByRole("button", { name: "Clean Images" })).toBeNull();
  });
  it("retains genuine remaining storage warnings and ignores incomplete reports", () => {
    const previous = "WARN Keep this unrelated diagnostic\nWARN Docker has 6 reclaimable images";
    expect(applyStorageCleanupReport(previous, "")).toBe(previous);
    expect(applyStorageCleanupReport(previous, "STORAGE_RESULT OK   No obsolete project-owned Docker images found")).toBe(previous);
    const next = applyStorageCleanupReport(previous, "STORAGE_RESULT WARN Docker has 1 unused image(s) that can be cleaned (up to 98GB)\nSTORAGE_RESULT WARN Docker has 12GB of reclaimable build cache");
    expect(next).toContain("WARN Keep this unrelated diagnostic");
    expect(next).toContain("1 unused image(s)");
    expect(next).toContain("up to 98GB");
    expect(next).toContain("12GB of reclaimable build cache");
    expect(next).not.toContain("6 reclaimable images");
  });
  it("loads server status without waiting for slow diagnostics", async () => {
    mocks.doctor.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { render(<Harness />); });
    expect(mocks.setStatus).toHaveBeenCalledWith("");
    expect(screen.getByText("Scanning")).toHaveClass("loading-dots");
  });
  it.each(["succeeded", "failed"])("keeps the running task and its %s result across page changes", async (status) => {
    vi.useFakeTimers();
    mocks.images.mockResolvedValue({ task: { id: "cleanup", status: "running" } });
    mocks.task.mockResolvedValue({ task: { id: "cleanup", status: "running" } });
    render(<Harness />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clean Images" })); });
    expect(screen.getByText("Clean Images")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Navigate" }));
    // A cleanup can run longer than the former three-minute polling limit.
    await act(async () => { for (let i = 0; i < 181; i++) await vi.advanceTimersByTimeAsync(1000); });
    fireEvent.click(screen.getByRole("button", { name: "Navigate" }));
    expect(screen.getByText("Clean Images")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cleaning..." }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Navigate" }));
    mocks.task.mockResolvedValue({ task: { id: "cleanup", status, logLines: [] } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    fireEvent.click(screen.getByRole("button", { name: "Navigate" }));
    expect(screen.getByText(status === "succeeded" ? "Action completed." : "Image Cleanup Failed.")).toBeTruthy();
    expect(mocks.images).toHaveBeenCalledTimes(1);
  });
});
