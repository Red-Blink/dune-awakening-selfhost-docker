import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseApi } from "../../api/database";
import { sqlWrites } from "./DataGrid";
import { DatabasePanel } from "./DatabasePanel";

vi.mock("../../api/database", () => ({
  databaseApi: {
    tables: vi.fn().mockResolvedValue([]),
    status: vi.fn().mockResolvedValue({
      connected: true, duneTableCount: 0, usesDefaultPassword: false,
      config: { host: "127.0.0.1", port: 15432, database: "dune", user: "dune_test_admin" },
      server: { current_database: "dune", current_user: "dune_test_admin", version: "PostgreSQL test" },
      sshTunnelAccess: { available: true, loopbackOnly: true, host: "127.0.0.1", port: 15432, database: "dune", user: "dune_test_admin" }
    }),
    query: vi.fn(),
    export: vi.fn()
  }
}));
vi.mock("../../api/setup", () => ({ setupApi: { task: vi.fn() } }));

function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function openConsole() {
  await act(async () => { render(<DatabasePanel />); });
  fireEvent.click(screen.getByRole("tab", { name: "SQL Console" }));
  const toggle = screen.queryByRole("button", { name: "Expand Advanced SQL Console" });
  if (toggle) fireEvent.click(toggle);
  const run = await screen.findByRole("button", { name: /Run Query|Running/ }) as HTMLButtonElement;
  return { run, exportButton: screen.getByRole("button", { name: "Export Query JSON" }) as HTMLButtonElement, editor: screen.getByRole("textbox", { name: "SQL Query" }) as HTMLTextAreaElement };
}

