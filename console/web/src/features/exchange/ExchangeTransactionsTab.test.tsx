import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { exchangeApi, type ExchangeTransaction, type ExchangeTransactionOverview } from "../../api/exchange";
import { ExchangeTransactionsTab } from "./ExchangeTransactionsTab";
import { csvCell } from "./format";

vi.mock("../../api/exchange", () => ({ exchangeApi: { transactions: vi.fn(), transactionOverview: vi.fn() } }));

const sale: ExchangeTransaction = {
  id: "9007199254740999", capturedAt: "2026-08-21T01:12:00.000Z", eventKind: "update", orderId: "9223372036854775000", sourceOrderId: "10", originalOrderId: "11",
  completionType: 4, units: "5", cumulativeUnits: "8", templateId: "SpiceResidue", displayName: "spice residue", category: "resources", icon: null, unitPrice: "100", qualityLevel: 2,
  durabilityCurrent: 0.75, durabilityMaximum: 1, ownerId: "100", ownerName: "Seller One", partyType: "player", exchangeId: "77"
};
const bucket = (from: string, to: string, solari: string) => ({ from, to, player: { events: 1, solari }, bot: { events: 0, solari: "0" }, npc: { events: 0, solari: "0" } });
const overview: ExchangeTransactionOverview = {
  capabilities: { exchangeHistory: true }, unit: "day",
  buckets: [bucket("2026-08-20T00:00:00.000Z", "2026-08-21T00:00:00.000Z", "9007199254740993"), bucket("2026-08-21T00:00:00.000Z", "2026-08-22T00:00:00.000Z", "500")],
  previous: { events: 2, units: "10", solari: "1000" },
  topItems: [{ templateId: "AluminiumBar", displayName: "Aluminum Ingot", category: "resources", icon: null, events: 1, solari: "500" }],
  parties: { all: 3, player: 1, bot: 2, npc: 0 }, exchangeIds: ["77", "88"]
};
// The rare actions of a tab sit in a menu.
function choose(item: string | RegExp, menu = "Filters and Actions") {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  const name = typeof item === "string" ? new RegExp(`^${item}`) : item;
  fireEvent.click(screen.queryByRole("menuitem", { name }) || screen.getByRole("menuitemradio", { name }));
}
const lastList = () => vi.mocked(exchangeApi.transactions).mock.lastCall?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(exchangeApi.transactions).mockResolvedValue({ capabilities: { exchangeHistory: true }, rows: [sale], totalCount: 1, summary: { events: 1, units: "5", solari: "500", firstCapturedAt: sale.capturedAt }, retentionDays: 0 });
  vi.mocked(exchangeApi.transactionOverview).mockResolvedValue(overview);
});

