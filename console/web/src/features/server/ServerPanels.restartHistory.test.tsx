import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { RestartHistoryPanel } from "./ServerPanels";

vi.mock("../../api/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/server")>();
  return { ...actual, serverApi: { ...actual.serverApi, restartHistoryPage: vi.fn(), clearRestartHistory: vi.fn() } };
});

import { serverApi } from "../../api/server";

const restartHistory = vi.mocked(serverApi.restartHistoryPage);
const confirmAction = vi.fn(async () => true);
const historyPage = { rows: [], lastBattlegroupRestart: null, page: 1, pageSize: 25, total: 0, canClear: true };

beforeEach(() => { vi.clearAllMocks(); restartHistory.mockResolvedValue(historyPage); });

test("capitalizes the Last Battlegroup Restart caption independently of its timestamp", async () => {
  restartHistory.mockResolvedValue({ ...historyPage, lastBattlegroupRestart: { id: "bg-restart", startedAt: "2026-10-31T18:00:00Z", finishedAt: "2026-10-31T18:01:00Z", durationSeconds: 60, scope: "battlegroup", target: "Battlegroup", map: "", partitionId: "", source: "Console", reason: "Manual restart", result: "Succeeded" } });
  render(<RestartHistoryPanel refreshKey="caption" confirmAction={confirmAction} />);
  expect(await screen.findByText("Last Battlegroup Restart")).toBeVisible();
  expect(screen.queryByText(/Last Battlegroup restart/)).toBeNull();
});

test("shows the history controls immediately and keeps the panel visible on refresh", async () => {
  const { container, rerender } = render(<RestartHistoryPanel refreshKey="initial" confirmAction={confirmAction} />);
  expect(container.querySelector("details")).toBeNull();
  expect(screen.getByLabelText("Show")).toBeVisible();
  expect(await screen.findByText("No Matching Restarts")).toBeVisible();
  rerender(<RestartHistoryPanel refreshKey="updated" confirmAction={confirmAction} />);
  await waitFor(() => expect(restartHistory).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("No Matching Restarts")).toBeVisible();
});

test("gives an empty restart history comfortable, structured spacing", async () => {
  const { container } = render(<RestartHistoryPanel refreshKey="initial" confirmAction={confirmAction} />);

  expect(await screen.findByText("No Matching Restarts")).toBeVisible();
  expect(screen.getByText("No matching restarts have been recorded yet.")).toBeVisible();
  expect(container.querySelector(".restart-history-empty")).toBeTruthy();
  expect(container.querySelector(".restart-history-content")).toBeTruthy();
});

test("renders populated restart history with clear type, target, timing, and result columns", async () => {
  restartHistory.mockResolvedValue({
    ...historyPage, total: 1,
    rows: [{
      id: "restart-1",
      startedAt: "2026-09-29T09:00:00.000Z",
      finishedAt: "2026-09-29T09:01:05.000Z",
      durationSeconds: 65,
      scope: "map",
      target: "Hagga Basin",
      map: "Survival_1",
      partitionId: "31",
      source: "Console",
      reason: "Settings applied with restart",
      result: "Succeeded"
    }]
  });
  render(<RestartHistoryPanel refreshKey="populated" confirmAction={confirmAction} />);

  const table = await screen.findByRole("table");
  for (const heading of ["Completed", "Type", "Target", "Source", "Reason", "Duration", "Result"]) {
    expect(within(table).getByRole("columnheader", { name: heading })).toBeVisible();
  }
  expect(within(table).getByText("Map")).toHaveClass("scope-map");
  expect(within(table).getByText("Hagga Basin")).toBeVisible();
  expect(within(table).getByText("Partition 31")).toBeVisible();
  expect(within(table).getByText("1m 5s")).toBeVisible();
  expect(within(table).getByText("Succeeded")).toBeVisible();
});

test("requests older pages and resets to page one with the selected server-side filter", async () => {
  const populated = {
    ...historyPage, total: 26,
    rows: [{ id: "restart-1", startedAt: "", finishedAt: "", durationSeconds: 2, scope: "service", target: "Director", map: "", partitionId: "", source: "Console", reason: "Manual restart", result: "Succeeded" }]
  } as Awaited<ReturnType<typeof serverApi.restartHistoryPage>>;
  restartHistory.mockResolvedValueOnce(populated).mockResolvedValueOnce({ ...populated, page: 2 });
  render(<RestartHistoryPanel refreshKey="filter" confirmAction={confirmAction} />);
  await screen.findByRole("table");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Page 2 of 2")).toBeVisible();
  expect(restartHistory).toHaveBeenLastCalledWith("all", 2, 25, expect.anything());
  fireEvent.change(screen.getByLabelText("Show"), { target: { value: "map" } });
  await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
  expect(restartHistory).toHaveBeenLastCalledWith("map", 1, 25, expect.anything());
  expect(screen.getByText("No Matching Restarts")).toBeVisible();
});

test("clearing requires confirmation and reloads the emptied journal", async () => {
  confirmAction.mockResolvedValueOnce(false);
  const clear = vi.mocked(serverApi.clearRestartHistory);
  clear.mockResolvedValue({ ok: true });
  render(<RestartHistoryPanel refreshKey="clear" confirmAction={confirmAction} />);
  const button = await screen.findByRole("button", { name: "Clear History" });
  fireEvent.click(button);
  expect(clear).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(await screen.findByText("Restart History Cleared")).toBeVisible();
  expect(clear).toHaveBeenCalledOnce();
  await waitFor(() => expect(restartHistory).toHaveBeenCalledTimes(2));
});
