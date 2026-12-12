import { fireEvent, render, screen, within } from "@testing-library/react";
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

const openScheduleTab = () => {
  render(<AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} />);
  fireEvent.click(screen.getByRole("tab", { name: "Restart Schedule" }));
};
const row = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title}`) }).closest(".live-announcement") as HTMLElement;

test("restart features are closed rows that open one at a time", async () => {
  openScheduleTab();
  await screen.findByText("Daily at 05:00 · 15 min notice");
  for (const title of ["Daily Restart", "Restart Queue", "Restart On Public IP Change", "Host Shutdown Protection"]) {
    expect(within(row(title)).getByRole("button", { name: "Edit" })).toHaveAttribute("aria-expanded", "false");
  }
  expect(screen.queryByLabelText("Daily Restart Time")).toBeNull();

  fireEvent.click(within(row("Daily Restart")).getByRole("button", { name: "Edit" }));
  expect(screen.getByLabelText("Daily Restart Time")).toBeInTheDocument();

  fireEvent.click(within(row("Restart Queue")).getByRole("button", { name: "Edit" }));
  expect(screen.queryByLabelText("Daily Restart Time")).toBeNull();
  expect(screen.getByLabelText("Default Countdown (Min)")).toBeInTheDocument();
});

test("an edited but unsaved schedule is flagged on its row", async () => {
  openScheduleTab();
  // The default time and notice can render before the enabled state loads.
  expect(await within(row("Daily Restart")).findByText("Enabled")).toBeInTheDocument();

  fireEvent.click(within(row("Daily Restart")).getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByLabelText("In-Game Notice Before (Min)"), { target: { value: "30" } });
  expect(within(row("Daily Restart")).getByText("Unsaved")).toBeInTheDocument();
  expect(within(row("Daily Restart")).getByText("Daily at 05:00 · 15 min notice")).toBeInTheDocument();
});

test("a row whose status check failed starts open", async () => {
  vi.mocked(serverApi.ipChangeRestart).mockResolvedValue({ ok: false, exitCode: 1, stdout: "", stderr: "timer unit missing" } as never);
  openScheduleTab();
  expect(await screen.findByText("timer unit missing")).toBeInTheDocument();
  expect(within(row("Restart On Public IP Change")).getByText("Failed")).toBeInTheDocument();
  expect(screen.getByLabelText("Check Every (Min)")).toBeInTheDocument();
  expect(screen.queryByLabelText("Daily Restart Time")).toBeNull();
});

test("an active queued restart stays visible with every row closed", async () => {
  vi.mocked(serverApi.restartQueue).mockResolvedValue(queue([{ id: "q1", status: "counting", target: "map", mapLabel: "Hagga Basin", requestedBy: "admin", startedAt: "", restartAt: Date.now() + 600000, countdownMinutes: 10, remainingSeconds: 600, sentCheckpoints: [] }]));
  openScheduleTab();
  expect(await screen.findByText("Map Restart · Hagga Basin")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Cancel Restart" })).toBeInTheDocument();
  expect(within(row("Restart Queue")).getByText("Queued")).toBeInTheDocument();
  expect(within(row("Restart Queue")).getByRole("button", { name: "Edit" })).toHaveAttribute("aria-expanded", "false");
});
