import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpatialShell, type ShellSpace } from "./Shell";
import { Handoff } from "./controls";

function ConsoleFrame({ mapEnabled = true }: { mapEnabled?: boolean }) {
  const [page, open] = useState("Home");
  const group = (label: string, pages: string[]): ShellSpace => ({
    id: label, label, icon: null,
    pages: pages.map((name) => ({ id: name, label: name, icon: null, onOpen: () => open(name) })),
  });
  const spaces = [group("Home", ["Home"]), group("World", mapEnabled ? ["Maps", "Live Map", "Bases"] : ["Maps", "Bases"]),
    group("People", ["Players", "Guilds"])];
  return <SpatialShell spaces={spaces} activePage={page} status={{ label: "Ready", tone: "ok" }}
    brandTitle="Console" version="v1" updateAvailable={false} power={[]} launchers={null} footer={null}
    links={{ docs: "", support: "", discord: "", builder: "" }} languageOpen={false}
    onHome={() => open("Home")} onLanguage={vi.fn()} onOpenUpdates={vi.fn()} onSignOut={vi.fn()} onOpenStatus={vi.fn()}>
    <h1>{page}</h1>
  </SpatialShell>;
}

describe("Section navigation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.removeItem("dune-console:compact-navigation");
  });

  it.each([true, false])("shows only the active section's pages and remembers valid destinations (desktop %s)", (wide) => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width") ? wide : !wide }));
    const { rerender } = render(<ConsoleFrame />);
    const rail = within(screen.getByRole("navigation", { name: "Spaces" }));
    expect(rail.getAllByRole("button")).toHaveLength(3);
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(rail.getByText("World"));
    const pages = within(screen.getByRole("tablist", { name: "Pages" }));
    expect(pages.getAllByRole("tab")).toHaveLength(3);
    expect(pages.queryByText("Players")).toBeNull();
    const first = pages.getByRole("tab", { selected: true, name: "Maps" });
    fireEvent.keyDown(first, { key: "ArrowRight" });
    const map = pages.getByRole("tab", { name: "Live Map" });
    expect(map).toHaveFocus();
    fireEvent.click(map);
    expect(map).toHaveAttribute("aria-selected", "true");
    if (wide) {
      fireEvent.click(screen.getByRole("button", { name: "Compact Navigation" }));
      expect(map).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Expand Navigation" }));
    }
    fireEvent.click(rail.getByText("People"));
    expect(screen.queryByText("Maps")).toBeNull();
    fireEvent.click(rail.getByText("World"));
    expect(screen.getByRole("heading")).toHaveTextContent("Live Map");
    fireEvent.click(rail.getByText("Home"));
    rerender(<ConsoleFrame mapEnabled={false} />);
    fireEvent.click(rail.getByText("World"));
    expect(screen.getByRole("heading")).toHaveTextContent("Maps");
    expect(screen.queryByText("Live Map")).toBeNull();
  });

  it("shows the pending task immediately and a clock only for long waits", () => {
    vi.useFakeTimers();
    try {
      const show = (ready: boolean) => <Handoff ready={ready} label="Loading Guilds">Results</Handoff>;
      const { rerender } = render(show(false));
      const status = screen.getByRole("status");
      expect(status).toHaveTextContent("Loading Guilds");
      expect(screen.getByText("Loading Guilds")).toHaveClass("loading-dots");
      expect(screen.getByText("Loading Guilds").closest(".sr-only")).toBeNull();
      expect(status).not.toHaveTextContent("0:00");
      act(() => vi.advanceTimersByTime(8000));
      expect(status).toHaveTextContent("0:08");
      act(() => vi.advanceTimersByTime(53000));
      expect(status).toHaveTextContent("1:01");
      rerender(show(true));
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.getByText("Results")).toBeVisible();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});
