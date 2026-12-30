import { isTerminalTask } from "./lib/tasks";
import { LoginScreen } from "./spatial/Login";
import { SpatialShell, type ShellPage, type ShellSpace } from "./spatial/Shell";
import { PageHead, type MenuItem } from "./spatial";
import { toast, ToastStack } from "./spatial/toasts";
import { Fragment, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Activity, Archive, Bug, Building2, Car, CircleHelp, Database, Download, ExternalLink, FileText, FlaskConical, Gift, Globe, Heart, Home, Landmark, LayoutDashboard, Map as MapIcon, Menu, MessageCircle, PackagePlus, RefreshCw, Server, Settings, Shield, Sparkles, Store, Users, X, Megaphone, Play, RotateCw, Square, Crosshair, Puzzle } from "lucide-react";
import { api, AUTH_SESSION_EXPIRED_EVENT, AUTH_SESSION_EXPIRED_MESSAGE, post, setCsrfToken } from "./api/client";
import { setServerPorts, setAdminPort, type ServerPorts } from "./api/serverPorts";
import { serverApi, type RestartQueueTarget } from "./api/server";
import { updatesApi } from "./api/updates";
import { addonsApi } from "./api/addons";
import { playersApi } from "./api/players";
import { setupApi, type Task } from "./api/setup";
import { SetupWizard } from "./components/SetupWizard";
import { TaskProgress } from "./components/TaskProgress";
import { ConfirmDialog, type ConfirmDialogDetail, type ConfirmDialogOutcome, type ConfirmDialogRequest } from "./components/common/ConfirmDialog";
import { LazyDialogBoundary, LazyTabBoundary } from "./components/common/LazyTabBoundary";
import { ThemeLauncher } from "./themes/ThemeLauncher";
import { SkinStudioLauncher } from "./skins/SkinStudioLauncher";
import { CustomDashboardView } from "./skins/CustomDashboardView";
import { CrossPageWidgetRendererContext } from "./skins/LayoutZone";
import { hasDefaultNavigation } from "./skins/skinEngine";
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
  summarizeHomeStatus,
  homeOverallHeading,
  homeStateDotTone,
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
import { formatUiSentence, stripAnsi, summarizeCommandText, titleCase, parseKeyValueText } from "./lib/display";
import { useStaleBuildWatcher } from "./lib/staleBuildWatcher";
import { ConsoleLanguageObserver } from "./features/language/ConsoleLanguageObserver";
// The array is the source of truth (not just a type-level union) so restoring
// a persisted tab (see loadPersistedTab below) can validate against the real,
// current list at runtime instead of a hand-duplicated copy that could drift.
export const ALL_TABS = ["Home", "Server Control", "Services", "Players", "Guilds", "Bases", "Vehicles", "Exchange", "Landsraad", "Admin Tools", "Server Activity", "Live Map", "Maps", "Care Package", "Addons", "Language", "Database", "Storage", "Backups", "Logs", "Chat", "Updates", "Settings", "Experimental Features"] as const;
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
const BackupsPanel = lazy(() => import("./features/backups/BackupsPanel").then((module) => ({ default: module.BackupsPanel })));
const CarePackagePanel = lazy(() => import("./features/carePackage/CarePackagePanel").then((module) => ({ default: module.CarePackagePanel })));
const ExperimentalFeaturesPanel = lazy(() => import("./features/experimental/ExperimentalFeaturesPanel").then((module) => ({ default: module.ExperimentalFeaturesPanel })));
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
      danger: false,
      tertiaryDanger: true,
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
      tertiaryDanger: true,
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
      { tab: "Experimental Features", icon: <FlaskConical size={18} /> }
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

// Two pages share an icon with their neighbour in the classic sidebar; side by side they need their own.
const PAGE_ICONS: Partial<Record<Tab, React.ReactNode>> = { "Live Map": <Crosshair size={18} />, Addons: <Puzzle size={18} /> };

