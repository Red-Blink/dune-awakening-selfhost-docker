import { finishedTask, isTerminalTask } from "../../lib/tasks";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HomeHighlights } from "./HomeHighlights";
import { HomeHorizon, type HorizonEvent } from "./HomeHorizon";
import { HomeTiles, useTileOrder } from "./HomeTiles";
import { HomeAttention, type AttentionItem } from "./HomeAttention";
import { useHomeLive } from "./useHomeLive";
import { nextRestart } from "./homeGlanceData";
import { nextBackupAt, nextDailyAt } from "./homeTimelineData";
import { Actions, CheckDraw, Dialog, Empty, Expand, Facts, HoldButton, MenuButton, openable, PageHead, RunButton, Segments, Setting, toast } from "../../spatial";
import { LoadingStatus } from "../../spatial/LoadingStatus";
import { useFloatingFrame } from "../../skins/frame";
import "./spatial.css";
import "./services.css";
import { LayoutWidget, LayoutZone } from "../../skins/LayoutZone";
import { hasDefaultPage } from "../../skins/skinEngine";
import { useSkinConfig } from "../../skins/useSkinConfig";
import type { CSSProperties, Dispatch, ReactNode, SetStateAction } from "react";
import type { Tab } from "../../App";
import { Activity, Box, ChevronRight, Copy, Database, Globe, HardDrive, History, House, Info, LayoutGrid, ListChecks, Map as MapIcon, MessageCircle, Minus, Network, Package, Play, Plug, Power, RefreshCw, RotateCw, Satellite, Save, Server, Square, Stethoscope, Trash2, TriangleAlert, Waypoints, Wrench, X } from "lucide-react";
import { PageTabBar, usePageTabs, type PageTab } from "../../components/common/PageTabs";
import { serverApi, type DockerCleanupSchedule, type PerformanceSnapshot, type RestartHistoryPage, type RestartHistoryResponse, type RestartHistoryRow } from "../../api/server";
import { ServerHostnameSetting, useServerHostname } from "./ServerHostnameSetting";
import { LocalIpSetting, useLocalIp } from "./LocalIpSetting";
import { PrivateNetwork } from "./PrivateNetwork";
import { getServerPorts } from "../../api/serverPorts";
import { runGatedRestart, serviceRestartTarget, type RestartGate } from "./restartQueueGuard";
import { setupApi, type Task } from "../../api/setup";
import { parseDiagnosticPorts, parseNetworkWarnings, parseStatusPorts } from "../../components/PortChecklist";
import { ScheduledRestart } from "./ScheduledRestart";
import { friendlyMapName } from "../maps/mapNames";
import { copyText } from "../../lib/clipboard";
import { buildReadinessGroups, GAME_CONNECTIONS_LABEL } from "../../components/ReadinessTimeline";
import { SecretInput } from "../../components/SecretInput";
import { InfoTooltip, KeyValueGrid, StatusPill, TechnicalDetails } from "../../components/common/DisplayPrimitives";
import { formatDisplayValue, formatUiSentence, friendlyColumnName, normalizeStatus, stripAnsi, summarizeCommandText, titleCase, parseKeyValueText } from "../../lib/display";
import { friendlyServiceName } from "../../lib/serviceDisplay";
import { conciseTaskError, funcomTokenMismatchDetected } from "../../lib/taskDisplay";
import { QueueBadges, queueCountsSummary, queueCountsTotal, type QueueCounts } from "../../components/common/QueueBadges";
import { childAccessPieceCount, usePendingQueues } from "../../lib/usePendingRefills";
import { returnFocusAfterCancel } from "../../components/common/accessibility";
export type HomeLoadResult = { statusLoaded: boolean; readinessLoaded: boolean; statusError: string; readinessError: string; statusText: string; readinessText: string; sampledAtMs: number };
export type HomeTaskResult = { status: "running" | "succeeded" | "failed" | "stopped"; title: string; message?: string; details?: string };
const IMAGE_CLEANUP_WARNING = "Remove unused images across this Docker host, including old game builds, development tools, and other projects' unused images? Images used by running or stopped containers and configured startup images are protected. Containers, volumes, databases, game files, and backups are not removed. Future builds may need to rebuild or download removed images.";
export type StorageCleanupOperation = "" | "images" | "build-cache";

function storageCleanupReportLines(details: string) {
  const lines = details.split(/\r?\n/).filter((line) => line.startsWith("STORAGE_RESULT ")).map((line) => line.slice(15));
  const images = lines.find((line) => /^(?:OK\s+(?:No obsolete project-owned Docker images found|No unused Docker images eligible for cleanup)|WARN Docker has \d+ (?:obsolete project-owned|unused) image\(s\) that can be cleaned(?: \(up to [0-9.]+[A-Za-z]+\))?)$/.test(line));
  const cache = lines.find((line) => /^(?:OK\s+Reclaimable Docker build cache: .+|WARN Docker has .+ of reclaimable build cache)$/.test(line));
  return images && cache ? [images, cache] : [];
}

export function applyStorageCleanupReport(previous: string, details: string) {
  const report = storageCleanupReportLines(details);
  if (!report.length) return previous;
  const otherLines = previous.split(/\r?\n/).filter((line) => !/^(?:OK|WARN)\s+(?:Docker has .*?(?:reclaimable images|obsolete project-owned image|unused image|of reclaimable build cache)|No obsolete project-owned Docker images found|No unused Docker images eligible for cleanup|Reclaimable Docker build cache:)/.test(line.trim()));
  return [...otherLines, ...report].join("\n");
}
export type RestartLifecycleState = { stopObserved: boolean; startObserved: boolean };

// A stop alone leaves refills queued -- stop-all.sh removes the Postgres
// container too, so there is nothing to write to. Only a restart's start-all.sh
// step opens a window with Postgres reachable and the map server not yet
// booted, which the background flush uses. Both battlegroup control rows say so.
function PendingRefillNote() {
  const { fuel, water, deletes, vehicleDeletes, permissions } = usePendingQueues();
  // Split per resource rather than reporting one number: every queue flushes on
  // the same restart, but which one is waiting decides whether an operator goes
  // looking at generators, water containers, a deleted base, or a permission
  // change. Same badge vocabulary as the Bases panel's queue banner, from the
  // same component so the two cannot drift.
  const counts: QueueCounts = {
    fuel: fuel.pending?.total || 0,
    water: water.pending?.total || 0,
    deletes: deletes.pending?.total || 0,
    vehicleDeletes: vehicleDeletes.pending?.total || 0,
    permissions: childAccessPieceCount(permissions.pending)
  };
  const total = queueCountsTotal(counts);
  if (!total) return null;
  const summary = queueCountsSummary(counts);
  return <p className="action-help-note pending-refill-note">
    <QueueBadges counts={counts} />
    {/* Explicit space: the badges are inline elements, so without it the
        paragraph's text content reads "1 waterrefills queued" to a screen
        reader and to anyone copying it. The CSS margin is visual only. */}
    {" "}{summary.toLowerCase()} queued across all maps. Restarting the battlegroup applies {total === 1 ? "it" : "them"}; stopping leaves {total === 1 ? "it" : "them"} queued.
  </p>;
}
type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;
type ServerMode = "public" | "local";

const RESTARTABLE_SERVICES = [
  { value: "gateway", label: "Gateway" },
  { value: "director", label: "Director" },
  { value: "text-router", label: "Text Router" },
  { value: "survival-1", label: "Survival 1" },
  { value: "overmap", label: "Overmap" },
  { value: "rmq-admin", label: "RabbitMQ Admin" },
  { value: "rmq-game", label: "RabbitMQ Game" },
  { value: "postgres", label: "Postgres" }
];

const FUNCOM_TOKEN_AUTH_ERROR_KEY = "arrakis.funcomTokenAuthError";

function formatResultTitle(value: unknown, pending = false) {
  return formatUiSentence(value, pending);
}

function formatResultMessage(value: unknown) {
  return formatUiSentence(value, false);
}

export function stackActionPendingResult(action: "start" | "stop" | "restart", phase: "running" | "waiting" | "confirming" = "running"): HomeTaskResult {
  if (action === "stop") return { status: "running", title: "Stopping", message: "Stopping battlegroup services." };
  if (action === "start") {
    if (phase === "confirming") return { status: "running", title: "Finalizing Startup", message: "Services reported ready once. Confirming they stay ready." };
    if (phase === "waiting") return { status: "running", title: "Waiting for Server Readiness", message: "Start command finished. Waiting for services to become ready." };
    return { status: "running", title: "Starting", message: "Starting battlegroup services." };
  }
  if (phase === "confirming") return { status: "running", title: "Finalizing Battlegroup Restart", message: "Services reported ready once. Confirming they stay ready." };
  if (phase === "waiting") return { status: "running", title: "Waiting for Battlegroup Readiness", message: "Restart command finished. Waiting for services to become ready." };
  return { status: "running", title: "Restarting Battlegroup", message: "Stopping services, then starting them again." };
}

// Readiness is monitored by App so it survives tab changes. Action handlers
// still report command progress, but an in-flight command callback must never
// replace a terminal result already published by that monitor. Without this
// monotonic merge, a late panel callback could turn "Started Successfully"
// back into "Finalizing Startup" and leave it there after polling stopped.
export function preserveTerminalStackResult(current: HomeTaskResult | null, next: HomeTaskResult): HomeTaskResult {
  return current && current.status !== "running" ? current : next;
}

export function createRestartLifecycleState(): RestartLifecycleState {
  return { stopObserved: false, startObserved: false };
}

export function advanceRestartLifecycle(state: RestartLifecycleState, status: string, readiness: string): RestartLifecycleState {
  const stopObserved = state.stopObserved || isHomeStopComplete(status, readiness) || hasRestartStopSignal(status, readiness);
  const startObserved = state.startObserved || (stopObserved && hasRestartStartSignal(status, readiness));
  return { stopObserved, startObserved };
}

function advanceRestartLifecycleFromTaskDetails(state: RestartLifecycleState, details: string): RestartLifecycleState {
  const text = stripAnsi(details || "");
  const stopObserved = state.stopObserved || /\b(stopping|stopped|stop-all|stop all|docker compose down)\b/i.test(text);
  return { ...state, stopObserved };
}

export function isRestartLifecycleReady(action: "start" | "stop" | "restart" | "", state: RestartLifecycleState) {
  return action !== "restart" || state.startObserved;
}

// Returned strings are the ones normalizeStatus() maps to
// badge-pass / badge-warn / badge-fail, so StatusPill needs no change.
export const PERFORMANCE_WARN_PERCENT = 75;
export const PERFORMANCE_FAIL_PERCENT = 90;

// `null` is "no reading yet", not "no percentage concept": the API returns null
// routinely (cpuPercent needs two samples for a delta), and that must read INFO,
// never OK. Cards with no percentage at all are excluded by the caller.
export function performanceCardStatus(percent: number | null, sampled: boolean) {
  if (!sampled || percent === null || !Number.isFinite(percent)) return "INFO";
  // Nonsense rather than healthy -- must not fall through to OK.
  if (percent < 0) return "INFO";
  if (percent > PERFORMANCE_FAIL_PERCENT) return "CRIT";
  if (percent >= PERFORMANCE_WARN_PERCENT) return "WARN";
  return "OK";
}

export function performanceTrackTone(percent: number | null, sampled: boolean) {
  const status = performanceCardStatus(percent, sampled);
  if (status === "CRIT") return "metric-track-fail";
  if (status === "WARN") return "metric-track-warn";
  return "";
}

// Keyed on the stable row id, never the label. The label is display text and is
// expected to change; the id is not. Keying on the label meant a rename silently
// dropped the route -- the lookup fails closed, so the row simply stopped being
// clickable with nothing failing but a button count.
//
// Every row goes to Server Control. These rows report *health*, and Server
// Control is where health is diagnosed -- ReadinessTimeline, PortChecklist,
// DoctorSummary and the Change Funcom Token form all live there. The Database
// row deliberately does not go to the Database tab: that tab is for data (schema
// browser, queries), not for whether Postgres is up and its partitions readable.
//
// Kept as a per-label map rather than one constant so a subsystem can be pointed
// somewhere better later without restructuring. Every destination must be a tab
// the sidebar lists -- "Services" is in ALL_TABS but has no navGroups entry, and
// routing there dropped the operator on a panel with nothing highlighted and no
// way back. App.activeTab.test.tsx guards that.
// A Readiness & Health row. `id` is the stable key every lookup uses; `label` is
// display text only.
export type HomeHealthRow = { id: string; label: string; value: string; status: string; detail: string };

// The rows, in display order. One home per service:
//   database    dune-postgres, the world partitions, and 15432
//   messaging   the two RabbitMQ brokers and the text router, which is a hard
//               client of the game broker -- start-text-router.sh blocks on its
//               TLS listener before starting
//   battlegroup dune-director and dune-server-gateway
//   games       every always-on map server and every map port
//   fls         registration with Funcom's live service; owns no container
//
// dune-orchestrator and dune-coriolis-coordinator are deliberately unowned: the
// control plane is always up, and the coordinator is optional.
const HOME_HEALTH_ROWS: Array<{ id: string; label: string }> = [
  { id: "database", label: "Database" },
  { id: "messaging", label: "Messaging" },
  { id: "battlegroup", label: "Battlegroup Services" },
  { id: "games", label: "Game Servers" },
  { id: "fls", label: "Funcom/FLS" }
];

export const HOME_SUBSYSTEM_ROUTES: Record<string, Tab> = {
  database: "Server Control",
  messaging: "Server Control",
  battlegroup: "Server Control",
  games: "Server Control",
  fls: "Server Control"
};

// Three missed idle polls. Derived from the sample's own age rather than a
// count of consecutive failures: age is true by construction whatever the cause
// -- failed poll, hidden tab, dead backend -- and unlike a counter it survives
// leaving Home and coming back.
export const STALE_SAMPLE_AGE_MS = 90_000;

export function isStatusSampleStale(sampledAtMs: number, now: number) {
  if (!sampledAtMs) return false;
  return now - sampledAtMs > STALE_SAMPLE_AGE_MS;
}

