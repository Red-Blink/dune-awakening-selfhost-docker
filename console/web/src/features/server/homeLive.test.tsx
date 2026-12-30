import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RestartHistoryRow, RestartQueueEntry } from "../../api/server";
import { dockerCleanupFinding, formatDuration, nextRestart, readLater, sortedBackups, storeLater, timeAgo } from "./homeGlanceData";
import { nextBackupAt, nextDailyAt, playersOverTime, restartsWithin, valueAt, type RecordedSession } from "./homeTimelineData";
import { HomePanel } from "./ServerPanels";

const mocks = vi.hoisted(() => ({ players: vi.fn(), memory: vi.fn(), schedule: vi.fn(), queue: vi.fn(), cancel: vi.fn(), backups: vi.fn(), createBackup: vi.fn(), auto: vi.fn(), sessions: vi.fn(), history: vi.fn(), doctor: vi.fn(), checkGame: vi.fn(), task: vi.fn(), clean: vi.fn(), stop: vi.fn() }));
vi.mock("../../api/players", () => ({ playersApi: { list: mocks.players } }));
vi.mock("../../api/maps", () => ({ mapsApi: { liveMemory: mocks.memory } }));
vi.mock("../../api/backups", () => ({ backupsApi: { list: mocks.backups, autoStatus: mocks.auto, create: mocks.createBackup } }));
vi.mock("../../api/updates", () => ({ updatesApi: { checkGame: mocks.checkGame } }));
vi.mock("../../api/setup", () => ({ setupApi: { task: mocks.task } }));
vi.mock("../../api/server", () => ({ serverApi: { restartSchedule: mocks.schedule, restartQueue: mocks.queue, cancelRestartQueue: mocks.cancel, performanceHistory: mocks.history, doctor: mocks.doctor, cleanupDockerImages: mocks.clean, stop: mocks.stop,
  performance: vi.fn().mockResolvedValue({ cpuPercent: 24, memory: { usedBytes: 41 * 1024 ** 3, totalBytes: 64 * 1024 ** 3, availableBytes: 0, percent: 64 }, disk: { usedBytes: 1, totalBytes: 2, freeBytes: 1, percent: 50 }, uptimeSeconds: 1, uptime: "1d", sampledAt: "" }),
  restartHistory: vi.fn().mockResolvedValue({ rows: [], lastBattlegroupRestart: null }), checkFuncomToken: vi.fn().mockResolvedValue({ ok: true }) } }));
vi.mock("../../api/client", () => ({ api: mocks.sessions, fetchConsoleAuthState: vi.fn().mockResolvedValue({ config: { version: "1.4.59" } }) }));
vi.mock("../../lib/usePendingRefills", async (original) => ({ ...await original<typeof import("../../lib/usePendingRefills")>(), usePendingQueues: () => ({ fuel: {}, water: {}, deletes: {}, vehicleDeletes: {}, permissions: {} }) }));

const HOUR = 3600000, now = Date.parse("2026-12-26T20:00:00Z");
const iso = (hours: number) => new Date(now - hours * HOUR).toISOString();
const session = (id: string, from: number, to: number | null): RecordedSession => ({ account_id: id, started_at: iso(from), last_seen_at: iso(to ?? 0), ended_at: to === null ? null : iso(to), active: to === null });

describe("playersOverTime", () => {
  it("counts overlapping sessions and ends with who is online now", () => {
    const points = playersOverTime([session("a", 5, 2), session("b", 4, null), session("c", 1, null)], now);
    const at = (hours: number) => points.find((point) => point.at === now - hours * HOUR)?.value;
    expect([at(5), at(4), at(2), at(1)]).toEqual([1, 2, 1, 2]);
    expect(points.at(-1)).toEqual({ at: now, value: 2 });
  });
  it("starts at the first recorded session instead of drawing an unrecorded zero", () => {
    expect(playersOverTime([session("a", 5, 2)], now)[0].at).toBe(now - 5 * HOUR);
    expect(playersOverTime([session("a", 40, null)], now)[0].at).toBe(now - 20 * HOUR);
  });
  it("reports no value where nothing was recorded", () => {
    expect(playersOverTime([], now)).toEqual([]);
    const points = playersOverTime([session("a", 5, 2)], now);
    expect(valueAt(points, now - 4 * HOUR)).toBe(1);
    expect(valueAt(points, now - 9 * HOUR)).toBeNull();
  });
});

