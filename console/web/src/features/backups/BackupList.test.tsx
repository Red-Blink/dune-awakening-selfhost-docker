import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackupList } from "./BackupList";
import { backupSource, backupWeek, momentLabel, type BackupEntry } from "./backupDays";

const now = new Date(2026, 11, 26, 20, 0);
const entry = (name: string, created: string, type: string): BackupEntry => ({ name, created, source: backupSource(type), size: "2 MB", row: { name, battlegroupId: "sh-1" } });
const entries = [
  entry("a.backup", "2026-12-26 14:00:00", "Automatic Backup"),
  entry("b.backup", "2026-12-26 08:00:00", "Pre-update Backup"),
  entry("c.backup", "2026-12-25 14:00:00", "Automatic Backup"),
  entry("old.backup", "2026-11-02 14:00:00", "Automatic Backup"),
  entry("d.backup", "Unknown", "Imported Backup")
];
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); });
function mount(props: Partial<Parameters<typeof BackupList>[0]> = {}) {
  const handlers = { onSelect: vi.fn(), onSelectAll: vi.fn(), onDelete: vi.fn() };
  render(<BackupList kind="database" week entries={entries} loading={false} busy={false} selecting selected={new Set()} downloadUrl={(name) => `/api/backups/${name}/download`} holdDelete {...handlers} {...props}>
    {(shown) => <span>{String(shown.row.battlegroupId)}</span>}
  </BackupList>);
  return handlers;
}
const days = () => within(screen.getByRole("group", { name: "Restore Points by Day" })).getAllByRole("button");

it("always shows the last seven days, oldest first, and leaves undated files out of them", () => {
  const week = backupWeek(entries, now);
  expect(week.map((item) => item.day)).toEqual(["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"]);
  expect(week.map((item) => item.entries.map((row) => row.name))).toEqual([[], [], [], [], [], ["c.backup"], ["b.backup", "a.backup"]]);
});

it("names moments and reasons in plain words, and keeps a text it cannot read", () => {
  expect(["2026-12-26 14:00:00", "2026-12-25 05:00:00", "Unknown"].map((text) => momentLabel(text, now))).toEqual(["Today, 14:00", "Yesterday, 05:00", "Unknown"]);
  expect(["Automatic Backup", "Pre-update Backup", "Restore Safety Backup", "Manual Backup", ""].map(backupSource)).toEqual(["Scheduled", "Before Update", "Before Restore", "Manual", "Unknown"]);
});

it("shows every backup first, and a day in the strip filters the list until it is chosen again", () => {
  const { onSelectAll } = mount();
  expect(days().every((day) => day.getAttribute("aria-pressed") === "false")).toBe(true);
  for (const name of ["a.backup", "old.backup", "d.backup"]) expect(screen.getByLabelText(`Select backup ${name}`)).toBeVisible();
  fireEvent.click(days()[5]);
  expect(screen.queryByLabelText("Select backup a.backup")).toBeNull();
  fireEvent.click(screen.getByLabelText("Select all backups"));
  expect(onSelectAll).toHaveBeenCalledWith(["c.backup"]);
  fireEvent.click(days()[5]);
  expect(screen.getByLabelText("Select backup a.backup")).toBeVisible();
});

it("starts a long list with its newest ten entries", () => {
  mount({ entries: Array.from({ length: 14 }, (_, index) => ({ ...entries[0], name: `n${index}.backup` })) });
  expect(screen.queryByLabelText("Select backup n10.backup")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show All 14 Backups" }));
  expect(screen.getByLabelText("Select backup n13.backup")).toBeVisible();
});

it("shows everything when no backup falls into the week", () => {
  mount({ entries: entries.slice(3) });
  expect(screen.getByLabelText("Select backup old.backup")).toBeVisible();
});

it("opens a row with its detail, and deletes only after the second confirmation", () => {
  const { onDelete } = mount();
  fireEvent.click(screen.getByRole("button", { name: "Backup 2026-12-26 14:00:00" }));
  const view = screen.getByRole("dialog", { name: "a.backup" });
  expect(within(view).getByText("sh-1")).toBeVisible();
  fireEvent.click(within(view).getByRole("button", { name: "Close Details" }));
  const row = within(screen.getByRole("group", { name: "Actions for a.backup" }));
  expect(row.getByRole("link", { name: /^Download/ })).toHaveAttribute("href", "/api/backups/a.backup/download");
  fireEvent.click(row.getByRole("button", { name: "Delete Backup" }));
  expect(onDelete).not.toHaveBeenCalled();
  fireEvent.click(row.getByRole("button", { name: "Click Again to Confirm" }));
  expect(onDelete).toHaveBeenCalledWith(entries[0]);
});

it("locks every action while another backup task runs", () => {
  mount({ busy: true });
  const row = within(screen.getByRole("group", { name: "Actions for a.backup" }));
  expect(row.getByRole("button", { name: /^Restore/ })).toBeDisabled();
  expect(row.getByRole("button", { name: "Delete Backup" })).toBeDisabled();
});
