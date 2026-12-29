import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playersApi } from "../../api/players";
import { mapsApi } from "../../api/maps";
import { invalidateInstanceNames } from "../maps/instanceNames";
import { PlayersPanel } from "./PlayersPanel";
import { combatApi } from "../../api/combat";
vi.mock("../../api/combat", () => ({ combatApi: { history: vi.fn().mockResolvedValue({ supported: true, status: "recording", leaderboard: [], recentKills: [] }) } }));

vi.mock("../../api/maps", () => ({ mapsApi: { sietchDimensions: vi.fn() } }));

vi.mock("../../api/players", () => ({
  playersApi: {
    list: vi.fn(),
    listSettings: vi.fn(),
    saveListSettings: vi.fn(),
    profile: vi.fn(),
    deletedCharacters: vi.fn()
  }
}));
vi.mock("../../api/vehicles", () => ({ vehiclesApi: { deleteVehicle: vi.fn(), pendingDeletes: vi.fn().mockResolvedValue({ supported: true, total: 0, pending: [], byTarget: [] }) } }));
vi.mock("../../api/dungeons", () => ({
  dungeonsApi: {
    runs: vi.fn().mockResolvedValue({ capabilities: { dungeons: true }, totalCount: 0, totalRuns: 0, runs: [] }),
    leaderboard: vi.fn().mockResolvedValue({
      capabilities: { dungeons: true },
      entries: [{ runCount: 1, best: { completionId: 1, dungeonId: "DA_Dgn_136_Fire", difficulty: 2, durationMs: 872671, playerCount: 1, party: [{ controllerId: 84, actorId: 82, characterName: "Vixen" }] } }]
    })
  }
}));

const bannedPlayer = {
  actor_id: "82",
  character_name: "Vixen",
  last_seen: "2026-08-07T10:00:00Z",
  actual_online_status: "Online",
  online_status: "Banned",
  is_banned: true,
  map: "HaggaBasin",
  partition_id: 1,
  partitionMap: "Survival_1",
  fls_id: "254A06043E9F0B16",
  total_playtime_seconds: 3665
};

it("reports the server's online total even when the Players table is paginated", async () => {
  vi.mocked(playersApi.list).mockResolvedValue({
    rows: [bannedPlayer], totalCount: 30, totalPlayers: 30, onlineCount: 2,
    capabilities: { statusFilterApplied: true }
  });
  const onOnlineCount = vi.fn();
  render(<PlayersPanel onError={vi.fn()} onOnlineCount={onOnlineCount} renderCharacterAdmin={() => null} />);
  await waitFor(() => expect(onOnlineCount).toHaveBeenCalledWith(2, expect.any(Number)));
  onOnlineCount.mockClear();
  fireEvent.click(screen.getByRole("radio", { name: "Banned" }));
  await waitFor(() => expect(playersApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "banned" })));
  expect(onOnlineCount).not.toHaveBeenCalled();
});

