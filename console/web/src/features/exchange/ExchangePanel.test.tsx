import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { exchangeApi, type ExchangeBoardResponse, type ExchangeBoardRow } from "../../api/exchange";
import { marketBotApi, type MarketBotStatus } from "../../api/marketBot";
import { marketBotItemsApi } from "../../api/marketBotItems";
import { _resetBoardCacheForTests } from "./ExchangeBoardTab";
import { ExchangePanel } from "./ExchangePanel";
import { ToastStack, clearToasts } from "../../spatial/toasts";

vi.mock("../../api/exchange", () => ({
  exchangeApi: { board: vi.fn(), priceTrends: vi.fn(), listings: vi.fn(), transactions: vi.fn(), transactionOverview: vi.fn(), getConfig: vi.fn(), saveConfig: vi.fn() }
}));
vi.mock("../../api/marketBot", () => ({
  marketBotApi: { status: vi.fn(), exchanges: vi.fn(), buybackLog: vi.fn(), runBuyback: vi.fn(), runSeed: vi.fn() }
}));
vi.mock("../../api/marketBotItems", () => ({ marketBotItemsApi: { list: vi.fn(), catalog: vi.fn(), save: vi.fn() } }));

const belt: ExchangeBoardRow = {
  template_id: "Belt", display_name: "stabilization belt", category: "ranked_weapons", tier: 6, icon: null,
  grades: [
    { quality: 0, lowest_price: 900, player_price: 900, bot_price: 1000, total_stock: 6, listing_count: 3 },
    { quality: 3, lowest_price: 2000, player_price: 2000, bot_price: 4000, total_stock: 5, listing_count: 3 }
  ],
  lowest_price: 900, total_stock: 11, listing_count: 6, delta: -0.5, delta_quality: 3
};
const axle: ExchangeBoardRow = {
  template_id: "Axle", display_name: "Axle", category: "utility", tier: null, icon: null,
  grades: [{ quality: 0, lowest_price: 45084, player_price: null, bot_price: 45084, total_stock: 10, listing_count: 1 }],
  lowest_price: 45084, total_stock: 10, listing_count: 1, delta: null, delta_quality: null
};

function boardResponse(overrides: Partial<ExchangeBoardResponse> = {}): ExchangeBoardResponse {
  return {
    capabilities: { exchange: true }, rows: [belt, axle], totalCount: 2, counts: { all: 2, player: 1, bot: 2, below: 1 },
    categories: [{ value: "utility", count: 1 }, { value: "ranked_weapons", count: 1 }], tiers: [{ value: 0, count: 1 }, { value: 6, count: 1 }], qualities: [{ value: 0, count: 2 }, { value: 3, count: 1 }],
    ...overrides
  };
}

const schedule = { enabled: true, intervalMinutes: 60, exchangeId: "1", priceMultiplier: 5, augmentMultiplier: 1, rankedArmorMultiplier: 1, rankedWeaponMultiplier: 1, source: "console" as const, lastRunDetail: "", nextRunAt: "" };
function botStatus(): MarketBotStatus {
  return {
    capabilities: { exchangeMarket: true },
    canWrite: true,
    plan: { available: true, source: "bundled", rows: 10, panelVersion: "0.14.0", generatedAt: "" },
    buyback: { ...schedule, buybackPercent: 60, buybackPriceBasis: "seeded", maxBuys: 500, lastRunAt: new Date(Date.now() - 5 * 60_000).toISOString(), lastRunStatus: "error" },
    seed: { ...schedule, augmentPricing: "discounted", commodityStacks: {}, lastRunAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), lastRunStatus: "seeded", nextRunAt: new Date(Date.now() + 90 * 60_000 + 5_000).toISOString() },
    settings: { safetyBackups: false }
  };
}

function renderPanel(overrides: Partial<Parameters<typeof ExchangePanel>[0]> = {}) {
  const props = { onError: vi.fn(), confirmAction: vi.fn().mockResolvedValue(true), formatMutationResult: vi.fn().mockReturnValue(""), ...overrides };
  render(<><ExchangePanel {...props} /><ToastStack /></>);
  return props;
}
// Sorting and filters of a tab share a menu.
function choose(item: string | RegExp, menu = "Sort and Filter") {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  const name = typeof item === "string" ? new RegExp(`^${item}`) : item;
  fireEvent.click(screen.queryByRole("menuitem", { name }) || screen.getByRole("menuitemradio", { name }));
}
// The offers strip asks for its own four rows; everything else is the list.
const isOffers = (params?: { view?: string; pageSize?: number }) => params?.view === "below" && params.pageSize === 4;
const lastBoardCall = () => vi.mocked(exchangeApi.board).mock.calls.map(([params]) => params).filter((params) => !isOffers(params)).at(-1);

