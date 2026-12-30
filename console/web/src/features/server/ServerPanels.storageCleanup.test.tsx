import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerPanel, applyStorageCleanupReport, type HomeTaskResult, type StorageCleanupOperation } from "./ServerPanels";
import { statusText } from "./homeStatusFixtures";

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
  saveDockerCleanupSchedule: mocks.saveSchedule, saveConfig: vi.fn(), restartService: vi.fn(), stop: vi.fn(), restartQueue: vi.fn()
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

function Harness({ status = "", readiness = "READY: all checks passed" }: { status?: string; readiness?: string }) {
  const [doctor, setDoctor] = useState("WARN Docker has 6 reclaimable images\nWARN Docker has 11.05GB of reclaimable build cache\nWARN Keep this unrelated diagnostic");
  const [visible, setVisible] = useState(true);
  const [result, setResult] = useState<HomeTaskResult | null>(null);
  const [configResult, setConfigResult] = useState<HomeTaskResult | null>(null);
  const [operation, setOperation] = useState<StorageCleanupOperation>("");
  return <><button onClick={() => setVisible(!visible)}>Navigate</button>{visible && <ServerPanel
    status={status} readiness={readiness} ports="" doctor={doctor}
    setTask={vi.fn()} setStatus={mocks.setStatus} setReadiness={vi.fn()} setPorts={vi.fn()} setDoctor={setDoctor}
    storageCleanupResult={result} setStorageCleanupResult={setResult} storageCleanupOperation={operation} setStorageCleanupOperation={setOperation}
    serverConfigResult={configResult} setServerConfigResult={setConfigResult}
    taskResult={null} setTaskResult={vi.fn()} funcomTokenResult={null} setFuncomTokenResult={vi.fn()}
    runningAction="" setRunningAction={vi.fn()} restartStartObserved={false} onError={vi.fn()} onRedeploy={vi.fn()}
    confirmAction={confirmation} restartGate={vi.fn()}
  />}</>;
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); window.localStorage.clear(); });
describe("Battlegroup parts and stop", () => {
  it("shows a single initial lifecycle wait and ends it when the status request fails", async () => {
    let fail!: (error: Error) => void;
    vi.mocked(serverApi.status).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    vi.mocked(serverApi.readiness).mockRejectedValueOnce(new Error("Readiness unavailable"));
    await act(async () => { render(<Harness readiness="" />); });
    expect(screen.getByText("Loading Server Status and Readiness").closest('[role="status"]')).toBeVisible();
    expect(screen.getByRole("button", { name: "Restart Battlegroup" })).toBeDisabled();
    await act(async () => { fail(new Error("Status unavailable")); });
    expect(screen.queryByText("Loading Server Status and Readiness")).toBeNull();
    expect(screen.getByRole("heading", { name: "Server Status Unavailable" })).toBeVisible();
  });

  it("shows service restarts beside the correct subsystem and runs the existing restart gate directly", async () => {
    vi.mocked(serverApi.restartService).mockResolvedValue({ queued: true });
    vi.mocked(serverApi.restartQueue).mockRejectedValue(new Error("unavailable"));
    await act(async () => { render(<Harness status={statusText()} />); });
    const view = within(screen.getByRole("article", { name: "Messaging" }));
    expect(view.queryByRole("button", { name: "Restart Director" })).toBeNull();
    expect(view.queryByRole("button", { name: "Restart RabbitMQ Admin" })).not.toBeInTheDocument();
    // The same control opens and closes, and it stays in its place.
    const details = view.getByRole("button", { name: "Messaging details" });
    expect(view.queryByText("dune-rmq-game")).toBeNull();
    fireEvent.click(details);
    expect(details).toHaveAttribute("aria-expanded", "true");
    expect(view.getByText("dune-rmq-game")).toBeVisible();
    expect(view.getByRole("button", { name: "Restart RabbitMQ Admin" })).toBeVisible();
    fireEvent.click(details);
    expect(view.queryByText("dune-rmq-game")).toBeNull();
    fireEvent.click(details);
    expect(serverApi.restartService).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Restart Battlegroup" })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => { fireEvent.click(view.getByRole("button", { name: "Restart Text Router" })); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(serverApi.restartService).toHaveBeenCalledWith("text-router", expect.anything());
  });
  it("stops only after the second confirmation and asks no further dialog", async () => {
    vi.mocked(serverApi.stop).mockRejectedValue(new Error("stop refused"));
    await act(async () => { render(<Harness />); });
    fireEvent.click(screen.getByRole("button", { name: "Hold to Stop" }));
    expect(serverApi.stop).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Click Again to Confirm" })); });
    expect(serverApi.stop).toHaveBeenCalledOnce();
    expect(confirmation).not.toHaveBeenCalled();
  });
});
// Server Control is split into page tabs; the chosen tab is remembered across
// navigation, like the section a user left open.
describe("server settings save navigation", () => {
  beforeEach(() => { window.localStorage.setItem("arrakis.serverControlTab", "configuration"); });
  it.each(["controls", "configuration"])("opens Control for the old %s tab with actions above settings", async (previousTab) => {
    window.localStorage.setItem("arrakis.serverControlTab", previousTab);
    await act(async () => { render(<Harness />); });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Control", "Connection", "Health", "Restarts"
    ]);
    expect(screen.getByRole("tab", { name: "Control" })).toHaveAttribute("aria-selected", "true");
    const headings = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(headings.slice(1)).toEqual(["Server Settings", "Scheduled Restart"]);
    expect(screen.getByRole("button", { name: /^Redeploy Services/ })).toBeVisible();
    expect(screen.getByLabelText(/^Server Title/)).toBeVisible();
    expect(screen.getByLabelText("Funcom token")).toBeVisible();
  });
  it("shows animated settings progress and a temporary success message on Private Network", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem("arrakis.serverControlTab", "connection");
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
    fireEvent.change(screen.getByLabelText(/^Server Title/), { target: { value: "Test Server" } });
    fireEvent.click(screen.getByRole("tab", { name: "Connection" }));
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Local" })); });
    expect(screen.getByLabelText("Local IP")).toHaveValue("auto");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save Settings" })); });
    expect(serverApi.saveConfig).toHaveBeenCalledWith({ title: "Test Server", mode: "local", localIp: "auto" });
    const navigate = () => fireEvent.click(screen.getByRole("button", { name: "Navigate" }));
    navigate();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    navigate();
    expect(screen.getByText(/Restarting Overmap/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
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
    window.localStorage.setItem("arrakis.serverControlTab", "health");
    mocks.schedule.mockResolvedValue(disabledSchedule);
  });
  it("keeps the storage schedule on Health only, with other findings below it and automatic cleanup off", async () => {
    window.localStorage.setItem("arrakis.serverControlTab", "control");
    await act(async () => { render(<Harness />); });
    expect(screen.queryByRole("heading", { name: "Doctor Diagnostics" })).toBeNull();
    expect(mocks.schedule).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Health" })); });
    expect(screen.getByRole("heading", { name: "Docker Storage" })).toBeVisible();
    expect(screen.getByRole("switch", { name: "Clean Up Every Week" })).not.toBeChecked();
  });
  it("saves an explicit opt-in with host-wide confirmation and shows the next run", async () => {
    let schedule: { enabled: boolean; canConfigure: boolean; running: boolean; lastRunAt: null; nextRunAt: string | null; lastStatus: null } = disabledSchedule;
    mocks.schedule.mockImplementation(async () => schedule);
    mocks.saveSchedule.mockImplementation(async (enabled: boolean) => {
      schedule = { ...schedule, enabled, nextRunAt: enabled ? "2026-12-14T11:00:00.000Z" : null };
      return schedule;
    });
    await act(async () => { render(<Harness />); });
    const toggle = screen.getByRole("switch", { name: "Clean Up Every Week" });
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
    window.localStorage.setItem("arrakis.serverControlTab", "control");
    mocks.doctor.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { render(<Harness />); });
    expect(mocks.setStatus).toHaveBeenCalledWith("");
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
