import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { serverApi } from "../../api/server";
import { ScheduledRestart } from "./ScheduledRestart";
import { lifeSentence, readinessGroups } from "./ServerPanels";

vi.mock("../../api/server", () => ({ serverApi: { restartSchedule: vi.fn(), saveRestartSchedule: vi.fn(), ipChangeRestart: vi.fn(), saveIpChangeRestart: vi.fn(), performanceHistory: vi.fn() } }));
const api = vi.mocked(serverApi);
const schedule = (enabled: boolean, timer: string, time = "04:00") => ({ stdout: `Scheduled restart enabled: ${enabled}\nRestart time: ${time}\nNotify players before:    15 minutes\nSystemd timer:           ${timer}` });
const done = { task: { id: "t", status: "succeeded" } } as never;
const onBusy = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  api.restartSchedule.mockResolvedValue(schedule(true, "active"));
  api.ipChangeRestart.mockResolvedValue({ stdout: "Public IP Change Restart Enabled: false\nCheck Interval: 10 minutes\nIn Game Notice: 5 minutes\nSystemd Timer: inactive" });
  api.performanceHistory.mockResolvedValue({ intervalMinutes: 5, utcOffsetMinutes: 0, samples: [] });
});
const mount = () => act(async () => { render(<ScheduledRestart disabled={false} onBusy={onBusy} />); });

it("saves a changed time with its button, with the saved notice", async () => {
  api.saveRestartSchedule.mockResolvedValue(done);
  await mount();
  const time = screen.getByLabelText("Time");
  fireEvent.change(time, { target: { value: "05:30" } });
  expect(api.saveRestartSchedule).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save Schedule" })); });
  expect(api.saveRestartSchedule).toHaveBeenCalledWith({ enabled: true, time: "05:30", notifyMinutes: 15 });
  expect(onBusy.mock.calls).toEqual([[true], [false]]);
});
it("reports a timer the host did not install and shows the stored state again", async () => {
  api.restartSchedule.mockResolvedValue(schedule(false, "not installed"));
  api.saveRestartSchedule.mockResolvedValue(done);
  await mount();
  expect(screen.getByText("No Restart Scheduled")).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole("switch", { name: "Scheduled Restart" })); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save Schedule" })); });
  expect(screen.getByRole("alert")).toHaveTextContent("host timer could not be changed");
  expect(screen.getByRole("switch", { name: "Scheduled Restart" })).not.toBeChecked();
});
it("schedules nothing by switching on until the time is saved", async () => {
  api.restartSchedule.mockResolvedValue(schedule(false, "inactive"));
  await mount();
  const toggle = screen.getByRole("switch", { name: "Scheduled Restart" });
  await act(async () => { fireEvent.click(toggle); });
  expect(screen.getByText("Not Scheduled Yet")).toBeVisible();
  expect(api.saveRestartSchedule).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(toggle); });
  expect(screen.getByText("No Restart Scheduled")).toBeVisible();
  expect(api.saveRestartSchedule).not.toHaveBeenCalled();
});
it("ends a running schedule at once", async () => {
  api.saveRestartSchedule.mockResolvedValue(done);
  await mount();
  api.restartSchedule.mockResolvedValue(schedule(false, "inactive"));
  await act(async () => { fireEvent.click(screen.getByRole("switch", { name: "Scheduled Restart" })); });
  expect(api.saveRestartSchedule).toHaveBeenCalledWith({ enabled: false, time: "04:00", notifyMinutes: 15 });
  expect(screen.getByText("No Restart Scheduled")).toBeVisible();
});
it("shows the next restart in server time and names the own time when it differs", async () => {
  const own = -new Date().getTimezoneOffset();
  api.performanceHistory.mockResolvedValue({ intervalMinutes: 5, utcOffsetMinutes: own + 120, samples: [] });
  await mount();
  expect(screen.getByText(/, 04:00$/)).toBeVisible();
  expect(screen.getByText("02:00")).toBeVisible();
});
it("keeps interval and notice of the address check when switching it", async () => {
  api.saveIpChangeRestart.mockResolvedValue(done);
  await mount();
  await act(async () => { fireEvent.click(screen.getByRole("switch", { name: "Restart When the Public IP Changes" })); });
  expect(api.saveIpChangeRestart).toHaveBeenCalledWith({ enabled: true, intervalMinutes: 10, notifyMinutes: 5 });
});
it("never calls a partly answering Battlegroup complete", () => {
  expect(lifeSentence("OK", { parts: 5, ready: 5, upFor: "2 days", step: "" })).toEqual(["The Battlegroup Is Running", "Up for 2 days. All 5 parts answer."]);
  expect(lifeSentence("OK", { parts: 5, ready: 4, step: "" })[1]).toBe("4 of 5 parts answer.");
  expect(lifeSentence("Token Mismatch Detected", { parts: 5, ready: 4, step: "" })).toEqual(["The Battlegroup Needs Review", "Token Mismatch Detected"]);
});
it("lists a map container once, but keeps it when it is down", () => {
  const status = "=== Containers ===\ndune-postgres  Up 2 days\ndune-server-overmap  Up 2 days\ndune-server-sh-arrakeen  Exited (1)\n=== Game servers ===\nOvermap   READY   Up 2 days\n";
  const groups = Object.fromEntries(readinessGroups("", status).map(([name, rows]) => [name, rows.map((row) => `${row.name}:${row.status}`)]));
  expect(groups["Container Checks"]).toContain("Dune Postgres:Ready");
  expect(groups["Game Server Checks"].filter((row) => row.endsWith(":Ready"))).toHaveLength(1);
  expect(groups["Game Server Checks"].some((row) => row.endsWith(":Failed"))).toBe(true);
});
