import { Fragment, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Archive, Bug, Building2, Car, CircleHelp, Database, Download, ExternalLink, FileText, Gift, Globe, Heart, Home, Landmark, LayoutDashboard, LogOut, Map as MapIcon, Menu, MessageCircle, PackagePlus, RefreshCw, Server, Settings, Shield, ShieldCheck, Sparkles, Store, UserRound, Users, X } from "lucide-react";
import { canOpenPage, setConsoleAccess, useConsoleAccess } from "./lib/consoleAccess";
import { api, AUTH_SESSION_EXPIRED_EVENT, AUTH_SESSION_EXPIRED_MESSAGE, loginRequest, post, setCsrfToken } from "./api/client";
import { TotpSetupScreen } from "./features/auth/TotpSetupScreen";
import { DiscordMigrationOffer } from "./features/auth/DiscordMigrationOffer";
import { setServerPorts, setAdminPort, type ServerPorts } from "./api/serverPorts";
import { serverApi, type RestartQueueTarget } from "./api/server";
import { updatesApi } from "./api/updates";
import { addonsApi } from "./api/addons";
import { playersApi } from "./api/players";
import { setupApi, type Task } from "./api/setup";
import { isPlayerTier, tabAllowedForTier } from "./lib/playerTabs";
import { PlayerHome } from "./features/home/PlayerHome";
import { PlayerAssetsPage, PlayerCharacterPage, PlayerGuildPage } from "./features/player/PlayerPages";
import { SetupWizard } from "./components/SetupWizard";
import { TaskProgress } from "./components/TaskProgress";
import { ConfirmDialog, type ConfirmDialogDetail, type ConfirmDialogOutcome, type ConfirmDialogRequest } from "./components/common/ConfirmDialog";
import { LazyDialogBoundary, LazyTabBoundary } from "./components/common/LazyTabBoundary";
import { ThemeLauncher } from "./themes/ThemeLauncher";
import { SkinStudioLauncher } from "./skins/SkinStudioLauncher";
import { CustomDashboardView } from "./skins/CustomDashboardView";
import { CrossPageWidgetRendererContext } from "./skins/LayoutZone";
import { GLOBAL_WIDGET_CATALOG } from "./skins/skinDefaults";
import { useSkinConfig } from "./skins/useSkinConfig";
import type { RestartGateChoice } from "./features/server/restartQueueGuard";
import { loadPinnedAddons, savePinnedAddons, type PinnedAddon } from "./features/addons/pinnedAddons";
import { hasAddonUpdates } from "./features/addons/addonVersions";
import { preloadPlayerAdminIconRailAssets } from "./features/players/PlayerCategoryIconRail";
import {
  HomePanel,
  ServerPanel,
  loadPersistedFuncomTokenResult,
  persistFuncomTokenResult,
  taskTechnicalDetails,
  isSettingsRestartHandoffTask,
  isHomeActionComplete,
  isHomeStopComplete,
  advanceRestartLifecycle,
  createRestartLifecycleState,
  isRestartLifecycleReady,
  stackActionPendingResult,
  type HomeLoadResult,
  type HomeTaskResult,
  type StorageCleanupOperation,
  type RestartLifecycleState
} from "./features/server/ServerPanels";
import { parseUpdateTask, stackVersionButtonLabel, preferKnownVersions, stackVersionButtonTitle, withInstalledVersion } from "./features/updates/updateUtils";
import { formatUiSentence, stripAnsi, summarizeCommandText, titleCase } from "./lib/display";
import { useStaleBuildWatcher } from "./lib/staleBuildWatcher";
import { ConsoleLanguageObserver } from "./features/language/ConsoleLanguageObserver";
import { NamedInput } from "./components/common/accessibility";
// The array is the source of truth (not just a type-level union) so restoring
// a persisted tab (see loadPersistedTab below) can validate against the real,
// current list at runtime instead of a hand-duplicated copy that could drift.
export const ALL_TABS = ["Home", "Server Control", "Services", "Players", "Guilds", "Bases", "Vehicles", "Exchange", "Landsraad", "Admin Tools", "Server Activity", "Live Map", "Maps", "Care Package", "Addons", "Language", "Database", "Storage", "Backups", "Logs", "Chat", "Updates", "Settings", "Access Control"] as const;
// Exported so a panel routing to another tab types its destination against the
// real list rather than `string`. Type-only, so a panel importing it back does
// not create a runtime cycle.
export type Tab = typeof ALL_TABS[number];
const ACTIVE_TAB_STORAGE_KEY = "dune-console:active-tab";

// Persisted in sessionStorage, not localStorage: it should survive the
// automatic reload LazyTabBoundary triggers after a stale chunk load (so the
// user lands back on the tab they were opening, not Home), but should not
// stick around and surprise someone who opens the console again days later
// in a fresh tab.
function isTab(value: string): value is Tab {
  return (ALL_TABS as readonly string[]).includes(value);
}

export function loadPersistedTab(): Tab {
  if (typeof window === "undefined") return "Home";
  try {
    const linked = new URLSearchParams(window.location.search).get("tab");
    if (linked && isTab(linked)) return linked;
    const raw = window.sessionStorage.getItem(ACTIVE_TAB_STORAGE_KEY) || "";
    return isTab(raw) ? raw : "Home";
  } catch {
    return "Home";
  }
}

export function persistActiveTab(tab: Tab) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(ACTIVE_TAB_STORAGE_KEY, tab);
  } catch {
    // The tab still switches in-memory if sessionStorage is unavailable.
  }
}

// Persist before scheduling the render. LazyTabBoundary reloads from
// componentDidCatch, which runs before passive effects, so writing from a
// useEffect would still lose the destination tab during the exact recovery
// path this state exists to support.
export function useActiveTab() {
  const [tab, setTabState] = useState<Tab>(() => loadPersistedTab());
  const setTab = useCallback((nextTab: Tab) => {
    persistActiveTab(nextTab);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("tab")) {
        url.searchParams.delete("tab");
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
    } catch { /* Navigation still works when browser history is unavailable. */ }
    setTabState(nextTab);
  }, []);
  return [tab, setTab] as const;
}
type SetupState = { files: Record<string, boolean>; config: Record<string, unknown> };
type PublicDirectoryStatus = {
  mode?: string;
  serverId?: string | null;
  remoteListed?: boolean;
  listingClaimed?: boolean;
};
let openConfirmDialog: ((request: ConfirmDialogRequest) => void) | null = null;

const AddonsPanel = lazy(() => import("./features/addons/AddonsPanel").then((module) => ({ default: module.AddonsPanel })));
const LanguagePanel = lazy(() => import("./features/language/LanguagePanel").then((module) => ({ default: module.LanguagePanel })));
const AdminToolsPanel = lazy(() => import("./features/adminTools/AdminToolsPanel").then((module) => ({ default: module.AdminToolsPanel })));
const ServerActivityPanel = lazy(() => import("./features/serverActivity/ServerActivityPanel").then((module) => ({ default: module.ServerActivityPanel })));
const BasesPage = lazy(() => import("./features/bases/BasesPage").then((module) => ({ default: module.BasesPage })));
const IamPolicyEditor = lazy(() => import("./features/settings/IamPolicyEditor").then((module) => ({ default: module.IamPolicyEditor })));
const BackupsPanel = lazy(() => import("./features/backups/BackupsPanel").then((module) => ({ default: module.BackupsPanel })));
const CarePackagePanel = lazy(() => import("./features/carePackage/CarePackagePanel").then((module) => ({ default: module.CarePackagePanel })));
const DatabasePanel = lazy(() => import("./features/database/DatabasePanel").then((module) => ({ default: module.DatabasePanel })));
const GuildsPanel = lazy(() => import("./features/guilds/GuildsPanel").then((module) => ({ default: module.GuildsPanel })));
const LogsPanel = lazy(() => import("./features/logs/LogsPanel").then((module) => ({ default: module.LogsPanel })));
const ChatPanel = lazy(() => import("./features/chat/ChatPanel").then((module) => ({ default: module.ChatPanel })));
const LiveMapPanel = lazy(() => import("./features/liveMap/LiveMapPanel").then((module) => ({ default: module.LiveMapPanel })));
const LandsraadPanel = lazy(() => import("./features/landsraad/LandsraadPanel").then((module) => ({ default: module.LandsraadPanel })));
const MapsPanel = lazy(() => import("./features/maps/MapsPanel").then((module) => ({ default: module.MapsPanel })));
const CharacterAdminUI = lazy(() => import("./features/players/CharacterAdminUI").then((module) => ({ default: module.CharacterAdminUI })));
const PlayersPanel = lazy(() => import("./features/players/PlayersPanel").then((module) => ({ default: module.PlayersPanel })));
const ServicesPanel = lazy(() => import("./features/services/ServicesPanel").then((module) => ({ default: module.ServicesPanel })));
const SettingsPanel = lazy(() => import("./features/settings/SettingsPanel").then((module) => ({ default: module.SettingsPanel })));
const StoragePanel = lazy(() => import("./features/storage/StoragePanel").then((module) => ({ default: module.StoragePanel })));
const UpdatesPanel = lazy(() => import("./features/updates/UpdatesPanel").then((module) => ({ default: module.UpdatesPanel })));
const VehiclesPanel = lazy(() => import("./features/vehicles/VehiclesPanel").then((module) => ({ default: module.VehiclesPanel })));
const ExchangePanel = lazy(() => import("./features/exchange/ExchangePanel").then((module) => ({ default: module.ExchangePanel })));

function confirmDialog(message: string, options: Partial<Omit<ConfirmDialogRequest, "message" | "resolve">> = {}) {
  return new Promise<boolean>((resolve) => {
    const danger = options.danger ?? /delete|remove|reset|restore|wipe|kick|stop|disable|despawn|destructive|cannot be undone/i.test(message);
    if (!openConfirmDialog) {
      resolve(false);
      return;
    }
    openConfirmDialog({
      title: options.title || (danger ? "Confirm Action" : "Continue?"),
      message,
      confirmLabel: options.confirmLabel || "Yes",
      cancelLabel: options.cancelLabel || "No",
      danger,
      details: options.details,
      warning: options.warning,
      resolve: (outcome) => resolve(outcome === "confirm")
    });
  });
}

type BackupIdentityChoice = "adopt-backup" | "keep-current" | "cancel";

function chooseBackupIdentity(meta: { backup: string; currentBattlegroupId: string; backupBattlegroupId: string }): Promise<BackupIdentityChoice> {
  return new Promise((resolve) => {
    if (!openConfirmDialog) {
      resolve("cancel");
      return;
    }
    openConfirmDialog({
      title: "Choose Battlegroup Identity",
      message: "This backup belongs to a different Battlegroup. Adopt the backup identity when moving the same server to new hardware. Keep the current identity only when intentionally importing data into this different server.",
      confirmLabel: "Adopt Backup ID",
      tertiaryLabel: "Keep Current ID",
      cancelLabel: "Cancel Restore",
      danger: true,
      warning: "Choosing the wrong identity can make restored characters unavailable in game. Adoption will be blocked unless the current Funcom token matches the backup Battlegroup.",
      details: [
        { label: "Backup", value: meta.backup, tone: "accent" },
        { label: "Current ID", value: meta.currentBattlegroupId, tone: "danger" },
        { label: "Backup ID", value: meta.backupBattlegroupId, tone: "success" }
      ],
      resolve: (outcome) => resolve(outcome === "confirm" ? "adopt-backup" : outcome === "tertiary" ? "keep-current" : "cancel")
    });
  });
}

type AuditLogChoice = "adopt-backup" | "keep-current" | "cancel";

// Only ever asked when the archive and this host BOTH have their own admin
// audit history -- restore_system() auto-adopts when only the archive has
// one, and does nothing when neither does. Same shape as
// chooseBackupIdentity: adopt is the primary action for a genuine migration,
// keep-current is the safer default for a same-host rollback or an
// intentional import into a different server.
function chooseAuditLogAction(meta: { backup: string }): Promise<AuditLogChoice> {
  return new Promise((resolve) => {
    if (!openConfirmDialog) {
      resolve("cancel");
      return;
    }
    openConfirmDialog({
      title: "Choose Admin Audit History",
      message: "This archive and this host each have their own admin audit history. Adopt the backup's history when moving the same server to new hardware. Keep this host's own history when restoring into a different server or rolling back a mistake.",
      confirmLabel: "Adopt Backup History",
      tertiaryLabel: "Keep Current History",
      cancelLabel: "Cancel Restore",
      danger: true,
      warning: "Whichever history is not kept is still saved to the pre-restore safety copy, not deleted -- but it stops being the live record.",
      details: [
        { label: "Backup", value: meta.backup, tone: "accent" }
      ],
      resolve: (outcome) => resolve(outcome === "confirm" ? "adopt-backup" : outcome === "tertiary" ? "keep-current" : "cancel")
    });
  });
}

