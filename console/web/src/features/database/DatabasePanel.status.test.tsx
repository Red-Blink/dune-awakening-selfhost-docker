import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseApi } from "../../api/database";
import { DatabasePanel } from "./DatabasePanel";

vi.mock("../../api/database", () => ({
  databaseApi: {
    tables: vi.fn().mockResolvedValue([]),
    status: vi.fn().mockResolvedValue({
      connected: true,
      duneTableCount: 0,
      usesDefaultPassword: false,
      config: { host: "127.0.0.1", port: 15432, database: "dune", user: "dune_test_admin" },
      server: { current_database: "dune", current_user: "dune_test_admin", version: "PostgreSQL test" },
      sshTunnelAccess: { available: true, loopbackOnly: true, host: "127.0.0.1", port: 15432, database: "dune", user: "dune_test_admin" }
    })
  }
}));

vi.mock("../../api/setup", () => ({ setupApi: { task: vi.fn() } }));

describe("Database Browser", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => vi.useRealTimers());

  it("opens Tables by default and keeps the status card visible across tabs", async () => {
    vi.useFakeTimers();
    await act(async () => { render(<DatabasePanel />); });
    const status = screen.getByRole("region", { name: "Database Status" });
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Tables", "Access", "Column Search", "SQL Console"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(within(status).getByText("Connected")).toHaveClass("badge-pass");
    expect(within(status).getByText("dune")).toBeVisible();
    expect(within(status).getByText("0")).toBeVisible();

    const tableSearch = screen.getByPlaceholderText("Search table names");
    const refreshTables = screen.getByRole("button", { name: "Refresh Tables" });
    expect(refreshTables.parentElement).toBe(tableSearch.parentElement);
    await act(async () => { fireEvent.click(refreshTables); });
    expect(databaseApi.tables).toHaveBeenCalledTimes(2);

    fireEvent.click(tabs[1]);
    expect(screen.getByRole("button", { name: "Change Password" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "SSH Tunnel Access" }));
    expect(screen.getByText("Connect DBeaver or another PostgreSQL application", { exact: false })).toBeVisible();
    expect(screen.getByDisplayValue(/ssh -N -o ExitOnForwardFailure=yes/)).toBeInTheDocument();
    expect(databaseApi.status).toHaveBeenCalledOnce();

    fireEvent.click(tabs[3]);
    expect(screen.getByRole("textbox", { name: "SQL Query" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Run Query" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Database Objects" })).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(status).toBeVisible();
    expect(within(status).getByText("Connected")).toBeVisible();
  });

  it("shows a failed connection and allows the status to be refreshed", async () => {
    vi.mocked(databaseApi.status).mockRejectedValueOnce(new Error("Connection refused"));
    render(<DatabasePanel />);
    const status = within(screen.getByRole("region", { name: "Database Status" }));
    const refresh = status.getByRole("button", { name: "Refresh Status" });
    expect(status.getByText("Checking")).toHaveClass("badge-warn");
    expect(refresh).toBeDisabled();
    expect(await status.findByText("Disconnected")).toHaveClass("badge-fail");
    expect(status.getByText("Connection refused")).toBeVisible();

    fireEvent.click(refresh);
    expect(await status.findByText("Connected")).toBeVisible();
    expect(status.queryByText("Connection refused")).not.toBeInTheDocument();
  });

  it("renders a standalone Access widget with the Tables tab saved", async () => {
    window.localStorage.setItem("arrakis.databaseTab", "tables");
    render(<DatabasePanel embeddedWidgetId="database.controls" />);
    fireEvent.click(screen.getByRole("button", { name: "SSH Tunnel Access" }));
    expect(await screen.findByDisplayValue(/ssh -N -o ExitOnForwardFailure=yes/)).toBeVisible();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });
});
