import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { marketBotItemsApi, type MarketBotItemRow } from "../../api/marketBotItems";
import { BotItemsTab } from "./BotItemsTab";

vi.mock("../../api/marketBotItems", () => ({ marketBotItemsApi: { list: vi.fn(), catalog: vi.fn(), save: vi.fn() } }));

function item(templateId: string, patch: Partial<MarketBotItemRow> = {}): MarketBotItemRow {
  const price = patch.price ?? 1000;
  return {
    templateId, displayName: templateId, category: "weapons", qualityLevel: 0, price, listings: 2, enabled: true,
    planPrice: price, planListings: 2, planEnabled: true, stackSize: 1, inGamePrice: price * 0.8, priceFactor: 0.8, playerPrice: null,
    overridden: false, isNew: false, unsafe: false, ...patch
  };
}
const list = (rows: MarketBotItemRow[], contentPacks = [] as { id: string; label: string; items: number; enabled: boolean }[]) =>
  vi.mocked(marketBotItemsApi.list).mockResolvedValue({ capabilities: { exchangeMarket: true }, rows, contentPacks });
const price = (name: string) => screen.getByRole("spinbutton", { name: `${name} Price` });
const sell = (name: string) => screen.getByRole("checkbox", { name: `Sell ${name}` });
const savedPayload = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(marketBotItemsApi.save).toHaveBeenCalled());
  return vi.mocked(marketBotItemsApi.save).mock.lastCall![0];
};

// The rare actions of a tab sit in a menu.
function choose(item: string | RegExp, menu = "Filters and Actions") {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  const name = typeof item === "string" ? new RegExp(`^${item}`) : item;
  fireEvent.click(screen.queryByRole("menuitem", { name }) || screen.getByRole("menuitemradio", { name }));
}
const rowOf = (name: string) => screen.getByText(name).closest<HTMLElement>(".sp-row")!;
async function startSelecting() { await screen.findByRole("button", { name: "Add Item" }); choose("Select Several"); }
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(marketBotItemsApi.save).mockResolvedValue({ overrides: {}, newItems: {} });
  list([item("Knife"), item("Rifle", { price: 5000 }), item("Rifle", { qualityLevel: 1, price: 9000 }), item("Rifle", { qualityLevel: 2, price: 12000 })]);
});