it("marks only map and Battlegroup restarts inside the shown time", () => {
  const row = (id: string, scope: RestartHistoryRow["scope"], hours: number) => ({ id, scope, finishedAt: iso(hours) }) as RestartHistoryRow;
  expect(restartsWithin([row("in", "battlegroup", 2), row("old", "map", 30), row("svc", "service", 1)], now - 24 * HOUR, now).map((item) => item.row.id)).toEqual(["in"]);
});

describe("nextRestart", () => {
  const schedule = "Scheduled restart enabled: true\nRestart time: 04:00\nNotify players before:    15 minutes\nSystemd timer:           active";
  it("reads the daily schedule only when its timer runs", () => {
    expect(nextRestart(schedule, [])).toEqual({ kind: "daily", time: "04:00", notify: 15 });
    expect(nextRestart(schedule.replace(" active", " inactive"), [])).toEqual({ kind: "none" });
    expect(nextRestart(schedule.replace("true", "false"), [])).toEqual({ kind: "none" });
  });
  it("prefers a restart that is already counting down", () => {
    const entry = (remainingSeconds: number, target: "battlegroup" | "map") => ({ remainingSeconds, target, mapLabel: "Arrakeen", status: "counting" }) as RestartQueueEntry;
    expect(nextRestart(schedule, [entry(300, "battlegroup"), entry(90, "map")])).toEqual({ kind: "queued", seconds: 90, target: "Arrakeen", restarting: false });
  });
  it("formats the countdown", () => { expect([formatDuration(65), formatDuration(3725)]).toEqual(["00:01:05", "01:02:05"]); });
});

it("finds the next daily time on the server's clock, not the browser's", () => {
  // 20:00 UTC is 21:00 on a server at UTC+1.
  expect(nextDailyAt("21:30", 60, now)).toBe(now + HOUR / 2);
  expect(nextDailyAt("04:00", 60, now)).toBe(now + 7 * HOUR);
  expect(nextDailyAt("unset", 0, now)).toBeNull();
});

it("expects the next backup at its daily time or one interval after the last automatic run", () => {
  const auto = { enabled: true, backupTime: "05:00", intervalHours: "6" };
  expect(nextBackupAt(auto, now - 5 * HOUR, 0, now)).toBe(now + HOUR);
  expect(nextBackupAt(auto, now - 8 * HOUR, 0, now)).toBe(now + 9 * HOUR);
  expect(nextBackupAt({ ...auto, intervalHours: "24" }, now - 5 * HOUR, 0, now)).toBe(now + 9 * HOUR);
  expect(nextBackupAt({ ...auto, enabled: false }, now, 0, now)).toBeNull();
});

it("orders backups by the server's sort value and names their age", () => {
  expect(sortedBackups([{ name: "a", createdSort: 1 }, { name: "b", createdSort: 5 }]).map((row) => row.name)).toEqual(["b", "a"]);
  expect([timeAgo(now, now), timeAgo(now - 5 * HOUR, now), timeAgo(now - 72 * HOUR, now)]).toEqual(["Just Now", "5 h ago", "3 d ago"]);
});

it("reads the cleanup finding only from Doctor's own warning", () => {
  expect(dockerCleanupFinding("OK   No unused Docker images eligible for cleanup")).toBeNull();
  expect(dockerCleanupFinding("WARN Docker has 6 unused image(s) that can be cleaned (up to 11.3GB)")).toEqual({ title: "Up to 11.3 GB of Unused Docker Images" });
  expect(dockerCleanupFinding("WARN Docker has 1 unused image(s) that can be cleaned")).toEqual({ title: "1 Unused Docker Image" });
});

