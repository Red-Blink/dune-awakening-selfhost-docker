import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PlayerCategoryIconRail, RESEARCH_TAB_ICON_KEY } from "./PlayerCategoryIconRail";

// Every icon file of the rail, found by the build tool without reading any of them.
const iconFiles = new Set(Object.keys(import.meta.glob("/public/assets/dune/*.png", { query: "?url" })).map((path) => path.replace(/^\/public/, "")));

describe("PlayerCategoryIconRail", () => {
  it("draws a plain category with its icon picture", () => {
    const onChange = vi.fn();
    render(<PlayerCategoryIconRail options={["Combat", "Uniques"]} value="" onChange={onChange} />);
    expect(screen.getByTitle("Combat").querySelector("img")).not.toBeNull();
    fireEvent.click(screen.getByTitle("Uniques"));
    expect(onChange).toHaveBeenCalledWith("Uniques");
  });

  it("shows a text-only entry as text, with its own value, title and caption, beside a category of the same name", () => {
    const onChange = vi.fn();
    const options = [
      "Vehicles",
      { value: "Water Discipline", label: "Water Discipline", title: "The category" },
      { value: "tab:Water Discipline", label: "Water Discipline", title: "The tab", caption: "Water Discipline Tab", textOnly: true },
      "Augmentations"
    ];
    const { rerender } = render(<PlayerCategoryIconRail options={options} value="" onChange={onChange} />);
    const tab = screen.getByTitle("The tab");
    expect(tab.querySelector("img")).toBeNull();
    expect(tab.textContent).toBe("Water Discipline");
    expect(screen.getByTitle("The category").querySelector("img")).not.toBeNull();
    // The tab sits where it is listed: between Vehicles and Augmentations.
    expect(Array.from(document.querySelectorAll(".playerAdmin_iconRailButton")).map((button) => button.getAttribute("data-category"))).toEqual(["all_categories", "vehicles", "water_discipline", "tab_water_discipline", "augmentations"]);
    fireEvent.click(tab);
    expect(onChange).toHaveBeenCalledWith("tab:Water Discipline");
    rerender(<PlayerCategoryIconRail options={options} value="tab:Water Discipline" onChange={onChange} />);
    expect(screen.getByTitle("The tab")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTitle("The category")).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector(".playerAdmin_iconRailLabel")?.textContent).toBe("Water Discipline Tab");
  });

  it("draws an entry that names its own icon files with them, in both states, beside a category of the same name", () => {
    const options = [
      { value: "Water Discipline", label: "Water Discipline", title: "The category" },
      { value: "tab:Water Discipline", label: "Water Discipline", title: "The tab", caption: "Water Discipline Tab", iconKey: RESEARCH_TAB_ICON_KEY }
    ];
    const { rerender } = render(<PlayerCategoryIconRail options={options} value="" onChange={vi.fn()} />);
    const src = () => ({ tab: screen.getByTitle("The tab").querySelector("img")?.getAttribute("src"), category: screen.getByTitle("The category").querySelector("img")?.getAttribute("src") });
    expect(src()).toEqual({ tab: "/assets/dune/water_discipline_tab_icon.png", category: "/assets/dune/water_discipline_icon.png" });
    rerender(<PlayerCategoryIconRail options={options} value="tab:Water Discipline" onChange={vi.fn()} />);
    expect(src()).toEqual({ tab: "/assets/dune/water_discipline_tab_icon_selected.png", category: "/assets/dune/water_discipline_icon.png" });
    expect(screen.getByTitle("The tab").className).not.toContain("playerAdmin_iconRailButton--text");
    // The file names the tab points at are shipped, and the category's own pair is still there.
    for (const file of ["water_discipline_tab_icon.png", "water_discipline_tab_icon_selected.png", "water_discipline_icon.png", "water_discipline_icon_selected.png"]) {
      expect(iconFiles.has(`/assets/dune/${file}`), file).toBe(true);
    }
  });

  it("marks the selected tile with aria-current and the frame class of a text tile, not by colour alone", () => {
    const options = ["Vehicles", { value: "tab:Water Discipline", label: "Water Discipline", textOnly: true, caption: "Water Discipline Tab", title: "A long hover text that a screen reader should not speak" }];
    const { rerender } = render(<PlayerCategoryIconRail options={options} value="tab:Water Discipline" onChange={vi.fn()} />);
    const tab = screen.getByRole("button", { name: "Water Discipline Tab" });
    expect(tab).toHaveAttribute("aria-current", "true");
    expect(tab).toHaveAttribute("aria-pressed", "true");
    expect(tab.className).toContain("playerAdmin_iconRailButton--text");
    expect(tab.className).toContain("active");
    expect(tab).toHaveAttribute("title", "A long hover text that a screen reader should not speak");
    expect(screen.getByRole("button", { name: "Vehicles" })).not.toHaveAttribute("aria-current");
    rerender(<PlayerCategoryIconRail options={options} value="Vehicles" onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Water Discipline Tab" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("button", { name: "Vehicles" })).toHaveAttribute("aria-current", "true");
  });

  it("gives two entries with the same label different keys, so React reports no duplicate key", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const options = [
        { value: "Water Discipline", label: "Water Discipline" },
        { value: "tab:Water Discipline", label: "Water Discipline", textOnly: true }
      ];
      render(<PlayerCategoryIconRail options={options} value="" onChange={vi.fn()} />);
      expect(document.querySelectorAll(".playerAdmin_iconRailButton")).toHaveLength(3);
      const messages = errors.mock.calls.map((call) => String(call[0]) + " " + call.slice(1).join(" "));
      expect(messages.filter((message) => /same key|unique "key"/.test(message))).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });
});
