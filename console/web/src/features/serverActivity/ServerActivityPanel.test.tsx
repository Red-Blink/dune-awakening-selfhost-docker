import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { api } from "../../api/client";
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

const lastQuery = () => new URLSearchParams(String(vi.mocked(api).mock.calls.at(-1)![0]).split("?")[1]);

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
  const empty = { entries: [], next: null, ledger: [], gameCounts: [], hasMoreGameCounts: false };
  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.setItem("dune-console:server-activity", "transfers");
  });

  it("shows game arrivals immediately without a Console receipt and refreshes an empty roster", async () => {
    vi.mocked(api).mockResolvedValueOnce(empty).mockResolvedValueOnce({ ...empty, gameCounts: [
      { name: "Visitor", count: 2, detected_at: "2026-12-26T10:00:00Z" },
      { name: "Earlier", count: 1, deleted: true, current_name: "Local" }
    ] });
    render(<ServerActivityPanel />);
    expect(await screen.findByText("No incoming transfers recorded yet.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Refresh Activity" }));
    const table = await screen.findByRole("table", { name: "Game Transfer Counts" });
    expect(within(table).getByText("Visitor")).toBeVisible();
    expect(within(table).getByText("2")).toBeVisible();
    expect(table.querySelector("time")).toHaveAttribute("datetime", "2026-12-26T10:00:00Z");
    const archived = within(table).getByText("Earlier").closest("tr")!;
    expect(within(archived).getByText("Deleted")).toBeVisible();
    expect(within(archived).getByText("Unknown")).toBeVisible();
    expect(archived).toHaveTextContent("Current Character · Local");
    expect(screen.queryByText(/No .*transfer/i)).toBeNull();
    expect(screen.queryByText("Console Imports")).toBeNull();
  });

  it("pages incoming characters independently from detailed imports", async () => {
    const mixed = { ...empty, entries: [{ id: "42", recorded_at: "2026-12-26T10:00:00Z", player_count: 1, base_count: 0 }], next: "42" };
    vi.mocked(api).mockResolvedValueOnce({ ...mixed, gameCounts: [{ name: "Visitor", count: 1 }], hasMoreGameCounts: true })
      .mockResolvedValueOnce({ ...mixed, gameCounts: [{ name: "Another", count: 2 }] })
      .mockResolvedValueOnce({ ...mixed, next: null });
    render(<ServerActivityPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Next Characters" }));
    expect(await screen.findByText("Another")).toBeVisible();
    expect(lastQuery().get("gamePage")).toBe("1");
    expect(lastQuery().has("before")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Older Transfers" }));
    expect(await screen.findByRole("button", { name: "Latest Transfers" })).toBeVisible();
    expect(lastQuery().get("before")).toBe("42");
    expect(lastQuery().has("gamePage")).toBe(false);
  });
});

describe("Server Activity wallet alerts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.setItem("dune-console:server-activity", "economy");
  });

  it("links the exact interval to its recorded transactions and groups a sole contributor", async () => {
    mockNativeDialog();
    const from = "2026-12-12T04:03:00.123456Z";
    const to = "2026-12-12T05:03:00.123456Z";
    const player = {
      account_id: "5", name: "Chani", previous_at: from, sampled_at: to,
      previous: "10000000", credits: "16818200", delta: "6818200",
      recordedTransfer: false, admin_adjustment: null, exchange: { events: 15, value: "6750000" }
    };
    vi.mocked(api).mockImplementation(async (path) => String(path).startsWith("/api/exchange/transactions")
      ? { capabilities: { exchangeHistory: true }, rows: [], totalCount: 0, retentionDays: 0 } as never
      : { samples: [], alerts: [{ ...player, account_id: "0", soleAccountId: "5" }, player], players: [], threshold: "1000000" } as never);
    render(<ServerActivityPanel />);
    const alerts = await screen.findByRole("table", { name: "Wallet Alerts" });
    expect(within(alerts).getAllByRole("row")).toHaveLength(2);
    expect(within(alerts).getByText("Also Server Total")).toBeVisible();
    expect(within(alerts).getByText("+6,818,200")).toBeVisible();
    expect(within(alerts).getByText("6,750,000 Solari")).toBeVisible();
    expect(within(alerts).getByText("Source Unverified")).toBeVisible();
    fireEvent.click(within(alerts).getByRole("button", { name: "View Transactions (15)" }));
    const dialog = await screen.findByRole("dialog", { name: "Exchange Activity in Interval" });
    await waitFor(() => expect(lastQuery().get("account")).toBe("5"));
    expect(lastQuery().get("from")).toBe(from);
    expect(lastQuery().get("to")).toBe(to);
    expect(within(dialog).queryByLabelText("Transaction Period")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps independent server changes and accounts for verified admin adjustments separately", async () => {
    const player = {
      account_id: "5", name: "Chani", previous_at: "2026-12-12T04:03:00Z", sampled_at: "2026-12-12T05:03:00Z",
      previous: "10000000", credits: "16818200", delta: "6818200",
      recordedTransfer: false, admin_adjustment: "200000", exchange: { events: 15, value: "6750000" }
    };
    vi.mocked(api).mockResolvedValue({
      samples: [], alerts: [{ ...player, account_id: "0", soleAccountId: null }, player], players: [], threshold: "1000000"
    });
    render(<ServerActivityPanel />);
    const alerts = await screen.findByRole("table", { name: "Wallet Alerts" });
    expect(within(alerts).getAllByRole("row")).toHaveLength(3);
    const playerRow = within(alerts).getByText("Chani").closest("tr")!;
    expect(within(playerRow).getByText("Change After Admin Adjustments")).toBeVisible();
    expect(within(playerRow).getByText("+6,618,200")).toBeVisible();
    expect(within(playerRow).getByText("6,750,000 Solari")).toBeVisible();
  });
});