// The default frame groups the same tabs into six spaces with at most five pages
// each (Hick's Law). Skins with a changed navigation use their groups instead.
const SPACES: { id: string; label: string; icon: React.ReactNode; tabs: Tab[] }[] = [
  { id: "home", label: "Home", icon: <Home size={20} />, tabs: ["Home"] },
  { id: "server", label: "Server", icon: <Server size={20} />, tabs: ["Server Control", "Updates", "Backups", "Database", "Settings"] },
  { id: "activity", label: "Activity", icon: <Activity size={20} />, tabs: ["Server Activity", "Logs", "Chat"] },
  { id: "world", label: "World", icon: <MapIcon size={20} />, tabs: ["Maps", "Live Map", "Bases", "Vehicles", "Landsraad"] },
  { id: "people", label: "People", icon: <Users size={20} />, tabs: ["Players", "Guilds", "Exchange", "Admin Tools", "Care Package"] },
  { id: "community", label: "Community", icon: <Sparkles size={20} />, tabs: ["Addons", "Experimental Features"] }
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

function CommunityLinks() {
  return <>
    <a className="community-button discord" href={REDBLINK_DISCORD_URL} target="_blank" rel="noreferrer" title="Join Discord"><span>Join Discord</span><DiscordLogo size={19} /></a>
    <a className="community-button support" href={REDBLINK_KOFI_URL} target="_blank" rel="noreferrer" title="Help Keep Dune Docker Running"><span>Help Keep Dune Docker Running</span><KofiLogo size={19} /></a>
  </>;
}

function AppFooter({ community = false, version }: { community?: boolean; version?: React.ReactNode }) {
  return (
    <footer className="app-footer">
      {community && <div className="app-footer-directory">
        {[["Requests", REDBLINK_DISCORD_URL], ["Report Issues", REDBLINK_DISCORD_URL], ["Get Help", REDBLINK_DISCORD_URL]].map(([label, href]) => <a key={label} href={href} target="_blank" rel="noreferrer"><span>{label}</span><ExternalLink className="sidebar-external-link" size={12} aria-hidden="true" /></a>)}
      </div>}
      <div className="app-footer-credit">
        <Heart size={16} fill="currentColor" />
        <span>
          Created with love by RedBlink ·{" "}
          <a href={COMMUNITY_CONTRIBUTORS_URL} target="_blank" rel="noreferrer">Community Contributors</a>
        </span>
      </div>
      <div className="app-footer-directory">
        <a href={DUNE_DOCKER_WEBSITE_URL} target="_blank" rel="noreferrer" data-no-translate>DuneDocker.app</a>
        <span aria-hidden="true">·</span>
        <a href={DUNE_DOCKER_BASE_BUILDER_URL} target="_blank" rel="noreferrer">Base Builder</a>
        <span aria-hidden="true">·</span>
        <a href={DUNE_DOCKER_DOCS_URL} target="_blank" rel="noreferrer">Documentation</a>
      </div>
      {version}
    </footer>
  );
}

export function App() {
  const [skin] = useSkinConfig();
  const [auth, setAuth] = useState(false);
  // Unknown until the server answered once: no password field flashes on a reload.
  const [authChecked, setAuthChecked] = useState(false);
  const signedInHere = useRef(false);
  const [serverActivityEnabled, setServerActivityEnabled] = useState(false);
  const [tab, setTab] = useActiveTab();
  const [activeCustomPageId, setActiveCustomPageId] = useState("");
  // Bumped when a failure elsewhere (a restore that needs the game images)
  // sends the operator to Updates to install them. A nonce rather than a
  // boolean so a second failure re-triggers it after the first was handled.
  const [installGameFilesRequest, setInstallGameFilesRequest] = useState(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false);
  const [pinnedAddons, setPinnedAddons] = useState<PinnedAddon[]>(() => loadPinnedAddons());
  const [selectedPinnedAddonId, setSelectedPinnedAddonId] = useState("");
  const [addonUpdatesAvailable, setAddonUpdatesAvailable] = useState(false);
  const { onlinePlayerCount, reportOnlinePlayerCount } = useSidebarOnlineCount(auth);
  const [status, setStatus] = useState("");
  const [readiness, setReadiness] = useState("");
  const [ports, setPorts] = useState("");
  const [doctor, setDoctor] = useState("");
  const [services, setServices] = useState("");
  const [selectedLogService, setSelectedLogService] = useState("survival-1");
  const [baseFocusRequest, setBaseFocusRequest] = useState({ baseId: "", nonce: 0 });
  const [vehicleFocusRequest, setVehicleFocusRequest] = useState({ vehicleId: "", nonce: 0 });
  const guildLinks = {
    onOpenTab: (next: "Chat" | "Settings") => { setActiveCustomPageId(""); setTab(next); },
    onOpenBase: (baseId: string) => { setBaseFocusRequest((current) => ({ baseId, nonce: current.nonce + 1 })); setActiveCustomPageId(""); setTab("Bases"); },
    onOpenVehicle: (vehicleId: string) => { setVehicleFocusRequest((current) => ({ vehicleId, nonce: current.nonce + 1 })); setActiveCustomPageId(""); setTab("Vehicles"); }
  };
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
  // Set by the power menu in the top bar; Home owns the start, stop and restart flow.
  const [homeActionRequest, setHomeActionRequest] = useState<{ action: "start" | "stop" | "restart" | ""; nonce: number }>({ action: "", nonce: 0 });
  const clearHomeActionRequest = useCallback(() => setHomeActionRequest((current) => current.action ? { ...current, action: "" } : current), []);
  // Lives here, not in HomePanel: status/readiness already survive a tab
  // switch, and component state would reset the age to zero on every remount --
  // which is what made every visit to Home flash "Updated 0s ago".
  const [homeSampledAtMs, setHomeSampledAtMs] = useState(0);
  const [stackVersionStatus, setStackVersionStatus] = useState<Record<string, string>>({ status: "Checking", current: "", latest: "" });
  const [installedBuild, setInstalledBuild] = useState({ version: "", qaPreviewSha: "" });
  const { version: installedVersion, qaPreviewSha } = installedBuild;
  const stackBadgeStatus = withInstalledVersion(stackVersionStatus, installedVersion);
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
  // The banner sits in the page. While a dialog or detail view covers it, the
  // same error is also shown above the overlay.
  useEffect(() => {
    if (error && document.querySelector(".sp-overlay")) toast(error, { tone: "danger" });
  }, [error]);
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
    const handleSessionExpired = () => {
      setCsrfToken(null);
      setAuth(false);
      setActiveCustomPageId("");
      setTab("Home");
      setMobileNavOpen(false);
      setRedeploySetupOpen(false);
      setConfirmRequest(null);
      setError(AUTH_SESSION_EXPIRED_MESSAGE);
    };
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
  }, []);

  useEffect(() => {
    savePinnedAddons(pinnedAddons);
  }, [pinnedAddons]);

  useEffect(() => {
    api<{ authenticated: boolean; csrfToken: string | null; serverActivity?: boolean; config?: { ports?: Partial<ServerPorts>; port?: number; version?: string; qaPreviewSha?: string } }>("/api/auth/state").then((state) => {
      setServerActivityEnabled(state.serverActivity === true);
      setAuth(state.authenticated);
      setCsrfToken(state.csrfToken);
      setServerPorts(state.config?.ports);
      setAdminPort(state.config?.port);
      setInstalledBuild({ version: String(state.config?.version || ""), qaPreviewSha: state.config?.qaPreviewSha || "" });
    }).catch(() => undefined).finally(() => setAuthChecked(true));
  }, []);

  useEffect(() => {
    if (auth && tab === "Server Activity" && !serverActivityEnabled) setTab("Home");
  }, [auth, tab, serverActivityEnabled]);

  useEffect(() => {
    persistFuncomTokenResult(funcomTokenResult);
  }, [funcomTokenResult]);

  useEffect(() => {
    if (!auth) {
      setSetupState(null);
      setSetupStateLoaded(false);
      setAddonUpdatesAvailable(false);
      setPublicDirectoryStatus(null);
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
  }, [auth]);

  useEffect(() => {
    if (!auth) return;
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
  }, [auth]);

  useEffect(() => {
    if (!auth) return;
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
  }, [auth]);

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

  async function login(password: string) {
    const result = await post<{ authenticated: boolean; csrfToken: string; serverActivity?: boolean; config?: { ports?: Partial<ServerPorts>; port?: number } }>("/api/auth/login", { password });
    if (result.config) {
      setServerPorts(result.config.ports);
      setAdminPort(result.config.port);
    }
    setCsrfToken(result.csrfToken);
    setServerActivityEnabled(result.serverActivity === true);
    signedInHere.current = result.authenticated;
    setAuth(result.authenticated);
  }

  async function logoutAfterPasswordChange() {
    try {
      await post("/api/auth/logout");
    } catch {
      // The password already changed; return to login even if session cleanup fails.
    }
    setCsrfToken(null);
    setAuth(false);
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

  // The status in the top bar stays current on every page. Home and a running
  // action poll on their own; a failed read keeps the last known state.
  useEffect(() => {
    if (!auth || !setupComplete || homeRunningAction || tab === "Home") return;
    let active = true;
    const refresh = async () => {
      const [nextStatus, nextReadiness] = await Promise.allSettled([serverApi.status(), serverApi.readiness()]);
      if (!active) return;
      if (nextStatus.status === "fulfilled") { setStatus(nextStatus.value.stdout); setHomeSampledAtMs(Date.parse(nextStatus.value.sampledAt || "") || Date.now()); }
      if (nextReadiness.status === "fulfilled") setReadiness(nextReadiness.value.stdout || nextReadiness.value.stderr || "");
    };
    const tick = skipWhileInFlight(refresh);
    void tick();
    const id = window.setInterval(() => { if (!document.hidden) void tick(); }, 60_000);
    return () => { active = false; window.clearInterval(id); };
  }, [auth, setupComplete, homeRunningAction, tab === "Home"]);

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
    if (!auth || !setupComplete) return;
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
  }, [auth, setupComplete]);

  // One screen for both steps, so the card stays in place while the Console loads.
  if (!auth || !setupStateLoaded) {
    const expired = error === AUTH_SESSION_EXPIRED_MESSAGE;
    return <>
      <ConsoleLanguageObserver />
      <LoginScreen onSignIn={(value) => safe(() => login(value))} checking={!auth && !authChecked} opening={auth} welcome={signedInHere.current} expired={expired} error={auth || expired ? "" : error} version={qaPreviewSha ? "QA Preview" : installedVersion ? stackVersionButtonLabel({ status: "", current: installedVersion, latest: "" }) : ""} docsUrl={DUNE_DOCKER_DOCS_URL} helpUrl={REDBLINK_DISCORD_URL} />
    </>;
  }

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

  const activeCustomDashboard = activeCustomPageId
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

  const closeMobileNav = () => setMobileNavOpen(false);
  const closeLanguagePicker = () => {
    setLanguagePickerOpen(false);
    if (tab === "Language") setTab("Home");
  };

  const renderDashboardWidgetById = (widgetId: string) => {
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
            />
          </LazyTabBoundary>
        </div>
      );
    }
    if (prefix === "experimental") {
      return (
        <div className={`skin-embedded-source skin-embedded-single-${widgetId.replace(".", "-")}`}>
          <LazyTabBoundary label="Loading Experimental Features">
            <ExperimentalFeaturesPanel confirmAction={confirmDialog} />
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
            onlineCount={onlinePlayerCount}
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
      return <LazyTabBoundary label="Loading Guilds"><GuildsPanel onError={setError} {...guildLinks} /></LazyTabBoundary>;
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
      return <LazyTabBoundary label="Loading Community Addons"><AddonsPanel pinnedAddons={pinnedAddons} setPinnedAddons={setPinnedAddons} selectedAddonId={selectedPinnedAddonId} clearSelectedAddon={() => setSelectedPinnedAddonId("")} setAddonUpdateAvailable={setAddonUpdatesAvailable} confirmAction={confirmDialog} /></LazyTabBoundary>;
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

  const pageContent = <>
        {error && <div className="error-banner" role="alert">{error}</div>}
        <CrossPageWidgetRendererContext.Provider
          value={(w) => (
            <CrossPageWidgetRendererContext.Provider value={null}>
              {renderDashboardWidgetById(w.id)}
            </CrossPageWidgetRendererContext.Provider>
          )}
        >
        {redeploySetupOpen && <SetupWizard initialStep={setupJump.step} jumpNonce={setupJump.nonce} mode="redeploy" onSetupComplete={async () => setSetupState(await setupApi.state())} />}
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
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Home" && <HomePanel actionRequest={homeActionRequest} onActionRequestHandled={clearHomeActionRequest} status={status} readiness={readiness} taskResult={homeTaskResult} setTaskResult={setHomeTaskResult} funcomTokenResult={funcomTokenResult} setFuncomTokenResult={setFuncomTokenResult} runningAction={homeRunningAction} restartStartObserved={homeRestartStarted} setRunningAction={setHomeRunningAction} onLoad={loadStackStatus} confirmAction={confirmDialog} restartGate={restartGateChoice} sampledAtMs={homeSampledAtMs} setSampledAtMs={setHomeSampledAtMs} onNavigate={(nextTab) => { setRedeploySetupOpen(false); setSelectedPinnedAddonId(""); setTab(nextTab); }} />}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Server Control" && <ServerPanel setTask={setTask} setStatus={setStatus} status={status} setReadiness={setReadiness} setPorts={setPorts} setDoctor={setDoctor} ports={ports} readiness={readiness} doctor={doctor} serverConfigResult={serverConfigResult} setServerConfigResult={setServerConfigResult} storageCleanupResult={storageCleanupResult} setStorageCleanupResult={setStorageCleanupResult} storageCleanupOperation={storageCleanupOperation} setStorageCleanupOperation={setStorageCleanupOperation} taskResult={homeTaskResult} setTaskResult={setHomeTaskResult} funcomTokenResult={funcomTokenResult} setFuncomTokenResult={setFuncomTokenResult} runningAction={homeRunningAction} restartStartObserved={homeRestartStarted} setRunningAction={setHomeRunningAction} onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} onRedeploy={() => {
          setSetupJump((current) => ({ step: 0, nonce: current.nonce + 1 }));
          setSelectedPinnedAddonId("");
          setRedeploySetupOpen(true);
        }} />}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Services" && <LazyTabBoundary label="Loading Services" skeleton={["rows"]}><ServicesPanel services={services} setServices={setServices} setTask={setTask} openLogs={(service) => { setRedeploySetupOpen(false); setSelectedLogService(service); setTab("Logs"); }} onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Players" && <LazyTabBoundary label="Loading Players" skeleton={["rows"]}><PlayersPanel onError={setError} onOnlineCount={reportOnlinePlayerCount} onlineCount={onlinePlayerCount} confirmAction={confirmDialog} combatFocus={playerCombatFocus} onCombatFocusHandled={clearPlayerCombatFocus} onOpenBase={(baseId) => { setBaseFocusRequest((current) => ({ baseId, nonce: current.nonce + 1 })); setTab("Bases"); }} renderCharacterAdmin={(props) => <LazyTabBoundary label="Loading Player Details"><CharacterAdminUI {...props} onError={setError} confirmAction={confirmDialog} waitForTask={waitForTaskSilently} formatMutationResult={formatMutationResult} restartGate={restartGateChoice} /></LazyTabBoundary>} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Guilds" && <LazyTabBoundary label="Loading Guilds" skeleton={["cards"]}><GuildsPanel onError={setError} {...guildLinks} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Bases" && <LazyTabBoundary label="Loading Bases" skeleton={["split", "rows"]}><BasesPage onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} formatMutationResult={formatMutationResult} focusRequest={baseFocusRequest} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Vehicles" && <LazyTabBoundary label="Loading Vehicles" skeleton={["cards"]}><VehiclesPanel onError={setError} confirmAction={confirmDialog} formatMutationResult={formatMutationResult} focusRequest={vehicleFocusRequest} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Exchange" && <LazyTabBoundary label="Loading Market Board" skeleton={["cards", "rows"]}><ExchangePanel onError={setError} confirmAction={confirmDialog} formatMutationResult={formatMutationResult} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Landsraad" && <LazyTabBoundary label="Loading Landsraad" skeleton={["split"]}><LandsraadPanel onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Admin Tools" && <LazyTabBoundary label="Loading Admin Tools" skeleton={["cards", "rows"]}><AdminToolsPanel onError={setError} confirmAction={confirmDialog} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && serverActivityEnabled && tab === "Server Activity" && <LazyTabBoundary label="Loading Server Activity" skeleton={["chart", "rows"]}><ServerActivityPanel onOpenPlayerCombat={(playerId, playerName) => {
          setPlayerCombatFocus({ playerId, playerName });
          setTab("Players");
        }} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Live Map" && <LazyTabBoundary label="Loading Live Map" skeleton={["chart"]}><LiveMapPanel onError={setError} confirmAction={confirmDialog} waitForTask={waitForTaskSilently} taskTechnicalDetails={taskTechnicalDetails} onOpenBase={(baseId) => { setBaseFocusRequest((current) => ({ baseId, nonce: current.nonce + 1 })); setTab("Bases"); }} onOpenVehicle={(vehicleId) => { setVehicleFocusRequest((current) => ({ vehicleId, nonce: current.nonce + 1 })); setTab("Vehicles"); }} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Maps" && <LazyTabBoundary label="Loading Maps" skeleton={["chart", "cards"]}><MapsPanel onError={setError} confirmAction={confirmDialog} restartGate={restartGateChoice} confirmSettingsRestart={confirmSettingsRestart} waitForTaskWithUpdates={waitForTaskWithUpdates} taskTechnicalDetails={taskTechnicalDetails} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Care Package" && <LazyTabBoundary label="Loading Care Package" skeleton={["split", "rows"]}><CarePackagePanel onError={setError} confirmAction={confirmDialog} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Addons" && <LazyTabBoundary label="Loading Community Addons" skeleton={["cards"]}><AddonsPanel pinnedAddons={pinnedAddons} setPinnedAddons={setPinnedAddons} selectedAddonId={selectedPinnedAddonId} clearSelectedAddon={() => setSelectedPinnedAddonId("")} setAddonUpdateAvailable={setAddonUpdatesAvailable} confirmAction={confirmDialog} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Database" && <LazyTabBoundary label="Loading Database" skeleton={["split"]}><DatabasePanel /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Storage" && <LazyTabBoundary label="Loading Storage" skeleton={["rows"]}><StoragePanel onError={setError} confirmAction={confirmDialog} formatMutationResult={formatMutationResult} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Backups" && <LazyTabBoundary label="Loading Backups" skeleton={["stats", "rows"]}><BackupsPanel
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
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Logs" && <LazyTabBoundary label="Loading Logs" skeleton={["split"]}><LogsPanel selectedService={selectedLogService} setSelectedService={setSelectedLogService} text={logs} setText={setLogs} onError={setError} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Chat" && <LazyTabBoundary label="Loading Chat" skeleton={["split"]}><ChatPanel onError={setError} /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Updates" && <LazyTabBoundary label="Loading Updates" skeleton={["chart", "split"]}><UpdatesPanel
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
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Settings" && <LazyTabBoundary label="Loading Settings" skeleton={["split"]}><SettingsPanel
          onPasswordChanged={logoutAfterPasswordChange}
          publicListingUrl={publicDirectoryStatus?.serverId ? publicServerListingUrl(publicDirectoryStatus.serverId) : undefined}
          confirmAction={confirmDialog}
        /></LazyTabBoundary>}
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Experimental Features" && <LazyTabBoundary label="Loading Experimental Features" skeleton={["split"]}><ExperimentalFeaturesPanel confirmAction={confirmDialog} /></LazyTabBoundary>}
        </CrossPageWidgetRendererContext.Provider>
        {!redeploySetupOpen && tab !== "Maps" && <TaskProgress task={task} onDismiss={() => setTask(null)} />}
  </>;

  // Skins that move or rearrange the navigation keep the classic frame.
  const spatialShell = skin.shell.position === "sidebar-left" && !document.documentElement.dataset.skinEditMode;
  if (spatialShell) {
    const openTab = (next: Tab) => { setRedeploySetupOpen(false); setActiveCustomPageId(""); setSelectedPinnedAddonId(""); setTab(next); };
    const page = (next: Tab, label: string = next): ShellPage => ({ id: next, label, icon: PAGE_ICONS[next] || NAV_ICON_BY_TAB.get(next) || <LayoutDashboard size={18} />, onOpen: () => openTab(next) });
    const pinnedPages: ShellPage[] = pinnedAddons.map((addon) => ({ id: `addon:${addon.id}`, label: addon.name, icon: <Sparkles size={18} />, onOpen: () => { openTab("Addons"); setSelectedPinnedAddonId(addon.id); } }));
    const defaultNavigation = hasDefaultNavigation(skin);
    const spaces: ShellSpace[] = defaultNavigation
      ? SPACES.map((space) => ({
          ...space,
          indicator: space.id === "people" ? <SidebarNavIndicators item="Players" onlinePlayerCount={onlinePlayerCount} addonUpdatesAvailable={false} />
            : space.id === "community" ? <SidebarNavIndicators item="Addons" onlinePlayerCount={0} addonUpdatesAvailable={addonUpdatesAvailable} /> : undefined,
          pages: [...space.tabs.filter((item) => item !== "Server Activity" || serverActivityEnabled).map((item) => page(item)), ...(space.id === "community" ? pinnedPages : [])]
        }))
      : renderedNavGroups.map((group) => ({
          id: group.id,
          label: group.title,
          icon: group.items[0]?.icon || <LayoutDashboard size={18} />,
          pages: [
            ...group.items.filter((item) => item.tab !== "Server Activity" || serverActivityEnabled).map((item): ShellPage => item.isCustom
              ? { id: item.tab, label: item.label, icon: item.icon, onOpen: () => { setRedeploySetupOpen(false); setSelectedPinnedAddonId(""); setActiveCustomPageId(item.tab); } }
              : page(item.tab as Tab, item.label)),
            ...(group.items.some((item) => item.tab === "Addons") ? pinnedPages : [])
          ]
        })).filter((space) => space.pages.length);
    const summary = summarizeHomeStatus(status, readiness, "", false, homeRunningAction, homeTaskResult, homeRestartStarted);
    const overall = status || readiness ? summary.identity[0].value : "Checking";
    const knownTitle = summary.identity.find((item) => item.label === "Title")?.value || "";
    const serverTitle = /^(unknown|unavailable)$/i.test(knownTitle) ? "" : knownTitle;
    const requestAction = (action: "start" | "stop" | "restart") => () => { openTab("Home"); setHomeActionRequest((current) => ({ action, nonce: current.nonce + 1 })); };
    const serverDown = /^stopped$/i.test(overall);
    const power: MenuItem[] = [
      serverDown ? { label: "Start Battlegroup", icon: Play, disabled: Boolean(homeRunningAction), run: requestAction("start") }
        : { label: "Restart Battlegroup", note: "Choose now or a countdown", icon: RotateCw, disabled: Boolean(homeRunningAction), run: requestAction("restart") },
      { label: "Send Announcement", icon: Megaphone, run: () => openTab("Admin Tools") }, "-",
      { label: "Stop Battlegroup", note: "Hold to Confirm", icon: Square, danger: true, hold: true, disabled: serverDown || Boolean(homeRunningAction), run: requestAction("stop") }
    ];
    const activePage = redeploySetupOpen ? "" : activeCustomPageId || (tab === "Addons" && selectedPinnedAddonId ? `addon:${selectedPinnedAddonId}` : tab);
    const versionBadge = <button type="button" className={`stack-version-button${qaPreviewSha ? " stack-version-button-qa" : ""}`} title={stackVersionTitle} aria-label={qaPreviewSha ? `Open Updates · ${stackVersionTitle}` : stackVersionTitle} onClick={() => openTab("Updates")}>{qaPreviewSha ? "QA Preview" : stackVersionButtonLabel(stackBadgeStatus)}</button>;
    return <SpatialShell
      spaces={spaces}
      activePage={activePage}
      brandTitle={brandTitle}
      status={{ label: `${serverTitle} ${homeOverallHeading(overall)}`.trim(), tone: homeStateDotTone(overall, summary.health) }}
      onOpenStatus={() => openTab("Server Control")}
      floating={skin.shell.frame === "floating"}
      onHome={() => openTab("Home")}
      version={qaPreviewSha ? stackVersionTitle : stackVersionButtonLabel(stackBadgeStatus)}
      updateAvailable={/>/.test(stackVersionButtonLabel(stackBadgeStatus))}
      onOpenUpdates={() => openTab("Updates")}
      languageOpen={languagePickerOpen}
      onLanguage={() => setLanguagePickerOpen(true)}
      onSignOut={() => void logoutAfterPasswordChange()}
      power={power}
      launchers={<><ThemeLauncher /><SkinStudioLauncher /></>}
      links={{ discord: REDBLINK_DISCORD_URL, support: REDBLINK_KOFI_URL, docs: DUNE_DOCKER_DOCS_URL, builder: DUNE_DOCKER_BASE_BUILDER_URL, listing: publicDirectoryStatus?.mode === "public" && publicDirectoryStatus.serverId ? publicServerListingUrl(publicDirectoryStatus.serverId) : undefined }}
      community={skin.shell.showCommunityButtons && <div className="sp-community-links">
        <a className="sp-discord" href={REDBLINK_DISCORD_URL} target="_blank" rel="noreferrer"><DiscordLogo size={18} /><span>Join Discord</span></a>
        <a className="sp-support" href={REDBLINK_KOFI_URL} target="_blank" rel="noreferrer"><KofiLogo size={19} /><span>Help Keep Dune Docker Running</span></a>
      </div>}
      footer={<AppFooter community version={skin.shell.frame === "floating" && versionBadge} />}
      versionBadge={versionBadge}
      overlays={<>
        <ConsoleLanguageObserver />
        {(languagePickerOpen || (!activeCustomDashboard && tab === "Language")) && <LazyDialogBoundary label="Loading Language" onDismiss={closeLanguagePicker}><LanguagePanel onClose={closeLanguagePicker} /></LazyDialogBoundary>}
        <ConfirmDialog request={confirmRequest} onClose={closeConfirmDialog} />
        <ToastStack />
      </>}
    >
      {(redeploySetupOpen || activeCustomDashboard) && <PageHead title={visibleTitle} intro={visibleSubtitle} />}
      <div className="sp-page sp-arrive" style={{ marginTop: 0 }} key={activePage || "redeploy"}>{pageContent}</div>
    </SpatialShell>;
  }

  return (
    <div className="app-shell">
      <ConsoleLanguageObserver />
      <aside className="sidebar" onKeyDown={(event) => dismissNavigation(event, mobileNavOpen, closeMobileNav)}>
        <div className="sidebar-brand">
          <button className="sidebar-home-button" type="button" onClick={() => { setRedeploySetupOpen(false); setActiveCustomPageId(""); setTab("Home"); closeMobileNav(); }} title="Open Home">
            <h1>{brandTitle}</h1>
          </button>
          <button type="button" className={`stack-version-button${qaPreviewSha ? " stack-version-button-qa" : ""}`} title={stackVersionTitle} aria-label={qaPreviewSha ? `Open Updates · ${stackVersionTitle}` : stackVersionTitle} onClick={() => { setRedeploySetupOpen(false); setActiveCustomPageId(""); setTab("Updates"); closeMobileNav(); }}>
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
        <nav id="console-navigation" className={`sidebar-nav ${mobileNavOpen ? "mobile-open" : ""}`}>
          {renderedNavGroups.map((group) => (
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
      <main className={!redeploySetupOpen && !activeCustomDashboard && tab === "Home" ? "home-main" : undefined}>
        {!redeploySetupOpen && !activeCustomDashboard && tab === "Home" && (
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
            <CommunityLinks />
          </div>
        </header>
        {pageContent}
        <AppFooter />
      </main>
      <ConfirmDialog request={confirmRequest} onClose={closeConfirmDialog} />
      <ToastStack />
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
