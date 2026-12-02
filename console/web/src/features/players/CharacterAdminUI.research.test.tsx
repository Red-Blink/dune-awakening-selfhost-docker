import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    unlockResearchItem: vi.fn()
  }
}));
vi.mock("./PlayerSummary", () => ({ PlayerSummary: () => <div>Summary</div> }));
vi.mock("./PlayerDetailTab", () => ({ PlayerDetailTab: () => <div>Inventory</div> }));
vi.mock("./PlayerFactionAssignment", () => ({ PlayerFactionAssignment: () => <div>Faction</div> }));

// Fixture rows are made from a name by a function, so that no research key sits next to a key-named field in this file.
const base = { unlocked: false, isNew: false, recipeId: "", recipeUnlocked: true, unlockKind: "building", unlockMaterialized: false, researchPurchased: false, actionable: true, needsUnlockRepair: false, locked: false, tab: "", stackOf: "", productGroup: "Salvage Products", unlockedState: "NotPurchased" };
const entry = (id: string, over: Record<string, unknown>) => ({ ...base, ...over, itemKey: id });
const tabEntry = (id: string, displayName: string, category: string, type: string, stackOf = "") => ({ itemKey: id, displayName, category, type, stackOf });
const onTab = { tab: "Water Discipline", productGroup: "Water Discipline" };

const groupName = "DA_GRP_ExplorationSuit_Choam_06";
const maskName = "RCP_ExplorationSuit_Choam_06_Mask_Recipe";
const glovesName = "RCP_ExplorationSuit_Choam_06_Gloves_Recipe";
const iceName = "BLD_IceRefinery_Patent";

const rows = [
  entry("BLD_WaterCistern_Patent", { displayName: "Water Cistern", category: "Water Discipline", type: "Building" }),
  entry("BLD_WallPanel_Patent", { displayName: "Wall Panel", category: "Construction", type: "Building" }),
  entry(iceName, { ...onTab, displayName: "Ice Refinery", category: "Construction", type: "Building" }),
  entry("BLD_AmmoContainer_Patent", { ...onTab, displayName: "Ammo Container", category: "Construction", type: "Building", unlockedState: "ManuallyLocked", actionable: false, locked: true }),
  entry(groupName, { ...onTab, displayName: "Insulated Stillsuit", category: "Water Discipline", type: "Group", unlockKind: "", actionable: false }),
  entry("RCP_ExplorationSuit_Choam_06_Top_Recipe", { ...onTab, displayName: "Stillsuit Top", category: "Water Discipline", type: "Recipe", unlockKind: "recipe", stackOf: groupName, unlockedState: "Purchased", researchPurchased: true, unlocked: true, unlockMaterialized: true }),
  entry(maskName, { ...onTab, displayName: "Stillsuit Mask", category: "Water Discipline", type: "Recipe", unlockKind: "recipe", stackOf: groupName }),
  entry(glovesName, { ...onTab, displayName: "Stillsuit Gloves", category: "Water Discipline", type: "Recipe", unlockKind: "recipe", stackOf: groupName }),
  entry("RCP_ExplorationSuit_Choam_06_Boots_Recipe", { ...onTab, displayName: "Stillsuit Boots", category: "Water Discipline", type: "Recipe", unlockKind: "recipe", stackOf: groupName, unlockedState: "ManuallyLocked", actionable: false, locked: true })
];
// The whole tab as the API lists it: the card rows above plus a building the character does not have yet.
const tabEntries = [
  tabEntry(groupName, "Insulated Stillsuit", "Water Discipline", "Group"),
  tabEntry("RCP_ExplorationSuit_Choam_06_Top_Recipe", "Stillsuit Top", "Water Discipline", "Recipe", groupName),
  tabEntry(maskName, "Stillsuit Mask", "Water Discipline", "Recipe", groupName),
  tabEntry(glovesName, "Stillsuit Gloves", "Water Discipline", "Recipe", groupName),
  tabEntry("RCP_ExplorationSuit_Choam_06_Boots_Recipe", "Stillsuit Boots", "Water Discipline", "Recipe", groupName),
  tabEntry("BLD_WaterTower_Patent", "Water Tower", "Water Discipline", "Building"),
  tabEntry(iceName, "Ice Refinery", "Construction", "Building"),
  tabEntry("BLD_AmmoContainer_Patent", "Ammo Container", "Construction", "Building"),
  tabEntry("BLD_OreContainer_Patent", "Ore Container", "Construction", "Building")
];

const TAB_TITLE = /Water Discipline tab of the game's Research screen/;
const CATEGORY_TITLE = /Water Discipline research category, not the game's Water Discipline tab/;

