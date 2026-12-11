import { act, fireEvent, render, screen } from "@testing-library/react";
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

test("each section shows its content straight away, with no expand step", () => {
  renderPanel();
  for (const tab of ["Restart Schedule", "Character Transfer", "Command History"]) {
    fireEvent.click(screen.getByRole("tab", { name: tab }));
    expect(screen.queryByRole("button", { name: /^(Expand|Collapse) / })).toBeNull();
  }
  expect(screen.getByText("Command history will appear here after an admin action runs.")).toBeInTheDocument();
});

test("the restart queue refreshes only while the Restart Schedule tab is open", async () => {
  renderPanel();
  const refreshes = () => vi.mocked(serverApi.restartQueue).mock.calls.length;

  fireEvent.click(screen.getByRole("tab", { name: "Restart Schedule" }));
  const opened = refreshes();
  await act(async () => { vi.advanceTimersByTime(10000); });
  expect(refreshes()).toBe(opened + 1);

  fireEvent.click(screen.getByRole("tab", { name: "Live Tools" }));
  const left = refreshes();
  await act(async () => { vi.advanceTimersByTime(30000); });
  expect(refreshes()).toBe(left);
});
