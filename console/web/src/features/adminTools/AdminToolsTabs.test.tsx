import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { serverApi } from "../../api/server";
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

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
});
afterEach(() => vi.useRealTimers());

const renderPanel = () => render(<AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} />);

test("tasks, automation, planned messages and history are on one page", async () => {
  renderPanel();
  for (const name of ["Give Items", "Broadcast", "Login Message", "Scheduled Message", "Restart Messages"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
  for (const name of ["Message of the Day", "Join and Leave Announcements", "Daily Restart", "Restart Countdown", "Character Transfer", "Public IP Monitor", "Clean Stop on Host Shutdown"]) expect(screen.getByRole("button", { name: `${name} Settings` })).toBeInTheDocument();
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.getByText("Planned Messages")).toBeInTheDocument();
  expect(screen.getByText("Command history will appear here after an admin action runs.")).toBeInTheDocument();
});

test("the restart queue refreshes while the page is open and stops with it", async () => {
  const view = renderPanel();
  const refreshes = () => vi.mocked(serverApi.restartQueue).mock.calls.length;
  const opened = refreshes();
  await act(async () => { vi.advanceTimersByTime(10000); });
  expect(refreshes()).toBe(opened + 1);
  view.unmount();
  const left = refreshes();
  await act(async () => { vi.advanceTimersByTime(30000); });
  expect(refreshes()).toBe(left);
});
