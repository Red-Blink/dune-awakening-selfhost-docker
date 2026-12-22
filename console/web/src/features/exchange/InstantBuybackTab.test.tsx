import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import type { InstantBuybackRow, InstantBuybackView } from "../../api/instantBuyback";
import { InstantBuybackTab } from "./InstantBuybackTab";

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), catalog: vi.fn(), exchanges: vi.fn() }));
vi.mock("../../api/instantBuyback", () => ({ instantBuybackApi: { get: mocks.get, save: mocks.save, catalog: mocks.catalog } }));
vi.mock("../../api/marketBot", () => ({ marketBotApi: { exchanges: mocks.exchanges } }));

const row = (patch: Partial<InstantBuybackRow> = {}): InstantBuybackRow => ({ templateId: "SteelBar", displayName: "Steel Ingot", category: "resources", icon: null, qualityLevel: 0, price: 100, enabled: true, blocked: false, vendorCap: null, botPrice: null, ...patch });
const view = (patch: Partial<InstantBuybackView> = {}): InstantBuybackView => ({ enabled: false, exchangeId: "", dailyLimit: 0, revision: "r1", items: [row()], today: { spent: "0", units: "0", purchases: 0 }, lastError: "", lastErrorAt: "", recent: [], ...patch });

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
    mocks.catalog.mockResolvedValue({ rows: [{ id: "ProcessedIce", itemId: "ProcessedIce", name: "Processed Ice", category: "resources", image: "" }] });
    mocks.save.mockImplementation(async (payload) => view({ ...payload, revision: "r2", items: payload.items.map((item: InstantBuybackRow) => row(item)) }));
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("asks before turning on and saves the settings with their revision", async () => {
    const { confirmAction } = show();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Instant Buyback" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Steel Ingot Standard Maximum Price" }), { target: { value: "250" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith({ revision: "r1", enabled: true, exchangeId: "77", dailyLimit: 0, items: [{ templateId: "SteelBar", qualityLevel: 0, price: 250, enabled: true }] }));
    expect(confirmAction.mock.calls[0][1].warning).toMatch(/no safety backup/);
    await waitFor(() => expect(screen.queryByText("Unsaved Changes")).toBeNull());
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
    const add = await screen.findByRole("button", { name: "Add Processed Ice" });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(screen.getAllByRole("combobox", { name: "Grade of Processed Ice" }).map((select) => (select as HTMLSelectElement).value)).toEqual(["0", "1"]);
  });

  it("warns about prices that would let players make money in a loop", async () => {
    mocks.get.mockResolvedValue(view({ items: [row({ vendorCap: 79 }), row({ templateId: "A", displayName: "A", botPrice: 90 }), row({ templateId: "ProcessedIce", displayName: "Processed Ice", botPrice: 5 }), row({ templateId: "B", displayName: "B", blocked: true })] }));
    show();
    expect(await screen.findByText("A vendor sells this for 80. The bot pays 79 at most.")).toBeTruthy();
    expect(screen.getByText(/The bot sells this for 90/)).toBeTruthy();
    expect(screen.getByText(/The bot sells Glacial Ice for 5/)).toBeTruthy();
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
    mocks.get.mockResolvedValue(view({ enabled: true, exchangeId: "77", dailyLimit: 500, today: { spent: "500", units: "5", purchases: 1 }, recent: [{ at: new Date().toISOString(), orderId: "9", templateId: "SteelBar", displayName: "Steel Ingot", qualityLevel: 0, units: "5", unitPrice: "100", total: "500" }] }));
    show({ canWrite: false });
    expect(await screen.findByText("Daily limit reached")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Recent Instant Purchases" })).getByText("Steel Ingot")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Instant Buyback" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Add Item" })).toBeNull();
  });
});
