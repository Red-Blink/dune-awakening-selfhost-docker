import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import type { InstantBuybackRow, InstantBuybackView } from "../../api/instantBuyback";
import { InstantBuybackTab } from "./InstantBuybackTab";

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), pause: vi.fn(), resume: vi.fn(), purchases: vi.fn(), catalog: vi.fn(), exchanges: vi.fn() }));
vi.mock("../../api/instantBuyback", () => ({ instantBuybackApi: { get: mocks.get, save: mocks.save, pause: mocks.pause, resume: mocks.resume, purchases: mocks.purchases, catalog: mocks.catalog } }));
vi.mock("../../api/marketBot", () => ({ marketBotApi: { exchanges: mocks.exchanges } }));

const row = (patch: Partial<InstantBuybackRow> = {}): InstantBuybackRow => ({ templateId: "SteelBar", displayName: "Steel Ingot", category: "resources", icon: null, qualityLevel: 0, price: 100, enabled: true, blocked: false, vendorOnly: false, vendorCap: null, botPrice: null, ...patch });
const view = (patch: Partial<InstantBuybackView> = {}): InstantBuybackView => ({ enabled: false, exchangeId: "", dailyLimit: 5000, hourlyPurchases: 100, revision: "r1", items: [row()], elsewhere: null, ledger: "ready", paused: null, today: { spent: "0", purchases: 0, lastHour: 0 }, lastError: "", lastErrorAt: "", recent: [], ...patch });

function show(props: Partial<Parameters<typeof InstantBuybackTab>[0]> = {}) {
  const onError = vi.fn();
  const confirmAction = vi.fn().mockResolvedValue(true);
  render(<InstantBuybackTab onError={onError} confirmAction={confirmAction} canWrite active defaultExchangeId="77" {...props} />);
  return { onError, confirmAction };
}