it("keeps the icon tabs connected to the selected Players view and supports keyboard navigation", async () => {
  render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
  const views = await screen.findByRole("tablist", { name: "Players view" });
  // PvP appears only once its visibility setting has loaded.
  await screen.findByRole("tab", { name: "PvP" });
  const tabs = Array.from(views.querySelectorAll("button"));
  expect(tabs.map(tab => tab.textContent)).toEqual(["Active Players", "Deleted Characters", "PvP", "Dungeon Runs"]);
  for (const tab of tabs) {
    expect(tab.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
    expect(tab).toHaveAttribute("aria-controls", screen.getByRole("tabpanel").id);
  }
  tabs[0].focus();
  fireEvent.keyDown(tabs[0], { key: "End" });
  expect(tabs[3]).toHaveFocus();
  expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Active Players");
  fireEvent.keyDown(tabs[3], { key: "Home" });
  fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
  expect(tabs[1]).toHaveFocus();
  fireEvent.click(tabs[1]);
  expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Deleted Characters");
});

it('hides PvP on a confirmed PvE-only server in both Players views', async () => {
  vi.mocked(playersApi.listSettings).mockResolvedValue({
    settings: { inactiveWeeks: null }, defaults: { inactiveWeeks: null },
    limits: { inactiveWeeks: { min: 1, max: 8 } }, source: 'default', pvpVisible: false
  });
  render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
  expect(await screen.findByText('Vixen')).toBeInTheDocument();
  await waitFor(() => expect(playersApi.listSettings).toHaveBeenCalled());
  expect(screen.queryByRole('tab', { name: 'PvP' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Deleted Characters' }));
  expect(screen.queryByRole('tab', { name: 'PvP' })).not.toBeInTheDocument();
});

it('removes an open PvP view after modes change without resetting the player filter', async () => {
  vi.useFakeTimers();
  render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(screen.getByRole('tab', { name: 'PvP' }));
  vi.mocked(playersApi.listSettings).mockResolvedValue({
    settings: { inactiveWeeks: null }, defaults: { inactiveWeeks: null },
    limits: { inactiveWeeks: { min: 1, max: 8 } }, source: 'default', pvpVisible: false
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(screen.queryByRole('tab', { name: 'PvP' })).not.toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Active Players' })).toHaveAttribute("aria-selected", "true");
});

beforeEach(() => {
  vi.clearAllMocks();
  invalidateInstanceNames();
  vi.mocked(mapsApi.sietchDimensions).mockResolvedValue({ stdout: "", exitCode: 1 } as never);
  vi.mocked(playersApi.list).mockResolvedValue({
    rows: [bannedPlayer],
    totalCount: 1,
    totalPlayers: 1,
    capabilities: { statusFilterApplied: true }
  });
  vi.mocked(playersApi.listSettings).mockResolvedValue({
    settings: { inactiveWeeks: null },
    defaults: { inactiveWeeks: null },
    limits: { inactiveWeeks: { min: 1, max: 8 } },
    source: "default",
    canConfigure: true
  });
  vi.mocked(playersApi.saveListSettings).mockResolvedValue({
    settings: { inactiveWeeks: null },
    defaults: { inactiveWeeks: null },
    limits: { inactiveWeeks: { min: 1, max: 8 } },
    source: "console",
    canConfigure: true
  });
  vi.mocked(playersApi.profile).mockResolvedValue({ player: bannedPlayer });
  vi.mocked(playersApi.deletedCharacters).mockResolvedValue({
    supported: true,
    capabilities: { deletedCharacters: true },
    characters: [],
    unattributed: { bases: [], vehicles: [] },
    totals: {
      deletedCharacters: 0,
      deletedCharactersHoldingAssets: 0,
      deletedCharactersWithoutAssets: 0,
      attributedBases: 0,
      attributedVehicles: 0,
      unattributedBases: 0,
      unattributedVehicles: 0,
      orphanedBases: 0,
      orphanedVehicles: 0
    }
  });
});

it("shows the stored offline FLS ID verbatim and a dash when no ID is available", async () => {
  const offline = { ...bannedPlayer, online_status: "Offline", actual_online_status: "Offline", is_banned: false, funcom_id: "", fls_id: "00aBcDef123456" };
  vi.mocked(playersApi.list).mockResolvedValue({
    rows: [offline, { ...offline, character_name: "Other", actor_id: "83", fls_id: "", action_player_id: "42" }],
    totalCount: 2, totalPlayers: 2, capabilities: { statusFilterApplied: true }
  });
  render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
  expect(await screen.findByText(offline.fls_id)).toBeVisible();
  const other = screen.getByText("Other").closest("tr");
  expect(other?.querySelector('[data-column="fls_id"]')?.textContent).toBe("—");
});

it("opens PvP inside Players without continuing the hidden roster poll", async () => {
  vi.mocked(combatApi.history).mockResolvedValue({ supported: true, status: "recording", reason: "", selfOnly: false, recordingStartedAt: null, recordedSince: null, lastCapturedAt: null, leaderboard: [], recentKills: [] });
  render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
  await screen.findByText("Vixen");
  fireEvent.click(screen.getByRole("tab", { name: "PvP" }));
  expect(await screen.findByText("No PvP kills have been recorded yet.")).toBeVisible();
  expect(screen.queryByText("Vixen")).toBeNull();
  expect(combatApi.history).toHaveBeenCalledWith(undefined, { leaderboardLimit: 10, killsLimit: 10 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PlayersPanel profile loading", () => {
  it("reports a failed profile load and never shows the previous player's profile", async () => {
    const onError = vi.fn();
    const other = { ...bannedPlayer, actor_id: "90", character_name: "Other" };
    vi.mocked(playersApi.list).mockResolvedValue({ rows: [bannedPlayer, other], totalCount: 2, totalPlayers: 2, capabilities: { statusFilterApplied: true } });
    vi.mocked(playersApi.profile).mockResolvedValueOnce({ player: bannedPlayer }).mockRejectedValueOnce(new Error("db down"));
    const seen: Array<{ id: string; detail: unknown }> = [];
    render(<PlayersPanel onError={onError} renderCharacterAdmin={(props) => { seen.push({ id: props.dbPlayerId, detail: props.detail }); return <button onClick={props.onClose}>Back to Players</button>; }} />);

    fireEvent.click(await screen.findByText("Vixen"));
    await waitFor(() => expect(seen.some((entry) => entry.id === "82" && entry.detail)).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Back to Players" }));
    fireEvent.click(await screen.findByText("Other"));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining("db down")));
    expect(seen.filter((entry) => entry.id === "90").every((entry) => entry.detail === null)).toBe(true);
  });
});

describe("PlayersPanel persistent bans", () => {
  it("shows inactive players by default", async () => {
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);

    await waitFor(() => expect(playersApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ recentOnly: false })));
    expect(screen.getByLabelText("Hide Inactive Players After")).toHaveValue("never");
    expect(screen.getByRole("option", { name: "3 Weeks" })).toHaveValue("3");
  });

  it("applies a new inactive-player threshold immediately", async () => {
    vi.mocked(playersApi.saveListSettings).mockResolvedValueOnce({
      settings: { inactiveWeeks: 4 },
      defaults: { inactiveWeeks: null },
      limits: { inactiveWeeks: { min: 1, max: 8 } },
      source: "console",
      canConfigure: true
    });
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);

    const filter = await screen.findByLabelText("Hide Inactive Players After");
    await waitFor(() => expect(filter).toBeEnabled());
    fireEvent.change(filter, { target: { value: "4" } });
    await waitFor(() => expect(playersApi.saveListSettings).toHaveBeenCalledWith(4));
    await waitFor(() => expect(playersApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 0, recentOnly: true })));
    expect(screen.getByLabelText("Hide Inactive Players After")).toHaveValue("4");
  });

  it("refreshes the player list when changing between inactive thresholds", async () => {
    vi.mocked(playersApi.listSettings).mockResolvedValueOnce({
      settings: { inactiveWeeks: 4 },
      defaults: { inactiveWeeks: null },
      limits: { inactiveWeeks: { min: 1, max: 8 } },
      source: "console",
      canConfigure: true
    });
    vi.mocked(playersApi.saveListSettings).mockResolvedValueOnce({
      settings: { inactiveWeeks: 8 },
      defaults: { inactiveWeeks: null },
      limits: { inactiveWeeks: { min: 1, max: 8 } },
      source: "console",
      canConfigure: true
    });
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);

    const filter = await screen.findByLabelText("Hide Inactive Players After");
    await waitFor(() => expect(filter).toHaveValue("4"));
    await waitFor(() => expect(filter).toBeEnabled());
    await waitFor(() => expect(playersApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ recentOnly: true })));
    vi.mocked(playersApi.list).mockClear();

    fireEvent.change(filter, { target: { value: "8" } });

    await waitFor(() => expect(playersApi.saveListSettings).toHaveBeenCalledWith(8));
    await waitFor(() => expect(playersApi.list).toHaveBeenCalledWith(expect.objectContaining({ page: 0, recentOnly: true })));
    expect(filter).toHaveValue("8");
  });

  it("shows the configured Sietch name next to the player's game map", async () => {
    vi.mocked(mapsApi.sietchDimensions).mockImplementation((_map?: string, wantIds?: boolean) => Promise.resolve({
      stdout: wantIds
        ? "1\n"
        : ["DIMENSION  DISPLAY NAME                     PASSWORD", "0          Sietch New                       (unset)"].join("\n"),
      exitCode: 0
    }) as never);

    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);

    expect(await screen.findByText("HaggaBasin (Sietch New)")).toBeInTheDocument();
    expect(vi.mocked(mapsApi.sietchDimensions).mock.calls.map((call) => call[0])).toEqual(["Survival_1", "Survival_1"]);
  });

  it("replaces the roster with the player dossier and returns to it", async () => {
    render(<PlayersPanel
      onError={vi.fn()}
      renderCharacterAdmin={({ onClose }) => <button onClick={onClose}>Close player detail</button>}
    />);

    expect(await screen.findByRole("region", { name: "Scrollable data table" })).toBeInTheDocument();

    fireEvent.click(screen.getByText("Vixen"));
    await waitFor(() => expect(screen.getByTestId("players-dossier")).toBeInTheDocument());
    expect(screen.queryByRole("region", { name: "Scrollable data table" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Status" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close player detail" }));
    expect(await screen.findByRole("region", { name: "Scrollable data table" })).toBeInTheDocument();
    expect(screen.queryByTestId("players-dossier")).not.toBeInTheDocument();
  });

  it("renders banned status and requests the banned filter", async () => {
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);

    expect(await screen.findByText("Banned", { selector: ".player-status-cell span" })).toBeInTheDocument();
    expect(screen.getByText("Currently Active")).toBeInTheDocument();
    expect(screen.getByText("1h 1m")).toBeInTheDocument();
    const headers = screen.getAllByRole("columnheader").map((header) => header.textContent?.replace(/[↑↓]/g, "").trim());
    expect(headers.indexOf("Total Playtime")).toBe(headers.indexOf("Last Online") + 1);
    fireEvent.click(screen.getByRole("radio", { name: "Banned" }));

    await waitFor(() => expect(playersApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "banned" })));
  });

  it("automatically refreshes an open player profile", async () => {
    vi.useFakeTimers();
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={({ detail }) => <div data-testid="open-player-map">{String((detail?.player as Record<string, unknown> | undefined)?.map || "Loading")}</div>} />);
    await act(async () => { await Promise.resolve(); });

    fireEvent.click(screen.getByText("Vixen"));
    await act(async () => { await Promise.resolve(); });
    expect(playersApi.profile).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("open-player-map")).toHaveTextContent("HaggaBasin");

    vi.mocked(playersApi.profile).mockResolvedValue({ player: { ...bannedPlayer, map: "DeepDesert_1" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

    expect(playersApi.profile).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("open-player-map")).toHaveTextContent("DeepDesert_1");
  });
});

