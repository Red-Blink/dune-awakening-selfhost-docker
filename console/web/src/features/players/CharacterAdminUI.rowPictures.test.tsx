import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { playersApi } from "../../api/players";
import { CharacterAdminUI } from "./CharacterAdminUI";

vi.mock("../../api/admin", () => ({ adminApi: { itemCatalog: vi.fn() } }));
vi.mock("../../api/players", () => ({
  playersApi: {
    inventory: vi.fn(),
    characterRecovery: vi.fn(),
    craftingRecipes: vi.fn(),
    researchItems: vi.fn(),
    unlockCraftingRecipe: vi.fn(),
    unlockAllCraftingRecipes: vi.fn(),
    unlockResearchItem: vi.fn(),
    unlockResearchGroup: vi.fn()
  }
}));
vi.mock("./PlayerSummary", () => ({ PlayerSummary: () => <div>Summary</div> }));
vi.mock("./PlayerDetailTab", () => ({ PlayerDetailTab: () => <div>Inventory</div> }));
vi.mock("./PlayerFactionAssignment", () => ({ PlayerFactionAssignment: () => <div>Faction</div> }));

const PLACEHOLDER = "/images/items/image-unavailable.png";

// Fixture rows are made from a name by a function, so that no research key sits next to a key-named field in this file.
const researchRow = (id: string, displayName: string) => ({
  itemKey: id, displayName, category: "Combat", productGroup: "Salvage Products", tab: "", stackOf: "", type: "Recipe", unlockedState: "Missing",
  unlocked: false, isNew: false, recipeId: "", recipeUnlocked: true, unlockKind: "recipe", unlockId: "", unlockMaterialized: false,
  researchPurchased: false, locked: false, actionable: true, needsUnlockRepair: false
});
const craftingRow = (recipeId: string, displayName: string, itemId?: string) => ({
  recipeId, ...(itemId ? { itemId } : {}), displayName, category: "Essentials", source: "Schematics", qualityLevel: 0, unlocked: false
});

function renderPanel() {
  render(<CharacterAdminUI
    detail={{ player: { actual_online_status: "Offline" }, capabilities: {} }}
    fallback={{}}
    dbPlayerId="4832"
    actionPlayerId="synthetic"
    playerName="Test Player"
    onError={vi.fn()}
    onRefresh={vi.fn()}
    onClose={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true) as never}
    waitForTask={vi.fn()}
    formatMutationResult={() => "Action completed."}
    restartGate={vi.fn().mockResolvedValue("immediate")}
  />);
}

const imageOfRow = (name: string) => screen.getByText(name).closest("tr")?.querySelector("img") as HTMLImageElement;

describe("row pictures in the Research table and the Crafting list", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(adminApi.itemCatalog).mockResolvedValue({ rows: [] });
    vi.mocked(playersApi.inventory).mockResolvedValue({} as Awaited<ReturnType<typeof playersApi.inventory>>);
  });

  it("Research table: a row names the picture of its item, a row without an item shows the placeholder", async () => {
    vi.mocked(playersApi.craftingRecipes).mockResolvedValue({ rows: [], capabilities: {} } as unknown as Awaited<ReturnType<typeof playersApi.craftingRecipes>>);
    vi.mocked(playersApi.researchItems).mockResolvedValue({
      rows: [researchRow("RCP_HarkAr5_Recipe", "House Karpov 38"), researchRow("RCP_DualBlades_1_Recipe", "Dual Blades One"), researchRow("RCP_NotInTheTree_Recipe", "Unknown Thing")],
      tabEntries: [], capabilities: { researchItems: true }
    });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Research" }));
    await screen.findByText("House Karpov 38");
    const withItem = imageOfRow("House Karpov 38");
    expect(withItem.getAttribute("src")).toBe("/images/items/HarkAr5.png");
    expect(withItem.getAttribute("alt")).toBe("");
    expect(withItem.getAttribute("loading")).toBe("lazy");
    expect(withItem.getAttribute("width")).toBe("40");
    // The item has no picture file in the console, and a key the tree does not know has no item at all: both show the placeholder.
    expect(imageOfRow("Dual Blades One").getAttribute("src")).toBe(PLACEHOLDER);
    expect(imageOfRow("Unknown Thing").getAttribute("src")).toBe(PLACEHOLDER);
    // The row still says what it did: its key, its type and its action.
    const tr = screen.getByText("House Karpov 38").closest("tr") as HTMLElement;
    expect(tr.textContent).toContain("RCP_HarkAr5_Recipe");
    expect(tr.querySelector("button")?.textContent).toBe("Research");
  });

  it("Crafting list: a row shows the picture of the item the API names, a row without one shows the placeholder", async () => {
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows: [], tabEntries: [], capabilities: { researchItems: true } });
    vi.mocked(playersApi.craftingRecipes).mockResolvedValue({
      rows: [craftingRow("HealthPackRecipe", "Healkit", "HealthPackSchematic"), craftingRow("NoItemRecipe", "No Item Schematic")],
      capabilities: {}
    } as unknown as Awaited<ReturnType<typeof playersApi.craftingRecipes>>);
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Crafting" }));
    await screen.findByText("Healkit");
    const withItem = imageOfRow("Healkit");
    expect(withItem.getAttribute("src")).toBe("/images/items/HealthPackSchematic.png");
    expect(withItem.getAttribute("alt")).toBe("");
    expect(withItem.getAttribute("loading")).toBe("lazy");
    expect(imageOfRow("No Item Schematic").getAttribute("src")).toBe(PLACEHOLDER);
    // A picture that fails to load turns into the placeholder, and the row keeps working.
    fireEvent.error(withItem);
    await waitFor(() => expect(imageOfRow("Healkit").getAttribute("src")).toBe(PLACEHOLDER));
    const tr = screen.getByText("Healkit").closest("tr") as HTMLElement;
    expect(tr.textContent).toContain("HealthPackRecipe");
    expect(tr.querySelector("button")?.textContent).toBe("Unlock");
  });
});
