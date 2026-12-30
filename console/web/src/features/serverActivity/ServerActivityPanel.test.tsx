import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { api } from "../../api/client";
import { lastHours, onlinePerHour, solariPerHour } from "./hourlyValues";
import { ServerActivityPanel } from "./ServerActivityPanel";

vi.mock("../../api/client", () => ({ api: vi.fn() }));

const flags = {
  supported: true,
  total: 3,
  next: "2",
  players: [{ id: "5", name: "Chani" }],
  types: [
    { type: "player_undermeshed", count: 2, severity: "review" },
    { type: "item_dup_on_restore_vbt", count: 1, severity: "high" },
    { type: "player_died", count: 5, severity: "info" },
    { type: "brand_new_flag", count: 1, severity: "review" }
  ],
  flags: [
    { id: "4", event_time: "2026-12-11T18:00:00Z", fls_id: "FLS-GONE", type: "brand_new_flag", severity: "review", account_id: null, name: null },
    { id: "3", event_time: "2026-12-11T17:00:00Z", fls_id: "FLS-A", type: "item_dup_on_restore_vbt", severity: "high", account_id: "5", name: "<b>Chani</b>" }
  ]
};

const empty = {
  sessions: { days: [], sessions: [], players: [], progression: [] },
  economy: { samples: [], alerts: [], players: [], threshold: "1000000" },
  "cheat-flags": { supported: true, total: 0, next: null, players: [], types: [], flags: [] },
  transfers: { entries: [], next: null, ledger: [], gameCounts: [] },
  characters: { players: [] }
};
/** The page reads four views at once; each test fills those it is about. */
const serve = (views: Record<string, unknown>) => vi.mocked(api).mockImplementation(async (path) => {
  const view = new URLSearchParams(String(path).split("?")[1]).get("view");
  return (view ? { ...empty, ...views }[view as keyof typeof empty] : views[String(path).split("?")[0]]) as never;
});
const queries = (view: string) => vi.mocked(api).mock.calls.map(([path]) => new URLSearchParams(String(path).split("?")[1])).filter((query) => query.get("view") === view);
const lastQuery = (view = "cheat-flags") => queries(view).at(-1)!;
/** The roster of arrivals is closed until it is asked for. */
const openArrivals = async () => { fireEvent.click(await screen.findByText("Incoming Characters")); };
const openFilters = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Filter by Severity or Character" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /More Filters/ }));
  return screen.findByRole("dialog", { name: "Filter Activity" });
};

function mockNativeDialog() {
  // jsdom does not implement the native dialog top layer.
  const prototype = HTMLDialogElement.prototype;
  for (const [name, open] of [["showModal", true], ["close", false]] as const) {
    const original = Object.getOwnPropertyDescriptor(prototype, name);
    Object.defineProperty(prototype, name, { configurable: true, value(this: HTMLDialogElement) { this.open = open; } });
    onTestFinished(() => { if (original) Object.defineProperty(prototype, name, original); else Reflect.deleteProperty(prototype, name); });
  }
}

