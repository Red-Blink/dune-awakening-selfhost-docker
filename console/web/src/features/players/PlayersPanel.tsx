import { downloadCsv } from "../../lib/csv";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowLeft, ArrowUp, Ban, Check, Copy, Download, EllipsisVertical, Eye, Gift, LogOut, Megaphone, MessageCircle, RefreshCw, Search, ShieldCheck, Swords, Timer, UserRoundX, Users, UsersRound, X } from "lucide-react";
import { guildsApi } from "../../api/guilds";
import { playersApi, type PlayerRosterDetails, type PlayerStatusCounts } from "../../api/players";
import type { SortDirection } from "../../components/common/DataTable";
import type { GiveConfirm } from "../../components/common/itemGiveRules";
import { formatAbsoluteDateTime, formatCell, formatRelativeAge, errorText } from "../../lib/display";
import { Actions, Avatar, Empty, Expand, MenuButton, PageHead, PulseButton, RowActions, SearchExpand, Segments, openable, toast, useContextMenu, type MenuItem, type SegmentItem } from "../../spatial";
import { cachedInstanceNames, resolveInstanceNames } from "../maps/instanceNames";
import { friendlyMapName } from "../maps/mapNames";
import { CombatPanel } from "./CombatPanel";
import { DeletedCharacterAssets } from "./DeletedCharacterAssets";
import { DungeonRunsPanel } from "./DungeonRunsPanel";
import { GiveDialog, MessageDialog } from "./GiveDialog";
import { forEachTarget, playerTarget, settleTask, targetNames, type PlayerTarget } from "./playerTargets";
import { useFloatingFrame } from "../../skins/frame";
import "./players.css";
export type CharacterAdminRenderProps = {
  detail: Record<string, unknown> | null;
  fallback: Record<string, unknown>;
  dbPlayerId: string;
  actionPlayerId: string;
  playerName: string;
  initialTab?: "Combat";
  onRefresh: () => void;
  onClose: () => void;
  onGive?: () => void;
  onMessage?: () => void;
};

type PlayersPanelProps = {
  onError: (text: string) => void;
  renderCharacterAdmin: (props: CharacterAdminRenderProps) => ReactNode;
  onOnlineCount?: (count: number, requestedAt: number) => void;
  // The console's live online count (its own poll plus this panel's reports).
  onlineCount?: number;
  onOpenBase?: (baseId: string) => void;
  combatFocus?: { playerId: string; playerName: string } | null;
  onCombatFocusHandled?: () => void;
  confirmAction?: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;
};

type PlayerStatusFilter = "all" | "online" | "offline" | "banned";

// A sub-view, not a status filter. Deleted characters have no live pawn, so
// they cannot be rows in the players table -- selecting one there opens
// CharacterAdminUI, which assumes an inventory, skills, a position to teleport
// and so on. The whole body swaps instead.
type PlayersViewMode = "active" | "deleted" | "pvp" | "dungeons";

const PLAYERS_VIEW_MODES = [
  { id: "active", label: "Roster", icon: UsersRound },
  { id: "pvp", label: "PvP", icon: Swords },
  { id: "dungeons", label: "Dungeon Runs", icon: Timer },
  { id: "deleted", label: "Deleted", icon: UserRoundX }
] satisfies SegmentItem<PlayersViewMode>[];

const PLAYERS_AUTO_REFRESH_MS = 10_000;
const PLAYERS_SEARCH_DEBOUNCE_MS = 350;

const PLAYER_STATUS_OPTIONS: { id: PlayerStatusFilter; label: string }[] = [{ id: "all", label: "All" }, { id: "online", label: "Online" }, { id: "offline", label: "Offline" }, { id: "banned", label: "Banned" }];
const PLAYERS_PAGE_SIZES = [25, 50, 100, 200] as const;
const PLAYERS_DEFAULT_PAGE_SIZE = 50;
const INACTIVE_PLAYER_WEEK_OPTIONS = [[1, "1 Week"], [2, "2 Weeks"], [3, "3 Weeks"], [4, "1 Month"], [8, "2 Months"]] as const;
const FLOATING_ROSTER_COLUMNS = { "--sp-cols": "34px minmax(0, 1.7fr) 56px minmax(0, 1fr) minmax(64px, 110px) minmax(76px, 90px) 86px" } as CSSProperties;
const ROSTER_COLUMNS = { "--sp-cols": "2rem minmax(0, 1.7fr) 3.5rem minmax(0, 1fr) minmax(0, .8fr) 6rem 24rem" } as CSSProperties;

const rowId = (row: Record<string, unknown>) => String(row.actor_id || row.player_pawn_id || row.id || "");

type PlayersLoadParams = { q: string; page: number; pageSize: number; status: PlayerStatusFilter; sortColumn: string; sortDirection: SortDirection; recentOnly: boolean; actorIds?: string[] };