type SystemImportConflictChoice = "overwrite" | "rename" | "cancel";

// Rename is the confirm (primary) action and overwrite the tertiary: the safe
// answer should be the one an operator reaches for without reading, because the
// dangerous one destroys the only copy of the credentials already stored.
function chooseImportConflict(existing: string): Promise<SystemImportConflictChoice> {
  return new Promise((resolve) => {
    if (!openConfirmDialog) {
      resolve("cancel");
      return;
    }
    openConfirmDialog({
      title: "Backup Already Exists",
      message: "A system backup with that name is already stored on this host. Keep both by storing the upload under a new name, or replace the stored one.",
      confirmLabel: "Keep Both",
      tertiaryLabel: "Overwrite",
      cancelLabel: "Cancel Import",
      danger: true,
      warning: "Overwriting destroys the only copy of the credentials inside the stored archive. There is no undo and no other copy on this host.",
      details: [{ label: "Already stored", value: existing, tone: "accent" }],
      resolve: (outcome) => resolve(outcome === "confirm" ? "rename" : outcome === "tertiary" ? "overwrite" : "cancel")
    });
  });
}

// The single confirmation dialog for a gated restart. Always shown (it is the
// sole confirm for the action): when the queue is off, or on with nobody
// online, it is a plain confirm that the restart runs now; when the queue is on
// and players are online it offers Queue / Restart Immediately / Cancel.
// Returns "immediate" only when the dialog cannot open, so the restart still
// works headless.
function restartGateChoice(meta: { label: string; enabled: boolean; playersOnline: number | null; battlegroupPlayersOnline: number | null; mapScoped: boolean; countdownMinutes: number; note?: string; details?: ConfirmDialogDetail[]; manualLabel?: string }): Promise<RestartGateChoice> {
  return new Promise((resolve) => {
    if (!openConfirmDialog) {
      resolve("immediate");
      return;
    }
    const online = meta.playersOnline ?? 0;
    const minutes = Math.max(1, Math.round(meta.countdownMinutes));
    const queued = meta.enabled && online > 0;
    // Only worth mentioning when this restart is scoped to a map/partition
    // and that count actually differs from the battlegroup-wide figure --
    // for a battlegroup-wide restart the two are always the same query.
    const battlegroupOnline = meta.battlegroupPlayersOnline;
    const showBattlegroupContext = meta.mapScoped && battlegroupOnline !== null && battlegroupOnline !== online;
    const battlegroupClause = showBattlegroupContext
      ? ` (${battlegroupOnline} online battlegroup-wide)`
      : "";
    const scopeClause = meta.mapScoped ? `on ${meta.label}` : "in the battlegroup";
    // With a 4th ("Restart later") choice on offer, no single sentence can
    // presume the outcome -- 3 of the 4 choices don't restart on the spot --
    // so the message stays neutral and the buttons carry the decision.
    const resolveQuaternary = (outcome: ConfirmDialogOutcome) => outcome === "quaternary" ? "manual" as const : outcome;
    if (!queued) {
      openConfirmDialog({
        title: "Confirm restart",
        message: meta.enabled
          ? meta.manualLabel
            ? `No players are online ${scopeClause}${battlegroupClause}. The changes save now — choose when the restart that applies them should happen.`
            : `No players are online ${scopeClause}${battlegroupClause}, so this restart will run immediately.`
          : `Restart ${meta.label}? Anyone connected will be disconnected.`,
        confirmLabel: "Restart Now",
        cancelLabel: "Cancel",
        quaternaryLabel: meta.manualLabel,
        danger: true,
        warning: meta.note,
        details: meta.details,
        resolve: (outcome) => resolve(resolveQuaternary(outcome) === "confirm" ? "immediate" : resolveQuaternary(outcome) === "manual" ? "manual" : "cancel")
      });
      return;
    }
    openConfirmDialog({
      title: "Players are online",
      message: meta.manualLabel
        ? `${online} ${online === 1 ? "player is" : "players are"} online ${scopeClause}${battlegroupClause}. The changes save now — choose when the restart that applies them should happen.`
        : `${online} ${online === 1 ? "player is" : "players are"} online ${scopeClause}${battlegroupClause}. This restart will start a ${minutes}-minute countdown with in-game warnings at each checkpoint.`,
      confirmLabel: `Queue Restart (${minutes} min)`,
      cancelLabel: "Cancel",
      tertiaryLabel: "Restart Immediately",
      quaternaryLabel: meta.manualLabel,
      danger: false,
      warning: meta.note,
      details: meta.details ?? [{ label: "Players online", value: String(online), tone: "accent" }],
      resolve: (outcome) => {
        const resolved = resolveQuaternary(outcome);
        resolve(resolved === "confirm" ? "queue" : resolved === "tertiary" ? "immediate" : resolved === "manual" ? "manual" : "cancel");
      }
    });
  });
}

// Settings saves in Maps -> Interactive Modifiers and -> Advanced always
// restart the affected server(s) to apply. This routes that restart through
// the same queue interception as every other restart control: a plain
// confirm when the queue is off (or nobody relevant is online), or the
// Queue/Restart Immediately/Cancel choice -- with players-online context --
// when it's on. `target` scopes the online check to the map/partition this
// save actually restarts; omit it for a stack-wide (all game services) save.
async function confirmSettingsRestart(kind: "UserEngine" | "UserGame" | "ServerSettings", target?: RestartQueueTarget): Promise<RestartGateChoice> {
  let status: Awaited<ReturnType<typeof serverApi.restartQueue>> | null = null;
  try {
    status = await serverApi.restartQueue(target);
  } catch {
    status = null;
  }
  // Name the actual map/partition being restarted when this save is scoped
  // to one, rather than the generic "UserEngine/UserGame settings" label --
  // that generic label is only accurate for a stack-wide (no target) save.
  const label = target?.map
    ? target.map
    : target?.partitionId
      ? `partition ${target.partitionId}`
      : kind === "UserEngine" ? "UserEngine settings" : kind === "ServerSettings" ? "Custom settings" : "UserGame settings";
  return restartGateChoice({
    label,
    enabled: status?.settings.enabled ?? false,
    playersOnline: status?.playersOnline ?? null,
    battlegroupPlayersOnline: status?.battlegroupPlayersOnline ?? status?.playersOnline ?? null,
    mapScoped: Boolean(target),
    countdownMinutes: status?.settings.defaultCountdownMinutes ?? 15,
    manualLabel: "Restart later",
    note: "Restart later leaves the servers running as-is; the change applies at the next battlegroup restart, manual or automatic."
  });
}

function formatResultTitle(value: unknown, pending = false) {
  return formatUiSentence(value, pending);
}

function formatResultMessage(value: unknown) {
  return formatUiSentence(value, false);
}

const navGroups: { title: string; items: { tab: Tab; icon: React.ReactNode }[] }[] = [
  {
    title: "Server Operations",
    items: [
      { tab: "Home", icon: <Home size={18} /> },
      { tab: "Server Control", icon: <Server size={18} /> },
      { tab: "Server Activity", icon: <Activity size={18} /> },
      { tab: "Backups", icon: <Archive size={18} /> },
      { tab: "Database", icon: <Database size={18} /> },
      { tab: "Updates", icon: <RefreshCw size={18} /> },
      { tab: "Logs", icon: <FileText size={18} /> },
      { tab: "Chat", icon: <MessageCircle size={18} /> },
      { tab: "Settings", icon: <Settings size={18} /> },
      { tab: "Access Control", icon: <Shield size={18} /> }
    ]
  },
  {
    title: "Arrakis Management",
    items: [
      { tab: "Maps", icon: <MapIcon size={18} /> },
      { tab: "Players", icon: <Users size={18} /> },
      { tab: "Guilds", icon: <Shield size={18} /> },
      { tab: "Bases", icon: <Building2 size={18} /> },
      { tab: "Vehicles", icon: <Car size={18} /> },
      { tab: "Storage", icon: <Database size={18} /> },
      { tab: "Exchange", icon: <Store size={18} /> },
      { tab: "Live Map", icon: <MapIcon size={18} /> },
      { tab: "Landsraad", icon: <Landmark size={18} /> },
      { tab: "Admin Tools", icon: <PackagePlus size={18} /> },
      { tab: "Care Package", icon: <Gift size={18} /> }
    ]
  },
  {
    title: "Community",
    items: [
      { tab: "Addons", icon: <Sparkles size={18} /> }
    ]
  }
];

// The tabs the sidebar actually lists. Language is opened from the header;
// "Services" and "Storage" render but have no nav entry, so Home routes must
// check against this, not ALL_TABS -- landing on a tab
// with no highlighted nav item and no way back reads as a broken jump.
export const NAV_TABS: readonly Tab[] = navGroups.flatMap((group) => group.items.map((item) => item.tab));
const NAV_ICON_BY_TAB = new Map<Tab, React.ReactNode>(
  navGroups.flatMap((group) => group.items.map((item) => [item.tab, item.icon] as const))
);

// One tick of the poll that decides when a start, stop or restart has finished.
// Always fresh: a cached snapshot from mid-stop can end the action early. It
// also moves Home's "Updated" clock, which this loop otherwise never touches.
export async function loadRunningActionStatus(
  load: (options: { fresh?: boolean }) => Promise<HomeLoadResult>,
  setSampledAtMs: (ms: number) => void
) {
  const result = await load({ fresh: true });
  if ((result.statusLoaded || result.readinessLoaded) && result.sampledAtMs) setSampledAtMs(result.sampledAtMs);
  return result;
}

// A fresh status read takes ~4s on a loaded host, longer than the 3s tick, so
// without this the ticks run status checks back to back for the whole action.
export function skipWhileInFlight(tick: () => Promise<void>) {
  let inFlight = false;
  return async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      await tick();
    } finally {
      inFlight = false;
    }
  };
}

const COMMUNITY_CONTRIBUTORS_URL = "https://github.com/Red-Blink/dune-awakening-selfhost-docker/graphs/contributors";
const DUNE_DOCKER_WEBSITE_URL = "https://dunedocker.app/";
const DUNE_DOCKER_DOCS_URL = "https://docs.dunedocker.app/";
const DUNE_DOCKER_BASE_BUILDER_URL = "https://blueprints.dunedocker.app/";

function publicServerListingUrl(serverId: string) {
  return `${DUNE_DOCKER_WEBSITE_URL}server.html?id=${encodeURIComponent(serverId)}`;
}
const REDBLINK_DISCORD_URL = "https://discord.gg/duneawakeningdocker";
const REDBLINK_KOFI_URL = "https://ko-fi.com/redblink";

export function SidebarNavIndicators({ item, onlinePlayerCount, addonUpdatesAvailable }: { item: Tab; onlinePlayerCount: number; addonUpdatesAvailable: boolean }) {
  const visibleOnlinePlayerCount = Math.max(0, Math.floor(Number(onlinePlayerCount) || 0));
  if (item === "Players" && visibleOnlinePlayerCount > 0) {
    const label = `${visibleOnlinePlayerCount} player${visibleOnlinePlayerCount === 1 ? "" : "s"} online`;
    return <span className="sidebar-nav-indicators"><span className="sidebar-nav-count sidebar-nav-count-online" title={label} aria-label={label}>{visibleOnlinePlayerCount}</span></span>;
  }
  if (item === "Addons" && addonUpdatesAvailable) {
    return <span className="sidebar-nav-indicators"><span className="sidebar-nav-update-icon" title="Addon Update Available" aria-label="Addon Update Available"><Download size={14} strokeWidth={2.4} aria-hidden="true" /></span></span>;
  }
  return null;
}

