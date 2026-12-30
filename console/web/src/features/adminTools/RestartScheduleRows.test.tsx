import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { serverApi, type RestartQueueResponse, type RestartQueueSettings } from "../../api/server";
import { AdminToolsPanel } from "./AdminToolsPanel";

// Any API the panel loads fails unless a test sets it; the panel treats that as unavailable.
function apiStub() {
  const fns: Record<string, ReturnType<typeof vi.fn>> = {};
  return new Proxy(fns, { get: (target, key: string) => (target[key] ??= vi.fn(async () => { throw new Error("not stubbed"); })) });
}
vi.mock("../../api/admin", () => ({ adminApi: apiStub() }));
vi.mock("../../api/server", () => ({ serverApi: apiStub() }));
vi.mock("../../api/players", () => ({ playersApi: apiStub() }));
vi.mock("../../api/liveMap", () => ({ liveMapApi: apiStub() }));
vi.mock("../../api/maps", () => ({ mapsApi: apiStub() }));
vi.mock("../../api/setup", () => ({ setupApi: apiStub() }));

const ok = (stdout: string) => ({ ok: true, exitCode: 0, stdout, stderr: "" });
const queueSettings: RestartQueueSettings = { enabled: true, defaultCountdownMinutes: 15, broadcastCheckpoints: [15, 10, 5, 1], broadcastDurationSec: 10, recoveryGraceMinutes: 5, messages: {} as RestartQueueSettings["messages"] };
const queue = (entries: RestartQueueResponse["state"]["entries"] = []) =>
  ({ settings: queueSettings, defaults: queueSettings, state: { entries }, playersOnline: 3, battlegroupPlayersOnline: 3, playersOnlineSupported: true }) as unknown as RestartQueueResponse;

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(serverApi.restartSchedule).mockResolvedValue(ok("Scheduled Restart Enabled: true\nSystemd Timer: active\nRestart Time: 05:00\nNotify Players Before: 15 minutes") as never);
  vi.mocked(serverApi.restartQueue).mockResolvedValue(queue());
});

const openScheduleTab = () => render(<AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} />);
const row = (title: string) => screen.getByRole("button", { name: `${title} Settings` });
const says = (title: string, text: string) => waitFor(() => expect(within(row(title)).getAllByText(text).length).toBeGreaterThan(0));

test("every restart feature is a row with its switch and opens its settings", async () => {
  openScheduleTab();
  await says("Daily Restart", "At 05:00");
  await says("Restart Countdown", "15 min");
  expect(screen.getByRole("switch", { name: "Daily Restart" })).toBeChecked();
  expect(screen.queryByLabelText(/^Restart Time/)).toBeNull();
  fireEvent.click(row("Daily Restart"));
  expect(screen.getByLabelText(/^Restart Time/)).toHaveValue("05:00");
});

test("switching a row does not open it, and saves the schedule with its stored values", async () => {
  vi.mocked(serverApi.saveRestartSchedule).mockResolvedValue({ task: { id: "t", status: "succeeded", logLines: [] } } as never);
  openScheduleTab();
  await says("Daily Restart", "At 05:00");
  fireEvent.click(screen.getByRole("switch", { name: "Daily Restart" }));
  await waitFor(() => expect(serverApi.saveRestartSchedule).toHaveBeenCalledWith({ enabled: false, time: "05:00", notifyMinutes: 15 }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("an edited but unsaved schedule is flagged on its row", async () => {
  openScheduleTab();
  await says("Daily Restart", "At 05:00");
  fireEvent.click(row("Daily Restart"));
  fireEvent.change(screen.getByLabelText("In-Game Notice in Minutes"), { target: { value: "30" } });
  await says("Daily Restart", "Unsaved");
});

test("a failed status check is shown on the row and explained inside", async () => {
  vi.mocked(serverApi.ipChangeRestart).mockResolvedValue({ ok: false, exitCode: 1, stdout: "", stderr: "timer unit missing" } as never);
  openScheduleTab();
  await says("Public IP Monitor", "Check Failed");
  fireEvent.click(row("Public IP Monitor"));
  expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent("timer unit missing");
});

test("restart messages are edited in steps and saved without the countdown settings", async () => {
  const messages = { battlegroup: { title: "Restart", body: "In {minutes}." }, map: { title: "Map", body: "{mapLabel} in {minutes}." } };
  const settings = { ...queueSettings, messages };
  vi.mocked(serverApi.restartQueue).mockResolvedValue({ ...queue(), settings, defaults: settings } as never);
  vi.mocked(serverApi.saveRestartQueue).mockResolvedValue({ settings, defaults: settings, state: { entries: [] } } as never);
  openScheduleTab();
  await says("Restart Countdown", "15 min");
  fireEvent.click(screen.getByRole("button", { name: "Restart Messages" }));
  fireEvent.click(screen.getByRole("button", { name: /^Map Restart/ }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: " " } });
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Soon" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByText("Hagga Basin in 15 minutes.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save Messages" }));
  expect(await screen.findByText("Messages Saved")).toBeInTheDocument();
  expect(serverApi.saveRestartQueue).toHaveBeenCalledExactlyOnceWith({ messages: { ...messages, map: { title: "Soon", body: "{mapLabel} in {minutes}." } }, broadcastDurationSec: 10 });
});

test("an active queued restart stays visible with every row closed", async () => {
  vi.mocked(serverApi.restartQueue).mockResolvedValue(queue([{ id: "q1", status: "counting", target: "map", mapLabel: "Hagga Basin", requestedBy: "admin", startedAt: "", restartAt: Date.now() + 600000, countdownMinutes: 10, remainingSeconds: 600, sentCheckpoints: [] }]));
  openScheduleTab();
  expect(await screen.findByText("Map Restart · Hagga Basin")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Cancel Restart" })).toBeInTheDocument();
  await says("Restart Countdown", "Counting down");
});

test("a queued restart is only cancelled or started after a second confirmation", async () => {
  const entry = { id: "q1", status: "counting", target: "map", mapLabel: "Hagga Basin", requestedBy: "admin", startedAt: "", restartAt: Date.now() + 600000, countdownMinutes: 10, remainingSeconds: 600, sentCheckpoints: [] } as const;
  vi.mocked(serverApi.restartQueue).mockResolvedValue(queue([{ ...entry, sentCheckpoints: [] }]));
  openScheduleTab();
  fireEvent.click(await screen.findByRole("button", { name: "Restart Now" }));
  expect(serverApi.restartQueueRestartNow).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Click Again to Confirm" }));
  expect(serverApi.restartQueueRestartNow).toHaveBeenCalledExactlyOnceWith({ id: "q1" });

  fireEvent.click(screen.getByRole("button", { name: "Cancel Restart" }));
  expect(serverApi.cancelRestartQueue).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Click Again to Confirm" }));
  expect(serverApi.cancelRestartQueue).toHaveBeenCalledExactlyOnceWith({ id: "q1" });
});