export function PlayersPanel({ onError, renderCharacterAdmin, onOpenBase, confirmAction, onOnlineCount, onlineCount, combatFocus, onCombatFocusHandled }: PlayersPanelProps) {
  const [viewMode, setViewMode] = useState<PlayersViewMode>("active");
  const [pvpVisible, setPvpVisible] = useState(false);
  const viewModes = PLAYERS_VIEW_MODES.filter(mode => mode.id !== 'pvp' || pvpVisible);
  const [q, setQ] = useState("");
  const [submittedQ, setSubmittedQ] = useState("");
  const [playerFilter, setPlayerFilter] = useState<PlayerStatusFilter>("all");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<number>(PLAYERS_DEFAULT_PAGE_SIZE);
  // Online first, then the most recently seen (the server ranks presence above the stored time).
  const [sortColumn, setSortColumn] = useState("last_seen");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [instanceNames, setInstanceNames] = useState<Map<string, string>>(new Map());
  const [totalCount, setTotalCount] = useState(0);
  const [totalPlayers, setTotalPlayers] = useState(0);
  // Online count for the header and the status filter, taken from the roster's own response.
  const [onlineTotal, setOnlineTotal] = useState<number | null>(null);
  const [statusCounts, setStatusCounts] = useState<PlayerStatusCounts | null>(null);
  const [statusFilterSupported, setStatusFilterSupported] = useState(true);
  const [showInactive, setShowInactive] = useState(true);
  const [inactiveWeeks, setInactiveWeeks] = useState<number | null>(null);
  const [canConfigureVisibility, setCanConfigureVisibility] = useState(false);
  const [visibilitySaving, setVisibilitySaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [details, setDetails] = useState<Record<string, PlayerRosterDetails>>({});
  const [guilds, setGuilds] = useState<{ id: string; name: string; actorIds: string[] }[]>([]);
  const [guildId, setGuildId] = useState("");
  const [picked, setPicked] = useState<Map<string, PlayerTarget>>(new Map());
  const [dialog, setDialog] = useState<{ kind: "give" | "message"; players: PlayerTarget[] } | null>(null);
  const [kicking, setKicking] = useState(false);
  const rowMenu = useContextMenu();
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const [initialTab, setInitialTab] = useState<"Combat">();
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const requestIdRef = useRef(0);
  const profileRequestIdRef = useRef(0);
  const selectedPlayerIdRef = useRef("");
  const returnFocusIdRef = useRef("");
  const rosterRef = useRef<HTMLElement>(null);
  const backToPlayers = useRef<HTMLButtonElement>(null);
  const floating = useFloatingFrame();
  // The pressed row. In the floating frame the dossier grows out of it.
  const [origin, setOrigin] = useState<HTMLElement | null>(null);
  // The roster is hidden while another view or a player's dossier is open.
  const rosterVisible = viewMode === "active" && !selected;
  const playerDetailRef = useRef<HTMLDivElement>(null);
  const skipNextSearchReset = useRef(true);

  useEffect(() => {
    if (skipNextSearchReset.current) {
      skipNextSearchReset.current = false;
      return;
    }
    setPage(0);
  }, [submittedQ, playerFilter, showInactive, guildId]);

  useEffect(() => {
    let cancelled = false;
    const refresh = (initial: boolean) => { void playersApi.listSettings().then((result) => {
      if (cancelled) return;
      const visible = result.pvpVisible !== false;
      setPvpVisible(visible);
      if (!visible) setViewMode(current => current === 'pvp' ? 'active' : current);
      if (!initial) return;
      const weeks = result.settings?.inactiveWeeks === null ? null : Number(result.settings?.inactiveWeeks);
      setInactiveWeeks(weeks);
      setShowInactive(weeks === null);
      setCanConfigureVisibility(result.canConfigure === true);
    }).catch((error) => {
      if (!cancelled) { setPvpVisible(true); onError(errorText(error)); }
    }); };
    refresh(true);
    const interval = window.setInterval(() => refresh(false), 60_000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [onError]);

  // The guilds with their members, for the guild filter. Sessions that may not read guilds keep the roster without it.
  useEffect(() => {
    let current = true;
    guildsApi.directory().then(({ guilds: list = [], players = [] }) => {
      if (current) setGuilds(list.map((guild) => ({ id: guild.id, name: guild.name, actorIds: players.filter((player) => player.guildId === guild.id).map((player) => player.actorId) })));
    }).catch(() => undefined);
    return () => { current = false; };
  }, []);
  const guildMembers = guildId ? guilds.find(({ id }) => id === guildId)?.actorIds : undefined;
  const guildKey = guildMembers?.join(",");

  function submitSearch() {
    setSubmittedQ(q);
  }

  // Search as the admin types; Enter still searches at once.
  useEffect(() => {
    if (q === submittedQ) return undefined;
    const timeoutId = window.setTimeout(() => setSubmittedQ(q), PLAYERS_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timeoutId);
  }, [q, submittedQ]);

  function handleClearSearch() {
    setQ("");
    setSubmittedQ("");
  }

  const load = useCallback(async (params: PlayersLoadParams, options: { silent?: boolean } = {}) => {
    const requestId = ++requestIdRef.current;
    const requestedAt = performance.now();
    if (!options.silent) onError("");
    try {
      const result = await playersApi.list(params);
      if (requestIdRef.current !== requestId) return true;
      const nextRows = result.rows || [];
      const nextTotalCount = result.totalCount || 0;
      const lastPage = Math.max(0, Math.ceil(nextTotalCount / params.pageSize) - 1);
      const nextStatusFilterSupported = result.capabilities?.statusFilterApplied !== false;
      if (nextStatusFilterSupported && !params.q && !params.actorIds && (params.status === "all" || params.status === "online")) {
        const count = result.onlineCount ?? result.statusCounts?.online ?? (params.status === "online" ? nextTotalCount : undefined);
        if (count !== undefined) {
          onOnlineCount?.(count, requestedAt);
          setOnlineTotal(count);
        }
      }
      // A database without status filtering cannot count who is online.
      if (!nextStatusFilterSupported) setOnlineTotal(null);
      setStatusCounts(nextStatusFilterSupported ? result.statusCounts ?? null : null);
      setStatusFilterSupported(nextStatusFilterSupported);
      setTotalCount(nextTotalCount);
      setTotalPlayers(result.totalPlayers || 0);
      if (!nextStatusFilterSupported && params.status !== "all") {
        setPlayerFilter("all");
        return true;
      }
      if (params.page > lastPage) {
        setPage(lastPage);
        return true;
      }
      setRows(nextRows);
      setReady(true);
      setSelected((current) => {
        if (!current) return current;
        const currentId = String(current.actor_id || current.player_pawn_id || current.id || "");
        return nextRows.find((row) => String(row.actor_id || row.player_pawn_id || row.id || "") === currentId) || current;
      });
    } catch (error) {
      if (requestIdRef.current === requestId && !options.silent) onError(errorText(error));
      return false;
    }
    return true;
  }, [onError, onOnlineCount]);

  useEffect(() => {
    // The other views have their own fetches, and an open dossier hides the list.
    // Without this guard the players poll keeps running underneath them, hitting
    // /api/players every 10s for a list nobody is looking at.
    if (!rosterVisible) return;
    let cancelled = false;
    let timeoutId: number | undefined;
    const params = { q: submittedQ, page, pageSize, status: playerFilter, sortColumn, sortDirection, recentOnly: !showInactive, ...(guildKey === undefined ? {} : { actorIds: guildKey.split(",") }) };

    const scheduleNext = () => {
      if (cancelled) return;
      window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(() => { void tick(); }, PLAYERS_AUTO_REFRESH_MS);
    };

    const tick = async () => {
      if (document.visibilityState !== "hidden") await load(params, { silent: true });
      scheduleNext();
    };

    void load(params).then(scheduleNext);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void load(params, { silent: true }).then(scheduleNext);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      requestIdRef.current++;
      window.clearTimeout(timeoutId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [rosterVisible, submittedQ, page, pageSize, playerFilter, sortColumn, sortDirection, showInactive, guildKey, load]);

  async function changeInactiveFilter(weeks: number | null) {
    if (weeks === inactiveWeeks) return;
    if (!canConfigureVisibility) {
      onError("You do not have permission to change the inactive-player filter.");
      return;
    }
    const previousWeeks = inactiveWeeks;
    const previousShowInactive = showInactive;
    setInactiveWeeks(weeks);
    setShowInactive(weeks === null);
    setVisibilitySaving(true);
    onError("");
    try {
      const result = await playersApi.saveListSettings(weeks);
      const savedWeeks = result.settings.inactiveWeeks;
      setInactiveWeeks(savedWeeks);
      setShowInactive(savedWeeks === null);
      setPage(0);
      await load({
        q: submittedQ,
        page: 0,
        pageSize,
        status: playerFilter,
        sortColumn,
        sortDirection,
        recentOnly: savedWeeks !== null,
        ...(guildMembers ? { actorIds: guildMembers } : {})
      });
    } catch (error) {
      setInactiveWeeks(previousWeeks);
      setShowInactive(previousShowInactive);
      onError(errorText(error));
    } finally {
      setVisibilitySaving(false);
    }
  }

  // Level, guild and Solari come separately, so the shared player list stays light.
  const detailIds = rows.map(rowId).filter(Boolean).join(",");
  useEffect(() => {
    if (!rosterVisible || !detailIds) return undefined;
    let current = true;
    const read = () => { if (!document.hidden) playersApi.rosterDetails(detailIds.split(",")).then(({ players }) => { if (current) setDetails((known) => ({ ...known, ...players })); }).catch(() => undefined); };
    read();
    const timer = window.setInterval(read, 60_000);
    return () => { current = false; window.clearInterval(timer); };
  }, [rosterVisible, detailIds]);

  const partitionMapsKey = [...new Set(rows
    .map((row) => String(row.partitionMap || "").trim())
    .filter(Boolean))].sort().join(",");
  useEffect(() => {
    const maps = partitionMapsKey ? partitionMapsKey.split(",") : [];
    if (!maps.length) return undefined;
    const cached = cachedInstanceNames(maps);
    if (cached) {
      setInstanceNames(cached);
      return undefined;
    }
    let cancelled = false;
    void resolveInstanceNames(maps).then((resolved) => {
      if (!cancelled && resolved) setInstanceNames(resolved);
    });
    return () => { cancelled = true; };
  }, [partitionMapsKey]);

  const open = useCallback(async (row: Record<string, unknown>) => {
    const id = String(row.actor_id || row.player_pawn_id || row.id || "");
    const requestId = ++profileRequestIdRef.current;
    // Never show the previously selected player's profile under a new selection.
    if (selectedPlayerIdRef.current !== id) setDetail(null);
    selectedPlayerIdRef.current = id;
    setSelected(row);
    try {
      const nextDetail = await playersApi.profile(id);
      if (profileRequestIdRef.current === requestId && selectedPlayerIdRef.current === id) setDetail(nextDetail);
    } catch (error) {
      if (profileRequestIdRef.current === requestId) setDetail(null);
      if (profileRequestIdRef.current === requestId) onError(`Could not load this player's profile: ${errorText(error)}`);
    }
  }, [onError]);

  const dbPlayerId = selected ? String(selected.actor_id || selected.player_pawn_id || selected.id || "") : "";
  const profile = detail?.player as Record<string, unknown> | undefined;
  const playerIdentity = initialTab === "Combat" ? profile ?? selected : selected;
  const actionPlayerId = playerIdentity ? String(playerIdentity.action_player_id || playerIdentity.funcom_id || playerIdentity.fls_id || playerIdentity.account_id || "") : "";

  useEffect(() => {
    if (!dbPlayerId) return undefined;
    backToPlayers.current?.focus({ preventScroll: true });
    const frame = window.requestAnimationFrame(() => {
      playerDetailRef.current?.scrollIntoView?.({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [dbPlayerId]);

  // List and profile loads can move the detail after a cross-panel navigation.
  const scrollToDetailAfterLoadRef = useRef(false);
  useEffect(() => {
    if (!combatFocus) return;
    scrollToDetailAfterLoadRef.current = true;
    setViewMode("active");
    setInitialTab("Combat");
    void open({ actor_id: combatFocus.playerId, character_name: combatFocus.playerName });
    onCombatFocusHandled?.();
  }, [combatFocus, onCombatFocusHandled, open]);
  useEffect(() => {
    if (!scrollToDetailAfterLoadRef.current || !detail || rows.length === 0) return undefined;
    scrollToDetailAfterLoadRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      playerDetailRef.current?.scrollIntoView?.({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [detail, rows]);

  useEffect(() => {
    if (!dbPlayerId) return undefined;
    let cancelled = false;
    let timeoutId: number | undefined;

    const scheduleNext = () => {
      if (cancelled) return;
      window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(() => { void tick(); }, PLAYERS_AUTO_REFRESH_MS);
    };
    const tick = async () => {
      if (document.visibilityState !== "hidden") {
        const requestId = ++profileRequestIdRef.current;
        try {
          const nextDetail = await playersApi.profile(dbPlayerId);
          if (!cancelled && profileRequestIdRef.current === requestId && selectedPlayerIdRef.current === dbPlayerId) setDetail(nextDetail);
        } catch {
          // Keep the last known profile during a transient database or startup interruption.
        }
      }
      scheduleNext();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void tick();
    };

    scheduleNext();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [dbPlayerId]);
  // Closing a dossier removes the focused back button, so keyboard users
  // continue at the player they came from.
  useEffect(() => {
    if (!rosterVisible || !returnFocusIdRef.current) return;
    const row = rosterRef.current?.querySelector<HTMLElement>(`[data-player="${CSS.escape(returnFocusIdRef.current)}"]`);
    returnFocusIdRef.current = "";
    row?.focus();
  }, [rosterVisible, rows]);
  const playersEmptyMessage = submittedQ
    ? "No players match this search."
    : playerFilter === "online"
    ? "No players are currently online."
    : playerFilter === "offline"
      ? "No offline players were found."
      : playerFilter === "banned"
        ? "No banned players were found."
        : "No players have been found yet.";

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rangeStart = totalCount === 0 ? 0 : page * pageSize + 1;
  const rangeEnd = totalCount === 0 ? 0 : rangeStart + rows.length - 1;
  const hasPreviousPage = page > 0;
  const hasNextPage = page + 1 < totalPages;

  function changePageSize(nextSize: number) {
    setPageSize(nextSize);
    setPage(0);
  }

  // Leaving the players list closes the open character detail: its refresh
  // callback reloads the players list, which is exactly what this view mode is
  // meant to stop doing.
  function handleViewModeChange(id: PlayersViewMode) {
    const next = viewModes.find(mode => mode.id === id);
    if (!next || next.id === viewMode) return;
    selectedPlayerIdRef.current = "";
    profileRequestIdRef.current += 1;
    setSelected(null);
    setDetail(null);
    setInitialTab(undefined);
    setViewMode(next.id);
  }

  function openFromDungeonRuns(member: { actorId: number; characterName: string | null }) {
    scrollToDetailAfterLoadRef.current = true;
    setViewMode("active");
    void open({ actor_id: String(member.actorId), character_name: member.characterName ?? "" });
  }

  function handleSort(column: string) {
    setPage(0);
    if (column === sortColumn) {
      setSortDirection((current) => current === "asc" ? "desc" : "asc");
      return;
    }
    setSortColumn(column);
    setSortDirection("asc");
  }

  // The roster only counts who is online for an unfiltered list, so prefer the
  // console's live count, which keeps updating under Offline, Banned or a search.
  const shownOnlineTotal = onlineTotal === null ? null : onlineCount ?? onlineTotal;
  const panelProps = { role: "tabpanel", id: "players-view-panel", "aria-labelledby": `players-view-${viewMode}` };
  const listParams = { q: submittedQ, page, pageSize, status: playerFilter, sortColumn, sortDirection, recentOnly: !showInactive, ...(guildMembers ? { actorIds: guildMembers } : {}) };
  const refresh = (silent = false) => load(listParams, { silent });
  const closeDossier = () => {
    returnFocusIdRef.current = dbPlayerId;
    selectedPlayerIdRef.current = "";
    profileRequestIdRef.current += 1;
    setSelected(null);
    setDetail(null);
    setInitialTab(undefined);
  };
  const playerName = selected ? String(profile?.character_name || selected.character_name || actionPlayerId || dbPlayerId || "Selected Player") : "";
  const liveIdentity = profile ?? selected;

  // Only counts that match the list behind the filter are shown. The online
  // total covers a server that does not send the counts.
  const statusOptions = PLAYER_STATUS_OPTIONS.map((option) => {
    const count = guildId ? null : statusCounts?.[option.id] ?? (option.id === "online" && !submittedQ ? shownOnlineTotal : null);
    return { ...option, count: count === null ? undefined : count.toLocaleString(), disabled: !statusFilterSupported && option.id !== "all" };
  });
  const filtered = Boolean(submittedQ || guildId || playerFilter !== "all");
  function clearFilters() { handleClearSearch(); setPlayerFilter("all"); setGuildId(""); }

  // The menu and the bulk bar act on what the row shows right now.
  const target = (row: Record<string, unknown>): PlayerTarget => ({ ...playerTarget(row), online: isOnline(row) });
  const kickable = [...picked.values()].filter((player) => player.online && player.actionId);
  function togglePick(row: Record<string, unknown>) {
    const player = target(row);
    setPicked((current) => { const next = new Map(current); if (!next.delete(player.id)) next.set(player.id, player); return next; });
  }
  // Somebody who logs in or out while selected changes what the bar can do.
  useEffect(() => {
    setPicked((current) => rows.some((row) => current.has(rowId(row))) ? new Map([...current].map(([id, player]) => { const row = rows.find((entry) => rowId(entry) === id); return [id, row ? { ...playerTarget(row), online: isOnline(row) } : player]; })) : current);
  }, [rows]);
  async function kick(players: PlayerTarget[]) {
    setKicking(true);
    const failed = await forEachTarget(players, async (player) => settleTask((await playersApi.kick(player.actionId)).task));
    setKicking(false);
    const done = players.filter((player) => !failed.some((entry) => entry.target.id === player.id));
    if (done.length) toast(done.length === 1 ? `${done[0].name} Kicked` : `${done.length} Players Kicked`, { text: "They can join again right away.", tone: "info" });
    if (failed.length) toast(failed.length === 1 ? `${failed[0].target.name} Was Not Kicked` : `${failed.length} Players Were Not Kicked`, { text: failed.map((entry) => `${entry.target.name}: ${entry.reason}`).join(" "), tone: "danger" });
    void refresh(true);
  }
  async function ban(player: PlayerTarget) {
    if (!confirmAction || !(await confirmAction(`Permanently ban ${player.name}? The ban follows the player's Funcom/FLS account across characters and IP addresses.`, { title: "Ban Player", confirmLabel: "Ban Player", danger: true, details: [{ label: "Player", value: player.name, tone: "accent" }, { label: "Enforcement", value: "Persistent account ban", tone: "danger" }] }))) return;
    try { await playersApi.ban(player.id); toast(`${player.name} Banned`, { text: "Lift the ban under Banned at any time.", tone: "danger" }); } catch (error) { toast(`${player.name} Was Not Banned`, { text: errorText(error), tone: "danger" }); }
    void refresh(true);
  }
  async function unban(player: PlayerTarget) {
    try { await playersApi.unban(player.id); toast(`${player.name} Unbanned`, { text: "The account may connect again." }); } catch (error) { toast(`${player.name} Was Not Unbanned`, { text: errorText(error), tone: "danger" }); }
    void refresh(true);
  }
  async function online(use: (players: PlayerTarget[]) => void) {
    try {
      const players = (await playersApi.online()).rows.map(target).filter(({ id }) => id);
      if (players.length) use(players); else toast("Nobody Is Online", { tone: "info" });
    } catch (error) { onError(errorText(error)); }
  }
  async function exportPlayers() {
    try {
      const { rows: everybody } = await playersApi.listAll();
      const lines = [["Name", "Status", "Map", "Last Seen", "Played Seconds", "FLS ID", "Database ID"], ...everybody.map((row) => [row.character_name, row.online_status, friendlyMapName(row.partitionMap || row.map), row.last_seen, row.total_playtime_seconds, row.fls_id, row.actor_id])];
      downloadCsv("players.csv", lines);
      toast("Player List Exported", { text: `${everybody.length.toLocaleString()} players` });
    } catch (error) { onError(errorText(error)); }
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); toast("FLS ID Copied", { text, tone: "info" }); } catch { toast("FLS ID", { text, tone: "info" }); }
  }

  const pickOnline = () => void online((players) => setPicked((current) => new Map([...current, ...players.map((player) => [player.id, player] as const)])));
  const inactiveItems: MenuItem[] = [{ heading: "Hide Inactive Players After" },
    { label: "Never", checked: inactiveWeeks === null, disabled: visibilitySaving || !canConfigureVisibility, run: () => void changeInactiveFilter(null) },
    ...(inactiveWeeks !== null && !INACTIVE_PLAYER_WEEK_OPTIONS.some(([weeks]) => weeks === inactiveWeeks) ? [{ label: `${inactiveWeeks} Weeks`, checked: true, disabled: true }] : []),
    ...INACTIVE_PLAYER_WEEK_OPTIONS.map(([weeks, label]) => ({ label, checked: inactiveWeeks === weeks, disabled: visibilitySaving || !canConfigureVisibility, run: () => void changeInactiveFilter(weeks) }))];
  const openFrom = (row: Record<string, unknown>, from: HTMLElement | null) => { setOrigin(from); void open(row); };
  const moderationOf = (row: Record<string, unknown>): MenuItem[] => {
    const player = target(row);
    return [...(player.online && player.actionId ? [{ label: "Hold to Kick", icon: LogOut, hold: true, run: () => void kick([player]) }] : []),
      ...(confirmAction && !row.is_banned ? [{ label: "Ban…", icon: Ban, danger: true, run: () => void ban(player) }] : [])];
  };
  const menuOf = (row: Record<string, unknown>): MenuItem[] => {
    const player = target(row), fls = String(row.fls_id || "");
    return [{ label: "Open Dossier", icon: Eye, run: () => openFrom(row, rosterRef.current?.querySelector<HTMLElement>(`[data-player="${CSS.escape(player.id)}"]`) || null) }, { label: "Give…", icon: Gift, run: () => setDialog({ kind: "give", players: [player] }) }, { label: "Send Message", icon: MessageCircle, run: () => setDialog({ kind: "message", players: [player] }) },
      { label: "Copy FLS ID", icon: Copy, note: fls || "No ID stored", disabled: !fls, run: () => void copy(fls) }, "-",
      ...moderationOf(row), ...(confirmAction && row.is_banned ? [{ label: "Unban", icon: ShieldCheck, run: () => void unban(player) }] : [])];
  };
  const renderRow = (row: Record<string, unknown>) => {
    const id = rowId(row), name = formatCell(row.character_name) || "Unknown Character", on = isOnline(row), banned = Boolean(row.is_banned), more = details[id], seen = parseLastOnline(row.last_seen);
    const map = formatPlayerMap(row, instanceNames), last = seen ? `${formatRelativeAge(seen)} ago` : "Unknown";
    return <div key={id} className={`sp-row sp-pl-row ${picked.has(id) ? "is-picked" : ""}`} {...(floating ? { "data-player": id, ...openable((from) => openFrom(row, from), name) } : { onClick: openable(() => void open(row)).onClick })} onContextMenu={(event) => rowMenu.open(menuOf(row))(event)}>
      <button type="button" className="sp-pl-tick" aria-pressed={picked.has(id)} aria-label={`Select ${name}`} onClick={() => togglePick(row)}><Check size={14} strokeWidth={3} aria-hidden="true" /></button>
      <div className="sp-cell"><Avatar name={name} online={on} /><div>{floating ? <strong className="sp-truncate" data-no-translate>{name}</strong> : <button type="button" data-player={id} className="sp-pl-name" title="Open Dossier" onClick={() => void open(row)} data-no-translate>{name}</button>}<small className="sp-truncate"><span className="sp-pl-only-m">{on ? map : banned ? "Banned" : last}{more?.guild && " · "}</span><span data-no-translate>{more?.guild}</span></small></div></div>
      <span className="sp-num hide-s">{more?.level ?? "–"}</span><span className={`hide-s sp-truncate ${on ? "" : "sp-pl-faint"}`} title={map}>{map}</span><span className="sp-num right hide-s">{more?.solari == null ? "–" : BigInt(more.solari).toLocaleString()}</span>
      <span className={`right hide-s sp-small ${banned ? "sp-bad" : on ? "sp-ok" : "muted"}`} title={seen ? formatAbsoluteDateTime(seen) : undefined}>{banned ? "Banned" : on ? "Online" : last}</span>
      <div className="sp-pl-acts">{banned && confirmAction ? <PulseButton className="sp-btn sm" ask="Unban Now?" onConfirm={() => void unban(target(row))}>Unban</PulseButton> : <button type="button" className={floating ? "sp-btn ghost square sm sp-pl-hide-m" : "sp-btn ghost sm"} aria-label={`Give to ${name}`} title={`Give to ${name}`} onClick={() => setDialog({ kind: "give", players: [target(row)] })}><Gift size={floating ? 17 : 16} aria-hidden="true" />{!floating && "Give"}</button>}
        {floating ? <MenuButton className="ghost sm" icon={EllipsisVertical} label={`Actions for ${name}`} items={menuOf(row)} /> : <>
          <button type="button" className="sp-btn ghost sm" aria-label={`Message ${name}`} onClick={() => setDialog({ kind: "message", players: [target(row)] })}><MessageCircle size={16} aria-hidden="true" />Message</button>
          <RowActions label={`Actions for ${name}`} items={moderationOf(row)} />
        </>}</div></div>;
  };
  const group = (title: string, list: Record<string, unknown>[], total?: number) => list.length > 0 && <div role="group" aria-label={title}><div className="sp-pl-group"><strong>{title}</strong><span className="muted sp-num">{(total ?? list.length).toLocaleString()}</span></div>{list.map(renderRow)}</div>;
  const sortHead = (column: string, label: string, className = "") => <button type="button" className={`sp-pl-sort ${className}`} aria-pressed={sortColumn === column} aria-label={`Sort by ${label}`} onClick={() => handleSort(column)}>{label}{sortColumn === column && (sortDirection === "asc" ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />)}</button>;
  const count = picked.size, selection = [...picked.values()], chosen = details[dbPlayerId], unit = (value: number) => `${value.toLocaleString()} player${value === 1 ? "" : "s"}`;

  const dossierHead = () => selected && <div className="sp-pl-open"><div className="sp-cell"><Avatar name={playerName} online={isOnline(liveIdentity)} /><div><strong data-no-translate>{playerName}</strong><small data-no-translate>{chosen?.guild}</small></div></div>
          <div className="sp-pl-state">{selected.is_banned ? <span className="sp-badge bad"><Ban size={13} aria-hidden="true" />Banned</span> : isOnline(liveIdentity) ? <span className="sp-badge ok">Online</span> : <span className="sp-badge">{parseLastOnline(selected.last_seen) ? `Last Seen ${formatRelativeAge(parseLastOnline(selected.last_seen)!)} Ago` : "Offline"}</span>}
            <span className="muted sp-small">{[chosen?.level != null && `Level ${chosen.level}`, selected.map && formatPlayerMap(selected, instanceNames), selected.total_playtime_seconds != null && `${formatTotalPlaytime(selected.total_playtime_seconds)} played`].filter(Boolean).join(" · ")}</span></div></div>;
  const dossier = (close: () => void) => selected && renderCharacterAdmin({
            detail,
            fallback: selected,
            dbPlayerId,
            actionPlayerId,
            playerName,
            initialTab,
            onRefresh: () => { void Promise.all([open(selected), refresh(true)]); },
            onClose: close,
            onGive: () => setDialog({ kind: "give", players: [{ ...target({ ...selected, ...(profile || {}), actor_id: dbPlayerId, character_name: playerName }), actionId: actionPlayerId }] }),
            onMessage: () => setDialog({ kind: "message", players: [{ ...target({ ...selected, actor_id: dbPlayerId, character_name: playerName }), actionId: actionPlayerId }] })
          });

  return (
    <section className="sp-stack sp-pl" ref={rosterRef}>
      <PageHead title="Players" intro="See who is playing, help them out and keep order.">
        {floating ? <Actions primary={<button type="button" className="sp-btn primary" onClick={() => setDialog({ kind: "give", players: selection })}><Gift size={16} aria-hidden="true" />Give…</button>} more={[
          { label: "Refresh", icon: RefreshCw, note: totalPlayers ? unit(totalPlayers) : undefined, disabled: viewMode !== "active", run: () => void refresh() },
          { label: "Message Everyone Online", icon: Megaphone, run: () => void online((players) => setDialog({ kind: "message", players })) },
          { label: "Export Player List", icon: Download, note: "CSV", run: () => void exportPlayers() },
          ...inactiveItems]} /> : !selected && <Actions primary={<button type="button" className="sp-btn primary" onClick={() => setDialog({ kind: "give", players: selection })}><Gift size={16} aria-hidden="true" />Give…</button>}
          secondary={<>
            <button type="button" className="sp-btn sp-refresh" disabled={viewMode !== "active"} title={totalPlayers ? unit(totalPlayers) : undefined} onClick={() => void refresh()}><RefreshCw size={16} aria-hidden="true" /><span className="sp-btn-text">Refresh</span></button>
            <button type="button" className="sp-btn" onClick={() => void exportPlayers()}><Download size={16} aria-hidden="true" />Export Player List</button>
            <button type="button" className="sp-btn" onClick={() => void online((players) => setDialog({ kind: "message", players }))}><Megaphone size={16} aria-hidden="true" />Message Everyone Online</button>
          </>} />}
      </PageHead>
      <div className="sp-flex"><Segments items={viewModes} value={viewMode} onChange={handleViewModeChange} label="Players view" idPrefix="players-view" panelId={panelProps.id} /></div>
      {viewMode !== "active" ? <div {...panelProps} className="sp-stack">
        {viewMode === "pvp"
          ? <CombatPanel />
          : viewMode === "dungeons"
            ? <DungeonRunsPanel onOpenPlayer={openFromDungeonRuns} onError={onError} />
            : <DeletedCharacterAssets onOpenBase={onOpenBase} onError={onError} confirmAction={confirmAction} />}
      </div> : (floating || !selected) && <div {...panelProps} className="sp-stack"><section className={floating ? "sp-card flush" : "sp-card flush sp-pl-roster"}>
        <div className="sp-pl-tools"><Segments items={statusOptions} value={playerFilter} onChange={setPlayerFilter} label="Status" /><div className="sp-flex sp-push">
          {!floating && <><MenuButton className="sm sp-pl-sortmenu" text="Sort By" label="Sort By" items={([["character_name", "Player"], ["map", "Map"], ["last_seen", "Last Seen"]] as const).map(([column, label]) => ({ label, icon: sortColumn !== column ? undefined : sortDirection === "asc" ? ArrowUp : ArrowDown, checked: sortColumn === column, run: () => handleSort(column) }))} />
          <MenuButton className="sm" text="Inactive Players" label="Hide Inactive Players After" items={inactiveItems} /></>}
          <select aria-label="Guild" value={guildId} disabled={!guilds.length} onChange={(event) => setGuildId(event.target.value)}><option value="">All Guilds</option>{guilds.map((guild) => <option key={guild.id} value={guild.id} data-no-translate>{guild.name}</option>)}</select>
          <SearchExpand value={q} onChange={(value) => { if (value) setQ(value); else handleClearSearch(); }} label="Search Name, FLS ID or Account" persistent width={300} onKeyDown={(event) => { if (event.key === "Enter") submitSearch(); }} /></div></div>
        {!statusFilterSupported && <p className="sp-note sp-pl-note">Status filtering isn't available on this database version.</p>}
        <div className="sp-rows" style={floating ? FLOATING_ROSTER_COLUMNS : ROSTER_COLUMNS} aria-busy={!ready}>
          <div className="sp-rows-head"><span />{sortHead("character_name", "Player")}<span>Level</span>{sortHead("map", "Map")}<span className="right">Solari</span>{sortHead("last_seen", "Last Seen", "right")}<span /></div>
          {!ready ? <p className="muted sp-pl-loading loading-dots" role="status">Loading Players</p> : rows.length ? playerFilter === "banned" ? rows.map(renderRow)
            : <div className="sp-pl-groups">{group("Online Now", rows.filter(isOnline), guildId ? undefined : statusCounts?.online)}{group("Offline", rows.filter((row) => !isOnline(row)), guildId ? undefined : statusCounts?.offline)}</div>
            : <div className="sp-pl-empty">{playerFilter === "banned" && !submittedQ && !guildId ? <Empty icon={ShieldCheck} title="Nobody Is Banned">Banned players appear here and can be let back in at any time.</Empty> : <><Empty icon={Search} title="No Players Found">{playersEmptyMessage}</Empty>{filtered && <button type="button" className="sp-btn sm" onClick={clearFilters}>Clear Filters</button>}</>}</div>}
        </div>
        {(totalCount > PLAYERS_PAGE_SIZES[0] || !showInactive) && <div className="sp-pl-foot"><span className="muted sp-small">{!showInactive && !filtered ? `${unit(totalCount)} shown, inactive players are hidden` : `${rangeStart}–${rangeEnd} of ${totalCount.toLocaleString()}`}</span>
          <div className="sp-flex sp-push"><label className="sp-flex sp-small muted">Rows<select value={String(pageSize)} onChange={(event) => changePageSize(Number(event.target.value))}>{PLAYERS_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}</select></label>
            {totalPages > 1 && <><button type="button" className="sp-btn sm" disabled={!hasPreviousPage} onClick={() => setPage(page - 1)}>Previous</button><span className="muted sp-small">Page {page + 1} of {totalPages}</span><button type="button" className="sp-btn sm" disabled={!hasNextPage} onClick={() => setPage(page + 1)}>Next</button></>}</div></div>}
      </section></div>}
      {rowMenu.element}
      {createPortal(<div className={`sp-pl-bulk ${count > 0 && rosterVisible ? "show" : ""}`} role="toolbar" aria-label="Selected Players" inert={count === 0 || !rosterVisible}><strong className="sp-num">{count} Selected</strong>
        <button type="button" className="sp-btn primary sm" onClick={() => setDialog({ kind: "give", players: selection })}><Gift size={16} aria-hidden="true" />Give…</button><button type="button" className={floating ? "sp-btn sm sp-pl-hide-m" : "sp-btn sm"} onClick={() => setDialog({ kind: "message", players: selection })}><MessageCircle size={16} aria-hidden="true" />Message</button>
        <PulseButton className="sp-btn sm" ask={`Kick ${kickable.length}?`} disabled={!kickable.length || kicking} onConfirm={() => void kick(kickable)}><LogOut size={16} aria-hidden="true" />{kicking ? "Kicking..." : "Kick"}</PulseButton>
        {floating ? <MenuButton className="sm" label="More for Selected Players" items={[{ label: "Send Message", icon: MessageCircle, run: () => setDialog({ kind: "message", players: selection }) }, { label: "Select Everyone Online", icon: Users, run: pickOnline }]} /> : <button type="button" className="sp-btn sm" onClick={pickOnline}><Users size={16} aria-hidden="true" />Select Everyone Online</button>}
        <button type="button" className="sp-btn ghost square sm" aria-label="Clear Selection" title="Clear Selection" onClick={() => setPicked(new Map())}><X size={17} aria-hidden="true" /></button></div>, document.body)}
      {selected && viewMode === "active" && (floating
        ? <Expand key={dbPlayerId} origin={origin} label={playerName} width={980} height={740} className="sp-pl sp-player-expanded" onClose={closeDossier} header={dossierHead()}>
          {(close) => <div ref={playerDetailRef} className="players-detail-anchor" data-testid="players-dossier">{dossier(close)}</div>}
        </Expand>
        : <div {...panelProps} key={dbPlayerId} className="sp-stack">
          <section aria-label={playerName} className="sp-stack sp-card sp-player-expanded">
            <div ref={playerDetailRef} className="players-detail-anchor">
              <button type="button" ref={backToPlayers} className="sp-btn sp-pl-back" onClick={closeDossier}><ArrowLeft size={16} aria-hidden="true" />Back to Players</button>
              {dossierHead()}
            </div>
            <div data-testid="players-dossier">{dossier(closeDossier)}</div>
          </section>
        </div>)}
      {dialog?.kind === "give" && <GiveDialog players={dialog.players} confirmAction={(confirmAction || noConfirm) as GiveConfirm} onDone={() => { void refresh(true); if (selected) void open(selected); }} onClose={() => setDialog(null)} />}
      {dialog?.kind === "message" && <MessageDialog players={dialog.players} onClose={() => setDialog(null)} />}
    </section>
  );
}

// Without a way to ask, a very large quantity is refused instead of sent.
const noConfirm = async () => false;

function isOnline(row: Record<string, unknown> | null) {
  return String(row?.actual_online_status || row?.online_status || "").toLowerCase() === "online";
}

export function formatPlayerMap(row: Record<string, unknown>, instanceNames: Map<string, string>) {
  const map = String(row.map || "").trim();
  if (!map) return "—";
  const partitionMap = String(row.partitionMap || "").trim();
  const partitionId = String(row.partition_id || "").trim();
  const instanceName = partitionMap && partitionId ? instanceNames.get(`${partitionMap}:${partitionId}`) : "";
  const name = friendlyMapName(map);
  return instanceName ? `${name} (${instanceName})` : name;
}

export function formatTotalPlaytime(value: unknown) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours.toLocaleString()}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return seconds > 0 ? "Less than 1m" : "0m";
}

function parseLastOnline(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const candidates = [
    raw,
    raw.includes(" ") && !raw.includes("T") ? raw.replace(" ", "T") : "",
    raw.replace(/([+-]\d{2})$/, "$1:00")
  ].filter(Boolean);
  for (const candidate of candidates) {
    const date = new Date(candidate);
    if (Number.isFinite(date.getTime()) && date.getFullYear() >= 2000) return date;
  }
  return null;
}