describe("ExchangeTransactionsTab", () => {
  it("compares the summary with the period before and opens order details without rounding ids", async () => {
    render(<ExchangeTransactionsTab onError={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Show Details for Spice Residue" }));
    expect(screen.getByText("9223372036854775000")).toBeInTheDocument();
    expect(screen.getByText("Additional Units")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close Details" }));
    const summary = screen.getByRole("group", { name: "Transaction Summary" });
    await waitFor(() => expect(within(summary).getAllByText("−50% vs. the period before").length).toBe(2));
    expect(within(summary).getByText("0% vs. the period before")).toBeInTheDocument();
  });

  it("never compares a new period with the previous one of the old period", async () => {
    render(<ExchangeTransactionsTab onError={vi.fn()} />);
    expect((await screen.findAllByText(/vs\. the period before/)).length).toBeGreaterThan(0);
    vi.mocked(exchangeApi.transactionOverview).mockReturnValue(new Promise(() => undefined));
    choose("90 Days");
    await waitFor(() => expect(lastList()).toMatchObject({ hours: 2160 }));
    await waitFor(() => expect(screen.queryByText(/vs\. the period before/)).not.toBeInTheDocument());
  });

  it("applies period, party, search and exchange filters to the list and the overview", async () => {
    render(<ExchangeTransactionsTab onError={vi.fn()} />);
    await screen.findByRole("button", { name: "Show Details for Spice Residue" });
    fireEvent.click(screen.getByRole("tab", { name: "30 Days" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Bots" }));
    choose("Exchange 88");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "spice" } });
    const expected = expect.objectContaining({ q: "spice", hours: 720, party: "bot", exchangeId: "88" });
    await waitFor(() => expect(exchangeApi.transactions).toHaveBeenLastCalledWith(expected));
    expect(exchangeApi.transactionOverview).toHaveBeenLastCalledWith(expected);
  });

  it("filters by one chart column and reads exact amounts from it", async () => {
    render(<ExchangeTransactionsTab onError={vi.fn()} />);
    const column = await screen.findByRole("button", { name: /9,007,199,254,740,993 Solari/ });
    fireEvent.click(column);
    await waitFor(() => expect(lastList()).toMatchObject({ since: overview.buckets[0].from, until: overview.buckets[0].to }));
    expect(screen.queryByText(/vs\. the period before/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Remove Filter/ }));
    await waitFor(() => expect(lastList()?.since).toBeUndefined());
  });

  it("follows the exact item and party instead of a name search", async () => {
    const onOpenItem = vi.fn();
    render(<ExchangeTransactionsTab onError={vi.fn()} onOpenItem={onOpenItem} />);
    fireEvent.click(await screen.findByRole("button", { name: "Show Only Aluminum Ingot" }));
    await waitFor(() => expect(lastList()).toMatchObject({ templateId: "AluminiumBar", q: "" }));
    fireEvent.click(await screen.findByRole("button", { name: "Show Details for Spice Residue" }));
    fireEvent.click(screen.getByRole("button", { name: "Show Only This Party" }));
    await waitFor(() => expect(lastList()).toMatchObject({ templateId: "AluminiumBar", ownerId: "100" }));
    fireEvent.click(await screen.findByRole("button", { name: "Show Details for Spice Residue" }));
    fireEvent.click(screen.getByRole("button", { name: "Open in Market Board" }));
    expect(onOpenItem).toHaveBeenCalledWith({ id: "SpiceResidue", label: "Spice Residue" });
  });

  it("keeps the table usable when the overview fails", async () => {
    vi.mocked(exchangeApi.transactionOverview).mockRejectedValue(new Error("offline"));
    const onError = vi.fn();
    render(<ExchangeTransactionsTab onError={onError} />);
    expect(await screen.findByRole("button", { name: "Show Details for Spice Residue" })).toBeInTheDocument();
    expect(onError).not.toHaveBeenCalledWith("offline");
  });

  it("shows only the recorded orders for a wallet interval", async () => {
    const interval = { account: "5", from: "a", to: "b" };
    render(<ExchangeTransactionsTab onError={vi.fn()} interval={interval} />);
    await screen.findByRole("button", { name: "Show Details for Spice Residue" });
    expect(lastList()).toMatchObject({ interval });
    expect(exchangeApi.transactionOverview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Filters and Actions" }));
    expect(screen.queryByRole("menuitem", { name: /Export/ })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "spice" } });
    fireEvent.click(screen.getByRole("tab", { name: "Players" }));
    await waitFor(() => expect(lastList()).toMatchObject({ interval, q: "spice", party: "player" }));
  });

  it("exports one bounded snapshot with a pinned end time and safe cells", async () => {
    const rows = Array.from({ length: 204 }, (_, index) => ({ ...sale, id: String(index), ownerName: "=HYPERLINK(1)" }));
    const { container } = render(<ExchangeTransactionsTab onError={vi.fn()} />);
    await within(container).findByRole("button", { name: "Show Details for Spice Residue" });
    vi.mocked(exchangeApi.transactions).mockImplementation(async (params) => ({ capabilities: {}, rows: params?.exportMode ? rows : [sale], totalCount: 204, summary: { events: 204, units: "0", solari: "0", firstCapturedAt: null }, retentionDays: 0 }));
    let blob: Blob | undefined;
    URL.createObjectURL = vi.fn((value: Blob | MediaSource) => { blob = value as Blob; return "blob:test"; });
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    choose("Export Transactions");
    await waitFor(() => expect(click).toHaveBeenCalled());
    const calls = vi.mocked(exchangeApi.transactions).mock.calls.filter(([params]) => params?.exportMode);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]?.until).toBeTruthy();
    const text = await new Promise<string>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(blob!); });
    const lines = text.split("\r\n");
    expect(lines).toHaveLength(205);
    expect(lines[1]).toContain(`,"'=HYPERLINK(1)",player,`);
    click.mockRestore();
  });
});

describe("csvCell", () => {
  it("neutralizes formulas and quotes separators", () => {
    for (const text of ["=1", "+1", "-1", "@a", "\tx", "\r=1", "\n=1", "＝1", "＋1", "－1", "＠a", "  =1", "\uFEFF=1"]) {
      expect(csvCell(text)).toBe(`"'${text}"`);
    }
    expect(csvCell("name;=1+2")).toBe('"name;=1+2"');
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell("Aster Vale")).toBe("Aster Vale");
  });
});
