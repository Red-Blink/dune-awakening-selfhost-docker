import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { ItemCatalogSelector, type CatalogItem } from "./ItemCatalog";

vi.mock("../../api/admin", () => ({
  adminApi: {
    itemCatalog: vi.fn(async () => ({
      rows: [
        { itemId: "ScrapMetal", id: "ScrapMetal", name: "Scrap Metal", category: "resource", source: "Resources" },
        { itemId: "PlantFiber", id: "PlantFiber", name: "Plant Fiber", category: "resource", source: "Resources" }
      ]
    }))
  }
}));

// This is the one place the shared click-to-deselect behavior actually
// lives (BaseInventoryTab's add panel just consumes it), so it's tested here
// directly rather than only indirectly through one of the three panels that
// embed this component.
function Harness() {
  const [selected, setSelected] = useState<CatalogItem | null>(null);
  return <ItemCatalogSelector selected={selected} onSelect={setSelected} />;
}

describe("ItemCatalogSelector click-to-select", () => {
  it("selects on grid click, then clears on a second click of the same tile", async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /Scrap Metal/ }).length).toBeGreaterThan(0));

    const tile = screen.getByRole("button", { name: /Scrap Metal/ });
    fireEvent.click(tile);
    await waitFor(() => expect(tile.className).toMatch(/active/));
    expect(screen.getByText("Item Name")).toBeTruthy();

    fireEvent.click(tile);
    await waitFor(() => expect(tile.className).not.toMatch(/active/));
    expect(screen.queryByText("Item Name")).toBeNull();
  });

  it("selecting a different tile switches selection rather than toggling the first off", async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /Scrap Metal/ }).length).toBeGreaterThan(0));

    const scrap = screen.getByRole("button", { name: /Scrap Metal/ });
    const fiber = screen.getByRole("button", { name: /Plant Fiber/ });
    fireEvent.click(scrap);
    await waitFor(() => expect(scrap.className).toMatch(/active/));

    fireEvent.click(fiber);
    await waitFor(() => expect(fiber.className).toMatch(/active/));
    expect(scrap.className).not.toMatch(/active/);
  });

  it("selects on list-row click, then clears on a second click of the same row", async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /Scrap Metal/ }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await waitFor(() => expect(screen.getByRole("table")).toBeTruthy());

    const row = screen.getByText("Scrap Metal").closest("tr")!;
    fireEvent.click(row);
    await waitFor(() => expect(row.className).toMatch(/active/));

    fireEvent.click(row);
    await waitFor(() => expect(row.className).not.toMatch(/active/));
  });
});

describe("ItemCatalogSelector unfinished game names", () => {
  const rows = [
    { itemId: "PH_Alpha_Id", id: "PH_Alpha_Id", name: "PH_Alpha Blueprint", category: "contracts", source: "Contracts", placeholderName: true },
    { itemId: "ZetaBlade", id: "ZetaBlade", name: "Zeta Blade", category: "weapons", source: "Weapons" },
    { itemId: "BetaRifle", id: "BetaRifle", name: "Beta Rifle", category: "weapons", source: "Weapons" },
    { itemId: "EMPTY_Id", id: "EMPTY_Id", name: "EMPTY_TEXT", category: "buildings", source: "BuildingSets", placeholderName: true }
  ];

  async function openWithRows() {
    vi.mocked(adminApi.itemCatalog).mockResolvedValue({ rows });
    render(<Harness />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /Beta Rifle/ }).length).toBeGreaterThan(0));
  }

  it("lists unfinished names after the named items, each marked", async () => {
    await openWithRows();
    const tiles = screen.getAllByRole("button").filter((button) => button.className.includes("catalog-item-option"));
    expect(tiles.map((tile) => tile.querySelector("strong")?.textContent)).toEqual(["Beta Rifle", "Zeta Blade", "EMPTY_TEXT", "PH_Alpha Blueprint"]);
    const flags = screen.getAllByText("Unfinished Name");
    expect(flags).toHaveLength(2);
    expect(tiles[0].textContent).not.toMatch(/Unfinished Name/);
    expect(tiles[3].textContent).toMatch(/Unfinished Name/);
  });

  it("keeps the order and the marker in the list view, and the item is still selectable", async () => {
    await openWithRows();
    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await waitFor(() => expect(screen.getByRole("table")).toBeTruthy());
    const names = screen.getAllByRole("row").slice(1).map((row) => row.querySelector(".catalog-item-name-cell")?.textContent);
    expect(names).toEqual(["Beta Rifle", "Zeta Blade", "EMPTY_TEXTUnfinished Name", "PH_Alpha BlueprintUnfinished Name"]);
    const row = screen.getByText(/PH_Alpha Blueprint/).closest("tr")!;
    fireEvent.click(row);
    await waitFor(() => expect(row.className).toMatch(/active/));
  });

  it("shows no marker when nothing is flagged", async () => {
    vi.mocked(adminApi.itemCatalog).mockResolvedValue({ rows: rows.filter((row) => !row.placeholderName) });
    render(<Harness />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /Beta Rifle/ }).length).toBeGreaterThan(0));
    expect(screen.queryByText("Unfinished Name")).toBeNull();
  });
});
