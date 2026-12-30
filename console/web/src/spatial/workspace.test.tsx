import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Actions } from "./controls";
import { DetailPage, Expand } from "./overlays";

function List() {
  const [source, setSource] = useState<HTMLButtonElement | null>(null);
  return <main className="sp-page"><DetailPage>
    <input aria-label="Filter" defaultValue="East" />
    <button type="button" onClick={(e) => setSource(e.currentTarget)}>Inspect</button>
    {source && <Expand inline label="Details" header={<h2>Details</h2>} origin={source} onClose={() => setSource(null)}>
      <input aria-label="Search Details" />
    </Expand>}
  </DetailPage></main>;
}

describe("Console workspace", () => {
  it("keeps list state and returns to the originating row, without a modal", async () => {
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      render(<List />);
      const row = screen.getByRole("button", { name: "Inspect" });
      fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "North" } });
      fireEvent.click(row);
      expect(screen.getByRole("region", { name: "Details" })).toBeVisible();
      expect(screen.queryByRole("dialog")).toBeNull();
      const back = screen.getByRole("button", { name: "Back" });
      expect(back).toHaveFocus();
      fireEvent.keyDown(screen.getByLabelText("Search Details"), { key: "Escape" });
      expect(back).toBeVisible();
      fireEvent.click(back);
      await waitFor(() => expect(row).toHaveFocus());
      expect(screen.getByLabelText("Filter")).toHaveValue("North");
      fireEvent.click(row);
      fireEvent.keyDown(screen.getByRole("button", { name: "Back" }), { key: "Escape" });
      expect(screen.queryByRole("region")).toBeNull();
    } finally { scroll.mockRestore(); }
  });

  it("exposes routine actions, preserves toggles, and keeps gated commands protected", () => {
    const run = vi.fn();
    render(<Actions more={[false, { label: "Show All Days", run, checked: true }, { label: "Import", disabled: true },
      "-", { label: "Delete All", danger: true, hold: true, run }]} />);
    const days = screen.getByRole("button", { name: "Show All Days", pressed: true });
    fireEvent.click(days);
    expect(run).toHaveBeenCalledWith(days);
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
    expect(screen.queryByText("Delete All")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Danger Zone" }));
    expect(screen.getByText("Delete All")).toBeVisible();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

it("keeps the main commands of a phone visible and names the menu of the others", async () => {
  const matchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => ({ matches: query === "(max-width: 760px)", media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  try {
    const run = vi.fn();
    render(<Actions primary={<button type="button">Create Backup</button>} more={[{ label: "Import", run: vi.fn() }, { label: "Select Several", run }, { label: "Export", run: vi.fn() }, { label: "Delete All", danger: true, run: vi.fn() }]} />);
    for (const name of ["Create Backup", "Import"]) expect(screen.getByRole("button", { name })).toBeVisible();
    for (const name of ["Select Several", "Danger Zone"]) expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: /Delete All/ })).toBeVisible();
    fireEvent.click(screen.getByRole("menuitem", { name: /Select Several/ }));
    expect(run).toHaveBeenCalled();
  } finally { window.matchMedia = matchMedia; }
});