describe("InstantBuybackTab", () => {
  beforeEach(() => {
    mocks.get.mockResolvedValue(view());
    mocks.exchanges.mockResolvedValue({ rows: [{ exchangeId: "77", isGlobal: false }] });
    mocks.catalog.mockResolvedValue({ rows: [{ id: "PlantFiber", itemId: "PlantFiber", name: "Plant Fiber", category: "resources", image: "" }] });
    mocks.save.mockImplementation(async (payload) => view({ ...payload, revision: "r2", items: payload.items.map((item: InstantBuybackRow) => row(item)) }));
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("asks before turning on and saves the settings with their revision", async () => {
    const { confirmAction } = show();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Instant Buyback" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Steel Ingot Standard Maximum Price" }), { target: { value: "250" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith({ revision: "r1", enabled: true, exchangeId: "77", dailyLimit: 5000, hourlyPurchases: 100, items: [{ templateId: "SteelBar", qualityLevel: 0, price: 250, enabled: true }] }));
    const [message, options] = confirmAction.mock.calls[0];
    expect(message).toMatch(/records each purchase.*daily Solari limit.*hourly purchase limit/);
    expect(options.warning).toMatch(/With Safety Backups on.*one full database backup when you turn on Instant Buyback/);
    expect(options.warning).toContain("Individual purchases never trigger backups.");
    expect(options.warning).toContain("Schedule regular database backups");
    await waitFor(() => expect(screen.queryByText("Unsaved Changes")).toBeNull());
  });

  it("warns that enabling Instant Buyback skips the initial backup when Safety Backups are off", async () => {
    const { confirmAction } = show({ safetyBackups: false });
    confirmAction.mockResolvedValue(false);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Instant Buyback" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledOnce());
    expect(confirmAction.mock.calls[0][1].warning).toMatch(/Safety Backups are off.*will not create a database backup.*Individual purchases never trigger backups/);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("saves nothing when the confirmation is declined", async () => {
    show({ confirmAction: vi.fn().mockResolvedValue(false) });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Instant Buyback" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await Promise.resolve();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(screen.getByText("Unsaved Changes")).toBeTruthy();
  });

  it("adds an item from the picker, and a second time at the next grade", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add Item" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Resources/ }));
    const add = await screen.findByRole("button", { name: "Add Plant Fiber" });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(screen.getAllByRole("combobox", { name: "Grade of Plant Fiber" }).map((select) => (select as HTMLSelectElement).value)).toEqual(["0", "1"]);
  });

  it("lists the categories first and still searches every item", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add Item" }));
    const category = await screen.findByRole("button", { name: /^Resources/ });
    expect(category.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Add Plant Fiber" })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Search Item Name"), { target: { value: "plant" } });
    expect(await screen.findByRole("button", { name: "Add Plant Fiber" })).toBeTruthy();
    expect(mocks.catalog).toHaveBeenLastCalledWith("plant");
    expect(screen.queryByRole("button", { name: /^Resources/ })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Search Item Name"), { target: { value: "" } });
    expect(await screen.findByRole("button", { name: /^Resources/ })).toBeTruthy();
  });

  it("warns about prices that would let players make money in a loop", async () => {
    mocks.get.mockResolvedValue(view({ items: [row({ vendorCap: 79 }), row({ templateId: "A", displayName: "A", botPrice: 90 }), row({ templateId: "B", displayName: "B", blocked: true })] }));
    show();
    expect(await screen.findByText("A vendor sells this for 80. The bot pays 79 at most.")).toBeTruthy();
    expect(screen.getByText(/The bot sells this for 90/)).toBeTruthy();
    expect(screen.getByText(/never bought/)).toBeTruthy();
  });

  it("keeps the edit when someone else changed the settings", async () => {
    mocks.save.mockRejectedValue(new ApiError("The Instant Buyback settings changed.", 409));
    const { onError } = show();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Steel Ingot Standard" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("The Instant Buyback settings changed."));
    expect(screen.getByText("Unsaved Changes")).toBeTruthy();
  });

  it("shows purchases and locks every control without write access", async () => {
    mocks.get.mockResolvedValue(view({ enabled: true, exchangeId: "77", dailyLimit: 500, today: { spent: "500", purchases: 1, lastHour: 1 }, recent: [{ at: new Date().toISOString(), orderId: "9", templateId: "SteelBar", displayName: "Steel Ingot", qualityLevel: 0, units: "5", unitPrice: "100", maxUnitPrice: "120", total: "500" }] }));
    show({ canWrite: false });
    expect(await screen.findByText("Daily limit reached")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Recent Instant Purchases" })).getByText("Steel Ingot")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Instant Buyback" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Add Item" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pause Now" })).toBeNull();
  });

  it("cannot be turned on without a daily limit", async () => {
    mocks.get.mockResolvedValue(view({ dailyLimit: 0 }));
    show();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Instant Buyback" }));
    expect(screen.getByText("Required to turn on")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save Changes" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("names the exchanges and says when matching listings are on another one", async () => {
    mocks.exchanges.mockResolvedValue({ rows: [{ exchangeId: "11", name: "HarkoVillage_EX", isGlobal: false, playerListings: 1 }, { exchangeId: "1", name: "Global", isGlobal: true, playerListings: 0 }] });
    mocks.get.mockResolvedValue(view({ enabled: true, exchangeId: "1", elsewhere: { exchangeId: "11", listings: 1 } }));
    show();
    expect(await screen.findByRole("option", { name: "Harko Village (ID 11): 1 Player Listing" })).toBeTruthy();
    const selected = screen.getByRole("option", { name: "Global (ID 1): 0 Player Listings", selected: true });
    expect(screen.getByText("0 Player Listings")).toBeTruthy();
    expect(selected.textContent).toBe("Global (ID 1)");
    expect(screen.getByRole("alert").textContent).toBe("1 matching listing is on Harko Village (ID 11). The bot buys only on the exchange selected here.");
  });

  it("keeps what is typed into the limits", async () => {
    show();
    const hourly = await screen.findByRole("spinbutton", { name: "Pause After Purchases per Hour" }) as HTMLInputElement;
    fireEvent.change(hourly, { target: { value: "" } });
    expect(hourly.value).toBe("");
    fireEvent.change(hourly, { target: { value: "250" } });
    fireEvent.blur(hourly);
    expect(hourly.value).toBe("250");
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(mocks.save.mock.calls[0][0].hourlyPurchases).toBe(250));
  });

  it("asks before a higher price takes effect, but not before a lower one", async () => {
    mocks.get.mockResolvedValue(view({ enabled: true, exchangeId: "77" }));
    const { confirmAction } = show();
    const price = await screen.findByRole("spinbutton", { name: "Steel Ingot Standard Maximum Price" });
    fireEvent.change(price, { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(confirmAction).not.toHaveBeenCalled();
    confirmAction.mockResolvedValue(false);
    fireEvent.change(await screen.findByRole("spinbutton", { name: "Steel Ingot Standard Maximum Price" }), { target: { value: "9000" } });
    fireEvent.click(await screen.findByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][1].warning).toBe("1 new or higher maximum price.");
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("pauses at once and explains an automatic pause", async () => {
    const running = view({ enabled: true, exchangeId: "77" });
    mocks.get.mockResolvedValue(running);
    mocks.pause.mockResolvedValue({ ...running, paused: { at: new Date().toISOString(), reason: "burst" } });
    mocks.resume.mockResolvedValue(running);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Pause Now" }));
    expect(await screen.findByText(/reached its hourly purchase limit/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(screen.queryByText(/reached its hourly purchase limit/)).toBeNull());
  });

  it.each([true, false])("shows pending restore guidance without Resume when enabled is %s", async (enabled) => {
    mocks.get.mockResolvedValue(view({ enabled, exchangeId: "77", ledger: "restore-pending", today: null, paused: { at: new Date().toISOString(), reason: "restore" } }));
    show();
    expect((await screen.findByRole("alert")).textContent).toMatch(/blocked until the database restore finishes successfully.*retry the restore/);
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pause Now" })).toBeNull();
    if (!enabled) expect(screen.getByRole("checkbox", { name: "Instant Buyback" })).toBeDisabled();
    expect(mocks.resume).not.toHaveBeenCalled();
  });

  it("requires an explicit Resume after a restore with a spending record", async () => {
    const running = view({ enabled: true, exchangeId: "77" });
    mocks.get.mockResolvedValue({ ...running, paused: { at: new Date().toISOString(), reason: "restore" } });
    mocks.resume.mockResolvedValue(running);
    show();
    expect((await screen.findByRole("alert")).textContent).toMatch(/database restore.*select Resume/);
    expect(mocks.resume).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await screen.findByRole("button", { name: "Pause Now" });
    expect(mocks.resume).toHaveBeenCalledOnce();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("keeps spending unknown and explains both saves when a restore lacks the spending record", async () => {
    mocks.get.mockResolvedValue(view({ enabled: true, exchangeId: "77", ledger: "missing", today: null, paused: { at: new Date().toISOString(), reason: "restore" } }));
    show();
    expect(await screen.findByText("Unknown")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/spending record is missing.*Off.*Save Changes.*On.*save again/);
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pause Now" })).toBeNull();
  });
});
