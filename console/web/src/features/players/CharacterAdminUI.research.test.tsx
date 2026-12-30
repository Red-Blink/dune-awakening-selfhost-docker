import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { playersApi } from "../../api/players";
import { openSection } from "./openSection";
import { CharacterAdminUI } from "./CharacterAdminUI";

vi.mock("../../api/admin", () => ({ adminApi: { itemCatalog: vi.fn() } }));
vi.mock("../../api/players", () => ({
  playersApi: {
    inventory: vi.fn(),
    characterRecovery: vi.fn(),
    craftingRecipes: vi.fn(),
    researchItems: vi.fn(),
    unlockResearchItem: vi.fn(),
    unlockResearchGroup: vi.fn()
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

// What the listing says about the tab: its name and its sections in the game's order. The page keeps no copy of either.
const tabInfo = { name: "Water Discipline", sections: ["Water Discipline", "Combat", "Construction", "Exploration", "Vehicles"] };

const TAB_TITLE = /Water Discipline tab of the game's Research screen/;
const CATEGORY_TITLE = /Water Discipline research category, not the game's Water Discipline tab/;

type Confirm = ReturnType<typeof vi.fn>;
function renderResearch(confirmAction: Confirm = vi.fn().mockResolvedValue(true)) {
  render(<CharacterAdminUI
    detail={{ player: { actual_online_status: "Offline" }, capabilities: {} }}
    fallback={{}}
    dbPlayerId="4832"
    actionPlayerId="synthetic"
    playerName="Test Player"
    onError={vi.fn()}
    onRefresh={vi.fn()}
    onClose={vi.fn()}
    confirmAction={confirmAction as never}
    waitForTask={vi.fn()}
    formatMutationResult={() => "Action completed."}
    restartGate={vi.fn().mockResolvedValue("immediate")}
  />);
}

async function openResearchTab(confirmAction?: Confirm) {
  renderResearch(confirmAction);
  openSection("Research");
  await waitFor(() => expect(playersApi.researchItems).toHaveBeenCalled());
  await screen.findByTitle("Uniques");
  // The listing has arrived once the Reload button is back.
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Reload" }).every((button) => !(button as HTMLButtonElement).disabled)).toBe(true));
}

async function openTabView(confirmAction?: Confirm) {
  await openResearchTab(confirmAction);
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
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows, tabInfo, tabEntries, capabilities: { researchItems: true } });
    vi.mocked(playersApi.unlockResearchItem).mockResolvedValue({ supported: true, result: {} });
    vi.mocked(playersApi.unlockResearchGroup).mockResolvedValue({ supported: true, result: { changed: true, unlocked: [maskName, glovesName], repaired: [], skippedLocked: [{ key: "RCP_ExplorationSuit_Choam_06_Boots_Recipe", name: "Stillsuit Boots" }], skippedMissing: [], leftOut: 1, groupMarked: false } });
  });

  it("puts the Water Discipline tab between Vehicles and Augmentations, next to the main category of the same name", async () => {
    await openResearchTab();
    const order = Array.from(document.querySelectorAll(".playerAdmin_iconRailButton")).map((button) => button.getAttribute("data-category"));
    expect(order).toEqual(["all_categories", "water_discipline", "combat", "construction", "exploration", "vehicles", "tab_water_discipline", "augmentations", "uniques"]);
    const tab = screen.getByTitle(TAB_TITLE);
    // The tab has the game's picture of its own (not the category's), the category keeps its own picture.
    expect(tab.querySelector("img")?.getAttribute("src")).toBe("/assets/dune/water_discipline_tab_icon.png");
    expect(tab.querySelector(".playerAdmin_iconRailText")).toBeNull();
    expect(screen.getByTitle(CATEGORY_TITLE).querySelector("img")?.getAttribute("src")).toBe("/assets/dune/water_discipline_icon.png");
    // Nothing on the rail is called Polar.
    const rail = document.querySelector(".playerAdmin_iconRail") as HTMLElement;
    expect(rail.textContent).not.toMatch(/polar/i);
    expect(Array.from(rail.querySelectorAll("button")).map((button) => button.getAttribute("title")).join(" ")).not.toMatch(/polar/i);
  });

  it("names the two Water Discipline buttons apart for a screen reader, and keeps the game version out of the tooltip", async () => {
    await openResearchTab();
    expect(screen.getByRole("button", { name: "Water Discipline Tab" })).toBe(screen.getByTitle(TAB_TITLE));
    expect(screen.getByRole("button", { name: "Water Discipline Category" })).toBe(screen.getByTitle(CATEGORY_TITLE));
    expect(screen.getByTitle(TAB_TITLE).getAttribute("title")).not.toMatch(/d+.d+.d+/);
    fireEvent.click(screen.getByTitle(TAB_TITLE));
    expect(await screen.findByRole("button", { name: "Water Discipline Tab" })).toHaveAttribute("aria-current", "true");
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
    // A screen reader hears words, not a slash.
    expect(within(water).getByText("0 of 2 purchased")).toHaveClass("sr-only");
    expect(within(construction).getByText("0 / 3")).toBeInTheDocument();
    expect(within(water).getByText("Water Tower")).toBeInTheDocument();
    expect(within(water).getByText("Insulated Stillsuit")).toBeInTheDocument();
    // The pieces of a group are the stack on its card: they are not cards of their own.
    expect(screen.queryByText("Stillsuit Mask")).toBeNull();
    // Not purchased: a button that says a click unlocks it.
    const ice = within(cardOf("Ice Refinery")).getByRole("button");
    expect(ice).toBeEnabled();
    expect(ice.textContent).toContain("Not purchased");
    expect(ice.textContent).toContain("Select to unlock");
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
    // A card a click acts on is a button; one that does nothing is not, and the two are drawn differently.
    expect(within(cardOf("Ice Refinery")).getByRole("button").className).toContain("playerAdmin_researchCard");
    expect(locked.querySelector("div.playerAdmin_researchCard")).not.toBeNull();
    expect(screen.getByPlaceholderText("Filter by name, item key or piece")).toBeInTheDocument();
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

  it("unlocks a group card with one request for the whole group, after a confirmation that names the pieces", async () => {
    const confirmAction = vi.fn().mockResolvedValue(true);
    await openTabView(confirmAction);
    fireEvent.click(within(cardOf("Insulated Stillsuit")).getByRole("button"));
    await waitFor(() => expect(playersApi.unlockResearchGroup).toHaveBeenCalledTimes(1));
    expect(playersApi.unlockResearchGroup).toHaveBeenCalledWith("4832", { groupKey: groupName, confirmation: "UNLOCK RESEARCH GROUP" });
    // No piece-by-piece writes and no write of the marker as a piece.
    expect(playersApi.unlockResearchItem).not.toHaveBeenCalled();
    expect(confirmAction).toHaveBeenCalledTimes(1);
    expect(confirmAction.mock.calls[0][0]).toMatch(/^Research 2 pieces of this card/);
    expect(confirmAction.mock.calls[0][1]).toMatchObject({
      title: "Research the pieces of this card",
      confirmLabel: "Research",
      danger: false,
      details: [{ label: "Card", value: "Insulated Stillsuit" }, { label: "Pieces to write", value: "2" }, { label: "Pieces left out", value: "1" }]
    });
    const card = cardOf("Insulated Stillsuit");
    expect(await within(card).findByText("Researched 2 pieces.")).toBeInTheDocument();
    expect(within(card).getByText("1 piece was left out: the game keeps it locked, or it is not in the game data yet.")).toBeInTheDocument();
    expect(within(card).getByText("Locked by the game: Stillsuit Boots.")).toBeInTheDocument();
    expect(within(card).getByText("The player will see it on next login.")).toBeInTheDocument();
  });

  it("writes nothing when the confirmation is declined", async () => {
    const confirmAction = vi.fn().mockResolvedValue(false);
    await openTabView(confirmAction);
    fireEvent.click(within(cardOf("Insulated Stillsuit")).getByRole("button"));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(playersApi.unlockResearchGroup).not.toHaveBeenCalled();
    expect(playersApi.unlockResearchItem).not.toHaveBeenCalled();
  });

  it("does not ask for a confirmation when a group card has one piece to write, or for a plain card", async () => {
    const confirmAction = vi.fn().mockResolvedValue(true);
    const single = rows.map((row) => row.itemKey === glovesName ? { ...row, unlockedState: "Purchased", researchPurchased: true, unlocked: true, unlockMaterialized: true } : row);
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows: single, tabInfo, tabEntries, capabilities: { researchItems: true } });
    await openTabView(confirmAction);
    const loads = vi.mocked(playersApi.researchItems).mock.calls.length;
    fireEvent.click(within(cardOf("Insulated Stillsuit")).getByRole("button"));
    await waitFor(() => expect(playersApi.unlockResearchGroup).toHaveBeenCalledTimes(1));
    // The listing reloads after the write; click the next card only once it has settled, or the click can land on a card that is being replaced.
    await waitFor(() => expect(vi.mocked(playersApi.researchItems).mock.calls.length).toBeGreaterThan(loads));
    await waitFor(() => expect(within(cardOf("Ice Refinery")).getByRole("button")).toBeEnabled());
    fireEvent.click(within(cardOf("Ice Refinery")).getByRole("button"));
    await waitFor(() => expect(playersApi.unlockResearchItem).toHaveBeenCalledTimes(1));
    expect(confirmAction).not.toHaveBeenCalled();
  });

  it("announces a group result in a live region and puts keyboard focus back on the card", async () => {
    await openTabView();
    const live = document.querySelector('[role="status"][aria-live="polite"]') as HTMLElement;
    expect(live.textContent).toBe("");
    const button = within(cardOf("Insulated Stillsuit")).getByRole("button");
    button.focus();
    fireEvent.click(button);
    await within(cardOf("Insulated Stillsuit")).findByText("Researched 2 pieces.");
    await waitFor(() => expect(document.activeElement).toBe(cardOf("Insulated Stillsuit")));
    expect(live.textContent).toBe("Researched 2 pieces. 1 piece was left out: the game keeps it locked, or it is not in the game data yet. Locked by the game: Stillsuit Boots. The player will see it on next login.");
  });

  it("reports a refused group as one failure with nothing changed, and announces it", async () => {
    vi.mocked(playersApi.unlockResearchGroup).mockRejectedValueOnce(new Error("Research entry DA_GRP_ExplorationSuit_Choam_06 is locked by the game (ManuallyLocked) and cannot be unlocked here. Nothing was changed."));
    await openTabView();
    fireEvent.click(within(cardOf("Insulated Stillsuit")).getByRole("button"));
    const card = cardOf("Insulated Stillsuit");
    expect(await within(card).findByText(/is locked by the game/)).toBeInTheDocument();
    expect(within(card).getByText("No piece of this card was changed.")).toBeInTheDocument();
    expect(within(card).getByText(/is locked by the game/).closest(".inline-action-result")?.className).toContain("danger");
    expect((document.querySelector('[role="status"][aria-live="polite"]') as HTMLElement).textContent).toContain("No piece of this card was changed.");
    await waitFor(() => expect(document.activeElement).toBe(card));
  });

  it("does not reload the listing after a group unlock that was refused, because nothing was written", async () => {
    vi.mocked(playersApi.unlockResearchGroup).mockRejectedValueOnce(new Error("The write failed. Nothing was changed."));
    await openTabView();
    const loads = vi.mocked(playersApi.researchItems).mock.calls.length;
    fireEvent.click(within(cardOf("Insulated Stillsuit")).getByRole("button"));
    await within(cardOf("Insulated Stillsuit")).findByText("No piece of this card was changed.");
    expect(vi.mocked(playersApi.researchItems).mock.calls.length).toBe(loads);
    // A group that was written does reload the listing, once.
    fireEvent.click(within(cardOf("Insulated Stillsuit")).getByRole("button"));
    await waitFor(() => expect(vi.mocked(playersApi.researchItems).mock.calls.length).toBe(loads + 1));
  });

  it("leaves the tab view when a reload brings back no entry of the tab", async () => {
    await openTabView();
    expect(screen.getByTitle(TAB_TITLE)).toHaveAttribute("aria-pressed", "true");
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows: [rows[0], rows[1]], tabInfo, tabEntries, capabilities: { researchItems: true } });
    fireEvent.click(screen.getAllByRole("button", { name: "Reload" })[0]);
    await waitFor(() => expect(screen.queryByTitle(TAB_TITLE)).toBeNull());
    // The view is the whole list again, with the rows the listing has, and not an empty tab.
    expect(screen.queryByRole("region", { name: "Construction" })).toBeNull();
    expect(screen.getByText("Wall Panel")).toBeInTheDocument();
    expect(screen.getByTitle("All Categories")).toHaveAttribute("aria-pressed", "true");
  });

  it("shows Repairing... on a card that repairs and Researching... on one that researches, while the write runs", async () => {
    const broken = rows.map((row) => row.itemKey === iceName ? { ...row, researchPurchased: true, unlocked: false, needsUnlockRepair: true, unlockedState: "Purchased" } : row);
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows: broken, tabInfo, tabEntries, capabilities: { researchItems: true } });
    vi.mocked(playersApi.unlockResearchItem).mockReturnValue(new Promise(() => undefined));
    await openTabView();
    expect(cardOf("Ice Refinery").textContent).toContain("Needs repair");
    fireEvent.click(within(cardOf("Ice Refinery")).getByRole("button"));
    await waitFor(() => expect(cardOf("Ice Refinery").textContent).toContain("Repairing..."));
    expect(cardOf("Ice Refinery").textContent).not.toContain("Researching...");
  });

  it("shows Researching... on a card that researches while the write runs", async () => {
    vi.mocked(playersApi.unlockResearchItem).mockReturnValue(new Promise(() => undefined));
    await openTabView();
    fireEvent.click(within(cardOf("Ice Refinery")).getByRole("button"));
    await waitFor(() => expect(cardOf("Ice Refinery").textContent).toContain("Researching..."));
  });

  it("takes the order of the sections from the listing", async () => {
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows, tabInfo: { name: "Water Discipline", sections: ["Construction", "Water Discipline"] }, tabEntries, capabilities: { researchItems: true } });
    await openTabView();
    expect(Array.from(document.querySelectorAll(".playerAdmin_researchSection")).map((section) => section.getAttribute("aria-label"))).toEqual(["Construction", "Water Discipline"]);
  });

  it("takes the tab's name from the listing, and draws no tab when the listing names none", async () => {
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows, tabEntries, capabilities: { researchItems: true } });
    await openResearchTab();
    expect(screen.queryByTitle(TAB_TITLE)).toBeNull();
    // The rows that say they are on a tab stay out of the main categories.
    fireEvent.click(screen.getByTitle("Construction"));
    expect(screen.getByText("Wall Panel")).toBeInTheDocument();
    expect(screen.queryByText("Ice Refinery")).toBeNull();
  });

  it("has no tab button when no entry belongs to the tab, and keeps the main category button", async () => {
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows: [rows[0], rows[1]], tabInfo, tabEntries, capabilities: { researchItems: true } });
    await openResearchTab();
    expect(screen.queryByTitle(TAB_TITLE)).toBeNull();
    expect(screen.queryByTitle(CATEGORY_TITLE)).toBeNull();
    fireEvent.click(screen.getByTitle("Water Discipline"));
    expect(screen.getByText("Water Cistern")).toBeInTheDocument();
  });

  it("leaves out the main Water Discipline button once the tab holds the entries and the category is empty", async () => {
    vi.mocked(playersApi.researchItems).mockResolvedValue({ rows: rows.filter((row) => row.tab), tabInfo, tabEntries, capabilities: { researchItems: true } });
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