describe("Server Activity transfers", () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it("shows game arrivals without a Console receipt after a refresh", async () => {
    serve({});
    render(<ServerActivityPanel />);
    expect(await screen.findByText("No Activity Yet")).toBeVisible();
    expect(screen.queryByText("Incoming Characters")).toBeNull();
    serve({ transfers: { ...empty.transfers, gameCounts: [
      { name: "Visitor", count: 2, detected_at: "2026-12-26T10:00:00Z" },
      { name: "Earlier", count: 1, deleted: true, current_name: "Local" }
    ] } });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await openArrivals();
    const table = await screen.findByRole("table", { name: "Game Transfer Counts" });
    expect(within(table).getByText("Visitor")).toBeVisible();
    expect(table.querySelector("time")).toHaveAttribute("datetime", "2026-12-26T10:00:00Z");
    const archived = within(table).getByText("Earlier").closest("tr")!;
    expect(within(archived).getByText("Deleted")).toBeVisible();
    expect(within(archived).getByText("Unknown")).toBeVisible();
    expect(archived).toHaveTextContent("Current Character · Local");
  });

  const roster = { ...empty.transfers, gameCounts: [
    { name: "Visitor", count: 2, arrival_status: "captured", arrival_id: "42" },
    { name: "Legacy", count: 1, deleted: true, current_name: "Another" },
    { name: "Waiting", count: 1, arrival_status: "pending" },
    { name: "Old", count: 1, arrival_status: "expired" },
    { name: "Hidden", count: 1, arrival_status: "restricted" },
    { name: "Missing", count: 1, arrival_status: "unavailable" }
  ] };
  const arrival = {
    name: "Visitor", level: 52, xp: "12345", coins: "210",
    wallet: [{ currency: "Solari Credit", balance: "9007199254740993" }],
    inventory: [
      { template: "Knife", quantity: "1", equipped: true, augments: [{ name: "Sharp", grade: 3, rolls: [50, null], review: true }] },
      { template: "Knife", quantity: "1", equipped: false, augments: [] }
    ],
    skills: ["Scout"], research: ["Forge"], truncated: []
  };
  const snapshot = {
    id: "42", count: 2, detected_at: "2026-12-26T10:00:00Z", captured_at: "2026-12-26T10:00:01Z",
    arrival, current: { ...arrival, name: "Renamed", coins: "-1", inventory: [], skills: null, research: [], truncated: ["inventory"] },
    previous_id: "21", next_id: null
  };

  it("inspects only captured arrivals and keeps unknown or partial details distinct from absent items", async () => {
    mockNativeDialog();
    serve({ transfers: roster, arrival: snapshot });
    render(<ServerActivityPanel />);
    await openArrivals();
    const open = await screen.findByRole("button", { name: "Inspect Arrival" });
    expect(screen.getByText(/New arrival snapshots are kept for 90 days/)).toBeVisible();
    for (const label of ["No Snapshot", "Capturing…", "Expired", "Restricted", "Unavailable"]) expect(screen.getByText(label)).toBeVisible();
    expect(queries("arrival")).toHaveLength(0);
    fireEvent.click(open);
    const view = within(screen.getByRole("dialog", { name: "Arrival Inspection" }));
    expect(await view.findByText("Renamed")).toBeVisible();
    expect(lastQuery("arrival").get("view")).toBe("arrival");
    expect(lastQuery("arrival").get("id")).toBe("42");
    expect(view.getAllByText(9007199254740993n.toLocaleString())).toHaveLength(2);
    expect(view.getByText("Check Amount")).toBeVisible();
    fireEvent.click(view.getByRole("tab", { name: "Inventory" }));
    expect(view.getByText("Equipped")).toBeVisible();
    expect(view.getByText("Carried")).toBeVisible();
    expect(view.getByText("Check Roll Data")).toBeVisible();
    expect(view.getByText("Unavailable")).toBeVisible();
    expect(view.getByText("The current profile is partial.")).toBeVisible();
    fireEvent.change(view.getByRole("searchbox"), { target: { value: "other" } });
    expect(view.getByText("No matching results.")).toBeVisible();
    fireEvent.change(view.getByRole("searchbox"), { target: { value: "SHARP" } });
    expect(view.getByText("Knife")).toBeVisible();
    fireEvent.click(view.getByRole("tab", { name: "Skills" }));
    expect(view.getByText("Scout")).toBeVisible();
    expect(view.getByText("Unavailable")).toBeVisible();
    fireEvent.click(view.getByRole("tab", { name: "Research" }));
    expect(view.getByText("Forge")).toBeVisible();
    expect(view.getByText("None")).toBeVisible();
    fireEvent.click(view.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["pending", "unavailable"])("keeps previous snapshots reachable when the latest capture is %s", async (status) => {
    mockNativeDialog();
    serve({ transfers: { ...empty.transfers, gameCounts: [
      { name: "Visitor", count: 3, arrival_status: status, previous_arrival_id: "42" },
      { name: "Hidden", count: 2, arrival_status: "restricted", previous_arrival_id: "43" }
    ] }, arrival: snapshot });
    render(<ServerActivityPanel />);
    await openArrivals();
    const previous = await screen.findByRole("button", { name: "Previous Arrival" });
    expect(screen.getByText(status === "pending" ? "Capturing…" : "Unavailable")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Inspect Arrival" })).toBeNull();
    fireEvent.click(previous);
    expect(await screen.findByText("Renamed")).toBeVisible();
    expect(lastQuery("arrival").get("id")).toBe("42");
  });

  it("bounds long result lists and filters beyond the first page without refetching", async () => {
    mockNativeDialog();
    const inventory = Array.from({ length: 51 }, (_, i) => ({ template: "Stack " + i, quantity: null, augments: [], equipped: null }));
    serve({ transfers: roster, arrival: { ...snapshot, arrival: { ...arrival, inventory }, current: null } });
    render(<ServerActivityPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Inspect Arrival" }));
    const view = within(screen.getByRole("dialog"));
    fireEvent.click(await view.findByRole("tab", { name: "Inventory" }));
    expect(view.queryByText("Stack 50")).toBeNull();
    fireEvent.change(view.getByRole("searchbox"), { target: { value: "stack 50" } });
    expect(view.getByText("Stack 50")).toBeVisible();
    expect(view.getByText("Unavailable")).toBeVisible();
    fireEvent.change(view.getByRole("searchbox"), { target: { value: "" } });
    fireEvent.click(view.getByRole("button", { name: "Show More" }));
    expect(view.getByText("Stack 50")).toBeVisible();
    expect(queries("arrival")).toHaveLength(1);
  });

  it("retries failed requests and switches to an older snapshot without displaying stale current data", async () => {
    mockNativeDialog();
    serve({ transfers: roster });
    render(<ServerActivityPanel />);
    await openArrivals();
    const open = await screen.findByRole("button", { name: "Inspect Arrival" });
    vi.mocked(api).mockRejectedValueOnce(new Error("Try later")).mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ ...snapshot, id: "21", previous_id: null, next_id: "42", current: null });
    fireEvent.click(open);
    const view = within(screen.getByRole("dialog"));
    expect(await view.findByRole("alert")).toHaveTextContent("Try later");
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    fireEvent.click(await view.findByRole("button", { name: "Previous Arrival" }));
    expect(await view.findByRole("button", { name: "Next Arrival" })).toBeVisible();
    expect(lastQuery("arrival").get("id")).toBe("21");
    expect(view.queryByText("Renamed")).toBeNull();
    expect(view.getByText(/Only the arrival snapshot/)).toBeVisible();
    fireEvent.click(view.getByRole("button", { name: "Close dialog" }));
    expect(vi.mocked(api).mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true);
  });

  it("puts game arrivals above the receipts on Transfers, with one inspect action per snapshot", async () => {
    mockNativeDialog();
    serve({ transfers: { ...roster, ledger: [{ name: "Visitor", kind: "Import", transferred_at: snapshot.detected_at }] }, arrival: snapshot });
    render(<ServerActivityPanel />);
    await openArrivals();
    const transfers = await screen.findByRole("tab", { name: /^Transfers/ });
    expect(await screen.findByRole("button", { name: "Inspect Arrival" })).toBeVisible();
    fireEvent.click(transfers);
    const incoming = within(screen.getByRole("region", { name: "Incoming Characters" }));
    expect(incoming.getByRole("table", { name: "Game Transfer Counts" })).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Inspect Arrival" })).toHaveLength(1);
    expect(screen.getByText("Transfer Ledger")).toBeVisible();
    expect(screen.queryByText("No Activity Yet")).toBeNull();
    expect(queries("arrival")).toHaveLength(0);
    fireEvent.click(incoming.getByRole("button", { name: "Inspect Arrival" }));
    expect(await screen.findByText("Renamed")).toBeVisible();
    expect(queries("arrival")).toHaveLength(1);
  });

  it("pages incoming characters without touching the timeline", async () => {
    const entries = [{ id: "42", recorded_at: "2026-12-26T10:00:00Z", game_build: "", player_count: 1, base_count: 0 }];
    vi.mocked(api).mockImplementation(async (path) => {
      const query = new URLSearchParams(String(path).split("?")[1]), view = query.get("view") as keyof typeof empty;
      if (view !== "transfers") return empty[view] as never;
      return { ...empty.transfers, entries, ...(query.get("gamePage") ? { gameCounts: [{ name: "Another", count: 2 }] } : { gameCounts: [{ name: "Visitor", count: 1 }], hasMoreGameCounts: true }) } as never;
    });
    render(<ServerActivityPanel />);
    await openArrivals();
    fireEvent.click(await screen.findByRole("button", { name: "Next Characters" }));
    expect(await screen.findByText("Another")).toBeVisible();
    expect(lastQuery("transfers").get("gamePage")).toBe("1");
    expect(lastQuery("transfers").has("before")).toBe(false);
    expect(within(screen.getByRole("list", { name: "Activity" })).getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Previous Characters" }));
    expect(await screen.findByText("Visitor")).toBeVisible();
  });
});

describe("Server Activity wallet alerts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("links the exact interval to its recorded transactions and groups a sole contributor", async () => {
    const from = "2026-12-12T04:03:00.123456Z";
    const to = "2026-12-12T05:03:00.123456Z";
    const player = {
      account_id: "5", name: "Chani", previous_at: from, sampled_at: to,
      previous: "10000000", credits: "16818200", delta: "6818200",
      recordedTransfer: false, admin_adjustment: null, exchange: { events: 15, value: "6750000" }
    };
    serve({
      "/api/exchange/transactions": { capabilities: { exchangeHistory: true }, rows: [], totalCount: 0, retentionDays: 0 },
      economy: { samples: [], alerts: [{ ...player, account_id: "0", soleAccountId: "5" }, player], players: [], threshold: "1000000" }
    });
    render(<ServerActivityPanel />);
    const alerts = await screen.findByRole("list", { name: "Activity" });
    expect(within(alerts).getAllByRole("listitem")).toHaveLength(1);
    expect(within(alerts).getByText("Also Server Total")).toBeVisible();
    expect(within(alerts).getByText("+6,818,200")).toBeVisible();
    expect(within(alerts).getByText("Source Unverified")).toBeVisible();
    fireEvent.click(within(alerts).getByRole("button", { name: /Chani/ }));
    const dialog = await screen.findByRole("dialog", { name: "Wallet Alert" });
    expect(within(dialog).getByText("10,000,000")).toBeVisible();
    expect(within(dialog).getByText("16,818,200")).toBeVisible();
    expect(within(dialog).getByText("6,750,000 Solari")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "View Transactions (15)" }));
    const transactions = () => new URLSearchParams(String(vi.mocked(api).mock.calls.at(-1)![0]).split("?")[1]);
    await waitFor(() => expect(transactions().get("account")).toBe("5"));
    expect(transactions().get("from")).toBe(from);
    expect(transactions().get("to")).toBe(to);
    expect(within(dialog).queryByLabelText("Transaction Period")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close Details" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps independent server changes and accounts for verified admin adjustments separately", async () => {
    const player = {
      account_id: "5", name: "Chani", previous_at: "2026-12-12T04:03:00Z", sampled_at: "2026-12-12T05:03:00Z",
      previous: "10000000", credits: "16818200", delta: "6818200",
      recordedTransfer: false, admin_adjustment: "200000", exchange: { events: 15, value: "6750000" }
    };
    serve({ economy: { samples: [], alerts: [{ ...player, account_id: "0", soleAccountId: null }, player], players: [], threshold: "1000000" } });
    render(<ServerActivityPanel />);
    const alerts = await screen.findByRole("list", { name: "Activity" });
    expect(within(alerts).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(within(alerts).getByRole("button", { name: /Chani/ }));
    const playerRow = await screen.findByRole("dialog", { name: "Wallet Alert" });
    expect(within(playerRow).getByText("Change After Admin Adjustments")).toBeVisible();
    expect(within(playerRow).getByText("+6,618,200")).toBeVisible();
    expect(within(playerRow).getByText("6,750,000 Solari")).toBeVisible();
  });

  it("offers the threshold directly only to those who may change it", async () => {
    serve({ economy: { ...empty.economy, canConfigure: true } });
    const view = render(<ServerActivityPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Wallet Alert Threshold" }));
    fireEvent.change(await screen.findByRole("spinbutton"), { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Threshold" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/server-activity/alerts", { method: "POST", body: JSON.stringify({ threshold: "5000" }) }));
    view.unmount();
    serve({});
    render(<ServerActivityPanel />);
    await screen.findByText("No Activity Yet");
    expect(screen.queryByRole("button", { name: "Wallet Alert Threshold" })).toBeNull();
  });
});

describe("Server Activity cheat flags", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    serve({ "cheat-flags": flags });
  });

  it("lists the game's cheat flags with severity and leaves game text untranslated and inert", async () => {
    const { container } = render(<ServerActivityPanel />);
    await screen.findByText("Item Duplicated on Vehicle Restore");
    expect(screen.getByText("High")).toHaveClass("sp-badge", "bad");
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByText("<b>Chani</b>").closest("[data-no-translate]")).not.toBeNull();
    const unknown = screen.getByText("FLS-GONE").closest("[role=listitem]") as HTMLElement;
    expect(within(unknown).getByText("Unknown Character")).toBeInTheDocument();
    expect(within(unknown).getByText("brand_new_flag").closest("[data-no-translate]")).not.toBeNull();
  });

  it("opens flag context in one dialog outside the table and preserves the distinct death sources", async () => {
    const death = {
      source: "game", time: "2026-12-11T17:00:00.500Z", map: "Survival_1", partitionId: "11",
      coordinates: { x: 11.25, y: -22, z: 33 }, cause: "Player", damage: "Projectile", killer: "<b>Stilgar</b>", victim: "Chani",
      playerId: "201", npcDeaths: { count: 3, partial: true }
    };
    serve({ "cheat-flags": { ...flags, flags: [
      { ...flags.flags[0], id: "5", type: "player_died", death },
      { ...flags.flags[0], id: "6", type: "player_undermeshed", death },
      { ...flags.flags[0], id: "7", type: "died_in_no_dying_map", death: { ...death, source: "combat", coordinates: null, cause: "NPC", killer: null, playerId: undefined } },
      { ...flags.flags[0], id: "8", type: "player_undermeshed" }
    ] } });
    const openCombat = vi.fn();
    const { container } = render(<ServerActivityPanel onOpenPlayerCombat={openCombat} />);
    const table = await screen.findByRole("list", { name: "Activity" });
    const deathRow = within(table).getByText("Player Died").closest<HTMLElement>("[role=listitem]")!;
    const nativeButton = within(deathRow).getByRole("button");
    expect(nativeButton).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(nativeButton);
    const detail = await screen.findByRole("dialog", { name: "Flag Details" });
    expect(detail).toHaveAttribute("aria-modal", "true");
    expect(table).not.toContainElement(detail);
    expect(deathRow).not.toHaveTextContent("Death Coordinates");
    expect(within(detail).getByText("Matched Death Record")).toBeVisible();
    expect(within(detail).getByText("Death Coordinates")).toBeVisible();
    expect(within(detail).getByText("X 11.25 · Y -22 · Z 33")).toBeVisible();
    expect(within(detail).getByText("Projectile")).toBeVisible();
    expect(within(detail).getByText("NPC Deaths (Prior 24h)").nextElementSibling).toHaveTextContent("3 recorded · Partial History");
    expect(within(detail).getByText("· <b>Stilgar</b>").closest("[data-no-translate]")).not.toBeNull();
    expect(container.querySelector("b")).toBeNull();
    fireEvent.click(within(detail).getByRole("button", { name: "View Combat History" }));
    expect(openCombat).toHaveBeenCalledOnce();
    expect(openCombat).toHaveBeenCalledWith("201", "Chani");
    expect(screen.queryByRole("dialog")).toBeNull();
    const nearby = within(table).getAllByText("Fell Under the Map")[0].closest<HTMLElement>("[role=listitem]")!;
    fireEvent.click(within(nearby).getByRole("button"));
    const nearbyDialog = await screen.findByRole("dialog", { name: "Flag Details" });
    expect(within(nearbyDialog).getByText("Nearby Death")).toBeVisible();
    expect(within(nearbyDialog).getByText("This location is from the nearby death record. The game flag has no location.")).toBeVisible();
    fireEvent.keyDown(nearbyDialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    const archived = screen.getByText("Died Where Death Is Disabled").closest<HTMLElement>("[role=listitem]")!;
    fireEvent.click(within(archived).getByRole("button"));
    const archiveDialog = await screen.findByRole("dialog", { name: "Flag Details" });
    expect(within(archiveDialog).getByText("Retained Combat History")).toBeVisible();
    expect(within(archiveDialog).getByText("Unavailable")).toBeVisible();
    expect(within(archiveDialog).queryByRole("button", { name: "View Combat History" })).toBeNull();
    const noMatch = within(table).getByText("No Matching Death Record").closest<HTMLElement>("[role=listitem]")!;
    fireEvent.click(within(noMatch).getByRole("button"));
    const plain = await screen.findByRole("dialog", { name: "Flag Details" });
    expect(within(plain).getByText("FLS-GONE", { selector: "code" })).toBeVisible();
    expect(within(plain).queryByText("Death Coordinates")).toBeNull();
    expect(within(plain).queryByRole("button", { name: "View Combat History" })).toBeNull();
  });

  it("treats severity as a minimum and narrows the flag types to match", async () => {
    render(<ServerActivityPanel />);
    await screen.findByText("Item Duplicated on Vehicle Restore");
    await openFilters();
    expect(screen.getByRole("option", { name: "Player Died (5)" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Flag Type"), { target: { value: "player_undermeshed" } });
    await waitFor(() => expect(lastQuery().get("type")).toBe("player_undermeshed"));
    await screen.findByText("Item Duplicated on Vehicle Restore");
    fireEvent.change(screen.getByLabelText("Severity"), { target: { value: "review" } });
    await waitFor(() => expect(lastQuery().get("severity")).toBe("review"));
    // A review-level type stays selected at "Review and Higher"; info types drop out.
    expect(lastQuery().get("type")).toBe("player_undermeshed");
    await screen.findByText("Item Duplicated on Vehicle Restore");
    expect(screen.queryByRole("option", { name: "Player Died (5)" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Severity"), { target: { value: "high" } });
    await waitFor(() => expect(lastQuery().get("severity")).toBe("high"));
    expect(lastQuery().get("type")).toBeNull();
  });

  it("loads older flags below the newer ones and starts again when a filter changes", async () => {
    render(<ServerActivityPanel />);
    await screen.findByText("Item Duplicated on Vehicle Restore");
    vi.mocked(api).mockImplementation(async (path) => {
      const query = new URLSearchParams(String(path).split("?")[1]), view = query.get("view") as keyof typeof empty;
      if (view !== "cheat-flags") return empty[view] as never;
      return (query.get("before") ? { ...flags, next: null, flags: [{ ...flags.flags[1], id: "1", type: "forced_respawn", event_time: "2026-12-10T17:00:00Z" }] } : flags) as never;
    });
    await openFilters();
    fireEvent.change(screen.getByLabelText("Flag Type"), { target: { value: "player_undermeshed" } });
    await waitFor(() => expect(lastQuery().get("type")).toBe("player_undermeshed"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(await screen.findByRole("button", { name: "Load Older Activity" }));
    await waitFor(() => expect(lastQuery().get("before")).toBe("2"));
    expect(lastQuery().get("type")).toBe("player_undermeshed");
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(3));
    expect(screen.getByText("Item Duplicated on Vehicle Restore")).toBeVisible();
    expect(await screen.findByText("That is everything on record.")).toBeVisible();
    await openFilters();
    fireEvent.focus(screen.getByRole("combobox", { name: "Character" }));
    fireEvent.click(screen.getByRole("option", { name: "Chani" }));
    await waitFor(() => expect(lastQuery().get("account")).toBe("5"));
    expect(lastQuery().get("before")).toBeNull();
    expect(lastQuery().get("type")).toBeNull();
    for (const view of ["sessions", "economy", "transfers"]) expect(lastQuery(view).get("account")).toBe("5");
  });

  it("searches from the character picker and applies the selected search result", async () => {
    serve({ "cheat-flags": flags, characters: { players: [{ id: "75", name: "Stilgar" }] } });
    render(<ServerActivityPanel />);
    await openFilters();
    const picker = await screen.findByRole("combobox", { name: "Character" });
    fireEvent.focus(picker);
    fireEvent.change(picker, { target: { value: "stil" } });
    fireEvent.click(await screen.findByRole("option", { name: "Stilgar" }));
    await waitFor(() => expect(lastQuery().get("account")).toBe("75"));
    expect(picker).toHaveValue("Stilgar");
  });

  it("explains when the game database has no cheat log", async () => {
    serve({ "cheat-flags": { supported: false, flags: [], types: [], total: 0, next: null, players: [] } });
    render(<ServerActivityPanel />);
    fireEvent.click(await screen.findByRole("tab", { name: /Cheat Flags/ }));
    expect(await screen.findByText("This game database has no cheat log.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Severity")).toBeNull();
  });
});

describe("Server Activity sessions and transfers", () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it("lists sessions and daily numbers, and opens a session with the character's progress", async () => {
    const session = { account_id: "5", name: "Chani", started_at: "2026-12-12T04:00:00Z", last_seen_at: "2026-12-12T05:00:00Z", ended_at: null, active_seconds: 3600, active: true };
    serve({ sessions: {
      days: [{ day: "2026-12-11", logins: 4, average_seconds: 5400, peak_online: 3 }, { day: "2026-12-12", logins: 2, average_seconds: null, peak_online: null }],
      sessions: [session, { ...session, account_id: "6", name: "Stilgar", ended_at: "2026-12-12T05:00:00Z", active: false }],
      players: [{ id: "5", name: "Chani" }], progression: []
    } });
    render(<ServerActivityPanel />);
    const list = await screen.findByRole("list", { name: "Activity" });
    expect(within(list).getByText("1h 0m")).toBeVisible();
    expect(within(list).getByText("Online")).toBeVisible();
    const days = screen.getByRole("list", { name: "Daily Sessions" });
    expect(within(days).getAllByRole("listitem").map((row) => row.textContent)).toEqual([expect.stringMatching(/12.*2— peak—$|^Today2— peak—$/), expect.stringMatching(/43 peak1h 30m$/)]);
    fireEvent.click(within(list).getByRole("button", { name: /Chani/ }));
    expect(await screen.findByText("No progress samples for this character yet.")).toBeVisible();
    expect(lastQuery("sessions").get("account")).toBe("5");
  });

  it("loads a transfer receipt only when it is opened", async () => {
    serve({
      receipt: { players: [{ character: "Chani", action: "merged", source: null, before: null, after: { wallet: [{ currency: "Solaris", balance: "153700" }], coins: "1000", augmentedItems: 0, gear: [] }, insertedItems: 86 }], bases: [], next: null },
      transfers: { entries: [{ id: "9", recorded_at: "2026-12-12T05:00:00Z", game_build: "26324834", player_count: 1, base_count: 0 }], next: null, ledger: [], gameCounts: [] }
    });
    render(<ServerActivityPanel />);
    const transfers = await screen.findByRole("list", { name: "Activity" });
    expect(queries("receipt")).toHaveLength(0);
    fireEvent.click(within(transfers).getByRole("button"));
    const receipt = await screen.findByRole("dialog", { name: "Transfer Receipt" });
    expect(await within(receipt).findByText("153,700")).toBeVisible();
    expect(within(receipt).getByText("Merged")).toBeVisible();
    expect(lastQuery("receipt").get("id")).toBe("9");
  });

  it("keeps the other records when one cannot be read", async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      const view = new URLSearchParams(String(path).split("?")[1]).get("view") as keyof typeof empty;
      if (view === "economy") throw new Error("Wallet table missing");
      return (view === "cheat-flags" ? flags : empty[view]) as never;
    });
    render(<ServerActivityPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Wallet table missing");
    expect(screen.getByText("Item Duplicated on Vehicle Restore")).toBeVisible();
  });
});

describe("Server Activity chart", () => {
  const slots = lastHours(Date.parse("2026-12-12T12:30:00Z"));
  const session = (account_id: string, from: string, to: string | null) => ({ account_id, name: account_id, started_at: from, last_seen_at: to || "2026-12-12T12:30:00Z", ended_at: to, active_seconds: 0, active: !to });

  it("counts recorded sessions at the end of each hour", () => {
    const values = onlinePerHour(slots, [session("1", "2026-12-12T10:10:00Z", null), session("2", "2026-12-12T10:20:00Z", "2026-12-12T11:30:00Z")]);
    expect(values.slice(-4)).toEqual([0, 2, 1, 1]);
    expect(onlinePerHour(slots, []).every((value) => value === null)).toBe(true);
  });

  it("leaves hours empty that the record does not reach", () => {
    const full = Array.from({ length: 100 }, (_, index) => session(String(index), "2026-12-12T11:15:00Z", null));
    expect(onlinePerHour(slots, full).slice(-3)).toEqual([null, 100, 100]);
    expect(solariPerHour(slots, [{ sampled_at: "2026-12-12T10:05:00Z", credits: "7" }, { sampled_at: "2026-12-12T12:05:00Z", credits: "9" }]).slice(-3)).toEqual([7, null, 9]);
  });
});