function renderResearch() {
  render(<CharacterAdminUI
    detail={{ player: { actual_online_status: "Offline" }, capabilities: {} }}
    fallback={{}}
    dbPlayerId="4832"
    actionPlayerId="synthetic"
    playerName="Test Player"
    onError={vi.fn()}
    onRefresh={vi.fn()}
    onClose={vi.fn()}
    confirmAction={vi.fn().mockResolvedValue(true)}
    waitForTask={vi.fn()}
    formatMutationResult={() => "Action completed."}
    restartGate={vi.fn().mockResolvedValue("immediate")}
  />);
}

async function openResearchTab() {
  renderResearch();
  fireEvent.click(screen.getByRole("button", { name: "Research" }));
  await waitFor(() => expect(playersApi.researchItems).toHaveBeenCalled());
  await screen.findByTitle("Uniques");
  // The listing has arrived once the Reload button is back.
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Reload" }).every((button) => !(button as HTMLButtonElement).disabled)).toBe(true));
}

async function openTabView() {
  await openResearchTab();
  fireEvent.click(await screen.findByTitle(TAB_TITLE));
  return screen.findByRole("region", { name: "Construction" });
}

const cardOf = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

describe("CharacterAdminUI research tab", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(adminApi.itemCatalog).mockResolvedValue({ rows: [] });
    vi.mocked(playersApi.inventory).mockResolvedValue({} as Awaited<ReturnType<typeof playersApi.inventory>>);
    vi.mocked(playersApi.craftingRecipes).mockResolvedValue({ rows: [], capabilities: {} } as unknown as Awaited<ReturnType<typeof playersApi.craftingRecipes>>);
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows, tabEntries, capabilities: { researchItems: true } });
    vi.mocked(playersApi.unlockResearchItem).mockResolvedValue({ supported: true, result: {} });
  });

  it("puts the Water Discipline tab between Vehicles and Augmentations, next to the main category of the same name", async () => {
    await openResearchTab();
    const order = Array.from(document.querySelectorAll(".playerAdmin_iconRailButton")).map((button) => button.getAttribute("data-category"));
    expect(order).toEqual(["all_categories", "water_discipline", "combat", "construction", "exploration", "vehicles", "tab_water_discipline", "augmentations", "uniques"]);
    const tab = screen.getByTitle(TAB_TITLE);
    expect(tab.textContent).toBe("Water Discipline");
    expect(tab.querySelector("img")).toBeNull();
    expect(screen.getByTitle(CATEGORY_TITLE).querySelector("img")).not.toBeNull();
    // Nothing on the rail is called Polar.
    const rail = document.querySelector(".playerAdmin_iconRail") as HTMLElement;
    expect(rail.textContent).not.toMatch(/polar/i);
    expect(Array.from(rail.querySelectorAll("button")).map((button) => button.getAttribute("title")).join(" ")).not.toMatch(/polar/i);
  });

  it("keeps the main categories free of the tab's entries", async () => {
    await openResearchTab();
    fireEvent.click(screen.getByTitle(CATEGORY_TITLE));
    expect(screen.getByText("Water Cistern")).toBeInTheDocument();
    expect(screen.queryByText("Insulated Stillsuit")).toBeNull();
    fireEvent.click(screen.getByTitle("Construction"));
    expect(screen.getByText("Wall Panel")).toBeInTheDocument();
    expect(screen.queryByText("Ice Refinery")).toBeNull();
    expect(screen.queryByText("Ammo Container")).toBeNull();
  });

  it("draws the tab as sections of cards with learned / total counts and the card states", async () => {
    const construction = await openTabView();
    // A card per entry, a group being one card: the tower, the stillsuit group in Water Discipline; three in Construction.
    const water = screen.getByRole("region", { name: "Water Discipline" });
    expect(within(water).getByText("0 / 2")).toBeInTheDocument();
    expect(within(construction).getByText("0 / 3")).toBeInTheDocument();
    expect(within(water).getByText("Water Tower")).toBeInTheDocument();
    expect(within(water).getByText("Insulated Stillsuit")).toBeInTheDocument();
    // The pieces of a group are the stack on its card: they are not cards of their own.
    expect(screen.queryByText("Stillsuit Mask")).toBeNull();
    // Not purchased: a button that says a click unlocks it.
    const ice = within(cardOf("Ice Refinery")).getByRole("button");
    expect(ice).toBeEnabled();
    expect(ice.textContent).toContain("Not purchased");
    expect(ice.textContent).toContain("Click to unlock");
    // Locked by the game: no action, and the card says why.
    const locked = cardOf("Ammo Container");
    expect(within(locked).queryByRole("button")).toBeNull();
    expect(locked.textContent).toContain("Locked by the game");
    expect(locked.textContent).toContain("The game keeps this entry locked.");
    // An entry the listing lacks cannot be unlocked here.
    const absent = cardOf("Ore Container");
    expect(within(absent).queryByRole("button")).toBeNull();
    expect(absent.textContent).toContain("Not in the game data yet");
    // The group: one of four pieces purchased, a click unlocks the pieces left.
    const group = within(cardOf("Insulated Stillsuit")).getByRole("button");
    expect(group.textContent).toContain("1 of 4 pieces purchased");
    // Sections come in the game's order and only the ones with cards are drawn.
    expect(Array.from(document.querySelectorAll(".playerAdmin_researchSection")).map((section) => section.getAttribute("aria-label"))).toEqual(["Water Discipline", "Construction"]);
    // The product group select belongs to the main categories, not to the tab.
    expect(screen.queryByDisplayValue("All Product Groups")).toBeNull();
  });

  it("filters the cards by name and hides a section the filter empties", async () => {
    await openTabView();
    fireEvent.change(screen.getByLabelText("Filter Research Cards"), { target: { value: "ice" } });
    expect(screen.getByText("Ice Refinery")).toBeInTheDocument();
    expect(screen.queryByText("Ammo Container")).toBeNull();
    expect(screen.queryByRole("region", { name: "Water Discipline" })).toBeNull();
    // A group card is found by the name of its pieces.
    fireEvent.change(screen.getByLabelText("Filter Research Cards"), { target: { value: "gloves" } });
    expect(screen.getByText("Insulated Stillsuit")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter Research Cards"), { target: { value: "zzz" } });
    expect(screen.getByText("No card matches the filter.")).toBeInTheDocument();
  });

  it("unlocks a plain card with the single unlock of a table row", async () => {
    await openTabView();
    fireEvent.click(within(cardOf("Ice Refinery")).getByRole("button"));
    await waitFor(() => expect(playersApi.unlockResearchItem).toHaveBeenCalledTimes(1));
    expect(playersApi.unlockResearchItem).toHaveBeenCalledWith("4832", { itemKey: iceName, confirmation: "UNLOCK RESEARCH ITEM" });
  });

  it("unlocks a group card piece by piece, skipping purchased and locked pieces and the marker", async () => {
    await openTabView();
    fireEvent.click(within(cardOf("Insulated Stillsuit")).getByRole("button"));
    await waitFor(() => expect(playersApi.unlockResearchItem).toHaveBeenCalledTimes(2));
    expect(playersApi.unlockResearchItem).toHaveBeenNthCalledWith(1, "4832", { itemKey: maskName, confirmation: "UNLOCK RESEARCH ITEM" });
    expect(playersApi.unlockResearchItem).toHaveBeenNthCalledWith(2, "4832", { itemKey: glovesName, confirmation: "UNLOCK RESEARCH ITEM" });
    const sent = vi.mocked(playersApi.unlockResearchItem).mock.calls.map((call) => call[1].itemKey);
    expect(sent).not.toContain(groupName);
    expect(await screen.findByText(/Researched 2 pieces of Insulated Stillsuit; 1 left out/)).toBeInTheDocument();
  });

  it("stops a group at the first refusal and says how far it got", async () => {
    vi.mocked(playersApi.unlockResearchItem).mockRejectedValueOnce(new Error("The game keeps this entry locked."));
    await openTabView();
    fireEvent.click(within(cardOf("Insulated Stillsuit")).getByRole("button"));
    await waitFor(() => expect(playersApi.unlockResearchItem).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/The other 1 was not tried/)).toBeInTheDocument();
    expect(playersApi.unlockResearchItem).toHaveBeenCalledTimes(1);
  });

  it("has no tab button when no entry belongs to the tab, and keeps the main category button", async () => {
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows: [rows[0], rows[1]], tabEntries, capabilities: { researchItems: true } });
    await openResearchTab();
    expect(screen.queryByTitle(TAB_TITLE)).toBeNull();
    expect(screen.queryByTitle(CATEGORY_TITLE)).toBeNull();
    fireEvent.click(screen.getByTitle("Water Discipline"));
    expect(screen.getByText("Water Cistern")).toBeInTheDocument();
  });

  it("leaves out the main Water Discipline button once the tab holds the entries and the category is empty", async () => {
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows: rows.filter((row) => row.tab), tabEntries, capabilities: { researchItems: true } });
    await openResearchTab();
    expect(screen.getByTitle(TAB_TITLE)).toBeInTheDocument();
    expect(screen.queryByTitle(CATEGORY_TITLE)).toBeNull();
    expect(screen.queryByTitle("Water Discipline")).toBeNull();
  });

  it("keeps the table for the main categories and the whole list, with a game-locked entry disabled", async () => {
    await openResearchTab();
    fireEvent.click(screen.getByTitle("Construction"));
    // The whole list still shows every entry in the table, and a game-locked one has a disabled Locked button.
    expect(screen.queryByText("Ammo Container")).toBeNull();
    fireEvent.click(screen.getByTitle("All Categories"));
    const lockedRow = screen.getByText("Ammo Container").closest("tr") as HTMLElement;
    expect(within(lockedRow).getByRole("button", { name: "Locked" })).toBeDisabled();
    await waitFor(() => expect(playersApi.unlockResearchItem).not.toHaveBeenCalled());
  });
});