beforeEach(() => {
  vi.clearAllMocks();
  clearToasts();
  vi.mocked(exchangeApi.priceTrends).mockResolvedValue({ capabilities: { exchangeHistory: true }, days: 30, trends: { Belt: [[0, 800], [29, 950]] } });
  window.localStorage.clear();
  _resetBoardCacheForTests();
  vi.mocked(exchangeApi.board).mockResolvedValue(boardResponse());
  vi.mocked(exchangeApi.listings).mockResolvedValue({ capabilities: { exchange: true }, rows: [
    { order_id: "1", template_id: "Belt", owner_id: "48210", owner_type: "player", owner_name: "Halfmoondee", price: 900, stock: 1, quality: 0 },
    { order_id: "2", template_id: "Belt", owner_id: "75", owner_type: "bot", owner_name: "Revy", price: 1000, stock: 5, quality: 0 }
  ] });
  vi.mocked(exchangeApi.transactions).mockResolvedValue({ capabilities: { exchangeHistory: true }, rows: [], totalCount: 0, summary: { events: 0, units: "0", solari: "0", firstCapturedAt: null }, retentionDays: 0 });
  vi.mocked(exchangeApi.transactionOverview).mockResolvedValue({ capabilities: { exchangeHistory: true }, unit: "day", buckets: [], previous: null, topItems: [], parties: { all: 0, player: 0, bot: 0, npc: 0 }, exchangeIds: [] });
  vi.mocked(exchangeApi.getConfig).mockResolvedValue({ canConfigure: true, includeNpcBroker: false, botOwnerIds: ["5"], blacklistedOwnerIds: ["7"] });
  // Default: no exchange:market permission.
  vi.mocked(marketBotApi.status).mockRejectedValue(new Error("Forbidden"));
  vi.mocked(marketBotItemsApi.list).mockResolvedValue({ capabilities: { exchangeMarket: true }, rows: [
    { templateId: "Belt", displayName: "Stabilization Belt", category: "ranked_weapons", qualityLevel: 0, price: 100, listings: 1, enabled: true, overridden: false, isNew: false, unsafe: false },
    { templateId: "BeltClip", displayName: "Stabilization Belt Clip", category: "utility", qualityLevel: 0, price: 100, listings: 1, enabled: true, overridden: false, isNew: false, unsafe: false }
  ] });
});