export function useSidebarOnlineCount(authenticated: boolean) {
  const [sample, setSample] = useState({ count: 0, requestedAt: -1 });
  const reportOnlinePlayerCount = useCallback((count: number, requestedAt: number) => {
    setSample((current) => requestedAt >= current.requestedAt ? { count, requestedAt } : current);
  }, []);

  useEffect(() => {
    if (!authenticated) {
      setSample({ count: 0, requestedAt: -1 });
      return;
    }
    let cancelled = false;
    async function refreshOnlinePlayers() {
      const requestedAt = performance.now();
      try {
        const count = await playersApi.onlineCount();
        if (!cancelled) reportOnlinePlayerCount(count, requestedAt);
      } catch {
        // A failed refresh cannot tell us how many players are online.
      }
    }
    void refreshOnlinePlayers();
    const id = window.setInterval(refreshOnlinePlayers, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [authenticated, reportOnlinePlayerCount]);

  return { onlinePlayerCount: sample.count, reportOnlinePlayerCount };
}

function DiscordLogo({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path fill="currentColor" d="M20.3 4.4A18.4 18.4 0 0 0 15.8 3l-.2.4a13.1 13.1 0 0 1 4 2 14.2 14.2 0 0 0-5-1.5 14.8 14.8 0 0 0-5.2 0 14.2 14.2 0 0 0-5 1.5 13.1 13.1 0 0 1 4-2L8.2 3a18.4 18.4 0 0 0-4.5 1.4C.9 8.5.1 12.5.5 16.5A18.7 18.7 0 0 0 6 19.2l.7-.9a11.6 11.6 0 0 1-1.8-.9l.4-.3a13.2 13.2 0 0 0 13.4 0l.4.3a11.6 11.6 0 0 1-1.8.9l.7.9a18.7 18.7 0 0 0 5.5-2.7c.5-4.6-.8-8.5-3.2-12.1ZM8.4 14.2c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm7.2 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z" />
  </svg>;
}

function KofiLogo({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path fill="currentColor" d="M4.2 6.1h12.5c1.7 0 3 1.3 3 3v.3h.5a3.3 3.3 0 0 1 0 6.6h-.8a6.6 6.6 0 0 1-6 3.9H7.7A6.7 6.7 0 0 1 1 13.2V9.3c0-1.8 1.4-3.2 3.2-3.2Zm15.5 7.5h.5a1 1 0 0 0 0-2h-.5v2ZM8.6 9.4c-.8 0-1.5.6-1.5 1.5 0 2 3.5 4 3.8 4.1.3-.1 3.8-2.1 3.8-4.1 0-.9-.7-1.5-1.5-1.5-.8 0-1.5.5-2.3 1.4-.8-.9-1.5-1.4-2.3-1.4Z" />
  </svg>;
}

function AppFooter() {
  return (
    <footer className="app-footer">
      <div className="app-footer-credit">
        <Heart size={16} fill="currentColor" />
        <span>
          Created with love by RedBlink ·{" "}
          <a href={COMMUNITY_CONTRIBUTORS_URL} target="_blank" rel="noreferrer">Community Contributors</a>
        </span>
      </div>
      <div className="app-footer-directory">
        <a href={DUNE_DOCKER_WEBSITE_URL} target="_blank" rel="noreferrer">Public Server Directory</a>
        <span aria-hidden="true">·</span>
        <a href={DUNE_DOCKER_BASE_BUILDER_URL} target="_blank" rel="noreferrer">Base Builder</a>
        <span aria-hidden="true">·</span>
        <a href={DUNE_DOCKER_DOCS_URL} target="_blank" rel="noreferrer">Documentation</a>
      </div>
    </footer>
  );
}

export function App() {
  const [skin] = useSkinConfig();
  const [auth, setAuth] = useState(false);
  const [serverActivityEnabled, setServerActivityEnabled] = useState(false);
  const [password, setPassword] = useState("");
  // Tier 3 second factor (RFC §2.3/§4). All inert unless the server actually
  // asks for a code, so a console with CONSOLE_TOTP_ENABLED unset renders the
  // same single password field it always has.
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [totpRequired, setTotpRequired] = useState(false);
  const [recoveryAvailable, setRecoveryAvailable] = useState(false);
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [setupMode, setSetupMode] = useState<"enroll" | "resetup" | null>(null);
  const [settingsTotpOpen, setSettingsTotpOpen] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [credentialRevision, setCredentialRevision] = useState(0);
  // Tier 1 (Discord sign-in). Available only when the server reports the
  // OAuth application is fully configured; the button is otherwise absent.
  const [discordSignInAvailable, setDiscordSignInAvailable] = useState(false);
  const [discordPendingRestart, setDiscordPendingRestart] = useState(false);
  // Consume the Settings wizard's OAuth return marker once. Setup always
  // belongs in Settings, including returns from older setup links.
  const [discordSetupReturnMarker] = useState(() => {
    try {
      const value = window.sessionStorage.getItem("dune-console:discord-setup-return");
      if (value) window.sessionStorage.removeItem("dune-console:discord-setup-return");
      return value;
    } catch { return null; }
  });
  const [discordSetupRequested] = useState(() => Boolean(discordSetupReturnMarker) || new URLSearchParams(window.location.search).has("discordSetup"));
  // Read once (see discordSetupReturnMarker above), passed to SettingsPanel
  // to auto-expand its embedded Discord wizard on mount; SettingsPanel calls
  // onDiscordSetupAutoOpened() once it has, so a later remount (navigate away
  // from Settings and back) never re-triggers the auto-open.
  const [autoOpenDiscordSetup, setAutoOpenDiscordSetup] = useState(discordSetupRequested);
  const [showPasswordLogin, setShowPasswordLogin] = useState(false);
  // The server's expanded action grants drive every page and component.
  // Unknown, failed, and empty access never unlock the Console.
  const access = useConsoleAccess();
  const allowedActions = access.actions;
  const [accessRevision, setAccessRevision] = useState(0);
  // True once /api/auth/me has answered (success or failure). The first-run
  // setup gate below must not run before it: a tier without setup:read gets a
  // 403 from /api/setup/state, and treating that as "setup incomplete" traps
  // the session in a wizard it cannot use and cannot leave.
  const meLoaded = access.phase !== "loading";
  // True when /api/auth/me itself failed (transient network blip, 500) rather
  // than answered with zero actions. allowedActions.length is
  // 0 in BOTH cases, so the setup-gate effect below cannot tell "we know this
  // tier can reach nothing" from "we don't know anything" without this flag --
  // conflating them fell through to calling setupApi.state() blindly on a
  // read failure, 403'ing for exactly the moderator/player tiers the
  // known-empty-actions branch exists to protect from that same trap.
  const meFetchFailed = access.phase === "error";
  const userInfo = access.user;
  const allowedTabs = useMemo(() => ALL_TABS.filter(page => tabAllowedForTier(page, userInfo?.tier) && canOpenPage(page, access, discordSignInAvailable)), [access, discordSignInAvailable]);
  // The guided offer screen. Shown at most once, consumed the
  // moment a real Discord login (not password) lands with the marker
  // DiscordSetupWizard's own "done" step set right before its restart --
  // see the /api/auth/me effect below for where this actually fires.
  const [discordOfferMode, setDiscordOfferMode] = useState(false);
  const [autoOpenTwoFactorSetting, setAutoOpenTwoFactorSetting] = useState(false);
  const [tab, setTab] = useActiveTab();
  const [activeCustomPageId, setActiveCustomPageId] = useState("");
  // Bumped when a failure elsewhere (a restore that needs the game images)
  // sends the operator to Updates to install them. A nonce rather than a
  // boolean so a second failure re-triggers it after the first was handled.
  const [installGameFilesRequest, setInstallGameFilesRequest] = useState(0);
  // The one-shot Settings redirect for a reconfiguration Discord round-trip
  // (see discordSetupReturnMarker above) -- must run after useActiveTab so setTab
  // is already defined; deliberately outside any other effect's deps.
  useEffect(() => {
    if (discordSetupRequested) setTab("Settings");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot on mount
  }, []);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false);
  const [pinnedAddons, setPinnedAddons] = useState<PinnedAddon[]>(() => loadPinnedAddons());
  const [selectedPinnedAddonId, setSelectedPinnedAddonId] = useState("");
  const [addonUpdatesAvailable, setAddonUpdatesAvailable] = useState(false);
  const { onlinePlayerCount, reportOnlinePlayerCount } = useSidebarOnlineCount(Boolean(auth && meLoaded && !isPlayerTier(userInfo?.tier) && access.can("players:read")));
  const [status, setStatus] = useState("");
  const [readiness, setReadiness] = useState("");
  const [ports, setPorts] = useState("");
  const [doctor, setDoctor] = useState("");
  const [services, setServices] = useState("");
  const [selectedLogService, setSelectedLogService] = useState("gateway");
  const [baseFocusRequest, setBaseFocusRequest] = useState({ baseId: "", nonce: 0 });
  const [vehicleFocusRequest, setVehicleFocusRequest] = useState({ vehicleId: "", nonce: 0 });
  const [playerCombatFocus, setPlayerCombatFocus] = useState<{ playerId: string; playerName: string } | null>(null);
  const clearPlayerCombatFocus = useCallback(() => setPlayerCombatFocus(null), []);
  const [logs, setLogs] = useState("");
  const [task, setTask] = useState<Task | null>(null);
  const [backupRestoreTask, setBackupRestoreTask] = useState<Task | null>(null);
  const [homeTaskResult, setHomeTaskResult] = useState<HomeTaskResult | null>(null);
  const [storageCleanupResult, setStorageCleanupResult] = useState<HomeTaskResult | null>(null);
  const [serverConfigResult, setServerConfigResult] = useState<HomeTaskResult | null>(null);
  const [storageCleanupOperation, setStorageCleanupOperation] = useState<StorageCleanupOperation>("");
  const [funcomTokenResult, setFuncomTokenResult] = useState<HomeTaskResult | null>(() => loadPersistedFuncomTokenResult());
  const [homeRunningAction, setHomeRunningAction] = useState<"start" | "stop" | "restart" | "">("");
  const [homeRestartStarted, setHomeRestartStarted] = useState(false);
  // Lives here, not in HomePanel: status/readiness already survive a tab
  // switch, and component state would reset the age to zero on every remount --
  // which is what made every visit to Home flash "Updated 0s ago".
  const [homeSampledAtMs, setHomeSampledAtMs] = useState(0);
  const [stackVersionStatus, setStackVersionStatus] = useState<Record<string, string>>({ status: "Checking", current: "", latest: "" });
  const [installedBuild, setInstalledBuild] = useState({ version: "", qaPreviewSha: "" });
  const { version: installedVersion, qaPreviewSha } = installedBuild;
  const stackBadgeStatus = withInstalledVersion(access.can("updates:self-check") ? stackVersionStatus : { status: "Installed", current: "", latest: "" }, installedVersion);
  const stackVersionTitle = qaPreviewSha ? `QA Preview · ${qaPreviewSha}` : stackVersionButtonTitle(stackBadgeStatus);
  const stackActionStartedAt = useRef(0);
  const stackActionReadyPolls = useRef(0);
  const stackRestartLifecycle = useRef<RestartLifecycleState>(createRestartLifecycleState());
  const stackRestartSuccessAnnounced = useRef(false);
  const stackStatusLoadRef = useRef<Promise<HomeLoadResult> | null>(null);
  const [setupState, setSetupState] = useState<SetupState | null>(null);
  const [publicDirectoryStatus, setPublicDirectoryStatus] = useState<PublicDirectoryStatus | null>(null);
  const [setupStateLoaded, setSetupStateLoaded] = useState(false);
  const [setupJump, setSetupJump] = useState({ step: 0, nonce: 0 });
  const [redeploySetupOpen, setRedeploySetupOpen] = useState(false);
  const [error, setError] = useState("");
  const [confirmRequest, setConfirmRequest] = useState<ConfirmDialogRequest | null>(null);
  const setupComplete = Boolean(setupState?.files?.complete ?? (setupState?.files?.env && setupState?.files?.token && setupState?.files?.battlegroup));
  const firstRunSetup = auth && setupStateLoaded && !setupComplete;

  useEffect(() => {
    preloadPlayerAdminIconRailAssets();
  }, []);

  useEffect(() => {
    if (!activeCustomPageId) return;
    const stillExists = (skin.customPages || []).some((cp) => cp.id === activeCustomPageId);
    if (!stillExists) {
      setActiveCustomPageId("");
    }
  }, [activeCustomPageId, skin.customPages]);

  // /api/auth/state exposes the public build version without requiring a
  // session. Keep watching through the logged-out state too: a Console
  // rebuild clears the in-memory session, and disabling the watcher at that
  // moment would let the old bundle survive through the next login.
  useStaleBuildWatcher();

  useEffect(() => {
    if (!auth) { setConsoleAccess("loading"); return; }
    let cancelled = false;
    let pending = false;
    setConsoleAccess("loading");
    const refreshAccess = () => {
      if (pending) return;
      pending = true;
      return api<{ user: { id: string; username: string; displayName: string; tier: string; guildId: string }; allowedActions: string[] }>("/api/auth/me")
      .then((res) => {
        if (cancelled) return;
        if (!res.user || !Array.isArray(res.allowedActions) || !res.allowedActions.every(action => typeof action === "string")) throw new Error("Invalid access response.");
        setConsoleAccess("ready", { username: res.user.username, displayName: res.user.displayName || res.user.username, tier: res.user.tier }, res.allowedActions);
        // Consumed at most once, the first time a session lands
        // here with the marker present. "local-owner" is the server's own
        // literal fallback for a password/TOTP session's empty userId
        // (server.js /api/auth/me route) -- anything else is a real Discord
        // sign-in, which is what this offer specifically needs to have just
        // verified. A password login while the marker happens to be present
        // (an operator skipped Discord and used the fallback instead) just
        // silently consumes and drops it -- the offer would make no sense
        // there, since nothing about Discord was actually just proven live.
        try {
          const hasOfferMarker = window.sessionStorage.getItem("dune-console:discord-oauth-just-configured");
          if (hasOfferMarker) {
            window.sessionStorage.removeItem("dune-console:discord-oauth-just-configured");
            if (res.user.id && res.user.id !== "local-owner") setDiscordOfferMode(true);
          }
        } catch { /* sessionStorage unavailable -- the offer just never fires, no functional loss */ }
      })
      .catch(() => { if (!cancelled) setConsoleAccess("error"); })
      .finally(() => { pending = false; });
    };
    void refreshAccess();
    const timer = window.setInterval(refreshAccess, 30000);
    window.addEventListener("focus", refreshAccess);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener("focus", refreshAccess); };
  }, [auth, accessRevision]);

  useEffect(() => {
    if (access.phase === "ready" && allowedTabs.length && !allowedTabs.includes(tab)) {
      setRedeploySetupOpen(false);
      setTab(allowedTabs[0]);
    }
  }, [access.phase, allowedTabs, tab, setTab]);

  // A player never lands on a page the API refuses: a persisted tab from an
  // earlier session, or a deep link, falls back to Home once the tier is known.
  useEffect(() => {
    if (meLoaded && isPlayerTier(userInfo?.tier) && !tabAllowedForTier(tab, userInfo?.tier)) setTab("Home");
  }, [meLoaded, userInfo?.tier, tab, setTab]);

  useEffect(() => {
    const handleSessionExpired = () => {
      setCsrfToken(null);
      setAuth(false);
      setPassword("");
      setActiveCustomPageId("");
      setTab("Home");
      setMobileNavOpen(false);
      setRedeploySetupOpen(false);
      setConfirmRequest(null);
      setError(AUTH_SESSION_EXPIRED_MESSAGE);
      // Without this, an expiry landing while totpRequired/setupMode is set
      // leaves the login screen stuck -- no password field (totpRequired keeps
      // rendering the code/recovery field), or a dead-end setup screen with no
      // way back to plain login.
      setTotpRequired(false);
      setTotpCode("");
      setRecoveryCode("");
      setUseRecoveryCode(false);
      setRecoveryAvailable(false);
      setSetupMode(null);
      setSettingsTotpOpen(false);
    };
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
  }, []);

  useEffect(() => {
    savePinnedAddons(pinnedAddons);
  }, [pinnedAddons]);

  useEffect(() => {
    api<{ authenticated: boolean; csrfToken: string | null; scope?: string | null; serverActivity?: boolean; config?: { discordOAuthConfigured?: boolean; discordSetupPendingRestart?: boolean; ports?: Partial<ServerPorts>; port?: number; version?: string; qaPreviewSha?: string } }>("/api/auth/state").then((state) => {
      setServerActivityEnabled(state.serverActivity === true);
      // A reload or second tab during two-factor setup: the enrollment-scope
      // session is "authenticated" but can reach nothing except the setup
      // routes, so resume the setup screen instead of rendering a console
      // where every call is refused.
      if (state.authenticated && (state.scope === "enroll" || state.scope === "resetup")) {
        setCsrfToken(state.csrfToken);
        setSetupMode(state.scope);
        setServerPorts(state.config?.ports);
        setAdminPort(state.config?.port);
        setInstalledBuild({ version: String(state.config?.version || ""), qaPreviewSha: state.config?.qaPreviewSha || "" });
        return;
      }
      setAuth(state.authenticated);
      setDiscordSignInAvailable(Boolean(state.config?.discordOAuthConfigured));
      setDiscordPendingRestart(Boolean(state.config?.discordSetupPendingRestart));
      setCsrfToken(state.csrfToken);
      setServerPorts(state.config?.ports);
      setAdminPort(state.config?.port);
      setInstalledBuild({ version: String(state.config?.version || ""), qaPreviewSha: state.config?.qaPreviewSha || "" });
    }).catch(() => undefined).finally(() => setAuthReady(true));
  }, []);

  useEffect(() => {
    if (auth && tab === "Server Activity" && !serverActivityEnabled) setTab("Home");
  }, [auth, tab, serverActivityEnabled]);

  useEffect(() => {
    persistFuncomTokenResult(funcomTokenResult);
  }, [funcomTokenResult]);

  // Settings can enable or pause Discord after the initial bootstrap. Read
  // the effective server capability again on logout and when returning to
  // the login tab without changing authentication or enrollment state.
  useEffect(() => {
    if (auth) return;
    let active = true;
    async function refreshLoginMethods() {
      try {
        const state = await api<{ config?: { discordOAuthConfigured?: boolean; discordSetupPendingRestart?: boolean } }>("/api/auth/state");
        if (active) {
          setDiscordSignInAvailable(Boolean(state.config?.discordOAuthConfigured));
          setDiscordPendingRestart(Boolean(state.config?.discordSetupPendingRestart));
        }
      } catch { /* Keep the last known methods while reconnecting. */ }
    }
    void refreshLoginMethods();
    window.addEventListener("focus", refreshLoginMethods);
    return () => { active = false; window.removeEventListener("focus", refreshLoginMethods); };
  }, [auth]);

  useEffect(() => {
    if (!auth) {
      setSetupState(null);
      setSetupStateLoaded(false);
      setAddonUpdatesAvailable(false);
      setPublicDirectoryStatus(null);
      return;
    }
    if (!meLoaded) return;
    // Only query setup for an explicit grant. Permission lookup failures use
    // the access-error screen; they never unlock pages or first-run setup.
    if (meFetchFailed || !access.can("setup:read")) {
      // This tier can neither read nor run first-run setup (every /api/setup/*
      // route would 403), so there is nothing to gate on: treat setup as done
      // and render the console. The owner still sees the wizard on a fresh
      // install because owner holds setup:read.
      setSetupState({ files: { complete: true }, config: {} });
      setSetupStateLoaded(true);
      return;
    }
    let cancelled = false;
    setSetupStateLoaded(false);
    setupApi.state().then((state) => {
      if (cancelled) return;
      setSetupState(state);
      setSetupStateLoaded(true);
    }).catch((err) => {
      if (cancelled) return;
      setError(err instanceof Error ? err.message : String(err));
      setSetupStateLoaded(true);
    });
    return () => { cancelled = true; };
  }, [auth, meLoaded, meFetchFailed, allowedActions]);

  useEffect(() => {
    if (!auth || !meLoaded || isPlayerTier(userInfo?.tier) || !access.can("server:read")) return;
    let cancelled = false;
    const refreshDirectoryStatus = async () => {
      try {
        const next = await api<PublicDirectoryStatus>("/api/public-directory/status");
        if (!cancelled) setPublicDirectoryStatus(next);
      } catch {
        if (!cancelled) setPublicDirectoryStatus(null);
      }
    };
    void refreshDirectoryStatus();
    const timer = window.setInterval(refreshDirectoryStatus, 30000);
    window.addEventListener("public-directory-claim-changed", refreshDirectoryStatus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("public-directory-claim-changed", refreshDirectoryStatus);
    };
  }, [auth, meLoaded, userInfo?.tier, access]);

  useEffect(() => {
    if (!auth || !meLoaded || isPlayerTier(userInfo?.tier) || !access.can("addons:read")) return;
    let cancelled = false;
    const refreshAddonUpdates = async () => {
      try {
        const [catalog, installed] = await Promise.all([addonsApi.community(), addonsApi.installed()]);
        if (!cancelled) setAddonUpdatesAvailable(hasAddonUpdates(catalog.addons || [], installed.addons || []));
      } catch {
        if (!cancelled) setAddonUpdatesAvailable(false);
      }
    };
    void refreshAddonUpdates();
    const timer = window.setInterval(refreshAddonUpdates, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [auth, meLoaded, userInfo?.tier, access]);

  useEffect(() => {
    openConfirmDialog = (request) => setConfirmRequest(request);
    return () => {
      openConfirmDialog = null;
    };
  }, []);

  function closeConfirmDialog(outcome: ConfirmDialogOutcome) {
    const request = confirmRequest;
    setConfirmRequest(null);
    request?.resolve(outcome);
  }

  // Uses loginRequest, not post(), because every status this route returns
  // (200 authenticated/enrollmentRequired/resetupRequired, 401 wrong-password/
  // totpRequired/recoveryFailed, 429 rate-limited) is a real outcome to branch
  // on -- there is no session yet at login time, so the shared
  // session-expiry-on-401 handling used elsewhere would misrepresent all of them.
  async function login() {
    const body: Record<string, string> = { password };
    let codeAttempted = false;
    if (useRecoveryCode && recoveryCode) { body.recoveryCode = recoveryCode; codeAttempted = true; }
    else if (totpRequired && totpCode) { body.totpCode = totpCode; codeAttempted = true; }
    const { status, body: result } = await loginRequest(body);

    if (status === 200 && result.authenticated) {
      // The login response carries the config because /api/auth/state hides it
      // from signed-out callers.
      const loginConfig = result.config as { ports?: Partial<ServerPorts>; port?: number } | undefined;
      if (loginConfig) {
        setServerPorts(loginConfig.ports);
        setAdminPort(loginConfig.port);
      }
      setCsrfToken(String(result.csrfToken || ""));
      setServerActivityEnabled(result.serverActivity === true);
      setAuth(true);
      setTotpRequired(false);
      setTotpCode("");
      setRecoveryCode("");
      setUseRecoveryCode(false);
      setRecoveryAvailable(false);
      return;
    }
    if (status === 200 && (result.enrollmentRequired || result.resetupRequired)) {
      setCsrfToken(String(result.csrfToken || ""));
      setSetupMode(result.enrollmentRequired ? "enroll" : "resetup");
      return;
    }
    if (status === 401 && result.totpRequired) {
      setTotpRequired(true);
      setRecoveryAvailable(Boolean(result.recoveryAvailable));
      // The server returns this identical shape both right after a correct
      // password (no code submitted yet -- not a failure, just one more
      // step) and after a WRONG code is submitted (a real failure) -- the
      // only way to tell them apart is whether THIS request actually
      // included a code. Throwing unconditionally rendered both through the
      // same shared, red-styled .error paragraph used for genuine failures,
      // which at a glance looked identical to the password having been
      // rejected. Only throw for the real failure;
      // the neutral first-time prompt is shown by the login-totp-hint
      // paragraph below instead.
      if (codeAttempted) throw new Error(String(result.error || "That code was not accepted."));
      setError("");
      return;
    }
    if (status === 401 && result.recoveryFailed) {
      throw new Error(String(result.error || "That recovery code was not accepted."));
    }
    throw new Error(String(result.error || "Sign-in failed."));
  }

  // After enrollment/re-setup the server invalidates that session and requires a
  // fresh, normal password+TOTP login (RFC §4) -- return to the plain login form
  // rather than assuming success.
  function afterTotpSetup() {
    // Also used as onCancel ("Back to sign in"): every OTHER terminal branch
    // of this flow (a confirmed enrollment, a 409 already-configured) ends the
    // server-side enrollment session; leaving via Cancel used to skip that,
    // so the session (and any pending secret on it) stayed live for the rest
    // of its TTL (review finding).
    void post("/api/auth/logout").catch(() => { /* best effort -- proceed to login either way */ });
    setSetupMode(null);
    setPassword("");
    setTotpCode("");
    setRecoveryCode("");
    setTotpRequired(false);
    setUseRecoveryCode(false);
    setCsrfToken(null);
    // Owner-initiated enrollment (Settings -> Two-Factor Authentication, issue
    // #665) reaches this function while `auth` is still true from the normal
    // session it started in -- forced first-login enrollment never had this
    // problem (auth was always false at this point). Without this, cancelling
    // or completing setup left the app trying to render the authenticated
    // shell against a session the server just invalidated above.
    setAuth(false);
  }

  async function doLogout() {
    setSettingsTotpOpen(false);
    try {
      await post("/api/auth/logout");
    } catch {
      // Return to the sign-in screen even if server-side session cleanup fails.
    }
    setCsrfToken(null);
    setAuth(false);
    setConsoleAccess("loading");
    setPassword("");
    setTab("Home");
    setMobileNavOpen(false);
    setTask(null);
    setHomeTaskResult(null);
    setFuncomTokenResult(null);
    setLogs("");
    setServices("");
  }

  async function logoutAfterPasswordChange() {
    try {
      await post("/api/auth/logout");
    } catch {
      // The password already changed; return to login even if session cleanup fails.
    }
    setCsrfToken(null);
    setAuth(false);
    setPassword("");
    setTab("Home");
  }

  async function safe(action: () => Promise<void>) {
    setError("");
    try { await action(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }

  // `fresh` is forwarded to the API to bypass its status cache. The in-flight
  // dedupe below is deliberately not keyed on it: a cached read already in
  // flight is fine to share, and the restart lifecycle re-polls on its own
  // interval anyway.
  const loadStackStatus = useCallback(async (options: { fresh?: boolean } = {}) => {
    if (stackStatusLoadRef.current) return stackStatusLoadRef.current;
    stackStatusLoadRef.current = (async () => {
      setError("");
      const [nextStatus, nextReadiness] = await Promise.allSettled([
        withTimeout(serverApi.status({ fresh: options.fresh }), 90000, "Server status check timed out."),
        withTimeout(serverApi.readiness({ fresh: options.fresh }), 90000, "Readiness check timed out.")
      ]);
      const result: HomeLoadResult = { statusLoaded: false, readinessLoaded: false, statusError: "", readinessError: "", statusText: "", readinessText: "", sampledAtMs: 0 };
      if (nextStatus.status === "fulfilled") {
        setStatus(nextStatus.value.stdout);
        result.statusText = nextStatus.value.stdout;
        result.statusLoaded = true;
        // The server stamps when the command actually ran. Fall back to now for
        // an older API that does not send it, so the age is never negative.
        result.sampledAtMs = Date.parse(nextStatus.value.sampledAt || "") || Date.now();
      } else {
        result.statusError = nextStatus.reason instanceof Error ? nextStatus.reason.message : String(nextStatus.reason);
      }
      if (nextReadiness.status === "fulfilled") {
        if (!result.sampledAtMs) result.sampledAtMs = Date.parse(nextReadiness.value.sampledAt || "") || Date.now();
        const readinessText = nextReadiness.value.stdout || nextReadiness.value.stderr || "";
        result.readinessText = readinessText;
        setReadiness(readinessText);
        result.readinessLoaded = Number(nextReadiness.value.exitCode || 0) === 0;
        if (!result.readinessLoaded) result.readinessError = nextReadiness.value.stderr || nextReadiness.value.stdout || "Readiness checks are not ready yet.";
      } else {
        result.readinessError = nextReadiness.reason instanceof Error ? nextReadiness.reason.message : String(nextReadiness.reason);
      }
      return result;
    })().finally(() => {
      stackStatusLoadRef.current = null;
    });
    return stackStatusLoadRef.current;
  }, []);

  useEffect(() => {
    if (!homeRunningAction) return;
    stackActionStartedAt.current = Date.now();
    stackActionReadyPolls.current = 0;
    stackRestartLifecycle.current = createRestartLifecycleState();
    stackRestartSuccessAnnounced.current = false;
    setHomeRestartStarted(false);
    let active = true;
    async function refreshRunningAction() {
      const result = await loadRunningActionStatus(loadStackStatus, setHomeSampledAtMs).catch(() => null);
      if (!active || !result) return;
      const statusText = result.statusText;
      const readinessText = result.readinessText;
      const elapsedMs = Date.now() - stackActionStartedAt.current;
      if (homeRunningAction === "restart") {
        stackRestartLifecycle.current = advanceRestartLifecycle(stackRestartLifecycle.current, statusText, readinessText);
      }
      const restartReady = isRestartLifecycleReady(homeRunningAction, stackRestartLifecycle.current);
      if (homeRunningAction === "stop" && isHomeStopComplete(statusText, readinessText)) {
        setHomeTaskResult({ status: "stopped", title: "Battlegroup Stopped" });
        setHomeRunningAction("");
      } else if (homeRunningAction === "restart" && restartReady) {
        setHomeRestartStarted(true);
        if (!stackRestartSuccessAnnounced.current) {
          stackRestartSuccessAnnounced.current = true;
          setHomeTaskResult({ status: "succeeded", title: "Battlegroup Restarted Successfully" });
        }
        if (isHomeActionComplete(statusText, readinessText, elapsedMs)) setHomeRunningAction("");
      } else if (homeRunningAction === "start" && elapsedMs >= 8000 && isHomeActionComplete(statusText, readinessText, elapsedMs)) {
        stackActionReadyPolls.current += 1;
        if (stackActionReadyPolls.current >= 2) {
          setHomeTaskResult({ status: "succeeded", title: "Battlegroup Started Successfully" });
          setHomeRunningAction("");
        } else {
          setHomeTaskResult(stackActionPendingResult(homeRunningAction, "confirming"));
        }
      } else if (homeRunningAction === "start" || homeRunningAction === "restart") {
        stackActionReadyPolls.current = 0;
      }
    }
    const tick = skipWhileInFlight(refreshRunningAction);
    const id = window.setInterval(tick, 3000);
    tick();
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [homeRunningAction, loadStackStatus]);

  useEffect(() => {
    if (homeRunningAction !== "restart") setHomeRestartStarted(false);
  }, [homeRunningAction]);

  useEffect(() => {
    if (!homeTaskResult || homeTaskResult.status === "running") return;
    const id = window.setTimeout(() => setHomeTaskResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [homeTaskResult?.status, homeTaskResult?.title]);

  useEffect(() => {
    if (homeTaskResult?.status === "succeeded" && /restart/i.test(homeTaskResult.title || "")) {
      stackRestartSuccessAnnounced.current = true;
    }
  }, [homeTaskResult?.status, homeTaskResult?.title]);

  useEffect(() => {
    if (!auth || !setupComplete || !meLoaded || isPlayerTier(userInfo?.tier) || !access.can("updates:self-check")) return;
    let cancelled = false;
    void (async () => {
      try {
        const final = await waitForTaskSilently((await updatesApi.checkStack()).task);
        if (!cancelled) setStackVersionStatus((previous) => preferKnownVersions(previous, parseUpdateTask(final)));
      } catch {
        if (!cancelled) setStackVersionStatus((previous) => preferKnownVersions(previous, { status: "Unavailable", current: "", latest: "" }));
      }
    })();
    return () => { cancelled = true; };
  }, [auth, setupComplete, meLoaded, userInfo?.tier, access]);

  if (setupMode) {
    return <TotpSetupScreen mode={setupMode} onComplete={afterTotpSetup} onCancel={afterTotpSetup} />;
  }

  if (!authReady) return <main className="login-screen"><section className="login-panel"><h1>Dune Docker Console</h1><p className="loading-dots">Checking Your Session</p></section></main>;

  if (auth && discordOfferMode && access.can("settings:read")) {
    return <DiscordMigrationOffer
      onReview={() => { setDiscordOfferMode(false); setTab("Settings"); setAutoOpenTwoFactorSetting(true); }}
      onDismiss={() => setDiscordOfferMode(false)}
    />;
  }

  if (!auth) {
    const passwordFields = totpRequired ? (
      <div className="login-password-fields">
        <p className="login-totp-hint muted">
          {useRecoveryCode ? "Enter one of your saved recovery codes." : "Enter the code from your authenticator app to finish signing in."}
        </p>
        {useRecoveryCode ? (
          <input
            type="text"
            id="login-recovery-code"
            name="login-recovery-code"
            aria-label="Recovery code"
            autoComplete="one-time-code"
            value={recoveryCode}
            onChange={(event) => setRecoveryCode(event.target.value)}
            placeholder="Recovery code"
            autoFocus
          />
        ) : (
          <input
            type="text"
            id="login-totp-code"
            name="login-totp-code"
            aria-label="Authenticator code"
            autoComplete="one-time-code"
            inputMode="numeric"
            value={totpCode}
            onChange={(event) => setTotpCode(event.target.value)}
            placeholder="Authenticator code"
            autoFocus
          />
        )}
        <button type="submit" className="login-submit-button">Sign In</button>
        {recoveryAvailable && (
          <button
            type="button"
            className="login-password-toggle"
            onClick={() => { setUseRecoveryCode(!useRecoveryCode); setTotpCode(""); setRecoveryCode(""); }}
          >
            {useRecoveryCode ? "Use your authenticator instead" : "Lost access to your authenticator?"}
          </button>
        )}
      </div>
    ) : (
      <div className="login-password-fields">
        <NamedInput type="password" id="login-admin-password" name="login-admin-password" aria-label="Admin password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Admin Password" />
        <button type="submit" className="login-submit-button">Sign In</button>
      </div>
    );
    return (
      <main className="login-screen">
        <ConsoleLanguageObserver />
        <form className="login-panel" onSubmit={(event) => { event.preventDefault(); void safe(login); }}>
          <h1>Dune Docker Console</h1>
          <img className="login-logo" src="/dune-docker-logo.png" alt="Dune Docker Console logo" />
          <p>Beyond the Dunes, Every Choice Shapes the Future</p>
          {/* Configured Discord sign-in remains available here. Configuration
              itself is managed by the owner in Settings. */}
          {discordSignInAvailable && !totpRequired ? (
            <>
              <a className="login-discord-button login-discord-button-primary" href="/api/auth/discord/start">
                <DiscordLogo size={19} aria-hidden="true" /> Sign In With Discord
              </a>
              <a className="login-password-toggle login-discord-switch" href="/api/auth/discord/start?interactive=1">Use a Different Discord Account</a>
              <button type="button" className="login-password-toggle" aria-expanded={showPasswordLogin} onClick={() => setShowPasswordLogin(!showPasswordLogin)}>
                <ShieldCheck size={14} aria-hidden="true" />{showPasswordLogin ? "Hide Password Form" : "Use Console Password"}
              </button>
              {showPasswordLogin && passwordFields}
            </>
          ) : (
            <>
              {passwordFields}
              {!totpRequired && discordPendingRestart && <p className="muted">Restart the Console to enable Discord sign in.</p>}
            </>
          )}
          {error && <p className="error" role="alert">{error === AUTH_SESSION_EXPIRED_MESSAGE
            ? <>Your browser login session expired.<br />Sign in again to continue.</>
            : error}</p>}
        </form>
      </main>
    );
  }

  if (!setupStateLoaded) {
    return (
      <main className="login-screen">
        <section className="login-panel">
          <h1>Dune Docker Console</h1>
          <p role="status" className="loading-dots">Loading Console</p>
        </section>
      </main>
    );
  }

  if (!meLoaded || meFetchFailed) return <main className="login-screen"><section className="login-panel"><h1>Dune Docker Console</h1><p role="status">{meFetchFailed ? "Your access could not be loaded. Try again to continue." : "Checking Your Access"}</p>{meFetchFailed && <button type="button" onClick={() => setAccessRevision(value => value + 1)}>Try Again</button>}<button type="button" className="login-password-toggle" onClick={() => { void doLogout(); }}>Sign Out</button></section></main>;

  if (firstRunSetup) {
    return (
      <div className="app-shell setup-only-shell">
        <ConsoleLanguageObserver />
        <main className="home-main setup-main">
          <div className="home-backdrop" aria-hidden="true">
            <span className="home-sand-fine" />
            <span className="home-sand-near" />
          </div>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <SetupWizard
            initialStep={setupJump.step}
            jumpNonce={setupJump.nonce}
            mode="first-run"
            onSetupComplete={async () => {
              const state = await setupApi.state();
              setSetupState(state);
              if (state.files?.complete ?? (state.files?.env && state.files?.token && state.files?.battlegroup)) setTab("Home");
            }}
          />
          <AppFooter />
        </main>
      </div>
    );
  }

  const activeCustomDashboard = activeCustomPageId && !isPlayerTier(userInfo?.tier)
    ? (skin.customPages || []).find((cp) => cp.id === activeCustomPageId) || null
    : null;
  const visibleTitle = redeploySetupOpen ? "Redeploy" : activeCustomDashboard ? activeCustomDashboard.title : tab;
  const visibleSubtitle = redeploySetupOpen
    ? "Update setup values and redeploy your Dune server."
    : activeCustomDashboard
      ? activeCustomDashboard.subtitle
      : skin.design.customBrandSubtitle?.trim() || "Run and manage your self-hosted Dune server from the browser.";
  const brandTitle = skin.design.customBrandTitle?.trim() || "Dune Docker Console";
  const renderedNavGroups = skin.id === "default" && (!skin.customPages || skin.customPages.length === 0)
    ? navGroups.map((g) => ({
        id: g.title,
        title: g.title,
        showCommunityLinks: g.title === "Community",
        items: g.items.map((item) => ({ tab: item.tab as string, label: item.tab as string, icon: item.icon, isCustom: false }))
      }))
    : skin.navigation
        .filter((g) => !g.hidden)
        .map((g) => ({
          id: g.id,
          title: g.title,
          showCommunityLinks: g.showCommunityLinks ?? g.id === "community",
          items: g.items
            .filter((item) => !item.hidden)
            .map((item) => {
              const isCustom = item.tab.startsWith("custom:");
              return {
                tab: item.tab,
                label: item.customLabel?.trim() || item.tab,
                icon: isCustom ? <LayoutDashboard size={18} /> : NAV_ICON_BY_TAB.get(item.tab as Tab) || <LayoutDashboard size={18} />,
                isCustom,
              };
            })
        }));

  // A custom skin lists its own menu, so apply the same page access to it.
  const visibleNavGroups = renderedNavGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => item.isCustom
        ? !isPlayerTier(userInfo?.tier)
        : allowedTabs.includes(item.tab as Tab) && (item.tab !== "Storage" || isPlayerTier(userInfo?.tier))),
    }))
    .filter((group) => group.showCommunityLinks || group.items.length > 0);

  const closeMobileNav = () => setMobileNavOpen(false);
  const closeLanguagePicker = () => {
    setLanguagePickerOpen(false);
    if (tab === "Language") setTab("Home");
  };

  const renderDashboardWidgetById = (widgetId: string) => {
    // A dashboard can embed any page's widget, so apply that page's access here.
    const sourcePage = GLOBAL_WIDGET_CATALOG.find((entry) => entry.id === widgetId)?.sourcePage;
    if (isPlayerTier(userInfo?.tier) || !allowedTabs.includes(sourcePage as Tab)) return null;
    const prefix = widgetId.split(".")[0];
    if (prefix === "home") {
      return (
        <div className={`skin-embedded-source skin-embedded-single-${widgetId.replace(".", "-")}`}>
          <HomePanel
            status={status}
            readiness={readiness}
            taskResult={homeTaskResult}
            setTaskResult={setHomeTaskResult}
            funcomTokenResult={funcomTokenResult}
            setFuncomTokenResult={setFuncomTokenResult}
            runningAction={homeRunningAction}
            restartStartObserved={homeRestartStarted}
            setRunningAction={setHomeRunningAction}
            onLoad={loadStackStatus}
            confirmAction={confirmDialog}
            restartGate={restartGateChoice}
            sampledAtMs={homeSampledAtMs}
            setSampledAtMs={setHomeSampledAtMs}
            onNavigate={(nextTab) => {
              setRedeploySetupOpen(false);
              setSelectedPinnedAddonId("");
              setActiveCustomPageId("");
              setTab(nextTab);
            }}
          />
        </div>
      );
    }
    if (prefix === "server") {
      return (
        <div className={`skin-embedded-source skin-embedded-single-${widgetId.replace(".", "-")}`}>
          <ServerPanel
            setTask={setTask}
            setStatus={setStatus}
            status={status}
            setReadiness={setReadiness}
            setPorts={setPorts}
            setDoctor={setDoctor}
            ports={ports}
            readiness={readiness}
            doctor={doctor}
            storageCleanupResult={storageCleanupResult}
            serverConfigResult={serverConfigResult}
            setServerConfigResult={setServerConfigResult}
            setStorageCleanupResult={setStorageCleanupResult}
            storageCleanupOperation={storageCleanupOperation}
            setStorageCleanupOperation={setStorageCleanupOperation}
            taskResult={homeTaskResult}
            setTaskResult={setHomeTaskResult}
            funcomTokenResult={funcomTokenResult}
            setFuncomTokenResult={setFuncomTokenResult}
            runningAction={homeRunningAction}
            restartStartObserved={homeRestartStarted}
            setRunningAction={setHomeRunningAction}
            onError={setError}
            confirmAction={confirmDialog}
            restartGate={restartGateChoice}
            onRedeploy={() => {
              setSetupJump((current) => ({ step: 0, nonce: current.nonce + 1 }));
              setSelectedPinnedAddonId("");
              setActiveCustomPageId("");
              setRedeploySetupOpen(true);
            }}
          />
        </div>
      );
    }
    if (prefix === "settings") {
      return (
        <div className={`skin-embedded-source skin-embedded-single-${widgetId.replace(".", "-")}`}>
          <LazyTabBoundary label="Loading Settings">
            <SettingsPanel
              onPasswordChanged={logoutAfterPasswordChange}
              publicListingUrl={publicDirectoryStatus?.serverId ? publicServerListingUrl(publicDirectoryStatus.serverId) : undefined}
              confirmAction={confirmDialog}
              onTotpEnrollmentStarted={() => setSettingsTotpOpen(true)}
              credentialRevision={credentialRevision}
              onOpenAccessControl={() => { setActiveCustomPageId(""); setTab("Access Control"); }}
            />
          </LazyTabBoundary>
        </div>
      );
    }
    if (prefix === "admin") {
      return (
        <div className={`skin-embedded-source skin-embedded-single-${widgetId.replace(".", "-")}`}>
          <LazyTabBoundary label="Loading Admin Tools">
            <AdminToolsPanel onError={setError} confirmAction={confirmDialog} />
          </LazyTabBoundary>
        </div>
      );
    }
    if (prefix === "backups") {
      return (
        <div className={`skin-embedded-source skin-embedded-single-${widgetId.replace(".", "-")}`}>
          <LazyTabBoundary label="Loading Backups">
            <BackupsPanel
              backupRestoreTask={backupRestoreTask}
              setBackupRestoreTask={setBackupRestoreTask}
              onError={setError}
              confirmAction={confirmDialog}
              chooseBackupIdentity={chooseBackupIdentity}
              chooseAuditLogAction={chooseAuditLogAction}
              onInstallGameFiles={() => {
                setInstallGameFilesRequest((current) => current + 1);
                setActiveCustomPageId("");
                setTab("Updates");
              }}
              chooseImportConflict={chooseImportConflict}
              waitForTask={waitForTaskSilently}
              waitForTaskWithUpdates={waitForTaskWithUpdates}
              withTimeout={withTimeout}
              toHourMinuteTime={toHourMinuteTime}
              sanitizeTimeInput={sanitizeTimeInput}
              isValidHourMinuteTime={isValidHourMinuteTime}
              commandStatusSummary={commandStatusSummary}
              taskTechnicalDetails={taskTechnicalDetails}
              isTerminalTask={isTerminalTask}
            />
          </LazyTabBoundary>
        </div>
      );
    }
    if (prefix === "database") {
      return (
        <div className={`skin-embedded-source skin-embedded-single-${widgetId.replace(".", "-")}`}>
          <LazyTabBoundary label="Loading Database">
            <DatabasePanel embeddedWidgetId={widgetId} />
          </LazyTabBoundary>
        </div>
      );
    }
    if (widgetId === "panel.players") {
      return (
        <LazyTabBoundary label="Loading Players">
          <PlayersPanel
            onError={setError}
            onOnlineCount={reportOnlinePlayerCount}
            confirmAction={confirmDialog}
            onOpenBase={(baseId) => {
              setBaseFocusRequest((current) => ({ baseId, nonce: current.nonce + 1 }));
              setActiveCustomPageId("");
              setTab("Bases");
            }}
            renderCharacterAdmin={(props) => (
              <LazyTabBoundary label="Loading Player Details">
                <CharacterAdminUI
                  {...props}
                  onError={setError}
                  confirmAction={confirmDialog}
                  waitForTask={waitForTaskSilently}
                  formatMutationResult={formatMutationResult}
                  restartGate={restartGateChoice}
                />
              </LazyTabBoundary>
            )}
          />
        </LazyTabBoundary>
      );
    }
    if (widgetId === "panel.guilds") {
      return <LazyTabBoundary label="Loading Guilds"><GuildsPanel onError={setError} confirmAction={confirmDialog} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.bases") {
      return <LazyTabBoundary label="Loading Bases"><BasesPage onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} formatMutationResult={formatMutationResult} focusRequest={baseFocusRequest} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.vehicles") {
      return <LazyTabBoundary label="Loading Vehicles"><VehiclesPanel onError={setError} confirmAction={confirmDialog} formatMutationResult={formatMutationResult} focusRequest={vehicleFocusRequest} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.exchange") {
      return <LazyTabBoundary label="Loading Market Board"><ExchangePanel onError={setError} confirmAction={confirmDialog} formatMutationResult={formatMutationResult} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.landsraad") {
      return <LazyTabBoundary label="Loading Landsraad"><LandsraadPanel onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.liveMap") {
      return (
        <LazyTabBoundary label="Loading Live Map">
          <LiveMapPanel
            onError={setError}
            confirmAction={confirmDialog}
            waitForTask={waitForTaskSilently}
            taskTechnicalDetails={taskTechnicalDetails}
            onOpenBase={(baseId) => {
              setBaseFocusRequest((current) => ({ baseId, nonce: current.nonce + 1 }));
              setActiveCustomPageId("");
              setTab("Bases");
            }}
            onOpenVehicle={(vehicleId) => {
              setVehicleFocusRequest((current) => ({ vehicleId, nonce: current.nonce + 1 }));
              setActiveCustomPageId("");
              setTab("Vehicles");
            }}
          />
        </LazyTabBoundary>
      );
    }
    if (widgetId === "panel.maps") {
      return <LazyTabBoundary label="Loading Maps"><MapsPanel onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} confirmSettingsRestart={confirmSettingsRestart} waitForTaskWithUpdates={waitForTaskWithUpdates} taskTechnicalDetails={taskTechnicalDetails} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.carePackage") {
      return <LazyTabBoundary label="Loading Care Package"><CarePackagePanel onError={setError} confirmAction={confirmDialog} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.addons") {
      return <LazyTabBoundary label="Loading Addons"><AddonsPanel pinnedAddons={pinnedAddons} setPinnedAddons={setPinnedAddons} selectedAddonId={selectedPinnedAddonId} clearSelectedAddon={() => setSelectedPinnedAddonId("")} setAddonUpdateAvailable={setAddonUpdatesAvailable} confirmAction={confirmDialog} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.logs") {
      return <LazyTabBoundary label="Loading Logs"><LogsPanel selectedService={selectedLogService} setSelectedService={setSelectedLogService} text={logs} setText={setLogs} onError={setError} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.chat") {
      return <LazyTabBoundary label="Loading Chat"><ChatPanel onError={setError} /></LazyTabBoundary>;
    }
    if (widgetId === "panel.updates") {
      return (
        <LazyTabBoundary label="Loading Updates">
          <UpdatesPanel
            installGameFilesRequest={installGameFilesRequest}
            onInstallGameFilesHandled={() => setInstallGameFilesRequest(0)}
            onStackStatus={setStackVersionStatus}
            installedConsoleVersion={installedVersion}
            confirmAction={confirmDialog}
            waitForTask={waitForTaskSilently}
            parseKeyValueText={parseKeyValueText}
            formatTimerStatus={formatTimerStatus}
            commandStatusSummary={commandStatusSummary}
            taskTechnicalDetails={taskTechnicalDetails}
            formatResultTitle={formatResultTitle}
            formatResultMessage={formatResultMessage}
          />
        </LazyTabBoundary>
      );
    }
    return null;
  };

  return (
    <div className="app-shell">
      <ConsoleLanguageObserver />
      <aside className="sidebar" onKeyDown={(event) => dismissNavigation(event, mobileNavOpen, closeMobileNav)}>
        <div className="sidebar-brand">
          <button disabled={!allowedTabs.includes("Home")} className="sidebar-home-button" type="button" onClick={() => { setRedeploySetupOpen(false); setActiveCustomPageId(""); setTab("Home"); closeMobileNav(); }} title="Open Home">
            <h1>{brandTitle}</h1>
          </button>
          <button disabled={!allowedTabs.includes("Updates")} type="button" className={`stack-version-button${qaPreviewSha ? " stack-version-button-qa" : ""}`} title={stackVersionTitle} aria-label={qaPreviewSha ? `Open Updates · ${stackVersionTitle}` : stackVersionTitle} onClick={() => { setRedeploySetupOpen(false); setActiveCustomPageId(""); setTab("Updates"); closeMobileNav(); }}>
            {qaPreviewSha ? "QA Preview" : stackVersionButtonLabel(stackBadgeStatus)}
          </button>
          <button
            className="sidebar-menu-toggle"
            type="button"
            aria-controls="console-navigation"
            aria-expanded={mobileNavOpen}
            aria-label={mobileNavOpen ? "Close navigation" : "Open navigation"}
            onClick={() => setMobileNavOpen((open) => !open)}
          >{mobileNavOpen ? <X size={20} /> : <Menu size={20} />}</button>
        </div>
        {userInfo && (
          <section className="sidebar-user" aria-label="Signed-in Account">
            <span className="sidebar-user-identity">
              <UserRound size={22} aria-hidden="true" />
              <span className="sidebar-user-details"><span className="sidebar-user-name" title={userInfo.username}>{userInfo.displayName || userInfo.username || "Administrator"}</span></span>
            </span>
            <div className="sidebar-user-meta">
              <span className={`sidebar-user-tier tier-${userInfo.tier}`}>Role: {userInfo.tier.charAt(0).toUpperCase() + userInfo.tier.slice(1)}</span>
            </div>
            <button className="sidebar-logout" type="button" title="Sign Out" onClick={() => { void doLogout(); }}><LogOut size={16} aria-hidden="true" /><span>Sign Out</span></button>
          </section>
        )}
        <nav id="console-navigation" className={`sidebar-nav ${mobileNavOpen ? "mobile-open" : ""}`}>
          {visibleNavGroups.map((group) => (
            <section className="sidebar-nav-group" key={group.id} aria-label={group.title}>
              <p className="sidebar-nav-heading">{group.title}</p>
              {group.items.filter((item) => item.tab !== "Server Activity" || serverActivityEnabled).map((item) => {
                const isItemActive = activeCustomPageId
                  ? activeCustomPageId === item.tab
                  : tab === item.tab && (!selectedPinnedAddonId || item.tab !== "Addons");
                return (
                <Fragment key={item.tab}>
                  <button className={isItemActive ? "active" : ""} aria-current={isItemActive ? "page" : undefined} title={item.label} onClick={() => {
                    setRedeploySetupOpen(false);
                    setSelectedPinnedAddonId("");
                    if (item.isCustom) {
                      setActiveCustomPageId(item.tab);
                    } else {
                      setActiveCustomPageId("");
                      setTab(item.tab as Tab);
                    }
                    closeMobileNav();
                  }}><span className="sidebar-nav-main">{item.icon}<span>{item.label}</span></span>{!item.isCustom && <SidebarNavIndicators item={item.tab as Tab} onlinePlayerCount={onlinePlayerCount} addonUpdatesAvailable={addonUpdatesAvailable} />}</button>
                  {item.tab === "Addons" && pinnedAddons.length > 0 && <div className="sidebar-addon-children">
                    {pinnedAddons.map((addon) => (
                      <button key={addon.id} className={!activeCustomPageId && tab === "Addons" && selectedPinnedAddonId === addon.id ? "active" : ""} onClick={() => {
                        setRedeploySetupOpen(false);
                        setActiveCustomPageId("");
                        setSelectedPinnedAddonId(addon.id);
                        setTab("Addons");
                        closeMobileNav();
                      }}>{addon.name}</button>
                    ))}
                  </div>}
                </Fragment>
                );
              })}
              {group.showCommunityLinks && (
                <>
                  <a className="sidebar-request-button" href={REDBLINK_DISCORD_URL} target="_blank" rel="noreferrer"><span className="sidebar-nav-main"><MessageCircle size={18} aria-hidden="true" /><span>Requests</span></span><ExternalLink className="sidebar-external-link" size={14} aria-hidden="true" /></a>
                  <a className="sidebar-request-button" href={REDBLINK_DISCORD_URL} target="_blank" rel="noreferrer"><span className="sidebar-nav-main"><Bug size={18} aria-hidden="true" /><span>Report Issues</span></span><ExternalLink className="sidebar-external-link" size={14} aria-hidden="true" /></a>
                  <a className="sidebar-request-button" href={REDBLINK_DISCORD_URL} target="_blank" rel="noreferrer"><span className="sidebar-nav-main"><CircleHelp size={18} aria-hidden="true" /><span>Get Help</span></span><ExternalLink className="sidebar-external-link" size={14} aria-hidden="true" /></a>
                </>
              )}
            </section>
          ))}
        </nav>
      </aside>
      <main className={!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Home") && tab === "Home" ? "home-main" : undefined}>
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Home") && tab === "Home" && (
          <div className="home-backdrop" aria-hidden="true">
            <span className="home-sand-fine" />
            <span className="home-sand-near" />
          </div>
        )}
        <header className="topbar">
          <div>
            <strong>{visibleTitle}</strong>
            <span>{visibleSubtitle}</span>
          </div>
          <div className="topbar-links" aria-label="Community links">
            {publicDirectoryStatus?.mode === "public" && publicDirectoryStatus.serverId && <a
              className={`listing-claim-badge ${publicDirectoryStatus.listingClaimed ? "claimed" : "unclaimed"}`}
              href={publicServerListingUrl(publicDirectoryStatus.serverId)}
              target="_blank"
              rel="noreferrer"
              title="Open Public Server Listing"
            >{publicDirectoryStatus.listingClaimed ? "Claimed Listing" : "Unclaimed Listing"}</a>}
            <button
              className="community-button language-shortcut"
              type="button"
              title="Console Language"
              aria-label="Console Language"
              aria-haspopup="dialog"
              aria-expanded={languagePickerOpen || tab === "Language"}
              onClick={() => {
                setLanguagePickerOpen(true);
                closeMobileNav();
              }}
            ><Globe size={19} aria-hidden="true" /></button>
            {(languagePickerOpen || (!activeCustomDashboard && tab === "Language")) && (
              <LazyDialogBoundary label="Loading Language" onDismiss={closeLanguagePicker}>
                <LanguagePanel onClose={closeLanguagePicker} />
              </LazyDialogBoundary>
            )}
            <ThemeLauncher onOpen={closeMobileNav} />
            <SkinStudioLauncher onOpen={closeMobileNav} />
            <a className="community-button discord" href={REDBLINK_DISCORD_URL} target="_blank" rel="noreferrer" title="Join Discord"><span>Join Discord</span><DiscordLogo size={19} /></a>
            <a className="community-button support" href={REDBLINK_KOFI_URL} target="_blank" rel="noreferrer" title="Support Project"><span>Support Project</span><KofiLogo size={19} /></a>
          </div>
        </header>
        {error && <div className="error-banner" role="alert">{error}</div>}
        {!allowedTabs.length && <section className="panel"><h2>No Pages Available</h2><p>Your access level has no pages enabled. Ask the Console owner to review your access.</p></section>}
        <CrossPageWidgetRendererContext.Provider
          value={(w) => (
            <CrossPageWidgetRendererContext.Provider value={null}>
              {renderDashboardWidgetById(w.id)}
            </CrossPageWidgetRendererContext.Provider>
          )}
        >
        {redeploySetupOpen && access.can("setup:write") && <SetupWizard initialStep={setupJump.step} jumpNonce={setupJump.nonce} mode="redeploy" onSetupComplete={async () => setSetupState(await setupApi.state())} />}
        {!redeploySetupOpen && activeCustomDashboard && (
          <CustomDashboardView
            dashboard={activeCustomDashboard}
            renderSourceWidget={(w) => (
              <CrossPageWidgetRendererContext.Provider value={null}>
                {renderDashboardWidgetById(w.id)}
              </CrossPageWidgetRendererContext.Provider>
            )}
          />
        )}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Home") && tab === "Home" && isPlayerTier(userInfo?.tier) && <PlayerHome />}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Home") && tab === "Home" && !isPlayerTier(userInfo?.tier) && <HomePanel status={status} readiness={readiness} taskResult={homeTaskResult} setTaskResult={setHomeTaskResult} funcomTokenResult={funcomTokenResult} setFuncomTokenResult={setFuncomTokenResult} runningAction={homeRunningAction} restartStartObserved={homeRestartStarted} setRunningAction={setHomeRunningAction} onLoad={loadStackStatus} confirmAction={confirmDialog} restartGate={restartGateChoice} sampledAtMs={homeSampledAtMs} setSampledAtMs={setHomeSampledAtMs} onNavigate={(nextTab) => { setRedeploySetupOpen(false); setSelectedPinnedAddonId(""); setTab(nextTab); }} />}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Server Control") && tab === "Server Control" && <ServerPanel setTask={setTask} setStatus={setStatus} status={status} setReadiness={setReadiness} setPorts={setPorts} setDoctor={setDoctor} ports={ports} readiness={readiness} doctor={doctor} serverConfigResult={serverConfigResult} setServerConfigResult={setServerConfigResult} storageCleanupResult={storageCleanupResult} setStorageCleanupResult={setStorageCleanupResult} storageCleanupOperation={storageCleanupOperation} setStorageCleanupOperation={setStorageCleanupOperation} taskResult={homeTaskResult} setTaskResult={setHomeTaskResult} funcomTokenResult={funcomTokenResult} setFuncomTokenResult={setFuncomTokenResult} runningAction={homeRunningAction} restartStartObserved={homeRestartStarted} setRunningAction={setHomeRunningAction} onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} onRedeploy={() => {
          setSetupJump((current) => ({ step: 0, nonce: current.nonce + 1 }));
          setSelectedPinnedAddonId("");
          setRedeploySetupOpen(true);
        }} />}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Services") && tab === "Services" && <LazyTabBoundary label="Loading Services"><ServicesPanel services={services} setServices={setServices} setTask={setTask} openLogs={(service) => { setRedeploySetupOpen(false); setSelectedLogService(service); setTab("Logs"); }} onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Players") && tab === "Players" && isPlayerTier(userInfo?.tier) && <PlayerCharacterPage />}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Players") && tab === "Players" && !isPlayerTier(userInfo?.tier) && <LazyTabBoundary label="Loading Players"><PlayersPanel onError={setError} onOnlineCount={reportOnlinePlayerCount} confirmAction={confirmDialog} combatFocus={playerCombatFocus} onCombatFocusHandled={clearPlayerCombatFocus} onOpenBase={(baseId) => { setBaseFocusRequest((current) => ({ baseId, nonce: current.nonce + 1 })); setTab("Bases"); }} renderCharacterAdmin={(props) => <LazyTabBoundary label="Loading Player Details"><CharacterAdminUI {...props} onError={setError} confirmAction={confirmDialog} waitForTask={waitForTaskSilently} formatMutationResult={formatMutationResult} restartGate={restartGateChoice} /></LazyTabBoundary>} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Guilds") && tab === "Guilds" && isPlayerTier(userInfo?.tier) && <PlayerGuildPage />}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Guilds") && tab === "Guilds" && !isPlayerTier(userInfo?.tier) && <LazyTabBoundary label="Loading Guilds"><GuildsPanel onError={setError} confirmAction={confirmDialog} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Bases") && tab === "Bases" && isPlayerTier(userInfo?.tier) && <PlayerAssetsPage kind="bases" />}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Bases") && tab === "Bases" && !isPlayerTier(userInfo?.tier) && <LazyTabBoundary label="Loading Bases"><BasesPage onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} formatMutationResult={formatMutationResult} focusRequest={baseFocusRequest} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Vehicles") && tab === "Vehicles" && isPlayerTier(userInfo?.tier) && <PlayerAssetsPage kind="vehicles" />}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Vehicles") && tab === "Vehicles" && !isPlayerTier(userInfo?.tier) && <LazyTabBoundary label="Loading Vehicles"><VehiclesPanel onError={setError} confirmAction={confirmDialog} formatMutationResult={formatMutationResult} focusRequest={vehicleFocusRequest} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Exchange") && tab === "Exchange" && <LazyTabBoundary label="Loading Market Board"><ExchangePanel onError={setError} confirmAction={confirmDialog} formatMutationResult={formatMutationResult} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Landsraad") && tab === "Landsraad" && <LazyTabBoundary label="Loading Landsraad"><LandsraadPanel onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Admin Tools") && tab === "Admin Tools" && <LazyTabBoundary label="Loading Admin Tools"><AdminToolsPanel onError={setError} confirmAction={confirmDialog} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Server Activity") && serverActivityEnabled && tab === "Server Activity" && <LazyTabBoundary label="Loading Server Activity"><ServerActivityPanel onOpenPlayerCombat={(playerId, playerName) => {
          setPlayerCombatFocus({ playerId, playerName });
          setTab("Players");
        }} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Live Map") && tab === "Live Map" && <LazyTabBoundary label="Loading Live Map"><LiveMapPanel onError={setError} confirmAction={confirmDialog} waitForTask={waitForTaskSilently} taskTechnicalDetails={taskTechnicalDetails} onOpenBase={(baseId) => { setBaseFocusRequest((current) => ({ baseId, nonce: current.nonce + 1 })); setTab("Bases"); }} onOpenVehicle={(vehicleId) => { setVehicleFocusRequest((current) => ({ vehicleId, nonce: current.nonce + 1 })); setTab("Vehicles"); }} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Maps") && tab === "Maps" && <LazyTabBoundary label="Loading Maps"><MapsPanel onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} confirmSettingsRestart={confirmSettingsRestart} waitForTaskWithUpdates={waitForTaskWithUpdates} taskTechnicalDetails={taskTechnicalDetails} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Care Package") && tab === "Care Package" && <LazyTabBoundary label="Loading Care Package"><CarePackagePanel onError={setError} confirmAction={confirmDialog} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Addons") && tab === "Addons" && <LazyTabBoundary label="Loading Addons"><AddonsPanel pinnedAddons={pinnedAddons} setPinnedAddons={setPinnedAddons} selectedAddonId={selectedPinnedAddonId} clearSelectedAddon={() => setSelectedPinnedAddonId("")} setAddonUpdateAvailable={setAddonUpdatesAvailable} confirmAction={confirmDialog} /></LazyTabBoundary>}
        {(languagePickerOpen || (!activeCustomDashboard && tab === "Language")) && <LazyTabBoundary label="Loading Language"><LanguagePanel onClose={() => {setLanguagePickerOpen(false);if(tab === "Language")setTab("Home");}} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Database") && tab === "Database" && <LazyTabBoundary label="Loading Database"><DatabasePanel /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Storage") && tab === "Storage" && isPlayerTier(userInfo?.tier) && <PlayerAssetsPage kind="storage" />}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Storage") && tab === "Storage" && !isPlayerTier(userInfo?.tier) && <LazyTabBoundary label="Loading Storage"><StoragePanel onError={setError} confirmAction={confirmDialog} formatMutationResult={formatMutationResult} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Backups") && tab === "Backups" && <LazyTabBoundary label="Loading Backups"><BackupsPanel
            backupRestoreTask={backupRestoreTask}
            setBackupRestoreTask={setBackupRestoreTask}
            onError={setError}
            confirmAction={confirmDialog}
            chooseBackupIdentity={chooseBackupIdentity}
            chooseAuditLogAction={chooseAuditLogAction}
            onInstallGameFiles={() => { setInstallGameFilesRequest((current) => current + 1); setTab("Updates"); }}
            chooseImportConflict={chooseImportConflict}
            waitForTask={waitForTaskSilently}
            waitForTaskWithUpdates={waitForTaskWithUpdates}
            withTimeout={withTimeout}
            toHourMinuteTime={toHourMinuteTime}
            sanitizeTimeInput={sanitizeTimeInput}
            isValidHourMinuteTime={isValidHourMinuteTime}
            commandStatusSummary={commandStatusSummary}
            taskTechnicalDetails={taskTechnicalDetails}
            isTerminalTask={isTerminalTask}
          /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Logs") && tab === "Logs" && <LazyTabBoundary label="Loading Logs"><LogsPanel selectedService={selectedLogService} setSelectedService={setSelectedLogService} text={logs} setText={setLogs} onError={setError} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Chat") && tab === "Chat" && <LazyTabBoundary label="Loading Chat"><ChatPanel onError={setError} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Updates") && tab === "Updates" && <LazyTabBoundary label="Loading Updates"><UpdatesPanel
            installGameFilesRequest={installGameFilesRequest}
            onInstallGameFilesHandled={() => setInstallGameFilesRequest(0)}
            onStackStatus={setStackVersionStatus}
            installedConsoleVersion={installedVersion}
            confirmAction={confirmDialog}
            waitForTask={waitForTaskSilently}
            parseKeyValueText={parseKeyValueText}
            formatTimerStatus={formatTimerStatus}
            commandStatusSummary={commandStatusSummary}
            taskTechnicalDetails={taskTechnicalDetails}
            formatResultTitle={formatResultTitle}
            formatResultMessage={formatResultMessage}
          /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Access Control") && tab === "Access Control" && <LazyTabBoundary label="Loading Access Control"><IamPolicyEditor /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && allowedTabs.includes("Settings") && tab === "Settings" && <LazyTabBoundary label="Loading Settings"><SettingsPanel
          onPasswordChanged={logoutAfterPasswordChange}
          onOpenAccessControl={() => setTab("Access Control")}
          publicListingUrl={publicDirectoryStatus?.serverId ? publicServerListingUrl(publicDirectoryStatus.serverId) : undefined}
          confirmAction={confirmDialog}
          onTotpEnrollmentStarted={() => setSettingsTotpOpen(true)}
          credentialRevision={credentialRevision}
          autoOpenDiscordSetup={autoOpenDiscordSetup}
          onDiscordSetupAutoOpened={() => setAutoOpenDiscordSetup(false)}
          autoOpenTwoFactor={autoOpenTwoFactorSetting}
          onTwoFactorAutoOpened={() => setAutoOpenTwoFactorSetting(false)}
        /></LazyTabBoundary>}
        </CrossPageWidgetRendererContext.Provider>
        {!redeploySetupOpen && access.can("setup:read") && tab !== "Maps" && <TaskProgress task={task} onDismiss={() => setTask(null)} />}
        <AppFooter />
      </main>
      <ConfirmDialog request={confirmRequest} onClose={closeConfirmDialog} />
      {settingsTotpOpen && <TotpSetupScreen mode="enroll" presentation="dialog" onComplete={continued => {
        setSettingsTotpOpen(false);
        if (continued) setCredentialRevision(value => value + 1);
        else afterTotpSetup();
      }} onCancel={continued => {
        setSettingsTotpOpen(false);
        if (continued) setCredentialRevision(value => value + 1);
        else afterTotpSetup();
      }} />}
    </div>
  );
}