it("forgets reminders whose day has come", () => {
  storeLater({ old: 5, open: Date.now() + 1000 });
  expect(Object.keys(readLater())).toEqual(["open"]);
});

describe("Home", () => {
  const STATUS = "Title: Kovalt\nOverall: READY\nPopulation: 1/60\n=== Containers ===\ndune-postgres Up 5 minutes\n";
  const confirmAction = vi.fn(), onNavigate = vi.fn();
  const row = (map: string, gib: number) => ({ container: `dune-server-${map}`, map, usedBytes: gib * 1024 ** 3, limitBytes: 16 * 1024 ** 3, percent: gib / 16 * 100, raw: "" });
  const done = (lines: string[] = []) => ({ id: "t", status: "succeeded", logLines: lines.map((line) => ({ line })) });
  beforeEach(() => {
    localStorage.clear(); vi.clearAllMocks();
    mocks.players.mockResolvedValue({ rows: [{ actor_id: "1", character_name: "Aster Vale", map: "HaggaBasin" }], statusCounts: { online: 1 } });
    mocks.memory.mockResolvedValue({ rows: [row("gateway", 9), row("Overmap", 1), row("Survival_1", 2)] });
    mocks.schedule.mockResolvedValue({ stdout: "", exitCode: 0 });
    mocks.queue.mockResolvedValue({ state: { entries: [] } });
    mocks.backups.mockResolvedValue({ stdout: "", rows: [] });
    mocks.auto.mockResolvedValue({ status: { enabled: false } });
    mocks.history.mockResolvedValue({ intervalMinutes: 5, utcOffsetMinutes: 0, samples: [] });
    mocks.sessions.mockRejectedValue(new Error("Forbidden"));
    mocks.doctor.mockResolvedValue({ stdout: "" });
    mocks.checkGame.mockResolvedValue({ task: done(["Current build: 26324834", "Latest build: 26324834"]) });
  });
  async function mount(props = {}, wrap = false) {
    const panel = <HomePanel status={STATUS} readiness="READY: all checks passed" taskResult={null} setTaskResult={vi.fn()} funcomTokenResult={null} setFuncomTokenResult={vi.fn()} runningAction="" restartStartObserved={false} setRunningAction={vi.fn()}
      onLoad={vi.fn().mockResolvedValue({ statusLoaded: true, readinessLoaded: true, statusError: "", readinessError: "", statusText: STATUS, readinessText: "READY: all checks passed", sampledAtMs: Date.now() })}
      confirmAction={confirmAction} restartGate={vi.fn()} onNavigate={onNavigate} {...props} />;
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(wrap ? <div className="skin-embedded-source">{panel}</div> : panel); });
    return view;
  }
  const tile = (title: string) => within(screen.getByRole("heading", { name: title }).closest("article")!);

  it("shows one named initial wait and offers a retry instead of leaving a spinner on failure", async () => {
    let fail!: (error: Error) => void;
    const onLoad = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValue({ statusLoaded: true, readinessLoaded: true, sampledAtMs: Date.now() });
    await mount({ status: "", readiness: "", onLoad });
    expect(screen.getByRole("status")).toHaveTextContent("Loading Server Status and Readiness");
    expect(screen.queryByRole("button", { name: "Restart Battlegroup" })).toBeNull();
    await act(async () => { fail(new Error("Status unavailable")); });
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry Status Check" })); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh Status" })).toBeEnabled();
  });

  it("keeps cached status visible while the first tile and diagnostics reads complete", async () => {
    let readMemory!: (result: unknown) => void, readDoctor!: (result: unknown) => void;
    mocks.memory.mockImplementationOnce(() => new Promise((resolve) => { readMemory = resolve; }));
    mocks.doctor.mockImplementationOnce(() => new Promise((resolve) => { readDoctor = resolve; }));
    const { container } = await mount();
    expect(screen.getByText("Loading Home Overview")).toBeVisible();
    expect(container.querySelectorAll(".sp-loading-status")).toHaveLength(1);
    expect(screen.queryByText("Nothing Needs Your Attention")).toBeNull();
    expect(tile("Players Online").getByText("Aster Vale")).toBeVisible();
    expect(tile("Memory per Map").getByText("Loading")).toBeVisible();
    await act(async () => { readMemory({ rows: [row("Overmap", 1)] }); });
    expect(tile("Memory per Map").queryByText("Loading")).toBeNull();
    expect(tile("Memory per Map").getByRole("meter")).toBeVisible();
    expect(screen.getByText("Checking Game Updates and Docker Storage")).toBeVisible();
    expect(screen.queryByText("Nothing Needs Your Attention")).toBeNull();
    await act(async () => { readDoctor({ stdout: "OK" }); });
    expect(screen.getByText("Nothing Needs Your Attention")).toBeVisible();
    expect(container.querySelector(".sp-loading-status")).toBeNull();
  });

  it("does not return to the initial wait during a later refresh", async () => {
    const { container } = await mount();
    let readPlayers!: (result: unknown) => void;
    mocks.players.mockImplementationOnce(() => new Promise((resolve) => { readPlayers = resolve; }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Refresh Status" })); });
    expect(mocks.players).toHaveBeenCalledTimes(2);
    expect(container.querySelector(".sp-loading-status")).toBeNull();
    expect(tile("Players Online").getByText("Aster Vale")).toBeVisible();
    await act(async () => { readPlayers({ rows: [], statusCounts: { online: 0 } }); });
    expect(tile("Players Online").getByText("Nobody is online right now.")).toBeVisible();
  });

  it("shows eight live tiles and hides the gateway container from the maps", async () => {
    await mount();
    expect([...document.querySelectorAll("article")].map((node) => node.getAttribute("aria-label"))).toEqual(["Open Players Online", "Open Memory per Map", "Open Next Restart", "Open CPU Load", "Open Last Backup", "Open Readiness", "Open Regis Tanks", "Open Version"]);
    expect(tile("Players Online").getByText("Aster Vale")).toBeVisible();
    expect(tile("Players Online").getByText("of 60")).toBeVisible();
    expect(tile("Memory per Map").getAllByRole("meter").map((node) => node.getAttribute("aria-label"))).toEqual(["Hagga Basin", "Overland"]);
    expect(tile("Next Restart").getByText("Not Scheduled")).toBeVisible();
    expect(tile("Last Backup").getByText("No Backup Yet")).toBeVisible();
    expect(tile("Version").getByText("v1.4.59")).toBeVisible();
  });
  it("says what it cannot read instead of showing a zero", async () => {
    mocks.memory.mockRejectedValue(new Error("Forbidden")); mocks.backups.mockRejectedValue(new Error("Forbidden"));
    await mount();
    expect(tile("Memory per Map").getByText("Unavailable")).toBeVisible();
    expect(tile("Last Backup").getByText("Unavailable")).toBeVisible();
  });
  it("cancels a restart that is counting down through the queue", async () => {
    mocks.queue.mockResolvedValue({ state: { entries: [{ id: "q1", status: "counting", target: "battlegroup", remainingSeconds: 300 }] } });
    mocks.cancel.mockResolvedValue({ ok: true });
    await mount();
    await act(async () => { fireEvent.click(tile("Next Restart").getByRole("button", { name: "Cancel Restart" })); });
    expect(mocks.cancel).toHaveBeenCalledWith({ id: "q1" });
  });
  it("draws no check for a backup that failed", async () => {
    mocks.createBackup.mockResolvedValue({ task: { id: "b", status: "failed", errorMessage: "disk full", logLines: [] } });
    await mount();
    await act(async () => { fireEvent.click(tile("Last Backup").getByRole("button", { name: "Create Backup" })); });
    expect(tile("Last Backup").queryByText("Created")).toBeNull();
    expect(tile("Last Backup").getByRole("button", { name: "Create Backup" })).toBeEnabled();
  });
  it("lists a new game build and unused images, and moves a reminder to tomorrow", async () => {
    mocks.checkGame.mockResolvedValue({ task: done(["Current build: 26324834", "Latest build: 26391207", "Update is available"]) });
    mocks.doctor.mockResolvedValue({ stdout: "WARN Docker has 6 unused image(s) that can be cleaned (up to 11.3GB)" });
    await mount();
    const list = within(screen.getByRole("region", { name: "Needs Attention" }));
    await waitFor(() => expect(list.getByText("Game Update Available")).toBeVisible());
    fireEvent.click(list.getByRole("button", { name: "Review Update" }));
    expect(onNavigate).toHaveBeenCalledWith("Updates");
    fireEvent.click(list.getAllByRole("button", { name: "Later" })[0]);
    expect(list.queryByText("Game Update Available")).toBeNull();
    confirmAction.mockResolvedValue(false);
    await act(async () => { fireEvent.click(list.getByRole("button", { name: "Clean Up" })); });
    expect(confirmAction).toHaveBeenCalledWith(expect.stringContaining("Remove unused images across this Docker host"), expect.objectContaining({ danger: true }));
    expect(mocks.clean).not.toHaveBeenCalled();
    expect(list.queryByText("Cleaned Up")).toBeNull();
  });
  it("remembers the order chosen with the handle", async () => {
    const view = await mount();
    fireEvent.keyDown(screen.getByRole("button", { name: "Move Memory per Map" }), { key: "ArrowLeft" });
    view.unmount();
    await mount();
    expect(document.querySelector("article")).toHaveAttribute("aria-label", "Open Memory per Map");
  });
  it("keeps the same eight single-slot tiles and keyboard order as the server fills up", async () => {
    mocks.players.mockResolvedValueOnce({ rows: [], statusCounts: { online: 0 } });
    const { container } = await mount();
    const slots = () => [...container.querySelectorAll(".sp-home-bento > [data-sort-id]")];
    expect(tile("Players Online").getByText("Nobody is online right now.")).toBeVisible();
    expect(slots()).toHaveLength(8);
    fireEvent.keyDown(screen.getByRole("button", { name: "Move Players Online" }), { key: "ArrowRight" });
    const ordered = slots();
    expect(ordered[1]).toHaveAttribute("data-sort-id", "players");
    const rows = Array.from({ length: 4 }, (_, i) => ({ actor_id: String(i), character_name: `Pilot ${i}`, map: "HaggaBasin" }));
    mocks.players.mockResolvedValueOnce({ rows, statusCounts: { online: 4 } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Refresh Status" })); });
    expect(tile("Players Online").getAllByText(/^Pilot /)).toHaveLength(4);
    expect(slots()).toEqual(ordered);
    expect(container.querySelector(".sp-home-bento > :is(.tall, .wide)")).toBeNull();
  });
  it("loads nothing extra while another dashboard embeds a Home widget", async () => {
    await mount({}, true);
    expect(mocks.players).not.toHaveBeenCalled();
    expect(mocks.doctor).not.toHaveBeenCalled();
  });
  it("keeps the horizon without sessions and reads out only recorded values", async () => {
    await mount();
    const slider = screen.getByRole("slider", { name: "Time of Day" });
    expect(slider).toHaveAttribute("aria-valuetext", "Now: 1 players, CPU 24%, memory 41 GB");
    fireEvent.change(slider, { target: { value: "-6" } });
    expect(slider.getAttribute("aria-valuetext")).toMatch(/: – players, CPU –, memory –$/);
  });
  it("runs a stop the power menu already confirmed", async () => {
    mocks.stop.mockRejectedValue(new Error("refused"));
    const handled = vi.fn();
    await mount({ actionRequest: { action: "stop", nonce: 1 }, onActionRequestHandled: handled });
    expect(handled).toHaveBeenCalledOnce();
    expect(mocks.stop).toHaveBeenCalledOnce();
  });
});