describe("ExchangePanel board", () => {
  it("shows one row per item and names the grade a comparison belongs to", async () => {
    renderPanel();
    const row = await screen.findByRole("button", { name: "Show Details for Stabilization Belt" });
    expect(within(row).getByText("Ranked Weapons · Tier 6 · Grade 3")).toBeInTheDocument();
    // Prices belong to the compared grade, not to the cheapest one.
    expect(within(row).getByText("50% below")).toBeInTheDocument();
    expect(within(row).getByText("2,000")).toBeInTheDocument();
    expect(within(row).getByText("4,000")).toBeInTheDocument();
    expect(await within(row).findByRole("img", { name: "Sold for 800 to 950 Solari" })).toBeInTheDocument();
    const other = within(screen.getByRole("button", { name: "Show Details for Axle" }));
    expect(other.getByText("No player listing")).toBeInTheDocument();
    expect(other.getByTitle("Not enough recorded sales")).toHaveTextContent("–");
    expect(lastBoardCall()).toMatchObject({ view: "all", sortColumn: "display_name", sortDirection: "asc", page: 0 });
  });

  it("filters by tile, category, tier and grade and clears them together", async () => {
    renderPanel();
    await screen.findByText("Axle");
    fireEvent.click(screen.getByRole("tab", { name: "Below Bot Price" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Category" }), { target: { value: "utility" } });
    choose("No Tier");
    choose("Grade 3");
    await waitFor(() => expect(lastBoardCall()).toMatchObject({ view: "below", category: "utility", tier: "0", quality: "3" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove Filter: No Tier, Grade 3" }));
    await waitFor(() => expect(lastBoardCall()).toMatchObject({ view: "below", category: "utility", tier: "", quality: "" }));
    vi.mocked(exchangeApi.board).mockResolvedValue(boardResponse({ rows: [], totalCount: 0 }));
    choose("Refresh Prices");
    fireEvent.click(await screen.findByRole("button", { name: "Clear Filters" }));
    await waitFor(() => expect(lastBoardCall()).toMatchObject({ view: "all", category: "", tier: "", quality: "" }));
  });

  it("shows the best offers of the whole board and opens one", async () => {
    renderPanel();
    const offers = await screen.findByRole("region", { name: "Best Offers Below Bot Price" });
    expect(vi.mocked(exchangeApi.board).mock.calls.filter(([params]) => isOffers(params))[0][0]).toMatchObject({ sortColumn: "delta", sortDirection: "asc", page: 0 });
    // Axle has no player price, so it is no offer.
    expect(within(offers).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(offers).getByRole("button", { name: /Stabilization Belt/ }));
    expect(screen.getByRole("dialog", { name: "Item Details" })).toBeInTheDocument();
  });

  it("searches while typing, sorts by column and pages", async () => {
    vi.mocked(exchangeApi.board).mockResolvedValue(boardResponse({ totalCount: 120 }));
    renderPanel();
    await screen.findByText("Axle");
    fireEvent.click(screen.getByRole("button", { name: "Next Page" }));
    await waitFor(() => expect(lastBoardCall()).toMatchObject({ page: 1 }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: " belt " } });
    await waitFor(() => expect(lastBoardCall()).toMatchObject({ q: "belt", page: 0 }));
    fireEvent.click(screen.getByRole("button", { name: "Sort by Player Price" }));
    await waitFor(() => expect(lastBoardCall()).toMatchObject({ sortColumn: "lowest_price", sortDirection: "desc" }));
    expect(await screen.findByRole("button", { name: "Sort by Player Price, currently descending" })).toBeInTheDocument();
  });

  it("returns to the last page when later pages disappear", async () => {
    vi.mocked(exchangeApi.board).mockResolvedValueOnce(boardResponse({ totalCount: 120 })).mockResolvedValue(boardResponse({ totalCount: 2 }));
    renderPanel();
    await screen.findByText("Axle");
    fireEvent.click(screen.getByRole("button", { name: "Next Page" }));
    await waitFor(() => expect(lastBoardCall()).toMatchObject({ page: 0 }));
    expect(vi.mocked(exchangeApi.board).mock.calls.some(([params]) => params?.page === 1)).toBe(true);
  });

  it("opens item details on the cheapest grade, switches grades and closes with Escape", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Show Details for Stabilization Belt" }));
    const details = screen.getByRole("dialog", { name: "Item Details" });
    expect(await within(details).findByText("Halfmoondee")).toBeInTheDocument();
    expect(exchangeApi.listings).toHaveBeenLastCalledWith("Belt", 0, "all");
    expect(exchangeApi.transactions).toHaveBeenLastCalledWith(expect.objectContaining({ templateId: "Belt", quality: 0, hours: 720 }));
    fireEvent.click(within(details).getByRole("tab", { name: /Grade 3/ }));
    await waitFor(() => expect(exchangeApi.listings).toHaveBeenLastCalledWith("Belt", 3, "all"));
    fireEvent.click(within(details).getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Axle" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Item Details" }), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Item Details" })).not.toBeInTheDocument();
    // Closing returns to the item that was shown last.
    expect(screen.getByRole("button", { name: "Show Details for Axle" })).toHaveFocus();
    const opener = screen.getByRole("button", { name: "Show Details for Stabilization Belt" });
    opener.focus();
    fireEvent.keyDown(opener, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "Show Details for Axle" })).toHaveFocus();
  });

  it("hides a seller after confirmation and keeps the other filter settings", async () => {
    vi.mocked(exchangeApi.saveConfig).mockImplementation(async (config) => config);
    const { confirmAction } = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Show Details for Stabilization Belt" }));
    expect(await screen.findByText("Revy")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hide Seller Revy" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide Seller Halfmoondee" }));
    await waitFor(() => expect(exchangeApi.saveConfig).toHaveBeenCalledWith({ includeNpcBroker: false, botOwnerIds: ["5"], blacklistedOwnerIds: ["7", "48210"] }));
    expect(confirmAction).toHaveBeenCalledTimes(1);
  });

  it("shows the unsupported reason when the schema lacks exchange tables", async () => {
    vi.mocked(exchangeApi.board).mockResolvedValue(boardResponse({ capabilities: { exchange: false }, rows: [], reason: "Missing required table(s): dune.dune_exchange_orders" }));
    renderPanel();
    expect(await screen.findByText(/Missing required table/)).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("starts with a loading state and says when no grade is sold by both sides", async () => {
    const mixed = { ...axle, grades: [axle.grades[0], { ...axle.grades[0], quality: 2, player_price: 5, bot_price: null }] };
    vi.mocked(exchangeApi.board).mockResolvedValue(boardResponse({ rows: [mixed] }));
    renderPanel();
    expect(screen.getByText("Loading Market Board")).toBeInTheDocument();
    expect(await screen.findByText("No shared grade")).toBeInTheDocument();
  });

  it("catches up when the browser tab returns after the refresh interval", async () => {
    renderPanel();
    await screen.findByText("Axle");
    const loads = vi.mocked(exchangeApi.board).mock.calls.length;
    fireEvent(document, new Event("visibilitychange"));
    expect(vi.mocked(exchangeApi.board).mock.calls.length).toBe(loads);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    fireEvent(document, new Event("visibilitychange"));
    expect(vi.mocked(exchangeApi.board).mock.calls.length).toBe(loads + 1);
    now.mockRestore();
  });

  it("offers a retry when the board cannot be loaded", async () => {
    vi.mocked(exchangeApi.board).mockRejectedValueOnce(new Error("database offline"));
    const { onError } = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Try Again" }));
    expect(onError).toHaveBeenCalledWith("database offline");
    expect(await screen.findByText("Axle")).toBeInTheDocument();
  });
});

describe("ExchangePanel Market Bot", () => {
  it("shows bot controls only when the market status endpoint is reachable", async () => {
    renderPanel();
    await screen.findByText("Axle");
    expect(screen.queryByRole("button", { name: "Bot Settings" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Market Bot Status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Seller Filters" })).toBeInTheDocument();
  });

  it("reports schedules, failed runs and missing backups", async () => {
    vi.mocked(marketBotApi.status).mockResolvedValue(botStatus());
    renderPanel();
    const strip = await screen.findByLabelText("Market Bot Status");
    expect(within(strip).getByText("In 1 h 30 min")).toBeInTheDocument();
    expect(within(strip).getByText("Failed 5 min ago")).toBeInTheDocument();
    expect(within(strip).getByTitle("No restore point is created")).toHaveTextContent("Off");
  });

  it("runs a reseed only after confirmation and reloads the board", async () => {
    vi.mocked(marketBotApi.status).mockResolvedValue(botStatus());
    vi.mocked(marketBotApi.runSeed).mockResolvedValue({ status: "seeded", listingCount: "7362", exchangeId: "1", backupSkipped: true });
    const confirmAction = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    renderPanel({ confirmAction });
    fireEvent.click(await screen.findByRole("button", { name: "Reseed Market" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledWith(expect.stringContaining("safety backups are off"), expect.objectContaining({ danger: true })));
    expect(marketBotApi.runSeed).not.toHaveBeenCalled();
    const loads = vi.mocked(exchangeApi.board).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Reseed Market" }));
    expect(await screen.findByText(/Reseed finished: 7362 listings on exchange 1\. No safety backup was taken\./)).toBeInTheDocument();
    await waitFor(() => expect(vi.mocked(exchangeApi.board).mock.calls.length).toBeGreaterThan(loads));
  });
});

describe("ExchangePanel quick reseed", () => {
  it("needs only a second click when a safety backup covers the run", async () => {
    vi.mocked(marketBotApi.status).mockResolvedValue({ ...botStatus(), settings: { safetyBackups: true } });
    vi.mocked(marketBotApi.runSeed).mockResolvedValue({ status: "seeded", listingCount: "12", exchangeId: "1" });
    const { confirmAction } = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Reseed Market" }));
    expect(marketBotApi.runSeed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reseed Now?" }));
    expect(await screen.findByText(/Reseed finished: 12 listings/)).toBeInTheDocument();
    expect(confirmAction).not.toHaveBeenCalled();
  });
});

describe("ExchangePanel read-only permissions", () => {
  it("retains market information and hides or disables actions that require write access", async () => {
    vi.mocked(exchangeApi.getConfig).mockResolvedValue({ canConfigure: false, includeNpcBroker: true, botOwnerIds: [], blacklistedOwnerIds: [] });
    vi.mocked(marketBotApi.status).mockResolvedValue({ ...botStatus(), canWrite: false });
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Show Details for Stabilization Belt" }));
    await screen.findByText("Halfmoondee");
    expect(screen.getByRole("region", { name: "Market Bot Status" })).toBeInTheDocument();
    for (const name of ["Hide Seller Halfmoondee", "Edit Bot Price", "Reseed Now"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "View Transactions" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Bot Settings" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Close Details" }));
    expect(screen.queryByRole("button", { name: /Run Buyback/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Seller Filters" }));
    const settings = await screen.findByRole("dialog", { name: "Exchange Filter Settings" });
    expect(within(settings).getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.click(within(settings).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("tab", { name: "Bot Items" }));
    expect(await screen.findByRole("checkbox", { name: "Sell Stabilization Belt" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "Stabilization Belt Price" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Add Item" })).not.toBeInTheDocument();
    expect(marketBotItemsApi.save).not.toHaveBeenCalled();
  });
});

describe("ExchangePanel failed runs", () => {
  it("keeps the error of a failed run on screen", async () => {
    vi.mocked(marketBotApi.status).mockResolvedValue(botStatus());
    vi.mocked(marketBotApi.runBuyback).mockRejectedValue(new Error("backup failed"));
    const { onError } = renderPanel();
    await screen.findByRole("button", { name: "Bot Settings" });
    fireEvent.click(screen.getByRole("button", { name: "Run Buyback Now" }));
    await waitFor(() => expect(marketBotApi.status).toHaveBeenCalledTimes(2));
    expect(onError).toHaveBeenLastCalledWith("backup failed");
    // One failed status request must not take the controls away.
    vi.mocked(marketBotApi.status).mockRejectedValue(new Error("offline"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Reseed Market" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Run Buyback Now" }));
    await waitFor(() => expect(marketBotApi.status).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("button", { name: "Bot Settings" })).toBeInTheDocument();
  });
});

describe("ExchangePanel tabs", () => {
  it("opens an item from Transactions once and lets its details stay closed", async () => {
    const sale = { id: "1", capturedAt: "2026-12-18T10:00:00.000Z", eventKind: "insert" as const, orderId: "5", sourceOrderId: null, originalOrderId: null, completionType: 1, units: "1", cumulativeUnits: "1", templateId: "Belt", displayName: "Stabilization Belt", category: "utility", icon: null, unitPrice: "5", qualityLevel: 0, durabilityCurrent: null, durabilityMaximum: null, ownerId: "1", ownerName: "Aster", partyType: "player" as const, exchangeId: "1" };
    vi.mocked(exchangeApi.transactions).mockResolvedValue({ capabilities: { exchangeHistory: true }, rows: [sale], totalCount: 1, summary: { events: 1, units: "1", solari: "5", firstCapturedAt: null }, retentionDays: 0 });
    renderPanel();
    await screen.findByText("Axle");
    fireEvent.click(screen.getByRole("tab", { name: "Transactions" }));
    const pane = screen.getByRole("tabpanel", { name: "Transactions" });
    fireEvent.click(await within(pane).findByRole("button", { name: "Show Details for Stabilization Belt" }));
    fireEvent.click(screen.getByRole("button", { name: "Open in Market Board" }));
    await waitFor(() => expect(lastBoardCall()).toMatchObject({ templateId: "Belt" }));
    fireEvent.click(await screen.findByRole("button", { name: "Close Details" }));
    const calls = vi.mocked(exchangeApi.board).mock.calls.length;
    choose("Refresh Prices");
    await waitFor(() => expect(vi.mocked(exchangeApi.board).mock.calls.length).toBe(calls + 1));
    expect(screen.queryByRole("button", { name: "Close Details" })).not.toBeInTheDocument();
  });

  it("keeps unsaved Bot Items while other tabs are open", async () => {
    vi.mocked(marketBotApi.status).mockResolvedValue(botStatus());
    renderPanel();
    await screen.findByText("Axle");
    fireEvent.click(screen.getByRole("tab", { name: "Bot Items" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Sell Stabilization Belt" }));
    fireEvent.click(screen.getByRole("tab", { name: "Market Board" }));
    expect(screen.getByRole("tab", { name: /Bot Items.*1 Unsaved/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Bot Items/ }));
    expect(screen.getByRole("checkbox", { name: "Sell Stabilization Belt" })).not.toBeChecked();
    expect(marketBotItemsApi.list).toHaveBeenCalledTimes(1);
  });

  it("carries the exact item from the board to Bot Items and Transactions", async () => {
    vi.mocked(marketBotApi.status).mockResolvedValue(botStatus());
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Show Details for Stabilization Belt" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit Bot Price" }));
    expect(await screen.findByRole("checkbox", { name: "Sell Stabilization Belt" })).toBeInTheDocument();
    expect(screen.queryByText("Stabilization Belt Clip")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Market Board" }));
    fireEvent.click(screen.getByRole("button", { name: "Show Details for Stabilization Belt" }));
    fireEvent.click(screen.getByRole("button", { name: "View Transactions" }));
    await waitFor(() => expect(exchangeApi.transactionOverview).toHaveBeenLastCalledWith(expect.objectContaining({ templateId: "Belt", hours: 720, q: "" })));
  });
});
