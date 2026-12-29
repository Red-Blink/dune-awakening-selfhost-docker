import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { databaseApi } from "../../api/database";
import { DatabasePanel } from "./DatabasePanel";

vi.mock("../../api/database", () => ({ databaseApi: {
  tables: vi.fn(), status: vi.fn(), columns: vi.fn(), count: vi.fn(), preview: vi.fn(), updateRow: vi.fn()
} }));
vi.mock("../../api/setup", () => ({ setupApi: { task: vi.fn() } }));

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(databaseApi.status).mockResolvedValue({ connected: true } as never);
  vi.mocked(databaseApi.tables).mockResolvedValue([{ schema: "dune", name: "players", row_count: "1" }, { schema: "dune", name: "guilds", row_count: "2" }] as never);
  vi.mocked(databaseApi.columns).mockResolvedValue([{ name: "id", data_type: "bigint" }, { name: "stats", data_type: "jsonb" }] as never);
  vi.mocked(databaseApi.count).mockResolvedValue({ count: 1 } as never);
  vi.mocked(databaseApi.preview).mockResolvedValue({ columns: [{ name: "__rowid" }, { name: "id" }, { name: "stats" }], rows: [{ __rowid: "(0,1)", id: "7", stats: { level: 1 } }] } as never);
});

async function openEdit() {
  await act(async () => { render(<DatabasePanel />); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^players/ })); });
  fireEvent.click(await screen.findByRole("button", { name: "Edit Row 7" }));
  return within(screen.getByRole("dialog", { name: "Edit Row" }));
}

it("edits a row in its own view and sends the parsed values for that row", async () => {
  vi.mocked(databaseApi.updateRow).mockResolvedValue({ updatedRows: 1, message: "Saved" } as never);
  const view = await openEdit();
  expect(screen.getByRole("button", { name: /^players/ })).toHaveAttribute("aria-current", "true");
  fireEvent.change(view.getByRole("textbox", { name: /stats/ }), { target: { value: "{\"level\": 5}" } });
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Save Row" })); });
  expect(databaseApi.updateRow).toHaveBeenCalledWith("dune", "players", "(0,1)", expect.objectContaining({ stats: { level: 5 } }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps the view open with the reason when a value cannot be saved", async () => {
  vi.mocked(databaseApi.updateRow).mockClear();
  const view = await openEdit();
  fireEvent.change(view.getByRole("textbox", { name: /stats/ }), { target: { value: "{broken" } });
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Save Row" })); });
  expect(databaseApi.updateRow).not.toHaveBeenCalled();
  expect(view.getByText(/contains invalid JSON/)).toBeVisible();
});

it("never folds the rows, sorts by a column and searches rows on the server", async () => {
  await act(async () => { render(<DatabasePanel />); });
  await screen.findByRole("button", { name: "Edit Row 7" });
  // The first load opens the player table without a click.
  expect(databaseApi.preview).toHaveBeenCalledWith("dune", "players", 100, 0, null);
  expect(document.querySelector(".data-table")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sort by id" }));
  expect(screen.getByText("1 to 1 of 1 rows")).toBeVisible();
  const field = screen.getByRole("searchbox", { name: /^Search Rows/, hidden: true });
  await act(async () => { fireEvent.change(field, { target: { value: "id='7' and stone" } }); await new Promise((resolve) => setTimeout(resolve, 500)); });
  expect(databaseApi.preview).toHaveBeenLastCalledWith("dune", "players", 100, 0, [[{ type: "column", column: "id", value: "7" }, { type: "text", value: "stone" }]]);
});

it("finds a table by one of its columns", async () => {
  Object.assign(databaseApi, { search: vi.fn().mockResolvedValue([{ schema: "dune", table: "guilds", column: "leader_id" }, { schema: "public", table: "audit", column: "leader" }]) });
  await act(async () => { render(<DatabasePanel />); });
  await act(async () => { fireEvent.change(screen.getByRole("searchbox", { name: "Search Tables and Columns" }), { target: { value: "leader" } }); await new Promise((resolve) => setTimeout(resolve, 400)); });
  expect(screen.getByRole("button", { name: /^guilds/ })).toHaveTextContent("leader_id");
  expect(screen.queryByRole("button", { name: /^players/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "public.audit" }));
  expect(screen.getByRole("textbox", { name: "SQL Query" })).toHaveValue('select *\nfrom "public"."audit"\nlimit 25');
});