describe("PlayersPanel view mode", () => {
  it("swaps the players list for the deleted-characters view", async () => {
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
    expect(await screen.findByText("Vixen")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Deleted Characters" }));

    await waitFor(() => expect(screen.getByText("Unattributed Orphans")).toBeInTheDocument());
    // The players table, its filter and its search are gone, not merely hidden.
    expect(screen.queryByText("Vixen")).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Status" })).not.toBeInTheDocument();
    expect(playersApi.deletedCharacters).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: "Active Players" }));
    expect(await screen.findByText("Vixen")).toBeInTheDocument();
  });

  it("stops polling the players list while the deleted view is open", async () => {
    vi.useFakeTimers();
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
    await act(async () => { await Promise.resolve(); });

    const callsBefore = vi.mocked(playersApi.list).mock.calls.length;
    fireEvent.click(screen.getByRole("tab", { name: "Deleted Characters" }));
    await act(async () => { await Promise.resolve(); });

    // Three full refresh intervals with nobody looking at the players list.
    for (let tick = 0; tick < 3; tick += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    }
    expect(vi.mocked(playersApi.list).mock.calls.length).toBe(callsBefore);
  });

  it("closes an open player detail when leaving the players list", async () => {
    render(<PlayersPanel
      onError={vi.fn()}
      renderCharacterAdmin={() => <div data-testid="player-detail">Detail</div>}
    />);
    expect(await screen.findByText("Vixen")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Vixen"));
    await waitFor(() => expect(screen.getByTestId("player-detail")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("tab", { name: "Deleted Characters" }));
    await waitFor(() => expect(screen.queryByTestId("player-detail")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("tab", { name: "Active Players" }));
    expect(await screen.findByText("Vixen")).toBeInTheDocument();
    expect(screen.queryByTestId("player-detail")).not.toBeInTheDocument();
  });
});

describe("PlayersPanel Dungeon Runs view", () => {
  it("opens a party member in Active Players and scrolls to them once their profile has loaded", async () => {
    const scrolled: string[] = [];
    // jsdom has no scrollIntoView; define one that records its target.
    const originalScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.className); };
    const frameSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { callback(0); return 1; });
    let resolveProfile: (value: unknown) => void = () => {};
    vi.mocked(playersApi.profile).mockImplementation(() => new Promise((resolve) => { resolveProfile = resolve; }) as never);
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
    await screen.findByText("Vixen");
    fireEvent.click(screen.getByRole("tab", { name: "Dungeon Runs" }));
    fireEvent.click(await screen.findByRole("button", { name: "Vixen" }));
    expect(screen.getByRole("tab", { name: "Active Players" })).toHaveAttribute("aria-selected", "true");
    expect(playersApi.profile).toHaveBeenCalledWith("82");
    const beforeProfile = scrolled.length;
    await act(async () => { resolveProfile({ player: bannedPlayer }); });
    await waitFor(() => expect(scrolled.length).toBeGreaterThan(beforeProfile));
    expect(scrolled.slice(beforeProfile)).toContain("players-detail-anchor");
    Element.prototype.scrollIntoView = originalScroll;
    frameSpy.mockRestore();
  });
});