describe("Server Activity cheat flags", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.setItem("dune-console:server-activity", "cheat-flags");
    vi.mocked(api).mockResolvedValue(flags);
  });

  it("lists the game's cheat flags with severity and leaves game text untranslated and inert", async () => {
    const { container } = render(<ServerActivityPanel />);
    await screen.findByText("Item Duplicated on Vehicle Restore");
    expect(lastQuery().get("view")).toBe("cheat-flags");
    expect(screen.getByText("High")).toHaveClass("activity-severity-high");
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByText("<b>Chani</b>").closest("[data-no-translate]")).not.toBeNull();
    const unknown = screen.getByText("FLS-GONE").closest("tr") as HTMLElement;
    expect(within(unknown).getByText("Unknown Character")).toBeInTheDocument();
    expect(within(unknown).getByText("brand_new_flag").closest("[data-no-translate]")).not.toBeNull();
  });

  it("opens flag context in one dialog outside the table and preserves the distinct death sources", async () => {
    mockNativeDialog();
    const death = {
      source: "game", time: "2026-12-11T17:00:00.500Z", map: "Survival_1", partitionId: "11",
      coordinates: { x: 11.25, y: -22, z: 33 }, cause: "Player", damage: "Projectile", killer: "<b>Stilgar</b>", victim: "Chani",
      playerId: "201", npcDeaths: { count: 3, partial: true }
    };
    vi.mocked(api).mockResolvedValue({ ...flags, flags: [
      { ...flags.flags[0], id: "5", type: "player_died", death },
      { ...flags.flags[0], id: "6", type: "player_undermeshed", death },
      { ...flags.flags[0], id: "7", type: "died_in_no_dying_map", death: { ...death, source: "combat", coordinates: null, cause: "NPC", killer: null, playerId: undefined } },
      { ...flags.flags[0], id: "8", type: "player_undermeshed" }
    ] });
    const openCombat = vi.fn();
    const { container } = render(<ServerActivityPanel onOpenPlayerCombat={openCombat} />);
    const table = await screen.findByRole("table", { name: "Cheat Flags" });
    const deathRow = within(table).getByRole("cell", { name: /^Player Died$/ }).closest("tr")!;
    const nativeButton = within(deathRow).getByRole("button", { name: "View Details" });
    expect(nativeButton).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(nativeButton);
    const detail = await screen.findByRole("dialog", { name: "Flag Details" });
    expect(detail).toHaveAttribute("open");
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
    const nearby = within(table).getAllByRole("cell", { name: /^Fell Under the Map$/ })[0].closest("tr")!;
    fireEvent.click(within(nearby).getByRole("button", { name: "View Details" }));
    const nearbyDialog = await screen.findByRole("dialog", { name: "Flag Details" });
    expect(within(nearbyDialog).getByText("Nearby Death")).toBeVisible();
    expect(within(nearbyDialog).getByText("This location is from the nearby death record. The game flag has no location.")).toBeVisible();
    fireEvent(nearbyDialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const archived = screen.getByText("Died Where Death Is Disabled").closest("tr")!;
    fireEvent.click(within(archived).getByRole("button", { name: "View Details" }));
    const archiveDialog = await screen.findByRole("dialog", { name: "Flag Details" });
    expect(within(archiveDialog).getByText("Retained Combat History")).toBeVisible();
    expect(within(archiveDialog).getByText("Unavailable")).toBeVisible();
    expect(within(archiveDialog).queryByRole("button", { name: "View Combat History" })).toBeNull();
    const noMatch = within(table).getByText("No Matching Death Record").closest("tr")!;
    expect(within(noMatch).queryByRole("button")).toBeNull();
  });

  it("treats severity as a minimum and narrows the flag types to match", async () => {
    render(<ServerActivityPanel />);
    await screen.findByText("Item Duplicated on Vehicle Restore");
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

  it("pages older flags and returns to the first page when a filter changes", async () => {
    render(<ServerActivityPanel />);
    await screen.findByText("Item Duplicated on Vehicle Restore");
    fireEvent.change(screen.getByLabelText("Flag Type"), { target: { value: "player_undermeshed" } });
    await waitFor(() => expect(lastQuery().get("type")).toBe("player_undermeshed"));
    fireEvent.click(await screen.findByRole("button", { name: "Older Flags" }));
    await waitFor(() => expect(lastQuery().get("before")).toBe("2"));
    await screen.findByText("Item Duplicated on Vehicle Restore");
    fireEvent.focus(screen.getByRole("combobox", { name: "Character" }));
    fireEvent.click(screen.getByRole("option", { name: "Chani" }));
    await waitFor(() => expect(lastQuery().get("account")).toBe("5"));
    expect(lastQuery().get("before")).toBeNull();
    expect(lastQuery().get("type")).toBeNull();
  });

  it("searches from the character picker and applies the selected search result", async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (String(path).includes("view=characters")) return { players: [{ id: "75", name: "Stilgar" }] } as never;
      return flags as never;
    });
    render(<ServerActivityPanel />);
    const picker = await screen.findByRole("combobox", { name: "Character" });
    fireEvent.focus(picker);
    fireEvent.change(picker, { target: { value: "stil" } });
    fireEvent.click(await screen.findByRole("option", { name: "Stilgar" }));
    await waitFor(() => expect(lastQuery().get("account")).toBe("75"));
    expect(picker).toHaveValue("Stilgar");
  });

  it("explains when the game database has no cheat log", async () => {
    vi.mocked(api).mockResolvedValue({ supported: false, flags: [], types: [], total: 0, next: null, players: [] });
    render(<ServerActivityPanel />);
    expect(await screen.findByText("This game database has no cheat log.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Severity")).toBeNull();
  });
});