async function waitForTask(task: Task, setTask: (task: Task) => void) {
  let current = task;
  setTask(current);
  for (let i = 0; i < 180 && !["succeeded", "failed", "cancelled"].includes(current.status); i += 1) {
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
    try {
      current = (await setupApi.task(current.id)).task;
    } catch (error) {
      throw normalizeTaskPollError(error);
    }
    setTask(current);
  }
  return current;
}

async function waitForTaskSilently(task: Task) {
  let current = task;
  for (let i = 0; i < 180 && !["succeeded", "failed", "cancelled"].includes(current.status); i += 1) {
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
    try {
      current = (await setupApi.task(current.id)).task;
    } catch (error) {
      throw normalizeTaskPollError(error);
    }
  }
  return current;
}

async function waitForTaskWithUpdates(task: Task, onUpdate: (task: Task) => void) {
  let current = task;
  onUpdate(current);
  for (let i = 0; i < 3600 && !isTerminalTask(current.status); i += 1) {
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
    try {
      current = (await setupApi.task(current.id)).task;
    } catch (error) {
      throw normalizeTaskPollError(error);
    }
    onUpdate(current);
  }
  return current;
}

function normalizeTaskPollError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/session expired|console restarted|failed to fetch|networkerror|load failed/i.test(message)) {
    return new Error("The console connection was interrupted while the operation was running. Refresh the page and check the latest status before trying again.");
  }
  return error instanceof Error ? error : new Error(message);
}


