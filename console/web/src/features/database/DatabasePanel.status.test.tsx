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
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Tables", "SQL Console", "Access"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(within(status).getByRole("status")).toHaveClass("sp-ok");
    expect(within(status).getByText("dune")).toBeVisible();
    expect(within(status).getByText("0")).toBeVisible();

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Refresh Tables" })); });
    expect(databaseApi.tables).toHaveBeenCalledTimes(2);

    fireEvent.click(tabs[2]);
    expect(screen.getByRole("button", { name: "Change Password" })).toBeVisible();
    expect(screen.getByText("Connect DBeaver or Another App")).toBeVisible();
    expect(screen.getByDisplayValue(/ssh -N -o ExitOnForwardFailure=yes/)).toBeInTheDocument();
    expect(screen.getByText(/Never forward or expose PostgreSQL port/)).toBeInTheDocument();
    expect(databaseApi.status).toHaveBeenCalledOnce();

    fireEvent.click(tabs[1]);
    expect(screen.getByRole("textbox", { name: "SQL Query" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Run Query" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "All Database Objects" }));
    const objects = screen.getByRole("dialog", { name: "Database Objects" });
    fireEvent.click(within(objects).getByRole("button", { name: "Close dialog" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(status).toBeVisible();
    expect(within(status).getByText("Connected")).toBeVisible();
  });

  it("shows a failed connection and allows the status to be refreshed", async () => {
    vi.mocked(databaseApi.status).mockRejectedValueOnce(new Error("Connection refused"));
    render(<DatabasePanel />);
    const status = within(screen.getByRole("region", { name: "Database Status" }));
    const refresh = screen.getByRole("button", { name: "Check Connection" });
    expect(status.getByRole("status")).toHaveTextContent("Checking");
    expect((await status.findByText("Disconnected")).closest("[role=status]")).toHaveClass("sp-bad");
    expect(status.getByText("Connection refused")).toBeVisible();

    fireEvent.click(refresh);
    expect(await status.findByText("Connected")).toBeVisible();
    expect(status.queryByText("Connection refused")).not.toBeInTheDocument();
  });

  it("renders a standalone Access widget with the Tables tab saved", async () => {
    window.localStorage.setItem("arrakis.databaseTab", "tables");
    render(<DatabasePanel embeddedWidgetId="database.controls" />);
    expect(await screen.findByDisplayValue(/ssh -N -o ExitOnForwardFailure=yes/)).toBeVisible();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });
});