it("opens the exact player and selects Combat from a flag even when the roster omits that player", async () => {
  const onCombatFocusHandled = vi.fn();
  vi.mocked(playersApi.profile).mockResolvedValue({ player: { character_name: "Chani", player_controller_id: "251" } } as never);
  render(<PlayersPanel onError={vi.fn()} combatFocus={{ playerId: "151", playerName: "Chani" }}
    onCombatFocusHandled={onCombatFocusHandled}
    renderCharacterAdmin={({ detail, initialTab, dbPlayerId }) => detail ? <span>{dbPlayerId} {initialTab}</span> : null} />);
  expect(await screen.findByText("151 Combat")).toBeVisible();
  expect(playersApi.profile).toHaveBeenCalledWith("151");
  expect(onCombatFocusHandled).toHaveBeenCalledOnce();
});

describe("PlayersPanel online count", () => {
  it("shows the online total the roster response reports", async () => {
    vi.mocked(playersApi.list).mockResolvedValue({ rows: [bannedPlayer], totalCount: 120, totalPlayers: 120, onlineCount: 30, capabilities: { statusFilterApplied: true } });
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
    expect(await screen.findByText("30 Online")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Online" }).closest("label")).toHaveTextContent("Online 30");
  });

  it("keeps the online count live from the console while Offline is selected", async () => {
    vi.mocked(playersApi.list).mockResolvedValue({ rows: [bannedPlayer], totalCount: 120, totalPlayers: 120, onlineCount: 4, capabilities: { statusFilterApplied: true } });
    const { rerender } = render(<PlayersPanel onError={vi.fn()} onlineCount={4} renderCharacterAdmin={() => null} />);
    expect(await screen.findByText("4 Online")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Offline" }));
    await waitFor(() => expect(playersApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "offline" })));
    rerender(<PlayersPanel onError={vi.fn()} onlineCount={14} renderCharacterAdmin={() => null} />);
    expect(screen.getByText("14 Online")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Online" }).closest("label")).toHaveTextContent("Online 14");
  });

  it("shows the counts of the filters themselves, not totals minus online", async () => {
    // 10 players: 2 online, 7 offline, 1 banned.
    vi.mocked(playersApi.list).mockResolvedValue({ rows: [bannedPlayer], totalCount: 10, totalPlayers: 10, onlineCount: 2, statusCounts: { all: 10, online: 2, offline: 7, banned: 1 }, capabilities: { statusFilterApplied: true } });
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
    await screen.findByText("2 Online");
    for (const [name, text] of [["All Players", "All Players 10"], ["Online", "Online 2"], ["Offline", "Offline 7"], ["Banned", "Banned 1"]]) {
      expect(screen.getByRole("radio", { name }).closest("label")).toHaveTextContent(new RegExp(`^${text}$`));
    }
  });

  it("returns keyboard focus to the player whose dossier was closed", async () => {
    vi.mocked(playersApi.list).mockResolvedValue({ rows: [{ ...bannedPlayer, actor_id: "1", character_name: "First" }, bannedPlayer], totalCount: 2, totalPlayers: 2, capabilities: { statusFilterApplied: true } });
    vi.mocked(playersApi.profile).mockResolvedValue({ player: bannedPlayer });
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={({ onClose }) => <button onClick={onClose}>Back</button>} />);
    fireEvent.click(await screen.findByText("Vixen"));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(document.activeElement).toHaveTextContent("Vixen"));
  });

  it("says that a search has no match instead of that there are no players", async () => {
    vi.mocked(playersApi.list).mockResolvedValue({ rows: [], totalCount: 0, totalPlayers: 5, capabilities: { statusFilterApplied: true } });
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
    fireEvent.change(screen.getByPlaceholderText(/Search Character/), { target: { value: "zzz" } });
    expect(await screen.findByText("No players match this search.")).toBeInTheDocument();
  });

  it("leaves out counts the server does not send", async () => {
    vi.mocked(playersApi.list).mockResolvedValue({ rows: [bannedPlayer], totalCount: 10, totalPlayers: 10, onlineCount: 2, capabilities: { statusFilterApplied: true } });
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
    await screen.findByText("2 Online");
    expect(screen.getByRole("radio", { name: "Offline" }).closest("label")).toHaveTextContent(/^Offline$/);
  });

  it("shows no online count when the database cannot filter by status", async () => {
    vi.mocked(playersApi.list).mockResolvedValue({ rows: [bannedPlayer], totalCount: 30, totalPlayers: 30, onlineCount: 3, capabilities: { statusFilterApplied: false } });
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => null} />);
    await screen.findByText("Vixen");
    expect(screen.queryByText(/Online$/, { selector: ".players-online-pill" })).not.toBeInTheDocument();
  });

  it("stops polling the hidden roster while a dossier is open", async () => {
    vi.mocked(playersApi.list).mockResolvedValue({ rows: [bannedPlayer], totalCount: 1, totalPlayers: 1, capabilities: { statusFilterApplied: true } });
    vi.mocked(playersApi.profile).mockResolvedValue({ player: bannedPlayer });
    render(<PlayersPanel onError={vi.fn()} renderCharacterAdmin={() => <div data-testid="player-detail" />} />);
    fireEvent.click(await screen.findByText("Vixen"));
    await screen.findByTestId("player-detail");
    const calls = vi.mocked(playersApi.list).mock.calls.length;
    vi.useFakeTimers();
    await act(async () => { vi.advanceTimersByTime(25_000); });
    expect(vi.mocked(playersApi.list).mock.calls.length).toBe(calls);
    vi.useRealTimers();
  });
});