function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = window.setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then((value) => {
      window.clearTimeout(id);
      resolve(value);
    }).catch((error) => {
      window.clearTimeout(id);
      reject(error);
    });
  });
}

function toHourMinuteTime(value: unknown) {
  const text = String(value || "").trim();
  if (!text || /^unset$/i.test(text)) return "Unset";
  const match = text.match(/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return match ? `${match[1]}:${match[2]}` : text;
}

function sanitizeTimeInput(value: string) {
  return value.replace(/[^\d:]/g, "").slice(0, 5);
}

function isValidHourMinuteTime(value: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}





function parseKeyValueText(text: string) {
  const out: Record<string, string> = {};
  for (const rawLine of stripAnsi(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^([^:=]{2,80}):\s*(.*)$/);
    if (!match) continue;
    out[match[1].trim().toLowerCase().replace(/\s+/g, "_")] = match[2].trim();
  }
  return out;
}

function commandStatusSummary(result: { stdout?: string; stderr?: string; exitCode?: number } | null) {
  if (!result) return { status: "Loading", reason: "" };
  if (Number(result.exitCode || 0) === 0) return { status: "Checked", reason: "" };
  return { status: "Check Failed", reason: result.stderr || result.stdout || "Command failed" };
}

function formatMutationResult(result: unknown) {
  const record = result && typeof result === "object" ? result as Record<string, unknown> : {};
  if (!result || (typeof result === "object" && !Array.isArray(result) && Object.keys(record).length === 0)) return "Action completed.";
  if (record.supported === false) return `Unsupported: ${String(record.reason || record.error || "This action is not available.")}`;
  if (record.ok === false) return `Failed: ${String(record.error || record.reason || "The action did not complete.")}`;
  if (record.message) return String(record.message);
  const nested = record.result && typeof record.result === "object" ? record.result as Record<string, unknown> : {};
  if (nested.message) return String(nested.message);
  if (record.summary) return String(record.summary);
  if (record.status) return `Action status: ${String(record.status)}`;
  if (record.backup) return "Action completed after creating a database backup.";
  if (record.ok === true) return "Action completed.";
  return summarizeCommandText(JSON.stringify(record || result) || "");
}

function formatTimerStatus(value: string) {
  const text = String(value || "").trim();
  if (/^not installed$/i.test(text)) return "Not Installed";
  return titleCase(text);
}

function dismissNavigation(event: React.KeyboardEvent<HTMLElement>, open: boolean, close: () => void) {
  if (open && event.key === "Escape" && !event.defaultPrevented) {
    close();
    event.currentTarget.querySelector<HTMLButtonElement>(".sidebar-menu-toggle")?.focus();
  }
}

function isTerminalTask(status: string) {
  return ["succeeded", "failed", "cancelled"].includes(status);
}