describe("SQL Console Run Query", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => { vi.useRealTimers(); });

  it("sends one request when Run Query is clicked twice before the first finishes", async () => {
    const pending = deferred();
    vi.mocked(databaseApi.query).mockReturnValue(pending.promise as never);
    const { run } = await openConsole();
    act(() => { run.click(); run.click(); });
    expect(databaseApi.query).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("button", { name: /Running/ })).toBeDisabled());
    await act(async () => { pending.resolve({ columns: [], rows: [], rowCount: 3, command: "UPDATE" }); });
    await waitFor(() => expect(screen.getByRole("button", { name: "Run Query" })).toBeEnabled());
    expect(screen.getByText(/Rows affected: 3/)).toBeInTheDocument();
    expect(databaseApi.query).toHaveBeenCalledTimes(1);
  });

  it("does not start an export while a query runs, and not a query while an export runs", async () => {
    const pending = deferred();
    vi.mocked(databaseApi.query).mockReturnValue(pending.promise as never);
    const { run, exportButton } = await openConsole();
    fireEvent.click(run);
    await waitFor(() => expect(exportButton).toBeDisabled());
    act(() => { exportButton.click(); });
    expect(databaseApi.export).not.toHaveBeenCalled();
    await act(async () => { pending.resolve({ columns: [], rows: [] }); });
    await waitFor(() => expect(exportButton).toBeEnabled());
  });

  it("holds Run Query and a second export while an export runs, and frees both buttons when it fails or finishes", async () => {
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:test"), revokeObjectURL: vi.fn() });
    const failing = deferred();
    vi.mocked(databaseApi.export).mockReturnValueOnce(failing.promise as never);
    const { run, exportButton, editor } = await openConsole();
    fireEvent.change(editor, { target: { value: "select 1" } });
    act(() => { exportButton.click(); exportButton.click(); });
    expect(databaseApi.export).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(run).toBeDisabled());
    expect(exportButton).toBeDisabled();
    act(() => { run.click(); exportButton.click(); });
    expect(databaseApi.query).not.toHaveBeenCalled();
    expect(databaseApi.export).toHaveBeenCalledTimes(1);
    await act(async () => { failing.reject(new Error("export refused")); });
    await screen.findByText(/export refused/);
    await waitFor(() => expect(run).toBeEnabled());
    expect(exportButton).toBeEnabled();

    const finishing = deferred();
    vi.mocked(databaseApi.export).mockReturnValueOnce(finishing.promise as never);
    vi.mocked(databaseApi.query).mockResolvedValueOnce({ columns: [], rows: [], rowCount: 0 });
    fireEvent.click(exportButton);
    await waitFor(() => expect(run).toBeDisabled());
    await act(async () => { finishing.resolve({ columns: [], rows: [] }); });
    await waitFor(() => expect(run).toBeEnabled());
    expect(exportButton).toBeEnabled();
    fireEvent.click(run);
    await waitFor(() => expect(databaseApi.query).toHaveBeenCalledTimes(1));
  });

  it("does not start an export in the same tick as a query", async () => {
    const pending = deferred();
    vi.mocked(databaseApi.query).mockReturnValue(pending.promise as never);
    const { run, exportButton } = await openConsole();
    act(() => { run.click(); exportButton.click(); });
    expect(databaseApi.query).toHaveBeenCalledTimes(1);
    expect(databaseApi.export).not.toHaveBeenCalled();
    await act(async () => { pending.resolve({ columns: [], rows: [] }); });
  });

  // The result of a statement with no rows hides itself after 5 seconds. A second statement started inside that
  // window must not lose its own result to the first one's timer.
  it("shows the result of a second statement that finishes after the first result's 5 seconds have passed", async () => {
    const second = deferred();
    vi.mocked(databaseApi.query)
      .mockResolvedValueOnce({ columns: [], rows: [], rowCount: 1, command: "UPDATE" })
      .mockReturnValueOnce(second.promise as never);
    const { run } = await openConsole();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => { run.click(); });
    expect(screen.getByText(/Rows affected: 1/)).toBeInTheDocument();
    await act(async () => { run.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await act(async () => { second.resolve({ columns: [], rows: [], rowCount: 7, command: "UPDATE" }); });
    expect(screen.getByText(/Rows affected: 7/)).toBeInTheDocument();
  });

  it("shows the error of a second statement that fails after the first result's 5 seconds have passed", async () => {
    const second = deferred();
    vi.mocked(databaseApi.query)
      .mockResolvedValueOnce({ columns: [], rows: [], rowCount: 1, command: "UPDATE" })
      .mockReturnValueOnce(second.promise as never);
    const { run } = await openConsole();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => { run.click(); });
    await act(async () => { run.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await act(async () => { second.reject(new Error("deadlock detected")); });
    expect(screen.getByText(/deadlock detected/)).toBeInTheDocument();
  });

  it("keeps the SQL text and allows a retry after a failed run", async () => {
    vi.mocked(databaseApi.query).mockRejectedValueOnce(new Error("syntax error near x")).mockResolvedValueOnce({ columns: [], rows: [], rowCount: 0 });
    const { run, editor } = await openConsole();
    fireEvent.change(editor, { target: { value: "update dune.t set x = 1" } });
    expect(run).not.toBeInTheDocument();
    expect(screen.getByText("This changes data. A safety backup is created first.")).toBeVisible();
    // A statement that changes data has to be confirmed, and the shortcut does not get around that.
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Hold to Run" }));
    expect(databaseApi.query).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Click Again to Confirm" }));
    await screen.findByText(/syntax error near x/);
    expect(editor.value).toBe("update dune.t set x = 1");
    const again = await screen.findByRole("button", { name: "Hold to Run" });
    expect(again).toBeEnabled();
    fireEvent.click(again);
    fireEvent.click(screen.getByRole("button", { name: "Click Again to Confirm" }));
    await waitFor(() => expect(databaseApi.query).toHaveBeenCalledTimes(2));
    expect(databaseApi.query).toHaveBeenLastCalledWith("update dune.t set x = 1");
  });
});

it("tells reading from writing statements", () => {
  for (const sql of ["select 1", "  with a as (select 1) select * from a", "select 'drop table x'", "-- update\nselect 1", "explain select 1", ""]) expect(sqlWrites(sql)).toBe(false);
  for (const sql of ["update dune.t set x = 1", "delete from t", "with a as (delete from t returning *) select * from a", "call dune.f()", "vacuum"]) expect(sqlWrites(sql)).toBe(true);
});
