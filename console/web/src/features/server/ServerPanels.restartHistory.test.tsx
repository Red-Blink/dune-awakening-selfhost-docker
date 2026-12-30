import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { RestartHistoryPanel } from "./ServerPanels";

vi.mock("../../api/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/server")>();
  return { ...actual, serverApi: { ...actual.serverApi, restartHistoryPage: vi.fn(), clearRestartHistory: vi.fn() } };
});

import { serverApi } from "../../api/server";

const restartHistory = vi.mocked(serverApi.restartHistoryPage);
const historyPage = { rows: [], lastBattlegroupRestart: null, page: 1, pageSize: 25, total: 0, canClear: true };

beforeEach(() => { vi.clearAllMocks(); restartHistory.mockResolvedValue(historyPage); });

test("shows the history controls immediately and keeps the panel visible on refresh", async () => {
  const { container, rerender } = render(<RestartHistoryPanel refreshKey="initial" />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading Restart History");
  expect(container.querySelector("details")).toBeNull();
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["All", "Battlegroup", "Maps", "Services"]);
  expect(await screen.findByText("No Matching Restarts")).toBeVisible();
  expect(screen.queryByText("Loading Restart History")).toBeNull();
  rerender(<RestartHistoryPanel refreshKey="updated" />);
  await waitFor(() => expect(restartHistory).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("No Matching Restarts")).toBeVisible();
});

test("gives an empty restart history comfortable, structured spacing", async () => {
  const { container } = render(<RestartHistoryPanel refreshKey="initial" />);

  expect(await screen.findByText("No Matching Restarts")).toBeVisible();
  expect(screen.getByText("No matching restarts have been recorded yet.")).toBeVisible();
  expect(container.querySelector(".sp-empty")).toBeTruthy();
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
  render(<RestartHistoryPanel refreshKey="populated" />);

  const table = await screen.findByRole("table");
  for (const heading of ["Target", "Reason", "When", "Duration", "Result"]) {
    expect(within(table).getByRole("columnheader", { name: heading })).toBeVisible();
  }
  expect(within(table).getByTitle("Map")).toBeVisible();
  expect(within(table).getByText("Console")).toBeVisible();
  expect(within(table).getByText("Settings applied with restart")).toBeVisible();
  expect(within(table).getByText("Hagga Basin")).toBeVisible();
  expect(within(table).getByText("Partition 31")).toBeVisible();
  expect(within(table).getByText("1m 5s")).toBeVisible();
  expect(within(table).getByText("Completed")).toHaveClass("ok");
});

test("requests older pages and resets to page one with the selected server-side filter", async () => {
  const populated = {
    ...historyPage, total: 26,
    rows: [{ id: "restart-1", startedAt: "", finishedAt: "", durationSeconds: 2, scope: "service", target: "Director", map: "", partitionId: "", source: "Console", reason: "Manual restart", result: "Succeeded" }]
  } as Awaited<ReturnType<typeof serverApi.restartHistoryPage>>;
  restartHistory.mockResolvedValueOnce(populated).mockResolvedValueOnce({ ...populated, page: 2 });
  render(<RestartHistoryPanel refreshKey="filter" />);
  await screen.findByRole("table");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Page 2 of 2")).toBeVisible();
  expect(restartHistory).toHaveBeenLastCalledWith("all", 2, 25, expect.anything());
  fireEvent.click(screen.getByRole("tab", { name: "Maps" }));
  await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
  expect(restartHistory).toHaveBeenLastCalledWith("map", 1, 25, expect.anything());
  expect(screen.getByText("No Matching Restarts")).toBeVisible();
});

test("clearing requires confirmation and reloads the emptied journal", async () => {
  const clear = vi.mocked(serverApi.clearRestartHistory);
  clear.mockResolvedValue({ ok: true });
  render(<RestartHistoryPanel refreshKey="clear" />);
  await screen.findByText("No Matching Restarts");
  const button = await screen.findByRole("button", { name: "Hold to Clear History" });
  fireEvent.click(button);
  expect(clear).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(await screen.findByText("Restart History Cleared")).toBeVisible();
  expect(clear).toHaveBeenCalledOnce();
  await waitFor(() => expect(restartHistory).toHaveBeenCalledTimes(2));
});

test("offers no clearing without the permission", async () => {
  restartHistory.mockResolvedValue({ ...historyPage, canClear: false });
  render(<RestartHistoryPanel refreshKey="viewer" />);
  await screen.findByText("No Matching Restarts");
  expect(screen.getByRole("button", { name: "Refresh" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Clear History/ })).toBeNull();
});