export function formatFreshness(lastUpdatedAt: number, now: number) {
  if (!lastUpdatedAt) return "";
  const seconds = Math.max(0, Math.round((now - lastUpdatedAt) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
}

export function HomePanel({ status, readiness, taskResult, setTaskResult, funcomTokenResult, setFuncomTokenResult, runningAction, restartStartObserved, setRunningAction, onLoad, confirmAction, restartGate, onNavigate, sampledAtMs = 0, setSampledAtMs, actionRequest, onActionRequestHandled }: {
  status: string;
  readiness: string;
  taskResult: HomeTaskResult | null;
  setTaskResult: Dispatch<SetStateAction<HomeTaskResult | null>>;
  funcomTokenResult: HomeTaskResult | null;
  setFuncomTokenResult: Dispatch<SetStateAction<HomeTaskResult | null>>;
  runningAction: "start" | "stop" | "restart" | "";
  restartStartObserved: boolean;
  setRunningAction: Dispatch<SetStateAction<"start" | "stop" | "restart" | "">>;
  onLoad: (options?: { fresh?: boolean }) => Promise<HomeLoadResult>;
  confirmAction: ConfirmAction;
  restartGate: RestartGate;
  // Absent (e.g. in tests) means the subsystem rows render as text, not buttons.
  onNavigate?: (tab: Tab) => void;
  // Held by App so it outlives this panel unmounting on a tab switch.
  sampledAtMs?: number;
  setSampledAtMs?: (value: number) => void;
  // One action asked for by the power menu in the top bar, already confirmed there when it stops the server.
  actionRequest?: { action: "start" | "stop" | "restart" | ""; nonce: number };
  onActionRequestHandled?: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [localError, setLocalError] = useState("");
  const [readinessWarning, setReadinessWarning] = useState("");
  const [performance, setPerformance] = useState<PerformanceSnapshot | null>(null);
  const [performanceError, setPerformanceError] = useState("");
  // Only readings taken since this page was opened; the API keeps no history.
  const [cpuTrend, setCpuTrend] = useState<number[]>([]);
  const [restartHistory, setRestartHistory] = useState<RestartHistoryResponse | null>();
  const restartHistoryRequestId = useRef(0);
  const [skin, layoutEditMode] = useSkinConfig();
  const plainLayout = hasDefaultPage(skin, "Home") && !layoutEditMode;
  const homeRoot = useRef<HTMLElement>(null);
  const floating = useFloatingFrame();
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Inside another dashboard only the chosen widget is shown, so the rest is not loaded.
  const { data: live, loading: loadingTiles, checking, reload: reloadLive } = useHomeLive(() => !homeRoot.current?.closest(".skin-embedded-source"));
  const tiles = useTileOrder();
  const [hasLoaded, setHasLoaded] = useState(Boolean(status || readiness));
  const homeActionRunId = useRef(0);
  const homeActionStartedAt = useRef(0);
  const homeRestartLifecycle = useRef<RestartLifecycleState>(createRestartLifecycleState());
  const refreshRunId = useRef(0);

  function setHomeAction(action: "start" | "stop" | "restart" | "") {
    if (action === "restart" || !action) homeRestartLifecycle.current = createRestartLifecycleState();
    setRunningAction(action);
  }

  useEffect(() => {
    if (runningAction && homeActionStartedAt.current === 0) homeActionStartedAt.current = Date.now();
    if (!runningAction) homeActionStartedAt.current = 0;
  }, [runningAction]);

  function applyHomeLoadResult(result: HomeLoadResult) {
    const loaded = result.statusLoaded || result.readinessLoaded;
    if (loaded) {
      setHasLoaded(true);
      setLocalError("");
    }
    // Only a successful read moves the clock. A failed poll leaves the old
    // sample time in place, so its age keeps growing and eventually reads as
    // stale on its own -- no failure counter needed.
    if (loaded && result.sampledAtMs) setSampledAtMs?.(result.sampledAtMs);
    setReadinessWarning(!result.readinessLoaded && result.readinessError ? result.readinessError : "");
    if (!result.statusLoaded && !result.readinessLoaded && result.statusError) setLocalError(friendlyHomeStatusError(result.statusError));
  }

  // Read history independently so it never holds up the server controls
  // or delays showing an error from the main status check.
  async function refreshHistory(isActive: () => boolean) {
    const requestId = ++restartHistoryRequestId.current;
    try {
      const result = await serverApi.restartHistory();
      if (isActive() && restartHistoryRequestId.current === requestId) setRestartHistory(result ?? null);
    } catch {
      if (isActive() && restartHistoryRequestId.current === requestId) setRestartHistory((previous) => previous ?? null);
    }
  }

  // `fresh` is opt-in per caller. The mount read deliberately accepts a cached
  // snapshot -- that read is the whole reason the cache exists -- while an
  // operator pressing Refresh Status is asking to go and look again.
  async function refresh(isActive = () => true, options: { fresh?: boolean } = {}) {
    const runId = ++refreshRunId.current;
    setLoading(true);
    setLocalError("");
    setReadinessWarning("");
    try {
      void refreshHistory(isActive);
      const result = await onLoad({ fresh: options.fresh });
      if (!isActive() || refreshRunId.current !== runId) return;
      if (result.statusLoaded || result.readinessLoaded) {
        applyHomeLoadResult(result);
      } else {
        setLocalError(friendlyHomeStatusError(result.statusError || result.readinessError || "Server status and readiness checks failed."));
      }
    } catch (error) {
      if (isActive() && refreshRunId.current === runId) {
        setLocalError(friendlyHomeStatusError(error instanceof Error ? error.message : String(error)));
      }
    } finally {
      if (isActive() && refreshRunId.current === runId) setLoading(false);
    }
  }

  async function cleanUnusedImages() {
    if (!(await confirmAction(IMAGE_CLEANUP_WARNING, { title: "Clean Images", confirmLabel: "Clean Images", cancelLabel: "Cancel", danger: true }))) return false;
    const final = await finishedTask((await serverApi.cleanupDockerImages()).task, 3600);
    if (final.status !== "succeeded") throw new Error(final.errorMessage || "Review the task details before trying again.");
    reloadLive();
    return true;
  }

  useEffect(() => {
    if (!actionRequest?.action) return;
    onActionRequestHandled?.();
    if (!runningAction) void runServerAction(actionRequest.action);
  }, [actionRequest?.nonce]);

  async function runServerAction(action: "start" | "stop" | "restart", trigger?: HTMLButtonElement) {
    const actionRunId = ++homeActionRunId.current;
    homeActionStartedAt.current = Date.now();
    let commandAction = action;
    const copy = {
      start: { running: "Starting", success: "Battlegroup Started Successfully", failure: "Battlegroup Start Failed" },
      stop: { running: "Stopping", success: "Battlegroup Stopped", failure: "Battlegroup stop failed." },
      restart: { running: "Restarting Battlegroup", success: "Battlegroup Restarted Successfully", failure: "Battlegroup Restart Failed" }
    }[action];
    setLocalError("");
    setHomeAction(action);
    setTaskResult(stackActionPendingResult(action));
    if (action === "restart") {
      const preLoad = await onLoad({ fresh: true }).catch(() => null);
      if (homeActionRunId.current !== actionRunId) return;
      if (preLoad) {
        applyHomeLoadResult(preLoad);
        const preState = getHomeServerState(preLoad.statusText || status, preLoad.readinessText || readiness);
        if (preState.stopped) {
          homeRestartLifecycle.current = { ...homeRestartLifecycle.current, stopObserved: true };
          commandAction = "start";
        }
      }
    }
    let keepPolling = false;
    try {
      let final: Task;
      if (commandAction === "restart") {
        const gated = await runGatedRestart({ restartGate, label: "battlegroup", dispatch: (opts) => serverApi.restart(opts) });
        if (homeActionRunId.current !== actionRunId) return;
        if (gated.outcome === "cancelled") { setTaskResult(null); returnFocusAfterCancel(trigger); return; }
        if (gated.outcome === "queued") { setTaskResult({ status: "succeeded", title: "Restart queued" }); return; }
        if (!gated.task) { setTaskResult(null); return; }
        final = await finishedTask(gated.task);
      } else {
        const response = commandAction === "start" ? await serverApi.start() : await serverApi.stop();
        final = await finishedTask(response.task);
      }
      if (homeActionRunId.current !== actionRunId) return;
      const details = taskTechnicalDetails(final);
      if (action === "restart") homeRestartLifecycle.current = advanceRestartLifecycleFromTaskDetails(homeRestartLifecycle.current, details);
      const postLoad = await onLoad({ fresh: true }).catch(() => null);
      if (homeActionRunId.current !== actionRunId) return;
      if (postLoad) applyHomeLoadResult(postLoad);
      const postState = getHomeServerState(postLoad?.statusText || status, postLoad?.readinessText || readiness);
      const elapsedMs = Date.now() - homeActionStartedAt.current;
      const postReady = isHomeActionComplete(postLoad?.statusText || status, postLoad?.readinessText || readiness, elapsedMs);
      if (action === "restart") {
        homeRestartLifecycle.current = advanceRestartLifecycle(homeRestartLifecycle.current, postLoad?.statusText || status, postLoad?.readinessText || readiness);
      }
      const restartReady = isRestartLifecycleReady(action, homeRestartLifecycle.current);
      if (action === "stop" && isHomeStopComplete(postLoad?.statusText || status, postLoad?.readinessText || readiness)) {
        setTaskResult({ status: "stopped", title: copy.success, details });
      } else if (action === "restart" && restartReady) {
        keepPolling = true;
        if (isHomeActionComplete(postLoad?.statusText || status, postLoad?.readinessText || readiness, elapsedMs)) {
          setTaskResult((current) => preserveTerminalStackResult(current, { status: "succeeded", title: copy.success, details }));
          setHomeAction("");
        }
      } else if (action === "start" && elapsedMs >= 8000 && postReady) {
        keepPolling = true;
        setTaskResult((current) => preserveTerminalStackResult(current, { ...stackActionPendingResult(action, "confirming"), details }));
      } else if (final.status !== "succeeded") {
        if ((action === "start" || action === "restart") && (postState.starting || postState.running)) {
          keepPolling = true;
          setTaskResult((current) => preserveTerminalStackResult(current, { ...stackActionPendingResult(action), details }));
        } else {
          setTaskResult((current) => preserveTerminalStackResult(current, { status: "failed", title: copy.failure, details }));
        }
      } else if (action === "stop") {
        keepPolling = true;
        setTaskResult((current) => preserveTerminalStackResult(current, { ...stackActionPendingResult(action), details }));
      } else if (action === "restart" && final.status === "succeeded") {
        keepPolling = true;
        setTaskResult((current) => preserveTerminalStackResult(current, { ...stackActionPendingResult(action, "waiting"), details }));
      } else if ((action === "start" || action === "restart") && (final.status === "succeeded" || postState.starting || postState.running)) {
        keepPolling = true;
        setTaskResult((current) => preserveTerminalStackResult(current, final.status === "succeeded" ? stackActionPendingResult(action, "waiting") : stackActionPendingResult(action)));
      } else {
        setTaskResult((current) => preserveTerminalStackResult(current, { status: "failed", title: copy.failure, details }));
      }
    } catch (error) {
      if (homeActionRunId.current !== actionRunId) return;
      setTaskResult((current) => preserveTerminalStackResult(current, { status: "failed", title: copy.failure, details: error instanceof Error ? error.message : String(error) }));
    } finally {
      if (homeActionRunId.current === actionRunId && !keepPolling) setHomeAction("");
    }
  }

  useEffect(() => {
    let active = true;
    refresh(() => active);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const readHistory = () => { void refreshHistory(() => active); };
    // Readiness can turn green before the restart task finishes and journals
    // its outcome. Keep watching after the success card has stopped changing.
    if (taskResult) readHistory();
    const timer = window.setInterval(() => { if (!document.hidden) readHistory(); }, 30000);
    window.addEventListener("focus", readHistory);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", readHistory);
    };
  }, [taskResult?.status, taskResult?.title]);

  useEffect(() => {
    let active = true;
    async function checkRecentFuncomAuthLogs() {
      const authCheck = await serverApi.checkFuncomToken("10m").catch(() => null);
      if (!active || !authCheck) return;
      if (authCheck.mismatch) {
        setFuncomTokenResult(funcomTokenMismatchFromLogResult(authCheck.details || ""));
        return;
      }
      if (authCheck.ok && (isFuncomTokenAuthFailure(funcomTokenResult) || hasPersistedFuncomTokenAuthFailure())) {
        setFuncomTokenResult(null);
      }
    }
    checkRecentFuncomAuthLogs();
    const id = window.setInterval(checkRecentFuncomAuthLogs, 10000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [status, readiness, funcomTokenResult?.status, funcomTokenResult?.title, funcomTokenResult?.message, setFuncomTokenResult]);

  useEffect(() => {
    if (runningAction || !homeNeedsWarmRefresh(status, readiness)) return;
    let active = true;
    // fresh: true bypasses the server-side cache by design, so each tick costs a
    // real ~4s status.sh run. Without this guard the interval keeps firing while
    // one is still in flight and they queue back-to-back for the whole warm-up,
    // which is exactly when the host is most loaded. The server dedupes
    // concurrent collects, so this never manufactured parallel subprocesses --
    // it just asked for far more of them than anyone could read.
    let inFlight = false;
    const id = window.setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      // Warming: the whole point is to watch it change, so never cached.
      const result = await onLoad({ fresh: true }).catch(() => null).finally(() => { inFlight = false; });
      if (!active) return;
      if (result) applyHomeLoadResult(result);
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [runningAction, status, readiness, onLoad]);

  useEffect(() => {
    if (runningAction || homeNeedsWarmRefresh(status, readiness)) return;
    let active = true;
    const id = window.setInterval(async () => {
      if (document.hidden) return;
      // Idle: a cached read is acceptable here and on mount. These are the only
      // two paths that tolerate staleness.
      const result = await onLoad().catch(() => null);
      if (!active) return;
      if (result) applyHomeLoadResult(result);
    }, 30000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [runningAction, status, readiness, onLoad]);

  useEffect(() => {
    if (!isRestartSuccessAwaitingFreshStatus(taskResult, status, readiness)) return;
    let active = true;
    // Same guard as the warm-up poll above, and it matters more here: a 1.5s
    // interval against a ~4s uncached read means every tick but the first would
    // land on top of one already running.
    let inFlight = false;
    const id = window.setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      // Waiting for the restart to show up in status; a cached snapshot here
      // would be the pre-restart one.
      const result = await onLoad({ fresh: true }).catch(() => null).finally(() => { inFlight = false; });
      if (!active) return;
      if (result) applyHomeLoadResult(result);
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [taskResult?.status, taskResult?.title, status, readiness, onLoad]);

  useEffect(() => {
    if (!taskResult || taskResult.status === "running") return;
    const id = window.setTimeout(() => setTaskResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [taskResult?.status, taskResult?.title, setTaskResult]);

  useEffect(() => {
    let active = true;
    async function refreshPerformance() {
      try {
        const next = await serverApi.performance();
        if (!active) return;
        setPerformance(next);
        const cpu = next?.cpuPercent;
        if (typeof cpu === "number") setCpuTrend((current) => [...current, cpu].slice(-200));
        setPerformanceError("");
      } catch (error) {
        if (!active) return;
        setPerformanceError(error instanceof Error ? error.message : String(error));
      }
    }
    refreshPerformance();
    const id = window.setInterval(refreshPerformance, 3000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);

  const serverState = getHomeServerState(status, readiness);
  const controlsState = taskResult?.status === "stopped" && !runningAction ? { running: false, stopped: true, starting: false } : serverState;
  const actionRunning = Boolean(runningAction);
  const refreshDisabled = loading || actionRunning;
  const startDisabled = loading || actionRunning || controlsState.running || controlsState.starting;
  const stopDisabled = runningAction === "stop" || (!actionRunning && (loading || controlsState.stopped));
  const restartDisabled = loading || actionRunning || controlsState.stopped;

  if (loading && !hasLoaded) {
    return <section className="sp-stack" ref={homeRoot}>
      <PageHead title="Home" />
      <div className="sp-card sp-stack-s">
        <LoadingStatus label="Loading Server Status and Readiness" />
        <p className="muted">Checking the battlegroup and its services. Server controls will appear when the check finishes.</p>
      </div>
    </section>;
  }

  if (localError && !hasLoaded) {
    return <>
      <PageHead title="Server Status Unavailable" />
      <article className="sp-card sp-stack-s">
        <p role="alert" className="error">{localError}</p>
        <button type="button" className="sp-btn primary sp-home-retry" onClick={() => refresh(undefined, { fresh: true })}>Retry Status Check</button>
      </article>
    </>;
  }

  const funcomTokenCheckRunning = funcomTokenResult?.status === "running";
  const funcomTokenAuthFailure = !funcomTokenCheckRunning && (isFuncomTokenAuthFailure(funcomTokenResult) || hasPersistedFuncomTokenAuthFailure());
  const summary = summarizeHomeStatus(status, readiness, readinessWarning, loading, runningAction, taskResult, restartStartObserved, funcomTokenAuthFailure);
  const overall = summary.identity.find((item) => item.label === "Overall");
  const identityCards = summary.identity.filter((item) => item.label !== "Overall");
  const populationItem = identityCards.find((item) => item.label === "Population");
  const populationWarn = /^warn$/i.test(String(populationItem?.status || ""));
  const populationSegment = homePopulationSegment(populationItem?.value);
  // Drives the dot and the reading beside it from one value, so the two can
  // never disagree about severity.
  const stateTone = homeStateDotTone(overall?.value, summary.health);
  const identity = (label: string) => { const value = String(identityCards.find((item) => item.label === label)?.value || "").trim(); return /^(unknown|unavailable)$/i.test(value) ? "" : value; };
  const identityLine = [identity("Region"), identity("Mode")].filter(Boolean).join(" · ");
  const serverName = identity("Title") || identity("Battlegroup") || "Battlegroup";
  const [onlineText = "", capacity = ""] = populationSegment.match(/\d+/g) || [];
  const online = onlineText ? Number(onlineText) : live.players?.online ?? null;
  const running = !controlsState.stopped;
  const sentence = homeSentence({ value: overall?.value, step: taskResult?.status === "running" ? formatResultMessage(taskResult.message || "") : "", online: !floating ? undefined : populationWarn ? null : online });
  const pendingLabel = loadingTiles ? "Loading Home Overview"
    : restartHistory === undefined ? "Loading Restart History"
      : checking ? "Checking Game Updates and Docker Storage" : "";
  const now = Date.now();
  const offset = live.history?.utcOffsetMinutes ?? -new Date().getTimezoneOffset();
  const restart = live.schedule == null && !live.queue?.length ? live.schedule : nextRestart(live.schedule || "", live.queue || []);
  const restartAt = restart?.kind === "daily" ? nextDailyAt(restart.time, offset, now) : restart?.kind === "queued" ? now + restart.seconds * 1000 : null;
  const lastAutomatic = Math.max(0, ...(live.backups || []).filter((row) => /^automatic/i.test(String(row.type || ""))).map((row) => Number(row.createdSort) || 0));
  const backupAt = live.autoBackup ? nextBackupAt(live.autoBackup, lastAutomatic, offset, now) : null;
  const events: HorizonEvent[] = [
    ...(backupAt ? [{ kind: "backup" as const, at: backupAt, run: () => onNavigate?.("Backups") }] : []),
    ...(restartAt ? [{ kind: "restart" as const, at: restartAt, run: () => onNavigate?.("Server Control") }] : [])
  ];
  const settled = !actionRunning && running && stateTone !== "motion" && stateTone !== "loading";
  const attention: AttentionItem[] = [
    ...(settled ? summary.health.filter((item) => ["fail", "warn"].includes(normalizeStatus(item.status))).map((item) => {
      const route = Object.hasOwn(HOME_SUBSYSTEM_ROUTES, item.id) ? HOME_SUBSYSTEM_ROUTES[item.id] : undefined;
      return { id: `health-${item.id}`, kind: "health" as const, title: item.label, text: [formatDisplayValue(item.value), item.detail].filter(Boolean).join(", "), bad: normalizeStatus(item.status) === "fail", action: route && onNavigate ? { label: `Open ${route}`, run: () => onNavigate(route) } : undefined };
    }) : []),
    ...(live.game?.latest ? [{ id: `game-${live.game.latest}`, kind: "update" as const, title: "Game Update Available", text: `Build ${live.game.latest} is out. Players on the new version cannot join until it is installed.`, action: onNavigate && { label: "Review Update", run: () => onNavigate("Updates") } }] : []),
    ...(live.docker ? [{ id: "docker-images", kind: "storage" as const, title: live.docker.title, text: "Left over from older versions. Running services do not use them.", action: { label: "Clean Up", busy: "Cleaning Up…", done: "Cleaned Up", run: cleanUnusedImages } }] : [])
  ];

  return <>
    <LayoutZone page="Home" className="sp-home" ariaLabelledBy="home-status-heading">
      <LayoutWidget id="home.hero" widgetTitle="Battlegroup Status & Actions">
        <section ref={homeRoot} className="sp-home-hero" aria-labelledby="home-status-heading">
          <div className="sp-home-headline"><div className={floating ? undefined : "home-hero-identity"}>
            <h1 id="home-status-heading" className="sp-home-title" data-tone={stateTone}><span data-no-translate>{serverName}</span> <span>{homeHeadline(overall?.value)}</span></h1>
            {floating ? <p className="sp-home-sentence" aria-live="polite">{sentence}</p> : <div className="sp-home-meta">
              {identityLine && <span>{identityLine}</span>}
              {populationSegment && <span className={populationWarn ? "home-population-warn" : undefined}>{populationSegment}</span>}
              <StatusFreshness sampledAtMs={sampledAtMs} />
            </div>}
          </div><div className={floating ? "sp-actions" : "sp-actions sp-home-actions"}>
            {!floating && <button type="button" className="sp-btn sp-refresh" disabled={refreshDisabled} onClick={() => { reloadLive(); void refresh(undefined, { fresh: true }); }}>
              <RefreshCw size={16} aria-hidden="true" /><span className="sp-btn-text">{loading ? "Refreshing" : "Refresh Status"}</span>
            </button>}
            {!floating && !controlsState.stopped && !startDisabled && <button type="button" className="sp-btn" onClick={() => runServerAction("start")}><Play size={16} aria-hidden="true" />Start Battlegroup</button>}
            {controlsState.stopped
              ? <button type="button" className="sp-btn primary" disabled={startDisabled} onClick={() => runServerAction("start")}><Play size={16} aria-hidden="true" />Start Battlegroup</button>
              : <button type="button" className="sp-btn primary" disabled={restartDisabled} onClick={(event) => runServerAction("restart", event.currentTarget)}><RotateCw size={16} aria-hidden="true" />Restart Battlegroup</button>}
            {floating && <MenuButton items={[
              { icon: RefreshCw, label: loading ? "Refreshing" : "Refresh Status", disabled: refreshDisabled, run: () => { reloadLive(); void refresh(undefined, { fresh: true }); } },
              { icon: Info, label: "Server Details", note: "Address, region and last restart", run: () => setDetailsOpen(true) },
              { icon: LayoutGrid, label: "Reset Widget Order", run: () => { const before = tiles.order; tiles.save(tiles.defaults); toast("Widget Order Reset", { undo: () => tiles.save(before) }); } },
              ...(!controlsState.stopped && !startDisabled ? [{ icon: Play, label: "Start Battlegroup", run: () => { void runServerAction("start"); } }] : []),
              ...(controlsState.stopped ? [] : ["-" as const, { icon: Square, label: "Stop Battlegroup", note: online ? `Disconnects ${online} ${online === 1 ? "player" : "players"}` : undefined, danger: true, hold: true, disabled: stopDisabled, run: () => { void runServerAction("stop"); } }])
            ]} />}
            {!floating && !controlsState.stopped && <HoldButton disabled={stopDisabled} title={online ? `Disconnects ${online} ${online === 1 ? "player" : "players"}` : undefined} onConfirm={() => { void runServerAction("stop"); }}>
              <Square size={16} aria-hidden="true" />Hold to Stop
            </HoldButton>}
          </div></div>
          {!floating && <p className="sp-home-sentence" aria-live="polite">{sentence}</p>}
          {!floating && <div className="sp-home-facts"><Facts items={serverFacts()} /></div>}
          {taskResult && taskResult.status !== "running" && <HomeTaskResultCard result={taskResult} />}
          {localError && <p className="sp-note bad" role="alert">{localError}</p>}
          {readinessWarning && <p className="sp-note">{readinessWarning}</p>}
          {floating && isStatusSampleStale(sampledAtMs, now) && <StatusFreshness sampledAtMs={sampledAtMs} />}
          {pendingLabel && !localError && !readinessWarning && !actionRunning && <LoadingStatus label={pendingLabel} />}
          <PendingRefillNote />
          <HomeHorizon playersOnline={online} performance={performance} history={live.history || null} restarts={restartHistory?.rows || []} events={events} running={running} />
          <HomeAttention items={attention} checked={hasLoaded && !loading && !pendingLabel && !localError && !readinessWarning} />
        </section>
      </LayoutWidget>
      {plainLayout && homeTiles()}
      {!plainLayout && <><LayoutWidget id="home.subsystems" widgetTitle="Readiness & Health">
        <section className="sp-card sp-stack-s"><h2>Readiness & Health</h2>{readinessDetail()}</section>
      </LayoutWidget>
      <LayoutWidget id="home.performance" widgetTitle="Host Performance">
        <section className="sp-card sp-stack-s"><h2>Performance</h2>{performanceDetail()}</section>
      </LayoutWidget>
      <LayoutWidget id="home.highlights" widgetTitle="Feature Highlights">
        <HomeHighlights />
      </LayoutWidget></>}
    </LayoutZone>
    {!plainLayout && <div className="sp-home-extra">{homeTiles(["readiness", "load", "tanks"])}</div>}
    {detailsOpen && <Dialog title="Server Details" onClose={() => setDetailsOpen(false)}>
      <p className="home-hero-identity">{[identityLine, populationSegment].filter(Boolean).join(" · ") || "Server details are still loading."}</p>
      <Facts items={serverFacts()} />
      <StatusFreshness sampledAtMs={sampledAtMs} />
    </Dialog>}
  </>;

  function serverFacts(): [string, ReactNode][] {
    return [
      ...HOME_HERO_META_LABELS.map((label): [string, ReactNode] => [label, formatDisplayValue(identityCards.find((item) => item.label === label)?.value || "Unknown")]),
      ["Last Battlegroup Restart", restartHistory === undefined ? "—" : restartHistory === null ? "Unavailable"
        : restartHistory.lastBattlegroupRestart ? formatRestartTime(restartHistory.lastBattlegroupRestart.finishedAt) : "Not Recorded Yet"]
    ];
  }
  function readinessDetail() { return <HomeSubsystemList items={summary.health} details={homeRowDetails(status, readiness, funcomTokenAuthFailure)} onNavigate={onNavigate} />; }
  function performanceDetail() { return <HomePerformance performance={performance} error={performanceError} />; }
  function homeTiles(hidden: Parameters<typeof HomeTiles>[0]["hidden"] = []) {
    return <>
      {!floating && tiles.order.some((id, index) => id !== tiles.defaults[index]) && <div className="sp-flex"><button type="button" className="sp-btn sm" onClick={() => {
        const before = tiles.order;
        tiles.save(tiles.defaults);
        toast("Widget Order Reset", { undo: () => tiles.save(before) });
      }}><LayoutGrid size={16} aria-hidden="true" />Reset Widget Order</button></div>}
      <HomeTiles live={live} order={tiles.order} onOrder={tiles.save} hidden={hidden} running={running} capacity={capacity} restart={restart} restartAt={restartAt} backupAt={backupAt}
      performance={performance} cpuTrend={cpuTrend} readiness={summary.health.map((item) => ({ id: item.id, label: item.label, tone: normalizeStatus(item.status) as "pass" | "warn" | "fail" | "info" }))}
      readinessDetail={readinessDetail()} performanceDetail={performanceDetail()} highlights={<HomeHighlights />} facts={serverFacts()} onNavigate={onNavigate} onReload={reloadLive} onCheck={() => refresh(undefined, { fresh: true })} />
    </>;
  }
}

/** The state as the end of a sentence that starts with the server's name. */
export function homeHeadline(value: unknown) {
  const heading = homeOverallHeading(value);
  const known: Record<string, string> = { Ready: "Is Ready", Starting: "Is Starting", Stopping: "Is Stopping", Restarting: "Is Restarting", Stopped: "Is Stopped", Warming: "Is Warming Up", "Getting Ready": "Is Getting Ready", "Needs Review": "Needs Review", Checking: "Is Being Checked", Unknown: "Has No Status Yet" };
  return Object.hasOwn(known, heading) ? known[heading] : `– ${heading}`;
}
function homeSentence({ value, step, online }: { value: unknown; step: string; /** Given in the floating frame, which has no separate line for it. */ online?: number | null }) {
  if (step) return step;
  const heading = homeOverallHeading(value);
  if (heading === "Stopped") return "Nobody can join until you start the Battlegroup.";
  if (/^(Starting|Restarting|Warming|Getting Ready)$/.test(heading)) return "Maps come back one after another. Players can join once they are ready.";
  if (heading === "Stopping") return "World state is saved before the maps close.";
  if (/^(Checking|Unknown)$/.test(heading)) return "Server details are still loading.";
  if (heading !== "Ready") return "Something needs your attention. The list below says what.";
  if (online === undefined) return "";
  if (online === null) return "Players can join.";
  if (online === 0) return "Players can join. Nobody is in the desert right now.";
  return online === 1 ? "Players can join. 1 is in the desert right now." : `Players can join. ${online} are in the desert right now.`;
}

export type HomeStateTone = "ok" | "motion" | "attention" | "failed" | "loading" | "nodata";

// Splits the readings by what the operator should do about them, rather than
// putting six of the ten on one amber -- a restart in flight and a failed
// readiness check are not the same problem.
export function homeStateDotTone(overallValue: unknown, health: { status: string }[] = []): HomeStateTone {
  const value = String(overallValue || "").trim().toLowerCase();
  // Self-resolving states win over the escalation below: during a stop or
  // restart the subsystems are legitimately down, and red would cry wolf.
  if (/^(starting|stopping|restarting)\b/.test(value)) return "motion";
  if (value === "checking") return "loading";
  // Stopped is reported at full severity, same as the rows below it: one
  // state, one colour. It is checked before the escalation so a stop reads as
  // stopped rather than as whichever subsystem happens to have failed.
  if (value === "stopped") return "failed";
  if (value === "unknown" || value === "status loaded") return "nodata";
  // summarizeHomeStatus can report "OK" while Funcom/FLS is FAILED (the
  // token-mismatch branch overrides its ready override), so the heading word
  // alone is not the worst thing on screen.
  if (health.some((item) => normalizeStatus(String(item.status || "")) === "fail")) return "failed";
  if (value === "ok") return "ok";
  return "attention";
}

// summarizeHomeStatus yields "Restarting Battlegroup", which under the
// "Battlegroup Status:" prefix would say Battlegroup twice. Trimmed here, not in
// the summary -- that value is shared with homeNeedsWarmRefresh and with
// isHomeActionComplete, which matches /^OK$/ to detect a finished restart. So
// "OK" is renamed for display only, never in the summary.
// Does this heading read green to the operator?
//
// The union is deliberate. homeStateDotTone with an empty health array asks
// "how green is this word on its own", which already encodes the carve-outs
// this must respect -- motion for starting/stopping, failed for stopped, nodata
// for unknown. homeOverallBadge closes the other half: friendlyHomeOverall
// passes an unrecognised Overall: token straight through, and inferStatus
// badges Healthy, Running, Up, Listening and Found as Ready.
//
// A false positive here is safe: the only thing it enables is a downgrade.
export function heroReadsGreen(value: unknown) {
  return homeStateDotTone(value, []) === "ok" || homeOverallBadge(String(value || "")) === "Ready";
}

export function homeOverallHeading(value: unknown) {
  const text = formatDisplayValue(value || "Unknown");
  if (/^ok$/i.test(text.trim())) return "Ready";
  return text.replace(/\s+battlegroup$/i, "");
}

// Shown even when Unknown: with the Server Identity band gone this is the only
// place they appear, so an absent one must read as absent rather than vanish.
const HOME_HERO_META_LABELS = ["Server IP", "Battlegroup"];


// formatHomePopulation yields "14", "14 / 40", "14 / ?" or "Unavailable", all of
// which read as a bare trailing number unlabelled. "Unavailable" is kept rather
// than dropped: with the warn tone it says the count could not be read.
function homePopulationSegment(value: unknown) {
  const text = String(value || "").trim();
  if (!text || /^unknown$/i.test(text)) return "";
  // Absence, not a warning. This used to read "population unavailable", and the
  // caller suppressed the whole segment by inspecting the HEADING -- so hiding
  // the count was coupled to whatever word the hero happened to be showing.
  // A count that cannot be read is simply not shown; the reason belongs to the
  // row that owns it.
  if (/^unavailable$/i.test(text)) return "";
  return `${text} Online`;
}

// Owns its 1s tick so the per-second re-render stays here instead of redrawing
// every card in the panel.
function StatusFreshness({ sampledAtMs }: { sampledAtMs: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  if (!sampledAtMs) return null;
  const stale = isStatusSampleStale(sampledAtMs, now);
  const ago = formatFreshness(sampledAtMs, now);
  return <p className={stale ? "home-freshness stale" : "home-freshness"}>
    {stale ? `Status may be stale — last updated ${ago}` : `Updated ${ago}`}
  </p>;
}

// A row is a button when the subsystem has somewhere to be dealt with, so a
// warning routes to the tab that can fix it instead of being a dead end.
function HomeSubsystemList({ items, details, onNavigate }: { items: HomeHealthRow[]; details: Record<string, HomeDetailGroup[]>; onNavigate?: (tab: Tab) => void }) {
  return <section className="home-subsystems" aria-label="Readiness and health">
    <ul className="home-subsystem-list">
      {items.map((item) => {
        // hasOwn, not a bare index: a plain object inherits Object.prototype,
        // so a label of "constructor" would return a truthy non-Tab value and
        // reach setTab. Fail-closed if labels ever stop being literals.
        const route = Object.hasOwn(HOME_SUBSYSTEM_ROUTES, item.id) ? HOME_SUBSYSTEM_ROUTES[item.id] : undefined;
        const tone = normalizeStatus(item.status), names = (details[item.id]?.[0]?.rows || []).slice(0, 6).map((row) => row.name).join(", ");
        const body = <>
          <span className={`sp-home-checkmark ${tone}`}>{tone === "pass" ? <CheckDraw /> : tone === "fail" ? <X size={16} aria-hidden="true" /> : <Minus size={16} aria-hidden="true" />}</span>
          <span className="sp-home-checkname"><span className="home-subsystem-label">{item.label}</span>{names && <small data-no-translate>{names}</small>}</span>
          <span className="home-subsystem-value">
            {/* A healthy row's value is the literal "OK" beside a "Ready"
                pill saying the same thing twice -- and healthy is the common
                case. Anything else ("Warming", "Token Mismatch Detected",
                "3 of 8 up") is the detail the pill cannot carry, so it stays. */}
            {!/^OK$/i.test(item.value) && <span>{formatDisplayValue(item.value)}</span>}
            {item.detail && <span className="home-subsystem-count">{item.detail}</span>}
            <StatusPill value={item.status} />
          </span>
        </>;
        // detail carries how much of each subsystem is ready ("7 of 7"). It is
        // rendered inline rather than as a title, since a tooltip would hide the
        // count behind a hover the reading is not worth.
        const groups = details[item.id] || [];
        return <li key={item.id} className="home-subsystem-row home-subsystem-row-info">
          {route && onNavigate
            ? <button type="button" className="home-subsystem-button" onClick={() => onNavigate(route)} aria-label={`${item.label}: ${item.value}${item.detail ? `, ${item.detail}` : ""}. Open ${route}`}>{body}</button>
            : <div className="home-subsystem-static">{body}</div>}
          {/* Beside the row, not inside it: the row is itself a button. */}
          {groups.length > 0 && <InfoTooltip id={`home-detail-${item.id}`} label={`${item.label} details`} portal interactive>
            <HomeDetailList groups={groups} />
          </InfoTooltip>}
        </li>;
      })}
    </ul>
  </section>;
}

function HomeDetailList({ groups }: { groups: HomeDetailGroup[] }) {
  return <span className="home-detail">
    {groups.map((group) => <span className="home-detail-group" key={group.title}>
      <span className="home-detail-title">{group.title}</span>
      {group.rows.map((row, index) => <span className="home-detail-row" key={`${row.name}-${index}`} data-no-translate>
        <span>{row.name}</span>
        <span className={`home-detail-value ${homeDetailTone(row.value)}`}>{row.value}</span>
        {row.note && <span className="home-detail-note">{row.note}</span>}
      </span>)}
    </span>)}
  </span>;
}

// Rows in the same style as Readiness & Health beside it, so the two lower
// blocks read as a pair.
function HomePerformance({ performance, error }: { performance: PerformanceSnapshot | null; error: string }) {
  const rows = [
    {
      label: "CPU Usage",
      value: performance?.cpuPercent == null ? "Sampling..." : `${performance.cpuPercent.toFixed(1)}%`,
      percent: performance?.cpuPercent ?? null,
      metered: true,
      detail: "Host Processor Load"
    },
    {
      label: "Memory",
      value: performance?.memory.percent == null ? "Unknown" : `${performance.memory.percent.toFixed(1)}%`,
      percent: performance?.memory.percent ?? null,
      metered: true,
      detail: performance ? `${formatBytes(performance.memory.usedBytes)} / ${formatBytes(performance.memory.totalBytes)}` : "Waiting for Sample"
    },
    {
      label: "Disk",
      value: performance?.disk.percent == null ? "Unknown" : `${performance.disk.percent.toFixed(1)}%`,
      percent: performance?.disk.percent ?? null,
      metered: true,
      detail: performance ? `${formatBytes(performance.disk.usedBytes)} / ${formatBytes(performance.disk.totalBytes)}` : "Waiting for Sample"
    },
    {
      label: "Uptime",
      value: performance?.uptime || "0d 00h 00m",
      percent: null,
      // Not a utilisation figure, so no badge and no bar -- distinct from a
      // metered card whose reading has not arrived yet.
      metered: false,
      detail: "Host Uptime"
    }
  ];
  return <section className="home-performance" aria-label="Performance">
    {error && !performance && <p className="error">{error}</p>}
    <ul className="home-subsystem-list">
      {rows.map((item) => {
        const rowStatus = item.metered ? performanceCardStatus(item.percent, Boolean(performance)) : "";
        return <li className="home-subsystem-row home-perf-row" key={item.label}>
          <div className="home-subsystem-static home-perf-line">
            <span className="home-subsystem-label home-perf-label">{item.label}</span>
            <span className="home-perf-meter">
              {item.metered && item.percent !== null && <span className="metric-track" aria-hidden="true"><span className={performanceTrackTone(item.percent, Boolean(performance))} style={{ width: `${clampPercent(item.percent)}%` }} /></span>}
            </span>
            <span className="home-perf-figure">
              <span className="home-perf-detail">{item.detail}</span>
              <span className="home-perf-value">{item.value}</span>
              {rowStatus && <StatusPill value={rowStatus} />}
            </span>
          </div>
        </li>;
      })}
    </ul>
  </section>;
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let next = value;
  let index = 0;
  while (next >= 1024 && index < units.length - 1) {
    next /= 1024;
    index += 1;
  }
  return `${next >= 10 || index === 0 ? next.toFixed(0) : next.toFixed(1)} ${units[index]}`;
}

function clampPercent(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function HomeTaskResultCard({ result }: { result: HomeTaskResult }) {
  const pending = result.status === "running";
  return <div className={`result-panel home-task-result result-${result.status === "succeeded" || result.status === "stopped" ? "ok" : result.status === "failed" ? "fail" : "running"}`} aria-live="polite">
    <strong className={pending ? "loading-dots" : ""}>{formatResultTitle(result.title, pending)}</strong>
    {result.message && <p>{formatResultMessage(result.message)}</p>}
    {result.details && <TechnicalDetails title="Technical details" text={result.details} />}
  </div>;
}

// Server Control sections as page tabs (components/common/PageTabs.tsx).
const SERVER_CONTROL_TABS: PageTab[] = [
  { id: "control", label: "Control", icon: Power, widgets: ["server.lifecycle", "server.config", "server.token"] },
  { id: "connection", label: "Connection", icon: Network, widgets: ["server.ports", "server.privateNetwork"] },
  { id: "health", label: "Health", icon: Activity, widgets: ["server.readiness", "server.doctor"] },
  { id: "restarts", label: "Restarts", icon: History, widgets: ["server.history"] }
];

export function ServerPanel(props: {
  setTask: (task: Task) => void;
  setStatus: (text: string) => void;
  status: string;
  setReadiness: (text: string) => void;
  setPorts: (text: string) => void;
  setDoctor: Dispatch<SetStateAction<string>>;
  ports: string;
  readiness: string;
  doctor: string;
  storageCleanupResult: HomeTaskResult | null;
  serverConfigResult: HomeTaskResult | null;
  setServerConfigResult: Dispatch<SetStateAction<HomeTaskResult | null>>;
  setStorageCleanupResult: Dispatch<SetStateAction<HomeTaskResult | null>>;
  storageCleanupOperation: StorageCleanupOperation;
  setStorageCleanupOperation: Dispatch<SetStateAction<StorageCleanupOperation>>;
  taskResult: HomeTaskResult | null;
  setTaskResult: Dispatch<SetStateAction<HomeTaskResult | null>>;
  funcomTokenResult: HomeTaskResult | null;
  setFuncomTokenResult: Dispatch<SetStateAction<HomeTaskResult | null>>;
  runningAction: "start" | "stop" | "restart" | "";
  restartStartObserved: boolean;
  setRunningAction: Dispatch<SetStateAction<"start" | "stop" | "restart" | "">>;
  onError: (text: string) => void;
  onRedeploy: () => void;
  confirmAction: ConfirmAction;
  restartGate: RestartGate;
}) {
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [serverTitle, setServerTitle] = useState(() => findLineValue(props.status, ["title", "server title", "SERVER_TITLE"]) || "");
  const hostname = useServerHostname();
  const [savedServerTitle, setSavedServerTitle] = useState(serverTitle);
  const [serverMode, setServerMode] = useState<ServerMode>(() => normalizeServerMode(findLineValue(props.status, ["mode", "server mode", "SERVER_IP_MODE"])) || "public");
  const [savedServerMode, setSavedServerMode] = useState<ServerMode>(serverMode);
  const { serverConfigResult: titleResult, setServerConfigResult: setTitleResult } = props;
  const [funcomToken, setFuncomToken] = useState("");
  const [serviceRestartResult, setServiceRestartResult] = useState<HomeTaskResult | null>(null);
  const [serviceRestartingService, setServiceRestartingService] = useState("");
  const [networkBindResult, setNetworkBindResult] = useState<HomeTaskResult | null>(null);
  const { storageCleanupResult, setStorageCleanupResult, storageCleanupOperation, setStorageCleanupOperation } = props;
  const [doctorLoading, setDoctorLoading] = useState(!props.doctor);
  const [initialStatusPending, setInitialStatusPending] = useState(!props.status && !props.readiness);
  const [doctorError, setDoctorError] = useState("");
  const [cleanupSchedule, setCleanupSchedule] = useState<DockerCleanupSchedule | null>(null);
  const [cleanupScheduleSaving, setCleanupScheduleSaving] = useState(false);
  const [cleanupScheduleError, setCleanupScheduleError] = useState("");
  const [cleanupScheduleLoadError, setCleanupScheduleLoadError] = useState("");
  const serverTabs = usePageTabs("arrakis.serverControlTab", SERVER_CONTROL_TABS);
  const [skin] = useSkinConfig();
  // Keep the token widget available independently in custom layouts and the editor.
  const floating = useFloatingFrame();
  const combineServerSettings = hasDefaultPage(skin, "Server Control") && !serverTabs.layoutEditMode;
  const shows = serverTabs.shows;
  const localIp = useLocalIp(serverMode === "local" && shows("server.privateNetwork"));
  const needsLocalIp = serverMode === "local" && (serverMode !== savedServerMode || localIp.changed);
  const doctorVisible = shows("server.doctor");
  const cleanupScheduleFacts: [string, string][] = [];
  if (cleanupSchedule?.nextRunAt) cleanupScheduleFacts.push(["Next Cleanup", new Date(cleanupSchedule.nextRunAt).toLocaleString()]);
  if (cleanupSchedule?.lastRunAt) {
    cleanupScheduleFacts.push(["Last Cleanup", new Date(cleanupSchedule.lastRunAt).toLocaleString()]);
    cleanupScheduleFacts.push(["Result", cleanupSchedule.lastStatus === "succeeded" ? "Completed" : "Failed"]);
  }
  const controlActionRunId = useRef(0);
  const controlActionStartedAt = useRef(0);
  const controlRestartLifecycle = useRef<RestartLifecycleState>(createRestartLifecycleState());
  const serviceRestartRunId = useRef(0);
  const doctorRequestId = useRef(0);
  useLayoutEffect(() => {
    const details = storageCleanupResult?.details || "";
    if (storageCleanupResult?.status !== "succeeded" || !storageCleanupReportLines(details).length) return;
    // Runs before painting success, including when a cleanup finishes while
    // this page is away. An older in-flight Doctor response must not undo it.
    doctorRequestId.current += 1;
    props.setDoctor((previous) => applyStorageCleanupReport(previous, details));
    setDoctorLoading(false);
    setDoctorError("");
  }, [storageCleanupResult, props.setDoctor]);
  const { taskResult, setTaskResult, funcomTokenResult, setFuncomTokenResult, runningAction, setRunningAction, confirmAction, restartGate } = props;
  const actionRunning = Boolean(runningAction);
  const serviceRestartRunning = serviceRestartResult?.status === "running";
  const titleSaving = titleResult?.status === "running";
  const funcomTokenSaving = funcomTokenResult?.status === "running";
  const storageCleanupRunning = storageCleanupResult?.status === "running";
  const serverState = getHomeServerState(props.status, props.readiness);
  async function run(action: () => Promise<unknown>) {
    props.onError("");
    try { await action(); } catch (error) { props.onError(error instanceof Error ? error.message : String(error)); }
  }
  function setControlAction(action: "start" | "stop" | "restart" | "") {
    if (action === "restart" || !action) controlRestartLifecycle.current = createRestartLifecycleState();
    setRunningAction(action);
  }
  async function loadControlStatus(includeDiagnostics = false): Promise<HomeLoadResult> {
    const currentDoctorRequestId = includeDiagnostics ? ++doctorRequestId.current : 0;
    if (includeDiagnostics) {
      setDoctorLoading(true);
      setDoctorError("");
    }
    if (includeDiagnostics) {
      // Doctor can take much longer than status/readiness. Publish each
      // independent section without holding the main controls behind it.
      void serverApi.ports().then((ports) => props.setPorts(ports.stdout)).catch(() => null);
      void serverApi.doctor().then((doctor) => {
        if (currentDoctorRequestId !== doctorRequestId.current) return;
        props.setDoctor(doctor.stdout || doctor.stderr || "");
        setDoctorLoading(false);
      }).catch((error) => {
        if (currentDoctorRequestId !== doctorRequestId.current) return;
        setDoctorError(error instanceof Error ? error.message : String(error));
        setDoctorLoading(false);
      });
    }
    const [nextStatus, nextReadiness] = await Promise.allSettled([serverApi.status(), serverApi.readiness()]);
    const result: HomeLoadResult = { statusLoaded: false, readinessLoaded: false, statusError: "", readinessError: "", statusText: "", readinessText: "", sampledAtMs: 0 };
    if (nextStatus?.status === "fulfilled") {
      result.statusText = nextStatus.value.stdout;
      result.statusLoaded = true;
      result.sampledAtMs = Date.parse(nextStatus.value.sampledAt || "") || Date.now();
      props.setStatus(nextStatus.value.stdout);
    } else if (nextStatus) {
      result.statusError = nextStatus.reason instanceof Error ? nextStatus.reason.message : String(nextStatus.reason);
    }
    if (nextReadiness?.status === "fulfilled") {
      const readinessText = nextReadiness.value.stdout || nextReadiness.value.stderr || "";
      result.readinessText = readinessText;
      result.readinessLoaded = Number(nextReadiness.value.exitCode || 0) === 0;
      if (!result.readinessLoaded) result.readinessError = nextReadiness.value.stderr || nextReadiness.value.stdout || "Readiness checks are not ready yet.";
      props.setReadiness(readinessText);
    } else if (nextReadiness) {
      result.readinessError = nextReadiness.reason instanceof Error ? nextReadiness.reason.message : String(nextReadiness.reason);
    }
    if (!result.statusLoaded && result.statusError) props.onError(friendlyHomeStatusError(result.statusError));
    return result;
  }
  async function saveServerConfig(privateAddress?: string) {
    const targetMode = privateAddress ? "local" : serverMode;
    const targetIp = privateAddress ?? localIp.value;
    const includeIp = !!privateAddress || needsLocalIp;
    const title = serverTitle.trim();
    if (!privateAddress && !title) {
      setTitleResult({ status: "failed", title: "Settings Save Failed", message: "Server title cannot be empty." });
      return;
    }
    const titleChanged = !privateAddress && title !== savedServerTitle.trim();
    const modeChanged = targetMode !== savedServerMode;
    const hostnameChanged = !privateAddress && hostname.changed;
    const networkChanged = !!privateAddress || modeChanged || localIp.changed;
    if (!privateAddress && (!hostname.ready || !hostname.valid || (needsLocalIp && !localIp.ready))) return;
    if (!titleChanged && !networkChanged && !hostnameChanged) {
      setTitleResult({ status: "succeeded", title: "No Changes to Save" });
      return;
    }
    const changeList = [
      titleChanged ? `title to "${title}"` : "",
      modeChanged ? `mode to ${titleCase(targetMode)}` : "",
      includeIp ? `Local IP to ${targetIp === "auto" ? "Automatic" : targetIp}` : ""
    ].filter(Boolean).join(" and ");
    if ((titleChanged || networkChanged) && !(await confirmAction(`Change server ${changeList}? ${serverSettingsRestartNotice(networkChanged)}${hostnameChanged ? " The hostname will be saved afterward and requires your next Battlegroup restart." : ""}`))) return;
    setTitleResult({ status: "running", title: "Saving Settings" });
    props.onError("");
    try {
      if (!titleChanged && !networkChanged) {
        await hostname.save();
        setTitleResult({ status: "succeeded", title: "Settings Saved — Battlegroup Restart Required" });
        return;
      }
      const final = await waitForTaskWithUpdates((await serverApi.saveConfig({
        ...(titleChanged ? { title } : {}),
        ...(networkChanged ? { mode: targetMode } : {}),
        ...(includeIp ? { localIp: targetIp } : {})
      })).task, task => {
        if (isTerminalTask(task.status)) return;
        const title = serverSettingsProgressTitle(task.logLines);
        setTitleResult(previous => previous?.title === title ? previous : { status: "running", title });
      });
      const details = taskTechnicalDetails(final);
      if (final.status === "succeeded") setTitleResult({ status: "running", title: "Refreshing Server Status" });
      await loadControlStatus(false).catch(() => null);
      if (final.status === "succeeded") {
        if (titleChanged) setSavedServerTitle(title);
        if (modeChanged) setSavedServerMode(targetMode);
        if (privateAddress) setServerMode("local");
        if (networkChanged) localIp.saved(targetMode === "local" ? targetIp : "auto");
        if (hostnameChanged) await hostname.save();
      }
      setTitleResult(final.status === "succeeded"
        ? { status: "succeeded", title: hostnameChanged ? "Settings Saved — Battlegroup Restart Required" : "Settings Saved Successfully", details }
        : { status: "failed", title: "Settings Save Failed", details });
    } catch (error) {
      setTitleResult({ status: "failed", title: "Settings Save Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }
  async function saveFuncomToken() {
    const token = funcomToken.trim();
    if (!token) {
      setFuncomTokenResult({ status: "failed", title: "Token Save Failed", message: "Funcom token cannot be empty." });
      return;
    }
    if (!(await confirmAction("Save the new Funcom token and restart the Dune console so services reload it?"))) return;
    const checkSince = new Date().toISOString();
    setFuncomTokenResult({ status: "running", title: "Saving Funcom Token..." });
    props.onError("");
    try {
      const response = await serverApi.saveFuncomToken(token);
      setFuncomToken("");
      setFuncomTokenResult({ status: "running", title: "Restarting Server" });
      const final = await waitForTaskWithUpdates(response.task, (next) => setFuncomTokenResult(funcomTokenRestartTaskResult(next)));
      const details = taskTechnicalDetails(final);
      if (final.status !== "succeeded") {
        setFuncomTokenResult({ status: "failed", title: "Funcom Token Change Failed", message: "The token was saved, but the server restart failed. Check the task details and try again.", details });
        return;
      }
      const validation = await waitForFuncomTokenRestartValidation(checkSince, details, loadControlStatus, setFuncomTokenResult);
      setFuncomTokenResult(validation);
    } catch (error) {
      setFuncomTokenResult({ status: "failed", title: "Funcom Token Change Failed", message: "Double-check the token and try again.", details: error instanceof Error ? error.message : String(error) });
    }
  }
  async function fixNetworkBinding() {
    if (!(await confirmAction("Set net.ipv4.ip_nonlocal_bind=0 on this host? This fixes public NAT socket binding, but existing game servers must be restarted to rebind their UDP sockets.", { confirmLabel: "Fix Binding" }))) return;
    setNetworkBindResult({ status: "running", title: "Fixing Binding" });
    props.onError("");
    try {
      const final = await finishedTask((await serverApi.fixNetworkBinding()).task);
      const details = taskTechnicalDetails(final);
      await loadControlStatus(true).catch(() => null);
      setNetworkBindResult(final.status === "succeeded"
        ? { status: "succeeded", title: "Binding Fixed", message: "Restart the battlegroup so game sockets bind to the local IP.", details }
        : { status: "failed", title: "Fix Failed", message: "Run the command shown in Doctor manually, then restart the battlegroup.", details });
    } catch (error) {
      setNetworkBindResult({ status: "failed", title: "Fix Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }
  async function cleanupDockerStorage(operation: "images" | "build-cache") {
    const buildCache = operation === "build-cache";
    const confirmed = await confirmAction(
      buildCache
        ? "Remove all unused Docker build cache? This does not remove running containers, images, volumes, databases, game files, or backups. Docker protects cache used by active builds. Build cache is shared across this Docker host, and future image rebuilds may take longer after cleanup."
        : IMAGE_CLEANUP_WARNING,
      {
        title: buildCache ? "Clean Docker Build Cache?" : "Clean Images",
        confirmLabel: buildCache ? "Clean Build Cache" : "Clean Images",
        cancelLabel: "Cancel",
        danger: true
      }
    );
    if (!confirmed) return;

    setStorageCleanupOperation(operation);
    setStorageCleanupResult({
      status: "running",
      title: buildCache ? "Cleaning Docker Build Cache" : "Clean Images",
      message: buildCache ? "Removing unused Docker build cache." : "Cleaning..."
    });
    props.onError("");
    try {
      const response = buildCache ? await serverApi.cleanupDockerBuildCache() : await serverApi.cleanupDockerImages();
      const final = await finishedTask(response.task, 3600);
      const details = taskTechnicalDetails(final);
      const verified = final.status === "succeeded" && storageCleanupReportLines(details).length > 0;
      setStorageCleanupResult(final.status === "succeeded"
        ? {
            status: "succeeded",
            title: buildCache ? "Build Cache Cleaned" : "Clean Images",
            message: buildCache ? "Unused Docker build cache was cleaned." : "Action completed.",
            details
          }
        : {
            status: "failed",
            title: buildCache ? "Build Cache Cleanup Failed" : "Image Cleanup Failed",
            message: "Review the task details before trying again.",
            details
          });
      void loadControlStatus(!verified).catch(() => null);
    } catch (error) {
      setStorageCleanupResult({
        status: "failed",
        title: buildCache ? "Build Cache Cleanup Failed" : "Image Cleanup Failed",
        details: error instanceof Error ? error.message : String(error)
      });
    } finally {
      setStorageCleanupOperation("");
    }
  }
  async function saveDockerCleanupSchedule(enabled: boolean) {
    if (enabled && !(await confirmAction(
      "Enable weekly cleanup of unused images and build cache across this Docker host? Docker keeps images used by running or stopped containers and configured startup images. Future builds may need to download or rebuild removed images.",
      { title: "Enable Automatic Docker Cleanup?", confirmLabel: "Enable Cleanup" }
    ))) return;
    setCleanupScheduleSaving(true);
    setCleanupScheduleError("");
    try {
      setCleanupSchedule(await serverApi.saveDockerCleanupSchedule(enabled));
    } catch (error) {
      setCleanupScheduleError(error instanceof Error ? error.message : String(error));
    } finally {
      setCleanupScheduleSaving(false);
    }
  }
  async function loadControlVisibleSections() {
    const [statusResult, portsResult] = await Promise.allSettled([loadControlStatus(false), serverApi.ports()]);
    if (portsResult.status === "fulfilled") props.setPorts(portsResult.value.stdout);
    if (statusResult.status === "rejected") throw statusResult.reason;
  }
  async function runServerAction(action: "start" | "stop" | "restart", trigger?: HTMLButtonElement) {
    serviceRestartRunId.current += 1;
    setServiceRestartingService("");
    const actionRunId = ++controlActionRunId.current;
    controlActionStartedAt.current = Date.now();
    const copy = {
      start: { running: "Starting", success: "Battlegroup Started Successfully", failure: "Battlegroup Start Failed" },
      stop: { running: "Stopping", success: "Battlegroup Stopped", failure: "Battlegroup stop failed." },
      restart: { running: "Restarting Battlegroup", success: "Battlegroup Restarted Successfully", failure: "Battlegroup Restart Failed" }
    }[action];
    props.onError("");
    setControlAction(action);
    setTaskResult(stackActionPendingResult(action));
    let keepPolling = false;
    try {
      let final: Task;
      if (action === "restart") {
        const gated = await runGatedRestart({ restartGate, label: "battlegroup", dispatch: (opts) => serverApi.restart(opts) });
        if (controlActionRunId.current !== actionRunId) return;
        if (gated.outcome === "cancelled") { setTaskResult(null); returnFocusAfterCancel(trigger); return; }
        if (gated.outcome === "queued") { setTaskResult({ status: "succeeded", title: "Restart queued" }); return; }
        if (!gated.task) { setTaskResult(null); return; }
        final = await finishedTask(gated.task);
      } else {
        const response = action === "start" ? await serverApi.start() : await serverApi.stop();
        final = await finishedTask(response.task);
      }
      if (controlActionRunId.current !== actionRunId) return;
      const details = taskTechnicalDetails(final);
      if (action === "restart") controlRestartLifecycle.current = advanceRestartLifecycleFromTaskDetails(controlRestartLifecycle.current, details);
      const postLoad = await loadControlStatus(false).catch(() => null);
      if (controlActionRunId.current !== actionRunId) return;
      const statusText = postLoad?.statusText || props.status;
      const readinessText = postLoad?.readinessText || props.readiness;
      if (action === "restart") controlRestartLifecycle.current = advanceRestartLifecycle(controlRestartLifecycle.current, statusText, readinessText);
      const restartReady = isRestartLifecycleReady(action, controlRestartLifecycle.current);
      const elapsedMs = Date.now() - controlActionStartedAt.current;
      if (action === "stop" && isHomeStopComplete(statusText, readinessText)) {
        setTaskResult({ status: "stopped", title: copy.success, details });
      } else if (action === "restart" && restartReady) {
        keepPolling = true;
        if (isHomeActionComplete(statusText, readinessText, elapsedMs)) {
          setTaskResult((current) => preserveTerminalStackResult(current, { status: "succeeded", title: copy.success, details }));
          setControlAction("");
        }
      } else if (action === "start" && elapsedMs >= 8000 && isHomeActionComplete(statusText, readinessText, elapsedMs)) {
        keepPolling = true;
        setTaskResult((current) => preserveTerminalStackResult(current, { ...stackActionPendingResult(action, "confirming"), details }));
      } else if (final.status !== "succeeded") {
        const postState = getHomeServerState(statusText, readinessText);
        if ((action === "start" || action === "restart") && (postState.starting || postState.running)) {
          keepPolling = true;
          setTaskResult((current) => preserveTerminalStackResult(current, { ...stackActionPendingResult(action), details }));
        } else {
          setTaskResult((current) => preserveTerminalStackResult(current, { status: "failed", title: copy.failure, details }));
        }
      } else {
        keepPolling = true;
        setTaskResult((current) => preserveTerminalStackResult(current, { ...stackActionPendingResult(action, "waiting"), details }));
      }
    } catch (error) {
      if (controlActionRunId.current !== actionRunId) return;
      setTaskResult((current) => preserveTerminalStackResult(current, { status: "failed", title: copy.failure, details: error instanceof Error ? error.message : String(error) }));
    } finally {
      if (controlActionRunId.current === actionRunId && !keepPolling) setControlAction("");
    }
  }
  async function restartSelectedService(selectedService: string, currentTarget: HTMLElement | null) {
    const runId = ++serviceRestartRunId.current;
    setServiceRestartingService(selectedService);
    setServiceRestartResult({ status: "running", title: "Restarting" });
    props.onError("");
    try {
      const gated = await runGatedRestart({ restartGate, label: friendlyServiceName(selectedService), target: serviceRestartTarget(selectedService), dispatch: (opts) => serverApi.restartService(selectedService, opts) });
      if (serviceRestartRunId.current !== runId) return;
      if (gated.outcome === "cancelled") { setServiceRestartingService(""); setServiceRestartResult(null); returnFocusAfterCancel(currentTarget as HTMLButtonElement | null ?? undefined); return; }
      if (gated.outcome === "queued") { setServiceRestartingService(""); setServiceRestartResult({ status: "succeeded", title: "Restart queued" }); return; }
      if (!gated.task) { setServiceRestartingService(""); setServiceRestartResult(null); return; }
      const final = await finishedTask(gated.task);
      if (serviceRestartRunId.current !== runId) return;
      const postLoad = await loadControlStatus(true).catch(() => null);
      if (serviceRestartRunId.current !== runId) return;
      const statusText = postLoad?.statusText || props.status;
      if (final.status === "succeeded" && isServiceReady(statusText, selectedService)) {
        setServiceRestartingService("");
        setServiceRestartResult({ status: "succeeded", title: "Service Restarted Successfully", details: taskTechnicalDetails(final) });
      } else if (final.status !== "succeeded") {
        setServiceRestartingService("");
        setServiceRestartResult({ status: "failed", title: "Restart Failed", details: taskTechnicalDetails(final) });
      } else {
        setServiceRestartResult({ status: "running", title: "Restarting", details: taskTechnicalDetails(final) });
      }
    } catch (error) {
      setServiceRestartingService("");
      setServiceRestartResult({ status: "failed", title: "Restart Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }
  useEffect(() => {
    let active = true;
    void run(async () => { await loadControlStatus(true); }).finally(() => {
      if (active) setInitialStatusPending(false);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (runningAction && controlActionStartedAt.current === 0) controlActionStartedAt.current = Date.now();
    if (!runningAction) controlActionStartedAt.current = 0;
  }, [runningAction]);

  useEffect(() => {
    const title = findLineValue(props.status, ["title", "server title", "SERVER_TITLE"]);
    if (!title || titleSaving) return;
    if (!savedServerTitle || serverTitle.trim() === savedServerTitle.trim()) setServerTitle(title);
    setSavedServerTitle(title);
  }, [props.status, titleSaving, serverTitle, savedServerTitle]);
  useEffect(() => {
    const mode = normalizeServerMode(findLineValue(props.status, ["mode", "server mode", "SERVER_IP_MODE"]));
    if (!mode || titleSaving) return;
    if (serverMode === savedServerMode) setServerMode(mode);
    setSavedServerMode(mode);
  }, [props.status, titleSaving, serverMode, savedServerMode]);
  useEffect(() => {
    if (runningAction || !homeNeedsWarmRefresh(props.status, props.readiness)) return;
    let active = true;
    const id = window.setInterval(async () => {
      if (active) await loadControlStatus(true).catch(() => null);
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [runningAction, props.status, props.readiness]);
  useEffect(() => {
    if (runningAction || homeNeedsWarmRefresh(props.status, props.readiness)) return;
    let active = true;
    const id = window.setInterval(async () => {
      if (active) await loadControlVisibleSections().catch(() => null);
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [runningAction, props.status, props.readiness]);

  useEffect(() => {
    if (!isRestartSuccessAwaitingFreshStatus(taskResult, props.status, props.readiness)) return;
    let active = true;
    const id = window.setInterval(async () => {
      if (active) await loadControlStatus(true).catch(() => null);
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [taskResult?.status, taskResult?.title, props.status, props.readiness]);
  useEffect(() => {
    if (!doctorVisible || cleanupScheduleSaving) return;
    let active = true;
    async function refreshCleanupSchedule() {
      try {
        const next = await serverApi.dockerCleanupSchedule();
        if (active) {
          setCleanupSchedule(next);
          setCleanupScheduleLoadError("");
        }
      } catch (error) {
        if (active) setCleanupScheduleLoadError(error instanceof Error ? error.message : String(error));
      }
    }
    void refreshCleanupSchedule();
    const id = window.setInterval(() => { void refreshCleanupSchedule(); }, 15000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [doctorVisible, cleanupScheduleSaving]);
  useEffect(() => {
    let active = true;
    const id = window.setInterval(async () => {
      if (!active) return;
      const currentDoctorRequestId = ++doctorRequestId.current;
      const result = await serverApi.doctor().catch(() => null);
      if (!active || currentDoctorRequestId !== doctorRequestId.current) return;
      if (result) {
        props.setDoctor(result.stdout || result.stderr || "");
        setDoctorError("");
      } else if (!props.doctor) {
        setDoctorError("Doctor diagnostics could not be loaded.");
      }
      setDoctorLoading(false);
    }, 30000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);
  useEffect(() => {
    if (!serviceRestartingService || serviceRestartResult?.status !== "running") return;
    let active = true;
    const id = window.setInterval(async () => {
      const result = await loadControlStatus(false).catch(() => null);
      if (!active || !result) return;
      if (isServiceReady(result.statusText || props.status, serviceRestartingService)) {
        setServiceRestartResult({ status: "succeeded", title: "Service Restarted Successfully" });
        setServiceRestartingService("");
      }
    }, 1000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [serviceRestartingService, serviceRestartResult?.status, props.status]);
  useEffect(() => {
    if (!serviceRestartingService || serviceRestartResult?.status !== "running") return;
    if (!isServiceReady(props.status, serviceRestartingService)) return;
    setServiceRestartResult({ status: "succeeded", title: "Service Restarted Successfully" });
    setServiceRestartingService("");
  }, [serviceRestartingService, serviceRestartResult?.status, props.status]);
  useEffect(() => {
    if (!taskResult || taskResult.status === "running") return;
    const id = window.setTimeout(() => setTaskResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [taskResult?.status, taskResult?.title]);
  useEffect(() => {
    if (!serviceRestartResult || serviceRestartResult.status === "running") return;
    const id = window.setTimeout(() => setServiceRestartResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [serviceRestartResult?.status, serviceRestartResult?.title]);
  useEffect(() => {
    if (!titleResult || titleResult.status === "running") return;
    const id = window.setTimeout(() => setTitleResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [titleResult?.status, titleResult?.title]);
  useEffect(() => {
    if (!networkBindResult || networkBindResult.status === "running") return;
    const id = window.setTimeout(() => setNetworkBindResult(null), 14000);
    return () => window.clearTimeout(id);
  }, [networkBindResult?.status, networkBindResult?.title]);
  useEffect(() => {
    if (!storageCleanupResult || storageCleanupResult.status === "running") return;
    const id = window.setTimeout(() => setStorageCleanupResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [storageCleanupResult?.status, storageCleanupResult?.title]);
  const settingsResult = titleResult && (
    <span role="status" className={`inline-task-result result-${titleSaving ? "running" : titleResult.status === "failed" ? "fail" : "ok"}`}>
      <strong className={titleSaving ? "loading-dots" : ""}>{formatResultTitle(titleResult.title, titleSaving)}</strong>
      {titleResult.message && <span className="inline-task-message">{formatResultMessage(titleResult.message)}</span>}
    </span>
  );
  const tokenField = <label className="sp-field"><span>New Funcom Token</span><SecretInput aria-label="Funcom token" value={funcomToken} disabled={funcomTokenSaving} onChange={(event) => setFuncomToken(event.target.value)} placeholder="Leave empty to keep the current token" /><small>Saving a new token restarts the services, and the token is checked afterwards.</small></label>;
  const tokenResult = funcomTokenResult && <span role="status" className={`inline-task-result result-${funcomTokenResult.status === "succeeded" ? "ok" : funcomTokenResult.status === "failed" ? "fail" : "running"}`}>
    <strong className={funcomTokenSaving ? "loading-dots" : ""}>{formatResultTitle(funcomTokenResult.title, funcomTokenSaving)}</strong>
    {funcomTokenResult.message && <span className="inline-task-message">{formatResultMessage(funcomTokenResult.message)}</span>}
  </span>;
  const connectionChanged = serverMode !== savedServerMode || localIp.changed || hostname.changed;
  const titleDirty = serverTitle.trim() !== savedServerTitle.trim();
  async function saveControlSettings() {
    if (titleDirty) await saveServerConfig();
    if (funcomToken.trim()) await saveFuncomToken();
  }
  const tokenAuthFailure = !funcomTokenSaving && (isFuncomTokenAuthFailure(funcomTokenResult) || hasPersistedFuncomTokenAuthFailure());
  const summary = summarizeHomeStatus(props.status, props.readiness, "", false, runningAction, taskResult, props.restartStartObserved, tokenAuthFailure);
  const overall = summary.identity.find((item) => item.label === "Overall")?.value;
  const stateTone = homeStateDotTone(overall, summary.health);
  const waitingForStatus = initialStatusPending && !props.status && !props.readiness && !actionRunning;
  const controlsBusy = waitingForStatus || serviceRestartRunning || titleSaving || funcomTokenSaving || scheduleSaving;
  const details = homeRowDetails(props.status, props.readiness, tokenAuthFailure);
  const readyParts = summary.health.filter((item) => normalizeStatus(item.status) === "pass").length;
  const upFor = details.battlegroup?.flatMap((group) => group.rows).map((row) => row.value.match(/^Up (?:about )?(.+?)(?: \(.*)?$/i)?.[1]).find(Boolean);
  const [lifeTitle, lifeText] = lifeSentence(overall, { parts: summary.health.length, ready: readyParts, upFor, step: taskResult?.status === "running" ? formatResultMessage(taskResult.message || "") : "" });
  const saved = (label: string) => String(summary.identity.find((item) => item.label === label)?.value || "Unknown");
  const address = saved("Server IP");
  const plain = combineServerSettings;
  const canStop = actionRunning || !serverState.stopped;
  const mainAction = serverState.stopped
    ? <button type="button" className="sp-btn primary" disabled={actionRunning || controlsBusy} onClick={() => runServerAction("start")}><Play size={16} aria-hidden="true" />Start Battlegroup</button>
    : <button type="button" className="sp-btn primary" disabled={actionRunning || controlsBusy} onClick={(event) => runServerAction("restart", event.currentTarget)}><RotateCw size={16} aria-hidden="true" />Restart Battlegroup</button>;
  const settingsCard = <LayoutWidget id="server.config" widgetTitle="Server Settings">
    <form className="sp-card sp-stack" onSubmit={(event) => { event.preventDefault(); void saveControlSettings(); }}>
      <div className="sp-card-head"><Server size={18} aria-hidden="true" /><h2>Server Settings</h2></div>
      <div className="sp-stack" data-stage="">
        <label className="sp-field"><span>Server Title</span><input disabled={titleSaving} value={serverTitle} onChange={(event) => setServerTitle(event.target.value)} /><small>Players see this name in the server browser.</small></label>
        {plain && tokenField}
      </div>
      {settingsResult}{plain && tokenResult}
      <div className="sp-flex between"><span className="sp-server-hint">Running maps restart when you save.</span><button type="submit" className="sp-btn" disabled={actionRunning || controlsBusy || !(titleDirty || (plain && funcomToken.trim()))}><Save size={16} aria-hidden="true" />Save Settings</button></div>
    </form>
  </LayoutWidget>;
  const portsCard = <LayoutWidget id="server.ports" widgetTitle="Port Checklist"><PortsCard status={props.status} ports={props.ports} onTest={async () => { const [status, ports] = await Promise.all([loadControlStatus(false), serverApi.ports()]); if (!status.statusLoaded) throw new Error(status.statusError); props.setPorts(ports.stdout); }} /></LayoutWidget>;
  const addressCard = <section className="sp-card sp-stack"><div className="sp-card-head"><Globe size={18} aria-hidden="true" /><h2>Address</h2></div>
      <Facts items={[[serverMode === "local" ? "Server IP" : "Public IP", <span dir="ltr" data-no-translate>{address}</span>], ["Region", saved("Region")], ["Battlegroup ID", <span data-no-translate>{saved("Battlegroup")}</span>]]} />
      <form className="sp-server-host" onSubmit={(event) => { event.preventDefault(); void saveServerConfig(); }}>
        <ServerHostnameSetting hostname={hostname} disabled={actionRunning || controlsBusy} />
        {serverMode === "local" && <LocalIpSetting ip={localIp} disabled={actionRunning || controlsBusy} />}
        <button type="submit" className="sp-btn" disabled={actionRunning || controlsBusy || !connectionChanged || !hostname.ready || !hostname.valid || (needsLocalIp && !localIp.ready)}>Save</button>
      </form>{settingsResult}</section>;
  const privateNetwork = !serverTabs.layoutEditMode && <PrivateNetwork confirm={confirmAction} apply={saveServerConfig} result={null} serverTitle={savedServerTitle} disabled={actionRunning || controlsBusy} />;
  const networkCards = <LayoutWidget id="server.privateNetwork" widgetTitle="Private Network"><div className="sp-stack">{addressCard}{privateNetwork}</div></LayoutWidget>;
  const readinessCard = <LayoutWidget id="server.readiness" widgetTitle="Readiness Timeline"><ReadinessCard readiness={props.readiness} status={props.status} onRun={async () => { const result = await loadControlStatus(true); if (!result.statusLoaded && !result.readinessLoaded) throw new Error(result.statusError || result.readinessError); }} /></LayoutWidget>;
  const doctorCard = <LayoutWidget id="server.doctor" widgetTitle="Doctor Diagnostics & Storage Cleanup"><div className="sp-stack">
    <section className="sp-card sp-stack"><div className="sp-card-head"><HardDrive size={18} aria-hidden="true" /><h2>Docker Storage</h2></div>
      <StorageSummary doctor={props.doctor} operation={storageCleanupOperation} disabled={actionRunning || controlsBusy || storageCleanupRunning || Boolean(cleanupSchedule?.running || cleanupSchedule?.canConfigure === false)} onClean={(operation) => { void cleanupDockerStorage(operation); }} />
      {storageCleanupResult && <HomeTaskResultCard result={storageCleanupResult} />}
      <Setting id="docker-cleanup" title="Clean Up Every Week" note="Removes unused images and build cache." checked={cleanupSchedule?.enabled ?? false} disabled={!cleanupSchedule?.canConfigure || cleanupScheduleSaving} onChange={(enabled) => { void saveDockerCleanupSchedule(enabled); }} />
      {(cleanupScheduleError || cleanupScheduleLoadError) && <p role="alert" className="sp-note bad">{cleanupScheduleError || cleanupScheduleLoadError}</p>}
      {cleanupSchedule?.running && <p className="loading-dots" role="status">Cleaning Docker Storage</p>}
      {cleanupScheduleFacts.length > 0 && <Facts items={cleanupScheduleFacts} />}</section>
    <DoctorSummary text={props.doctor} readiness={props.readiness} loading={doctorLoading} error={doctorError} onFixBinding={fixNetworkBinding} fixingBinding={networkBindResult?.status === "running"} fixDisabled={actionRunning || controlsBusy || storageCleanupRunning} />
    {networkBindResult && <HomeTaskResultCard result={networkBindResult} />}
  </div></LayoutWidget>;
  // Skins place every widget themselves; the default page puts them in the designed columns.
  const columns = (left: ReactNode, right: ReactNode, a: string, b = "1fr") => plain ? <div className="sp-cols" style={{ "--sp-a": a, "--sp-b": b } as CSSProperties}>{left}{right}</div> : <>{left}{right}</>;

  return <>
    <PageHead title="Server Control" intro={floating ? "Run the Battlegroup, check how players reach it, and see what went wrong last time." : [saved("Title"), saved("Region"), saved("Mode")].filter((part) => !/^(unknown|unavailable)$/i.test(part)).join(" · ")}>
      <Actions primary={(floating || !shows("server.lifecycle")) && mainAction} secondary={!floating &&
        <button type="button" className="sp-btn" title="Opens the setup to change values and redeploy" disabled={actionRunning || controlsBusy} onClick={() => props.onRedeploy()}>
          <Package size={16} aria-hidden="true" />Redeploy Services
        </button>
      } more={[
        floating && { icon: Package, label: "Redeploy Services", note: "Opens the setup to change values and redeploy", disabled: actionRunning || controlsBusy, run: props.onRedeploy },
        !(shows("server.doctor") && props.doctor.split(/\r?\n/).some((line) => /^WARN\s+/i.test(line.trim()) && isPublicIpBindIssue(line))) &&
          { icon: Wrench, label: "Fix Binding", note: "Host network setting for public servers", disabled: actionRunning || controlsBusy || networkBindResult?.status === "running", run: () => { void fixNetworkBinding(); } },
        { icon: Copy, label: "Copy Battlegroup ID", note: saved("Battlegroup"), disabled: /^(unknown|unavailable)$/i.test(saved("Battlegroup")), run: () => { void copyText(saved("Battlegroup")).then(() => toast("Battlegroup ID Copied"), () => toast("Copy Failed", { tone: "danger" })); } }
      ]} />
    </PageHead>
    <LayoutZone page="Server Control" className="sp-server">
      {!serverTabs.layoutEditMode && <PageTabBar tabs={SERVER_CONTROL_TABS} active={serverTabs.active} onSelect={serverTabs.select} label="Server Control sections" idPrefix="server-control-tab" />}
      {shows("server.lifecycle") && <LayoutWidget id="server.lifecycle" widgetTitle="Battlegroup & Service Controls">
        <section className="sp-stack" aria-labelledby="server-life-title">
          <div className="sp-server-life">
            {waitingForStatus ? <h2 id="server-life-title"><LoadingStatus label="Loading Server Status and Readiness" /></h2> : <>
              <span className={`sp-server-mark ${stateTone}`}>{stateTone === "ok" ? <CheckDraw big /> : stateTone === "motion" || stateTone === "loading" ? <span className="sp-spinner" /> : serverState.stopped ? <Power size={36} aria-hidden="true" /> : <TriangleAlert size={36} aria-hidden="true" />}</span>
              <div><h2 id="server-life-title">{lifeTitle}</h2><p className="muted" aria-live="polite">{lifeText}</p></div>
            </>}
            <div className="sp-push sp-flex">
              {!serverState.stopped && !serverState.running && !actionRunning && !serverState.starting && <button type="button" className="sp-btn" disabled={controlsBusy} onClick={() => runServerAction("start")}><Play size={16} aria-hidden="true" />Start Battlegroup</button>}
              {floating ? <span className="sp-server-embedded">{mainAction}</span> : mainAction}
              {canStop && <HoldButton disabled={controlsBusy || runningAction === "stop"} onConfirm={() => { void runServerAction("stop"); }}><Square size={16} aria-hidden="true" />Hold to Stop</HoldButton>}
            </div></div>
          {!waitingForStatus && <ServiceChain items={summary.health} details={details} disabled={actionRunning || controlsBusy} onRestart={(value, trigger) => { void restartSelectedService(value, trigger); }} />}
          {taskResult && taskResult.status !== "running" && <HomeTaskResultCard result={taskResult} />}
          {serviceRestartResult && <div className={`sp-note ${serviceRestartResult.status === "failed" ? "bad" : serviceRestartResult.status === "succeeded" ? "ok" : ""}`} role="status"><strong className={serviceRestartRunning ? "loading-dots" : ""}>{formatResultTitle(serviceRestartResult.title, serviceRestartRunning)}</strong></div>}
          <PendingRefillNote />
        </section>
      </LayoutWidget>}
      {shows("server.config") && columns(settingsCard, <ScheduledRestart disabled={actionRunning || serviceRestartRunning || titleSaving || funcomTokenSaving} onBusy={setScheduleSaving} />, "1fr")}
      {!plain && shows("server.token") && <LayoutWidget id="server.token" widgetTitle="Change Funcom Token">
        <form className="sp-card sp-stack" onSubmit={(event) => { event.preventDefault(); void saveFuncomToken(); }}><div className="sp-card-head"><h2>Change Funcom Token</h2></div>{tokenField}{tokenResult}<div className="sp-flex"><button type="submit" className="sp-btn" disabled={actionRunning || controlsBusy || !funcomToken.trim()}>Save Token</button></div></form>
      </LayoutWidget>}
      {shows("server.ports") && <section className="sp-card sp-server-join"><div><p className="muted">Players connect to</p><strong className="sp-server-address" dir="ltr" data-no-translate>{address}</strong><p className="sp-server-hint">{serverMode === "public" ? "Listed in the server browser for everyone." : "Only reachable from your own network."}{serverMode !== savedServerMode && <> <span>Not saved yet.</span></>}</p></div>
        <div className="sp-flex"><Segments items={[{ id: "public", label: "Public", icon: Globe, disabled: titleSaving }, { id: "local", label: "Local", icon: House, disabled: titleSaving }]} value={serverMode} onChange={setServerMode} label="Server Mode" />
          {serverMode !== savedServerMode ? <button type="button" className="sp-btn primary" disabled={actionRunning || controlsBusy || !hostname.ready || !hostname.valid || (needsLocalIp && !localIp.ready)} onClick={() => { void saveServerConfig(); }}><Save size={16} aria-hidden="true" />Save Settings</button>
            : <RunButton className="sp-btn primary" doneLabel="Copied" busyLabel="Copying…" run={() => copyText(address)} onError={() => toast("Copy Failed", { tone: "danger" })}><Copy size={16} aria-hidden="true" />Copy Address</RunButton>}</div></section>}
      {shows("server.ports") && (plain ? <>{columns(portsCard, addressCard, "1.35fr")}{privateNetwork}</> : <>{portsCard}{networkCards}</>)}
      {shows("server.readiness") && columns(readinessCard, doctorCard, "1.7fr")}
      {shows("server.history") && <LayoutWidget id="server.history" widgetTitle="Restart History">
        <RestartHistoryPanel refreshKey={`${taskResult?.status || ""}:${serviceRestartResult?.status || ""}`} />
      </LayoutWidget>}
    </LayoutZone>
  </>;
}

/** Headline and one sentence for the state of the whole Battlegroup. */
export function lifeSentence(value: unknown, { parts, ready, upFor, step }: { parts: number; ready: number; upFor?: string; step: string }): [string, string] {
  const heading = homeOverallHeading(value);
  if (heading === "Ready") return ["The Battlegroup Is Running", `${upFor ? `Up for ${upFor}. ` : ""}${ready === parts ? `All ${parts} parts answer.` : `${ready} of ${parts} parts answer.`}`];
  if (heading === "Stopped") return ["The Battlegroup Is Stopped", "Nobody can join until you start it."];
  if (heading === "Stopping") return ["Stopping the Battlegroup", step || "World state is saved before the maps close."];
  if (heading === "Restarting") return ["Restarting the Battlegroup", step || "Each part waits for the one before it."];
  if (/^(Starting|Warming|Getting Ready)$/.test(heading)) return ["Starting the Battlegroup", step || "Each part waits for the one before it."];
  if (heading === "Unknown") return ["Server Status Unavailable", "No recent status reading is available."];
  if (heading === "Checking") return ["Checking the Battlegroup", "Server details are still loading."];
  return ["The Battlegroup Needs Review", heading === "Needs Review" ? `${ready} of ${parts} parts answer.` : heading];
}

const CHAIN_ICONS: Record<string, typeof Database> = { database: Database, messaging: MessageCircle, battlegroup: Waypoints, games: MapIcon, fls: Satellite };
const CHAIN_SERVICES: Record<string, string[]> = { database: ["postgres"], messaging: ["rmq-admin", "rmq-game", "text-router"], battlegroup: ["gateway", "director"], games: ["survival-1", "overmap"] };

/** Raw labels such as "Director heartbeat", "TextRouter" or "READY" in the spelling of the Console. */
const titled = (text: string) => text.replace(/([a-z])([A-Z][a-z])/g, "$1 $2").replaceAll("_", " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase()).replace(/\b(READY|WAIT|WARN|FAIL|PENDING|QUEUED)\b/g, (word) => word[0] + word.slice(1).toLowerCase());

type ServiceRestart = (service: string, trigger: HTMLButtonElement) => void;

/** What stands behind one part: a box per topic. A service and its container are one line, with the restart at its end. */
function ServiceDetails({ part, groups, disabled, onRestart }: { part: string; groups: HomeDetailGroup[]; disabled: boolean; onRestart: ServiceRestart }) {
  const services = (CHAIN_SERVICES[part] || []).map((id) => ({ id, label: RESTARTABLE_SERVICES.find((target) => target.value === id)?.label || id }));
  const serviceOf = (name: string) => services.find(({ id }) => name.toLowerCase().replaceAll("_", "-").replace(/^dune-(server-)?/, "") === id);
  const runs = (group: HomeDetailGroup) => /^(Containers|Maps)$/.test(group.title);
  const lines = groups.map((group) => ({ title: group.title === "Containers" ? "Services" : group.title, rows: group.rows.map((row) => {
    const service = runs(group) ? serviceOf(row.name) : undefined, port = group.title === "Ports" ? row.name.match(/^(.+) (\d+\/\w+)$/) : null;
    const map = group.title === "Maps" ? friendlyMapName(row.name) : "";
    return { ...row, service, name: service?.label || map || titled(port?.[1] || row.name), note: row.note || (service && map !== service.label ? map : ""), code: port?.[2] || (service && group.title === "Containers" ? row.name : "") };
  }) }));
  // Without a reading of the containers the services can still be restarted.
  if (services.length && !groups.some(runs)) lines.unshift({ title: "Services", rows: services.map((service) => ({ name: service.label, value: "", note: "", code: "", service })) });
  return <div className="sp-parts">{lines.map((group) => <section className={group.rows.length > 8 ? "wide" : undefined} aria-label={group.title} key={group.title}>
    <h4>{group.title}</h4>
    <ul>{[...group.rows].sort((one, two) => Number(Boolean(two.service)) - Number(Boolean(one.service))).map((row, index) => <li key={`${row.name}-${row.code}-${index}`}>
      <div><strong data-no-translate>{row.name}</strong>{row.code && <small className="sp-mono" dir="ltr" data-no-translate>{row.code}</small>}{row.note && <small data-no-translate>{row.note}</small>}</div>
      <span className={`sp-parts-state ${homeDetailTone(row.value)}`} data-no-translate>{group.title === "Services" ? row.value : titled(row.value)}</span>
      {row.service ? <button type="button" className="sp-btn sp-unit-restart" aria-label={`Restart ${row.service.label}`} title={`Restart ${row.service.label}`} disabled={disabled}
        onClick={(event) => { if (row.service) onRestart(row.service.id, event.currentTarget); }}><RotateCw size={15} aria-hidden="true" /></button> : null}
    </li>)}</ul>
  </section>)}</div>;
}

/** The parts of the Battlegroup in the order they start. Each names its services with their restart and opens into its live readings. */
function LinkedServices({ items, details, disabled, onRestart }: { items: HomeHealthRow[]; details: Record<string, HomeDetailGroup[]>; disabled: boolean; onRestart: (service: string, trigger: HTMLButtonElement | null) => void }) {
  const [open, setOpen] = useState<{ id: string; origin: HTMLElement } | null>(null);
  const shown = items.find((item) => item.id === open?.id);
  const head = (item: HomeHealthRow) => {
    const Icon = CHAIN_ICONS[item.id] || Database;
    return <div className="sp-chain-head"><span className="sp-chain-mark"><Icon size={20} aria-hidden="true" /></span><div><h3>{item.label}</h3>
      <small>{!/^OK$/i.test(item.value) && <span>{formatDisplayValue(item.value)}</span>}{item.detail && <span>{item.detail} {/^OK$/i.test(item.value) && "ready"}</span>}</small></div></div>;
  };
  return <div className="sp-chain">
    {items.map((item) => <div className={`sp-chain-link ${normalizeStatus(item.status)}`} key={item.id}>
      <article className="sp-card" {...openable((origin) => setOpen({ id: item.id, origin }), `${item.label} details`)}>{head(item)}</article>
    </div>)}
    {open && shown && <Expand origin={open.origin} label={shown.label} className={`sp-chain-view ${normalizeStatus(shown.status)}`} header={head(shown)} width={1040} height={(details[shown.id] || []).some((group) => group.rows.length > 8) ? 640 : 330} onClose={() => setOpen(null)}>
      {details[shown.id]?.length || CHAIN_SERVICES[shown.id] ? <ServiceDetails part={shown.id} groups={details[shown.id] || []} disabled={disabled} onRestart={(service) => { setOpen(null); onRestart(service, null); }} /> : <p className="muted">Readiness has not been checked yet.</p>}
    </Expand>}
  </div>;
}

/** One line per part. Its name opens and closes the details, so the control never moves. */
function ServiceChain({ items, details, disabled, onRestart }: {
  items: HomeHealthRow[];
  details: Record<string, HomeDetailGroup[]>;
  disabled: boolean;
  onRestart: (service: string, trigger: HTMLButtonElement | null) => void;
}) {
  const floating = useFloatingFrame();
  const [open, setOpen] = useState("");
  if (floating) return <LinkedServices items={items} details={details} disabled={disabled} onRestart={onRestart} />;
  return <div className="sp-card flush sp-services"><div className="sp-services-row" style={{ "--sp-parts": items.length } as CSSProperties}>
    {items.map((item) => {
      const Icon = CHAIN_ICONS[item.id] || Database;
      const groups = details[item.id] || [];
      const known = groups.length > 0 || Boolean(CHAIN_SERVICES[item.id]);
      const shown = known && open === item.id;
      return <article key={item.id} aria-label={item.label} className={`sp-service ${normalizeStatus(item.status)}`}>
        <div className="sp-service-line">
          <button type="button" className="sp-service-name" aria-label={`${item.label} details`} aria-expanded={shown} aria-controls={shown ? `sp-service-${item.id}` : undefined} disabled={!known}
            onClick={() => setOpen(shown ? "" : item.id)}>
            <ChevronRight className="turn" size={16} aria-hidden="true" />
            <Icon className="mark" size={18} aria-hidden="true" />
            <span><strong>{item.label}</strong>
              <small><span>{formatDisplayValue(item.value)}</span>{item.detail && <span>{item.detail}</span>}</small>
            </span>
          </button>
        </div>
        {shown && <div className="sp-service-detail" id={`sp-service-${item.id}`}><ServiceDetails part={item.id} groups={groups} disabled={disabled} onRestart={onRestart} /></div>}
      </article>;
    })}
  </div></div>;
}

export function RestartHistoryPanel({ refreshKey }: { refreshKey: string }) {
  const floating = useFloatingFrame();
  const [history, setHistory] = useState<RestartHistoryPage | null>(null);
  const [filter, setFilter] = useState<"all" | RestartHistoryRow["scope"]>("all");
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    serverApi.restartHistoryPage(filter, page, pageSize, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setHistory(result); })
      .catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filter, page, pageSize, refresh, refreshKey]);

  async function clearHistory() {
    setClearing(true);
    setError("");
    setNotice("");
    try {
      await serverApi.clearRestartHistory();
      setHistory(null);
      setPage(1);
      setNotice("Restart History Cleared");
      setRefresh((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setClearing(false);
    }
  }

  const rows = history?.rows ?? [];
  const currentPage = history?.page ?? 1;
  const totalPages = Math.max(1, Math.ceil((history?.total ?? 0) / (history?.pageSize ?? pageSize)));
  const busy = loading || clearing;

  const cols = { "--sp-cols": "minmax(0,1.3fr) minmax(0,1.8fr) 170px 100px 100px" } as CSSProperties;
  return <section className={floating ? "sp-stack" : "sp-stack sp-history"} aria-label="Restart History">
    <div className="sp-flex between"><Segments items={[{ id: "all", label: "All" }, { id: "battlegroup", label: "Battlegroup" }, { id: "map", label: "Maps" }, { id: "service", label: "Services" }]} value={filter} onChange={(next) => { setFilter(next); setPage(1); setNotice(""); }} label="Restart Type" />
      {floating ? <MenuButton label="History Actions" disabled={clearing} items={[
        { icon: RefreshCw, label: "Refresh", disabled: busy, run: () => { setNotice(""); setRefresh((value) => value + 1); } },
        ...(history?.canClear ? ["-" as const, { icon: Trash2, label: "Clear History", note: "Permanently deletes all restart records", danger: true, hold: true, disabled: busy, run: () => { void clearHistory(); } }] : [])
      ]} /> : <div className="sp-flex sp-history-actions">
        <button type="button" className="sp-btn" disabled={busy} onClick={() => { setNotice(""); setRefresh((value) => value + 1); }}>
          <RefreshCw size={16} aria-hidden="true" />Refresh
        </button>
        {history?.canClear && <HoldButton disabled={busy} title="Permanently deletes all restart records" onConfirm={() => { void clearHistory(); }}>
          <Trash2 size={16} aria-hidden="true" />Hold to Clear History
        </HoldButton>}
      </div>}</div>
    {error && <p role="alert" className="sp-note bad">{error}</p>}
    {notice && <p role="status" className="sp-note ok">{notice}</p>}
    <div className="sp-card flush">{loading && !rows.length ? <LoadingStatus className="sp-server-pad" label="Loading Restart History" />
      : !rows.length ? !error && <Empty icon={History} title="No Matching Restarts">No matching restarts have been recorded yet.</Empty>
      : <div className="sp-rows" role="table" aria-label="Restart History"><div className="sp-rows-head" role="row" style={cols}><span role="columnheader">Target</span><span role="columnheader">Reason</span><span role="columnheader">When</span><span role="columnheader">Duration</span><span role="columnheader" className="right">Result</span></div>
        {rows.map((row) => { const Icon = row.scope === "battlegroup" ? Server : row.scope === "map" ? MapIcon : Box; return <div className="sp-row" role="row" style={cols} key={row.id}>
          <div className="sp-cell" role="cell"><span className={`sp-server-kind ${row.scope}`} title={titleCase(row.scope)}><Icon size={17} aria-hidden="true" /></span><div><strong>{row.target}</strong><small>{row.partitionId && <><span>Partition {row.partitionId}</span> · </>}<span>{row.source}</span></small></div></div>
          <span role="cell" className={floating ? "hide-s" : undefined}>{!floating && <small>Reason</small>}{row.reason}</span>
          <span role="cell" className={`muted sp-num ${floating ? "hide-s" : ""}`} title={formatRestartTime(row.finishedAt)}>{!floating && <small>When</small>}{Number.isFinite(Date.parse(row.finishedAt)) ? new Date(row.finishedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "Unknown"}</span>
          <span role="cell" className={`sp-num ${floating ? "hide-s" : ""}`}>{!floating && <small>Duration</small>}{formatRestartDuration(row.durationSeconds)}</span>
          <span role="cell" className="right"><span className={`sp-badge ${row.result === "Succeeded" ? "ok" : "bad"}`}>{row.result === "Succeeded" ? "Completed" : row.result}</span></span></div>; })}</div>}</div>
    {history && history.total > history.pageSize && <div className="sp-flex between"><span className="muted sp-num">Showing {(currentPage - 1) * history.pageSize + 1}–{(currentPage - 1) * history.pageSize + rows.length} of {history.total.toLocaleString()}</span>
      <div className="sp-flex"><button type="button" className="sp-btn sm" disabled={busy || currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Previous</button><span className="muted">Page {currentPage} of {totalPages}</span><button type="button" className="sp-btn sm" disabled={busy || currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>Next</button></div></div>}
  </section>;
}

function formatRestartTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatRestartDuration(seconds: number) {
  const value = Math.max(0, Math.round(seconds || 0));
  if (value < 60) return `${value}s`;
  const minutes = Math.floor(value / 60);
  const remainder = value % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
}

async function waitForTask(task: Task, setTask: (task: Task) => void) {
  let current = task;
  setTask(current);
  for (let i = 0; i < 180 && !["succeeded", "failed", "cancelled"].includes(current.status); i += 1) {
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
    current = (await setupApi.task(current.id)).task;
    setTask(current);
  }
  return current;
}

async function waitForTaskWithUpdates(task: Task, onUpdate: (task: Task) => void) {
  let current = task;
  onUpdate(current);
  for (let i = 0; i < 3600 && !isTerminalTask(current.status); i += 1) {
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
    current = (await setupApi.task(current.id)).task;
    onUpdate(current);
  }
  return current;
}

export function serverSettingsRestartNotice(modeChanged: boolean) {
  return modeChanged
    ? "Changing network settings restarts Director, Gateway, Survival_1, and Overmap if running. Players on affected maps will disconnect. The change can take several minutes."
    : "Changing the title restarts Director and Gateway if running. Restarting Director also restarts a running Survival_1 and disconnects its players.";
}

export function serverSettingsProgressTitle(lines: Pick<Task["logLines"][number], "line">[]) {
  for (let index = lines.length - 1; index >= 0; index--) {
    const match = /^Restarting (director|gateway|Survival_1|Overmap) so /.exec(lines[index].line.trim());
    if (match) return `Restarting ${match[1][0].toUpperCase()}${match[1].slice(1)}`;
  }
  return "Saving Settings";
}


function funcomTokenRestartTaskResult(task: Task): HomeTaskResult {
  const details = taskTechnicalDetails(task);
  if (funcomTokenMismatchDetected(details) || funcomTokenMismatchDetected(task.errorMessage || "")) {
    return funcomTokenMismatchResult(details);
  }
  if (task.status === "failed") {
    return {
      status: "failed",
      title: "Funcom Token Change Failed",
      message: "The token was saved, but the server restart failed. Check the task details and try again.",
      details
    };
  }
  if (task.status === "succeeded") {
    return {
      status: "running",
      title: "Checking Funcom Token",
      details
    };
  }
  return {
    status: "running",
    title: "Restarting Server",
    details
  };
}

async function waitForFuncomTokenRestartValidation(
  checkSince: string,
  details: string,
  loadControlStatus: (includeDiagnostics?: boolean) => Promise<HomeLoadResult>,
  setResult: Dispatch<SetStateAction<HomeTaskResult | null>>
): Promise<HomeTaskResult> {
  for (let attempt = 0; attempt < 72; attempt += 1) {
    const authCheck = await serverApi.checkFuncomToken(checkSince).catch((error) => ({ ok: false, mismatch: false, checkedSince: checkSince, details: error instanceof Error ? error.message : String(error) }));
    if (authCheck.mismatch) return funcomTokenMismatchResult([details, authCheck.details || ""].filter(Boolean).join("\n"));

    const status = await loadControlStatus(false).catch(() => null);
    if (status && isHomeActionComplete(status.statusText, status.readinessText)) {
      setResult({ status: "running", title: "Checking Funcom Token", details });
      await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 2500));
      const finalCheck = await serverApi.checkFuncomToken(checkSince).catch((error) => ({ ok: false, mismatch: false, checkedSince: checkSince, details: error instanceof Error ? error.message : String(error) }));
      if (finalCheck.mismatch) return funcomTokenMismatchResult([details, finalCheck.details || ""].filter(Boolean).join("\n"));
      return {
        status: "succeeded",
        title: "Funcom Token Changed Successfully",
        message: "The Funcom token was changed successfully and the server is up and running.",
        details
      };
    }

    setResult({
      status: "running",
      title: "Restarting Server",
      details
    });
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 5000));
  }

  const finalCheck = await serverApi.checkFuncomToken(checkSince).catch((error) => ({ ok: false, mismatch: false, checkedSince: checkSince, details: error instanceof Error ? error.message : String(error) }));
  if (finalCheck.mismatch) return funcomTokenMismatchResult([details, finalCheck.details || ""].filter(Boolean).join("\n"));
  return {
    status: "failed",
    title: "Funcom Token Change Needs Review",
    message: "The token was saved, but the server did not become fully ready. Check Server Control status and logs.",
    details
  };
}

function funcomTokenMismatchResult(details: string): HomeTaskResult {
  return {
    status: "failed",
    title: "Authorization Failed",
    message: "Please make sure the Funcom token belongs to the current Battlegroup ID, then save it again.",
    details
  };
}

function funcomTokenMismatchFromLogResult(details: string): HomeTaskResult {
  return {
    status: "failed",
    title: "Authorization Failed",
    message: "Please make sure the Funcom token belongs to the current Battlegroup ID, then save it again.",
    details
  };
}

function isFuncomTokenAuthFailure(result: HomeTaskResult | null) {
  return Boolean(result && result.status === "failed" && funcomTokenMismatchDetected(result.details || ""));
}

export function loadPersistedFuncomTokenResult(): HomeTaskResult | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(FUNCOM_TOKEN_AUTH_ERROR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HomeTaskResult;
    return isFuncomTokenAuthFailure(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function hasPersistedFuncomTokenAuthFailure() {
  return Boolean(loadPersistedFuncomTokenResult());
}

export function persistFuncomTokenResult(result: HomeTaskResult | null) {
  if (typeof window === "undefined") return;
  try {
    if (isFuncomTokenAuthFailure(result)) {
      window.localStorage.setItem(FUNCOM_TOKEN_AUTH_ERROR_KEY, JSON.stringify(result));
    } else if (!result || result.status === "succeeded") {
      window.localStorage.removeItem(FUNCOM_TOKEN_AUTH_ERROR_KEY);
    }
  } catch {
    // Ignore storage failures; the visible in-page result still works.
  }
}


function DoctorSummary({ text, readiness, loading, error, onFixBinding, fixingBinding, fixDisabled }: {
  text: string;
  readiness: string;
  loading: boolean;
  error: string;
  onFixBinding: () => void;
  fixingBinding: boolean;
  fixDisabled: boolean;
}) {
  const readinessHealthy = /^READY:/m.test(readiness);
  const issues = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^WARN\s+/i.test(line)).filter((line) => {
    // The Docker Storage card above shows these two with their action.
    if (isDockerImageCleanupIssue(line) || isDockerBuildCacheCleanupIssue(line)) return false;
    if (!readinessHealthy) return true;
    return !/Director heartbeat not seen in recent logs|Gateway DB monitoring not seen in recent logs|DeepDesert_1 is always-on/i.test(line);
  }).slice(0, 6);
  const info = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^INFO\s+/i.test(line)).slice(0, 3);
  // A healthy server shows nothing here, like the design.
  if (!issues.length && !info.length && !loading && !error && text) return null;
  return <section className="sp-card sp-stack-s"><div className="sp-card-head"><Stethoscope size={18} aria-hidden="true" /><h2>Doctor Diagnostics</h2></div>
    {loading && !text ? <LoadingStatus label="Running Doctor Diagnostics" /> : error ? <p className="sp-note bad">{error}</p> : !text && <p className="muted">Doctor diagnostics have not loaded yet.</p>}
    {issues.map((issue, index) => {
      const advice = doctorAdvice(issue);
      return <article className="sp-server-finding" key={`${issue}-${index}`}><strong>{advice.title}</strong><p>{advice.message}</p>{advice.nextStep && <p className="muted">{advice.nextStep}</p>}
        {isPublicIpBindIssue(issue) && <button type="button" className="sp-btn sm" disabled={fixingBinding || fixDisabled} onClick={onFixBinding}>{fixingBinding ? "Fixing..." : "Fix Binding"}</button>}</article>;
    })}
    {!issues.length && info.map((line, index) => <article className="sp-server-finding" key={`${line}-${index}`}><strong>Diagnostic Note</strong><p>{friendlyIssueLine(line)}</p></article>)}
  </section>;
}

/** What Doctor says Docker could give back. Docker's own estimates, never a guess. */
function StorageSummary({ doctor, operation, disabled, onClean }: { doctor: string; operation: StorageCleanupOperation; disabled: boolean; onClean: (operation: "images" | "build-cache") => void }) {
  const lines = doctor.split(/\r?\n/).map((line) => line.trim());
  const images = lines.find(isDockerImageCleanupIssue), cache = lines.find(isDockerBuildCacheCleanupIssue);
  const size = (line = "") => line.match(/(\d+(?:\.\d+)?)\s*([kKMGT]?B)\b/)?.slice(1, 3).join(" ") || "";
  const count = images?.match(/Docker has (\d+)/i)?.[1], cacheSize = size(cache) || size(lines.find((line) => /Docker build cache:/i.test(line)));
  const [free, setFree] = useState<number | null>(null);
  useEffect(() => { let active = true; void Promise.resolve().then(() => serverApi.performance()).then((result) => { if (active) setFree(result?.disk?.freeBytes ?? null); }).catch(() => undefined); return () => { active = false; }; }, [operation]);
  const found = Boolean(images || cache);
  if (!doctor) return null;
  return <><div><strong className="sp-server-big">{found ? size(images) ? <>Up to {size(images)} Can Be Freed</> : "Storage Can Be Cleaned Up" : "Nothing to Clean Up"}</strong><p className="muted">{found ? "Left over from older versions. Running services do not use it." : "Docker only holds what the server needs."}</p></div>
    <Facts items={[["Unused Images", doctor ? count || "0" : ""], ["Build Cache", cacheSize], ["Free Disk Space", free === null ? "" : formatBytes(free)]]} />
    {images && <button type="button" className="sp-btn" disabled={disabled || Boolean(operation)} onClick={() => onClean("images")}><Trash2 size={16} aria-hidden="true" />{operation === "images" ? "Cleaning..." : "Clean Images"}</button>}
    {cache && <button type="button" className="sp-btn" disabled={disabled || Boolean(operation)} onClick={() => onClean("build-cache")}><Trash2 size={16} aria-hidden="true" />{operation === "build-cache" ? "Cleaning..." : "Clean Build Cache"}</button>}
    {!found && <button type="button" className="sp-btn" disabled><Trash2 size={16} aria-hidden="true" />Clean Up Storage</button>}</>;
}

const CHECK_GROUPS: Record<string, string> = { "Container Checks": "Containers", "Listener Checks": "Ports", "Game Server Checks": "Game Servers", "RabbitMQ Game Connections": "Connections", "Funcom/FLS Summary": "Funcom/FLS", "Dynamic Game Map": "Dynamic Maps" };
/** Map containers are listed as maps, and only once when the map has a check of its own. */
export function readinessGroups(readiness: string, status: string) {
  const { "Container Checks": containers, "Game Server Checks": games, ...rest } = buildReadinessGroups(readiness, status);
  const mapOf = (name: string) => name.match(/^Dune-Server-(?!Gateway)(.+)$/i)?.[1].trim().replace(/\s+/g, "_");
  const maps = containers.filter((row) => mapOf(row.name)).map((row) => ({ ...row, name: friendlyMapName(mapOf(row.name)) }));
  const groups: [string, typeof containers][] = [["Container Checks", containers.filter((row) => !mapOf(row.name))], ["Listener Checks", rest["Listener Checks"]], ["Game Server Checks", games.length ? [...games.map((row) => ({ ...row, name: friendlyMapName(row.name.replace(/\s+/g, "_")).replace(/_/g, " ") })), ...maps.filter((row) => row.status !== "Ready")] : maps], ["RabbitMQ Game Connections", rest["RabbitMQ Game Connections"]], ["Funcom/FLS Summary", rest["Funcom/FLS Summary"]], ["Dynamic Game Map", rest["Dynamic Game Map"]]];
  return groups.filter(([, rows]) => rows.length);
}
/** Every readiness check with its own mark. Running them reads the server again; the marks draw in one after another. */
function ReadinessCard({ readiness, status, onRun }: { readiness: string; status: string; onRun: () => Promise<void> }) {
  const [round, setRound] = useState(0);
  const [failed, setFailed] = useState("");
  const groups = readinessGroups(readiness, status);
  const all = groups.flatMap(([, rows]) => rows), passed = all.filter((row) => row.kind === "pass" || row.status === "Ready").length;
  let index = 0;
  return <section className="sp-card"><div className="sp-card-head"><ListChecks size={18} aria-hidden="true" /><h2>Readiness Checks</h2><span className="sp-push sp-flex"><span className="muted sp-num sp-server-count">{all.length ? `${passed} of ${all.length} passed` : ""}</span><RunButton className="sp-btn primary sm" busyLabel="Checking…" doneLabel="Checked" onError={setFailed} run={async () => { setFailed(""); await onRun(); setRound((value) => value + 1); }}>Run Checks</RunButton></span></div>
    {failed && <p className="sp-note bad" role="alert">{failed}</p>}
    {all.length ? <div className="sp-probes" key={round}>{groups.map(([group, rows]) => { const good = rows.filter((row) => row.status === "Ready").length, bad = rows.some((row) => row.status === "Failed"); return <details className="sp-probe" key={`${group}-${good === rows.length}`} open={good < rows.length || undefined}><summary><ChevronRight className="turn" size={16} aria-hidden="true" /><span className={`sp-probe-mark ${good === rows.length ? "ok" : bad ? "bad" : "warn"}`}>{good === rows.length ? <CheckDraw /> : bad ? <X size={12} aria-hidden="true" /> : <Minus size={12} aria-hidden="true" />}</span><strong>{CHECK_GROUPS[group] || group}</strong><span className="sp-num">{good} of {rows.length} passed</span></summary><ul>{rows.map((row, at) => { const tone = row.status === "Ready" ? "ok" : row.status === "Failed" ? "bad" : "warn"; index += 1; return <li className={tone} key={`${row.name}-${at}`} title={row.detail}><span className="sp-server-dot" style={{ "--sp-at": Math.min(index, 60) } as CSSProperties}>{tone === "ok" ? <CheckDraw /> : tone === "bad" ? <X size={12} aria-hidden="true" /> : <Minus size={12} aria-hidden="true" />}</span><span>{row.name}{tone !== "ok" && <small>{row.detail || row.status}</small>}</span></li>; })}</ul></details>; })}</div> : <p className="muted">Readiness has not been checked yet.</p>}
  </section>;
}

function PortsCard({ status, ports, onTest }: { status: string; ports: string; onTest: () => Promise<void> }) {
  const [failed, setFailed] = useState("");
  const config = getServerPorts(), listed = parseStatusPorts(status), listeners = listed.length ? listed : parseDiagnosticPorts(ports);
  const rows = [
    { name: "Game Maps", port: `${config.clientBase}–${config.clientBase + config.worldPortOffset}`, protocol: "UDP", state: "Forward", tone: "warn" },
    { name: "Map to Map Traffic", port: `${config.igwBase}–${config.igwBase + config.worldPortOffset}`, protocol: "UDP", state: "Internal", tone: "" },
    ...listeners.map((row) => ({ name: row.name, port: row.port, protocol: row.protocol, state: row.status === "Ready" ? "Open" : row.detail || row.status, tone: row.status === "Ready" ? "ok" : row.status === "Failed" ? "bad" : "warn" }))
  ];
  const cols = { "--sp-cols": "minmax(0,1.5fr) 1fr 60px 100px" } as CSSProperties;
  return <section className="sp-card flush"><div className="sp-card-head"><Plug size={18} aria-hidden="true" /><h2>Ports</h2><span className="sp-push"><RunButton className="sp-btn sm" busyLabel="Testing…" doneLabel="Tested" onError={setFailed} run={async () => { setFailed(""); await onTest(); }}>Test Ports</RunButton></span></div>
    {failed && <p className="sp-note bad" role="alert">{failed}</p>}{parseNetworkWarnings(ports).map((warning) => <p className="sp-note" key={warning}>{warning}</p>)}
    <div className="sp-rows"><div className="sp-rows-head" style={cols}><span>Used For</span><span>Port</span><span>Type</span><span className="right">State</span></div>
      {rows.map((row) => <div className="sp-row" style={cols} key={`${row.name}-${row.port}-${row.protocol}`}><div className="sp-cell"><div><strong>{row.name}</strong><small className="show-s sp-mono" dir="ltr">{row.port} {row.protocol}</small></div></div><span className="sp-mono hide-s" dir="ltr">{row.port}</span><span className="muted hide-s">{row.protocol}</span><span className="right"><span className={`sp-badge ${row.tone}`}>{row.state}</span></span></div>)}</div>
  </section>;
}

function doctorAdvice(issue: string) {
  const clean = friendlyIssueLine(issue);
  if (isPublicIpBindIssue(issue)) return {
    title: "Public IP bind detected",
    message: clean,
    nextStep: "Use Fix Binding, then restart the battlegroup so game sockets bind to the local IP.",
    status: "WARN"
  };
  if (/director.*heartbeat/i.test(issue)) return {
    title: "Director heartbeat not recently observed",
    message: "Check Director logs if readiness is unhealthy.",
    nextStep: "",
    status: "WARN"
  };
  if (/gateway.*db|db monitoring/i.test(issue)) return {
    title: "Gateway DB monitoring not recently observed",
    message: "Check Gateway logs if readiness is unhealthy.",
    nextStep: "",
    status: "WARN"
  };
  if (/public.*private|advertis/i.test(issue)) return {
    title: "Advertised IP Warning",
    message: clean,
    nextStep: "Review Setup -> Server Identity and Network/Ports for Local vs Public mode.",
    status: "WARN"
  };
  if (isDockerImageCleanupIssue(issue)) return {
    title: "Unused Docker images can be cleaned",
    message: clean,
    nextStep: "Clean Images removes unused images across this Docker host, including development images. Container and startup images are protected.",
    status: "WARN"
  };
  if (isDockerBuildCacheCleanupIssue(issue)) return {
    title: "Unused Docker build cache can be cleaned",
    message: clean,
    nextStep: "Clean Build Cache removes unused build cache. Docker protects active builds, containers, images, volumes, databases, game files, and backups.",
    status: "WARN"
  };
  return {
    title: "Diagnostic Warning",
    message: clean,
    nextStep: "Open the relevant service logs for recent context.",
    status: inferStatus(issue)
  };
}

function isPublicIpBindIssue(issue: string) {
  return /public ip bind risk|ip_nonlocal_bind=1/i.test(issue);
}

function isDockerImageCleanupIssue(issue: string) {
  return /Docker has .*reclaimable images|obsolete project-owned image|unused image\(s\)/i.test(issue);
}

function isDockerBuildCacheCleanupIssue(issue: string) {
  return /Docker has .*reclaimable build cache/i.test(issue);
}

function commandStatusSummary(result: { stdout?: string; stderr?: string; exitCode?: number } | null) {
  if (!result) return { status: "Loading", reason: "" };
  if (Number(result.exitCode || 0) === 0) return { status: "Checked", reason: "" };
  return { status: "Check Failed", reason: result.stderr || result.stdout || "Command failed" };
}

function parseUserSettingRows(text: string) {
  return stripAnsi(text).split(/\r?\n/).map((line) => {
    const [key, value] = line.split(/\t/);
    if (!key) return null;
    return { key, setting: friendlySettingName(key), value: value || "" };
  }).filter(Boolean) as Record<string, string>[];
}

function friendlySettingName(key: string) {
  return key.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function firstArray(...values: unknown[]) {
  return values.find((value) => Array.isArray(value)) as unknown[] | undefined;
}

export function summarizeHomeStatus(status: string, readiness: string, readinessWarning: string, loading: boolean, runningAction: "start" | "stop" | "restart" | "" = "", taskResult: HomeTaskResult | null = null, restartStarted = false, funcomTokenAuthFailure = false) {
  void readinessWarning;
  const serverState = getHomeServerState(status, readiness);
  const bootStarting = isHomeBootStarting(status, readiness);
  const actionFailed = taskResult?.status === "failed" && !serverState.running;
  const actionStopped = taskResult?.status === "stopped";
  const restartSuccessAwaitingFreshStatus = isRestartSuccessAwaitingFreshStatus(taskResult, status, readiness);
  const rawOverall = findLineValue(status, ["overall"]);
  const readinessReady = /^READY:/m.test(readiness);
  const liveOverall = readinessReady ? "OK" : friendlyHomeOverall(rawOverall || (readiness ? "Readiness checked" : readinessWarning ? "Status loaded, readiness warning" : status ? "Status loaded" : loading ? "Checking" : "Unknown"));
  // One card per row, keyed by the row id. Every battlegroup container has
  // exactly one home here, so nothing is reported twice.
  //
  // battlegroup has no readiness-derived fallback: `dune ready` reports per
  // container and per check, with nothing that corresponds to "the director and
  // gateway as a pair".
  const raw: Record<string, { label: string; status: string; detail: string }> = {
    database: preferKnownHomeHealth(summarizeDatabase(status), summarizeReadinessDatabase(readiness)),
    messaging: preferKnownHomeHealth(summarizeMessaging(status), summarizeReadinessRabbit(readiness)),
    battlegroup: summarizeBattlegroupServices(status),
    games: preferKnownHomeHealth(summarizeGameServers(status), summarizeReadinessGameServers(readiness)),
    fls: preferKnownHomeHealth(summarizeFls(status, funcomTokenAuthFailure), summarizeReadinessFls(readiness))
  };
  const rawGames = raw.games;
  // ready.sh reports READY off the core containers and the two protected maps
  // only -- it has no notion of the wider always-on roster. So on a host with
  // more always-on maps it says READY while several are still coming up, and
  // believing it left the hero reading "Ready" beside "Game servers 2 of 7".
  // A readiness all-clear is not allowed to override the roster.
  const rosterWarming = isGameServersComingUp(rawGames.label);
  const rosterIncomplete = rosterWarming || /^Needs Review$/i.test(rawGames.label);
  const coreReadyWithReview = !runningAction && isHomeCoreReadyWithReview(status, readiness, raw);
  const isStarting = runningAction === "start" || runningAction === "restart" || restartSuccessAwaitingFreshStatus || rosterWarming || (bootStarting && !coreReadyWithReview);
  const restartSuccessObserved = taskResult?.status === "succeeded" && /restart/i.test(taskResult.title || "");
  const restartStartObserved = restartStarted || restartSuccessAwaitingFreshStatus || restartSuccessObserved;
  const transitionOverall = runningAction === "restart"
    ? restartStartObserved ? "Starting" : "Restarting Battlegroup"
    : runningAction === "stop" ? "Stopping" : isStarting ? "Starting" : "";
  const attentionHealth = !isStarting && !restartSuccessAwaitingFreshStatus && (serverState.stopped || actionStopped || actionFailed) ? attentionHomeHealthCard(serverState.stopped || actionStopped ? "stopped" : "failed") : null;
  // status and readiness are two separate reads, so they can disagree: a stop
  // updates status to STOPPED while readiness is still the previous "READY:".
  // Believing readiness there left the heading and every row reading Ready
  // under a "Battlegroup Stopped" banner. A stop we observed, or an Overall:
  // STOPPED, beats a stale all-clear.
  const readinessAllClear = readinessReady && !attentionHealth && !rosterIncomplete;
  const transitionAction: "start" | "stop" | "restart" | "" = restartStartObserved
    ? "start"
    : runningAction === "restart" ? ""
      : runningAction || (restartSuccessAwaitingFreshStatus || rosterWarming || (bootStarting && !coreReadyWithReview) ? "start" : "");
  // Database Only is a stopped battlegroup over a live Postgres. The blanket
  // "Stopped" below would have the Database row contradict the heading, so that
  // one row keeps its own reading.
  const databaseStillUp = serverState.databaseOnly && !actionStopped;
  const healthRows: HomeHealthRow[] = HOME_HEALTH_ROWS.map(({ id, label }) => {
    const rawCard = raw[id];
    // Applied per row, and only to a row that is not itself reporting a fault.
    //
    // This override only ever does anything when the two reads DISAGREE: when
    // they agree the row is already OK. So it is really the rule "when status
    // and readiness disagree, believe readiness" -- and every guard above it was
    // carved out after a case where that was wrong (an observed stop, an
    // incomplete map roster). A container or listener fault that status reports
    // and readiness does not was the third: `ready.sh` checks the same
    // containers and TCP ports, so the two are contradicting each other about
    // the same fact, and one of the reads is simply stale.
    //
    // Showing the fault is the fail-safe direction. At worst it is one poll of
    // amber that clears itself; hiding it makes a real outage read green.
    // Filling in a reading status could not produce at all (Unknown) is still
    // worth doing, which is what this override is left to do.
    //
    // Nothing hangs on it: isHomeActionComplete is satisfied by readinessReady
    // alone, so a row left at WARN cannot stall a start or a restart, and mid
    // transition transitionHomeHealthCard below still reports "Getting Ready".
    const readyOverride = readinessAllClear && !homeCardReportsFault(rawCard) ? HOME_READY_CARD : null;
    const shown = id === "fls" && funcomTokenAuthFailure
      ? { label: "Token Mismatch Detected", status: "FAILED", detail: "" }
      : readyOverride || transitionHomeHealthCard(rawCard, transitionAction) || (databaseStillUp && id === "database" ? null : attentionHealth) || rawCard;
    // The count comes from the RAW reading, not from whichever display override
    // won. readyOverride and transitionHomeHealthCard both carry an empty
    // detail, so taking it from them would blank the count in the two states it
    // is most wanted: healthy, and mid-start. "3 of 7" is equally true whether
    // the row is showing OK or "Getting Ready".
    return { id, label, value: shown.label, status: shown.status, detail: rawCard.detail };
  });
  // The rows are computed first so the heading can be held to them. Everything
  // that can make this green flows through applyHeroHealthFloor -- keep it that
  // way: exactly one binding named `overall`, defined once, consumed once. An
  // ungated `overall` left in scope is how the last three incidents happened.
  //
  // rosterIncomplete still appears twice: blocking the readiness all-clear at
  // the front does not stop liveOverall, which is "OK" whenever readiness
  // reports READY.
  const overallCandidate = readinessReady && !runningAction && !attentionHealth && !rosterIncomplete ? "OK" : isStarting ? transitionOverall : runningAction ? transitionOverall : serverState.databaseOnly && !actionStopped ? "Database Only" : serverState.stopped || actionStopped ? "Stopped" : coreReadyWithReview ? "Needs Review" : rosterIncomplete ? "Needs Review" : liveOverall;
  const overall = applyHeroHealthFloor(overallCandidate, healthRows);
  const population = formatHomePopulation(findPopulation(status) || findLineValue(status, ["population", "players"]));
  return {
    identity: [
      { label: "Overall", value: overall, status: homeOverallBadge(overall), detail: "" },
      { label: "Title", value: findLineValue(status, ["title", "server title", "SERVER_TITLE"]) || "Unknown", status: "Info", detail: "" },
      { label: "Region", value: findLineValue(status, ["region", "SERVER_REGION"]) || "Unknown", status: "Info", detail: "" },
      { label: "Mode", value: titleCase(findLineValue(status, ["mode", "server mode"]) || "Unknown"), status: "Info", detail: "" },
      { label: "Server IP", value: findLineValue(status, ["server ip", "ip", "SERVER_IP"]) || "Unknown", status: "Info", detail: "" },
      { label: "Battlegroup", value: findLineValue(status, ["battlegroup", "battlegroup id"]) || "Unknown", status: "Info", detail: "" },
      { label: "Population", value: population, status: population.includes("?") || population === "Unavailable" ? "WARN" : "Info", detail: "" }
    ],
    health: healthRows
  };
}

// Exported for the regression guard in ServerPanels.homeCards.test.tsx: this and
// isHomeActionComplete both read summarizeHomeStatus()'s identity/health arrays,
// so dropping an entry has to fail a test rather than silently break the poll
// cadence and restart detection.
export function homeNeedsWarmRefresh(status: string, readiness: string) {
  if (!status && !readiness) return false;
  // A stopped battlegroup lists its maps as WAIT (nothing to spawn them yet),
  // which would otherwise hold the fresh 5s poll for as long as it stays down.
  if (/Overall:\s*STOPPED\b/i.test(status)) return false;
  const summary = summarizeHomeStatus(status, readiness, "", false);
  const overall = summary.identity.find((item) => item.label === "Overall");
  const games = summary.health.find((item) => item.id === "games");
  const overallOk = /^OK$/i.test(String(overall?.value || "")) || /^Ready$/i.test(String(overall?.status || ""));
  const gamesOk = /^OK$/i.test(String(games?.value || "")) && /^Ready$/i.test(String(games?.status || ""));
  const gameServerText = sectionLines(status, "Game servers").join("\n");
  const warming = /Overall:\s*(WARMING|WAIT|STARTING)/i.test(status) ||
    /\b(WARMING|WAIT|QUEUED|STARTING)\b/i.test(gameServerText) ||
    isGameServersComingUp(games?.value) || /^Starting$/i.test(String(games?.value || "")) ||
    isHomeBootStarting(status, readiness);
  return warming && (!overallOk || !gamesOk);
}

function isHomeCoreReadyWithReview(
  status: string,
  readiness: string,
  cards: Record<string, { label: string; status: string; detail: string }>
) {
  const text = `${status}\n${readiness}`;
  const gamesReady = isReadyHomeCard(cards.games) || (/OK\s+Survival_1\s+ready/i.test(text) && /OK\s+Overmap\s+ready/i.test(text));
  const databaseReady = isReadyHomeCard(cards.database) || /OK\s+world_partition rows:/i.test(text);
  const messagingReady = isReadyHomeCard(cards.messaging) || /OK\s+game server sg\.\* RMQ connections/i.test(text);
  const hasReview = Object.values(cards).some((item) => /^Needs Review$/i.test(item.label) || /^WARN$/i.test(item.status));
  return gamesReady && databaseReady && messagingReady && hasReview;
}

function isReadyHomeCard(item: { label: string; status: string; detail: string }) {
  return /^OK$/i.test(item.label) && /^Ready$/i.test(item.status);
}

function isRestartSuccessAwaitingFreshStatus(taskResult: HomeTaskResult | null, status: string, readiness: string): boolean {
  return taskResult?.status === "succeeded" &&
    /restart/i.test(taskResult.title || "") &&
    getHomeServerState(status, readiness).stopped &&
    !isHomeStartComplete(status, readiness) &&
    !isHomeReadinessOperational(readiness);
}


function friendlyIssueLine(line: string) {
  return line
    .replace(/^OK\s+/i, "")
    .replace(/^WARN\s+/i, "")
    .replace(/^WAIT\s+/i, "")
    .replace(/^FAIL\s+/i, "")
    .replace(/\bRabbitMQ game\b/g, "RabbitMQ Game")
    .replace(/\bRabbitMQ Game is Not Running\b/g, "RabbitMQ Game is not running")
    .replace(/\bNot Running\s+-\s+missing\b/gi, "Not Running - Missing")
    .replace(/^Up\s+About\b/, "Up about")
    .replace(/\s+/g, " ")
    .trim();
}

function isServiceReady(status: string, service: string) {
  const container = serviceContainerName(service);
  return sectionLines(status, "Containers").some((line) => {
    const match = line.match(/^(\S+)\s+(.+)$/);
    return Boolean(match && match[1] === container && /\bUp\b/i.test(match[2]));
  });
}

function serviceContainerName(service: string) {
  const normalized = service.replace(/^dune-/, "");
  const containers: Record<string, string> = {
    postgres: "dune-postgres",
    "rmq-admin": "dune-rmq-admin",
    "rmq-game": "dune-rmq-game",
    "text-router": "dune-text-router",
    director: "dune-director",
    gateway: "dune-server-gateway",
    "survival-1": "dune-server-survival-1",
    overmap: "dune-server-overmap"
  };
  return containers[normalized] || service;
}

// Game servers are the slowest part of a start: measured on a live restart, two
// maps took roughly four minutes to reach READY, and a host with more always-on
// maps brings them up in batches (DUNE_ALWAYS_ON_STARTUP_PARALLELISM). So wait
// for them -- but never indefinitely. A map that stays WARMING must not pin the
// console in "Starting" with its controls disabled forever, so once this window
// has passed a battlegroup whose only remaining gap is warming maps counts as
// started. This is a backstop, not a target.
export const GAME_SERVER_WARMUP_GRACE_MS = 10 * 60 * 1000;

// Measured on the 2026-08-31 live restart: a map reached READY roughly three
// minutes after its container started. Four gives margin.
const GAME_SERVER_WARMUP_PER_BATCH_MS = 4 * 60 * 1000;

// A backstop on the backstop. However many maps are configured, the console
// stops waiting eventually.
const GAME_SERVER_WARMUP_GRACE_CAP_MS = 45 * 60 * 1000;

// How long a start may legitimately take before a still-warming map is treated
// as "close enough to done".
//
// A flat budget was wrong once the section reported every always-on map rather
// than two: the autoscaler brings them up a few at a time
// (DUNE_ALWAYS_ON_STARTUP_PARALLELISM, clamped by host memory safety), so the
// wait scales with the number of BATCHES, not the number of maps. status.sh
// publishes the concurrency on the section's Note: line -- which every row
// parser already ignores -- so no extra request is needed to read it.
//
// Falls back to the flat floor when the section or the note is absent, so an
// older backend or a roster that could not be read behaves exactly as before.
export function gameServerWarmupGraceMs(status: string) {
  const rows = gameServerRows(status);
  if (!rows.length) return GAME_SERVER_WARMUP_GRACE_MS;
  const noted = String(status || "").match(/starting\s+(\d+)\s+at a time/i);
  const concurrency = Math.max(1, Number(noted?.[1]) || 1);
  const batches = Math.ceil(rows.length / concurrency);
  return Math.min(
    GAME_SERVER_WARMUP_GRACE_CAP_MS,
    Math.max(GAME_SERVER_WARMUP_GRACE_MS, batches * GAME_SERVER_WARMUP_PER_BATCH_MS)
  );
}

export function isHomeActionComplete(status: string, readiness: string, elapsedMs: number = Number.POSITIVE_INFINITY) {
  const statusReady = isHomeStartComplete(status, readiness);
  const readinessReady = isHomeReadinessOperational(readiness);
  const summary = summarizeHomeStatus(status, readiness, "", false);
  const games = summary.health.find((item) => item.id === "games");
  const healthOk = summary.health.length > 0 && summary.health.every((item) =>
    /^OK$/i.test(String(item.value || "")) && /^Ready$/i.test(String(item.status || ""))
  );
  const nonGameHealthOk = summary.health.filter((item) => item.id !== "games").every((item) =>
    /^OK$/i.test(String(item.value || "")) && /^Ready$/i.test(String(item.status || ""))
  );
  const gamesWarming = isGameServersComingUp(games?.value);
  // Inside the grace window a warming map blocks completion outright. None of
  // the signals below can stand in for it: isHomeReadinessOperational only
  // proves the map containers are up, not that the maps are playable.
  //
  // Read the raw summariser rather than gamesWarming above: summarizeHomeStatus
  // rewrites every health row to OK once readiness reports READY (readyOverride),
  // so the view model reports a warming map as OK and the gate would never fire.
  const rawGamesWarming = isGameServersComingUp(summarizeGameServers(status).label);
  if (rawGamesWarming && elapsedMs < gameServerWarmupGraceMs(status)) return false;
  return statusReady || readinessReady || (healthOk || (gamesWarming && nonGameHealthOk));
}

function isHomeReadinessOperational(readiness: string) {
  if (/^\s*FAIL\b/m.test(readiness)) return false;
  const requiredSignals = [
    /OK\s+container\s+dune-postgres/i,
    /OK\s+container\s+dune-rmq-admin/i,
    /OK\s+container\s+dune-rmq-game/i,
    /OK\s+container\s+dune-text-router/i,
    /OK\s+container\s+dune-director/i,
    /OK\s+container\s+dune-server-gateway/i,
    /OK\s+container\s+dune-server-survival-1/i,
    /OK\s+container\s+dune-server-overmap/i,
    /OK\s+world_partition rows:/i,
    /OK\s+game server sg\.\* RMQ connections/i
  ];
  return requiredSignals.every((pattern) => pattern.test(readiness));
}

// status.sh prints ten container rows, but only these eight are battlegroup
// services. dune-orchestrator is the control plane -- it creates and removes the
// others, so it is always Up, including with the battlegroup stopped -- and
// dune-coriolis-coordinator is optional (DUNE_CORIOLIS_COORDINATOR_ENABLED=0
// deletes it, and start-all treats a failed start as non-fatal). Scanning the
// printed rows instead of this list makes "all down" unreachable, "any up"
// always true, and reports a disabled coordinator as a container problem.
const BATTLEGROUP_CONTAINERS = [
  "dune-postgres",
  "dune-rmq-admin",
  "dune-rmq-game",
  "dune-text-router",
  "dune-director",
  "dune-server-gateway",
  "dune-server-survival-1",
  "dune-server-overmap"
];

// docker's own status strings reach these rows verbatim, so a paused container
// arrives as "Up 3 hours (Paused)" -- it matches \bUp\b and would otherwise read
// as healthy. status.sh itself only ever emits a docker status, the literal
// "stopped", or the literal "missing"; the rest are kept for readiness text and
// any other producer of a container table.
const CONTAINER_DOWN = /\b(missing|stopped|exited|dead|paused|not running)\b/i;

// A completed stop, which is a different question from "is this container
// down". A paused container is down but has not stopped, so the restart
// lifecycle must not read it as a finished stop.
const CONTAINER_STOPPED = /\b(missing|stopped|exited|dead|not running)\b/i;

// The status table pads columns, so the name is everything before the first gap.
function containerLineName(line: string) {
  const trimmed = line.trim();
  const firstSpace = trimmed.search(/\s/);
  return firstSpace < 0 ? "" : trimmed.slice(0, firstSpace);
}

function containerSectionLines(status: string) {
  return sectionLines(status, "Containers").filter((line) => !/^SERVICE\s+STATUS/i.test(line));
}

// The single definition of which printed rows belong to the battlegroup, and
// the only way to ask about their status. Two shapes, deliberately NOT
// interchangeable -- collapsing either onto the other is a real bug:
//
//   rows()          the printed rows for the eight. A name with no printed row
//                   is simply absent, so the length shrinks. Callers that count
//                   rows or test emptiness want this.
//   all() / any()   quantify over the eight *names*. A name with no printed row
//                   makes all() false, so a truncated or partial table can
//                   never read as "they are all down" / "they are all up".
//
// all() and any() match the status text only, via containerStatusLineHas, so a
// container's name can never satisfy a status pattern.
const battlegroup = {
  rows(status: string) {
    return containerSectionLines(status).filter((line) =>
      BATTLEGROUP_CONTAINERS.includes(containerLineName(line).toLowerCase())
    );
  },
  all(status: string, pattern: RegExp) {
    const lines = containerSectionLines(status);
    return BATTLEGROUP_CONTAINERS.every((name) =>
      lines.some((line) => containerStatusLineHas(name, line, pattern))
    );
  },
  any(status: string, pattern: RegExp) {
    const lines = containerSectionLines(status);
    return BATTLEGROUP_CONTAINERS.some((name) =>
      lines.some((line) => containerStatusLineHas(name, line, pattern))
    );
  }
};

export function isHomeStopComplete(status: string, readiness: string) {
  if (getHomeServerState(status, readiness).stopped) return true;
  if (battlegroup.all(status, CONTAINER_STOPPED)) return true;

  const text = `${status}\n${readiness}`;
  const readinessContainersStopped = BATTLEGROUP_CONTAINERS.every((name) =>
    textHasContainerReadiness(text, "FAIL", name)
  );
  const allListenersMissing = sectionLines(status, "Listeners").filter((line) => !/^CHECK\s+PORT\s+STATUS/i.test(line)).length >= 6 &&
    sectionLines(status, "Listeners").filter((line) => !/^CHECK\s+PORT\s+STATUS/i.test(line)).every((line) => /\bMISSING\b/i.test(line));
  const gameServersStopped = /Survival_1\s+NOT RUNNING/i.test(text) && /Overmap\s+NOT RUNNING/i.test(text);
  return readinessContainersStopped || (allListenersMissing && gameServersStopped);
}

function hasRestartStopSignal(status: string, readiness: string) {
  const text = `${status}\n${readiness}`;
  return battlegroup.any(status, CONTAINER_STOPPED) ||
    BATTLEGROUP_CONTAINERS.some((name) => textHasContainerReadiness(text, "FAIL", name));
}

function hasRestartStartSignal(status: string, readiness: string) {
  const text = `${status}\n${readiness}`;
  return battlegroup.any(status, /\bUp\b/i) ||
    BATTLEGROUP_CONTAINERS.some((name) => textHasContainerReadiness(text, "OK", name));
}

export function isHomeStartComplete(status: string, readiness: string) {
  const serverState = getHomeServerState(status, readiness);
  if (serverState.stopped) return false;

  const containersReady = battlegroup.all(status, /^Up\b/i);

  const listenerLines = sectionLines(status, "Listeners").filter((line) => !/^CHECK\s+PORT\s+STATUS/i.test(line));
  const listenersReady = listenerLines.length > 0 && !listenerLines.some((line) => /\b(MISSING|FAIL|ERROR)\b/i.test(line));

  const partitionValue = findLineValue(sectionLines(status, "Database").join("\n"), ["World partitions"]);
  const databaseReady = Number(partitionValue) > 0;

  const flsLines = sectionLines(status, "Funcom/FLS summary");
  const flsReady = flsLines.length > 0 && !flsLines.some((line) => /:\s*(WAIT|FAIL|ERROR|MISSING)/i.test(line));

  const messaging = summarizeMessaging(status);
  const messagingReady = /^OK$/i.test(messaging.label) && /^Ready$/i.test(messaging.status);

  // A battlegroup whose containers are up but whose maps are still WARMING is
  // not ready to play on, so the maps gate "started" like everything else.
  // isHomeActionComplete owns the grace window that stops a map stuck warming
  // from hanging the lifecycle on this.
  const games = summarizeGameServers(status);
  const gameServersReady = /^OK$/i.test(games.label) && /^Ready$/i.test(games.status);

  return containersReady && listenersReady && databaseReady && flsReady && messagingReady && gameServersReady;
}

// dune-postgres, dune-orchestrator and dune-coriolis-coordinator all run
// without a Battlegroup -- the console starts Postgres by itself for backups
// and restores -- so none of them says whether the Battlegroup is up. Only the
// game stack does.
const gameStackContainers = [
  "dune-rmq-admin",
  "dune-rmq-game",
  "dune-text-router",
  "dune-director",
  "dune-server-gateway",
  "dune-server-survival-1",
  "dune-server-overmap"
];

export function isGameStackDown(status: string) {
  const containerLines = sectionLines(status, "Containers").filter((line) => !/^SERVICE\s+STATUS/i.test(line));
  const reported = gameStackContainers.filter((name) => containerLines.some((line) => containerStatusLineHas(name, line, /.*/)));
  // A partial container list is not evidence of anything.
  if (reported.length < gameStackContainers.length) return false;
  return gameStackContainers.every((name) => containerLines.some((line) =>
    containerStatusLineHas(name, line, /\b(missing|stopped|exited|dead|not running)\b/i)));
}

export function containerStatusLineHas(containerName: string, line: string, statusPattern: RegExp) {
  const name = containerLineName(line);
  if (!name || name.toLowerCase() !== containerName.toLowerCase()) return false;
  const trimmed = line.trim();
  const firstSpace = trimmed.search(/\s/);
  // Status output may pad columns with multiple spaces or tabs. Normalize
  // the remainder before applying either anchored or unanchored patterns.
  return statusPattern.test(trimmed.slice(firstSpace + 1).trimStart());
}

function textHasContainerReadiness(text: string, state: "OK" | "FAIL", containerName: string) {
  return text.split(/\r?\n/).some((line) => {
    const match = line.trim().match(/^(OK|FAIL)\s+container\s+(\S+)\b/i);
    return Boolean(match && match[1].toUpperCase() === state && match[2].toLowerCase() === containerName.toLowerCase());
  });
}

// Applied when the battlegroup is down or an action failed. The two are not
// the same: a stopped battlegroup has a known cause and every subsystem is off,
// while a failed start leaves the subsystems in whatever state the failure left
// them. Saying "Stopped" for a failed start would be a false claim.
// Every row gets the same card, so this is one card rather than a per-row map.
type HomeRowSeverity = "fail" | "warn" | "transition" | "unknown" | "ok";

// Order is load-bearing: transition MUST be tested before warn, because
// normalizeStatus("Starting") returns "warn". Checking normalizeStatus first
// would classify every transitional row as a warning and make the hero read
// "Needs Review" through every normal start.
//
// Status first, value second: three transitional values (Warming, Waiting,
// Getting Ready) share the one Starting status, so keying on value alone lets a
// future fourth slip through as ok.
function homeHealthRowSeverity(row: { value: string; status: string }): HomeRowSeverity {
  if (/^Starting$/i.test(row.status) || /^(Warming|Waiting|Getting Ready)$/i.test(row.value)) return "transition";
  const normalized = normalizeStatus(String(row.status || ""));
  if (normalized === "fail") return "fail";
  if (normalized === "warn") return "warn";
  if (/^Unknown$/i.test(row.status)) return "unknown";
  return "ok";
}

const HOME_ROW_SEVERITY_ORDER: HomeRowSeverity[] = ["fail", "warn", "transition"];

// The hero is never greener than its worst health row.
//
// "OK" is produced in four independent expressions -- the Overall ternary's
// first branch, liveOverall's readinessReady arm, friendlyHomeOverall("READY"),
// and friendlyHomeOverall's passthrough into inferStatus's pass-list -- each
// with its own guard set. Guarding them one at a time is what let a green
// heading sit above a "Needs Review" row three separate times. This is the one
// place they all flow through, so a guard added here protects every producer,
// including ones added later.
//
// Only ever downgrades. A non-green heading is returned byte-identical, so
// nothing that reads the hero can be made *more* optimistic by this.
//
// `unknown` deliberately does not downgrade: an absent reading is not a
// severity, and preferKnownHomeHealth exists precisely to paper over first-paint
// gaps. Making Unknown a trigger would flicker the heading on every cold load.
export function applyHeroHealthFloor(candidate: string, rows: readonly { value: string; status: string }[]) {
  if (!heroReadsGreen(candidate)) return candidate;
  for (const severity of HOME_ROW_SEVERITY_ORDER) {
    const worst = rows.find((row) => homeHealthRowSeverity(row) === severity);
    if (!worst) continue;
    // Transitional rows resolve to the fixed word rather than the row's own
    // value: "Starting" is a first-class hero value everywhere downstream,
    // where "Warming" badges Info and dots attention.
    return severity === "transition" ? "Starting" : worst.value;
  }
  return candidate;
}

function attentionHomeHealthCard(reason: "stopped" | "failed") {
  return reason === "stopped"
    ? { label: "Stopped", status: "FAILED", detail: "" }
    : { label: "Needs Review", status: "WARN", detail: "" };
}

function transitionHomeHealthCard(item: { label: string; status: string; detail: string }, runningAction: "start" | "stop" | "restart" | "") {
  if (runningAction !== "start" && runningAction !== "restart") return null;
  if (/^OK$/i.test(item.label) && /^Ready$/i.test(item.status)) return item;
  if (isGameServersComingUp(item.label)) return item;
  return { label: "Getting Ready", status: "Starting", detail: "" };
}

const HOME_READY_CARD = { label: "OK", status: "Ready", detail: "" };

// A row that positively reports a fault. Unknown is deliberately not one: it
// means "no reading", which is exactly what a readiness all-clear may fill in.
function homeCardReportsFault(card: { status: string }) {
  return /^(WARN|FAILED)$/i.test(String(card.status || ""));
}

function preferKnownHomeHealth(primary: { label: string; status: string; detail: string }, fallback: { label: string; status: string; detail: string }) {
  return /^Unknown$/i.test(primary.label) && !/^Unknown$/i.test(fallback.label) ? fallback : primary;
}

export function getHomeServerState(status: string, readiness: string) {
  const text = `${status}\n${readiness}`;
  const overall = findLineValue(status, ["overall"]);
  const containerLines = containerSectionLines(status);
  // No length guard needed: all() quantifies over the eight names, so a name
  // with no printed row already makes this false on an empty or partial table.
  const allContainersMissing = battlegroup.all(status, CONTAINER_DOWN);
  const coreRuntimeContainerUp = containerLines.some((line) =>
    /^(dune-postgres|dune-rmq-admin|dune-rmq-game|dune-text-router|dune-server-survival-1|dune-server-overmap)\s+.*\bUp\b/i.test(line)
  );
  const gameServersStopped = /Survival_1\s+NOT RUNNING/i.test(text) && /Overmap\s+NOT RUNNING/i.test(text);
  const publishOnlyPartialState = !coreRuntimeContainerUp && gameServersStopped && containerLines.some((line) =>
    /^(dune-director|dune-server-gateway)\s+/i.test(line)
  );
  const bootStarting = isHomeBootStarting(status, readiness);
  const runningSignals = [
    !allContainersMissing && /^READY:/m.test(readiness),
    !allContainersMissing && /Overall:\s*(READY|WARMING)/i.test(status),
    !allContainersMissing && /\b(READY|WARMING)\b/i.test(overall),
    coreRuntimeContainerUp && /\bUp\s+\d+|\blistening\b|\bcontainer\s+\S+/i.test(text) && !/\b(stopped|exited|missing)\b/i.test(text)
  ];
  const stoppedSignals = [
    /\b(server|stack)\s+(is\s+)?(stopped|not running|offline)\b/i.test(text),
    /Overall:\s*(STOPPED|OFFLINE|NOT RUNNING)/i.test(status),
    /\bNo\s+(running\s+)?containers\b/i.test(text),
    /\b(all|dune)\s+containers\s+(are\s+)?(stopped|down)\b/i.test(text),
    allContainersMissing,
    publishOnlyPartialState,
    isGameStackDown(status)
  ];
  // A state the console creates on purpose: it starts Postgres by itself for
  // backups and restores, and leaves it up. Calling that plainly "stopped"
  // hides a running database, and calling it "starting" was the bug this
  // replaces -- nothing is starting.
  const databaseUp = containerLines.some((line) => containerStatusLineHas("dune-postgres", line, /^Up\b/i));
  const databaseOnly = databaseUp && isGameStackDown(status);
  const stopped = !bootStarting && stoppedSignals.some(Boolean);
  const running = !stopped && runningSignals.some(Boolean);
  const starting = bootStarting || (!stopped && !running && coreRuntimeContainerUp && (/\bUp\s+\d+/i.test(text) || /\b(WARMING|WAIT|QUEUED|STARTING)\b/i.test(text)));
  return { running, stopped, starting, databaseOnly };
}

function isHomeBootStarting(status: string, readiness: string) {
  const text = `${status}\n${readiness}`;
  if (!text.trim()) return false;
  if (/\b(server|stack)\s+(is\s+)?(stopped|offline)\b/i.test(text) || /\bNo\s+(running\s+)?containers\b/i.test(text)) return false;
  if (/Overall:\s*(READY|STOPPED|OFFLINE)/i.test(status) || /^READY:/m.test(readiness)) return false;
  if (isGameStackDown(status)) return false;
  const containerLines = containerSectionLines(status);
  const battlegroupLines = battlegroup.rows(status);
  const anyContainerUp = battlegroupLines.some((line) => /\bUp\b/i.test(line));
  const coreStartupContainerUp = containerLines.some((line) =>
    /^(dune-postgres|dune-rmq-admin|dune-rmq-game|dune-text-router|dune-server-survival-1|dune-server-overmap)\s+.*\bUp\b/i.test(line)
  );
  const missingContainers = battlegroupLines.filter((line) => CONTAINER_DOWN.test(line)).length;
  if (battlegroupLines.length >= 8 && missingContainers >= 8 && !anyContainerUp) return false;
  const listenerLines = sectionLines(status, "Listeners").filter((line) => !/^CHECK\s+PORT\s+STATUS/i.test(line));
  const missingListeners = listenerLines.filter((line) => /\bMISSING\b/i.test(line)).length;
  const gameServersStopped = /Survival_1\s+NOT RUNNING/i.test(text) && /Overmap\s+NOT RUNNING/i.test(text);
  if (gameServersStopped && listenerLines.length > 0 && missingListeners === listenerLines.length && !anyContainerUp) return false;
  if (gameServersStopped && anyContainerUp && !coreStartupContainerUp) return false;
  const gameServerText = sectionLines(status, "Game servers").join("\n");
  if (/Overall:\s*(WARMING|STARTING)/i.test(status) || /\b(WARMING|QUEUED|STARTING)\b/i.test(gameServerText)) return true;
  const readinessStarting = coreStartupContainerUp &&
    /^\s*(WARN|FAIL)\s+container\s+dune-/im.test(readiness) &&
    !/^\s*OK\s+container\s+dune-server-(survival-1|overmap)\b/im.test(readiness);
  return coreStartupContainerUp || readinessStarting || (coreStartupContainerUp && battlegroupLines.length > 0 && missingContainers > 0) || (coreStartupContainerUp && listenerLines.length > 0 && missingListeners > 0);
}

// Colours nothing on screen: the hero dot reads homeStateDotTone(overall.value).
// This produces identity[0].status, whose only remaining consumer is
// homeNeedsWarmRefresh's poll-cadence check. Kept correct because a helper that
// calls a failed readiness check "Ready" is wrong regardless of who reads it.
export function homeOverallBadge(value: string) {
  const normalized = String(value || "").trim().toLowerCase();
  if (/\b(restarting|restart|stopping|starting)\b/.test(normalized)) return "WARN";
  if (/^stopped$/i.test(value)) return "WARN";
  if (/^database only$/i.test(value)) return "WARN";
  if (/^issue(?: detected)?$/i.test(value)) return "WARN";
  if (/warming/i.test(value)) return "Info";
  if (/stopped|not running|offline/i.test(value)) return "WARN";
  // Only ever the label for a readiness run that did NOT pass (a passing one
  // reads "OK"), but inferStatus matches "checked" against its pass list.
  if (normalized === "readiness checked") return "WARN";
  // Something is flagged, but inferStatus finds no keyword and falls through to
  // "Info" -- the same neutral as "Unknown", i.e. "nothing known yet".
  if (normalized === "needs review") return "WARN";
  // The Funcom/FLS row's value when the stored token is rejected. Only reachable
  // here since applyHeroHealthFloor mirrors the worst row into the hero, and
  // inferStatus matches no keyword in the phrase -- so a credential fault would
  // otherwise badge "Unknown", i.e. "nothing known yet".
  if (normalized === "token mismatch detected") return "Failed";
  return inferStatus(value);
}

function friendlyHomeOverall(value: string) {
  if (/^ready$/i.test(value)) return "OK";
  if (/^warming$/i.test(value)) return "Warming";
  if (/^issue$/i.test(value)) return "Stopped";
  return value;
}

export function taskTechnicalDetails(task: Task) {
  return task.logLines.map((line) => line.line).filter(Boolean).join("\n") || task.errorMessage || "";
}

function isMapRuntimeHandoffTask(task: Task) {
  const text = [
    task.progressMessage,
    ...((task.logLines || []).slice(-20).map((line) => line.line))
  ].filter(Boolean).join("\n");
  return /\bBound partition\b.+\bto warming server_id\b/i.test(text) ||
    /\bwarming\b/i.test(text) ||
    /\bRestarting\b.+\b(Survival_1|sietch|map|server)\b/i.test(text) ||
    /\bStarting\b.+\b(Survival_1|sietch|map|server)\b/i.test(text) ||
    /\bSpawned\b.+\bdune-server-/i.test(text) ||
    /\bActive dimensions for\b.+\bset to\b/i.test(text);
}

export function isSettingsRestartHandoffTask(task: Task) {
  const text = [
    task.currentStep,
    task.progressMessage,
    ...((task.logLines || []).slice(-20).map((line) => line.line))
  ].filter(Boolean).join("\n");
  return /^(stop|start|restartService|mapsDespawn|mapsSpawn)$/i.test(String(task.currentStep || "")) ||
    /\bRunning (stop|start|restartService|mapsDespawn|mapsSpawn)\b/i.test(text) ||
    /\bStopping\b.+\bDune\b/i.test(text) ||
    /\bStarting\b.+\b(game|server|stack|services|Dune)\b/i.test(text);
}

function friendlyHomeStatusError(error: string) {
  if (/docker|daemon|socket/i.test(error)) return "Docker status is unavailable. Check that Docker is running and the web admin has access.";
  if (/dune\s+ready|readiness/i.test(error)) return "Readiness is unavailable right now. The server may be starting, stopping, or stopped.";
  if (/exit\s+\d+/i.test(error)) return "Server status is unavailable. Refresh again or check Services and Logs if it persists.";
  return conciseTaskMessage(error) || "Server status is unavailable.";
}

function conciseTaskMessage(text: string) {
  const line = stripAnsi(text).split(/\r?\n/).map((part) => part.trim()).filter(Boolean).find((part) => !/^dune\s+\w+ failed with exit \d+$/i.test(part));
  if (!line) return "";
  return line.replace(/^dune\s+\w+\s+failed\s+with\s+exit\s+\d+[:\s-]*/i, "").slice(0, 220);
}

export function summarizeContainers(text: string) {
  // Scoped to the battlegroup eight: a coordinator that is off by configuration
  // is not a container problem, and reporting it as one put "Needs Review" on
  // the row while the other five read OK.
  const lines = battlegroup.rows(text);
  if (!lines.length) return { label: "Unknown", status: "Unknown", detail: "" };
  // Denominator is the expected eight, not the printed rows: a container with
  // no row at all is missing, and "7 of 7" would hide exactly that.
  const up = lines.filter((line) => !CONTAINER_DOWN.test(line)).length;
  const detail = `${up} of ${BATTLEGROUP_CONTAINERS.length}`;
  const bad = lines.find((line) => CONTAINER_DOWN.test(line));
  return bad ? { label: "Needs Review", status: "WARN", detail } : { label: "OK", status: "Ready", detail };
}

// Which services each row owns. Every battlegroup container has exactly one
// home, so nothing is counted twice: the Containers and Listeners rows used to
// re-report services that Database, Messaging, Game servers and Funcom/FLS
// already covered.
const DATABASE_CONTAINERS = ["dune-postgres"];
const MESSAGING_CONTAINERS = ["dune-rmq-admin", "dune-rmq-game", "dune-text-router"];
const BATTLEGROUP_SERVICE_CONTAINERS = ["dune-director", "dune-server-gateway"];

// Listener rows keyed by `${port}/${protocol}` -- the only unique key. Labels
// repeat: two partitions of Survival_1 both print "Survival_1 clients", on
// different ports, and a map may be named anything Funcom's world template
// contains. Ports come from the instance's resolved configuration, not the
// stock values, so a host on non-default ports still attributes correctly.
function listenerRows(text: string) {
  return sectionLines(text, "Listeners").flatMap((line) => {
    const match = line.match(/^(.+?)\s+(\d{2,5})\/(tcp|udp)\s+(\S+)$/i);
    return match ? [{ label: match[1], key: `${match[2]}/${match[3].toLowerCase()}`, state: match[4].toUpperCase() }] : [];
  });
}

function listenerStates(text: string) {
  return new Map(listenerRows(text).map((row) => [row.key, row.state]));
}

// The six TCP service ports, by owning row. Everything else in the section --
// every map client/S2S port, fixed or dynamically spawned -- belongs to Game
// servers, so no listener row is unowned and none is owned twice.
function ownedListenerKeys() {
  const ports = getServerPorts();
  return {
    database: [`${ports.postgres}/tcp`],
    messaging: [`${ports.rmqAdmin}/tcp`, `${ports.rmqGame}/tcp`, `${ports.rmqGameHttp}/tcp`, `${ports.textRouter}/tcp`],
    battlegroup: [`${ports.director}/tcp`]
  };
}

// A port that is not printed at all is unknown, not failed: status.sh omits
// rows whose port could not be resolved.
function listenerPortsOk(states: Map<string, string>, keys: string[]) {
  return keys.every((key) => !states.has(key) || states.get(key) === "OK");
}

function mapListenerPortsOk(text: string) {
  const owned = ownedListenerKeys();
  const service = new Set([...owned.database, ...owned.messaging, ...owned.battlegroup]);
  const states = listenerStates(text);
  return [...states.entries()].every(([key, state]) => service.has(key) || state === "OK");
}

// How many of a row's containers are up, from the container table.
function serviceContainerState(text: string, names: string[]) {
  const lines = containerSectionLines(text);
  const rows = names.map((name) => lines.find((line) => containerLineName(line).toLowerCase() === name));
  return {
    listed: rows.filter(Boolean).length,
    up: rows.filter((line) => line && !CONTAINER_DOWN.test(line)).length,
    total: names.length
  };
}

// Counts are services, not checks: a closed port turns the row amber without
// changing the denominator, so "Messaging" reads 3 of 3 rather than 7 of 7.
function summarizeServiceGroup(text: string, names: string[], portKeys: string[]) {
  const { listed, up, total } = serviceContainerState(text, names);
  if (!listed) return { label: "Unknown", status: "Unknown", detail: "" };
  const detail = `${up} of ${total}`;
  if (up < total) return { label: "Needs Review", status: "WARN", detail };
  if (!listenerPortsOk(listenerStates(text), portKeys)) return { label: "Needs Review", status: "WARN", detail };
  return { label: "OK", status: "Ready", detail };
}

function summarizeMessaging(text: string) {
  const group = summarizeServiceGroup(text, MESSAGING_CONTAINERS, ownedListenerKeys().messaging);
  if (!/^OK$/i.test(group.label)) return group;
  // This row also owns the game broker's connection report: the containers can
  // all be up while no game server has actually connected to the broker.
  const lines = sectionLines(text, "RabbitMQ game connections");
  if (lines.some((line) => /not running|missing|failed/i.test(line))) {
    return { ...group, label: "Needs Review", status: "WARN" };
  }
  const director = numberAfterLabel(lines, "Director connections");
  const game = numberAfterLabel(lines, "Game server connections");
  if ((director !== null && director < 1) || (game !== null && game < 1)) {
    return { ...group, label: "Needs Review", status: "WARN" };
  }
  return group;
}

function summarizeBattlegroupServices(text: string) {
  return summarizeServiceGroup(text, BATTLEGROUP_SERVICE_CONTAINERS, ownedListenerKeys().battlegroup);
}

function summarizeDatabase(text: string) {
  const value = findLineValue(sectionLines(text, "Database").join("\n"), ["World partitions"]);
  if (!value) return { label: "Unknown", status: "Unknown", detail: "" };
  const count = Number(value);
  // This row owns dune-postgres outright, so it reports the container and its
  // port as well as the world data. It carries a count like every other row --
  // one service, so "1 of 1" -- rather than the partition figure, which is a
  // property of the world and not a measure of readiness.
  const { up, total } = serviceContainerState(text, DATABASE_CONTAINERS);
  const detail = `${up} of ${total}`;
  const portsOk = listenerPortsOk(listenerStates(text), ownedListenerKeys().database);
  const ready = Number.isFinite(count) && count > 0 && up === total && portsOk;
  if (ready) return { label: "OK", status: "Ready", detail };
  return { label: "Needs Review", status: "WARN", detail };
}

// The map rows of the Game servers section: the header and any Note: line are
// not servers. status.sh reports one row per expected always-on map server, so
// the length of this is the denominator for how long a start should take.
function gameServerRows(text: string) {
  return sectionLines(text, "Game servers").filter((line) => !/^MAP\s+STATE\s+UPTIME/i.test(line) && !/^Note:/i.test(line));
}

// "Warming" and "Waiting" both mean the maps are on their way up. Every caller
// that cares about that distinction-free question goes through here: a bare
// /^Warming$/i check would silently stop matching the moment a start is early
// enough to report Waiting.
export function isGameServersComingUp(label: unknown) {
  return /^(Warming|Waiting)$/i.test(String(label || ""));
}

function summarizeGameServers(text: string) {
  const lines = gameServerRows(text);
  if (!lines.length) return { label: "Unknown", status: "Unknown", detail: "" };
  const bad = lines.find((line) => /\b(ERROR|NOT RUNNING|MISSING)\b/i.test(line));
  // WARMING means the map server is up and loading. WAIT means it has not been
  // spawned yet -- world servers start after Postgres, RabbitMQ, the text
  // router and the director, so early in a start they are waiting on their
  // dependencies rather than warming. Reporting both as "Warming" overstated
  // how far along a start was. QUEUED is a map the autoscaler has not reached
  // yet, so it is waiting too.
  const warming = lines.find((line) => /\bWARMING\b/i.test(line));
  const waiting = lines.find((line) => /\b(WAIT|QUEUED)\b/i.test(line));
  const detail = `${lines.filter((line) => /\bREADY\b/i.test(line)).length} of ${lines.length}`;
  if (bad) return { label: "Needs Review", status: "WARN", detail };
  // Starting, not Info: this is a transitional state and the hero says
  // "Starting" at the same moment. Info read as a neutral aside for something
  // the operator is actively waiting on.
  if (warming) return { label: "Warming", status: "Starting", detail };
  if (waiting) return { label: "Waiting", status: "Starting", detail };
  // This row owns every listener port that is not one of the six TCP service
  // ports -- all the map client and S2S ports, fixed and dynamic alike. Without
  // this they would be unowned once the flat Listeners row went away.
  if (!mapListenerPortsOk(text)) return { label: "Needs Review", status: "WARN", detail };
  return { label: "OK", status: "Ready", detail };
}

// Funcom/FLS is the LAST section status.sh prints, so sectionLines runs to end
// of output and picks up the trailing "Tip:" lines with it. Narrow to rows
// that actually carry a state: counting the tips made a healthy host read
// "4 of 6", and only luck kept them out of the failure check below -- one of
// those tips contains the word "fail".
function flsRows(text: string) {
  return sectionLines(text, "Funcom/FLS summary").filter((line) =>
    /:\s*(OK|WAIT|FAIL|ERROR|MISSING)\b/i.test(line)
  );
}

function summarizeFls(text: string, tokenAuthFailure = false) {
  const lines = flsRows(text);
  if (!lines.length) return { label: "Unknown", status: "Unknown", detail: "" };
  const bad = lines.find((line) => /:\s*(WAIT|FAIL|ERROR|MISSING)/i.test(line));
  // The token probe can fail before the cached status snapshot catches up.
  // Authentication invalidates the Director heartbeat; do not count that
  // cached OK or subtract it twice if status already reports it as failing.
  const detail = `${lines.filter((line) => /:\s*OK\b/i.test(line) && !(tokenAuthFailure && /^Director heartbeat\s*:/i.test(line))).length} of ${lines.length}`;
  if (bad) return { label: "Needs Review", status: "WARN", detail };
  return { label: "OK", status: "Ready", detail };
}

function summarizeReadinessDatabase(text: string) {
  const lines = readinessRows(text, /world_partition rows:/i);
  if (!lines.length) return { label: "Unknown", status: "Unknown", detail: "" };
  return lines.every((line) => /^OK\s+/i.test(line))
    ? { label: "OK", status: "Ready", detail: "" }
    : { label: "Needs Review", status: "WARN", detail: "" };
}

function summarizeReadinessGameServers(text: string) {
  const lines = readinessRows(text, /\b(Survival_1|Overmap)\s+ready\b/i);
  if (!lines.length) return { label: "Unknown", status: "Unknown", detail: "" };
  return lines.every((line) => /^OK\s+/i.test(line))
    ? { label: "OK", status: "Ready", detail: "" }
    : { label: "Needs Review", status: "WARN", detail: "" };
}

function summarizeReadinessRabbit(text: string) {
  const lines = readinessRows(text, /game server sg\.\* RMQ connections/i);
  if (!lines.length) return { label: "Unknown", status: "Unknown", detail: "" };
  return lines.every((line) => /^OK\s+/i.test(line))
    ? { label: "OK", status: "Ready", detail: "" }
    : { label: "Needs Review", status: "WARN", detail: "" };
}

function summarizeReadinessFls(text: string) {
  const lines = readinessRows(text, /\b(Director FLS|Gateway monitoring DB)\b/i);
  if (!lines.length) return { label: "Unknown", status: "Unknown", detail: "" };
  return lines.every((line) => /^OK\s+/i.test(line))
    ? { label: "OK", status: "Ready", detail: "" }
    : { label: "Needs Review", status: "WARN", detail: "" };
}

// What the (i) on each Readiness & Health row lists: the raw readings behind the
// row, as printed, so a "Needs Review" can be traced to the line that caused it.
// Same ownership as the summarisers above -- every container and port has one row.
type HomeDetailRow = { name: string; value: string; note?: string };
type HomeDetailGroup = { title: string; rows: HomeDetailRow[] };

const DETAIL_BAD = /\b(fail|error|missing|not listed|stopped|exited|dead|paused|not running|unhealthy|token mismatch)\b/i;

// Green only for a reading known to be healthy: docker's status text reaches
// these rows verbatim, and a figure like "0" partitions is not a state at all.
function homeDetailTone(value: string) {
  if (DETAIL_BAD.test(value)) return "bad";
  if (/\b(wait|warn|warming|queued|restarting|starting)\b/i.test(value)) return "pending";
  if (/^(ok|ready|up)\b/i.test(value)) return "good";
  return "";
}

function detailContainers(status: string, names: string[]): HomeDetailGroup {
  const lines = containerSectionLines(status);
  return {
    title: "Containers",
    rows: names.map((name) => {
      const line = lines.find((candidate) => containerLineName(candidate).toLowerCase() === name);
      return { name, value: line ? line.trim().slice(name.length).trim() : "Not listed" };
    })
  };
}

function detailPorts(rows: ReturnType<typeof listenerRows>): HomeDetailGroup {
  return { title: "Ports", rows: rows.map((row) => ({ name: `${row.label} ${row.key}`, value: row.state })) };
}

// Not readinessRows: that drops ready.sh's WAIT rows, which are the ones that
// explain an amber row.
function detailReadiness(readiness: string, pattern: RegExp) {
  return stripAnsi(readiness).split(/\r?\n/).flatMap((line) => {
    const match = line.trim().match(/^(OK|WAIT|WARN|FAIL)\s+(.+)$/i);
    return match && pattern.test(match[2]) ? [{ name: match[2].replace(/^game server sg\.\* RMQ connections$/i, GAME_CONNECTIONS_LABEL), value: match[1].toUpperCase() }] : [];
  });
}

// Readings are "Label: value", except status.sh's "RabbitMQ game is not running".
function detailLabelled(lines: string[]) {
  return lines.flatMap((line) => {
    const match = line.match(/^(.+?)(?::\s*|\s+is\s+)(.+)$/);
    return match ? [{ name: match[1], value: match[2] }] : [];
  });
}

function detailMaps(status: string): HomeDetailGroup {
  return {
    title: "Maps",
    rows: gameServerRows(status).flatMap((line) => {
      const match = line.match(/^(\S+)\s+(NOT RUNNING|\S+)\s*(.*)$/i);
      if (!match) return [];
      // The uptime column explains a map that isn't up; anything routine there
      // is not a reason. A WAIT row can carry "missing" when Postgres is down.
      return [{ name: match[1], value: match[2], note: /^(up|pending|queued)\b/i.test(match[3]) ? undefined : match[3] || undefined }];
    })
  };
}

export function homeRowDetails(status: string, readiness: string, tokenAuthFailure = false): Record<string, HomeDetailGroup[]> {
  const listeners = listenerRows(status);
  const owned = ownedListenerKeys();
  const service = new Set([...owned.database, ...owned.messaging, ...owned.battlegroup]);
  const ports = (keys: string[]) => detailPorts(listeners.filter((row) => keys.includes(row.key)));
  const groups: Record<string, HomeDetailGroup[]> = {
    database: [
      detailContainers(status, DATABASE_CONTAINERS),
      ports(owned.database),
      { title: "Health", rows: [...detailLabelled(sectionLines(status, "Database")), ...detailReadiness(readiness, /world.partition/i)] }
    ],
    messaging: [
      detailContainers(status, MESSAGING_CONTAINERS),
      ports(owned.messaging),
      // "Checked by readiness" is a pointer, not a reading: the row below it is the check.
      { title: "Health", rows: [
        ...detailLabelled(sectionLines(status, "RabbitMQ game connections")).filter((row) => !/^Checked by readiness$/i.test(row.value)),
        ...detailReadiness(readiness, /game server sg\.\* RMQ connections/i)
      ] }
    ],
    battlegroup: [detailContainers(status, BATTLEGROUP_SERVICE_CONTAINERS), ports(owned.battlegroup)],
    games: [detailMaps(status), detailPorts(listeners.filter((row) => !service.has(row.key)))],
    fls: [{ title: "Health", rows: [
      ...detailLabelled(flsRows(status)),
      // ready.sh labels the gateway's wait row differently from its OK row.
      ...detailReadiness(readiness, /\b(Director FLS|Gateway monitoring DB|Gateway DB monitoring)\b/i)
    ] }]
  };
  if (tokenAuthFailure) {
    const health = groups.fls[0];
    const heartbeat = health.rows.filter((row) => /^Director(?: FLS)? heartbeat\b/i.test(row.name));
    if (heartbeat.length) heartbeat.forEach((row) => { row.value = "Token Mismatch Detected"; });
    else health.rows.push({ name: "Funcom/FLS", value: "Token Mismatch Detected" });
  }
  // No status yet means nothing to list, and a container reading "Not listed"
  // for every name would read as a fault.
  if (!containerSectionLines(status).length) groups.database = groups.messaging = groups.battlegroup = [];
  return Object.fromEntries(Object.entries(groups).map(([id, list]) => [id, list.filter((group) => group.rows.length)]));
}

function readinessRows(text: string, pattern: RegExp) {
  return stripAnsi(text).split(/\r?\n/).map((line) => line.trim()).filter((line) => /^(OK|WARN|FAIL)\s+/i.test(line) && pattern.test(line));
}

function numberAfterLabel(lines: string[], label: string) {
  const line = lines.find((candidate) => candidate.toLowerCase().startsWith(label.toLowerCase()));
  if (!line) return null;
  const match = line.match(/(-?\d+)/);
  return match ? Number(match[1]) : null;
}

function findPopulation(text: string) {
  for (const rawLine of stripAnsi(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/population|players/i.test(line)) continue;
    const match = line.match(/\b(\d+|\?|unknown)\s*\/\s*(\d+|\?|unknown)\b/i);
    if (match) return normalizePopulationPair(match[1], match[2]);
  }
  return "";
}

function normalizePopulationPair(current: string, max: string) {
  const normalizedCurrent = /^unknown$/i.test(current) ? "?" : current;
  const normalizedMax = /^unknown$/i.test(max) ? "?" : max;
  // An unknown CURRENT count is not a count. A stopped battlegroup prints
  // "Population: unknown/60", and rendering that as "?/60 online" states a
  // player figure nobody measured. The capacity half may still be unknown --
  // "14/?" is a real reading of 14 players -- so only the current side decides.
  //
  // This used to be handled by suppressing the whole segment whenever the HERO
  // read stopped/starting, which coupled a population decision to whatever word
  // the heading happened to show.
  if (normalizedCurrent === "?") return "";
  return `${normalizedCurrent}/${normalizedMax}`;
}

function formatHomePopulation(value: string) {
  const normalized = value.match(/\b(\d+|\?|unknown)\s*\/\s*(\d+|\?|unknown)\b/i);
  if (normalized) return normalizePopulationPair(normalized[1], normalized[2]) || "Unavailable";
  return value && !/^unknown$/i.test(value) ? value : "Unavailable";
}

function findLineValue(text: string, keys: string[]) {
  const normalizedKeys = new Set(keys.map((key) => String(key).trim().toLowerCase()));
  for (const rawLine of stripAnsi(text).split(/\r?\n/)) {
    const line = stripAnsi(rawLine).trim();
    const match = line.match(/^\s*([^:=]+)\s*[:=]\s*(.+)$/);
    if (!match) continue;
    if (normalizedKeys.has(match[1].trim().toLowerCase())) return match[2].trim();
  }
  return "";
}

function normalizeServerMode(value: unknown): ServerMode | "" {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "public" || raw === "local") return raw;
  return "";
}

function sectionLines(text: string, section: string) {
  const lines = stripAnsi(text).split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().toLowerCase() === `=== ${section.toLowerCase()} ===`);
  if (start < 0) return [];
  const result: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^=== .+ ===$/.test(line.trim())) break;
    if (line.trim()) result.push(line.trim());
  }
  return result;
}

function inferStatus(text: string) {
  if (!text) return "Unknown";
  if (/failed|failure|error|fatal|unhealthy|down|missing|cannot|could not/i.test(text)) return "Failed";
  if (/warning|warn|not ready|starting|waiting|partial|unavailable|attention/i.test(text)) return "Attention Needed";
  if (/ready|ok|healthy|running|listening|up|succeeded|success|checked|found/i.test(text)) return "Ready";
  return "Unknown";
}