describe("BotItemsTab", () => {
  it("shows the in-game price beside the plan price and follows edits", async () => {
    render(<BotItemsTab onError={vi.fn()} />);
    const row = (await screen.findByText("Knife")).closest<HTMLElement>(".sp-row")!;
    expect(within(row).getByText("800")).toBeInTheDocument();
    fireEvent.change(price("Knife"), { target: { value: "2000" } });
    expect(within(row).getByText("1,600")).toBeInTheDocument();
    expect(within(row).getByText(/Was 1,000/)).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Undo Price Change for Knife" }));
    expect(screen.queryByText(/Unsaved Change/)).not.toBeInTheDocument();
  });

  it("keeps the schematic's price for discounted augments and hides prices of items that are not sold", async () => {
    list([item("Grip", { inGamePrice: 960000, priceFactor: null }), item("Polar", { content: "1.6.0" }), item("Banned", { unsafe: true, enabled: false })], [{ id: "1.6.0", label: "Polar Cap (1.6.0)", items: 1, enabled: false }]);
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByText("Grip");
    fireEvent.change(price("Grip"), { target: { value: "5" } });
    expect(screen.getByText("960,000")).toBeInTheDocument();
    const polar = rowOf("Polar");
    expect(within(polar).getByText("Polar Cap (1.6.0) — Off")).toBeInTheDocument();
    expect(within(polar).getByText("Not Sold")).toBeInTheDocument();
    const banned = rowOf("Banned");
    expect(within(banned).getByText("Unsafe — Excluded")).toBeInTheDocument();
    for (const control of within(banned).getAllByRole("spinbutton")) expect(control).toBeDisabled();
    expect(sell("Banned")).toBeDisabled();
  });

  it("limits prices and listings to what the server accepts", async () => {
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByText("Knife");
    fireEvent.change(price("Knife"), { target: { value: "99999999999999999999" } });
    fireEvent.blur(price("Knife"));
    expect(price("Knife")).toHaveValue(999999999);
    const listings = screen.getByRole("spinbutton", { name: "Knife Listings" });
    fireEvent.change(listings, { target: { value: "" } });
    expect(listings).toHaveValue(null);
    fireEvent.blur(listings);
    expect(listings).toHaveValue(2);
  });

  it("switches every grade of an item, also while a filter hides some", async () => {
    render(<BotItemsTab onError={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Show Grades of Rifle" }));
    fireEvent.click(sell("Rifle Grade 1"));
    expect(screen.getByRole("checkbox", { name: "Sell All Grades of Rifle" })).toBePartiallyChecked();
    fireEvent.click(screen.getByRole("tab", { name: "On Sale" }));
    expect(screen.getByText(/2 of 3 grades/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Sell All Grades of Rifle" })).toBePartiallyChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Sell All Grades of Rifle" }));
    expect(screen.queryByText(/Unsaved Change/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Sell All Grades of Rifle" }));
    expect((await savedPayload()).overrides).toEqual({ Rifle: { 0: { enabled: false }, 1: { enabled: false }, 2: { enabled: false } } });
  });

  it("never applies bulk actions to rows the filters hide", async () => {
    render(<BotItemsTab onError={vi.fn()} />);
    await startSelecting();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Knife" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "rifle" } });
    expect(screen.getByText("0 Selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Select All 3 Matching" }));
    expect(screen.getByText("3 Selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Turn Off" }));
    expect((await savedPayload()).overrides).toEqual({ Rifle: { 0: { enabled: false }, 1: { enabled: false }, 2: { enabled: false } } });
  });

  it("adjusts selected prices by percent with a preview", async () => {
    render(<BotItemsTab onError={vi.fn()} />);
    await startSelecting();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select All Grades of Rifle" }));
    fireEvent.click(screen.getByRole("button", { name: "Adjust Prices" }));
    const dialog = screen.getByRole("dialog", { name: "Adjust Plan Prices" });
    expect(within(dialog).getByText("4,500")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Value"), { target: { value: "0" } });
    expect(within(dialog).getByRole("button", { name: "Apply to 3 Items" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Value"), { target: { value: "50" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply to 3 Items" }));
    expect((await savedPayload()).overrides).toEqual({ Rifle: { 0: { price: 2500 }, 1: { price: 4500 }, 2: { price: 6000 } } });
  });

  it("adjusts everything the filters show when nothing is selected, and matches a player price", async () => {
    list([item("Knife", { playerPrice: 400 }), item("Rifle", { price: 5000 })]);
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByText("Knife");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "rifle" } });
    fireEvent.click(screen.getByRole("button", { name: "Adjust Prices" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply to 1 Item" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    // 400 in the game is 500 in the plan at a factor of 0.8.
    choose("Match Best Player Price", "Actions for Knife");
    expect((await savedPayload()).overrides).toEqual({ Knife: { 0: { price: 500 } }, Rifle: { 0: { price: 4500 } } });
  });

  it("removes an override instead of storing the plan's own values", async () => {
    list([item("Knife", { price: 700, planPrice: 1000, overridden: true })]);
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByText("Knife");
    expect(rowOf("Knife")).toHaveTextContent("−30% of plan price 1,000");
    choose("Reset to Plan", "Actions for Knife");
    expect((await savedPayload()).overrides).toEqual({ Knife: { 0: {} } });
  });

  it("reviews changes and undoes a single one", async () => {
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByText("Knife");
    fireEvent.change(price("Knife"), { target: { value: "1500" } });
    fireEvent.click(screen.getByRole("button", { name: "Show Grades of Rifle" }));
    fireEvent.click(sell("Rifle Grade 2"));
    expect(screen.getByText("2 Unsaved Changes")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review Changes" }));
    const dialog = screen.getByRole("dialog", { name: "Review Changes" });
    expect(dialog).toHaveTextContent("Plan Price: 1,000 → 1,500");
    expect(dialog).toHaveTextContent("Sell: On → Off");
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo Changes to Knife" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(marketBotItemsApi.save).toHaveBeenCalledWith({ overrides: { Rifle: { 2: { enabled: false } } }, newItems: {}, removedNewItems: [] }));
  });

  it("adds, edits and removes custom items with complete values", async () => {
    list([item("Knife"), item("Handmade", { isNew: true, planPrice: undefined, price: 300, stackSize: 20 }), item("Old", { isNew: true, planPrice: undefined })]);
    vi.mocked(marketBotItemsApi.catalog).mockResolvedValue({ rows: [{ id: "Cup", itemId: "Cup", name: "Cup", category: "misc", image: "" }] });
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByText("Handmade");
    fireEvent.change(price("Handmade"), { target: { value: "350" } });
    choose("Remove Item", "Actions for Old");
    expect(screen.getByText(/Removed when you save/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add Item" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add Cup" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(within(rowOf("Cup")).getByText("In-game price after saving")).toBeInTheDocument();
    expect(await savedPayload()).toEqual({
      overrides: {}, removedNewItems: ["Old"],
      newItems: {
        Cup: { name: "Cup", price: 100, listings: 1, enabled: true, qualityLevel: 0 },
        Handmade: { name: "Handmade", price: 350, listings: 2, enabled: true, qualityLevel: 0, stackSize: 20 }
      }
    });
  });

  it("keeps the edits when saving fails and reports that saved changes wait for a reseed", async () => {
    vi.mocked(marketBotItemsApi.save).mockRejectedValueOnce(new Error("disk full"));
    const onError = vi.fn();
    const onReseed = vi.fn();
    const reseed = { enabled: false, nextRunAt: "", lastRunAt: "", lastRunStatus: "" };
    const later = new Date(Date.now() + 5000).toISOString();
    const { rerender } = render(<BotItemsTab onError={onError} reseed={reseed} onReseed={onReseed} />);
    await screen.findByText("Knife");
    fireEvent.click(sell("Knife"));
    await savedPayload();
    await waitFor(() => expect(onError).toHaveBeenLastCalledWith("disk full"));
    expect(screen.getByText("1 Unsaved Change")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(await screen.findByText(/Automatic reseeds are off/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reseed Now" }));
    expect(onReseed).toHaveBeenCalled();
    rerender(<BotItemsTab onError={onError} reseed={{ ...reseed, lastRunAt: later, lastRunStatus: "error" }} onReseed={onReseed} />);
    expect(screen.getByText(/Automatic reseeds are off/)).toBeInTheDocument();
    rerender(<BotItemsTab onError={onError} reseed={{ ...reseed, lastRunAt: later, lastRunStatus: "seeded" }} onReseed={onReseed} />);
    expect(screen.queryByText(/Automatic reseeds are off/)).not.toBeInTheDocument();
  });

  it("keeps a row in place while its price is typed in a price-sorted table", async () => {
    list([item("Cheap", { price: 10 }), item("Dear", { price: 900 })]);
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByText("Cheap");
    fireEvent.click(screen.getByRole("button", { name: "Sort by Price in Solari" }));
    fireEvent.change(price("Dear"), { target: { value: "1" } });
    expect(screen.getAllByRole("spinbutton", { name: / Price$/ }).map((input) => input.getAttribute("aria-label"))).toEqual(["Cheap Price", "Dear Price"]);
  });

  it("locks editing while a save is running", async () => {
    let finish = () => undefined as void;
    vi.mocked(marketBotItemsApi.save).mockReturnValue(new Promise((resolve) => { finish = () => resolve({ overrides: {}, newItems: {} }); }));
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByText("Knife");
    fireEvent.click(sell("Knife"));
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(price("Knife")).toBeDisabled();
    finish();
    await waitFor(() => expect(price("Knife")).toBeEnabled());
  });

  it("removes only the added grade when the plan lists another grade of the item", async () => {
    list([item("Gun", { qualityLevel: 1, price: 50 }), item("Gun", { isNew: true, planPrice: undefined })]);
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByRole("button", { name: "Add Item" });
    choose("Group Grades");
    choose("Remove Item", "Actions for Gun");
    fireEvent.change(price("Gun Grade 1"), { target: { value: "60" } });
    expect(await savedPayload()).toEqual({ overrides: { Gun: { 1: { price: 60 } } }, newItems: {}, removedNewItems: ["Gun"] });
  });

  it("filters by status, content and vendor-only items", async () => {
    list([item("Knife"), item("Vendor", { vendorOnly: true, enabled: false, planEnabled: false }), item("Polar", { content: "1.6.0", price: 5, planPrice: 10 })], [{ id: "1.6.0", label: "Polar Cap (1.6.0)", items: 1, enabled: true }]);
    render(<BotItemsTab onError={vi.fn()} />);
    await screen.findByText("Knife");
    fireEvent.click(screen.getByRole("tab", { name: /^Vendor-Only/ }));
    expect(screen.queryByText("Knife")).not.toBeInTheDocument();
    expect(sell("Vendor")).not.toBeChecked();
    fireEvent.click(screen.getByRole("tab", { name: /^Custom/ }));
    expect(screen.getByText("Polar")).toBeInTheDocument();
    expect(screen.queryByText("Vendor")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /^All/ }));
    choose("Base Game");
    expect(screen.queryByText("Polar")).not.toBeInTheDocument();
  });

  it("reloads when refreshKey changes and keeps unsaved edits", async () => {
    const { rerender } = render(<BotItemsTab onError={vi.fn()} refreshKey={0} />);
    await screen.findByText("Knife");
    fireEvent.click(sell("Knife"));
    rerender(<BotItemsTab onError={vi.fn()} refreshKey={1} />);
    await waitFor(() => expect(marketBotItemsApi.list).toHaveBeenCalledTimes(2));
    expect(sell("Knife")).not.toBeChecked();
  });
});
