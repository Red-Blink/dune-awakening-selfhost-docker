import { isTerminalTask } from "../../lib/tasks";
import { Fragment, useCallback, useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { AlertTriangle, Building2, CalendarDays, Check, ChevronDown, ChevronRight, ChevronUp, Clock, Download, FileText, Gauge, Globe, Info, Layers, List, Lock, Map as MapIcon, MapPin, MemoryStick, Mountain, Package, Play, Power, RefreshCw, RotateCcw, RotateCw, Save, Scroll, Skull, SlidersHorizontal, Sparkles, Square, Store, TestTube, Timer, Undo2, Users, X, type LucideIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { Actions, Avatar, Dialog, Empty, Expand, Facts, HoldButton, MenuButton, Meter, PageHead, SearchExpand, Segments, openable, useContextMenu, type MenuItem } from "../../spatial";
import { LoadingStatus } from "../../spatial/LoadingStatus";
import { MapArt, hasMapArt } from "./MapArt";
import { useFloatingFrame } from "../../skins/frame";
import "./spatial.css";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { mapsApi, type ChoamTransform, type ChoamCaptureBaseline, type ActiveSpicefieldRow, type ChoamCapturedPlacement, type ChoamTerminalOverview, type ChoamTradeCenter, type ChoamSietch, type LiveMapMemoryRow, type MapCombatStateResult, type MapRuntimeSettings, type MemoryBalancerState, type MemorySwapState, type PartitionCombatStateRow, type UserSettingField, type UserSettingsSchema } from "../../api/maps";
import { CombatSettingsNotice } from "./CombatSettingsNotice";
import { playersApi } from "../../api/players";
import { runGatedRestart, serviceRestartTarget, type RestartGate, type RestartGateChoice } from "../server/restartQueueGuard";
import { serverApi, type RestartHistoryResponse, type RestartHistoryRow, type RestartQueueTarget } from "../../api/server";
import { setupApi, type Task } from "../../api/setup";
import { SecretInput } from "../../components/SecretInput";
import { InfoTooltip, KeyValueGrid, StatusPill, TechnicalDetails } from "../../components/common/DisplayPrimitives";
import { firstDefined, formatUiSentence, stripAnsi, summarizeCommandText, titleCase } from "../../lib/display";
import { refreshServerPorts } from "../../api/serverPorts";
import { titleCaseWords } from "../players/playerAdminUtils";
import { QueueBadges, queueCountsTotal, type QueueCounts } from "../../components/common/QueueBadges";
import {
  childAccessPieceCountForMap,
  childAccessPieceCountForPartition,
  pendingRefillCountForMap,
  pendingRefillCountForPartition,
  usePendingQueues,
  vehicleDeleteCountForMap,
  vehicleDeleteCountForPartition
} from "../../lib/usePendingRefills";
import { friendlyMapName, hasFriendlyMapName } from "./mapNames";
import { MAP_MODE_OPTIONS, countMapModes, groupMapRows, isCoreMapId, liveMemoryTotals, mapGroupKey, mapMatchesModeFilter, mapMatchesQuery, mapModeEditable, mapModeLabel, mapModeOption, mapModeValue, type MapGroupKey, type MapModeFilter, type MapModeTone, type MapModeValue } from "./mapOverview";
import { invalidateInstanceNames } from "./instanceNames";
import { settingSliderRange, sliderFraction, sliderPosition, sliderValueText } from "./settingSlider";
import { formatSecondsDuration, isSecondsField } from "./settingDuration";
import { cssZoom } from "../../spatial/behaviors";
import { MapIdleCountdown, useMapIdleState } from "./mapIdle";
import { COMBAT_SETTING_IDS, fieldCategory, groupFieldsByTopic, modifierTopicFor, type ModifierTopicId } from "./modifierTopics";
// Re-exported so existing importers (and MapsPanel.sietchNames.test.ts) keep working.
export { parseSietchRows, type SietchRow } from "./sietchRows";
import {
  SIETCH_PASSWORD_MASK,
  blockedSietchEdits,
  isSietchWriteTarget,
  parseSietchRows,
  reconcileSietchDrafts,
  reconcileSietchPasswordTouched,
  sietchDraftChanges,
  sietchPasswordDraftChanged,
  writableSietchEdits,
  type SietchRow
} from "./sietchRows";

// Taking a partition down is when any base write queued for it gets applied --
// refills, deletes and permission changes alike -- so every control that does
// so says what is waiting on it. Shares QueueBadges with the Bases banner and
// the Server battlegroup note: this badge used to report generator refills
// only, which quietly understated what a restart was about to do.
function PendingRefillBadge({ counts }: { counts: QueueCounts }) {
  if (!queueCountsTotal(counts)) return null;
  return <span className="pending-refill-badge" title="Queued base writes are applied while this is down">
    <QueueBadges counts={counts} labels={false} size={12} />
    pending
  </span>;
}

type MapStartupTarget = { map: string; partitionId?: string; worldIndex?: number; previousServerId?: string; previousAlive?: boolean; previousReady?: boolean };
type HomeTaskResult = { status: "running" | "succeeded" | "failed" | "stopped"; title: string; message?: string; details?: string; warnings?: string[]; startupTargets?: MapStartupTarget[]; fading?: boolean };
type MapsResultScope = "maps" | "modifiers" | "modes";
// Which button started the queued task. Save and Restart share one per-target
// queue slot (both stay disabled while either runs, so two writes cannot
// overlap on the same partition), so the label has to be scoped to the button
// that actually owns the task -- otherwise restarting a Sietch relabelled its
// "Save Sietch Settings" button too.
type MapsTaskKind = "save" | "restart" | "other";
type MapsTaskQueueState = { phase: "queued" | "running"; title: string; kind: MapsTaskKind };
type MapsTaskResponse = { task?: Task; queued?: boolean; invalidatesInstanceNamesOnSuccess?: boolean };
type MapsTaskAction = { label: string; run: () => Promise<MapsTaskResponse> };
type MapsTaskOptions = {
  startupTargets?: MapStartupTarget[];
  memoryUpdates?: Array<{ map: string; partitionId?: string; memory: string }>;
  resultScope?: MapsResultScope;
  resultTarget?: string;
  restartAcceptedMessage?: string;
  onRestartAccepted?: () => void;
  taskKind?: MapsTaskKind;
};
type MapsTaskSequenceOptions = {
  startupTargets?: MapStartupTarget[];
  onSettled?: (succeeded: boolean) => Promise<void>;
  saveAcceptedMessage?: string;
  memoryUpdates?: Array<{ map: string; partitionId?: string; memory: string }>;
  resultScope?: MapsResultScope;
  resultTarget?: string;
  // Partitions this sequence writes sietch name/password for. The refresh at
  // the end reloads every row, so without this it replaced every draft --
  // discarding pending edits on rows the save never touched. Omit it when the
  // sequence writes no sietch fields at all; then nothing is discarded.
  writtenPartitionIds?: string[];
  taskKind?: MapsTaskKind;
};
type PersistedMapsTask = { taskId?: string; result: HomeTaskResult | null; runningTitle?: string; successTitle?: string; resultScope?: MapsResultScope; resultTarget?: string; startupTargets?: MapStartupTarget[] };
export type MapSortColumn = "map" | "status" | "mode" | "memory";
type MapSortState = { column: MapSortColumn | null; direction: "asc" | "desc" };
const MAP_SORT_COLUMNS: Array<[MapSortColumn, string]> = [
  ["map", "Map"],
  ["status", "Status"],
  ["mode", "Mode"],
  ["memory", "Memory"]
];
const CORIOLIS_CYCLE_START_HOUR_FIELD_ID = "coriolis_cycle_start_hour";
const CORIOLIS_CYCLE_START_DAY_FIELD_ID = "coriolis_cycle_start_day";
// UTC regional master schedules. Must stay in sync with the
// coriolis_cycle_start_hour/_day descriptions in runtime/scripts/usersettings.py.
const CORIOLIS_REGION_HOURS: Record<string, number> = {
  "Europe": 5,
  "North America": 10,
  "South America": 8,
  "Asia": 9,
  "Oceania": 19
};
const CORIOLIS_REGION_DAYS: Record<string, number> = {
  "Europe": 3,
  "North America": 3,
  "South America": 3,
  "Asia": 2,
  "Oceania": 2
};
function coriolisHourRegionValueLabel(hour: number | undefined): string {
  return hour === undefined ? "" : `${String(hour).padStart(2, "0")}:00 UTC`;
}
function coriolisDayRegionValueLabel(day: number | undefined): string {
  return day === undefined ? "" : `Day ${day}`;
}
type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; warning?: string; details?: { label: string; value: string; tone?: "danger" | "success" | "accent" }[] }) => Promise<boolean>;
type MapsPanelProps = {
  onError: (text: string) => void;
  confirmAction: ConfirmAction;
  restartGate: RestartGate;
  confirmSettingsRestart: (kind: "UserEngine" | "UserGame" | "ServerSettings", target?: RestartQueueTarget) => Promise<RestartGateChoice>;
  waitForTaskWithUpdates: (task: Task, onUpdate: (task: Task) => void) => Promise<Task>;
  taskTechnicalDetails: (task: Task) => string;
};
const LIVE_MEMORY_STALE_GRACE_MS = 20000;
const LIVE_MEMORY_REFRESH_MS = 15000;
const MAP_RUNTIME_REFRESH_MS = 15000;
type CachedLiveMemoryRow = { row: LiveMapMemoryRow; sampledAt: number };

export function isPrimaryDeepDesertPartition(row: Record<string, unknown>) {
  return String(row.dimension ?? "") === "0";
}

function formatResultTitle(value: unknown, pending = false) {
  return formatUiSentence(value, pending);
}

function formatResultMessage(value: unknown) {
  return formatUiSentence(value, false);
}

function HomeTaskResultCard({ result }: { result: HomeTaskResult }) {
  const pending = result.status === "running";
  const resultClass = result.status === "succeeded" || result.status === "stopped" ? "ok" : result.status === "failed" ? "fail" : "running";
  return <div className={`result-panel home-task-result result-${resultClass}${result.fading ? " map-result-fading" : ""}`} aria-live="polite">
    <strong className={pending ? "loading-dots" : ""}>{formatResultTitle(result.title, pending)}</strong>
    {result.message && <p>{formatResultMessage(result.message)}</p>}
    {result.details && <TechnicalDetails title="Technical details" text={result.details} />}
    {result.warnings && result.warnings.length > 0 && <div className="home-task-result-warnings">
      {result.warnings.map((warning, index) => <p key={`${warning}-${index}`}>
        <AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: "-2px", marginRight: 6 }} />
        {formatResultMessage(warning)}
      </p>)}
    </div>}
  </div>;
}

function inlineTaskResultClass(result: HomeTaskResult) {
  const stateClass = result.status === "succeeded" || result.status === "stopped" ? "ok" : result.status === "failed" ? "fail" : "running";
  return result.fading ? `${stateClass} map-result-fading` : stateClass;
}

function isDeepDesertLayoutResult(result: HomeTaskResult | null) {
  if (!result) return false;
  return /deep desert (?:layout|instance|role)|dual deep desert|extra deep desert/i.test(`${result.title || ""}\n${result.message || ""}`);
}

function isForceDespawnResult(result: HomeTaskResult | null) {
  if (!result) return false;
  return /\bdespawn/i.test(`${result.title || ""}\n${result.message || ""}`);
}

function isForceSpawnResult(result: HomeTaskResult | null) {
  if (!result) return false;
  return /\bspawn(?:ing|ed)?\b/i.test(`${result.title || ""}\n${result.message || ""}`) && !/\bdespawn/i.test(`${result.title || ""}\n${result.message || ""}`);
}

function isMapSettingsResult(result: HomeTaskResult | null) {
  if (!result) return false;
  return /\bmap settings\b|saving .+ settings|settings saved/i.test(`${result.title || ""}\n${result.message || ""}`);
}

function isSietchRestartResult(result: HomeTaskResult | null) {
  if (!result) return false;
  return /\bsietch\b.+\brestart|\brestart(?:ing|ed)?\b.+\bsietch\b/i.test(`${result.title || ""}\n${result.message || ""}`);
}

function mapResultTarget(map: string, partitionId = "") {
  return partitionId ? `map:${map}:${partitionId}` : `map:${map}`;
}

// A button only reports progress for the task it started. Buttons sharing the
// target stay disabled (one write at a time per partition) but keep their idle
// label, so a restart never reads as a save in progress and vice versa.
function taskQueueButtonLabel(state: MapsTaskQueueState | undefined, kind: MapsTaskKind, runningLabel: string, idleLabel: string) {
  if (!state || state.kind !== kind) return idleLabel;
  return state.phase === "queued" ? "Queued" : runningLabel;
}

// Mirrors server.js's restartPayload: "engine"/"mapEngine"/"partitionEngine"
// (UserEngine.ini is one shared file, not per-map -- "mapEngine"/
// "partitionEngine" just scope the editor's view/edit to one map or
// partition for convenience) plus "global"/"profile" all restart every game
// service (stack-wide), so the restart-queue online check for those must
// stay battlegroup-wide (undefined target) rather than being scoped to
// whatever map happens to be selected in the editor.
function settingsRestartTarget(scope: string, map?: string, partitionId?: string): RestartQueueTarget | undefined {
  if (scope === "engine" || scope === "mapEngine" || scope === "partitionEngine" || scope === "global" || scope === "serverCustomGlobal" || scope === "profile") return undefined;
  if (partitionId) return { partitionId };
  if (map) return { map };
  return undefined;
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

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let amount = value;
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index += 1;
  }
  return `${index === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[index]}`;
}

function formatGiB(value: number) {
  const amount = Number.isFinite(value) && value > 0 ? value / (1024 ** 3) : 0;
  return `${amount.toFixed(1)} GB`;
}

export function latestSuccessfulMapRestart(history: RestartHistoryResponse | null, map: string, partitionId = "", includeMapWide = false): RestartHistoryRow | null {
  if (!history) return null;
  const normalizedMap = String(map || "").trim().toLowerCase();
  const normalizedPartition = String(partitionId || "").trim();
  return history.rows.find((row) => row.scope === "map" && row.result === "Succeeded" && (
    (normalizedPartition && row.partitionId === normalizedPartition)
    || ((!normalizedPartition || includeMapWide) && !row.partitionId && String(row.map || "").trim().toLowerCase() === normalizedMap)
  )) || null;
}

function mapRestartReading(history: RestartHistoryResponse | null, map: string, partitionId = "", includeMapWide = false) {
  if (!history) return <span className="loading-dots">Loading</span>;
  const row = latestSuccessfulMapRestart(history, map, partitionId, includeMapWide);
  if (!row) return "Not Recorded Yet";
  const date = new Date(row.finishedAt);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date)
    : "Unknown";
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function MapCommandSummary({ text }: { text: string }) {
  const parsed = parseJsonMaybe(text);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    return <section className="result-panel">
      <strong>Map Status Summary</strong>
      <KeyValueGrid items={Object.entries(record).map(([key, value]) => [key, summarizeValue(value)])} />
    </section>;
  }
  const status = text ? inferStatus(text) : "Unknown";
  return <section className="result-panel">
    <div className="panel-title"><strong>Map Command Result</strong><StatusPill value={status} /></div>
    <p>{text ? summarizeCommandText(text) : "Map, autoscaler, memory, Sietch, or Deep Desert state is loading or unavailable."}</p>
  </section>;
}

// Core maps are not a mode anyone picks, so the guide adds them to the four
// selectable modes; every label, summary and description lives in MAP_MODE_OPTIONS.
const MAP_MODE_GUIDE = [
  { key: "core", tone: "active" as MapModeTone, label: "Core Map", summary: "Required World Service", detail: "Survival_1 and Overmap stay online because login, travel, server browser state, and the main world route depend on them." },
  ...MAP_MODE_OPTIONS.map((option) => ({ key: option.value as string, tone: option.tone, label: option.label, summary: option.summary, detail: option.detail }))
];

// The run-mode meanings stay on the page: the colours here are the same dots
// shown before every map name, so the guide doubles as the legend.
function MapModeGuide() {
  return <div className="map-mode-guide" aria-label="Map mode guide">
    {MAP_MODE_GUIDE.map((mode) => <article className={`map-mode-guide-card mode-${mode.key}`} key={mode.key}>
      <strong><span className={`map-mode-dot tone-${mode.tone}`} aria-hidden="true" />{mode.label}</strong>
      <span>{mode.summary}</span>
      <p>{mode.detail}</p>
    </article>)}
  </div>;
}

// Whole phrases per mode, so the translation catalog covers each one.
function followsModeLabel(mode: unknown) {
  switch (mapModeValue(mode)) {
    case "always-on": return "Follows Always On";
    case "overmap-active": return "Follows Overmap Active";
    case "disabled": return "Follows Disabled";
    default: return "Follows Dynamic";
  }
}

type MapSection = "overview" | "modifiers" | "memory" | "places";
// The two worlds players live in come first.
const WORLD_ORDER = ["Survival_1", "DeepDesert_1", "Overmap", "SH_Arrakeen", "SH_HarkoVillage", "PolarCap_1"];
const WORLD_IDS = new Set(WORLD_ORDER.map((id) => id.toLowerCase()));
const isWorldMap = (map: string) => WORLD_IDS.has(map.toLowerCase());
const GROUP_ICONS: Record<MapGroupKey, LucideIcon> = { core: Globe, worlds: Globe, hubs: Building2, dungeons: Skull, story: Scroll, dlc: Package, ecolab: TestTube, overland: Mountain, events: CalendarDays };
// Short names for the editor's topic row, in the order admins need them.
const MODIFIER_TOPIC_LABELS: [ModifierTopicId, string][] = [["resources", "Resources"], ["worms", "Sandworms"], ["storms", "Storms"], ["combat", "Combat"], ["vehicles", "Vehicles"], ["building", "Building"], ["survival", "Survival"], ["progression", "Progression"], ["server", "Server"], ["other", "Other"]];

const MODE_FILTERS: { value: MapModeFilter; label: string; tone: MapModeTone | "all" }[] = [
  { value: "all", label: "All", tone: "all" },
  ...MAP_MODE_OPTIONS.map((option) => ({ value: option.value, label: option.label, tone: option.tone }))
];

// Picking a mode only marks it as an unsaved change; the changes bar below
// the table saves all of them together and shows the result there.
export function MapModeMenu({ mapId = "", mapLabel, mode, draft, allowed, busy = false, onSelect }: {
  mapId?: string;
  mapLabel: string;
  mode: unknown;
  draft?: MapModeValue;
  allowed?: MapModeValue[];
  busy?: boolean;
  onSelect: (mode: MapModeValue) => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const saved = mapModeValue(mode);
  const shown = draft || saved;
  const pending = Boolean(draft && draft !== saved);
  useEffect(() => {
    if (!open) return undefined;
    function close(event: MouseEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false);
    }
    // The table cells clip overflow, so the menu is placed with fixed
    // coordinates; scrolling the page or resizing would detach it, so it closes.
    function dismiss(event: Event) {
      if (event.type === "scroll" && popoverRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", close);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);
  // Keyboard: focus the chosen option on open, arrows/Home/End move between options.
  useEffect(() => {
    if (!open) return;
    const items = menuItems();
    (items.find((item) => item.getAttribute("aria-checked") === "true") || items[0])?.focus();
  }, [open]);
  useEffect(() => {
    if (busy) setOpen(false);
  }, [busy]);
  function menuItems() {
    return [...(popoverRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') || [])];
  }
  function moveFocus(key: string) {
    const items = menuItems();
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = key === "Home" ? 0 : key === "End" ? items.length - 1
      : key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
    items[next].focus();
  }
  function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      const zoom = buttonRef.current ? cssZoom(buttonRef.current) : 1;
      const width = Math.min(280 * zoom, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const spaceBelow = window.innerHeight - rect.bottom;
      // Open upwards near the bottom of the window; scroll inside when short.
      setPosition(spaceBelow < 240 && rect.top > spaceBelow
        ? { bottom: (window.innerHeight - rect.top + 6) / zoom, left: left / zoom, maxHeight: Math.max(120, (rect.top - 18) / zoom) }
        : { top: (rect.bottom + 6) / zoom, left: left / zoom, maxHeight: Math.max(120, (spaceBelow - 18) / zoom) });
    }
    setOpen(true);
  }
  if (!mapModeEditable(mode, mapId)) {
    const fixedLabel = mapId && isCoreMapId(mapId) ? "Core Map" : String(mode || "Not Available");
    return <span className="map-mode-fixed" title="This map always runs; its mode cannot be changed"><Lock size={13} aria-hidden="true" />{fixedLabel}</span>;
  }
  const options = MAP_MODE_OPTIONS.filter((option) => !allowed || allowed.includes(option.value) || option.value === saved);
  const savedLabel = String(mode || mapModeLabel(saved));
  return <div className={`map-mode-menu${pending ? " pending" : ""}`} ref={wrapperRef} onKeyDown={(event) => {
    if (!open) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      moveFocus(event.key);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }}>
    <button ref={buttonRef} type="button" className="map-mode-button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      aria-label={pending ? `Run mode for ${mapLabel}: ${mapModeLabel(saved)}, unsaved change to ${mapModeLabel(shown)}. Change mode` : `Run mode for ${mapLabel}: ${mapModeLabel(saved)}. Change mode`}
      title={pending ? `${savedLabel} → ${mapModeLabel(shown)} (unsaved)` : savedLabel} disabled={busy} onClick={toggle}>
      <span className={`map-mode-dot tone-${mapModeOption(shown).tone}`} aria-hidden="true" />
      <span className="map-mode-button-label">{pending ? mapModeLabel(shown) : savedLabel}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </button>
    {pending ? <span className="map-mode-pending"><span className="map-mode-pending-tag">Unsaved</span><span>was {mapModeLabel(saved)}</span></span> : null}
    {open && <div ref={popoverRef} className="map-mode-popover" role="menu" id={menuId} aria-label={`Run mode for ${mapLabel}`} style={position || undefined}>
      {options.map((option) => {
        const chosen = option.value === shown;
        return <button type="button" role="menuitemradio" aria-checked={chosen} key={option.value} className={chosen ? "active" : ""} tabIndex={-1}
          onClick={() => {
            setOpen(false);
            buttonRef.current?.focus();
            if (!chosen) onSelect(option.value);
          }}>
          <span className={`map-mode-dot tone-${option.tone}`} aria-hidden="true" />
          <span className="map-mode-option-copy"><strong>{option.label}</strong><span>{option.summary}</span></span>
          {option.value === saved ? <span className="map-mode-option-saved">Saved</span> : null}
          {chosen ? <Check size={16} aria-hidden="true" /> : null}
        </button>;
      })}
      {allowed && allowed.length < MAP_MODE_OPTIONS.length ? <p className="map-mode-popover-note">Stays Dynamic or Disabled so each visit starts fresh.</p> : null}
    </div>}
  </div>;
}

// Memory & Startup settings open over the overview, next to its toolbar.
function MapsSettingsDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // Focus the dialog itself: focusing its first control would be an info
    // button, and a focused info button opens its tooltip straight away.
    dialogRef.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return createPortal(<div className="modal-overlay maps-settings-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} tabIndex={-1} className="maps-settings-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      } else if (event.key === "Tab") {
        // Keep focus inside the dialog: wrap from the last control to the first and back.
        const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex='-1'])") || [])];
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || active === dialogRef.current)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }}>
      <header className="maps-settings-dialog-header">
        <h3 id={titleId}>{title}</h3>
        <button type="button" className="maps-settings-dialog-close" aria-label={`Close ${title}`} onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </header>
      <div className="maps-settings-dialog-body">{children}</div>
    </section>
  </div>, document.body);
}

type MapModeChange = { map: string; label: string; from: MapModeValue; to: MapModeValue };

// The page's save pattern for run modes: list the unsaved changes, Discard or
// Save them together, and show the task result in the same place.
function MapModeChangesBar({ changes, result, saving, blocked = false, onDiscard, onSave }: {
  changes: MapModeChange[];
  blocked?: boolean;
  result: HomeTaskResult | null;
  saving: boolean;
  onDiscard: () => void;
  onSave: () => void;
}) {
  if (!changes.length && !result) return null;
  return <section className="maps-mode-changes" aria-label="Run mode changes">
    {changes.length && !saving ? <div className="maps-mode-changes-row">
      <div className="maps-mode-changes-copy">
        <strong>{changes.length === 1 ? "1 unsaved mode change" : `${changes.length} unsaved mode changes`}</strong>
        <ul>{changes.map((change) => <li key={change.map}>
          <span className={`map-mode-dot tone-${mapModeOption(change.to).tone}`} aria-hidden="true" />
          <span>{change.label}: {mapModeLabel(change.from)} → <strong>{mapModeLabel(change.to)}</strong></span>
        </li>)}</ul>
      </div>
      <div className="maps-mode-changes-actions">
        <button type="button" className="secondary" onClick={onDiscard}>Discard Changes</button>
        <button type="button" disabled={blocked} title={blocked ? "Wait until the running save or restart of these maps has finished" : undefined} onClick={onSave}>Save Mode Changes</button>
      </div>
    </div> : null}
    {result ? <div className="maps-result-slot"><HomeTaskResultCard result={result} /></div> : null}
  </section>;
}

// Online players on a map or partition; nothing while counts are unknown.
function MapPlayerCount({ count }: { count: number | null }) {
  if (count === null) return null;
  const label = count === 1 ? "1 player online" : `${count} players online`;
  return <span className={`map-player-count${count ? "" : " empty"}`} title={label} aria-label={label}><Users size={13} aria-hidden="true" />{count}</span>;
}

type MapsSummary = { instances: number; runningMaps: number; usedBytes: number; limitBytes: number; hostBytes: number; sleeping: number; disabled: number; players: number | null };

// Which running maps hold the memory, against the host's RAM when it is known.
// Pressing a map in the bar opens it.
function MapsMemoryCard({ summary, maps, otherBytes, error, onOpen }: { summary: MapsSummary; maps: { map: string; bytes: number }[]; otherBytes: number; error: string; onOpen: (map: string, origin: HTMLElement) => void }) {
  const all = maps.filter((item) => item.bytes > 0).sort((a, b) => b.bytes - a.bytes), top = all.slice(0, 6), rest = all.slice(6);
  const restBytes = rest.reduce((sum, item) => sum + item.bytes, 0), used = summary.usedBytes + otherBytes, over = summary.hostBytes > 0 ? summary.limitBytes - summary.hostBytes : 0;
  const size = (bytes: number) => ({ flexGrow: Math.max(.05, bytes / 1024 ** 3) });
  const [showBreakdown, setShowBreakdown] = useState(false);
  const breakdownId = useId();
  const floating = useFloatingFrame();
  return <section className="sp-card sp-maps-memory" aria-label="Memory">
    <div className="sp-flex between"><h2>
      <span>Memory</span>
      {!floating && all.length > 0 && <button type="button" className="sp-btn ghost" aria-expanded={showBreakdown} aria-controls={breakdownId} onClick={() => setShowBreakdown(!showBreakdown)}>
        Memory {showBreakdown ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      </button>}
    </h2><span className="sp-num muted" title={`${summary.instances} server instances, limits of ${formatGiB(summary.limitBytes)} in total${summary.players === null ? "" : `, ${summary.players} players online`}${over > 0 ? `. Limits exceed the memory of this host by ${formatGiB(over)}.` : ""}`}><strong>{formatGiB(summary.usedBytes)}</strong> for {summary.runningMaps} running {summary.runningMaps === 1 ? "map" : "maps"}{summary.hostBytes ? `, ${formatGiB(Math.max(0, summary.hostBytes - used))} left of ${formatGiB(summary.hostBytes)}` : ""}</span></div>
    {all.length ? <>
      {!floating && <div className="sp-maps-scale" aria-hidden="true">
        {top.map((item, index) => <i key={item.map} style={{ ...size(item.bytes), "--sp-k": `${100 - index * 13}%` } as CSSProperties} />)}
        {restBytes > 0 && <i style={size(restBytes)} />}
        {otherBytes > 0 && <i style={size(otherBytes)} />}
        {summary.hostBytes > used && <i className="free" style={size(summary.hostBytes - used)} />}
      </div>}
      <div id={breakdownId} className={`sp-maps-bar${showBreakdown ? " open" : ""}`}>
      {top.map((item, index) => <button type="button" key={item.map} title={friendlyMapName(item.map)} aria-label={`${friendlyMapName(item.map)}, ${formatGiB(item.bytes)}`} style={{ ...size(item.bytes), "--sp-k": `${100 - index * 13}%` } as CSSProperties} onClick={(event) => onOpen(item.map, event.currentTarget)}><span>{friendlyMapName(item.map)}</span><small className="sp-num">{formatGiB(item.bytes)}</small></button>)}
      {rest.length > 0 && <div style={size(restBytes)} title={rest.map((item) => `${friendlyMapName(item.map)}: ${formatGiB(item.bytes)}`).join("\n")}><span>{rest.length} Other Maps</span><small className="sp-num">{formatGiB(restBytes)}</small></div>}
      {otherBytes > 0 && <div style={size(otherBytes)} title="Other Services"><span>Other Services</span><small className="sp-num">{formatGiB(otherBytes)}</small></div>}
      {floating && summary.hostBytes > used && <i style={size(summary.hostBytes - used)} />}
      </div>
    </> : <p className="muted">{error ? `Live memory could not be read: ${error}` : "No map is running."}</p>}
    {error && all.length > 0 && <p className="sp-small sp-bad">Live memory could not be read: {error}</p>}
  </section>;
}

function inferStatus(text: string) {
  if (!text) return "Unknown";
  if (/failed|failure|error|fatal|unhealthy|down|missing|cannot|could not/i.test(text)) return "Failed";
  if (/warning|warn|not ready|starting|waiting|partial|unavailable|attention/i.test(text)) return "Attention Needed";
  if (/ready|ok|healthy|running|listening|up|succeeded|success|checked|found/i.test(text)) return "Ready";
  return "Unknown";
}

function parseJsonMaybe(text: string) {
  if (!text.trim().startsWith("{") && !text.trim().startsWith("[")) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function summarizeValue(value: unknown) {
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ("exitCode" in record) return `exit ${String(record.exitCode)}`;
    if ("stdout" in record) return summarizeCommandText(String(record.stdout || record.stderr || ""));
    return Array.isArray(value) ? `${value.length} rows` : `${Object.keys(record).length} fields`;
  }
  return value;
}

function firstArray(...values: unknown[]) {
  return values.find((value) => Array.isArray(value)) as unknown[] | undefined;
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

function alwaysOnParallelismLimit(settings: MapRuntimeSettings | null, protectionEnabled: boolean, reserveMode: "automatic" | "custom", reserveValue: string) {
  if (!protectionEnabled) return 16;
  const physical = settings?.physicalMemoryGiB || 0;
  const reserve = reserveMode === "automatic" ? settings?.automaticHostMemoryReserveGiB || 4 : Number(reserveValue);
  if (!physical || !Number.isFinite(reserve) || reserve < 1 || reserve >= physical) return settings?.maxAlwaysOnStartupParallelism || 1;
  return Math.max(1, Math.min(16, Math.floor((physical - reserve) / 16)));
}

// Every sietch mutation goes through here so the Bases panel's cached instance
// names cannot outlive a rename. Routed through one wrapper rather than five
// call sites because a missed one is invisible until someone notices a stale
// label on another tab.
function updateSietches(body: Record<string, unknown>) {
  return mapsApi.updateSietches(body).then((result) => {
    invalidateInstanceNames();
    return { ...result, invalidatesInstanceNamesOnSuccess: true };
  });
}

// Shared by both Coriolis "Match Region" toggles (Cycle Start Hour and Day) --
// the only difference between them is which field id and region table they
// read, never the logic. Called unconditionally, once per field, at fixed
// call sites in MapsPanel's render (never in a loop or behind a condition),
// so the Rules of Hooks hold same as any other hook.
function useCoriolisMatchRegion(
  fieldId: string,
  regionTable: Record<string, number>,
  schema: UserSettingsSchema | null,
  gameValues: Record<string, string>,
  gameDraft: Record<string, string>,
  setGameDraft: (updater: (current: Record<string, string>) => Record<string, string>) => void,
  gameValuesReady: boolean,
  serverRegion: string,
  userGameTargetKey: string
) {
  const [manualOverride, setManualOverride] = useState<boolean | null>(null);
  const regionValue = regionTable[serverRegion];
  const draftValue = gameDraft[fieldId];
  // Derived synchronously (not useState+useEffect) so it's never one render
  // behind gameValues/gameDraft -- a state+effect version briefly rendered a
  // just-loaded custom value as locked/disabled under its stale previous
  // value before the correcting effect caught up on the next tick.
  // Before real data has loaded there is nothing to infer from, so this must
  // default to false (unlocked), not true -- a true default would render the
  // field as locked-to-region for one paint even for a target whose saved
  // value is a deliberate manual choice, which is exactly the false claim
  // this feature exists to avoid making.
  const inferredMatchesRegion = gameValuesReady
    ? coriolisFieldMatchesRegionInference(schema?.game.find((candidate) => candidate.id === fieldId), gameValues[fieldId], regionValue)
    : false;
  // manualOverride is null (follow the inference) until the admin actually
  // clicks the toggle this session; see the reset effect below for why it
  // can't just live folded into inferredMatchesRegion's own state.
  const matchesRegion = manualOverride ?? inferredMatchesRegion;
  useEffect(() => {
    // A manual toggle choice is scoped to the target it was made for --
    // switching targets re-infers fresh rather than carrying it over.
    setManualOverride(null);
  }, [userGameTargetKey]);
  useEffect(() => {
    // While On, keep the draft pinned to the region's value -- covers both a
    // manual toggle flip and a target switch landing on a different saved value.
    if (!gameValuesReady || !matchesRegion || regionValue === undefined) return;
    const desired = String(regionValue);
    if (draftValue === desired) return;
    setGameDraft((current) => ({ ...current, [fieldId]: desired }));
  }, [gameValuesReady, matchesRegion, regionValue, draftValue]);
  // A scope that has never had this field saved at all gets the region's
  // value written once, server-side, at startup (migrate_coriolis_region_fields
  // in usersettings.py, invoked from server.js) -- not from here. Doing it
  // client-side meant "browse a target" silently issued a write with no
  // confirmation, pinned whichever scope happened to be open (breaking
  // Global -> Map -> Partition inheritance), and could never distinguish
  // "unset" from "explicitly saved to equal the schema default" -- on a
  // region whose value equals the field's default (Europe for the hour;
  // Europe, North America, and South America for the day) that looped
  // forever.
  return { matchesRegion, regionValue, setManualOverride };
}

export function MapsPanel({ onError, confirmAction, restartGate, confirmSettingsRestart, waitForTaskWithUpdates, taskTechnicalDetails }: MapsPanelProps) {
  const [mapsText, setMapsText] = useState("");
  const [memoryText, setMemoryText] = useState("");
  const [serversText, setServersText] = useState("");
  const [readinessText, setReadinessText] = useState("");
  const [deepText, setDeepText] = useState("");
  const [schema, setSchema] = useState<UserSettingsSchema | null>(null);
  const [engineValues, setEngineValues] = useState<Record<string, string>>({});
  const [engineDraft, setEngineDraft] = useState<Record<string, string>>({});
  const [gameValues, setGameValues] = useState<Record<string, string>>({});
  const [gameDraft, setGameDraft] = useState<Record<string, string>>({});
  const [serverCustomValues, setServerCustomValues] = useState<Record<string, string>>({});
  const [serverCustomDraft, setServerCustomDraft] = useState<Record<string, string>>({});
  const [spiceFieldValues, setSpiceFieldValues] = useState<Record<string, string>>({});
  const [spiceFieldDraft, setSpiceFieldDraft] = useState<Record<string, string>>({});
  const [serverRegion, setServerRegion] = useState("");
  const [gameValuesTargetKey, setGameValuesTargetKey] = useState("");
  // Which "Applies To" target engineValues / serverCustomValues belong to, like
  // gameValuesTargetKey: Save stays off until they match the current target.
  const [engineValuesTargetKey, setEngineValuesTargetKey] = useState("");
  const [serverCustomValuesTargetKey, setServerCustomValuesTargetKey] = useState("");
  const [spiceFieldValuesTargetKey, setSpiceFieldValuesTargetKey] = useState("");
  // /code-review high finding (2026-09-24): spiceFieldValuesTargetKey alone
  // only detects staleness against the *current* target -- it doesn't stop a
  // genuinely out-of-order response (rapid Target A -> B -> C switches, none
  // dirty, so the reload guard never blocks) from overwriting a fresher
  // in-flight target's values with a staler one, since both requests are
  // "for a real target" and neither is cancelled. A sequence ref closes this:
  // a response is only ever applied if no newer request has been issued since.
  const spiceFieldRequestSeqRef = useRef(0);
  const modifierTargetSeqRef = useRef(0);
  // Bumped by Discard Changes. A save that sees it change while it runs
  // reloads plainly: the operator dropped every edit, including ones made
  // during the save, so none of them may come back with the reload.
  const modifierDiscardSeqRef = useRef(0);
  // Files whose save (task and reload) is running. Their Save button and
  // Discard Changes stay disabled meanwhile; the ref also stops a second click
  // that lands before the disabled state has rendered.
  const [savingModifier, setSavingModifier] = useState(false);
  const savingModifierRef = useRef(false);
  // The latest render's modifier target and unsaved-edit state. A maps task
  // can run for minutes, so the refresh at its end reads this ref instead of
  // the values captured when the task was queued.
  const modifierReloadStateRef = useRef<{ engineDirty: boolean; gameDirty: boolean; engineMap: string; enginePartitionId?: string; gameMap: string; gamePartitionId?: string }>({ engineDirty: false, gameDirty: false, engineMap: "", gameMap: "" });
  const [rawEngine, setRawEngine] = useState("");
  const [rawGame, setRawGame] = useState("");
  const [rawEngineOriginal, setRawEngineOriginal] = useState("");
  const [rawGameOriginal, setRawGameOriginal] = useState("");
  const [liveMemory, setLiveMemory] = useState<LiveMapMemoryRow[]>([]);
  const [memoryError, setMemoryError] = useState("");
  const [memoryBalancer, setMemoryBalancer] = useState<MemoryBalancerState | null>(null);
  const [memoryBalancerSaving, setMemoryBalancerSaving] = useState(false);
  const [memorySwap, setMemorySwap] = useState<MemorySwapState | null>(null);
  const [memorySwapSaving, setMemorySwapSaving] = useState(false);
  const [memorySwapMode, setMemorySwapMode] = useState<"low" | "automatic" | "custom">("automatic");
  const [memorySwapAllowance, setMemorySwapAllowance] = useState("2");
  const [memorySwapPool, setMemorySwapPool] = useState("4");
  const [memorySwapSwappiness, setMemorySwapSwappiness] = useState("10");
  const [memorySwapResult, setMemorySwapResult] = useState<HomeTaskResult | null>(null);
  const [runtimeSettings, setRuntimeSettings] = useState<MapRuntimeSettings | null>(null);
  const [startupParallelism, setStartupParallelism] = useState("1");
  const [hostMemoryProtection, setHostMemoryProtection] = useState(true);
  const [hostMemoryReserveMode, setHostMemoryReserveMode] = useState<"automatic" | "custom">("automatic");
  const [hostMemoryReserve, setHostMemoryReserve] = useState("4");
  const [runtimeSettingsSaving, setRuntimeSettingsSaving] = useState(false);
  const [runtimeSettingsResult, setRuntimeSettingsResult] = useState<HomeTaskResult | null>(null);
  const [combatStateByMap, setCombatStateByMap] = useState<Record<string, MapCombatStateResult>>({});
  const [sietchesText, setSietchesText] = useState("");
  const [sietchDimensionsText, setSietchDimensionsText] = useState("");
  const [sietchDimensionIdsText, setSietchDimensionIdsText] = useState("");
  const [activeSietches, setActiveSietches] = useState("1");
  const [deepDesertLayoutDraft, setDeepDesertLayoutDraft] = useState("1");
  const [singleRoleDraft, setSingleRoleDraft] = useState<"pve" | "pvp" | null>(null);
  const [deepDesertThirdRoleDraft, setDeepDesertThirdRoleDraft] = useState<"pve" | "pvp">("pve");
  const [sietchDrafts, setSietchDrafts] = useState<Record<string, { displayName: string; password: string }>>({});
  const [sietchPasswordTouched, setSietchPasswordTouched] = useState<Record<string, boolean>>({});
  const [selectedMapName, setSelectedMapName] = useState("");
  // The row or card the open editor grows out of.
  const [editOrigin, setEditOrigin] = useState<HTMLElement | null>(null);
  const [selectedPartitionId, setSelectedPartitionId] = useState("");
  const [mapSort, setMapSort] = useState<MapSortState>({ column: null, direction: "asc" });
  const [engineMapName, setEngineMapName] = useState("__global__");
  const [enginePartitionId, setEnginePartitionId] = useState("");
  // UserEngine, UserGame, Custom Settings and Spice Field settings share one
  // "Applies To" target, Global until another one is picked.
  const [userGameMapName, setUserGameMapName] = useState("__global__");
  const [userGamePartitionId, setUserGamePartitionId] = useState("");
  const [modifierTopic, setModifierTopic] = useState<ModifierTopicId | "all">("resources");
  const [modifierQuickFilter, setModifierQuickFilter] = useState<"all" | "changed" | "client">("all");
  const [modifierFilter, setModifierFilter] = useState("");
  const [modifierViewMode, setModifierViewMode] = useState<"grid" | "list">("grid");
  const [activeSpicefields, setActiveSpicefields] = useState<ActiveSpicefieldRow[]>([]);
  const [spicefieldsLoaded, setSpicefieldsLoaded] = useState(false);
  const [spicefieldResult, setSpicefieldResult] = useState<HomeTaskResult | null>(null);
  const [spicefieldFilter, setSpicefieldFilter] = useState("");
  const [choamOverview, setChoamOverview] = useState<ChoamTerminalOverview | null>(null);
  const [choamSavingKey, setChoamSavingKey] = useState("");
  const [choamResult, setChoamResult] = useState<HomeTaskResult | null>(null);
  const [modifierSettingsLoaded, setModifierSettingsLoaded] = useState(false);
  const [modifierSettingsFailed, setModifierSettingsFailed] = useState(false);
  const [modifierValuesFailed, setModifierValuesFailed] = useState(false);
  const [spicefieldsFailed, setSpicefieldsFailed] = useState(false);
  const [choamFailed, setChoamFailed] = useState(false);
  const [deferredRestartPending, setDeferredRestartPending] = useState<{ pending: boolean; since?: string; label?: string }>({ pending: false });
  const [clientIniCounts, setClientIniCounts] = useState<{ engine: number | null; game: number | null }>({ engine: null, game: null });
  const [startupSettingsOpen, setStartupSettingsOpen] = useState(false);
  const [memory, setMemory] = useState("8");
  const { state: mapIdle, applySavedDelay } = useMapIdleState(true);
  // The page's own dialogs, and which part of an open map shows.
  const [tool, setTool] = useState<null | "modifiers" | "spicefields" | "choam" | "files">(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [mapSection, setMapSection] = useState<MapSection>("overview");
  const floating = useFloatingFrame();
  const [mapState, setMapState] = useState<"all" | "running" | "sleeping">("all");
  const [openGroup, setOpenGroup] = useState<{ key: MapGroupKey; origin: HTMLElement | null } | null>(null);
  const mapMenu = useContextMenu();
  const settingsTab = tool === "spicefields" || tool === "choam" ? tool : "modifiers";
  const modifiersOpen = modifierSettingsLoaded && (Boolean(tool && tool !== "files") || Boolean(selectedMapName && mapSection === "modifiers"));
  const [idleDelayDraft, setIdleDelayDraft] = useState<{ map: string; value: string } | null>(null);
  const [mapModeFilter, setMapModeFilter] = useState<MapModeFilter>("all");
  const [mapQuery, setMapQuery] = useState("");
  const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);
  const [onlinePlayers, setOnlinePlayers] = useState<{ map: string; partitionId: string; name: string }[] | null>(null);
  const [restartHistory, setRestartHistory] = useState<RestartHistoryResponse | null>(null);
  // Unsaved run-mode picks from the overview, saved together from the changes bar.
  const [mapModeDrafts, setMapModeDrafts] = useState<Record<string, MapModeValue>>(readMapModeDrafts);
  // Kept for this browser tab, so leaving the Maps page or reloading does not
  // silently drop unsaved picks.
  useEffect(() => {
    try {
      if (Object.keys(mapModeDrafts).length) window.sessionStorage.setItem(MAP_MODE_DRAFTS_KEY, JSON.stringify(mapModeDrafts));
      else window.sessionStorage.removeItem(MAP_MODE_DRAFTS_KEY);
    } catch { /* storage blocked: picks stay in memory only */ }
  }, [mapModeDrafts]);
  const worldFieldId = useId();
  const [editedPolarWorldCounts, setPolarWorldDraft] = useState<{ alwaysOn: string; maximum: string } | null>(null);
  const [polarCombatDraft, setPolarCombatDraft] = useState<Record<number, "pve" | "pvp">>({});
  const [loading, setLoading] = useState(false);
  const [mapsLoaded, setMapsLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [mapsResult, setMapsResult] = useState<HomeTaskResult | null>(() => loadPersistedMapsResult());
  const [mapsResultScope, setMapsResultScope] = useState<MapsResultScope>(() => loadPersistedMapsResultScope());
  const [mapsResultTarget, setMapsResultTarget] = useState(() => loadPersistedMapsTask()?.resultTarget || "");
  const [mapsTaskQueueStates, setMapsTaskQueueStates] = useState<Record<string, MapsTaskQueueState>>({});
  const pendingQueues = usePendingQueues();
  // Every queue that a map-down window flushes, for one partition or for every
  // partition of one world_partition map. Kept as callbacks so each restart
  // control reads the same complete set of counts.
  const queueCountsForPartition = useCallback((partitionId: number): QueueCounts => ({
    fuel: pendingRefillCountForPartition(pendingQueues.fuel.pending, partitionId),
    water: pendingRefillCountForPartition(pendingQueues.water.pending, partitionId),
    deletes: pendingRefillCountForPartition(pendingQueues.deletes.pending, partitionId),
    vehicleDeletes: vehicleDeleteCountForPartition(pendingQueues.vehicleDeletes.pending, partitionId),
    permissions: childAccessPieceCountForPartition(pendingQueues.permissions.pending, partitionId)
  }), [pendingQueues.fuel.pending, pendingQueues.water.pending, pendingQueues.deletes.pending, pendingQueues.vehicleDeletes.pending, pendingQueues.permissions.pending]);
  const queueCountsForMap = useCallback((partitionMap: string): QueueCounts => ({
    fuel: pendingRefillCountForMap(pendingQueues.fuel.pending, partitionMap),
    water: pendingRefillCountForMap(pendingQueues.water.pending, partitionMap),
    deletes: pendingRefillCountForMap(pendingQueues.deletes.pending, partitionMap),
    vehicleDeletes: vehicleDeleteCountForMap(pendingQueues.vehicleDeletes.pending, partitionMap),
    permissions: childAccessPieceCountForMap(pendingQueues.permissions.pending, partitionMap)
  }), [pendingQueues.fuel.pending, pendingQueues.water.pending, pendingQueues.deletes.pending, pendingQueues.vehicleDeletes.pending, pendingQueues.permissions.pending]);
  const mapsLoadRef = useRef<Promise<void> | null>(null);
  const mapsRuntimeRefreshRef = useRef<Promise<void> | null>(null);
  const mapsDisplayedTerminalTaskRef = useRef<Set<string>>(new Set());
  const mapsTaskQueueRef = useRef<Promise<void>>(Promise.resolve());
  const mapsQueuedTargetsRef = useRef<Set<string>>(new Set());
  const mapsAnonymousTaskIdRef = useRef(0);
  const liveMemoryCacheRef = useRef<Map<string, CachedLiveMemoryRow>>(new globalThis.Map());
  async function run(action: () => Promise<unknown>) {
    onError("");
    try { await action(); } catch (error) { onError(error instanceof Error ? error.message : String(error)); }
  }
  function applyOptimisticMemoryUpdates(updates: Array<{ map: string; partitionId?: string; memory: string }> = []) {
    if (!updates.length) return;
    setMemoryText((current) => updateMemoryStatusText(current, updates));
  }
  async function enqueueMapsTask(resultTarget: string, title: string, kind: MapsTaskKind, action: () => Promise<void>) {
    const trackedTarget = resultTarget.trim();
    if (trackedTarget && mapsQueuedTargetsRef.current.has(trackedTarget)) return;
    const queueId = trackedTarget || `task:${++mapsAnonymousTaskIdRef.current}`;
    mapsQueuedTargetsRef.current.add(queueId);
    if (trackedTarget) {
      setMapsTaskQueueStates((current) => ({ ...current, [trackedTarget]: { phase: "queued", title, kind } }));
    }
    const queuedTask = mapsTaskQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (trackedTarget) {
          setMapsTaskQueueStates((current) => ({ ...current, [trackedTarget]: { phase: "running", title, kind } }));
        }
        try {
          await action();
        } finally {
          mapsQueuedTargetsRef.current.delete(queueId);
          if (trackedTarget) {
            setMapsTaskQueueStates((current) => {
              const next = { ...current };
              delete next[trackedTarget];
              return next;
            });
          }
        }
      });
    mapsTaskQueueRef.current = queuedTask.then(() => undefined, () => undefined);
    await queuedTask;
  }
  async function runTaskAndRefresh(action: () => Promise<{ task?: Task; queued?: boolean }>, runningTitle = "Applying Map Changes", successTitle = "Map Changes Applied", options: MapsTaskOptions = {}) {
    await enqueueMapsTask(options.resultTarget || "", runningTitle, options.taskKind || "other", () => runTaskAndRefreshNow(action, runningTitle, successTitle, options));
  }
  async function runTaskAndRefreshNow(action: () => Promise<{ task?: Task; queued?: boolean }>, runningTitle: string, successTitle: string, options: MapsTaskOptions) {
    const resultScope = options.resultScope || "maps";
    const resultTarget = options.resultTarget || "";
    const context = { runningTitle, successTitle, resultScope, resultTarget, startupTargets: options.startupTargets };
    // Taken before the task runs: a target picked while it runs has loaded
    // its own values already, and the refresh below must not replace them.
    const modifierSeqAtStart = modifierTargetSeqRef.current;
    const started: HomeTaskResult = { status: "running", title: runningTitle };
    setMapsResultScope(resultScope);
    setMapsResultTarget(resultTarget);
    setMapsResult(started);
    persistMapsTask({ ...context, result: started });
    let response: { task?: Task; queued?: boolean };
    try {
      response = await action();
    } catch (error) {
      const failed: HomeTaskResult = { status: "failed", title: "Map Change Failed", details: error instanceof Error ? error.message : String(error) };
      setMapsResult(failed);
      persistMapsTask(null);
      throw error;
    }
    if (!response.task) {
      // Gated by the restart queue: this save-and-restart was captured into a
      // countdown, so the change applies when it fires. Manage it under
      // Admin Tools -> Restart Queue.
      setMapsResultScope(resultScope);
      setMapsResultTarget(resultTarget);
      setMapsResult({ status: "succeeded", title: successTitle, message: "Restart queued. These changes apply when the countdown completes — manage it under Admin Tools → Restart Queue." });
      persistMapsTask(null);
      await loadMaps();
      return;
    }
    persistMapsTask({ ...context, taskId: response.task.id, result: started });
    let restartAccepted = false;
    const final = await waitForTaskWithUpdates(response.task, (task) => {
      if (!restartAccepted && options.restartAcceptedMessage && isSettingsRestartHandoffTask(task)) {
        restartAccepted = true;
        options.onRestartAccepted?.();
      }
      const details = taskTechnicalDetails(task);
      const nextProgress: HomeTaskResult = {
        status: "running",
        title: runningTitle,
        details: details || task.progressMessage || task.currentStep
      };
      setMapsResultScope(resultScope);
      setMapsResultTarget(resultTarget);
      setMapsResult(nextProgress);
      persistMapsTask({ ...context, taskId: task.id, result: nextProgress });
    });
    const next: HomeTaskResult = final.status === "succeeded"
      ? { status: "succeeded", title: successTitle, message: restartAccepted ? options.restartAcceptedMessage : undefined, details: restartAccepted ? undefined : taskTechnicalDetails(final), warnings: final.warnings }
      : { status: "failed", title: "Map Change Failed", details: taskTechnicalDetails(final) || final.errorMessage || final.progressMessage };
    mapsDisplayedTerminalTaskRef.current.add(final.id);
    if (next.status === "succeeded") applyOptimisticMemoryUpdates(options.memoryUpdates);
    const result = mapStartupResult(next, runningTitle, options.startupTargets);
    setMapsResultScope(resultScope);
    setMapsResultTarget(resultTarget);
    setMapsResult(result);
    persistMapsTask(result.startupTargets?.length ? { ...context, result } : null);
    await loadMaps();
    if (next.status === "succeeded") applyOptimisticMemoryUpdates(options.memoryUpdates);
    // Refresh the modifier values a task may have changed, for the target
    // the task ran under and only for sources without unsaved edits: the save
    // functions reload their own source, and other drafts must survive. Both
    // are read from the latest render (modifierReloadStateRef), not from the
    // render that queued the task, and edits made while the refresh is in
    // flight still win over its response.
    const isCurrent = () => modifierSeqAtStart === modifierTargetSeqRef.current;
    if (!isCurrent()) return;
    const latest = modifierReloadStateRef.current;
    if (!latest.engineDirty) await loadSelectedEngineSettings(latest.engineMap, latest.enginePartitionId, () => isCurrent() && !modifierReloadStateRef.current.engineDirty);
    if (!latest.gameDirty && latest.gameMap) await loadSelectedSettings(latest.gameMap, latest.gamePartitionId, () => isCurrent() && !modifierReloadStateRef.current.gameDirty);
  }
  async function runTaskSequenceAndRefresh(actions: MapsTaskAction[], runningTitle = "Applying Map Changes", successTitle = "Map Changes Applied", options: MapsTaskSequenceOptions = {}) {
    if (!actions.length) return;
    await enqueueMapsTask(options.resultTarget || "", runningTitle, options.taskKind || "other", () => runTaskSequenceAndRefreshNow(actions, runningTitle, successTitle, options));
  }
  async function runTaskSequenceAndRefreshNow(actions: MapsTaskAction[], runningTitle: string, successTitle: string, options: MapsTaskSequenceOptions) {
    const resultScope = options.resultScope || "maps";
    const resultTarget = options.resultTarget || "";
    const context = { runningTitle, successTitle, resultScope, resultTarget, startupTargets: options.startupTargets };
    setMapsResultScope(resultScope);
    setMapsResultTarget(resultTarget);
    const collectedWarnings: string[] = [];
    let final: Task | null = null;
    for (const [index, action] of actions.entries()) {
      const progress: HomeTaskResult = {
        status: "running",
        title: runningTitle,
        message: `Step ${index + 1} of ${actions.length}: ${action.label}`
      };
      setMapsResult(progress);
      let response: MapsTaskResponse;
      try {
        response = await action.run();
      } catch (error) {
        setMapsResult({ status: "failed", title: "Map Change Failed", details: error instanceof Error ? error.message : String(error) });
        persistMapsTask(null);
        throw error;
      }
      if (!response.task) {
        setMapsResult({ status: "succeeded", title: successTitle, message: "Restart queued. The remaining changes apply when the countdown completes — manage it under Admin Tools → Restart Queue.", warnings: collectedWarnings });
        persistMapsTask(null);
        await loadMaps();
        return;
      }
      persistMapsTask({ ...context, taskId: response.task.id, result: progress });
      final = await waitForTaskWithUpdates(response.task, (task) => {
        const details = taskTechnicalDetails(task) || task.progressMessage || task.currentStep;
        const nextProgress = { ...progress, details };
        setMapsResult(nextProgress);
        persistMapsTask({ ...context, taskId: task.id, result: nextProgress });
      });
      if (final.status === "succeeded" && response.invalidatesInstanceNamesOnSuccess) invalidateInstanceNames();
      if (final.warnings?.length) collectedWarnings.push(...final.warnings);
      if (final.status !== "succeeded") break;
    }
    const succeeded = final?.status === "succeeded";
    const next: HomeTaskResult = final?.status === "succeeded"
      ? { status: "succeeded", title: successTitle, message: options.saveAcceptedMessage, details: options.saveAcceptedMessage ? undefined : taskTechnicalDetails(final), warnings: collectedWarnings }
      : { status: "failed", title: "Map Change Failed", details: final ? taskTechnicalDetails(final) || final.errorMessage || final.progressMessage : "No task result." };
    if (final?.id) mapsDisplayedTerminalTaskRef.current.add(final.id);
    const result = mapStartupResult(next, runningTitle, options.startupTargets);
    setMapsResult(result);
    persistMapsTask(result.startupTargets?.length ? { ...context, result } : null);
    if (succeeded) applyOptimisticMemoryUpdates(options.memoryUpdates);
    await loadMaps();
    if (succeeded) applyOptimisticMemoryUpdates(options.memoryUpdates);
    await loadSietches({ writtenPartitionIds: succeeded ? options.writtenPartitionIds || [] : [] });
    await options.onSettled?.(succeeded);
  }
  // Online players by map and partition, for the player counts in the table.
  async function loadOnlinePlayers() {
    const result = await playersApi.online();
    setOnlinePlayers((result.rows || []).map((row) => ({
      map: String(row.partitionMap || "").trim(),
      partitionId: String(row.partition_id ?? "").trim(),
      name: String(row.character_name ?? row.name ?? "").trim()
    })).filter((row) => row.map || row.partitionId));
  }
  async function loadMaps() {
    if (mapsLoadRef.current) return mapsLoadRef.current;
    // Behind the in-flight check, so overlapping loads fetch the player list once.
    void loadOnlinePlayers().catch(() => setOnlinePlayers(null));
    setLoading(true);
    setLoadError("");
    mapsLoadRef.current = (async () => {
      const [status, memoryStatus] = await Promise.allSettled([
        withTimeout(mapsApi.status(), 60000, "Loading maps timed out."),
        withTimeout(mapsApi.memory(), 60000, "Loading map memory timed out.")
      ]);
      if (status.status !== "fulfilled" && memoryStatus.status !== "fulfilled") {
        const reason = status.status === "rejected" ? status.reason : memoryStatus.reason;
        const message = reason instanceof Error ? reason.message : String(reason);
        setLoadError(message || "Map status unavailable.");
        throw new Error(message);
      }
      setMapsText(status.status === "fulfilled" ? String(status.value.maps?.stdout || "") : "");
      setServersText(status.status === "fulfilled" ? String(status.value.services?.stdout || "") : "");
      setReadinessText(status.status === "fulfilled" ? String(status.value.readiness?.stdout || "") : "");
      setMemoryText(memoryStatus.status === "fulfilled" ? memoryStatus.value.stdout : "");
      if (status.status !== "fulfilled" || memoryStatus.status !== "fulfilled") {
        const failed = status.status === "rejected" ? status.reason : memoryStatus.status === "rejected" ? memoryStatus.reason : "";
        setLoadError(failed instanceof Error ? failed.message : String(failed));
      }
    })().finally(() => {
      mapsLoadRef.current = null;
      setMapsLoaded(true);
      setLoading(false);
    });
    return mapsLoadRef.current;
  }
  async function refreshMapRuntime() {
    if (mapsRuntimeRefreshRef.current) return mapsRuntimeRefreshRef.current;
    mapsRuntimeRefreshRef.current = (async () => {
      const [status, memoryStatus] = await Promise.allSettled([
        withTimeout(mapsApi.status(), 60000, "Refreshing map status timed out.").then((status) => {
          setMapsText(String(status.maps?.stdout || ""));
          setServersText(String(status.services?.stdout || ""));
          setReadinessText(String(status.readiness?.stdout || ""));
          return status;
        }),
        withTimeout(mapsApi.memory(), 60000, "Refreshing map memory timed out.").then((memoryStatus) => {
          setMemoryText(memoryStatus.stdout);
          return memoryStatus;
        })
      ]);
      if (status.status === "fulfilled" || memoryStatus.status === "fulfilled") {
        setLoadError("");
      }
    })().finally(() => {
      mapsRuntimeRefreshRef.current = null;
    });
    return mapsRuntimeRefreshRef.current;
  }
  async function loadSchema() {
    const next = await mapsApi.userSettingsSchema();
    setSchema(next);
  }
  function applyUserEngineValues(stdout: string, draftAtSave?: Record<string, string>) {
    const parsed = parseUserSettingsMap(stdout || "");
    setEngineValues(parsed);
    setEngineDraft((current) => keepEditsMadeDuringSave(parsed, current, draftAtSave));
  }
  async function loadUserEngineValues() {
    const values = await mapsApi.userEngine();
    applyUserEngineValues(values.stdout || "");
    setEngineValuesTargetKey(settingsTargetKey("__global__", ""));
  }
  // The raw Advanced editor's UserEngine.ini text only. The form's values
  // follow the "Applies To" target (loadSelectedEngineSettings).
  async function loadUserEngine() {
    const raw = await mapsApi.rawUserSettings("engine");
    setRawEngine(raw.content || "");
    setRawEngineOriginal(raw.content || "");
  }
  async function loadServerRegion() {
    try {
      const state = await setupApi.state();
      setServerRegion(String(state.serverConfig?.SERVER_REGION || ""));
    } catch {
      // Match Region is a convenience on top of the Cycle Start Hour field --
      // if the deployment region can't be read, the field just stays manual.
      setServerRegion("");
    }
  }
  /** Reports a failed value source, unless the operator has already moved on to another target. */
  const modifierReport = (isCurrent: () => boolean) => (error: unknown) => {
    if (!isCurrent()) return;
    setModifierValuesFailed(true);
    onError(error instanceof Error ? error.message : String(error));
  };
  async function loadInitialModifierSettings() {
    // The raw Advanced editor is loaded only when it is opened. Making it part
    // of this gate would add another command before the normal modifier cards
    // can be used.
    // Global UserGame and Custom Settings values load alongside but do not hold
    // the editor back: a failure there is reported, and the other sources stay
    // usable.
    setModifierSettingsFailed(false);
    setModifierValuesFailed(false);
    const seq = modifierTargetSeqRef.current;
    const isCurrent = () => seq === modifierTargetSeqRef.current;
    const report = modifierReport(isCurrent);
    const globalValueLoads = [loadSelectedSettings("__global__", undefined, isCurrent), loadSelectedServerCustomSettings("__global__", undefined, isCurrent)].map((load) => load.catch(report));
    try {
      await Promise.all([loadSchema(), loadUserEngineValues(), loadServerRegion(), loadSpiceFieldSettings()]);
    } catch (error) {
      setModifierSettingsFailed(true);
      throw error;
    }
    setModifierSettingsLoaded(true);
    await Promise.all(globalValueLoads);
  }
  // isCurrent: false once another "Applies To" target has been picked since
  // this request started, so a late response cannot overwrite the newer
  // target's values.
  // draftAtSave: given by a save's reload, so edits made while it ran survive.
  async function loadSelectedEngineSettings(mapName: string, partitionId?: string, isCurrent: () => boolean = () => true, draftAtSave?: Record<string, string>) {
    if (mapName === "__global__") {
      const [values, raw] = await Promise.all([mapsApi.userEngine(), mapsApi.rawUserSettings("engine")]);
      if (!isCurrent()) return;
      applyUserEngineValues(values.stdout || "", draftAtSave);
      setEngineValuesTargetKey(settingsTargetKey("__global__", ""));
      setRawEngine(raw.content || "");
      setRawEngineOriginal(raw.content || "");
      return;
    }
    const scope = partitionId ? "partitionEngine" : "mapEngine";
    const values = await mapsApi.userSettingsValues(scope, mapName, partitionId);
    if (!isCurrent()) return;
    const parsed = parseUserSettingsMap(values.stdout || "");
    setEngineValues(parsed);
    setEngineDraft((current) => keepEditsMadeDuringSave(parsed, current, draftAtSave));
    setEngineValuesTargetKey(settingsTargetKey(mapName, partitionId || ""));
  }
  async function loadSelectedSettings(mapName: string, partitionId?: string, isCurrent: () => boolean = () => true, draftAtSave?: Record<string, string>) {
    const [values, raw] = await Promise.all([mapsApi.userGame(mapName, partitionId), mapsApi.rawUserSettings("game", mapName, partitionId)]);
    if (!isCurrent()) return;
    const parsed = parseUserSettingsMap(values.stdout || "");
    setGameValues(parsed);
    setGameDraft((current) => keepEditsMadeDuringSave(parsed, current, draftAtSave));
    // userGameName/effectiveUserGamePartitionId flip synchronously on target
    // selection, one render before this resolves -- this key lets derived
    // state tell "gameValues is still the previous (or empty) target's" apart
    // from "gameValues genuinely belongs to what's selected now", which
    // matters for anything (like Match Region's auto-migration) that must
    // never act on a stale or not-yet-loaded value.
    setGameValuesTargetKey(settingsTargetKey(mapName, partitionId || ""));
    setRawGame(raw.content || "");
    setRawGameOriginal(raw.content || "");
  }
  async function loadSelectedServerCustomSettings(mapName: string, partitionId?: string, isCurrent: () => boolean = () => true, draftAtSave?: Record<string, string>) {
    const scope = mapName === "__global__" ? "serverCustomGlobal" : partitionId ? "serverCustomPartition" : "serverCustomMap";
    const values = await mapsApi.userSettingsValues(scope, mapName === "__global__" ? "Survival_1" : mapName, partitionId);
    if (!isCurrent()) return;
    const parsed = parseUserSettingsMap(values.stdout || "");
    setServerCustomValues(parsed);
    setServerCustomDraft((current) => keepEditsMadeDuringSave(parsed, current, draftAtSave));
    setServerCustomValuesTargetKey(settingsTargetKey(mapName, mapName === "__global__" ? "" : partitionId || ""));
  }
  // Spice Field settings are UserGame.ini fields (MAP_FIELDS, category "Spice
  // Fields"), shown under "Resources, Spice & Loot" in the Modifiers editor.
  // They follow the shared "Applies To" target (see selectModifierTarget):
  // Global, or that target's own map/partition scope once one is picked.
  async function loadSpiceFieldSettings(mapName?: string, partitionId?: string, draftAtSave?: Record<string, string>) {
    const target = mapName || "__global__";
    const seq = ++spiceFieldRequestSeqRef.current;
    const values = await mapsApi.userGame(target, target === "__global__" ? undefined : partitionId);
    // A newer loadSpiceFieldSettings call has been issued since this one
    // started -- applying this response now would overwrite that newer
    // request's (possibly already-applied) result with stale data. Drop it.
    if (seq !== spiceFieldRequestSeqRef.current) return;
    const parsed = parseUserSettingsMap(values.stdout || "");
    setSpiceFieldValues(parsed);
    setSpiceFieldDraft((current) => keepEditsMadeDuringSave(parsed, current, draftAtSave));
    // Same staleness guard as loadSelectedSettings' gameValuesTargetKey: an
    // in-flight fetch for a target the operator has since navigated away from
    // must not be trusted just because it happened to resolve. Comparing this
    // key against the *current* userGameTargetKey (not "the last request
    // issued") means an out-of-order resolution is correctly treated as not
    // ready even if it overwrites spiceFieldValues with another target's data.
    setSpiceFieldValuesTargetKey(settingsTargetKey(target, target === "__global__" ? "" : (partitionId || "")));
  }
  // Three draft policies, deliberately distinct:
  //   preserveDrafts      -- background polling; whatever is on screen wins.
  //   writtenPartitionIds -- after a save; only the partitions actually written
  //                          take the server's values, everything else stays
  //                          pending (see reconcileSietchDrafts).
  //   neither             -- full reset, for a mount or an explicit refresh
  //                          where there is nothing pending to protect.
  async function loadSietches(options: { preserveDrafts?: boolean; writtenPartitionIds?: string[] } = {}) {
    const [list, dimensions, ids] = await Promise.all([mapsApi.sietches(), mapsApi.sietchDimensions("Survival_1"), mapsApi.sietchDimensions("Survival_1", true)]);
    // A non-zero exit still answers 200 with empty stdout, so a failed command
    // is only visible in exitCode. Discard its output rather than parsing
    // whatever it managed to print.
    const dimensionsText = dimensions.exitCode ? "" : (dimensions.stdout || "");
    const idsText = ids.exitCode ? "" : (ids.stdout || "");
    setSietchesText(list.stdout || "");
    setSietchDimensionsText(dimensionsText);
    setSietchDimensionIdsText(idsText);
    const rows = parseSietchRows(dimensionsText || list.stdout || "", idsText);
    const drafts = Object.fromEntries(rows.map((row) => [row.partitionId, { displayName: row.displayName, password: row.password }]));
    if (rows.length) {
      if (!options.preserveDrafts) {
        setActiveSietches(String(rows.filter((row) => row.active).length || rows.length));
      }
      if (options.preserveDrafts) {
        setSietchDrafts((current) => ({ ...drafts, ...current }));
      } else if (options.writtenPartitionIds) {
        // Functional updates on purpose: a save is long enough for the operator
        // to type into another row while it runs, and the closure this ran from
        // would not see that edit.
        const written = options.writtenPartitionIds;
        setSietchDrafts((current) => reconcileSietchDrafts(rows, current, written));
        setSietchPasswordTouched((current) => reconcileSietchPasswordTouched(current, written));
      } else {
        setSietchDrafts(drafts);
        setSietchPasswordTouched({});
      }
    }
  }
  async function loadCombatState(map: string) {
    // Combat state (PvP/PvE/MIXED/CONFLICT/UNKNOWN) is resolved server-side
    // from the effective UserGame.ini configuration — never inferred here
    // from dimension index, database labels, or display names. See
    // console/api/src/services/mapCombatState.js for the resolver.
    try {
      const result = await mapsApi.combatState(map);
      setCombatStateByMap((current) => ({ ...current, [map]: result }));
    } catch {
      // Combat state is supplementary metadata for this panel; a failure
      // to resolve it must not block or error the rest of the Maps tab.
      // Partition rows simply render without a combat-state badge.
    }
  }
  async function loadLiveMemory() {
    const result = await mapsApi.liveMemory();
    const now = Date.now();
    const cache = new globalThis.Map(liveMemoryCacheRef.current);
    for (const row of result.rows || []) {
      if (!row.container) continue;
      cache.set(row.container, { row, sampledAt: now });
    }
    for (const [container, cached] of cache.entries()) {
      if (now - cached.sampledAt > LIVE_MEMORY_STALE_GRACE_MS) cache.delete(container);
    }
    liveMemoryCacheRef.current = cache;
    setLiveMemory(Array.from(cache.values()).map((cached) => cached.row));
    setMemoryError(result.error || "");
  }
  async function loadMemoryBalancer() {
    setMemoryBalancer(await mapsApi.memoryBalancer());
  }
  async function loadMemorySwap(preserveDraft = false) {
    const status = await mapsApi.memorySwap();
    setMemorySwap(status);
    if (!preserveDraft) {
      const usesStandardSwappiness = status.configuredSwappiness === 10;
      const usesRecommendedPool = status.poolGiB === status.recommendedPoolGiB;
      const mode = usesStandardSwappiness && usesRecommendedPool && status.perServerGiB === 1
        ? "low"
        : usesStandardSwappiness && usesRecommendedPool && status.perServerGiB === 2
          ? "automatic"
          : "custom";
      setMemorySwapMode(mode);
      setMemorySwapAllowance(String(status.perServerGiB || 2));
      setMemorySwapPool(String(status.poolGiB || status.recommendedPoolGiB || 1));
      setMemorySwapSwappiness(String(status.configuredSwappiness ?? 10));
    }
  }
  async function loadRuntimeSettings() {
    const settings = await mapsApi.runtimeSettings();
    setRuntimeSettings(settings);
    setStartupParallelism(String(settings.alwaysOnStartupParallelism));
    setHostMemoryProtection(settings.hostMemoryProtectionEnabled);
    setHostMemoryReserveMode(settings.hostMemoryReserveConfigured ? "custom" : "automatic");
    setHostMemoryReserve(String(settings.hostMemoryReserveGiB));
  }
  async function loadSpicefields() {
    const result = await mapsApi.spicefields().catch((error) => {
      setSpicefieldsFailed(true);
      throw error;
    });
    setSpicefieldsFailed(false);
    setActiveSpicefields(result.activeFields || []);
    setSpicefieldsLoaded(true);
    setSpicefieldResult(result.reason ? { status: "failed", title: "Spice Fields Unavailable", message: result.reason } : null);
  }
  async function loadChoamTerminals() {
    const overview = await mapsApi.choamTerminals().catch((error) => {
      setChoamFailed(true);
      throw error;
    });
    setChoamFailed(false);
    setChoamOverview(overview);
    if (!overview.supported) setChoamResult({ status: "failed", title: "CHOAM Terminals Unavailable", message: overview.reason || "This database schema does not support CHOAM terminal placement." });
  }
  async function installChoamCenter(center: ChoamTradeCenter, instance?: ChoamSietch) {
    const sietchCount = center.instanceCount ?? (choamOverview?.sietches.length || 0);
    if (!(await confirmAction(`Install a CHOAM Exchange terminal at ${center.name}?`, {
      title: `Install at ${center.name}`,
      confirmLabel: "Install Terminals",
      details: [["Installation Scope", instance ? instance.label : `All ${sietchCount} active Sietches`], ["Reload Required", "Restart Map"]].map(([label, value]) => ({ label, value }))
    }))) return;
    setChoamSavingKey(center.key);
    setChoamResult({ status: "running", title: `Installing ${center.name} Terminals...` });
    try {
      const result = await mapsApi.installChoamTerminals(center.key, instance?.dimension_index);
      await loadChoamTerminals();
      const created = result.created.length;
      setChoamResult({
        status: "succeeded",
        title: created ? "CHOAM Terminals Installed" : "CHOAM Terminals Already Installed",
        message: created ? `${created} terminal${created === 1 ? "" : "s"} added. Restart the map to load them in-game.` : "Every active sietch already has this trade-center terminal."
      });
    } catch (error) {
      setChoamResult({ status: "failed", title: "CHOAM Terminal Installation Failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setChoamSavingKey("");
    }
  }
  async function removeChoamCenter(center: ChoamTradeCenter, instance?: ChoamSietch) {
    const installed = choamOverview?.placements.filter((entry) => entry.trade_center_key === center.key && entry.actor_present
      && (!instance || Number(entry.dimension_index) === instance.dimension_index)).length || 0;
    if (!(await confirmAction(`Remove the console-managed CHOAM Exchange terminals from ${center.name}?`, {
      title: `Remove from ${center.name}`,
      confirmLabel: "Remove Terminals",
      danger: true,
      details: [
        ...(instance ? [["Installation Scope", instance.label]] : []),
        ["Tracked Terminals", String(installed)],
        ["Reload Required", "Restart Map"]
      ].map(([label, value]) => ({ label, value, tone: label === "Tracked Terminals" ? "danger" as const : undefined }))
    }))) return;
    setChoamSavingKey(center.key);
    setChoamResult({ status: "running", title: `Removing ${center.name} Terminals...` });
    try {
      const result = await mapsApi.removeChoamTerminals(center.key, instance?.dimension_index);
      await loadChoamTerminals();
      setChoamResult({ status: "succeeded", title: "CHOAM Terminals Removed", message: result.removed ? `${result.removed} terminal${result.removed === 1 ? "" : "s"} removed. Restart the map to unload them in-game.` : "No console-managed terminals were installed at this trade post." });
    } catch (error) {
      setChoamResult({ status: "failed", title: "CHOAM Terminal Removal Failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setChoamSavingKey("");
    }
  }
  async function saveChoamPosition(center: ChoamTradeCenter, position: { x: number; y: number; z: number; yaw: number }, playerId: string) {
    const installed = choamOverview?.placements.filter((entry) => entry.trade_center_key === center.key && entry.actor_present).length || 0;
    // Moving an installed terminal destroys and recreates its actors, so it is
    // confirmed like the other destructive actions on this panel.
    if (installed && !(await confirmAction(`Move the ${installed} installed ${center.name} terminal${installed === 1 ? "" : "s"} to the new position?`, {
      title: `Move ${center.name}`,
      confirmLabel: "Save And Move",
      warning: "The existing terminals are removed and reinstalled at the new position in a single step.",
      details: [["Tracked Terminals", String(installed)], ["Reload Required", "Restart Map"]].map(([label, value]) => ({ label, value }))
    }))) return;
    setChoamSavingKey(center.key);
    setChoamResult({ status: "running", title: `Saving ${center.name} Position...` });
    try {
      const result = await mapsApi.setChoamPosition({
        tradeCenterKey: center.key,
        x: position.x, y: position.y, z: position.z, yaw: position.yaw,
        sourcePlayerId: playerId || undefined,
        applyNow: installed > 0
      });
      await loadChoamTerminals();
      const message = result.moved
        ? `Position saved and ${result.moved.created} terminal${result.moved.created === 1 ? "" : "s"} moved. Restart the map for the change to appear in-game.`
        : result.reinstallRequired
          ? `Position saved for ${center.name}. Remove and reinstall its terminals for the new position to take effect.`
          : `Position saved for ${center.name}. It will be used the next time terminals are installed.`;
      setChoamResult({ status: "succeeded", title: "CHOAM Terminal Position Saved", message });
    } catch (error) {
      setChoamResult({ status: "failed", title: "CHOAM Terminal Position Save Failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setChoamSavingKey("");
    }
  }
  async function resetChoamPosition(center: ChoamTradeCenter) {
    if (!(await confirmAction(`Reset ${center.name} to its default position?`, {
      title: `Reset ${center.name}`,
      confirmLabel: "Reset Position",
      danger: true
    }))) return;
    setChoamSavingKey(center.key);
    setChoamResult({ status: "running", title: `Resetting ${center.name} Position...` });
    try {
      const result = await mapsApi.clearChoamPosition(center.key);
      await loadChoamTerminals();
      setChoamResult({
        status: "succeeded",
        title: "CHOAM Terminal Position Reset",
        message: result.reinstallRequired ? `${center.name} reset to its default position. Remove and reinstall its terminals for the change to take effect.` : `${center.name} reset to its default position.`
      });
    } catch (error) {
      setChoamResult({ status: "failed", title: "CHOAM Terminal Position Reset Failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setChoamSavingKey("");
    }
  }
  async function toggleMemoryBalancer() {
    setMemoryBalancerSaving(true);
    try {
      setMemoryBalancer(await mapsApi.setMemoryBalancer(!memoryBalancer?.enabled));
      await loadLiveMemory();
    } finally {
      setMemoryBalancerSaving(false);
    }
  }
  function selectedSwapValues() {
    const allowance = memorySwapMode === "low" ? 1 : memorySwapMode === "automatic" ? 2 : Number(memorySwapAllowance);
    const automaticPool = Math.max(0, Math.min(32, allowance * (memorySwap?.worldServerCount || 2) - (memorySwap?.existingSwapGiB || 0)));
    const pool = memorySwapMode === "custom" ? Number(memorySwapPool) : automaticPool;
    const swappiness = memorySwapMode === "custom" ? Number(memorySwapSwappiness) : 10;
    return { allowance, pool, swappiness };
  }
  async function saveMemorySwap(enabled: boolean) {
    const { allowance, pool, swappiness } = selectedSwapValues();
    if (enabled && (!Number.isInteger(allowance) || allowance < 1 || allowance > 16 || !Number.isInteger(pool) || pool < 0 || pool > 32 || !Number.isInteger(swappiness) || swappiness < 0 || swappiness > 100)) {
      setMemorySwapResult({ status: "failed", title: "Memory Swap Not Saved", message: "Use 1-16 GB per running map, a 0-32 GB managed swap file, and swappiness from 0-100." });
      return;
    }
    if (enabled && memorySwap && pool > memorySwap.safeAvailableDiskGiB) {
      setMemorySwapResult({ status: "failed", title: "Memory Swap Not Saved", message: `Only ${memorySwap.safeAvailableDiskGiB} GB is safely available after preserving the host disk reserve.` });
      return;
    }
    const existingSwapIsSufficient = enabled && pool === 0 && (memorySwap?.existingSwapGiB || 0) > 0;
    const enableMessage = existingSwapIsSufficient
      ? `Use the existing ${memorySwap?.existingSwapGiB || 0} GB of host swap with up to ${allowance} GB available to each running map and host swappiness ${swappiness}? No additional managed swap file will be created.`
      : `Enable ${pool} GB of managed swap with up to ${allowance} GB available to each running map and host swappiness ${swappiness}?`;
    const confirmed = await confirmAction(enabled ? enableMessage : "Disable custom swap limits and remove the Console-managed Memory Swap file? Existing host swap remains available through Docker's default behavior.", {
      title: enabled ? "Enable Memory Swap" : "Disable Memory Swap",
      confirmLabel: enabled ? "Enable Memory Swap" : "Disable Memory Swap",
      danger: !enabled,
      details: enabled ? [
        ...(existingSwapIsSufficient ? [{ label: "Existing Host Swap", value: `${memorySwap?.existingSwapGiB || 0} GB` }] : []),
        { label: "Additional Managed Swap", value: pool === 0 ? "Not needed (0 GB)" : `${pool} GB` },
        { label: "Per Running Map", value: `${allowance} GB` },
        { label: "Host Swappiness", value: String(swappiness) },
        { label: "Disk Safety Reserve", value: "At least 25 GB or 10%" }
      ] : undefined
    });
    if (!confirmed) return;
    setMemorySwapSaving(true);
    setMemorySwapResult({ status: "running", title: enabled ? "Enabling Memory Swap..." : "Disabling Memory Swap..." });
    try {
      const response = await mapsApi.setMemorySwap({ enabled, perServerGiB: allowance, poolGiB: pool, swappiness, confirmation: enabled ? "ENABLE MEMORY SWAP" : "DISABLE MEMORY SWAP" });
      const final = await waitForTaskWithUpdates(response.task, (current) => setMemorySwapResult({ status: "running", title: enabled ? "Enabling Memory Swap..." : "Disabling Memory Swap...", details: taskTechnicalDetails(current) }));
      if (final.status !== "succeeded") throw new Error(taskTechnicalDetails(final) || final.errorMessage || "Memory Swap operation failed.");
      await loadMemorySwap();
      await loadLiveMemory();
      setMemorySwapResult({ status: "succeeded", title: enabled ? "Memory Swap Enabled" : "Memory Swap Disabled", message: enabled ? "Running, newly started, and rebalanced game servers now preserve the configured emergency swap allowance." : "Custom swap limits were removed and Docker's default swap behavior was restored. Existing administrator-managed swap was not changed." });
    } catch (error) {
      setMemorySwapResult({ status: "failed", title: "Memory Swap Change Failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setMemorySwapSaving(false);
    }
  }
  async function saveRuntimeSettings() {
    const max = alwaysOnParallelismLimit(runtimeSettings, hostMemoryProtection, hostMemoryReserveMode, hostMemoryReserve);
    const value = Number(startupParallelism);
    if (!Number.isInteger(value) || value < 1 || value > max) {
      setRuntimeSettingsResult({ status: "failed", title: "Startup Setting Not Saved", message: `Use a whole number from 1 to ${max}.` });
      return;
    }
    const reserve = hostMemoryReserveMode === "automatic" ? null : Number(hostMemoryReserve);
    const maxReserve = Math.max(1, (runtimeSettings?.physicalMemoryGiB || 2) - 1);
    if (reserve !== null && (!Number.isInteger(reserve) || reserve < 1 || reserve > maxReserve)) {
      setRuntimeSettingsResult({ status: "failed", title: "Startup Setting Not Saved", message: `Use a physical RAM reserve from 1 to ${maxReserve} GB, or select Automatic.` });
      return;
    }
    const loweringProtection = runtimeSettings ? (
      runtimeSettings.hostMemoryProtectionEnabled && !hostMemoryProtection
      || hostMemoryProtection && reserve !== null && reserve < runtimeSettings.hostMemoryReserveGiB
    ) : false;
    if (loweringProtection && !(await confirmAction("Reduce Always-On host memory protection? This can allow more maps to start, but may make the host slow or unresponsive under memory pressure.", {
      title: "Reduce Host Memory Protection",
      confirmLabel: "Save Protection Settings",
      danger: true,
      details: [
        { label: "Protection", value: hostMemoryProtection ? "Enabled" : "Disabled", tone: hostMemoryProtection ? undefined : "danger" },
        { label: "Physical RAM Reserve", value: hostMemoryProtection ? (reserve === null ? `Automatic (${runtimeSettings?.automaticHostMemoryReserveGiB || 4} GB)` : `${reserve} GB`) : "Not enforced" },
        { label: "Dynamic Maps", value: "Not affected" }
      ]
    }))) return;
    setRuntimeSettingsSaving(true);
    setRuntimeSettingsResult(null);
    try {
      const next = await mapsApi.saveRuntimeSettings({
        alwaysOnStartupParallelism: value,
        hostMemoryProtectionEnabled: hostMemoryProtection,
        hostMemoryReserveGiB: reserve
      });
      setRuntimeSettings(next);
      setStartupParallelism(String(next.alwaysOnStartupParallelism));
      setHostMemoryProtection(next.hostMemoryProtectionEnabled);
      setHostMemoryReserveMode(next.hostMemoryReserveConfigured ? "custom" : "automatic");
      setHostMemoryReserve(String(next.hostMemoryReserveGiB));
      setRuntimeSettingsResult({ status: "succeeded", title: "Startup Settings Saved", message: "Applies to Always-On map startup only. Dynamic maps remain available on demand." });
    } catch (error) {
      setRuntimeSettingsResult({ status: "failed", title: "Startup Setting Failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setRuntimeSettingsSaving(false);
    }
  }
  useEffect(() => {
    run(loadMaps);
    // Settings have their own readiness path. Live map status can take much
    // longer (it probes maps, services, readiness, and memory), but none of
    // that is required to inspect or edit the global UserEngine settings.
    run(loadInitialModifierSettings);
    run(loadLiveMemory);
    run(loadMemoryBalancer);
    run(() => loadMemorySwap());
    run(loadRuntimeSettings);
    // Full reset is right here: this is the mount, so there is nothing pending.
    run(loadSietches);
    run(loadSpicefields);
    void loadCombatState("DeepDesert_1").catch(() => {});
    void loadCombatState("Survival_1").catch(() => {});
    void loadCombatState("PolarCap_1");
    void refreshDeferredRestartPending();
  }, []);
  // Last Restart in the map editors; reloaded when a map task changes state.
  useEffect(() => {
    let active = true;
    serverApi.restartHistory().then((result) => {
      if (active) setRestartHistory(result);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [mapsResult?.status]);
  useEffect(() => {
    const persisted = loadPersistedMapsTask();
    if (!persisted?.taskId || persisted.result?.status !== "running") return;
    let cancelled = false;
    const runningTitle = persisted.runningTitle || persisted.result.title || "Applying Map Changes";
    const successTitle = persisted.successTitle || "Map Changes Applied";
    const resultScope = persisted.resultScope || "maps";
    const resultTarget = persisted.resultTarget || "";
    (async () => {
      let current = (await setupApi.task(persisted.taskId || "")).task;
      while (!cancelled && !isTerminalTask(current.status)) {
        const details = taskTechnicalDetails(current);
        const nextProgress: HomeTaskResult = {
          status: "running",
          title: runningTitle,
          message: persisted.result?.message,
          details: details || current.progressMessage || current.currentStep
        };
        setMapsResultScope(resultScope);
        setMapsResult(nextProgress);
        persistMapsTask({ ...persisted, taskId: current.id, result: nextProgress });
        await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
        current = (await setupApi.task(current.id)).task;
      }
      if (cancelled) return;
      if (mapsDisplayedTerminalTaskRef.current.has(current.id)) {
        persistMapsTask(null);
        return;
      }
      const next: HomeTaskResult = current.status === "succeeded"
        ? { status: "succeeded", title: successTitle, details: taskTechnicalDetails(current) }
        : { status: "failed", title: "Map Change Failed", details: taskTechnicalDetails(current) || current.errorMessage || current.progressMessage };
      const result = mapStartupResult(next, runningTitle, persisted.startupTargets);
      setMapsResultScope(resultScope);
      setMapsResultTarget(resultTarget);
      setMapsResult(result);
      persistMapsTask(result.startupTargets?.length ? { ...persisted, taskId: undefined, result } : null);
      await loadMaps();
      // A task resumed from a previous mount: the persisted record carries no
      // written-partition set, so there is nothing to reconcile against and a
      // full reset is the only honest option.
      await loadSietches();
    })().catch((error) => {
      if (isMissingPersistedTaskError(error)) {
        persistMapsTask(null);
        setMapsResult(null);
        return;
      }
      onError(error instanceof Error ? error.message : String(error));
    });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (!mapsResult || (mapsResult.status === "running" && !mapsResult.fading)) return;
    const clearDelayMs = mapsResult.fading ? 450 : mapsResultScope === "modifiers" && mapsResult.status === "succeeded" ? 5000 : 10400;
    const id = window.setTimeout(() => {
      setMapsResult(null);
      setMapsResultTarget("");
      setMapsResultScope("maps");
      persistMapsTask(null);
    }, clearDelayMs);
    return () => window.clearTimeout(id);
  }, [mapsResult, mapsResultScope]);
  useEffect(() => {
    if (!runtimeSettingsResult || runtimeSettingsResult.status === "running") return;
    const id = window.setTimeout(() => {
      setRuntimeSettingsResult(null);
    }, 5000);
    return () => window.clearTimeout(id);
  }, [runtimeSettingsResult]);
  useEffect(() => {
    if (!memorySwapResult || memorySwapResult.status === "running") return;
    const id = window.setTimeout(() => {
      setMemorySwapResult(null);
    }, 10400);
    return () => window.clearTimeout(id);
  }, [memorySwapResult]);
  useEffect(() => {
    if (!spicefieldResult || spicefieldResult.status === "running") return;
    const id = window.setTimeout(() => setSpicefieldResult(null), 7000);
    return () => window.clearTimeout(id);
  }, [spicefieldResult]);
  useEffect(() => {
    if (!choamResult || choamResult.status === "running") return;
    const id = window.setTimeout(() => setChoamResult(null), 7000);
    return () => window.clearTimeout(id);
  }, [choamResult]);
  useEffect(() => {
    const refreshLiveMemory = () => {
      if (document.visibilityState !== "visible") return;
      void loadLiveMemory().catch(() => {});
    };
    const id = window.setInterval(refreshLiveMemory, LIVE_MEMORY_REFRESH_MS);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void loadMemoryBalancer().catch(() => {});
    }, LIVE_MEMORY_REFRESH_MS);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    if (!modifiersOpen || settingsTab !== "spicefields") return undefined;
    const id = window.setInterval(() => { void loadSpicefields().catch(() => {}); }, 5000);
    return () => window.clearInterval(id);
  }, [modifiersOpen, settingsTab]);
  useEffect(() => {
    if (!modifiersOpen || settingsTab !== "choam") return undefined;
    void loadChoamTerminals().catch(() => undefined);
    const id = window.setInterval(() => { void loadChoamTerminals().catch(() => {}); }, 10000);
    return () => window.clearInterval(id);
  }, [modifiersOpen, settingsTab]);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refreshMapRuntime().catch(() => {});
      void loadOnlinePlayers().catch(() => {});
      void loadSietches({ preserveDrafts: true }).catch(() => {});
      void loadCombatState("DeepDesert_1").catch(() => {});
      void loadCombatState("Survival_1").catch(() => {});
      void loadCombatState("PolarCap_1");
    }, MAP_RUNTIME_REFRESH_MS);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    const refreshVisibleMaps = () => {
      if (document.visibilityState !== "visible") return;
      void refreshMapRuntime().catch(() => {});
      void loadOnlinePlayers().catch(() => {});
      void loadLiveMemory().catch(() => {});
      void loadSietches({ preserveDrafts: true }).catch(() => {});
      void loadCombatState("DeepDesert_1").catch(() => {});
      void loadCombatState("Survival_1").catch(() => {});
      void loadCombatState("PolarCap_1");
    };
    window.addEventListener("focus", refreshVisibleMaps);
    document.addEventListener("visibilitychange", refreshVisibleMaps);
    return () => {
      window.removeEventListener("focus", refreshVisibleMaps);
      document.removeEventListener("visibilitychange", refreshVisibleMaps);
    };
  }, []);
  const mapsResultInEditor = Boolean(selectedMapName && (
    mapsResultTarget === mapResultTarget(selectedMapName, selectedPartitionId) ||
    (mapsResultTarget === mapResultTarget(selectedMapName) && (!selectedPartitionId || !/^(Survival_1|PolarCap_1|DeepDesert_)/i.test(selectedMapName))) ||
    (selectedMapName === "PolarCap_1" && mapsResultTarget.startsWith("map:PolarCap_1:") && isForceSpawnResult(mapsResult)) ||
    (/^DeepDesert_/i.test(selectedMapName) && !selectedPartitionId && isDeepDesertLayoutResult(mapsResult))
  ));
  const mapRows = mergeMapAndMemoryRows(mapsText, memoryText, serversText, readinessText);
  const sortedMapRows = sortMapRows(mapRows, mapSort.column, mapSort.direction, liveMemory);
  const serverPartitionRows = parseServerPartitionRows(serversText);
  const readinessStatusByPartitionId = parseReadinessPartitionStatuses(readinessText);
  const partitionStatusById = new globalThis.Map(serverPartitionRows.map((row) => [String(row.partitionId || ""), String(row.status || "")]));
  const awaitingMapStartup = Boolean(mapsResult?.startupTargets?.length && !mapsResult.fading);
  useEffect(() => {
    if (!mapsResult?.startupTargets?.length || mapsResult.fading) return;
    const pending = mapsResult.startupTargets.filter((target) => !mapStartupHasBegun(target, serverPartitionRows));
    if (pending.length === mapsResult.startupTargets.length) return;
    const result = { ...mapsResult, startupTargets: pending, fading: pending.length === 0 };
    setMapsResult(result);
    persistMapsTask(result.fading ? null : { result, resultScope: mapsResultScope, resultTarget: mapsResultTarget });
  }, [mapsResult, serversText]);
  const mapWarmupActive = mapRows.some((row) => {
    const mode = String(row.mode || "").trim();
    const status = String(row.status || "").trim();
    return /^(Always On|Core Map)$/i.test(mode) && /^(Queued|Starting|Loading|Warming)$/i.test(status);
  });
  useEffect(() => {
    if (!mapWarmupActive && !awaitingMapStartup) return;
    const refreshWarmup = () => {
      if (document.visibilityState !== "visible") return;
      void refreshMapRuntime().catch(() => {});
      void loadLiveMemory().catch(() => {});
    };
    refreshWarmup();
    const id = window.setInterval(refreshWarmup, 1500);
    return () => window.clearInterval(id);
  }, [mapWarmupActive, awaitingMapStartup]);
  const selectedMap = mapRows.find((row) => String(row.map) === selectedMapName) || null;
  const selectedName = String(selectedMap?.map || "");
  const userGameMap = mapRows.find((row) => String(row.map) === userGameMapName) || null;
  const userGameName = String(userGameMap?.map || userGameMapName || "");
  const isDeepDesert = /^DeepDesert_/i.test(selectedName);
  const isUserGameSurvival = userGameName === "Survival_1";
  const isUserGameDeepDesert = /^DeepDesert_/i.test(userGameName);
  const isUserGameDeepDesertRuntime = /^(DeepDesert_|Overmap$)/i.test(userGameName);
  const isUserGameOvermap = userGameName === "Overmap";
  const sietchRows = parseSietchRows(sietchDimensionsText || sietchesText, sietchDimensionIdsText);
  const survivalSietchRows = sietchRows.filter((row) => row.partitionId);
  const primarySurvivalSietch = survivalSietchRows.find((row) => String(row.dimension) === "0") || survivalSietchRows[0] || null;
  const dynamicSurvivalSietchRows = survivalSietchRows.filter((row) => String(row.dimension) !== "0");
  const deepDesertPartitionRows = serverPartitionRows.filter((row) => String(row.map || "") === "DeepDesert_1").sort((a, b) => Number(a.dimension ?? 0) - Number(b.dimension ?? 0));
  const dynamicDeepDesertRows = deepDesertPartitionRows.filter((row) => !isPrimaryDeepDesertPartition(row));
  const polarWorldCounts = parsePolarWorldCounts(sietchesText);
  const polarWorldDraft = editedPolarWorldCounts ?? {
    alwaysOn: String(polarWorldCounts?.alwaysOn ?? 1),
    maximum: String(polarWorldCounts?.maximum ?? 1)
  };
  const polarPartitionRows = serverPartitionRows.filter((row) => row.map === "PolarCap_1").sort((a, b) => Number(a.dimension ?? 0) - Number(b.dimension ?? 0) || Number(a.partitionId) - Number(b.partitionId));
  const polarCombatByPartition = new Map(combatStateByMap.PolarCap_1?.partitions.map((partition) => [partition.partitionId, partition]));
  // Count the same rows and statuses the table renders. Overland instances
  // share a row, while the listed Sietches, Deep Desert and Polar worlds each
  // have their own status. Docker samples are independent memory measurements.
  const overviewRows = sortedMapRows.map((row) => {
    const map = String(row.map || "");
    const isSurvival = map === "Survival_1";
    const isDeepDesert = /^DeepDesert_/i.test(map);
    const isPolar = map === "PolarCap_1";
    const primaryDeepDesertPartition = isDeepDesert ? deepDesertPartitionRows.find(isPrimaryDeepDesertPartition) || deepDesertPartitionRows[0] : undefined;
    const polarWorlds = isPolar ? polarPartitionRows.map((world, index) => {
      const partitionId = String(world.partitionId);
      const pinned = row.mode === "Always On" && index < (polarWorldCounts?.alwaysOn ?? 1);
      const measuredMemory = memoryForMap(liveMemory, map, { partitionId });
      const status = statusWithLiveMemory(partitionStatusById.get(partitionId) || String(world.status), measuredMemory, pinned ? "Always On" : "Dynamic");
      return { world, partitionId, pinned, measuredMemory, status, index, combat: polarCombatByPartition.get(partitionId) };
    }).filter((world) => world.index < (polarWorldCounts?.maximum ?? polarPartitionRows.length) || mapCanForceDespawn(world)) : [];
    const primaryPolarWorld = polarWorlds[0];
    const memoryRow = isPolar ? combinePolarWorldMemory(polarWorlds) : memoryForDisplayedMap(liveMemory, map, row, primaryDeepDesertPartition);
    const primaryPartitionId = isSurvival ? primarySurvivalSietch?.partitionId || ""
      : isDeepDesert ? String(primaryDeepDesertPartition?.partitionId || "")
      : primaryPolarWorld?.partitionId || String(row.partitionId || row.partition || "");
    const baseStatus = isDeepDesert && primaryDeepDesertPartition
      ? partitionStatusById.get(primaryPartitionId) || String(primaryDeepDesertPartition.status || row.status || "Not Available")
      : isSurvival && primarySurvivalSietch
        ? readinessStatusByPartitionId.get(primaryPartitionId) || partitionStatusById.get(primaryPartitionId) || String(row.status || "Not Available")
        : String(row.status || "Not Available");
    const displayStatus = primaryPolarWorld?.status ?? (isSurvival && /^Ready$/i.test(baseStatus) ? "Ready" : statusWithLiveMemory(baseStatus, memoryRow, row.mode));

    const deepWorlds = isDeepDesert ? dynamicDeepDesertRows.map((partition) => {
      const childMemory = memoryForMap(liveMemory, "DeepDesert_1", { partitionId: partition.partitionId });
      const status = statusWithLiveMemory(partitionStatusById.get(String(partition.partitionId || "")) || String(partition.status || "Not Available"), childMemory, row.mode);
      return { partition, status, memory: childMemory };
    }) : [];
    const sietchWorlds = isSurvival ? dynamicSurvivalSietchRows.map((sietch) => {
      const childMemory = memoryForMap(liveMemory, map, { ...row, partitionId: sietch.partitionId });
      const status = statusWithLiveMemory(partitionStatusById.get(sietch.partitionId) || readinessStatusByPartitionId.get(sietch.partitionId) || (sietch.active ? String(row.status || "Not Available") : "Not Running"), childMemory, row.mode);
      return { sietch, status, memory: childMemory };
    }) : [];
    const running = [{ status: displayStatus }, ...polarWorlds.slice(1), ...deepWorlds, ...sietchWorlds].filter(mapCanForceDespawn).length;
    return Object.assign({}, row, { runtime: { displayStatus, primaryPartitionId, primaryDeepDesertPartition, polarWorlds, deepWorlds, sietchWorlds, memoryRow, running } });
  });
  // Names of a map's Sietches and partitions, so search finds them too.
  function childSearchNames(map: string) {
    if (map === "Survival_1") return survivalSietchRows.map((sietch) => `${sietch.displayName} ${sietch.partitionId}`);
    if (map === "DeepDesert_1") return deepDesertPartitionRows.map((row) => `${deepDesertPartitionName(row)} ${String(row.partitionId || "")}`);
    if (map === "PolarCap_1") return polarPartitionRows.map((row, index) => `Polar Sink World ${index + 1} ${String(row.partitionId || "")}`);
    return [];
  }
  // Live memory samples grouped by the map they belong to, built once per
  // render: samples of non-map services (gateway, director) match no row and
  // are left out of every total.
  // Each sample goes to the first map it matches, so totals count it once.
  const samplesByMap = new globalThis.Map<string, LiveMapMemoryRow[]>();
  for (const sample of liveMemory) {
    const map = mapRows.map((row) => String(row.map || "")).find((name) => memoryRowBelongsToMap(sample, name));
    if (map) samplesByMap.set(map, [...(samplesByMap.get(map) || []), sample]);
  }
  const memoryForMaps = (maps: string[]) => liveMemoryTotals(maps.flatMap((map) => samplesByMap.get(map) || []));
  const mapModeCounts = countMapModes(mapRows);
  // null while the player list is loading or unavailable: counts then stay hidden.
  // A player row may carry only its partition; the partition list names the map.
  const partitionMaps = new globalThis.Map(serverPartitionRows.map((row) => [String(row.partitionId || ""), String(row.map || "")] as [string, string]));
  const playerCounts = onlinePlayers ? countPlayers(onlinePlayers, partitionMaps) : null;
  const playersOnMap = (map: string) => playerCounts ? playerCounts.byMap.get(normalizeMapKey(map)) || 0 : null;
  const playersOnPartition = (partitionId: string) => playerCounts && partitionId ? playerCounts.byPartition.get(partitionId) || 0 : null;
  const searching = Boolean(mapQuery.trim());
  const mapsMemoryTotals = memoryForMaps([...samplesByMap.keys()]);
  const hostMemoryGiB = runtimeSettings?.physicalMemoryGiB || memorySwap?.physicalMemoryGiB || 0;
  const mapsSummary: MapsSummary = {
    instances: mapsMemoryTotals.instances,
    runningMaps: samplesByMap.size,
    usedBytes: mapsMemoryTotals.usedBytes,
    limitBytes: mapsMemoryTotals.limitBytes,
    hostBytes: hostMemoryGiB * 1024 ** 3,
    sleeping: overviewRows.filter((row) => mapModeValue(row.mode) === "dynamic" && !row.runtime.running).length,
    disabled: mapModeCounts.disabled,
    players: playerCounts ? [...playerCounts.byMap.values()].reduce((sum, count) => sum + count, 0) : null
  };
  // Picks that still differ from the saved mode; after a save and refresh the
  // ones that applied drop out on their own.
  const pendingModeChanges: MapModeChange[] = mapRows.flatMap((row) => {
    const map = String(row.map || "");
    const to = mapModeDrafts[map];
    const from = mapModeValue(row.mode);
    if (!to || to === from || !mapModeEditable(row.mode, map)) return [];
    return [{ map, label: friendlyMapName(map), from, to }];
  });
  const pendingModeMaps = new Set(pendingModeChanges.map((change) => change.map));
  const modeSaveRunning = mapsResultScope === "modes" && mapsResult?.status === "running";
  // A save or restart already queued or running for a listed map (an editor's
  // Save Map Settings included) blocks the bar, so a mode is never saved twice.
  const modeSaveBlocked = pendingModeChanges.some((change) => Object.keys(mapsTaskQueueStates).some((target) => target === mapResultTarget(change.map) || target.startsWith(`${mapResultTarget(change.map)}:`)));
  // An open map editor follows the mode picked in the table (pending or
  // saved), so Save Map Settings and the changes bar save the same value and
  // map-specific fields such as Polar Sink's Always On Worlds appear at once.
  const editorMapRow = selectedMapName && (!/^(Survival_1|PolarCap_1|DeepDesert_)/i.test(selectedMapName) || !selectedPartitionId)
    ? mapRows.find((row) => String(row.map || "") === selectedMapName) : undefined;
  const modeDraft = editorMapRow ? mapModeDrafts[selectedMapName] || modeInputValue(String(editorMapRow.mode || "")) : "dynamic";
  // Drop picks that the saved state has caught up with (after a save or a
  // change made elsewhere), so an old pick never resurfaces as unsaved later.
  const savedModesKey = mapRows.map((row) => `${String(row.map || "")}=${mapModeValue(row.mode)}`).join("|");
  useEffect(() => {
    const saved = new globalThis.Map(savedModesKey.split("|").map((entry) => entry.split("=") as [string, string]));
    setMapModeDrafts((current) => {
      const stale = Object.keys(current).filter((map) => saved.get(map) === current[map]);
      if (!stale.length) return current;
      const next = { ...current };
      for (const map of stale) delete next[map];
      return next;
    });
  }, [savedModesKey]);
  const polarCombatChanges = Object.entries(polarCombatDraft)
    .map(([world, mode]) => ({ world: Number(world), mode }))
    .filter(({ world }) => world <= Number(polarWorldDraft.maximum));
  const polarWorldsDirty = polarWorldCounts !== null && (polarWorldDraft.maximum !== String(polarWorldCounts.maximum)
    || (modeDraft === "always-on" && polarWorldDraft.alwaysOn !== String(polarWorldCounts.alwaysOn))
    || polarCombatChanges.length > 0);
  const userGameDeepDesertPartitionOptions = isUserGameDeepDesert ? deepDesertPartitionRows.filter((row) => row.partitionId) : [];
  const deepDesertInstanceCount = Math.max(1, Math.min(3, deepDesertPartitionRows.length || 1));
  const thirdDeepDesertRow = deepDesertPartitionRows.find((row) => Number(row.dimension ?? -1) === 2) || null;
  const thirdDeepDesertCombat = thirdDeepDesertRow
    ? combatStateByMap["DeepDesert_1"]?.partitions.find((partition) => partition.partitionId === String(thirdDeepDesertRow.partitionId || "")) || null
    : null;
  const deepDesertThirdRoleKnown = deepDesertInstanceCount !== 3 || thirdDeepDesertCombat?.configuredState === "PVP" || thirdDeepDesertCombat?.configuredState === "PVE";
  const deepDesertThirdRole: "pve" | "pvp" = thirdDeepDesertCombat?.configuredState === "PVP" ? "pvp" : "pve";
  const singlePartition = deepDesertPartitionRows.find(isPrimaryDeepDesertPartition);
  const singleCombat = combatStateByMap["DeepDesert_1"]?.partitions.find((row) => row.partitionId === String(singlePartition?.partitionId || ""));
  const savedSingleRole = singleCombat?.configuredState === "PVP" ? "pvp" : singleCombat?.configuredState === "PVE" ? "pve" : null;
  const singleRole = singleRoleDraft ?? savedSingleRole;
  const editingSingle = deepDesertLayoutDraft === "1";
  const roleOnly = editingSingle && deepDesertInstanceCount === 1;
  const layoutChanged = deepDesertLayoutDraft !== String(deepDesertInstanceCount);
  const customRoleConflict = (singleRole === "pvp" && singleCombat?.customPvpMode === "NoPVP") || (singleRole === "pve" && singleCombat?.customPvpMode === "FullPVP");
  const roleChanged = editingSingle ? singleRole !== savedSingleRole || customRoleConflict || Boolean(singleCombat?.configurationDrift) : deepDesertLayoutDraft === "3" && deepDesertThirdRoleDraft !== deepDesertThirdRole;
  const deepDesertMultiEnabled = deepDesertInstanceCount > 1;
  const deepDesertLayoutConfiguring = mapsResultScope === "maps" && mapsResult?.status === "running" && isDeepDesertLayoutResult(mapsResult);
  useEffect(() => {
    if (!deepDesertLayoutConfiguring) {
      setDeepDesertLayoutDraft(String(deepDesertInstanceCount));
      setDeepDesertThirdRoleDraft(deepDesertThirdRole);
    }
  }, [deepDesertInstanceCount, deepDesertLayoutConfiguring, deepDesertThirdRole]);
  const userGamePartitionOptions = isUserGameSurvival ? sietchRows.filter((row) => row.partitionId) : [];
  const userGameTargets = buildUserGameTargets(mapRows, serverPartitionRows, survivalSietchRows, deepDesertPartitionRows);
  const effectiveUserGamePartitionId = isUserGameSurvival
    ? (userGamePartitionId || userGamePartitionOptions[0]?.partitionId || "1")
    : isUserGameDeepDesert
      ? (userGamePartitionId || String(userGameDeepDesertPartitionOptions[0]?.partitionId || "8"))
      : isUserGameDeepDesertRuntime ? "2" : userGamePartitionId;
  const isUserGameGlobal = userGameName === "__global__";
  const userGameTargetKey = userGameName ? settingsTargetKey(userGameName, isUserGameGlobal ? "" : effectiveUserGamePartitionId) : "";
  const isEngineGlobal = engineMapName === "__global__";
  const engineTargetKey = settingsTargetKey(engineMapName, isEngineGlobal ? "" : enginePartitionId);
  // Spice Fields (category "Spice Fields") are deliberately excluded here --
  // they have their own dedicated, always-visible global section in the Spice
  // Fields tab (see spiceFieldSettings below), backed by its own
  // load/save cycle. Leaving them in this list too would create a second,
  // unsynchronized editable copy of the same UserGame.ini values: editing one
  // surface wouldn't invalidate the other's already-loaded draft, so an
  // operator could see stale values in whichever surface they opened second.
  const userGameFields = schema && userGameName ? (!isUserGameGlobal && effectiveUserGamePartitionId ? schema.partition : schema.game).filter((field) => (field.id !== "partition_pve_enabled" || (!isUserGameGlobal && effectiveUserGamePartitionId)) && field.category !== "Spice Fields") : [];
  // userGameName/effectiveUserGamePartitionId flip synchronously the instant a
  // target is picked, one render before loadSelectedSettings's async fetch
  // resolves and actually updates gameValues/gameDraft for it. Without this,
  // that in-between render sees the *previous* target's (or the initial
  // empty) gameValues while userGameName already points at the new one --
  // read as "field untouched" -- and the Match Region hooks below would
  // flicker the toggle, or worse, pin a draft from data that was never this
  // target's to begin with.
  const gameValuesReady = Boolean(userGameName) && gameValuesTargetKey === userGameTargetKey;
  const selectedCombatSettings = !isUserGameGlobal && effectiveUserGamePartitionId
    ? combatStateByMap[userGameName]?.partitions.find(row => row.partitionId === effectiveUserGamePartitionId)
    : undefined;
  const coriolisHour = useCoriolisMatchRegion(CORIOLIS_CYCLE_START_HOUR_FIELD_ID, CORIOLIS_REGION_HOURS, schema, gameValues, gameDraft, setGameDraft, gameValuesReady, serverRegion, userGameTargetKey);
  const coriolisDay = useCoriolisMatchRegion(CORIOLIS_CYCLE_START_DAY_FIELD_ID, CORIOLIS_REGION_DAYS, schema, gameValues, gameDraft, setGameDraft, gameValuesReady, serverRegion, userGameTargetKey);
  const coriolisHourMatchRegionAvailable = coriolisHour.regionValue !== undefined && userGameFields.some((field) => field.id === CORIOLIS_CYCLE_START_HOUR_FIELD_ID);
  const coriolisDayMatchRegionAvailable = coriolisDay.regionValue !== undefined && userGameFields.some((field) => field.id === CORIOLIS_CYCLE_START_DAY_FIELD_ID);
  const serverCustomFields = schema?.serverCustom || [];
  // Reads schema.partition when a partition is selected, matching
  // userGameFields' own scope switch just above -- the two schema arrays
  // happen to carry identical Spice Fields specs today (verified against
  // runtime/scripts/usersettings.py's PARTITION_FIELDS/MAP_FIELDS), but this
  // keeps the UI correct automatically if a future backend change ever
  // diverges partition-scoped bounds/defaults from the global ones, instead
  // of silently reading the wrong schema.
  const spiceFieldSettings = (schema ? (!isUserGameGlobal && effectiveUserGamePartitionId ? schema.partition : schema.game) : []).filter((field) => field.category === "Spice Fields");
  // Dirty-detection deliberately does NOT use spiceFieldSettings above
  // (test-found bug, 2026-09-24): spiceFieldValues/spiceFieldDraft can belong
  // to a *different*, stale target than the one spiceFieldSettings is now
  // scoped to (that's the whole premise of the reload-skip-while-dirty guard
  // below) -- changedKeys() only ever compares field ids present in the
  // fields list it's given, so if the current target's schema array happens
  // to omit an id the stale draft actually differs on (empty for Overmap in
  // this fixture; schema.game/schema.partition are expected to carry
  // identical Spice Fields ids in real data, but nothing enforces that), a
  // real pending edit would silently stop counting as dirty. Union of both
  // schema arrays sidesteps this entirely for dirty-detection specifically;
  // spiceFieldSettings itself stays correctly target-scoped for rendering,
  // validation bounds, and defaults.
  const spiceFieldDirtyDetectionFields = schema
    ? [...schema.game, ...schema.partition].filter((field, index, all) => field.category === "Spice Fields" && all.findIndex((candidate) => candidate.id === field.id) === index)
    : [];
  const spiceFieldsDirty = changedKeys(spiceFieldValues, spiceFieldDraft, spiceFieldDirtyDetectionFields);
  const invalidSpiceFieldsDirty = spiceFieldsDirty.filter((fieldId) => {
    const field = spiceFieldSettings.find((candidate) => candidate.id === fieldId);
    return Boolean(field && !settingValueIsValid(field, spiceFieldDraft[fieldId] ?? field.default ?? ""));
  });
  // Spice Fields follows the same shared Target selector as the rest of this
  // tab (userGameTargetKey), defaulting to "Global" when nothing is selected
  // -- reuses the already-correct label strings from userGameTargets rather
  // than reformatting the target ourselves.
  const spiceFieldsTargetLabel = userGameTargetKey ? (userGameTargets.find((target) => target.key === userGameTargetKey)?.label || "Global") : "Global";
  // Unlike userGameTargetKey (which is "" until a Target is explicitly
  // picked), Spice Fields defaults to Global the instant it loads -- PR
  // #228's original always-visible behavior, preserved by this PR. So the
  // key it's ready-checked against must also default to Global's key when
  // nothing is explicitly selected, not to "".
  const spiceFieldsEffectiveTargetKey = userGameTargetKey || settingsTargetKey("__global__", "");
  // Same shape as gameValuesReady: true only once spiceFieldValues/Draft
  // genuinely belong to the currently-selected target, not merely "a fetch
  // for spice fields resolved at some point." False while a fetch for a new
  // target is in flight (guards the out-of-order-response race) and while a
  // dirty draft has deliberately blocked the auto-reload below (guards
  // against a Save writing this draft's values to the wrong scope).
  const spiceFieldValuesReady = spiceFieldValuesTargetKey === spiceFieldsEffectiveTargetKey;
  const filteredActiveSpicefields = filterActiveSpicefields(activeSpicefields, spicefieldFilter);
  const engineSchemaFields = isEngineGlobal
    ? schema?.engine || []
    : enginePartitionId
      ? schema?.partitionEngine || []
      : schema?.mapEngine || [];
  const engineFields = engineSchemaFields.filter((field) => !["server_display_name", "server_login_password", "port", "igw_port"].includes(field.id));
  const engineDirty = changedKeys(engineValues, engineDraft, engineFields);
  const engineValuesReady = engineValuesTargetKey === engineTargetKey;
  const gameDirty = changedKeys(gameValues, gameDraft, userGameFields);
  modifierReloadStateRef.current = {
    engineDirty: engineDirty.length > 0,
    gameDirty: gameDirty.length > 0,
    engineMap: engineMapName,
    enginePartitionId: isEngineGlobal ? undefined : enginePartitionId || undefined,
    gameMap: userGameName,
    gamePartitionId: isUserGameGlobal ? undefined : effectiveUserGamePartitionId || undefined
  };
  const invalidGameDirty = gameDirty.filter((fieldId) => {
    const field = userGameFields.find((candidate) => candidate.id === fieldId);
    return Boolean(field && !settingValueIsValid(field, gameDraft[fieldId] ?? field.default ?? ""));
  });
  const serverCustomDirty = changedKeys(serverCustomValues, serverCustomDraft, serverCustomFields);
  const serverCustomValuesReady = Boolean(userGameName) && serverCustomValuesTargetKey === userGameTargetKey;
  const invalidServerCustomDirty = serverCustomDirty.filter((fieldId) => {
    const field = serverCustomFields.find((candidate) => candidate.id === fieldId);
    return Boolean(field && !settingValueIsValid(field, serverCustomDraft[fieldId] ?? field.default ?? ""));
  });
  // The Modifiers editor shows UserEngine, UserGame, Custom Settings and the
  // Spice Field settings as one list grouped by topic. Each source keeps its
  // own draft, validation and save, because each is written to its own file.
  const modifierTargetKey = userGameTargetKey || engineTargetKey;
  const modifierTargetLabel = userGameTargets.find((target) => target.key === modifierTargetKey)?.label || "Global";
  const overrideField = serverCustomFields.find((field) => field.id === "override_fiefdom_map_limits");
  const showSubFiefLimit = normalizeBooleanText(serverCustomDraft.override_fiefdom_map_limits ?? overrideField?.default ?? "False") === "True";
  const visibleCustomFields = showSubFiefLimit ? serverCustomFields : serverCustomFields.filter((field) => field.id !== "fiefdom_limit");
  const modifierSources: ModifierSourceState[] = [
    { source: "engine", label: "UserEngine", file: "UserEngine.ini", fields: engineFields, draft: engineDraft, setDraft: setEngineDraft, dirty: engineDirty, invalid: [] },
    { source: "game", label: "UserGame", file: "UserGame.ini", fields: userGameFields, draft: gameDraft, setDraft: setGameDraft, dirty: gameDirty, invalid: invalidGameDirty },
    { source: "serverCustom", label: "Custom Settings", file: "ServerCustomSettings.ini", fields: visibleCustomFields, draft: serverCustomDraft, setDraft: setServerCustomDraft, dirty: serverCustomDirty, invalid: invalidServerCustomDirty },
    // Overmap hosts no spice fields, so their settings are left out there.
    { source: "spice", label: "Spice Fields", file: "UserGame.ini", fields: isUserGameOvermap ? [] : spiceFieldSettings, draft: spiceFieldDraft, setDraft: setSpiceFieldDraft, dirty: spiceFieldsDirty, invalid: invalidSpiceFieldsDirty }
  ];
  // Field ids are unique across the four sources (the schema keeps them apart
  // and Spice Fields are excluded from userGameFields above); if one ever
  // repeats, the first source keeps it rather than showing two controls that
  // write to one value.
  const modifierSourceById = new globalThis.Map<string, ModifierSourceState>();
  for (const source of modifierSources) for (const field of source.fields) if (!modifierSourceById.has(field.id)) modifierSourceById.set(field.id, source);
  const modifierEntries = modifierSources.flatMap((source) => source.fields.filter((field) => modifierSourceById.get(field.id) === source).map((field) => ({ field, source: source.source })));
  const modifierValues: Record<string, string> = Object.fromEntries(modifierEntries.map(({ field }) => [field.id, modifierSourceById.get(field.id)?.draft[field.id] ?? field.default ?? ""]));
  const modifierChanged = (field: UserSettingField) => isModifiedFromDefault(field, modifierValues[field.id] ?? "");
  const modifierSearchMatches = new Set(filterSettingsFields(modifierEntries.map((entry) => entry.field), modifierFilter).map((field) => field.id));
  const modifierTopicSummaries = groupFieldsByTopic(modifierEntries).map((group) => ({ ...group, changed: group.entries.filter(({ field }) => modifierChanged(field)).length }));
  // A topic the current target has no fields in falls back to all topics.
  const activeModifierTopic = modifierTopicSummaries.some((group) => group.topic === modifierTopic) ? modifierTopic : "all";
  const visibleModifierEntries = modifierEntries.filter(({ field }) =>
    (Boolean(modifierFilter.trim()) || activeModifierTopic === "all" || modifierTopicFor(field) === activeModifierTopic)
    && modifierSearchMatches.has(field.id)
    && (modifierQuickFilter !== "changed" || modifierChanged(field))
    && (modifierQuickFilter !== "client" || Boolean(field.clientFile)));
  const visibleModifierGroups = groupFieldsByTopic(visibleModifierEntries);
  // Custom Settings are spread over several topics; their file note shows once,
  // on the first visible group that holds one.
  const customSettingsNoteTopic = visibleModifierGroups.find((group) => group.entries.some((entry) => entry.source === "serverCustom"))?.topic;
  const dirtyModifierSources = modifierSources.filter((source) => source.dirty.length > 0);
  const modifierDirtyCount = dirtyModifierSources.reduce((total, source) => total + source.dirty.length, 0);
  function changeModifier(fieldId: string, value: string) {
    modifierSourceById.get(fieldId)?.setDraft((current) => ({ ...current, [fieldId]: value }));
  }
  async function saveModifierSource(save: () => Promise<void>) {
    if (savingModifierRef.current) return;
    savingModifierRef.current = true;
    setSavingModifier(true);
    try {
      await save();
    } finally {
      savingModifierRef.current = false;
      setSavingModifier(false);
    }
  }
  function discardModifierDrafts() {
    modifierDiscardSeqRef.current += 1;
    setEngineDraft(engineValues);
    setGameDraft(gameValues);
    setServerCustomDraft(serverCustomValues);
    setSpiceFieldDraft(spiceFieldValues);
  }
  function clearModifierFilters() {
    setModifierFilter("");
    setModifierQuickFilter("all");
    setModifierTopic("all");
  }
  // The download buttons report how many settings each client ini actually carries.
  // Count the generated file rather than the drafts: downloads reflect saved state
  // and include only non-default values explicitly classified as client-required.
  useEffect(() => {
    if (!modifiersOpen || settingsTab !== "modifiers") return undefined;
    let cancelled = false;
    const engineMap = isEngineGlobal ? undefined : engineMapName;
    const enginePartition = isEngineGlobal ? undefined : enginePartitionId || undefined;
    const gameMap = !userGameName || isUserGameGlobal ? undefined : userGameName;
    const gamePartition = !userGameName || isUserGameGlobal ? undefined : effectiveUserGamePartitionId;
    const count = (kind: "client-engine" | "client-game", map?: string, partitionId?: string) =>
      mapsApi.rawUserSettings(kind, map, partitionId).then((result) => countIniOverrides(result.content || "")).catch(() => null);
    void Promise.all([count("client-engine", engineMap, enginePartition), count("client-game", gameMap, gamePartition)])
      .then(([engine, game]) => { if (!cancelled) setClientIniCounts({ engine, game }); });
    return () => { cancelled = true; };
  }, [modifiersOpen, settingsTab, engineMapName, enginePartitionId, isEngineGlobal, userGameName, isUserGameGlobal, effectiveUserGamePartitionId, engineValues, gameValues]);
  const currentActiveSietches = String(survivalSietchRows.filter((row) => row.active).length || survivalSietchRows.length || "");
  const activeSietchesDirty = activeSietches !== currentActiveSietches;
  const primarySietchDraft = primarySurvivalSietch ? sietchDrafts[primarySurvivalSietch.partitionId] || { displayName: primarySurvivalSietch.displayName, password: primarySurvivalSietch.password } : null;
  const primarySietchDirty = Boolean(primarySurvivalSietch && primarySietchDraft && (primarySietchDraft.displayName !== primarySurvivalSietch.displayName || sietchPasswordDraftChanged(primarySurvivalSietch, primarySietchDraft, Boolean(sietchPasswordTouched[primarySurvivalSietch.partitionId]))));
  const rawEngineDirty = normalizeRawIniContent(rawEngine) !== normalizeRawIniContent(rawEngineOriginal);
  const rawGameDirty = normalizeRawIniContent(rawGame) !== normalizeRawIniContent(rawGameOriginal);
  // Form edits are listed in the editor's own save bar; this covers the raw
  // Advanced editor.
  const modifierDirtySummary = [
    rawEngineDirty ? "UserEngine.ini" : "",
    rawGameDirty ? "UserGame.ini" : ""
  ].filter(Boolean).join(", ");
  function clearMapActionResultForTarget(target: string) {
    if (!mapsResult || mapsResultScope !== "maps" || !mapsResultTarget || mapsResultTarget === target) return;
    if (mapsResult.status === "running") return;
    if (!isMapSettingsResult(mapsResult) && !isForceDespawnResult(mapsResult) && !isSietchRestartResult(mapsResult)) return;
    setMapsResult(null);
    setMapsResultTarget("");
    persistMapsTask(null);
  }
  function selectMap(row: Record<string, unknown>) {
    const name = String(row.map || "");
    setIdleDelayDraft(null);
    if (selectedMapName === name) {
      setSelectedMapName("");
      setSelectedPartitionId("");
      return;
    }
    setSelectedMapName(name);
    const rowPartition = String(row.partitionId || row.partition || "").trim();
    const defaultPartition = name === "Survival_1" || name === "PolarCap_1" || /^DeepDesert_/i.test(name) ? "" : /^Overmap$/i.test(name) ? "2" : rowPartition;
    clearMapActionResultForTarget(mapResultTarget(name, defaultPartition));
    setSelectedPartitionId(defaultPartition);
    setMemory(memoryInputValue(String(row.memory || "")));
    if (name === "PolarCap_1") {
      setPolarWorldDraft(null);
      setPolarCombatDraft({});
    }
  }
  function selectMapPartition(map: string, row: Record<string, unknown>) {
    const partitionId = String(row.partitionId || "").trim();
    const parent = mapRows.find((item) => String(item.map || "") === map);
    if (selectedMapName === map && selectedPartitionId === partitionId) {
      setSelectedPartitionId("");
      setMemory(memoryInputValue(String(parent?.memory || "")));
      return;
    }
    clearMapActionResultForTarget(mapResultTarget(map, partitionId));
    setSelectedMapName(map);
    setSelectedPartitionId(partitionId);
    setMemory(memoryInputValue(partitionMemoryValue(memoryText, partitionId, String(parent?.memory || ""), map)));
  }
  function selectSietch(row: SietchRow) {
    const parent = mapRows.find((item) => String(item.map || "") === "Survival_1");
    if (selectedMapName === "Survival_1" && selectedPartitionId === row.partitionId) {
      setSelectedPartitionId("");
      setMemory(memoryInputValue(String(parent?.memory || "")));
      return;
    }
    clearMapActionResultForTarget(mapResultTarget("Survival_1", row.partitionId));
    setSelectedMapName("Survival_1");
    setSelectedPartitionId(row.partitionId);
    setMemory(memoryInputValue(partitionMemoryValue(memoryText, row.partitionId, String(parent?.memory || ""))));
  }
  function selectPartition(next: string) {
    setSelectedPartitionId(next);
  }
  // One "Applies To" target for UserEngine, UserGame, Custom Settings and the
  // Spice Field settings. Switching asks first when any of them has unsaved
  // edits: they belong to the previous target, and keeping them would let a
  // Save write them to the newly picked one.
  async function selectModifierTarget(next: string) {
    if (next === modifierTargetKey) return;
    const target = userGameTargets.find((item) => item.key === next);
    if (!target) return;
    const pending = engineDirty.length + gameDirty.length + serverCustomDirty.length + spiceFieldsDirty.length;
    if (pending) {
      const confirmed = await confirmAction(`${pending} unsaved modifier change${pending === 1 ? "" : "s"} for ${modifierTargetLabel} will be discarded.`, {
        title: "Discard Unsaved Changes?",
        confirmLabel: "Discard And Switch",
        cancelLabel: "Keep Editing",
        danger: true
      });
      if (!confirmed) return;
    }
    // A target change invalidates every Spice Field request issued for the
    // previous target, so an older response cannot overwrite the new one.
    spiceFieldRequestSeqRef.current += 1;
    const seq = ++modifierTargetSeqRef.current;
    const isCurrent = () => seq === modifierTargetSeqRef.current;
    const partitionId = target.partitionId || undefined;
    setModifierValuesFailed(false);
    const report = modifierReport(isCurrent);
    // Drop the previous target's values and drafts now, so a load that fails
    // leaves a clean, not-ready source instead of edits that would save here.
    for (const [setValues, setDraft] of [[setEngineValues, setEngineDraft], [setGameValues, setGameDraft], [setServerCustomValues, setServerCustomDraft], [setSpiceFieldValues, setSpiceFieldDraft]] as const) {
      setValues({});
      setDraft({});
    }
    setEngineMapName(target.map);
    setEnginePartitionId(target.partitionId);
    setUserGameMapName(target.map);
    setUserGamePartitionId(target.partitionId);
    void loadSelectedEngineSettings(target.map, partitionId, isCurrent).catch(report);
    void loadSelectedSettings(target.map, partitionId, isCurrent).catch(report);
    void loadSelectedServerCustomSettings(target.map, partitionId, isCurrent).catch(report);
    void loadSpiceFieldSettings(target.map, partitionId).catch(report);
  }
  async function refreshDeferredRestartPending() {
    try {
      setDeferredRestartPending(await mapsApi.deferredRestartPending());
    } catch {
      // Leave the previous state -- a transient fetch failure shouldn't
      // flip a real pending indicator off.
    }
  }
  async function restartBattlegroupForDeferredSettings() {
    const gated = await runGatedRestart({ restartGate, label: "battlegroup", dispatch: (opts) => serverApi.restart(opts) });
    if (gated.outcome === "cancelled") return;
    if (gated.outcome === "queued") {
      setMapsResultScope("modifiers");
      setMapsResult({ status: "succeeded", title: "Restart Queued", message: "Battlegroup restart queued — see the Restart Queue panel in Admin Tools." });
      return;
    }
    if (!gated.task) return;
    await waitForTaskWithUpdates(gated.task, () => {});
    await refreshDeferredRestartPending();
  }
  function modifierStartupTargets(scope: string, map?: string, partitionId?: string) {
    const restartTarget = settingsRestartTarget(scope, map, partitionId);
    const targetMap = !restartTarget ? "Survival_1"
      : (!partitionId || partitionId === "2") && /^(Overmap$|DeepDesert_)/i.test(map || "") ? "Overmap"
      : map || "Survival_1";
    const targetPartition = targetMap === "Overmap" ? "2" : !restartTarget ? "1" : partitionId;
    return [captureMapStartup(serverPartitionRows, { map: targetMap, partitionId: targetPartition })];
  }
  async function saveEngine() {
    const isGlobal = engineMapName === "__global__";
    const scope = isGlobal ? "engine" : enginePartitionId ? "partitionEngine" : "mapEngine";
    if (!engineValuesReady) return;
    // The reload after the save is for this target only: one picked while the
    // save runs has loaded its own values already.
    const targetSeq = modifierTargetSeqRef.current;
    const discardSeq = modifierDiscardSeqRef.current;
    const editsSince = (draft: Record<string, string>) => discardSeq === modifierDiscardSeqRef.current ? draft : undefined;
    const isCurrent = () => targetSeq === modifierTargetSeqRef.current;
    const choice = await confirmSettingsRestart("UserEngine", settingsRestartTarget(scope, engineMapName, enginePartitionId));
    if (choice === "cancel") return;
    await runTaskAndRefresh(
      () => mapsApi.saveUserSettings({
        scope,
        map: isGlobal ? undefined : engineMapName,
        partitionId: isGlobal ? undefined : enginePartitionId || undefined,
        values: valuesForDirtyFields(engineValues, engineDraft, engineFields),
        immediate: choice === "immediate",
        deferRestart: choice === "manual"
      }),
      "Saving UserEngine changes",
      "UserEngine Saved",
      { resultScope: "modifiers", startupTargets: choice === "immediate" ? modifierStartupTargets(scope) : undefined, restartAcceptedMessage: "Changes saved successfully. The maps are restarting and should be back up soon." }
    );
    if (isCurrent()) await loadSelectedEngineSettings(engineMapName, enginePartitionId || undefined, isCurrent, editsSince(engineDraft));
    await refreshDeferredRestartPending();
  }
  async function saveSelectedMapSettings(row: Record<string, unknown>) {
    const rowName = String(row.map || "");
    const mapLabel = rowName === "PolarCap_1" ? "Polar Sink" : rowName;
    const originalMode = modeInputValue(String(row.mode || ""));
    const originalMemory = memoryInputValue(String(row.memory || ""));
    const modeChanged = modeDraft !== originalMode && String(row.mode) !== "Core Map";
    const memoryChanged = memory !== originalMemory;
    const idleDraft = idleDelayDraft?.map === rowName ? idleDelayDraft : null;
    const idleChanged = Boolean(idleDraft && allowsIdleDelay(rowName, modeDraft) && idleDraft.value !== String(mapIdle?.overrides[rowName] ?? ""));
    const idleSeconds = idleDraft?.value ? Number(idleDraft.value) : null;
    if (idleChanged && idleSeconds !== null && (!Number.isInteger(idleSeconds) || idleSeconds < 30 || idleSeconds > 3600)) {
      return onError("Enter an idle unload delay between 30 and 3600 seconds.");
    }
    const partitionId = "";
    const activeChanged = rowName === "Survival_1" && activeSietchesDirty;
    const requestedActiveSietches = Number(activeSietches);
    const currentActiveCount = Number(currentActiveSietches) || survivalSietchRows.filter((sietch) => sietch.active).length || survivalSietchRows.length;
    const activeSietchesDecreased = activeChanged && Number.isFinite(requestedActiveSietches) && requestedActiveSietches < currentActiveCount;
    const primaryChanged = rowName === "Survival_1" && primarySietchDirty;
    const polarChanged = rowName === "PolarCap_1" && polarWorldsDirty;
    if (!modeChanged && !memoryChanged && !activeChanged && !primaryChanged && !polarChanged && !idleChanged) return;
    // This save carries the primary sietch's name and password alongside the
    // map settings, so it refuses on the same terms as the sietch Save.
    if (rowName === "Survival_1" && primarySurvivalSietch
      && blockedSietchEdits(survivalSietchRows, sietchDrafts, sietchPasswordTouched, primarySurvivalSietch.partitionId).length) {
      return onError(SIETCH_PARTITION_IDS_UNREADABLE);
    }
    const running = mapRuntimeNeedsLiveApply(row.status);
    const actions: MapsTaskAction[] = [];
    const polarMaximum = Number(polarWorldDraft.maximum);
    const polarAlwaysOn = modeDraft === "always-on"
      ? Number(polarWorldDraft.alwaysOn)
      : Math.min(polarWorldCounts?.alwaysOn ?? 1, polarMaximum);
    const addingPolarWorlds = polarChanged && polarWorldCounts !== null && polarMaximum > polarWorldCounts.maximum;
    if (polarChanged && polarWorldCounts) {
      if (!Number.isInteger(polarAlwaysOn) || !Number.isInteger(polarMaximum) || polarAlwaysOn < 1 || polarMaximum < polarAlwaysOn || polarMaximum > 64) {
        return onError("Set Maximum Worlds between 1 and 64, and Always On Worlds between 1 and the maximum.");
      }
      // Saving the maximum clamps the stored Always On count if necessary.
      if (polarMaximum !== polarWorldCounts.maximum || polarCombatChanges.length) actions.push({
        label: addingPolarWorlds ? "Registering Polar Sink Worlds" : polarCombatChanges.length ? "Applying Polar Sink Combat Modes" : "Saving Maximum Worlds",
        run: () => updateSietches({
          action: "set-max", map: rowName, count: polarMaximum, confirmation: "UPDATE SIETCHES",
          ...(polarCombatChanges.length ? { combatModes: polarCombatChanges } : {})
        })
      });
      if (polarAlwaysOn !== Math.min(polarWorldCounts.alwaysOn, polarMaximum)) actions.push({
        label: "Saving Always On Worlds",
        run: () => updateSietches({ action: "set-active", map: rowName, count: polarAlwaysOn, confirmation: "UPDATE SIETCHES" })
      });
    }
    if (modeChanged || memoryChanged || idleChanged) {
      actions.push({
        label: `Saving ${rowName}${partitionId ? ` partition ${partitionId}` : ""} map settings`,
        run: () => mapsApi.saveMapSettings({
          map: rowName,
          partitionId: partitionId || undefined,
          mode: modeDraft,
          memory: memoryCliValue(memory),
          modeChanged,
          memoryChanged,
          ...(idleChanged ? { idleSeconds } : {}),
          running,
          confirmation: "SAVE MAP SETTINGS"
        })
      });
    }
    if (activeChanged) actions.push(...survivalSietchActions({ includeActive: true, includePartitions: false }));
    if (rowName === "Survival_1" && primarySurvivalSietch) actions.push(...survivalSietchActions({ includeActive: false, includePartitions: true, partitionId: primarySurvivalSietch.partitionId }));
    const confirmed = await confirmAction(activeSietchesDecreased
      ? "Reduce the active Sietches? Extra Sietches will be stopped and removed. The Director and primary Sietch will restart to update the in-game server list, briefly disconnecting primary Sietch players."
      : polarCombatChanges.length
        ? "Apply Polar Sink combat modes? The Console will refresh the Director and restart affected running worlds. Players in those worlds and the primary Hagga Basin Sietch may briefly disconnect."
        : addingPolarWorlds
          ? "Add more Polar Sink worlds? The Console will refresh the server automatically. Players in the primary Hagga Basin Sietch may briefly disconnect."
        : `Save map settings for ${mapLabel}?`);
    if (confirmed) {
      const startupTargets: MapStartupTarget[] = [];
      if (rowName === "PolarCap_1" && (modeChanged || polarChanged) && modeDraft === "always-on") {
        for (let worldIndex = 0; worldIndex < polarAlwaysOn; worldIndex++) {
          const world = polarPartitionRows[worldIndex];
          if (!world || !mapCanForceDespawn(world)) startupTargets.push({ map: rowName, worldIndex });
        }
      } else if (modeChanged && modeDraft === "always-on" && !mapCanForceDespawn(row)) {
        startupTargets.push({ map: rowName });
      }
      if (rowName === "PolarCap_1" && modeDraft !== "disabled") {
        for (const { world } of polarCombatChanges) {
          const partition = polarPartitionRows[world - 1];
          if (partition && mapCanForceDespawn(partition)) {
            startupTargets.push({ map: rowName, partitionId: String(partition.partitionId) });
          }
        }
      }
      if (rowName === "Survival_1") {
        if ((primaryChanged || activeSietchesDecreased) && mapCanForceDespawn(row)) {
          startupTargets.push({ map: rowName, partitionId: primarySurvivalSietch?.partitionId || "1" });
        }
        if (activeChanged && !activeSietchesDecreased) {
          for (let worldIndex = currentActiveCount; worldIndex < requestedActiveSietches; worldIndex++) {
            startupTargets.push({ map: rowName, worldIndex });
          }
        }
      }
      const successMessage = polarChanged
        ? "Polar Sink settings saved. Existing worlds and bases are preserved."
        : activeChanged
        ? activeSietchesDecreased
          ? primaryChanged
            ? "Sietch changes saved successfully. Extra sietches were despawned, and the main sietch settings were updated. Changes may take a short time to appear in-game."
            : "Sietch changes saved successfully. Extra Sietches were removed. The primary Sietch is restarting; the in-game list will update once it is Ready."
          : primaryChanged
            ? "Sietch changes saved successfully. The new sietch is starting, and the main sietch settings were updated. Changes may take a short time to appear in-game."
            : "Sietch changes saved successfully. The sietch is starting and may take a few minutes to appear in-game after it is running."
        : primaryChanged
          ? "Sietch settings saved successfully. Changes may take a short time to appear in-game."
          : idleChanged
          ? modeChanged || memoryChanged ? undefined : "Idle unload delay saved."
          : modeChanged && memoryChanged
          ? "Mode and memory settings saved successfully."
          : modeChanged
          ? "Map mode saved successfully."
          : "Memory settings saved successfully.";
      await runTaskSequenceAndRefresh(
        actions,
        `Saving ${mapLabel} Settings`,
        activeChanged ? "Sietch Changes Saved" : "Map Settings Saved",
        {
          saveAcceptedMessage: successMessage,
          startupTargets: startupTargets.map((target) => captureMapStartup(serverPartitionRows, target)),
          taskKind: "save",
          memoryUpdates: memoryChanged ? [{ map: rowName, memory: memoryCliValue(memory) }] : [],
          resultTarget: mapResultTarget(rowName),
          onSettled: idleChanged || polarChanged ? async (succeeded) => {
            if (succeeded && idleChanged) {
              applySavedDelay(rowName, idleSeconds);
              setIdleDelayDraft((current) => current === idleDraft ? null : current);
            }
            if (polarChanged) {
              await loadCombatState(rowName);
              if (succeeded) setPolarCombatDraft({});
            }
          } : undefined,
          // This form only carries the primary sietch's fields, so that is the
          // only partition whose draft the refresh may replace.
          writtenPartitionIds: rowName === "Survival_1" && primarySurvivalSietch
            ? writableSietchEdits(survivalSietchRows, sietchDrafts, sietchPasswordTouched, primarySurvivalSietch.partitionId)
              .map((sietch) => sietch.partitionId)
            : []
        }
      );
    }
  }
  function setMapModeDraft(map: string, savedMode: unknown, next: MapModeValue) {
    setMapModeDrafts((current) => {
      const drafts = { ...current };
      if (next === mapModeValue(savedMode)) delete drafts[map];
      else drafts[map] = next;
      return drafts;
    });
  }
  // Saves every unsaved run-mode pick as one task sequence. Only the mode is
  // written (memoryChanged: false); the result shows in the changes bar.
  async function saveMapModeChanges() {
    const changes = pendingModeChanges;
    if (!changes.length || modeSaveBlocked) return;
    const disabling = changes.filter((change) => change.to === "disabled");
    const confirmed = await confirmAction(changes.length === 1 ? `Save the run mode change for ${changes[0].label}?` : `Save ${changes.length} run mode changes?`, {
      title: "Save Mode Changes",
      confirmLabel: "Save Mode Changes",
      danger: disabling.length > 0,
      warning: disabling.length ? "Disabled maps stay offline and do not start for travel demand. Players on a running map that is disabled are disconnected when it stops." : undefined,
      details: changes.map((change) => ({ label: change.label, value: `${mapModeLabel(change.from)} → ${mapModeLabel(change.to)}`, tone: change.to === "disabled" ? "danger" : "accent" }))
    });
    if (!confirmed) return;
    const startupTargets: MapStartupTarget[] = [];
    const actions: MapsTaskAction[] = changes.map((change) => {
      const row = mapRows.find((item) => String(item.map || "") === change.map) || {};
      if (change.to === "always-on") {
        if (change.map === "PolarCap_1") {
          const alwaysOn = Math.max(1, Math.min(polarWorldCounts?.alwaysOn ?? 1, polarWorldCounts?.maximum ?? 1));
          for (let worldIndex = 0; worldIndex < alwaysOn; worldIndex++) {
            const world = polarPartitionRows[worldIndex];
            if (!world || !mapCanForceDespawn(world)) startupTargets.push({ map: change.map, worldIndex });
          }
        } else if (!mapCanForceDespawn(row)) {
          startupTargets.push({ map: change.map });
        }
      }
      return {
        label: `${change.label}: ${mapModeLabel(change.to)}`,
        run: () => mapsApi.saveMapSettings({
          map: change.map,
          mode: change.to,
          memory: memoryCliValue(memoryInputValue(String(row.memory || ""))),
          modeChanged: true,
          memoryChanged: false,
          running: mapRuntimeNeedsLiveApply(row.status),
          confirmation: "SAVE MAP SETTINGS"
        })
      };
    });
    await runTaskSequenceAndRefresh(
      actions,
      changes.length === 1 ? "Saving Mode Change" : `Saving ${changes.length} Mode Changes`,
      changes.length === 1 ? "Mode Change Saved" : "Mode Changes Saved",
      {
        resultScope: "modes",
        saveAcceptedMessage: changes.length === 1 ? `${changes[0].label} now runs as ${mapModeLabel(changes[0].to)}.` : `${changes.length} maps now use their new run modes.`,
        startupTargets: startupTargets.map((target) => captureMapStartup(serverPartitionRows, target)),
        taskKind: "save",
        memoryUpdates: [],
        // A failed step stops the sequence; picks that did not apply stay
        // listed so they can be saved again.
        onSettled: async (succeeded) => { if (succeeded) setMapModeDrafts({}); }
      }
    );
  }
  function survivalSietchActions({ includeActive, includePartitions, partitionId }: { includeActive: boolean; includePartitions: boolean; partitionId?: string }) {
    const actions: MapsTaskAction[] = [];
    let activeAction: MapsTaskAction | null = null;
    if (includeActive && activeSietches && activeSietchesDirty) {
      const requestedActive = Number(activeSietches);
      const currentActive = Number(currentActiveSietches) || survivalSietchRows.length;
      if (requestedActive > survivalSietchRows.length) {
        actions.push({
          label: `Creating ${requestedActive} available sietch dimensions`,
          run: () => updateSietches({ action: "set-max", map: "Survival_1", count: requestedActive, confirmation: "UPDATE SIETCHES" })
        });
      }
      activeAction = {
        label: requestedActive < currentActive
          ? `Despawning extra sietch${currentActive - requestedActive === 1 ? "" : "es"} and setting active sietches to ${requestedActive}`
          : `Activating ${requestedActive} sietch${requestedActive === 1 ? "" : "es"}`,
        run: () => updateSietches({ action: "set-active", map: "Survival_1", count: requestedActive, confirmation: "UPDATE SIETCHES" })
      };
    }
    if (includePartitions) {
      // The same helper the post-save refresh uses to decide which drafts it
      // may discard, so the two can never disagree about what was written.
      for (const sietch of writableSietchEdits(survivalSietchRows, sietchDrafts, sietchPasswordTouched, partitionId)) {
        const { draft, nameChanged, passwordChanged } = sietchDraftChanges(sietch, sietchDrafts, sietchPasswordTouched);
        const targetName = sietchTargetDisplayName(sietch, draft.displayName);
        if (nameChanged && passwordChanged) {
          actions.push({
            label: `Saving settings for ${targetName}`,
            run: () => updateSietches({ action: "set-settings", partitionId: sietch.partitionId, displayName: draft.displayName, password: draft.password, confirmation: "UPDATE SIETCHES" })
          });
          continue;
        }
        if (nameChanged) {
          actions.push({
            label: `Saving name for ${targetName}`,
            run: () => updateSietches({ action: "set-display", partitionId: sietch.partitionId, displayName: draft.displayName, confirmation: "UPDATE SIETCHES" })
          });
        }
        if (passwordChanged) {
          actions.push({
            label: `Saving password for ${targetName}`,
            run: () => updateSietches({ action: "set-password", partitionId: sietch.partitionId, password: draft.password, confirmation: "UPDATE SIETCHES" })
          });
        }
      }
    }
    if (activeAction) actions.push(activeAction);
    return actions;
  }
  async function saveSietchSettings(sietch: SietchRow) {
    if (!isSietchWriteTarget(sietch)) return onError(SIETCH_PARTITION_IDS_UNREADABLE);
    const parent = mapRows.find((row) => String(row.map || "") === "Survival_1") || {};
    const draft = sietchDrafts[sietch.partitionId] || { displayName: sietch.displayName, password: sietch.password };
    const originalMemory = memoryInputValue(partitionMemoryValue(memoryText, sietch.partitionId, String(parent.memory || "")));
    const memoryChanged = memory !== originalMemory;
    const running = mapRuntimeNeedsLiveApply(parent.status);
    const actions: MapsTaskAction[] = [];
    if (memoryChanged) {
      actions.push({
        label: `Saving RAM for ${sietch.displayName}`,
        run: () => mapsApi.saveMapSettings({
          map: "Survival_1",
          partitionId: sietch.partitionId,
          memory: memoryCliValue(memory),
          modeChanged: false,
          memoryChanged,
          running,
          confirmation: "SAVE MAP SETTINGS"
        })
      });
    }
    const sietchActions = survivalSietchActions({ includeActive: false, includePartitions: true, partitionId: sietch.partitionId });
    actions.push(...sietchActions);
    if (!actions.length) return;
    const willRestart = false;
    const confirmed = willRestart
      ? await confirmAction("Save these Sietch settings and restart this Sietch?", {
        title: "Restart Required",
        confirmLabel: "Save And Restart",
        details: [
          { label: "Sietch", value: sietch.displayName || `Partition ${sietch.partitionId}` },
          { label: "Impact", value: "Players in this Sietch will be disconnected.", tone: "danger" }
        ]
      })
      : await confirmAction(`Save settings for ${sietch.displayName || `partition ${sietch.partitionId}`}?`);
    if (confirmed) {
      const successMessage = sietchActions.length > 0
        ? "Sietch settings saved successfully. Changes may take a short time to appear in-game."
        : "Memory settings saved successfully.";
      await runTaskSequenceAndRefresh(actions, `Saving ${sietchTargetDisplayName(sietch, draft.displayName)} Settings`, "Sietch Saved", {
        saveAcceptedMessage: successMessage,
        startupTargets: sietchActions.length && serverPartitionRows.some((row) => row.partitionId === sietch.partitionId && mapCanForceDespawn(row))
          ? [captureMapStartup(serverPartitionRows, { map: "Survival_1", partitionId: sietch.partitionId })] : [],
        taskKind: "save",
        memoryUpdates: memoryChanged ? [{ map: "Survival_1", partitionId: sietch.partitionId, memory: memoryCliValue(memory) }] : [],
        resultTarget: mapResultTarget("Survival_1", sietch.partitionId),
        // Derived from sietchActions' own source, so a pending edit on any
        // other row -- including a fallback row the guard refused -- survives
        // this save's refresh.
        writtenPartitionIds: writableSietchEdits(survivalSietchRows, sietchDrafts, sietchPasswordTouched, sietch.partitionId)
          .map((row) => row.partitionId)
      });
    }
  }
  async function restartSietch(sietch: SietchRow, resultTarget: string) {
    if (!sietch.active) return;
    if (!isSietchWriteTarget(sietch)) return onError(SIETCH_PARTITION_IDS_UNREADABLE);
    const label = sietch.displayName || `Partition ${sietch.partitionId}`;
    const gated = await runGatedRestart({
      restartGate,
      label,
      note: "Players in this Sietch will be disconnected. Other Sietches will remain running.",
      details: [
        { label: "Sietch", value: label },
        { label: "Partition", value: sietch.partitionId }
      ],
      target: { partitionId: sietch.partitionId },
      dispatch: (opts) => mapsApi.restartSietch(sietch.partitionId, { ...opts, label })
    });
    if (gated.outcome === "cancelled") return;
    if (gated.outcome === "queued") {
      setMapsResultScope("maps");
      setMapsResultTarget(resultTarget);
      setMapsResult({ status: "succeeded", title: "Restart Queued", message: `${label} restart queued — see the Restart Queue panel in Admin Tools.` });
      return;
    }
    if (!gated.task) return;
    const task = gated.task;
    await runTaskAndRefresh(
      () => Promise.resolve({ task }),
      `Restarting ${label}`,
      `${label} Restarted`,
      { resultTarget, taskKind: "restart", startupTargets: [captureMapStartup(serverPartitionRows, { map: "Survival_1", partitionId: sietch.partitionId })] }
    );
  }
  async function applyDeepDesertLayout() {
    const instances = Number(deepDesertLayoutDraft) as 1 | 2 | 3;
    if (!singlePartition || (!layoutChanged && !roleChanged) || (editingSingle && !singleRole)) return;
    if (instances === 3 && !deepDesertThirdRoleKnown) return;
    const reducing = instances < deepDesertInstanceCount;
    const layoutName = instances === 1 ? "Single" : instances === 2 ? "Dual" : "Triple";
    if (!roleOnly && !(await confirmAction(`Apply the ${layoutName} Deep Desert layout?`, {
      title: "Deep Desert Layout",
      confirmLabel: "Apply Layout",
      danger: reducing,
      details: [
        { label: "Instances", value: `${deepDesertInstanceCount} → ${instances}` },
        ...(instances === 1 ? [{ label: "Single Instance", value: singleRole === "pvp" ? "PvP" : "PvE" }] : []),
        ...(instances === 3 ? [{ label: "Third Instance", value: deepDesertThirdRoleDraft === "pvp" ? "PvP" : "PvE" }] : []),
        { label: "Impact", value: "Overland will restart to load the updated Kanly layout. Only newly added, removed, or role-changed Deep Desert instances will be affected; unchanged instances stay online." },
        ...(reducing ? [{ label: "Safety", value: "A database safety backup will be created first." }] : []),
        ...(reducing ? [{ label: "Impact", value: "Removed instances must be empty and will be stopped before removal.", tone: "danger" as const }] : [])
      ]
    }))) return;
    if (instances === 1 && singleRole) {
      const partitionId = String(singlePartition.partitionId);
      let saved = false;
      await runTaskSequenceAndRefresh([{
        label: roleOnly ? "Saving Deep Desert Role" : "Applying Single Deep Desert Layout",
        run: () => mapsApi.updateDeepdesert({ instances, singleRole, fromInstances: deepDesertInstanceCount, confirmation: "UPDATE DEEP DESERT" })
      }], roleOnly ? "Saving Deep Desert Role" : "Applying Single Deep Desert Layout",
      roleOnly ? "Deep Desert Role Saved" : "Single Deep Desert Layout Applied", {
        saveAcceptedMessage: singleRole === "pvp" ? "PvP saved. The Deep Desert will use this role on its next start." : "PvE saved. The Deep Desert will use this role on its next start.",
        taskKind: "save",
        onSettled: async (succeeded) => { saved = succeeded; }
      });
      if (!saved) return;
      await loadCombatState("DeepDesert_1");
      setSingleRoleDraft(null);
      // A dynamic map can go idle while the save runs. Never start a dormant
      // partition to apply settings, or restart a different layout after a race.
      const status = await mapsApi.status().catch(() => null);
      const deserts = parseServerPartitionRows(String(status?.services?.stdout || "")).filter((row) => row.map === "DeepDesert_1");
      if (deserts.length === 1 && String(deserts[0].partitionId) === partitionId && mapCanForceDespawn(deserts[0])) {
        await respawnMap(deserts[0], "Deep Desert", "The role is saved. Restart this Deep Desert now to use it, or leave it for the next start.");
      }
      return;
    }
    await runTaskAndRefresh(
      () => mapsApi.updateDeepdesert({ instances, thirdRole: deepDesertThirdRoleDraft, confirmation: "UPDATE DEEP DESERT" }),
      `Applying ${layoutName} Deep Desert Layout`,
      `${layoutName} Deep Desert Layout Applied`,
      { startupTargets: serverPartitionRows.some((row) => row.map === "Overmap" && mapCanForceDespawn(row))
        ? modifierStartupTargets("map", "Overmap") : [] }
    );
    await Promise.all([
      loadCombatState("DeepDesert_1"),
      loadSietches({ preserveDrafts: true })
    ]);
  }
  async function saveMapPartitionMemory(map: string, row: Record<string, unknown>, label: string) {
    const parent = mapRows.find((item) => String(item.map || "") === map) || {};
    const partitionId = String(row.partitionId || "").trim();
    const originalMemory = memoryInputValue(partitionMemoryValue(memoryText, partitionId, String(parent.memory || ""), map));
    const memoryChanged = memory !== originalMemory;
    if (!memoryChanged || !partitionId) return;
    const running = mapRuntimeNeedsLiveApply(row.status || parent.status);
    if (!(await confirmAction(`Save memory settings for ${label}?`))) return;
    await runTaskAndRefresh(
      () => mapsApi.saveMapSettings({
        map,
        partitionId,
        memory: memoryCliValue(memory),
        modeChanged: false,
        memoryChanged,
        running,
        confirmation: "SAVE MAP SETTINGS"
      }),
      `Saving ${label} Settings`,
      map === "DeepDesert_1" ? "Deep Desert Saved" : "Map Settings Saved",
      { memoryUpdates: [{ map, partitionId, memory: memoryCliValue(memory) }], resultTarget: mapResultTarget(map, partitionId), taskKind: "save" }
    );
  }
  // held: the button itself was the confirmation; dialogs that add details stay.
  async function forceDespawnMap(row: Record<string, unknown>, held = false) {
    const rowName = String(row.map || "");
    if (!rowName || rowName === "Survival_1" || rowName === "Overmap") return;
    if (rowName === "DeepDesert_1" && deepDesertMultiEnabled) {
      const targets = [String(row.partitionId || row.partition || "").trim(), ...dynamicDeepDesertRows.map((deepRow) => String(deepRow.partitionId || "").trim())].filter(Boolean);
      const uniqueTargets = Array.from(new Set(targets));
      if (!uniqueTargets.length) return;
      if (!(await confirmAction("Force despawn all Deep Desert instances?"))) return;
      await runTaskSequenceAndRefresh(
        uniqueTargets.map((target) => ({ label: `Despawning Deep Desert partition ${target}`, run: () => mapsApi.despawn(target, "DESPAWN MAP") })),
        "Despawning Deep Desert Instances",
        "Deep Desert Instances Despawned",
        { resultTarget: mapResultTarget(rowName) }
      );
      return;
    }
    const polar = rowName === "PolarCap_1";
    if (!(held && !polar) && !(await confirmAction(polar
      ? "Force despawn all Polar Sink worlds? Players in every running world will disconnect. Always On worlds will start again automatically."
      : `Force despawn ${rowName}?`))) return;
    // A map row represents every dimension of that map. Passing its first
    // partition id only removed one dimension and made operators repeat the
    // action. The runtime map-name path intentionally drains all dimensions.
    const label = polar ? "All Polar Sink Worlds" : rowName;
    await runTaskAndRefresh(() => mapsApi.despawn(rowName, "DESPAWN MAP"), `Despawning ${label}`, `${label} Despawned`, { resultTarget: mapResultTarget(rowName) });
  }
  async function forceSpawnMap(row: Record<string, unknown>, direct = false) {
    const rowName = String(row.map || "").trim();
    if (!rowName || rowName === "Survival_1" || rowName === "Overmap") return;
    const target = String(row.partitionId || row.partition || rowName).trim();
    if (!target || !direct && !(await confirmAction(`Force spawn ${rowName}?`, { danger: false, confirmLabel: "Force Spawn" }))) return;
    await runTaskAndRefresh(() => mapsApi.spawn(target, "SPAWN MAP"), `Spawning ${rowName}`, `${rowName} Spawned`, {
      resultTarget: mapResultTarget(rowName),
      startupTargets: [captureMapStartup(serverPartitionRows, { map: rowName, partitionId: target === rowName ? undefined : target })]
    });
  }
  // Restart for a map with no managed service: Survival_1 and the Overmap have
  // their own restart paths, everything else only cycles by despawning and
  // respawning its partition. One task so a failed spawn cannot look like a
  // completed restart, and always by partition id -- a map name would let
  // spawn-server.sh pick the first unassigned partition instead.
  async function respawnMap(row: Record<string, unknown>, worldName?: string, restartNote?: string) {
    const rowName = String(row.map || "").trim();
    if (!rowName || rowName === "Survival_1" || rowName === "Overmap") return;
    const allPolarWorlds = rowName === "PolarCap_1" && !worldName;
    const partitionId = String(row.partitionId || row.partition || "").trim();
    if (!partitionId && !allPolarWorlds) return;
    const label = allPolarWorlds ? "All Polar Sink Worlds" : worldName || rowName;
    const resultTarget = mapResultTarget(rowName, worldName ? partitionId : "");
    const gated = await runGatedRestart({
      restartGate, label,
      target: allPolarWorlds ? { map: rowName } : { partitionId },
      note: allPolarWorlds ? "Each running Polar Sink world will restart in order. The next world waits until the previous one is ready." : restartNote,
      dispatch: (opts) => mapsApi.respawn(allPolarWorlds ? rowName : partitionId, "RESTART MAP", { ...opts, label, ...(worldName ? { map: rowName } : {}) })
    });
    if (gated.outcome === "cancelled") return;
    if (gated.outcome === "queued") {
      setMapsResultScope("maps");
      setMapsResultTarget(resultTarget);
      setMapsResult({ status: "succeeded", title: "Restart Queued", message: `${label} restart queued — see the Restart Queue panel in Admin Tools.` });
      return;
    }
    if (!gated.task) return;
    const task = gated.task;
    const startupTargets = allPolarWorlds
      ? polarPartitionRows.filter(mapCanForceDespawn).map((world) => ({ map: rowName, partitionId: String(world.partitionId) }))
      : [{ map: rowName, partitionId }];
    await runTaskAndRefresh(() => Promise.resolve({ task }), `Restarting ${label}`, `${label} Restarted`, {
      resultTarget, taskKind: "restart", startupTargets: startupTargets.map((target) => captureMapStartup(serverPartitionRows, target))
    });
  }
  async function forceDespawnMapPartition(map: string, row: Record<string, unknown>, label: string) {
    const partitionId = String(row.partitionId || "").trim();
    if (!partitionId) return;
    if (!(await confirmAction(`Force despawn ${label}?`))) return;
    await runTaskAndRefresh(() => mapsApi.despawn(partitionId, "DESPAWN MAP"), `Despawning ${label}`, `${label} Despawned`, { resultTarget: mapResultTarget(map, partitionId) });
  }
  async function forceSpawnMapPartition(map: string, row: Record<string, unknown>, label: string) {
    const partitionId = String(row.partitionId || "").trim();
    if (!partitionId) return;
    if (!(await confirmAction(`Force spawn ${label}?`, { danger: false, confirmLabel: "Force Spawn" }))) return;
    await runTaskAndRefresh(() => mapsApi.spawn(partitionId, "SPAWN MAP"), `Spawning ${label}`, `${label} Spawned`, {
      resultTarget: mapResultTarget(map, partitionId),
      startupTargets: [captureMapStartup(serverPartitionRows, { map, partitionId })]
    });
  }
  async function saveGame() {
    if (!userGameName || invalidGameDirty.length || !gameValuesReady) return;
    const scope = isUserGameGlobal ? "global" : effectiveUserGamePartitionId ? "partition" : "map";
    const map = isUserGameGlobal ? "Survival_1" : userGameName;
    const partitionId = isUserGameGlobal ? undefined : effectiveUserGamePartitionId || undefined;
    const targetSeq = modifierTargetSeqRef.current;
    const discardSeq = modifierDiscardSeqRef.current;
    const editsSince = (draft: Record<string, string>) => discardSeq === modifierDiscardSeqRef.current ? draft : undefined;
    const isCurrent = () => targetSeq === modifierTargetSeqRef.current;
    const choice = await confirmSettingsRestart("UserGame", settingsRestartTarget(scope, map, partitionId));
    if (choice === "cancel") return;
    await runTaskAndRefresh(
      () => mapsApi.saveUserSettings({ scope, map, partitionId, values: valuesForDirtyFields(gameValues, gameDraft, userGameFields), immediate: choice === "immediate", deferRestart: choice === "manual" }),
      `Saving ${isUserGameGlobal ? "Global" : userGameName} UserGame changes`,
      "UserGame Saved",
      { resultScope: "modifiers", startupTargets: choice === "immediate" ? modifierStartupTargets(scope, map, partitionId) : undefined, restartAcceptedMessage: "Changes saved successfully. The maps are restarting and should be back up soon." }
    );
    if (isCurrent()) await loadSelectedSettings(userGameName, partitionId, isCurrent, editsSince(gameDraft));
    await refreshDeferredRestartPending();
  }
  async function saveServerCustom() {
    if (!userGameName || invalidServerCustomDirty.length || !serverCustomValuesReady) return;
    const scope = isUserGameGlobal ? "serverCustomGlobal" : effectiveUserGamePartitionId ? "serverCustomPartition" : "serverCustomMap";
    const map = isUserGameGlobal ? "Survival_1" : userGameName;
    const partitionId = isUserGameGlobal ? undefined : effectiveUserGamePartitionId || undefined;
    const targetSeq = modifierTargetSeqRef.current;
    const discardSeq = modifierDiscardSeqRef.current;
    const editsSince = (draft: Record<string, string>) => discardSeq === modifierDiscardSeqRef.current ? draft : undefined;
    const isCurrent = () => targetSeq === modifierTargetSeqRef.current;
    const choice = await confirmSettingsRestart("ServerSettings", settingsRestartTarget(scope, map, partitionId));
    if (choice === "cancel") return;
    await runTaskAndRefresh(
      () => mapsApi.saveUserSettings({ scope, map, partitionId, values: valuesForDirtyFields(serverCustomValues, serverCustomDraft, serverCustomFields), immediate: choice === "immediate", deferRestart: choice === "manual" }),
      `Saving ${isUserGameGlobal ? "Global" : userGameName} Custom Settings`,
      "Custom Settings Saved",
      { resultScope: "modifiers", startupTargets: choice === "immediate" ? modifierStartupTargets(scope, map, partitionId) : undefined, restartAcceptedMessage: "Changes saved successfully. The affected maps are restarting and should be back up soon." }
    );
    if (isCurrent()) await loadSelectedServerCustomSettings(userGameName, partitionId, isCurrent, editsSince(serverCustomDraft));
    await refreshDeferredRestartPending();
  }
  async function saveSpiceFields() {
    if (invalidSpiceFieldsDirty.length || isUserGameOvermap) return;
    // Same derivation as saveGame() (MapsPanel.tsx's per-target UserGame
    // save), except "nothing selected" defaults to Global here instead of
    // saveGame()'s own early-return guard -- Spice Fields must still save at
    // Global scope with no Target chosen, matching PR #228's original UX.
    const spiceIsGlobal = isUserGameGlobal || !userGameName;
    const scope = spiceIsGlobal ? "global" : effectiveUserGamePartitionId ? "partition" : "map";
    const map = spiceIsGlobal ? "Survival_1" : userGameName;
    const partitionId = spiceIsGlobal ? undefined : effectiveUserGamePartitionId || undefined;
    const targetSeq = modifierTargetSeqRef.current;
    const discardSeq = modifierDiscardSeqRef.current;
    const editsSince = (draft: Record<string, string>) => discardSeq === modifierDiscardSeqRef.current ? draft : undefined;
    const choice = await confirmSettingsRestart("UserGame", settingsRestartTarget(scope, map, partitionId));
    if (choice === "cancel") return;
    await runTaskAndRefresh(
      () => mapsApi.saveUserSettings({ scope, map, partitionId, values: valuesForDirtyFields(spiceFieldValues, spiceFieldDraft, spiceFieldSettings), immediate: choice === "immediate", deferRestart: choice === "manual" }),
      `Saving ${spiceIsGlobal ? "Global" : userGameName} Spice Field settings`,
      "Spice Fields Saved",
      { resultScope: "modifiers", startupTargets: choice === "immediate" ? modifierStartupTargets(scope, map, partitionId) : undefined, restartAcceptedMessage: "Changes saved successfully. The maps are restarting and should be back up soon." }
    );
    // A target picked meanwhile has started its own Spice Field load, which
    // also drops any request issued before it.
    if (targetSeq === modifierTargetSeqRef.current) await loadSpiceFieldSettings(spiceIsGlobal ? undefined : userGameName, partitionId, editsSince(spiceFieldDraft));
    await refreshDeferredRestartPending();
  }
  async function saveRaw(kind: "engine" | "game") {
    // Raw UserEngine.ini is always the stack-wide profile; raw UserGame.ini
    // here always saves as the global profile too (scope: "global" below),
    // even though a specific map is selected for editing convenience -- so
    // neither has a map/partition to scope the online check to.
    const choice = await confirmSettingsRestart(kind === "engine" ? "UserEngine" : "UserGame");
    if (choice === "cancel") return;
    if (kind === "engine") {
      await runTaskAndRefresh(
        () => mapsApi.saveRawUserSettings({ scope: "engine", content: rawEngine, immediate: choice === "immediate", deferRestart: choice === "manual" }),
        "Saving UserEngine changes",
        "UserEngine Saved",
        {
          resultScope: "modifiers",
          startupTargets: choice === "immediate" ? modifierStartupTargets("engine") : undefined,
          restartAcceptedMessage: "Changes saved successfully. The maps are restarting and should be back up soon.",
          onRestartAccepted: () => setRawEngineOriginal(rawEngine)
        }
      );
      setRawEngineOriginal(rawEngine);
      await loadUserEngine();
      // The raw UserEngine.ini editor is the only console-driven path
      // that can change Port/IGWPort (the structured per-field editor
      // deliberately excludes them -- see engineFields' filter above),
      // so refresh the frontend's cached port values after every raw
      // UserEngine save, not just on next page load. See
      // api/serverPorts.ts's refreshServerPorts() for why this is
      // needed.
      await refreshServerPorts();
    } else {
      await runTaskAndRefresh(
        () => mapsApi.saveRawUserSettings({ scope: "global", map: userGameName || "Survival_1", partitionId: effectiveUserGamePartitionId || undefined, content: rawGame, immediate: choice === "immediate", deferRestart: choice === "manual" }),
        "Saving UserGame changes",
        "UserGame Saved",
        {
          resultScope: "modifiers",
          startupTargets: choice === "immediate" ? modifierStartupTargets("global") : undefined,
          restartAcceptedMessage: "Changes saved successfully. The maps are restarting and should be back up soon.",
          onRestartAccepted: () => setRawGameOriginal(rawGame)
        }
      );
      setRawGameOriginal(rawGame);
      if (userGameName) await loadSelectedSettings(userGameName, effectiveUserGamePartitionId || undefined);
    }
    await refreshDeferredRestartPending();
  }
  async function restoreRawGameDefaults() {
    if (userGameName) {
      const scope = isUserGameGlobal ? "global" : effectiveUserGamePartitionId ? "partition" : "map";
      const map = isUserGameGlobal ? "Survival_1" : userGameName;
      const partitionId = isUserGameGlobal ? undefined : effectiveUserGamePartitionId || undefined;
      if (!(await confirmAction(`Restore UserGame defaults for ${isUserGameGlobal ? "Global" : userGameName}${partitionId ? ` partition ${partitionId}` : ""}?`))) return;
      await runTaskAndRefresh(
        () => mapsApi.resetUserSettings({ scope, map, partitionId, confirmation: "RESTORE MAP DEFAULTS" }),
        "Restoring UserGame defaults",
        "UserGame Defaults Restored",
        {
          resultScope: "modifiers",
          startupTargets: modifierStartupTargets(scope, map, partitionId),
          restartAcceptedMessage: "Defaults restored successfully. The maps are restarting and should be back up soon.",
          onRestartAccepted: () => setRawGameOriginal(rawGame)
        }
      );
      await loadSelectedSettings(userGameName, partitionId);
      return;
    }
    if (!(await confirmAction("Restore all UserGame defaults? This removes custom UserGame overrides for maps and partitions."))) return;
    const defaultGameProfile = [
      "; UserGame.ini managed by Docker.",
      "; Edit this single file for all map and partition UserGame settings.",
      "; Docker applies the correct values to each server when maps start or restart.",
      ""
    ].join("\n");
    await runTaskAndRefresh(
      () => mapsApi.saveRawUserSettings({ scope: "global", map: "Survival_1", content: defaultGameProfile }),
      "Restoring all UserGame defaults",
      "UserGame Defaults Restored",
      {
        resultScope: "modifiers",
        startupTargets: modifierStartupTargets("global"),
        restartAcceptedMessage: "Defaults restored successfully. The maps are restarting and should be back up soon.",
        onRestartAccepted: () => setRawGameOriginal(defaultGameProfile)
      }
    );
    setRawGame(defaultGameProfile);
    setRawGameOriginal(defaultGameProfile);
    setGameValues({});
    setGameDraft({});
  }
  async function importIni(kind: "engine" | "game", file: File | null) {
    if (!file) return;
    const text = await file.text();
    if (kind === "engine") setRawEngine(text);
    else setRawGame(text);
  }
  function downloadIni(kind: "engine" | "game") {
    const text = kind === "engine" ? rawEngine : rawGame;
    const name = kind === "engine" ? "UserEngine.ini" : "UserGame.ini";
    downloadText(name, text);
  }
  async function downloadClientGameIni() {
    const map = !userGameName || isUserGameGlobal ? undefined : userGameName;
    const partitionId = !userGameName || isUserGameGlobal ? undefined : effectiveUserGamePartitionId;
    const result = await mapsApi.rawUserSettings("client-game", map, partitionId);
    downloadText("Game.ini", result.content || "");
  }
  // Stages defaults into the draft only -- nothing reaches the server until Save,
  // so this deliberately carries no restart warning. Covers every field on the tab,
  // not just the ones the active category/filter happens to show.
  async function resetAllToDefaults(kind: "engine" | "game") {
    const fields = kind === "engine" ? engineFields : userGameFields;
    if (!fields.length) return;
    const label = kind === "engine" ? "UserEngine" : "UserGame";
    const targetLabel = kind === "engine"
      ? (isEngineGlobal ? "Global" : `${engineMapName}${enginePartitionId ? ` partition ${enginePartitionId}` : ""}`)
      : (isUserGameGlobal ? "Global" : `${userGameName}${effectiveUserGamePartitionId ? ` partition ${effectiveUserGamePartitionId}` : ""}`);
    const confirmed = await confirmAction(`Sets every ${label} setting for ${targetLabel} back to its default value in the form below.`, {
      title: `Restore ${label} Defaults`,
      confirmLabel: "Restore Defaults",
      cancelLabel: "Cancel",
      danger: false,
      details: [
        { label: "Settings", value: `${fields.length}, including any hidden by your current category or filter` },
        { label: "Target", value: targetLabel }
      ],
      warning: "Nothing is written yet. Press Save to apply, or Discard Changes to undo."
    });
    if (!confirmed) return;
    const defaults = Object.fromEntries(fields.map((field) => [field.id, field.default ?? ""]));
    if (kind === "engine") setEngineDraft((current) => ({ ...current, ...defaults }));
    else setGameDraft((current) => ({ ...current, ...defaults }));
  }
  async function downloadClientEngineIni() {
    const map = isEngineGlobal ? undefined : engineMapName;
    const partitionId = isEngineGlobal ? undefined : enginePartitionId || undefined;
    const result = await mapsApi.rawUserSettings("client-engine", map, partitionId);
    downloadText("Engine.ini", result.content || "");
  }
  async function openFiles() {
    if (!modifierSettingsLoaded) return;
    await loadUserEngine();
    const raw = await mapsApi.rawUserSettings("game");
    setRawGame(raw.content || "");
    setRawGameOriginal(raw.content || "");
    setTool("files");
  }
  function closeMap() {
    setIdleDelayDraft(null);
    setSelectedMapName("");
    setSelectedPartitionId("");
  }
  // Opens a map, or another part of the one that is open. An open Sietch or
  // instance gives way to its map when a part of the whole map is chosen.
  function openMap(row: Record<string, unknown>, origin: HTMLElement | null, section: MapSection = "overview") {
    const name = String(row.map || "");
    if (selectedMapName !== name) {
      setEditOrigin(origin);
      selectMap(row);
    } else if (section !== "places" && selectedPartitionId && /^(Survival_1|PolarCap_1|DeepDesert_)/i.test(name)) {
      setSelectedPartitionId("");
      setMemory(memoryInputValue(String(row.memory || "")));
    }
    setMapSection(section);
    if (section === "modifiers") void run(() => openMapModifiers(name));
  }
  // The whole map where it has its own values, otherwise its first partition.
  async function openMapModifiers(map: string) {
    const targets = userGameTargets.filter((target) => target.map === map);
    if (!targets.length || targets.some((target) => target.key === modifierTargetKey)) return;
    await selectModifierTarget((targets.find((target) => !target.partitionId) || targets[0]).key);
  }
  function openModifiersFor(map: string) {
    setTool("modifiers");
    void run(() => map ? openMapModifiers(map) : selectModifierTarget(settingsTargetKey("__global__", "")));
  }
  async function restartOvermap() {
    const gated = await runGatedRestart({ restartGate, label: "Overmap", target: serviceRestartTarget("overmap"), dispatch: (opts) => serverApi.restartService("overmap", opts) });
    if (gated.outcome === "cancelled") return;
    const resultTarget = mapResultTarget("Overmap");
    if (gated.outcome === "queued") {
      setMapsResultScope("maps");
      setMapsResultTarget(resultTarget);
      setMapsResult({ status: "succeeded", title: "Restart Queued", message: "Overmap restart queued — see the Restart Queue panel in Admin Tools." });
      return;
    }
    if (!gated.task) return;
    const task = gated.task;
    await runTaskAndRefresh(() => Promise.resolve({ task }), "Restarting Overmap", "Overmap Restarted", { resultTarget, taskKind: "restart", startupTargets: [captureMapStartup(serverPartitionRows, { map: "Overmap" })] });
  }
  const modifiersAvailable = modifierSettingsLoaded;
  const runtimeParallelismValue = runtimeSettings?.alwaysOnStartupParallelism ?? 1;
  const runtimeParallelismMax = alwaysOnParallelismLimit(runtimeSettings, hostMemoryProtection, hostMemoryReserveMode, hostMemoryReserve);
  const startupParallelismDirty = Boolean(runtimeSettings) && (Number(startupParallelism) !== runtimeParallelismValue
    || hostMemoryProtection !== runtimeSettings?.hostMemoryProtectionEnabled
    || (hostMemoryReserveMode === "custom") !== Boolean(runtimeSettings?.hostMemoryReserveConfigured)
    || hostMemoryReserveMode === "custom" && Number(hostMemoryReserve) !== runtimeSettings?.hostMemoryReserveGiB);
  // One modifier editor for every place it opens in: all maps, or one map's card.
  const modifierTopicTabs: { id: ModifierTopicId | "all" | "changed"; label: string; count?: number }[] = (() => {
    const present = MODIFIER_TOPIC_LABELS.filter(([id]) => modifierTopicSummaries.some((group) => group.topic === id));
    const current = modifierQuickFilter === "changed" ? "changed" : activeModifierTopic;
    const main = present.slice(0, 3);
    const extra = present.find(([id]) => id === current && !main.some(([known]) => known === id)) || (current === "all" ? ["all", "All"] as const : present[3]);
    return [{ id: "changed", label: "Changed", count: modifierEntries.filter(({ field }) => modifierChanged(field)).length }, ...[...main, ...(extra ? [extra] : [])].map(([id, label]) => ({ id, label }))];
  })();
  const showModifierTopic = (id: ModifierTopicId | "all" | "changed") => { setModifierFilter(""); setModifierQuickFilter(id === "changed" ? "changed" : "all"); setModifierTopic(id === "changed" ? "all" : id); };
  const modifierValuesLoading = !engineValuesReady || !gameValuesReady || !serverCustomValuesReady || (!isUserGameOvermap && !spiceFieldValuesReady);
  const modifierInvalid = dirtyModifierSources.some((source) => source.invalid.length > 0);
  const saveOf = (source: ModifierSourceState["source"]) => source === "engine" ? { run: saveEngine, blocked: !engineValuesReady } : source === "game" ? { run: saveGame, blocked: invalidGameDirty.length > 0 || !gameValuesReady } : source === "serverCustom" ? { run: saveServerCustom, blocked: invalidServerCustomDirty.length > 0 || !serverCustomValuesReady } : { run: saveSpiceFields, blocked: isUserGameOvermap || invalidSpiceFieldsDirty.length > 0 || !spiceFieldValuesReady };
  const modifierResult = mapsResult && mapsResultScope === "modifiers" ? <div className="maps-result-slot"><HomeTaskResultCard result={mapsResult} /></div> : null;
  const restartPending = deferredRestartPending.pending ? <div className="sp-note sp-maps-pending" role="status"><Clock size={17} aria-hidden="true" /><span>{deferredRestartPending.label || "Settings"} saved — apply at the next battlegroup restart.</span><button type="button" className="sp-btn sm" onClick={() => run(restartBattlegroupForDeferredSettings)}>Restart Battlegroup</button></div> : null;
  function modifierEditor(map: string) {
    if (!modifiersAvailable) return modifierSettingsFailed
      ? <p className="sp-note bad" role="status">Modifier settings could not be loaded. <button type="button" className="sp-btn sm" onClick={() => run(loadInitialModifierSettings)}>Retry</button></p>
      : <LoadingStatus label="Loading Modifier Settings" />;
    const targets = map ? userGameTargets.filter((target) => target.map === map) : userGameTargets;
    // Unsaved edits of another target keep the editor there until they are dealt with.
    if (map && !targets.some((target) => target.key === modifierTargetKey)) return <div className="sp-note"><span>The editor still holds {modifierTargetLabel}.</span><button type="button" className="sp-btn sm" disabled={!targets.length} onClick={() => run(() => openMapModifiers(map))}>Switch to This Map</button></div>;
    const rest = MODIFIER_TOPIC_LABELS.filter(([id]) => modifierTopicSummaries.some((group) => group.topic === id) && !modifierTopicTabs.some((tab) => tab.id === id));
    return <section className="sp-stack sp-maps-mods" aria-label="Gameplay modifiers">
      <div className="sp-maps-mod-tools">
        <div className="sp-maps-topics"><Segments label="Modifier Topics" value={modifierFilter.trim() ? "" : modifierQuickFilter === "changed" ? "changed" : activeModifierTopic} onChange={(id) => showModifierTopic(id as ModifierTopicId)} items={modifierTopicTabs} />
          <MenuButton className="ghost" text="More Topics" label="More Topics" items={[...rest.map(([id, label]) => ({ label, note: `${modifierTopicSummaries.find((group) => group.topic === id)?.entries.length || 0} modifiers`, run: () => showModifierTopic(id) })), "-", { label: "All Modifiers", note: `${modifierEntries.length} modifiers`, checked: activeModifierTopic === "all" && modifierQuickFilter === "all", run: () => showModifierTopic("all") }, { label: "Needs Client Config", checked: modifierQuickFilter === "client", run: () => { setModifierTopic("all"); setModifierQuickFilter(modifierQuickFilter === "client" ? "all" : "client"); } }]} /></div>
        <SearchExpand label="Search Modifiers" width={230} value={modifierFilter} onChange={setModifierFilter} />
      </div>
      {map && targets.length > 1 && <label className="sp-maps-target">Applies To<select value={modifierTargetKey} onChange={(event) => run(() => selectModifierTarget(event.target.value))}>{targets.map((target) => <option key={target.key} value={target.key}>{target.label}</option>)}</select></label>}
      {modifierResult}
      <div className="sp-maps-mod-list">
        {isUserGameOvermap && (activeModifierTopic === "all" || activeModifierTopic === "resources") && <p className="muted modifier-note"><Info size={14} aria-hidden="true" /> Overmap doesn&apos;t host spice fields, so Spice Field settings are not shown for this target.</p>}
            {schema && modifierValuesLoading && (modifierValuesFailed
              ? <p className="sp-note bad" role="status">Some modifier values could not be loaded. Changes to unavailable settings cannot be saved.</p>
              : <><LoadingStatus label={`Loading Modifier Values for ${modifierTargetLabel}`} /> <span className="muted">Saving is available once they have loaded.</span></>)}
            {!schema ? <LoadingStatus label="Loading Settings Schema" />
              : !modifierEntries.length ? <div className="empty">No modifiers available for this target.</div>
              : !visibleModifierEntries.length ? <div className="empty">{modifierQuickFilter === "changed" && !modifierFilter.trim() ? "Every setting here is at its default value." : modifierQuickFilter === "client" && !modifierFilter.trim() ? "No setting here needs client configuration." : "No modifiers match your search."} <button type="button" className="secondary" onClick={clearModifierFilters}>Show All Modifiers</button></div>
              : visibleModifierGroups.map((group) => <section className="modifier-topic-group" key={group.topic} aria-labelledby={`modifier-topic-${group.topic}`}>
                <header>
                  <h3 id={`modifier-topic-${group.topic}`}>{group.label}</h3>
                  <span className="muted">{group.entries.length} setting{group.entries.length === 1 ? "" : "s"}</span>
                  <span className="modifier-topic-sources" title="Files these settings are saved to">{[...new Set(group.entries.map((entry) => modifierSourceById.get(entry.field.id)?.file))].join(" · ")}</span>
                </header>
                {group.topic === customSettingsNoteTopic && <p className="muted modifier-note"><Info size={14} aria-hidden="true" /> Custom Settings are official Patch 1.5 settings stored in <code>Saved/Config/LinuxServer/ServerCustomSettings.ini</code>. Dune Docker keeps <code>DifficultyLevel=Custom</code> and preserves unmanaged file values.</p>}
                {group.entries.some((entry) => entry.source === "spice") && <p className="muted modifier-note"><Info size={14} aria-hidden="true" /> Patch 1.5 removed the old per-map and per-size active-field caps and spawn weights; the Spice Field settings here are the supported controls that remain.</p>}
                {group.topic === "combat" && group.entries.some(({ field }) => COMBAT_SETTING_IDS.includes(field.id)) && <CombatSettingsNotice row={selectedCombatSettings} hasUnsavedChanges={gameDirty.length > 0 || serverCustomDirty.length > 0} />}
                <SettingsCardGrid fields={group.entries.map((entry) => entry.field)} values={modifierValues} onChange={changeModifier} viewMode={modifierViewMode} matchRegionControls={[
                  { fieldId: CORIOLIS_CYCLE_START_HOUR_FIELD_ID, enabled: coriolisHour.matchesRegion, available: coriolisHourMatchRegionAvailable, regionLabel: serverRegion, regionValueLabel: coriolisHourRegionValueLabel(coriolisHour.regionValue), onToggle: coriolisHour.setManualOverride },
                  { fieldId: CORIOLIS_CYCLE_START_DAY_FIELD_ID, enabled: coriolisDay.matchesRegion, available: coriolisDayMatchRegionAvailable, regionLabel: serverRegion, regionValueLabel: coriolisDayRegionValueLabel(coriolisDay.regionValue), onToggle: coriolisDay.setManualOverride }
                ]} />
              </section>)}
      </div>
      {dirtyModifierSources.length > 0 && <div className="sp-maps-save" role="region" aria-label="Unsaved modifier changes">
        <span><strong>{modifierDirtyCount} Unsaved Change{modifierDirtyCount === 1 ? "" : "s"}</strong><small>{modifierInvalid ? "Enter a supported value within the displayed range before saving." : `For ${modifierTargetLabel}. Takes effect after a restart.`}</small></span>
        <button type="button" className="sp-btn sm ghost" disabled={savingModifier} title={savingModifier ? "Available once the running save has finished." : undefined} onClick={discardModifierDrafts}>Discard Changes</button>
        {/* Each settings file is saved on its own, with its own restart question. */}
        {dirtyModifierSources.map((source) => { const save = saveOf(source.source); return <button type="button" key={source.source} className="sp-btn sm primary" title={`Save ${source.label}`} disabled={save.blocked || savingModifier} onClick={() => run(() => saveModifierSource(save.run))}><Save size={15} aria-hidden="true" />{dirtyModifierSources.length === 1 ? "Save Changes" : `Save ${source.label}`}</button>; })}
      </div>}
      <details className="sp-more"><summary>More Options</summary><div className="sp-stack-s sp-maps-mod-options">
        {!map && <label className="compact-select modifier-scope-select">Applies To<select value={modifierTargetKey} onChange={(event) => run(() => selectModifierTarget(event.target.value))}>{targets.map((target) => <option key={target.key} value={target.key}>{target.label}</option>)}</select></label>}
        <div className="sp-flex"><span className="muted">For players' own files:</span><InfoTooltip id="client-ini-download-help" label="About Client Configuration Downloads" portal>Some modifiers must match on the server and each player&apos;s client. Save changes first, then close Dune: Awakening and back up the existing files. Merge the generated Game.ini and Engine.ini sections into their matching files under Saved/Config/Windows. Only non-default settings known to require client configuration are included.</InfoTooltip>
          <button className="settings-download-button" type="button" title={!isEngineGlobal ? "Download client Engine.ini for the selected target" : "Download client Engine.ini for global values"} onClick={() => run(downloadClientEngineIni)}><Download size={16} /> Engine.ini{clientIniCounts.engine === null ? "" : ` (${clientIniCounts.engine})`}</button>
          <button className="settings-download-button" type="button" title={!isUserGameGlobal ? "Download client Game.ini for the selected target" : "Download client Game.ini for global values"} onClick={() => run(downloadClientGameIni)}><Download size={16} /> Game.ini{clientIniCounts.game === null ? "" : ` (${clientIniCounts.game})`}</button></div>
        <button type="button" className="sp-btn sm" aria-pressed={modifierViewMode === "list"} onClick={() => setModifierViewMode(modifierViewMode === "list" ? "grid" : "list")}>{modifierViewMode === "list" ? "Show Sliders" : "Show Setting Keys"}</button>
            <div className="modifier-defaults-row">
              <span className="muted">Restore defaults for {modifierTargetLabel}:</span>
              <button className="settings-reset-all-button" disabled={!engineFields.length} title="Set every UserEngine setting back to its default value" onClick={() => run(() => resetAllToDefaults("engine"))}>UserEngine</button>
              <button className="settings-reset-all-button" disabled={!userGameFields.length} title="Set every UserGame setting back to its default value" onClick={() => run(() => resetAllToDefaults("game"))}>UserGame</button>
              <button className="settings-reset-all-button" disabled={!serverCustomFields.length} title="Set every Custom Setting back to its default value" onClick={() => setServerCustomDraft(Object.fromEntries(serverCustomFields.map((field) => [field.id, field.default ?? ""])))}>Custom Settings</button>
              <button className="settings-reset-all-button" disabled={isUserGameOvermap || !spiceFieldSettings.length} title="Set every Spice Field setting back to its default value" onClick={() => setSpiceFieldDraft(Object.fromEntries(spiceFieldSettings.map((field) => [field.id, field.default ?? ""])))}>Spice Fields</button>
            </div>
      </div></details>
    </section>;
  }

  /* ---------- One map: a picture card, or a line of its group ---------- */
  const online = (map: string) => (onlinePlayers || []).filter((player) => normalizeMapKey(player.map || partitionMaps.get(player.partitionId) || "") === normalizeMapKey(map));
  function renderMap(row: (typeof overviewRows)[number], large = false) {
        const rowName = String(row.map || "");
        const isSurvivalRow = rowName === "Survival_1";
        const isDeepDesertRow = /^DeepDesert_/i.test(rowName);
        const isPolarRow = rowName === "PolarCap_1";
        const requiresFreshProcess = isFreshProcessMap(rowName);
        const isSelected = selectedMapName === rowName && (!(isSurvivalRow || isDeepDesertRow || isPolarRow) || !selectedPartitionId);
        const savedIdleDelay = String(mapIdle?.overrides[rowName] ?? "");
        const idleDelay = idleDelayDraft?.map === rowName ? idleDelayDraft.value : savedIdleDelay;
        const idleDelayEditable = isSelected && allowsIdleDelay(rowName, modeDraft) ? mapIdle : null;
        const mapSettingsDirty = isSelected && ((modeDraft !== modeInputValue(String(row.mode || "")) && String(row.mode) !== "Core Map") || memory !== memoryInputValue(String(row.memory || "")) || (idleDelayEditable && idleDelay !== savedIdleDelay) || (isSurvivalRow && (activeSietchesDirty || primarySietchDirty)) || (isPolarRow && polarWorldsDirty));
        const primaryDraft = primarySurvivalSietch ? sietchDrafts[primarySurvivalSietch.partitionId] || { displayName: primarySurvivalSietch.displayName, password: primarySurvivalSietch.password } : undefined;
        const { displayStatus, primaryPartitionId, primaryDeepDesertPartition, polarWorlds, deepWorlds, sietchWorlds, memoryRow } = row.runtime;
        const primaryPolarWorld = polarWorlds[0];
        const polarHasChildren = polarWorlds.length > 1;
        const resolvedPrimaryDeepDesertCombatRow = isDeepDesertRow && primaryDeepDesertPartition
          ? combatStateByMap["DeepDesert_1"]?.partitions.find((p) => p.partitionId === String(primaryDeepDesertPartition.partitionId || "")) || null
          : null;
        const primaryDeepDesertCombatRow = isDeepDesertRow && primaryDeepDesertPartition
          ? deepDesertLayoutCombatRow(primaryDeepDesertPartition, resolvedPrimaryDeepDesertCombatRow, deepDesertLayoutConfiguring, deepDesertThirdRoleDraft, editingSingle ? singleRole : savedSingleRole)
          : null;
        const primaryDeepDesertName = isDeepDesertRow && primaryDeepDesertPartition
          ? deepDesertPartitionName(primaryDeepDesertPartition, primaryDeepDesertCombatRow)
          : undefined;
        const primarySietchCombatRow = isSurvivalRow && primarySurvivalSietch
          ? combatStateByMap["Survival_1"]?.partitions.find((partition) => partition.partitionId === primarySurvivalSietch.partitionId) || null
          : null;
        const canForceDespawn = isPolarRow
          ? polarWorlds.some((world) => mapCanForceDespawn(world))
          : isDeepDesertRow && deepDesertMultiEnabled
          ? [{ status: displayStatus }, ...deepWorlds].some(mapCanForceDespawn)
          : mapCanForceDespawn({ ...row, status: displayStatus });
        const canForceSpawn = !canForceDespawn && mapCanForceSpawn({ ...row, status: displayStatus });
        const deepDesertLayoutResultActive = Boolean(mapsResult && mapsResultScope === "maps" && isDeepDesertLayoutResult(mapsResult));
        const rowTarget = mapResultTarget(rowName);
        const rowTaskQueueState = mapsTaskQueueStates[rowTarget];
        const polarChildBusy = isPolarRow && polarWorlds.some((world) => Boolean(mapsTaskQueueStates[mapResultTarget(rowName, world.partitionId)]));
        const rowResultActive = mapsResultTarget === rowTarget;
        const rowMapSettingsResultActive = Boolean(rowResultActive && mapsResult && mapsResultScope === "maps" && isMapSettingsResult(mapsResult));
        const rowSietchRestartResultActive = Boolean(rowResultActive && mapsResult && mapsResultScope === "maps" && isSietchRestartResult(mapsResult));
        const rowForceDespawnResultActive = Boolean(rowResultActive && mapsResult && mapsResultScope === "maps" && isForceDespawnResult(mapsResult) && !rowMapSettingsResultActive && !isDeepDesertLayoutResult(mapsResult));
        const rowForceSpawnResultActive = Boolean(rowResultActive && mapsResult && mapsResultScope === "maps" && isForceSpawnResult(mapsResult));
        const primaryCombat = isPolarRow ? primaryPolarWorld?.combat : isDeepDesertRow ? primaryDeepDesertCombatRow : primarySietchCombatRow;
        const instanceName = primaryDeepDesertPartition
          ? deepDesertRowName(primaryDeepDesertName, primaryDeepDesertPartition)
          : isPolarRow && polarHasChildren ? "World 1" : undefined;
        const mode = mapModeValue(row.mode);
        const idleObservations = allowsIdleDelay(rowName, mode) || mode === "overmap-active"
          ? mapIdle?.countdowns.filter(({ map, partitionId }) =>
            map === rowName && (playersOnPartition(partitionId) ?? 0) === 0 &&
            !polarWorlds.some((world) => world.partitionId === partitionId && world.pinned)
          ) || [] : [];
        function renderMapOccupancy(count: number | null, partitionId?: string) {
          const observations = partitionId ? idleObservations.filter((sample) => sample.partitionId === partitionId) : idleObservations;
          const showPartition = !partitionId && (observations.length > 1 || Boolean(count) || observations[0]?.partitionId !== primaryPartitionId);
          return <>
            {(!observations.length || showPartition) && <MapPlayerCount count={count} />}
            {observations.map((observation) => <MapIdleCountdown key={observation.partitionId} observation={observation} clockOffset={mapIdle?.clockOffset ?? 0} showPartition={showPartition} />)}
          </>;
        }

        const world = isWorldMap(rowName), label = friendlyMapName(rowName);
        const opened = world && selectedMapName === rowName, childOpen = opened && Boolean(selectedPartitionId) && !isSelected;
        const section: MapSection = childOpen ? "places" : mapSection;
        const inMemory = !world || section === "memory", inPlaces = !world || section === "places";
        const up = mapCanForceDespawn({ status: displayStatus });
        const placeName = isSurvivalRow ? "Sietches" : isDeepDesertRow ? "Instances" : isPolarRow ? "Worlds" : "";
        const placeCount = 1 + polarWorlds.slice(1).length + deepWorlds.length + sietchWorlds.length;
        const busy = Boolean(rowTaskQueueState) || polarChildBusy;
        const limit = memoryRow ? memoryValueToBytes(String((isPolarRow ? "" : row.memory) || "")) || memoryRow.limitBytes : 0;
        const occupancy = canForceDespawn ? renderMapOccupancy((isSurvivalRow || isDeepDesertRow || (isPolarRow && polarHasChildren)) && primaryPartitionId ? playersOnPartition(primaryPartitionId) : playersOnMap(rowName), (isSurvivalRow || isDeepDesertRow || isPolarRow) ? primaryPartitionId || undefined : undefined) : null;
        const name = <div className="map-name-cell"><MapDisplayName mapId={rowName} hideMapId={isPolarRow} instanceName={instanceName} sietch={isSurvivalRow ? primarySurvivalSietch : null} draft={isSurvivalRow ? primaryDraft : undefined} combatState={primaryCombat?.configuredState || (isSurvivalRow || isDeepDesertRow || primaryPolarWorld ? "UNKNOWN" : undefined)} combatRestartRequired={Boolean(primaryCombat?.configurationDrift)} /></div>;
        const panel = <div className="maps-overview-table sp-maps-editor">
            <section className="inline-edit-panel">
              {(!world || isSurvivalRow && inPlaces) && <KeyValueGrid items={[["Last Restart", mapRestartReading(restartHistory, rowName, primaryPartitionId, true)], ...(isSurvivalRow && primarySurvivalSietch ? [["Password", primarySurvivalSietch.passwordSet ? "Set" : "Not Set"] as [string, unknown]] : [])]} />}
              {requiresFreshProcess
                ? <p className="muted">{rowName === "CB_Overland_S_06"
                  ? <>Smuggler&apos;s Run stays Dynamic so its instance is retired as soon as it becomes empty and the next visit starts with fresh vehicle permissions.</>
                  : <>This story map stays Dynamic so its completed instance is retired and the next visit starts in a fresh server process.</>}</p>
                : isVehicleDeployMap(rowName) && <p className="muted">Vehicle-deploy Overland maps use Overmap Active instead of Always On by default to avoid vehicle ownership restore races during startup.</p>}
              {world && inMemory && <div className="sp-cols sp-maps-limits">
                <section className="sp-stack-s"><div className="sp-flex between"><label htmlFor={`${worldFieldId}-memory`}>{isPolarRow ? "Memory per World" : "Memory Limit"}</label><span className="sp-maps-exact"><input id={`${worldFieldId}-memory`} type="number" min="0.01" step="0.01" inputMode="decimal" value={memory} onChange={(event) => setMemory(event.target.value)} placeholder="8" /> GB</span></div>
                  <input type="range" min="1" max={Math.max(32, Math.ceil(Number(memory) || 0))} step="1" value={Number(memory) || 1} style={{ "--p": `${Math.min(100, ((Number(memory) || 1) - 1) / (Math.max(32, Math.ceil(Number(memory) || 0)) - 1) * 100)}%` } as CSSProperties} aria-label="Memory in GB, Slider" onChange={(event) => setMemory(event.target.value)} />
                  <p className={`sp-small ${memoryRow && !isPolarRow && Number(memory) * 1024 ** 3 < memoryRow.usedBytes ? "sp-bad" : "muted"}`}>{!memoryRow ? "Applies when the map starts." : !isPolarRow && Number(memory) * 1024 ** 3 < memoryRow.usedBytes ? `Below the ${formatGiB(memoryRow.usedBytes)} in use now. The map could crash.` : `Uses ${formatGiB(memoryRow.usedBytes)} now.`}</p></section>
                {idleDelayEditable && <section className="sp-stack-s"><div className="sp-flex between"><label htmlFor={`${worldFieldId}-idle`}>Idle Unload Delay</label><span className="sp-maps-exact"><input id={`${worldFieldId}-idle`} type="number" min="30" max="3600" step="1" inputMode="numeric" value={idleDelay} placeholder={String(idleDelayEditable.defaultSeconds)} onChange={(event) => setIdleDelayDraft({ map: rowName, value: event.target.value })} /> Seconds</span></div>
                  <input type="range" min="30" max="3600" step="30" value={Number(idleDelay || idleDelayEditable.defaultSeconds)} style={{ "--p": `${Math.max(0, (Number(idleDelay || idleDelayEditable.defaultSeconds) - 30) / 3570 * 100)}%` } as CSSProperties} aria-label="Idle Unload Delay in Seconds, Slider" onChange={(event) => setIdleDelayDraft({ map: rowName, value: event.target.value })} />
                  <p className="sp-small muted">How long an empty map waits before it stops. Leave the number empty to use the server default.{isPolarRow && modeDraft === "always-on" ? " This delay applies to extra worlds." : ""}</p></section>}
              </div>}
              <div className="action-line" hidden={!inMemory && isDeepDesertRow}>
                {!world && <><label className="memory-number-field">Memory<input type="number" min="0.01" step="0.01" inputMode="decimal" value={memory} onChange={(event) => setMemory(event.target.value)} placeholder="8" /></label>
                <span className="unit-label">GB</span></>}
                {!world && idleDelayEditable && <div className="polar-world-field map-idle-field">
                  <div className="polar-world-field-heading">
                    <label htmlFor={`${worldFieldId}-idle`}>Idle Unload Delay</label>
                    <InfoTooltip id={`${worldFieldId}-idle-help`} label="About Idle Unload Delay" portal>
                      Leave blank to use the server default. {isPolarRow && modeDraft === "always-on" && "This delay applies to extra worlds."}
                    </InfoTooltip>
                  </div>
                  <div className="map-idle-input">
                    <input id={`${worldFieldId}-idle`} type="number" min="30" max="3600" step="1" inputMode="numeric" value={idleDelay} placeholder={String(idleDelayEditable.defaultSeconds)} onChange={(event) => setIdleDelayDraft({ map: rowName, value: event.target.value })} />
                    <span className="unit-label">Seconds</span>
                  </div>
                </div>}
                {inPlaces && isSurvivalRow && <label className="memory-number-field">Active Sietches<input type="number" min="1" max="64" step="1" value={activeSietches} onChange={(event) => setActiveSietches(event.target.value)} /></label>}
                {inPlaces && isPolarRow && polarWorldCounts && <>
                  <div className="polar-world-field">
                    <div className="polar-world-field-heading"><label htmlFor={`${worldFieldId}-maximum`}>Maximum Worlds</label></div>
                    <input id={`${worldFieldId}-maximum`} type="number" min="1" max="64" step="1" value={polarWorldDraft.maximum} onChange={(event) => setPolarWorldDraft({ ...polarWorldDraft, maximum: event.target.value })} />
                  </div>
                  {modeDraft === "always-on" && <div className="polar-world-field">
                    <div className="polar-world-field-heading">
                      <label htmlFor={`${worldFieldId}-always-on`}>Always On Worlds</label>
                      <InfoTooltip id={`${worldFieldId}-help`} label="About Always On Worlds" portal>Always On Worlds stay running. Extra worlds start on demand and stop when idle.</InfoTooltip>
                    </div>
                    <input id={`${worldFieldId}-always-on`} type="number" min="1" max={polarWorldDraft.maximum} step="1" value={polarWorldDraft.alwaysOn} onChange={(event) => setPolarWorldDraft({ ...polarWorldDraft, alwaysOn: event.target.value })} />
                  </div>}
                </>}
                {inPlaces && isSurvivalRow && primarySurvivalSietch && primarySietchDraft && <label>Name<input value={primarySietchDraft.displayName} placeholder="Default name" onChange={(event) => setSietchDrafts({ ...sietchDrafts, [primarySurvivalSietch.partitionId]: { ...primarySietchDraft, displayName: event.target.value } })} /></label>}
                {inPlaces && isSurvivalRow && primarySurvivalSietch && primarySietchDraft && <label>Password<SecretInput value={sietchPasswordInputValue(primarySurvivalSietch, primarySietchDraft, Boolean(sietchPasswordTouched[primarySurvivalSietch.partitionId]))} placeholder={passwordPlaceholder(sietchHasPassword(primarySurvivalSietch, primarySietchDraft))} onFocus={(event) => { if (!sietchPasswordTouched[primarySurvivalSietch.partitionId] && primarySurvivalSietch.passwordSet) event.currentTarget.select(); }} onChange={(event) => { setSietchPasswordTouched({ ...sietchPasswordTouched, [primarySurvivalSietch.partitionId]: true }); setSietchDrafts({ ...sietchDrafts, [primarySurvivalSietch.partitionId]: { ...primarySietchDraft, password: event.target.value } }); }} /></label>}
                <button className={world ? "sp-btn primary" : undefined} disabled={!mapSettingsDirty || Boolean(rowTaskQueueState) || polarChildBusy} onClick={() => run(() => saveSelectedMapSettings(row))}>{taskQueueButtonLabel(rowTaskQueueState, "save", "Saving...", "Save Map Settings")}</button>{world && inMemory && <span className="muted sp-small">A new limit applies after the next restart.</span>}
                {/* Survival_1 restarts per Sietch, so scope the badge to the
                    primary partition; every other map only respawns whole, so
                    show everything queued anywhere on it. */}
                {world ? null : isSurvivalRow && primarySurvivalSietch?.active
                  ? <PendingRefillBadge counts={queueCountsForPartition(Number(primarySurvivalSietch.partitionId))} />
                  : <PendingRefillBadge counts={queueCountsForMap(rowName)} />}
                {!world && isSurvivalRow && primarySurvivalSietch?.active && <button disabled={Boolean(rowTaskQueueState)} title="Restart only this Sietch" onClick={() => run(() => restartSietch(primarySurvivalSietch, rowTarget))}>{taskQueueButtonLabel(rowTaskQueueState, "restart", "Restarting...", "Restart")}</button>}
                {/* Only offered while the map is up -- a stopped map wants Force
                    Spawn, not a despawn+spawn cycle. */}
                {rowName !== "Survival_1" && rowName !== "Overmap" && canForceDespawn && String(row.partitionId || row.partition || "").trim()
                  && !world && <button disabled={Boolean(rowTaskQueueState)} title="Restart this map by despawning and respawning its partition" onClick={() => run(() => respawnMap(row))}>{taskQueueButtonLabel(rowTaskQueueState, "restart", "Restarting...", "Restart")}</button>}
                {!world && isPolarRow && canForceDespawn && <button disabled={Boolean(rowTaskQueueState) || polarChildBusy} onClick={() => run(() => respawnMap(row))}>{taskQueueButtonLabel(rowTaskQueueState, "restart", "Restarting...", polarHasChildren ? "Restart All Worlds" : "Restart")}</button>}
                {!world && canForceSpawn && <button title="Force spawn this stopped map" onClick={() => run(() => forceSpawnMap(row))}>Force Spawn</button>}
                {!world && canForceDespawn && <button className="danger" disabled={isPolarRow && (Boolean(rowTaskQueueState) || polarChildBusy)} title={isPolarRow ? undefined : "Force despawn this running map"} onClick={() => run(() => forceDespawnMap(row))}>{isPolarRow ? "Force Despawn All Worlds" : "Force Despawn"}</button>}
                {rowMapSettingsResultActive && mapsResult ? <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(mapsResult)}`}>
                  <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                  {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                </span> : null}
                {rowSietchRestartResultActive && mapsResult ? <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(mapsResult)}`}>
                  <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                  {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                </span> : null}
                {rowName !== "Survival_1" && rowName !== "Overmap" && rowForceDespawnResultActive && mapsResult ? <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(mapsResult)}`}>
                  <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                  {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                </span> : null}
                {rowName !== "Survival_1" && rowName !== "Overmap" && rowForceSpawnResultActive && mapsResult ? <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(mapsResult)}`}>
                  <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                  {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                </span> : null}
              </div>
              {inPlaces && isPolarRow && polarWorldCounts && <PolarCombatFields
                maximum={Number(polarWorldDraft.maximum)}
                partitions={polarPartitionRows}
                combatByPartition={polarCombatByPartition}
                draft={polarCombatDraft}
                disabled={Boolean(rowTaskQueueState) || polarChildBusy}
                renderAction={(index) => {
                  const targetWorld = polarWorlds[index];
                  if (!targetWorld || index >= polarWorldCounts.maximum || row.mode === "Disabled") return null;
                  const target = mapResultTarget(rowName, targetWorld.partitionId);
                  const result = mapsResultTarget === target && mapsResultScope === "maps" && isForceSpawnResult(mapsResult) ? mapsResult : null;
                  const canSpawn = targetWorld.status === "Queued" || mapCanForceSpawn(targetWorld);
                  const name = `Polar Sink World ${index + 1}`;
                  return <>
                    {canSpawn && <button type="button" disabled={Boolean(rowTaskQueueState || mapsTaskQueueStates[target] || polarCombatDraft[index + 1] || modeDraft === "disabled")} aria-label={`Force Spawn World ${index + 1}`} onClick={() => run(() => forceSpawnMapPartition(rowName, targetWorld.world, name))}>Force Spawn</button>}
                    {result && <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(result)}`}>
                      <strong className={result.status === "running" ? "loading-dots" : ""}>{formatResultTitle(result.title, result.status === "running")}</strong>
                      {result.message && <span className="inline-task-message">{formatResultMessage(result.message)}</span>}
                    </span>}
                  </>;
                }}
                onChange={(world, mode) => setPolarCombatDraft((current) => {
                  const next = { ...current };
                  if (mode) next[world] = mode;
                  else delete next[world];
                  return next;
                })}
              />}
              {inPlaces && isDeepDesert && <section className="action-section nested-action deep-desert-layout-section">
                <div className="deep-desert-layout-heading">
                  <div><strong>Deep Desert Layout</strong><p>Choose how many independent Deep Desert instances this battlegroup provides.</p></div>
                  <span className="badge badge-info">{deepDesertInstanceCount} Active</span>
                </div>
                <div className="deep-desert-layout-controls">
                  <div className="deep-desert-layout-options" role="radiogroup" aria-label="Deep Desert instances">
                    {([1, 2, 3] as const).map((count) => <button type="button" role="radio" aria-checked={deepDesertLayoutDraft === String(count)} className={deepDesertLayoutDraft === String(count) ? "active" : ""} key={count} disabled={deepDesertLayoutConfiguring} onClick={() => setDeepDesertLayoutDraft(String(count))}><strong>{count}</strong><span>{count === 1 ? "Single" : count === 2 ? "Dual" : "Triple"}</span></button>)}
                  </div>
                  {(editingSingle || deepDesertLayoutDraft === "3") && <div className="deep-desert-third-role">
                    <span>{editingSingle ? "Single Instance" : deepDesertThirdRoleKnown ? "Third Instance" : "Detecting Third Role..."}</span>
                    <div role="radiogroup" aria-label={editingSingle ? "Single Deep Desert role" : "Third Deep Desert role"}>
                      {(["pve", "pvp"] as const).map((role) => {
                        const selected = (editingSingle ? singleRole : deepDesertThirdRoleDraft) === role;
                        return <button type="button" key={role} role="radio" aria-checked={selected} className={selected ? "active" : ""}
                          disabled={deepDesertLayoutConfiguring || !singlePartition || (!editingSingle && !deepDesertThirdRoleKnown)}
                          onClick={() => editingSingle ? setSingleRoleDraft(role) : setDeepDesertThirdRoleDraft(role)}>{role === "pve" ? "PvE" : "PvP"}</button>;
                      })}
                    </div>
                  </div>}
                  <button type="button" disabled={(!layoutChanged && !roleChanged) || deepDesertLayoutConfiguring || !singlePartition || (editingSingle && !singleRole) || (deepDesertLayoutDraft === "3" && !deepDesertThirdRoleKnown)}
                    onClick={() => run(applyDeepDesertLayout)}>{deepDesertLayoutConfiguring ? "Applying..." : roleOnly ? "Save Role" : "Apply Layout"}</button>
                  {deepDesertLayoutResultActive && mapsResult ? <span className={`inline-task-result result-${inlineTaskResultClass(mapsResult)}`}>
                    <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                    {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                  </span> : null}
                </div>
                <p className="deep-desert-layout-note">{editingSingle ? "The role takes effect when this Deep Desert starts. A running instance can be restarted after saving." : "The first two instances keep the standard PvE/PvP pair. Triple layouts let you choose the third instance role. A safety backup is created before removing instances."}</p>
                {editingSingle && customRoleConflict && <p className="deep-desert-layout-note">{singleRole === "pvp"
                  ? "Saving PvP also changes this instance’s custom PvP policy from NoPVP to Limited."
                  : "Saving PvE also changes this instance’s custom PvP policy from FullPVP to NoPVP."}</p>}
                {deepText && !deepDesertLayoutResultActive && <MapCommandSummary text={deepText} />}
              </section>}
            </section>
        </div>;
        // Restart keeps its own dialog (who is online, now or queued); stopping
        // one plain map is held instead of asked twice.
        const plainStop = !isPolarRow && !(isDeepDesertRow && deepDesertMultiEnabled);
        const restart = isSurvivalRow ? primarySurvivalSietch?.active ? () => restartSietch(primarySurvivalSietch, rowTarget) : null : rowName === "Overmap" ? restartOvermap : () => respawnMap(row);
        const power = up || canForceDespawn ? <>
          <button type="button" className="sp-btn sm" disabled={busy || !restart} onClick={() => restart && run(restart)}><RotateCw size={15} aria-hidden="true" />{taskQueueButtonLabel(rowTaskQueueState, "restart", "Restarting...", polarHasChildren ? "Restart All" : "Restart")}</button>
          {isCoreMapId(rowName) ? <button type="button" className="sp-btn sm" onClick={(event) => openMap(row, event.currentTarget.closest("article"), "modifiers")}><SlidersHorizontal size={15} aria-hidden="true" />Modifiers</button>
            : plainStop ? <HoldButton className="sp-btn sm danger" disabled={busy} onConfirm={() => void run(() => forceDespawnMap(row, true))}><Square size={15} aria-hidden="true" />Hold to Stop</HoldButton>
            : <button type="button" className="sp-btn sm danger" disabled={busy} onClick={() => run(() => forceDespawnMap(row))}><Square size={15} aria-hidden="true" />{isPolarRow ? "Stop All Worlds" : "Stop All"}</button>}
        </> : canForceSpawn && !isCoreMapId(rowName) ? <button type="button" className="sp-btn sm" disabled={busy || mapModeValue(row.mode) === "disabled"} title={mapModeValue(row.mode) === "disabled" ? "Choose another run mode first" : undefined} onClick={() => run(() => forceSpawnMap(row, true))}><Play size={15} aria-hidden="true" />Start Map</button>
          : <button type="button" className="sp-btn sm" disabled>{String(displayStatus || "Not Available")}</button>;

        if (!world) return <Fragment key={rowName}><div className={`sp-row sp-maps-line ${pendingModeMaps.has(rowName) ? "map-row-pending" : ""}`} data-map-row="">
            <div className={floating ? undefined : "sp-maps-instance"}>
              {!floating && <MapArt mapId={rowName} />}
              <div>{name}<div className="map-status-cell"><MapRuntimeStatus value={displayStatus} detail={row.statusDetail} />{occupancy}</div></div>
            </div>
            <MapModeMenu mapId={rowName} mapLabel={label} mode={row.mode} draft={mapModeDrafts[rowName]} allowed={requiresFreshProcess ? ["dynamic", "disabled"] : undefined} busy={busy || modeSaveRunning} onSelect={(next) => setMapModeDraft(rowName, row.mode, next)} />
            <button type="button" className="sp-btn sm stable-action-button" onClick={() => selectMap(row)}>{isSelected ? "Close" : "Edit"}</button></div>
          {isSelected && <div className="sp-maps-line-edit">{memoryRow && <MemoryUsageBar row={memoryRow} fallback="" configuredLimit={row.memory} swapEnabled={Boolean(memorySwap?.enabled)} />}{panel}<button type="button" className="sp-btn sm ghost" onClick={() => openModifiersFor(rowName)}><SlidersHorizontal size={15} aria-hidden="true" />Modifiers of This Map</button></div>}
        </Fragment>;

        const live = (closed: boolean) => <div className="sp-maps-live">
          {closed && !floating && <div className={up ? "sp-maps-thumb" : "sp-maps-thumb asleep"}><MapArt mapId={rowName} /></div>}
          <div className="sp-maps-title"><div><h2>{label}</h2>{!closed && <span className="muted sp-small">{rowName}</span>}</div><MapRuntimeStatus value={displayStatus} detail={row.statusDetail} /></div>
          {closed && <>
            <div className="sp-maps-facts">{occupancy || <span><Users size={15} aria-hidden="true" /><b className="sp-num">{playersOnMap(rowName) ?? "—"}</b></span>}<span title={pendingModeMaps.has(rowName) ? "Unsaved change" : undefined}>{mode === "always-on" ? <Power size={15} aria-hidden="true" /> : <Timer size={15} aria-hidden="true" />}{mapModeLabel(mode)}{pendingModeMaps.has(rowName) && ", Unsaved"}</span></div>
            <div className="sp-maps-mem"><span><span>Memory</span><span className="sp-num">{memoryRow ? `${formatGiB(memoryRow.usedBytes)} of ${formatGiB(limit)}` : <span className="sp-faint">{up ? "Waiting for Sample" : row.memory ? `${memoryInputValue(String(row.memory))} GB when running` : "Not Running"}</span>}</span></span><Meter label="Memory" value={memoryRow && limit ? memoryRow.usedBytes / limit * 100 : 0} tone={memoryRow && limit && memoryRow.usedBytes / limit > .85 ? "bad" : ""} /></div>
          </>}
        </div>;
        const here = online(rowName);
        const tabs = [{ id: "overview" as const, label: "Overview", icon: Gauge }, { id: "modifiers" as const, label: "Modifiers", icon: SlidersHorizontal }, { id: "memory" as const, label: "Memory and Startup", icon: MemoryStick }, ...(placeName ? [{ id: "places" as const, label: placeName, count: placeCount, icon: Layers }] : [])];
        return <Fragment key={rowName}><article className={`sp-card flush sp-maps-card ${floating && large ? "wide" : ""}`} data-map-row="" {...openable((origin) => openMap(row, origin), `Open ${label}`)}
            onContextMenu={(event) => { const origin = event.currentTarget; mapMenu.open(tabs.map((tab) => ({ label: tab.id === "overview" ? "Open" : tab.label, icon: tab.icon, run: () => openMap(row, origin, tab.id) })))(event); }}>
            {floating && <div className={up ? "" : "asleep"}><MapArt mapId={rowName} /></div>}{live(true)}<div className="sp-maps-foot">{power}</div>
          </article>
          {opened && <Expand origin={editOrigin?.isConnected ? editOrigin : null} label={label} width={960} height={760} className="sp-maps-open with-art" onClose={closeMap} header={<><div className={up ? "" : "asleep"}><MapArt mapId={rowName} /></div>{live(false)}</>}>
            <Segments label="Map Details" idPrefix="map-tabs" panelId="map-panel" value={section} onChange={(next) => openMap(row, editOrigin, next)} items={tabs} />
            <div className="sp-stack" role="tabpanel" id="map-panel" aria-labelledby={`map-tabs-${section}`}>
              {section === "overview" ? <div className="sp-cols sp-maps-overview">
                <section className="sp-stack-s"><h3>Memory in Use</h3><MemoryUsageBar row={memoryRow} fallback={isPolarRow ? (canForceDespawn ? "Waiting for Sample" : "Unallocated") : liveMemoryFallback(row)} configuredLimit={isPolarRow ? undefined : row.memory} swapEnabled={Boolean(memorySwap?.enabled)} />
                  <h3>Players Here</h3>{onlinePlayers === null ? <p className="muted">The player list is not available.</p> : here.length ? here.map((player, index) => <div className="sp-cell" key={index}><Avatar name={player.name || "?"} /><div><strong data-no-translate>{player.name || "Unknown Player"}</strong><small>{player.partitionId ? `Partition ${player.partitionId}` : label}</small></div></div>) : <p className="muted">{up ? "Nobody is on this map." : "Players start this map when they travel to it."}</p>}</section>
                <section className="sp-stack"><Facts items={[["Players", playersOnMap(rowName) === null ? "Unknown" : String(playersOnMap(rowName))], ["Last Restart", mapRestartReading(restartHistory, rowName, primaryPartitionId, true)], ["Run Mode", mapModeLabel(mode)], ["Combat", primaryCombat ? <CombatStatusBadge state={primaryCombat.configuredState} restartRequired={Boolean(primaryCombat.configurationDrift)} /> : null], ["Memory Limit", row.memory ? `${memoryInputValue(String(row.memory))} GB` : null], ["Partition", primaryPartitionId]]} />
                  <div className="sp-flex">{power}<PendingRefillBadge counts={isSurvivalRow && primarySurvivalSietch?.active ? queueCountsForPartition(Number(primarySurvivalSietch.partitionId)) : queueCountsForMap(rowName)} /></div>{rowResultActive && mapsResult && mapsResultScope === "maps" && !rowMapSettingsResultActive && !isDeepDesertLayoutResult(mapsResult) && <HomeTaskResultCard result={mapsResult} />}</section></div>
              : section === "modifiers" ? modifierEditor(rowName)
              : section === "memory" ? <><section className="sp-stack-s"><h3>Run Mode</h3>{!mapModeEditable(row.mode, rowName) ? <div className="sp-note"><Lock size={17} aria-hidden="true" /><span>{label} always runs. Players need it to log in and travel.</span></div>
                  : <div className="sp-maps-modes" role="radiogroup" aria-label="Run Mode">{MAP_MODE_OPTIONS.map((option) => <button type="button" key={option.value} role="radio" aria-checked={(mapModeDrafts[rowName] || mode) === option.value} disabled={busy || modeSaveRunning || (requiresFreshProcess && !["dynamic", "disabled"].includes(option.value))} onClick={() => setMapModeDraft(rowName, row.mode, option.value)}><strong>{option.label}</strong><small>{option.detail}</small></button>)}</div>}</section>
                {modeChanges}{panel}</>
              : <><p className="muted">{isSurvivalRow ? "Each Sietch is its own copy of Hagga Basin." : isDeepDesertRow ? "Each instance has its own combat rules." : "Worlds start on demand and stop when they are idle."}</p>
                <div className="sp-rows sp-maps-places">
                  <div className="sp-row sp-maps-place" data-map-row=""><div>{name}</div><div className="map-status-cell"><MapRuntimeStatus value={isPolarRow ? primaryPolarWorld?.status : displayStatus} />{occupancy}</div><div><span className="map-mode-follows">{mapModeLabel(mode)}</span></div><div><MemoryUsageBar row={isPolarRow ? primaryPolarWorld?.measuredMemory || null : memoryRow} fallback="Unallocated" configuredLimit={isPolarRow ? undefined : row.memory} swapEnabled={Boolean(memorySwap?.enabled)} /></div><div className="actions-column">{!isPolarRow && <button type="button" className="sp-btn sm" disabled={busy || !restart || !up} onClick={() => restart && run(restart)}>{taskQueueButtonLabel(rowTaskQueueState, "restart", "Restarting...", "Restart")}</button>}</div></div>
          {polarWorlds.slice(1).map(({ world, partitionId, pinned, measuredMemory, status, index, combat }) => {
            const name = `Polar Sink World ${index + 1}`;
            const target = mapResultTarget(rowName, partitionId);
            const task = mapsTaskQueueStates[target];
            const busy = Boolean(task || rowTaskQueueState);
            const lastResult = mapsResultTarget === target && mapsResultScope === "maps" ? mapsResult : null;
            const running = mapCanForceDespawn({ status });
            return <div key={partitionId} className="sp-row sp-maps-place" data-map-row="">
                <div><div className="map-name-cell"><div><span className="map-display-name-primary">{name}<CombatStatusBadge state={combat?.configuredState || "UNKNOWN"} restartRequired={combat?.configurationDrift} /></span><span className="sietch-child-meta">Partition {partitionId}</span></div></div></div>
                <div><div className="map-status-cell"><MapRuntimeStatus value={status} />{running ? renderMapOccupancy(playersOnPartition(partitionId), partitionId) : null}</div></div>
                <div>{pinned ? "Always On" : row.mode === "Always On" ? "Dynamic" : String(row.mode || "Dynamic")}</div>
                <div><MemoryUsageBar row={measuredMemory} fallback={running ? "Waiting for Sample" : "Unallocated"} swapEnabled={Boolean(memorySwap?.enabled)} /></div>
                <div className="actions-column"><div className="action-line">
                  {running && <button disabled={busy} onClick={() => run(() => respawnMap(world, name))}>{taskQueueButtonLabel(task, "restart", "Restarting...", "Restart")}</button>}
                  {running && !pinned && <button className="danger" disabled={busy} onClick={() => run(() => forceDespawnMapPartition(rowName, world, name))}>Force Despawn</button>}
                  {lastResult && isForceDespawnResult(lastResult) && <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(lastResult)}`}>
                    <strong className={lastResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(lastResult.title, lastResult.status === "running")}</strong>
                    {lastResult.message && <span className="inline-task-message">{formatResultMessage(lastResult.message)}</span>}
                  </span>}
                </div></div>
              </div>;
          })}
          {deepWorlds.map(({ partition: deepRow, memory: childMemoryRow, status: childStatus }) => {
            const childSelected = selectedMapName === "DeepDesert_1" && selectedPartitionId === String(deepRow.partitionId || "");
            const deepMemory = partitionMemoryValue(memoryText, String(deepRow.partitionId || ""), String(row.memory || ""), "DeepDesert_1");
            const childMemoryDirty = childSelected && memory !== memoryInputValue(deepMemory);
            const childCanForceDespawn = mapCanForceDespawn({ ...deepRow, status: childStatus });
            const childCanForceSpawn = !childCanForceDespawn && mapCanForceSpawn({ ...deepRow, status: childStatus });
            const childTarget = mapResultTarget("DeepDesert_1", String(deepRow.partitionId || ""));
            const childTaskQueueState = mapsTaskQueueStates[childTarget];
            const childResultActive = mapsResultTarget === childTarget;
            const childMapSettingsResultActive = Boolean(childResultActive && mapsResult && mapsResultScope === "maps" && isMapSettingsResult(mapsResult));
            const childForceDespawnResultActive = Boolean(childResultActive && mapsResult && mapsResultScope === "maps" && isForceDespawnResult(mapsResult) && !isDeepDesertLayoutResult(mapsResult));
            const childForceSpawnResultActive = Boolean(childResultActive && mapsResult && mapsResultScope === "maps" && isForceSpawnResult(mapsResult));
            const resolvedChildCombatRow = combatStateByMap["DeepDesert_1"]?.partitions.find((p) => p.partitionId === String(deepRow.partitionId || "")) || null;
            const childCombatRow = deepDesertLayoutCombatRow(deepRow, resolvedChildCombatRow, deepDesertLayoutConfiguring, deepDesertThirdRoleDraft, savedSingleRole);
            const childName = deepDesertPartitionName(deepRow, childCombatRow);
            return <Fragment key={`deepdesert-${String(deepRow.partitionId || deepRow.dimension || "")}`}><div className="sp-row sp-maps-place" data-map-row=""><div><div className="map-name-cell"><div><MapDisplayName mapId="DeepDesert_1" instanceName={deepDesertRowName(childName, deepRow)} combatState={childCombatRow?.configuredState || "UNKNOWN"} combatRestartRequired={Boolean(childCombatRow?.configurationDrift)} /><span className="sietch-child-meta">Partition {String(deepRow.partitionId || "Unknown")} / Dimension {String(deepRow.dimension || "Unknown")}{childCombatRow?.configurationDrift ? " / Restart required to apply saved PvP-PvE settings" : ""}</span></div></div></div><div><div className="map-status-cell"><MapRuntimeStatus value={childStatus} />{childCanForceDespawn ? renderMapOccupancy(playersOnPartition(String(deepRow.partitionId || "")), String(deepRow.partitionId || "")) : null}</div></div><div><span className="map-mode-follows">{followsModeLabel(row.mode)}</span></div><div><MemoryUsageBar row={childMemoryRow} fallback={liveMemoryFallback({ ...row, status: childStatus })} configuredLimit={deepMemory} swapEnabled={Boolean(memorySwap?.enabled)} /></div><div className="actions-column"><button className="stable-action-button" onClick={() => selectMapPartition("DeepDesert_1", deepRow)}>{childSelected ? "Close" : "Edit"}</button></div></div>
              {childSelected && <div className="maps-overview-table sp-maps-editor"><section className="inline-edit-panel">
                <KeyValueGrid items={[["Last Restart", mapRestartReading(restartHistory, "DeepDesert_1", String(deepRow.partitionId || ""))]]} />
                <div className="action-line">
                  <label className="memory-number-field">Memory<input type="number" min="0.01" step="0.01" inputMode="decimal" value={memory} onChange={(event) => setMemory(event.target.value)} placeholder="8" /></label>
                  <span className="unit-label">GB</span>
                  <button disabled={!childMemoryDirty || Boolean(childTaskQueueState)} onClick={() => run(() => saveMapPartitionMemory("DeepDesert_1", deepRow, deepDesertPartitionName(deepRow)))}>{taskQueueButtonLabel(childTaskQueueState, "save", "Saving...", "Save")}</button>
                  {childCanForceSpawn && <button title="Force spawn this stopped Deep Desert instance" onClick={() => run(() => forceSpawnMapPartition("DeepDesert_1", deepRow, deepDesertPartitionName(deepRow)))}>Force Spawn</button>}
                  {childCanForceDespawn && <button className="danger" title="Force despawn this running Deep Desert instance" onClick={() => run(() => forceDespawnMapPartition("DeepDesert_1", deepRow, deepDesertPartitionName(deepRow)))}>Force Despawn</button>}
                  {childMapSettingsResultActive && mapsResult ? <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(mapsResult)}`}>
                    <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                    {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                  </span> : null}
                  {childForceDespawnResultActive && mapsResult ? <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(mapsResult)}`}>
                    <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                    {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                  </span> : null}
                  {childForceSpawnResultActive && mapsResult ? <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(mapsResult)}`}>
                    <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                    {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                  </span> : null}
                </div>
              </section></div>}
            </Fragment>;
          })}
          {sietchWorlds.map(({ sietch, memory: childMemoryRow, status: childStatus }) => {
            const childSelected = selectedMapName === "Survival_1" && selectedPartitionId === sietch.partitionId;
            const draft = sietchDrafts[sietch.partitionId] || { displayName: sietch.displayName, password: sietch.password };
            const sietchMemory = partitionMemoryValue(memoryText, sietch.partitionId, String(row.memory || ""));
            const childMemoryDirty = childSelected && memory !== memoryInputValue(sietchMemory);
            const passwordTouched = Boolean(sietchPasswordTouched[sietch.partitionId]);
            const childDirty = childMemoryDirty || draft.displayName !== sietch.displayName || sietchPasswordDraftChanged(sietch, draft, passwordTouched);
            const childTarget = mapResultTarget("Survival_1", sietch.partitionId);
            const childTaskQueueState = mapsTaskQueueStates[childTarget];
            const childResultActive = mapsResultTarget === childTarget;
            const childMapSettingsResultActive = Boolean(childResultActive && mapsResult && mapsResultScope === "maps" && isMapSettingsResult(mapsResult));
            const childSietchRestartResultActive = Boolean(childResultActive && mapsResult && mapsResultScope === "maps" && isSietchRestartResult(mapsResult));
            const childCombatRow = combatStateByMap["Survival_1"]?.partitions.find((partition) => partition.partitionId === sietch.partitionId) || null;
            return <Fragment key={`sietch-${sietch.partitionId}`}><div className="sp-row sp-maps-place" data-map-row=""><div><div className="map-name-cell"><div><MapDisplayName mapId="Survival_1" sietch={sietch} draft={draft} combatState={childCombatRow?.configuredState || "UNKNOWN"} combatRestartRequired={Boolean(childCombatRow?.configurationDrift)} /><span className="sietch-child-meta">Partition {sietch.partitionId} / Dimension {sietch.dimension}{childCombatRow?.configurationDrift ? " / Restart required to apply saved PvP-PvE settings" : ""}</span></div></div></div><div><div className="map-status-cell"><MapRuntimeStatus value={childStatus} />{sietch.active ? <MapPlayerCount count={playersOnPartition(sietch.partitionId)} /> : null}</div></div><div><span className="map-mode-follows">Sietch</span></div><div>{sietch.active ? <MemoryUsageBar row={childMemoryRow} fallback={liveMemoryFallback(row)} configuredLimit={sietchMemory} swapEnabled={Boolean(memorySwap?.enabled)} /> : <span className="muted">Unallocated</span>}</div><div className="actions-column"><button className="stable-action-button" onClick={() => selectSietch(sietch)}>{childSelected ? "Close" : "Edit"}</button></div></div>
              {childSelected && <div className="maps-overview-table sp-maps-editor"><section className="inline-edit-panel">
                <KeyValueGrid items={[["Last Restart", mapRestartReading(restartHistory, "Survival_1", sietch.partitionId)], ["Password", sietch.passwordSet ? "Set" : "Not Set"]]} />
                <div className="action-line">
                  <label className="memory-number-field">Memory<input type="number" min="0.01" step="0.01" inputMode="decimal" value={memory} onChange={(event) => setMemory(event.target.value)} placeholder="8" /></label>
                  <span className="unit-label">GB</span>
                  <label>Name<input value={draft.displayName} placeholder="Default name" onChange={(event) => setSietchDrafts({ ...sietchDrafts, [sietch.partitionId]: { ...draft, displayName: event.target.value } })} /></label>
                  <label>Password<SecretInput value={sietchPasswordInputValue(sietch, draft, Boolean(sietchPasswordTouched[sietch.partitionId]))} placeholder={passwordPlaceholder(sietchHasPassword(sietch, draft))} onFocus={(event) => { if (!sietchPasswordTouched[sietch.partitionId] && sietch.passwordSet) event.currentTarget.select(); }} onChange={(event) => { setSietchPasswordTouched({ ...sietchPasswordTouched, [sietch.partitionId]: true }); setSietchDrafts({ ...sietchDrafts, [sietch.partitionId]: { ...draft, password: event.target.value } }); }} /></label>
                  <button disabled={!childDirty || Boolean(childTaskQueueState)} onClick={() => run(() => saveSietchSettings(sietch))}>{taskQueueButtonLabel(childTaskQueueState, "save", "Saving...", "Save Sietch Settings")}</button>
                  {sietch.active && <PendingRefillBadge counts={queueCountsForPartition(Number(sietch.partitionId))} />}
                  {sietch.active && <button disabled={Boolean(childTaskQueueState)} title="Restart only this Sietch" onClick={() => run(() => restartSietch(sietch, childTarget))}>{taskQueueButtonLabel(childTaskQueueState, "restart", "Restarting...", "Restart")}</button>}
                  {childMapSettingsResultActive && mapsResult ? <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(mapsResult)}`}>
                    <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                    {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                  </span> : null}
                  {childSietchRestartResultActive && mapsResult ? <span className={`inline-task-result map-action-result result-${inlineTaskResultClass(mapsResult)}`}>
                    <strong className={mapsResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(mapsResult.title, mapsResult.status === "running")}</strong>
                    {mapsResult.message && <span className="inline-task-message">{formatResultMessage(mapsResult.message)}</span>}
                  </span> : null}
                </div>
              </section></div>}
            </Fragment>;
          })}
                </div>
                {isSelected && panel}</>}
            </div>
          </Expand>}
        </Fragment>;
  }

  const worlds = overviewRows.filter((row) => isWorldMap(String(row.map || "")));
  const matching = (row: (typeof overviewRows)[number]) => mapMatchesModeFilter(row.mode, mapModeFilter) && (mapState === "all" || (mapState === "running") === row.runtime.running > 0) && (!searching || mapMatchesQuery(String(row.map || ""), mapQuery, childSearchNames(String(row.map || ""))));
  const kept = (row: (typeof overviewRows)[number]) => matching(row) || String(row.map || "") === selectedMapName;
  const order = worlds.map((row) => String(row.map || "")).sort((a, b) => WORLD_ORDER.indexOf(a) - WORLD_ORDER.indexOf(b));
  const shownWorlds = mapSort.column ? worlds.filter(kept) : worlds.filter(kept).sort((a, b) => order.indexOf(String(a.map)) - order.indexOf(String(b.map)));
  const instanced = groupMapRows(overviewRows.filter((row) => !isWorldMap(String(row.map || "")) && kept(row)));
  const groupShown = openGroup && instanced.find((group) => group.key === openGroup.key);
  const runningWorlds = worlds.filter((row) => row.runtime.running > 0).length;
  const toolTitles = { modifiers: isUserGameGlobal || !userGameName ? "Modifiers for All Maps" : `Modifiers for ${friendlyMapName(userGameName)}`, spicefields: "Spice Fields", choam: "CHOAM Terminals", files: "Configuration Files" };
  const modeChanges = <MapModeChangesBar changes={pendingModeChanges} result={mapsResultScope === "modes" ? mapsResult : null} saving={modeSaveRunning} blocked={modeSaveBlocked}
    onDiscard={() => setMapModeDrafts({})} onSave={() => run(saveMapModeChanges)} />;
  const alerts = <>
    {mapsResult && mapsResultScope === "maps" && !mapsResultInEditor && !selectedMapName ? <div className="maps-result-slot"><HomeTaskResultCard result={mapsResult} /></div> : null}</>;

  const mapTools: MenuItem[] = [
    { label: "Memory and Startup", icon: MemoryStick, run: () => setMemoryDialogOpen(true) },
    { label: "Active Spice Fields", icon: Sparkles, run: () => { setTool("spicefields"); void loadSpicefields().catch(() => undefined); } },
    { label: "CHOAM Terminals", icon: Store, run: () => { setTool("choam"); void loadChoamTerminals().catch(() => undefined); } },
    { label: "Configuration Files", icon: FileText, disabled: !modifiersAvailable, run: () => void run(openFiles) },
    { label: "Map Modes Explained", icon: Info, run: () => setGuideOpen(true) },
    { heading: "Show Only" }, ...MODE_FILTERS.filter((item) => item.value !== "all").map((item) => ({ label: item.label, note: `${mapModeCounts[item.value]} maps`, checked: mapModeFilter === item.value, run: () => setMapModeFilter(mapModeFilter === item.value ? "all" : item.value) })), "-",
    { heading: "Sort Maps By" }, ...MAP_SORT_COLUMNS.map(([column, label]) => ({ label, checked: mapSort.column === column, run: () => setMapSort(mapSort.column === column ? { column: null, direction: "asc" } : { column, direction: "asc" }) }))
  ];
  return <section className="maps-panel sp-maps">
    <PageHead title="Maps" intro={!mapRows.length && (!mapsLoaded || loading) ? <LoadingStatus label="Loading Maps" /> : "See what runs and what it costs. Open a map for its modifiers, memory and Sietches."}>
      <Actions primary={<button type="button" className="sp-btn primary" onClick={() => openModifiersFor("")}><SlidersHorizontal size={16} aria-hidden="true" />Modifiers for All Maps</button>} more={[
        ...(floating ? mapTools.slice(0, 5) : []),
        { label: loading && mapRows.length ? "Refreshing..." : "Refresh", icon: RefreshCw, disabled: loading, run: () => void run(loadMaps) },
        ...(floating ? ["-" as const, ...mapTools.slice(5)] : [])
      ]} />
    </PageHead>
    {!floating && <div className="sp-maps-tools"><Actions more={mapTools} /></div>}
    {memoryBalancer?.enabled && memoryBalancer.lastError ? <div className="sp-note bad" role="alert"><AlertTriangle size={17} aria-hidden="true" /><span>Memory Balancer error: {memoryBalancer.lastError}</span><button type="button" className="sp-btn sm" onClick={() => setMemoryDialogOpen(true)}>Open Memory and Startup</button></div> : null}
    {restartPending}
    {!tool && !selectedMapName && modifierResult}
    {!mapRows.length && mapsLoaded && !loading && !loadError && <div className="sp-card"><Empty icon={MapIcon} title="No Maps Found">The server returned no map entries. Select Refresh to check again.</Empty></div>}
    {mapRows.length > 0 && <MapsMemoryCard summary={mapsSummary} maps={[...samplesByMap].map(([map, samples]) => ({ map, bytes: liveMemoryTotals(samples).usedBytes }))} otherBytes={liveMemoryTotals(liveMemory).usedBytes - mapsMemoryTotals.usedBytes} error={memoryError}
      onOpen={(map, origin) => { const row = overviewRows.find((item) => String(item.map || "") === map); if (!row) return; if (!isWorldMap(map)) setOpenGroup({ key: mapGroupKey(map), origin }); openMap(row, origin); }} />}
    {alerts}
    {!loading && loadError && !mapRows.length && <div className="sp-card"><Empty icon={MapIcon} title="Map list could not be loaded."><span>{loadError}</span> <button type="button" className="sp-btn sm" onClick={() => run(loadMaps)}>Retry</button></Empty></div>}
    {mapRows.length > 0 && <>
      <div className={floating ? "sp-flex between" : "sp-flex sp-maps-filters"}><div className="sp-flex"><Segments label="Filter Maps" value={mapState} onChange={setMapState} items={[{ id: "all", label: "All", count: worlds.length }, { id: "running", label: "Running", count: runningWorlds }, { id: "sleeping", label: "Sleeping", count: worlds.length - runningWorlds }]} />
        {mapModeFilter !== "all" && <button type="button" className="sp-badge" aria-label={`Remove filter ${mapModeLabel(mapModeFilter)}`} onClick={() => setMapModeFilter("all")}>{mapModeLabel(mapModeFilter)} {mapModeCounts[mapModeFilter]} <X size={13} aria-hidden="true" /></button>}</div>
        <SearchExpand persistent label="Search Maps and Sietches" width={260} value={mapQuery} onChange={setMapQuery} /></div>
      {shownWorlds.length ? <div className="sp-maps-grid">{shownWorlds.map((row, index) => renderMap(row, index < 2))}</div> : instanced.length ? null : <div className="sp-card"><Empty icon={MapIcon} title="No Matching Maps">Try another name or choose All.</Empty></div>}
      {!selectedMapName && !openGroup && modeChanges}
      {instanced.length > 0 && <section className="sp-card flush"><div className="sp-card-head"><h2>Instanced Maps</h2><span className="muted sp-small">{instanced.reduce((sum, group) => sum + group.rows.length, 0)} maps that start when a group enters them</span></div>
        <div className="sp-maps-kinds">{instanced.map((group) => { const running = group.rows.reduce((sum, row) => sum + row.runtime.running, 0), modes = new Set(group.rows.map((row) => mapModeLabel(mapModeValue(row.mode)))), Icon = GROUP_ICONS[group.key];
          const cover = group.rows.find((row) => !floating && hasMapArt(String(row.map || "")))?.map;
          return <div className="sp-maps-kind" key={group.key} {...openable((origin) => setOpenGroup({ key: group.key, origin }), `Open ${group.title}`)}>
            <div className="sp-cell">
              {cover ? <MapArt mapId={String(cover)} /> : <span className="sp-maps-group-ic"><Icon size={18} aria-hidden="true" /></span>}
              <div><strong>{group.title}</strong><small><span>{group.rows.length} {group.rows.length === 1 ? "map" : "maps"}</span><span>{running ? `${running} Running` : modes.size > 1 ? "Mixed" : [...modes][0]}</span></small></div>
            </div>
            <ChevronRight size={18} aria-hidden="true" /></div>; })}</div></section>}
      {loadError ? <p className="danger-note">Some map data could not be refreshed: {loadError}</p> : null}
    </>}
    {openGroup && groupShown && <Expand inline origin={openGroup.origin} label={groupShown.title} width={760} height={Math.min(720, 210 + groupShown.rows.length * 64)} className="sp-maps-open" onClose={() => { setOpenGroup(null); closeMap(); }} header={<div className="sp-cell"><div><h2>{groupShown.title}</h2><small>{groupShown.hint}</small></div></div>}>
      {modeChanges}<div className="sp-rows sp-maps-lines">{groupShown.rows.map((row) => renderMap(row))}</div></Expand>}
    {mapMenu.element}
    {tool && <Dialog title={toolTitles[tool]} width={tool === "files" ? 900 : 960} onClose={() => setTool(null)}>
      {tool === "modifiers" ? <><p className="muted">{isUserGameGlobal || !userGameName ? "Single maps can override these values in their own card." : `Values for ${modifierTargetLabel} only.`}</p>{modifierEditor("")}</>
        : tool === "spicefields" ? <div className="modifier-editor"><SpicefieldsEditor rows={filteredActiveSpicefields} allRows={activeSpicefields} loaded={spicefieldsLoaded} loadFailed={spicefieldsFailed} filter={spicefieldFilter} result={spicefieldResult} onFilterChange={setSpicefieldFilter} onRefresh={() => { setSpicefieldsFailed(false); void run(loadSpicefields); }} />
          <p className="muted modifier-note"><Info size={14} aria-hidden="true" /> Spice Field settings are under Gameplay Modifiers. <button type="button" className="sp-btn sm" onClick={() => { setTool("modifiers"); showModifierTopic("resources"); }}>Open Resources</button></p></div>
        : tool === "choam" ? <div className="modifier-editor"><ChoamTerminalsEditor
          overview={choamOverview}
          loadFailed={choamFailed}
          onRetry={() => { setChoamFailed(false); void run(loadChoamTerminals); }}
          savingKey={choamSavingKey}
          result={choamResult}
          onInstall={(center, instance) => run(() => installChoamCenter(center, instance))}
          onRemove={(center, instance) => run(() => removeChoamCenter(center, instance))}
          onSavePosition={(center, position, playerId) => run(() => saveChoamPosition(center, position, playerId))}
          onResetPosition={(center) => run(() => resetChoamPosition(center))}
        /></div>
        : <div className="sp-stack">{modifierDirtySummary && <p className="dirty-note">Unsaved changes: {modifierDirtySummary}</p>}{modifierResult}<div className="advanced-grid">
        <article className="raw-editor-card"><div className="panel-title"><h4>UserEngine.ini</h4><div className="action-row"><button onClick={() => downloadIni("engine")}>Download</button><label className="button-link">Import<input className="hidden-file-input" type="file" accept=".ini,text/plain" onChange={(event) => run(async () => { await importIni("engine", event.target.files?.[0] || null); })} /></label></div></div><textarea value={rawEngine} onChange={(event) => setRawEngine(event.target.value)} rows={14} /><div className="action-row"><button disabled={!rawEngineDirty} onClick={() => run(() => saveRaw("engine"))}>Save</button><button disabled={!rawEngineDirty} onClick={() => setRawEngine(rawEngineOriginal)}>Discard Changes</button><button className="danger" onClick={() => run(async () => { if (await confirmAction("Restore UserEngine gameplay defaults? Server name, password, Port, and IGWPort will be preserved.")) await runTaskAndRefresh(() => mapsApi.resetUserSettings({ scope: "engine", confirmation: "RESTORE MAP DEFAULTS" }), "Restoring UserEngine defaults", "UserEngine Defaults Restored", { resultScope: "modifiers", restartAcceptedMessage: "Defaults restored successfully. The maps are restarting and should be back up soon.", onRestartAccepted: () => setRawEngineOriginal(rawEngine) }); await loadUserEngine(); })}>Restore Defaults</button></div></article>
        <article className="raw-editor-card"><div className="panel-title"><h4>UserGame.ini</h4><div className="action-row"><button onClick={() => downloadIni("game")}>Download</button><label className="button-link">Import<input className="hidden-file-input" type="file" accept=".ini,text/plain" onChange={(event) => run(async () => { await importIni("game", event.target.files?.[0] || null); })} /></label></div></div><textarea value={rawGame} onChange={(event) => setRawGame(event.target.value)} rows={14} /><div className="action-row"><button disabled={!rawGameDirty} onClick={() => run(() => saveRaw("game"))}>Save</button><button disabled={!rawGameDirty} onClick={() => setRawGame(rawGameOriginal)}>Discard Changes</button><button className="danger" onClick={() => run(restoreRawGameDefaults)}>{userGameName ? "Restore Defaults" : "Restore All UserGame Defaults"}</button></div></article>
      </div></div>}
    </Dialog>}
    {guideOpen && <Dialog title="Map Modes Explained" width={640} onClose={() => setGuideOpen(false)}><MapModeGuide /></Dialog>}
    {memoryDialogOpen && <MapsSettingsDialog title="Memory and Startup" onClose={() => setMemoryDialogOpen(false)}><div className="maps-memory-tab">
    <div className="maps-memory-toggles"><div className="memory-feature-toggle"><InfoTooltip id="memory-balancer-help" label="About Memory Balancer" portal>Memory Balancer redistributes existing physical RAM limits between running map containers. It does not create additional memory.</InfoTooltip><button className={`switch-toggle maps-memory-balancer-toggle ${memoryBalancer?.enabled ? "enabled" : "disabled"}`} disabled={memoryBalancerSaving} onClick={() => run(toggleMemoryBalancer)}><span className="switch-label">Memory Balancer</span><strong className="switch-state">{memoryBalancer?.enabled ? "ON" : "OFF"}</strong></button></div><div className="memory-feature-toggle"><InfoTooltip id="memory-swap-help" label="About Memory Swap" portal>Memory Swap adds controlled per-map emergency swap limits and can create a Console-managed host swap file. Turning it off removes those custom controls and restores Docker's normal swap behavior without changing existing host swap.</InfoTooltip><button className={`switch-toggle maps-memory-swap-toggle ${memorySwap?.enabled ? "enabled" : "disabled"}`} disabled={memorySwapSaving || !memorySwap} onClick={() => run(() => saveMemorySwap(!memorySwap?.enabled))}><span className="switch-label">Memory Swap</span><strong className="switch-state">{memorySwap?.enabled ? "ON" : "OFF"}</strong></button></div></div>
    {memoryBalancer?.enabled ? <div className={`maps-memory-balancer-status ${memoryBalancer.lastError ? "danger" : ""}`}>{memoryBalancer.lastError ? `Memory Balancer error: ${memoryBalancer.lastError}` : memoryBalancer.lastMessage || "Memory Balancer is monitoring running maps"}</div> : null}
    {memorySwap?.enabled ? <div className="memory-swap-panel">
      <div className="memory-swap-summary">
        <div className="memory-swap-copy"><strong>Emergency Swap Settings</strong><span>{memorySwap.hostPoolActive ? `${memorySwap.poolGiB} GB Managed Swap Active · ${memorySwap.perServerGiB} GB per Running Map` : `Existing Host Swap Active · ${memorySwap.perServerGiB} GB per Running Map`}</span></div>
        <div className="memory-swap-metrics"><span><strong>{memorySwap.physicalMemoryGiB} GB</strong> RAM</span><span><strong>{memorySwap.existingSwapGiB} GB</strong> Existing Swap</span><span><strong>{memorySwap.safeAvailableDiskGiB} GB</strong> Safe Disk Available</span><span><strong>{memorySwap.swappiness}</strong> Host Swappiness</span></div>
      </div>
      <div className={`memory-swap-controls ${memorySwapMode === "custom" ? "custom" : "standard"}`}>
        <label className="memory-swap-mode-field">Mode<select value={memorySwapMode} disabled={memorySwapSaving} onChange={(event) => {
          const mode = event.target.value as "low" | "automatic" | "custom";
          setMemorySwapMode(mode);
          if (mode === "low") setMemorySwapAllowance("1");
          if (mode === "automatic") setMemorySwapAllowance("2");
        }}><option value="automatic">Automatic (2 GB/Server)</option><option value="low">Low (1 GB/Server)</option><option value="custom">Custom</option></select></label>
        {memorySwapMode === "custom" ? <div className="memory-swap-custom-fields">
          <label><span className="memory-swap-label-with-help">Per Running Map<InfoTooltip id="memory-swap-per-map-help" label="About the per-running-map allowance" portal>Each active map or Sietch runs in its own game-server container. This is the maximum emergency swap each one may use; it is not a limit for the whole physical server.</InfoTooltip></span><span className="memory-swap-number-field"><input type="number" min="1" max="16" value={memorySwapAllowance} onChange={(event) => setMemorySwapAllowance(event.target.value)} /><span>GB</span></span></label>
          <label><span className="memory-swap-label-with-help">Managed Swap<InfoTooltip id="memory-swap-pool-help" label="About managed swap" portal>This is the additional host swap file created and managed by the Console. Existing host swap is counted first, so this can be 0 GB when the host already has enough swap.</InfoTooltip></span><span className="memory-swap-number-field"><input type="number" min="0" max="32" value={memorySwapPool} onChange={(event) => setMemorySwapPool(event.target.value)} /><span>GB</span></span></label>
          <label><span className="memory-swap-label-with-help">Swappiness<InfoTooltip id="memory-swap-swappiness-help" label="About host swappiness" portal>Controls how readily Linux considers swapping. This is a host-wide kernel setting, not a per-container value. The default is 10.</InfoTooltip></span><span className="memory-swap-number-field"><input type="number" min="0" max="100" value={memorySwapSwappiness} onChange={(event) => setMemorySwapSwappiness(event.target.value)} /><span>0-100</span></span></label>
        </div> : null}
        <button className="memory-swap-apply" disabled={memorySwapSaving} onClick={() => run(() => saveMemorySwap(true))}>{memorySwapSaving ? "Applying..." : "Apply Swap Settings"}</button>
      </div>
    </div> : null}
    {memorySwapResult ? <div className="maps-result-slot"><HomeTaskResultCard result={memorySwapResult} /></div> : null}
    <div className={`playerAdmin_toggle maps-startup-toggle ${startupSettingsOpen ? "open" : ""}`}>
      <button className="playerAdmin_toggleHeader" aria-label={startupSettingsOpen ? "Collapse Always-On Startup" : "Expand Always-On Startup"} onClick={() => setStartupSettingsOpen(!startupSettingsOpen)}>{startupSettingsOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}<span>Always-On Startup</span></button>
      {startupSettingsOpen && <div className="playerAdmin_toggleBody maps-startup-settings">
      <div className="maps-startup-settings-copy">
        <strong>Parallel Map Warmup</strong>
        <p>Controls Always-On map warmup only. Dynamic maps requested by player travel are not blocked by this protection.</p>
        <p>Automatic protection preserves 15% of physical RAM, with a 4 GB minimum. Swap remains emergency headroom rather than normal startup capacity.</p>
        {runtimeSettings?.hostMemorySafetyLimited ? <p className="warning">This host is limited to {runtimeSettings.maxAlwaysOnStartupParallelism} parallel start{runtimeSettings.maxAlwaysOnStartupParallelism === 1 ? "" : "s"} to preserve {runtimeSettings.hostMemoryReserveGiB} GB of its {runtimeSettings.physicalMemoryGiB} GB RAM.</p> : null}
      </div>
      <div className="maps-startup-settings-line">
        <label className="memory-number-field">Parallel Starts<input type="number" min="1" max={runtimeParallelismMax} step="1" value={startupParallelism} onChange={(event) => setStartupParallelism(event.target.value)} /></label>
        <div className="memory-feature-toggle maps-host-memory-protection"><InfoTooltip id="always-on-memory-protection-help" label="About Always-On host memory protection" portal>Prevents automatic Always-On map startup from consuming the physical RAM reserved for the host. Dynamic maps requested by player travel are not subject to this check.</InfoTooltip><button type="button" className={`switch-toggle ${hostMemoryProtection ? "enabled" : "disabled"}`} disabled={runtimeSettingsSaving} onClick={() => setHostMemoryProtection((enabled) => !enabled)}><span className="switch-label">Host Memory Protection</span><strong className="switch-state">{hostMemoryProtection ? "ON" : "OFF"}</strong></button></div>
        {hostMemoryProtection ? <label className="compact-select">Physical RAM Reserve<select value={hostMemoryReserveMode} disabled={runtimeSettingsSaving} onChange={(event) => {
          const mode = event.target.value as "automatic" | "custom";
          setHostMemoryReserveMode(mode);
          if (mode === "automatic") setHostMemoryReserve(String(runtimeSettings?.automaticHostMemoryReserveGiB || 4));
        }}><option value="automatic">Automatic ({runtimeSettings?.automaticHostMemoryReserveGiB || 4} GB)</option><option value="custom">Custom</option></select></label> : null}
        {hostMemoryProtection && hostMemoryReserveMode === "custom" ? <label className="maps-host-memory-reserve">Reserve<span className="maps-host-memory-reserve-input"><input type="number" min="1" max={Math.max(1, (runtimeSettings?.physicalMemoryGiB || 2) - 1)} step="1" value={hostMemoryReserve} onChange={(event) => setHostMemoryReserve(event.target.value)} /><span>GB</span></span></label> : null}
        <button className="maps-startup-settings-save" disabled={!startupParallelismDirty || runtimeSettingsSaving} onClick={() => run(saveRuntimeSettings)}>{runtimeSettingsSaving ? "Saving..." : "Save Settings"}</button>
        {runtimeSettingsResult ? <span className={`inline-task-result map-action-result maps-startup-result result-${inlineTaskResultClass(runtimeSettingsResult)}`}>
          <strong>{runtimeSettingsResult.title}</strong>
          {runtimeSettingsResult.message && <span className="inline-task-message">{runtimeSettingsResult.message}</span>}
        </span> : null}
      </div>
      </div>}
    </div>
    </div></MapsSettingsDialog>}
  </section>;
}

export function SpicefieldsEditor({ rows, allRows, loaded, loadFailed, filter, result, onFilterChange, onRefresh }: {
  loadFailed?: boolean;
  rows: ActiveSpicefieldRow[];
  allRows: ActiveSpicefieldRow[];
  loaded: boolean;
  filter: string;
  result: HomeTaskResult | null;
  onFilterChange: (value: string) => void;
  onRefresh: () => void;
}) {
  return <section className="spicefields-editor">
    <div className="settings-selector-row spicefields-toolbar">
      <label className="wide-field">Filter<input value={filter} onChange={(event) => onFilterChange(event.target.value)} placeholder="Filter by map, size, or dimension" /></label>
      <button className="spicefields-refresh-button" onClick={onRefresh}>Refresh</button>
    </div>
    <p className="muted">Active Spice Fields reported by the current game database. Patch 1.5 removed the old per-type caps and weights; supported resource settings are available below this table.</p>
    {result && <div className="maps-result-slot"><HomeTaskResultCard result={result} /></div>}
    {loadFailed ? <p className="sp-note bad" role="status">Spice Fields could not be refreshed. Select Refresh to try again.</p>
      : !loaded ? <LoadingStatus label="Loading Active Spice Fields" /> : null}
    {loaded && !loadFailed && !result && !allRows.length ? <div className="empty">No Spice Fields are active right now.</div> : null}
    {allRows.length && !rows.length ? <div className="empty">No Spice Fields match this filter.</div> : null}
    {rows.length ? <div className="settings-list-wrap spicefields-table-wrap"><table className="settings-list-table spicefields-table">
      <thead><tr><th scope="col">Map</th><th scope="col">Size</th><th scope="col">Dimension</th><th scope="col">Spice Remaining</th><th scope="col">Field ID</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={`${row.map_name}:${row.dimension_index}:${row.field_id}`}>
        <td data-label="Map"><strong>{friendlyMapName(row.map_name)}</strong><small>{row.map_name}</small></td>
        <td data-label="Size">{row.field_type}</td>
        <td data-label="Dimension">{row.dimension_index}</td>
        <td data-label="Spice Remaining">{row.value_remaining.toLocaleString()}</td>
        <td data-label="Field ID"><code>{row.field_id}</code></td>
      </tr>)}</tbody>
    </table></div> : null}
  </section>;
}

export function ChoamTerminalsEditor({
  overview,
  loadFailed,
  onRetry,
  savingKey,
  result,
  onInstall,
  onRemove,
  onSavePosition,
  onResetPosition
}: {
  overview: ChoamTerminalOverview | null;
  loadFailed?: boolean;
  onRetry?: () => void;
  savingKey: string;
  result: HomeTaskResult | null;
  onInstall: (center: ChoamTradeCenter, instance?: ChoamSietch) => void;
  onRemove: (center: ChoamTradeCenter, instance?: ChoamSietch) => void;
  onSavePosition: (center: ChoamTradeCenter, position: { x: number; y: number; z: number; yaw: number }, playerId: string) => void;
  onResetPosition: (center: ChoamTradeCenter) => void;
}) {
  const [expandedKey, setExpandedKey] = useState("");
  const [partitionsKey, setPartitionsKey] = useState("");
  const fallbackSietches = overview?.sietches || [];
  return <section className="choam-terminals-editor">
    <div className="choam-terminals-toolbar">
      <p>Restart the map after installing, moving or removing terminals for the changes to appear in-game.</p>
    </div>
    {result && <div className="maps-result-slot"><HomeTaskResultCard result={result} /></div>}
    {loadFailed ? <p className="sp-note bad" role="status">CHOAM terminals could not be refreshed. {onRetry && <button type="button" className="sp-btn sm" onClick={onRetry}>Retry</button>}</p>
      : !overview ? <LoadingStatus label="Loading CHOAM Terminals" /> : null}
    {overview && !overview.supported ? <div className="empty">{overview.reason || "CHOAM terminal placement is unavailable."}</div> : null}
    {overview?.supported ? <div className="settings-list-wrap choam-terminals-table-wrap"><table className="settings-list-table choam-terminals-table">
      <thead><tr><th>Trade Post</th><th>Coverage</th><th>Position</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>{overview.tradeCenters.map((center) => {
        const placements = overview.placements.filter((entry) => entry.trade_center_key === center.key && entry.actor_present);
        const installed = placements.length;
        // Each post covers the partitions of its own map; older APIs only sent
        // the Hagga Basin list.
        const instances = center.instances || fallbackSietches;
        const activeSietches = center.instanceCount ?? instances.length;
        const installedDimensions = new Set(placements.map((entry) => Number(entry.dimension_index)));
        const complete = activeSietches > 0 && installed >= activeSietches;
        const saving = savingKey === center.key;
        const expanded = expandedKey === center.key;
        const partitionsOpen = partitionsKey === center.key;
        return <Fragment key={center.key}>
          <tr>
            <td><strong>{center.name}</strong>{center.mapName ? <span className="choam-terminal-map">{center.mapName}</span> : null}</td>
            <td className="choam-terminal-coverage">{installed} / {activeSietches} Sietches</td>
            <td className="choam-terminal-position">
              <span className={`badge ${center.custom ? "badge-warn" : "badge-info"}`}>{center.custom ? "Custom" : "Default"}</span>
            </td>
            <td className="choam-terminal-status">
              <span className={`badge ${complete ? "badge-pass" : installed ? "badge-warn" : "badge-info"}`}>
                {complete ? "Installed" : installed ? "Partial" : "Not Installed"}
              </span>
            </td>
            <td className="choam-terminal-actions-cell"><div className="action-row choam-terminal-actions">
              {installed
                ? <button className="danger" disabled={saving} onClick={() => onRemove(center)}>{saving ? "Working..." : "Remove"}</button>
                : <button disabled={saving} onClick={() => onInstall(center)}>{saving ? "Working..." : "Install"}</button>}
              <button className="choam-partitions-toggle" disabled={saving || !instances.length} title="Install or remove this trade post's terminal in one partition" aria-expanded={partitionsOpen} onClick={() => setPartitionsKey(partitionsOpen ? "" : center.key)}><List size={16} /> {partitionsOpen ? "Close" : "Partitions"}</button>
              <button className="choam-position-toggle" disabled={saving} title="Set the position this trade post's terminals install at" onClick={() => setExpandedKey(expanded ? "" : center.key)}><MapPin size={16} /> {expanded ? "Close" : "Set Position"}</button>
            </div></td>
          </tr>
          {partitionsOpen ? <tr className="choam-partitions-row"><td colSpan={5}>
            <ul className="choam-partition-list">
              {instances.map((instance) => {
                const here = installedDimensions.has(Number(instance.dimension_index));
                return <li key={instance.partition_id} className="choam-partition-item">
                  <span className="choam-partition-label">{instance.label}</span>
                  <span className={`badge ${here ? "badge-pass" : "badge-info"}`}>{here ? "Installed" : "Not Installed"}</span>
                  {here
                    ? <button className="danger" disabled={saving} onClick={() => onRemove(center, instance)}>{saving ? "Working..." : "Remove"}</button>
                    : <button disabled={saving} onClick={() => onInstall(center, instance)}>{saving ? "Working..." : "Install"}</button>}
                </li>;
              })}
            </ul>
          </td></tr> : null}
          {expanded ? <tr className="choam-position-editor-row"><td colSpan={5}>
            <ChoamPositionEditor
              center={center}
              limits={overview.positionLimits}
              saving={saving}
              onSave={onSavePosition}
              onReset={onResetPosition}
              onClose={() => setExpandedKey("")}
            />
          </td></tr> : null}
        </Fragment>;
      })}</tbody>
    </table></div> : null}
  </section>;
}

type ChoamPlayerOption = { id: string; name: string };


// The stored quaternion is pure yaw; heading is that yaw plus the mesh's 90
// degree front offset, i.e. the direction the console actually points.
function formFromTransform(transform: ChoamTransform) {
  const yaw = (Math.atan2(transform.qz, transform.qw) * 2 * 180) / Math.PI;
  return {
    x: String(transform.x),
    y: String(transform.y),
    z: String(transform.z),
    heading: String(Math.round(normalizeHeading(yaw + 90) * 10) / 10)
  };
}

function finiteField(value: string) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeHeading(value: number) {
  if (!Number.isFinite(value)) return 0;
  return ((value % 360) + 360) % 360;
}

// World heading, not the stored yaw: 0 points along +X, 90 along +Y, and the
// dial draws +Y upward so it reads like a map rather than a rotation value.
export function HeadingDial({ value, onChange }: { value: number; onChange: (next: number) => void }) {
  const ref = useRef<SVGSVGElement | null>(null);
  const size = 160;
  const centre = size / 2;
  const radius = 52;
  const radians = (normalizeHeading(value) * Math.PI) / 180;
  const tipX = centre + radius * Math.cos(radians);
  const tipY = centre - radius * Math.sin(radians);

  function headingFromEvent(event: { clientX: number; clientY: number }) {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return null;
    const dx = event.clientX - (box.left + box.width / 2);
    const dy = (box.top + box.height / 2) - event.clientY;
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return null;
    return normalizeHeading((Math.atan2(dy, dx) * 180) / Math.PI);
  }

  function handlePointer(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.buttons === 0 && event.type === "pointermove") return;
    const heading = headingFromEvent(event);
    if (heading !== null) onChange(heading);
  }

  return <svg
    ref={ref}
    className="choam-dial"
    viewBox={`0 0 ${size} ${size}`}
    role="slider"
    tabIndex={0}
    aria-label="Direction the terminal faces, in degrees"
    aria-valuemin={0}
    aria-valuemax={359}
    aria-valuenow={Math.round(normalizeHeading(value))}
    onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); handlePointer(event); }}
    onPointerMove={handlePointer}
    onKeyDown={(event) => {
      const step = event.shiftKey ? 15 : 1;
      if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); onChange(normalizeHeading(value + step)); }
      if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); onChange(normalizeHeading(value - step)); }
    }}
  >
    <circle cx={centre} cy={centre} r={radius + 8} className="choam-dial-face" />
    {[0, 45, 90, 135, 180, 225, 270, 315].map((tick) => {
      const tickRadians = (tick * Math.PI) / 180;
      const inner = tick % 90 === 0 ? radius - 6 : radius - 3;
      return <line
        key={tick}
        x1={centre + inner * Math.cos(tickRadians)}
        y1={centre - inner * Math.sin(tickRadians)}
        x2={centre + (radius + 1) * Math.cos(tickRadians)}
        y2={centre - (radius + 1) * Math.sin(tickRadians)}
        className={tick % 90 === 0 ? "choam-dial-tick choam-dial-tick-major" : "choam-dial-tick"}
      />;
    })}
    <text x={size - 6} y={centre + 4} className="choam-dial-axis" textAnchor="end">+X</text>
    <text x={centre} y={14} className="choam-dial-axis" textAnchor="middle">+Y</text>
    <line x1={centre} y1={centre} x2={tipX} y2={tipY} className="choam-dial-needle" />
    <circle cx={tipX} cy={tipY} r={7} className="choam-dial-grip" />
    <circle cx={centre} cy={centre} r={3} className="choam-dial-hub" />
  </svg>;
}

export function ChoamPositionEditor({
  center,
  limits,
  saving,
  onSave,
  onReset,
  onClose
}: {
  center: ChoamTradeCenter;
  limits: { radiusUu: number; verticalUu: number };
  saving: boolean;
  onSave: (center: ChoamTradeCenter, position: { x: number; y: number; z: number; yaw: number }, playerId: string) => void;
  onReset: (center: ChoamTradeCenter) => void;
  onClose: () => void;
}) {
  const [players, setPlayers] = useState<ChoamPlayerOption[] | null>(null);
  const [playersLoading, setPlayersLoading] = useState(false);
  const [selectedPlayerId, setSelectedPlayerId] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [captureMessage, setCaptureMessage] = useState("");
  const [captured, setCaptured] = useState<ChoamCapturedPlacement | null>(null);
  // Editable copy of the capture. Heading is the direction the terminal faces
  // (stored yaw + 90), because that is what the operator is actually aiming.
  const [form, setForm] = useState<{ x: string; y: string; z: string; heading: string } | null>(() => formFromTransform(center.transform));
  const [waited, setWaited] = useState(0);
  const [captureState, setCaptureState] = useState<"waiting" | "moving" | null>(null);
  const [cycleSeconds, setCycleSeconds] = useState(0);
  // Each start/stop gets a new generation. This prevents a late response from
  // an earlier request from overwriting the form or stopping a newer capture.
  const captureRunId = useRef(0);
  useEffect(() => () => { captureRunId.current += 1; }, []);

  useEffect(() => {
    let cancelled = false;
    setPlayersLoading(true);
    playersApi.online()
      .then((result) => {
        if (cancelled) return;
        const rows = (result.rows || [])
          .map((row) => ({ id: String(row.actor_id ?? ""), name: String(row.character_name || "").trim() }))
          .filter((player) => player.id && player.name);
        setPlayers(rows);
      })
      .catch(() => { if (!cancelled) setPlayers([]); })
      .finally(() => { if (!cancelled) setPlayersLoading(false); });
    return () => { cancelled = true; };
  }, []);

  async function useCharacterPosition() {
    if (!selectedPlayerId) return;
    const runId = ++captureRunId.current;
    setCapturing(true);
    setCaptured(null);
    setCaptureMessage("");
    setWaited(0);
    setCaptureState(null);
    setCycleSeconds(0);
    const startedAt = Date.now();
    // Reset whenever a save catches the character mid-move, so the progress bar
    // tracks the wait for the NEXT save rather than total elapsed time.
    let cycleStartedAt = Date.now();
    let baseline: ChoamCaptureBaseline | null = null;
    try {
      for (;;) {
        if (runId !== captureRunId.current) return;
        const elapsed = Math.round((Date.now() - startedAt) / 1000);
        setWaited(elapsed);
        setCycleSeconds(Math.round((Date.now() - cycleStartedAt) / 1000));
        if (elapsed > CHOAM_CAPTURE_TIMEOUT_SECONDS) {
          setCaptureMessage("The game has not written that character's position yet. Stand still and try again.");
          return;
        }
        const result = await mapsApi.captureChoamPosition(center.key, selectedPlayerId, baseline);
        if (runId !== captureRunId.current) return;
        if (!result.supported || !result.placement || !result.source) {
          setCaptureMessage(result.reason || "That character has no stored position yet.");
          return;
        }
        if (result.ready) {
          setCaptured(result.placement);
          setForm({
            x: String(result.placement.x),
            y: String(result.placement.y),
            z: String(result.placement.z),
            heading: String(normalizeHeading(result.placement.yaw + 90))
          });
          return;
        }
        setCaptureState(result.state === "moving" ? "moving" : "waiting");
        if (result.state === "moving") cycleStartedAt = Date.now();
        baseline = {
          serial: result.serial || "",
          x: Number(result.source.x),
          y: Number(result.source.y),
          z: Number(result.source.z),
          yaw: Number(result.source.yaw || 0)
        };
        await new Promise((resolve) => setTimeout(resolve, CHOAM_CAPTURE_POLL_MS));
      }
    } catch (error) {
      if (runId === captureRunId.current) {
        setCaptureMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (runId === captureRunId.current) setCapturing(false);
    }
  }

  // Recomputed from the edited values against the post's SHIPPED default, which
  // is what the server validates against on save.
  // Mirrors finiteCoordinate() on the server: Number("") is 0, so a cleared
  // field would otherwise pass validation and silently save that axis as zero.
  const parsed = form
    ? { x: finiteField(form.x), y: finiteField(form.y), z: finiteField(form.z), heading: finiteField(form.heading) }
    : null;
  const editedValid = Boolean(parsed && Object.values(parsed).every((value) => value !== null));
  const edited = editedValid && parsed
    ? { x: parsed.x as number, y: parsed.y as number, z: parsed.z as number, heading: parsed.heading as number }
    : null;
  const base = center.defaultTransform;
  const distanceUu = edited && editedValid && base
    ? Math.sqrt((edited.x - base.x) ** 2 + (edited.y - base.y) ** 2)
    : captured?.distanceUu ?? 0;
  const verticalUu = edited && editedValid && base ? Math.abs(edited.z - base.z) : captured?.verticalUu ?? 0;
  const withinBound = distanceUu <= limits.radiusUu && verticalUu <= limits.verticalUu;
  const distanceMeters = distanceUu / 100;
  const limitMeters = limits.radiusUu / 100;
  const barPercent = Math.min(100, (distanceUu / limits.radiusUu) * 100);
  const hasOnlinePlayers = Boolean(players?.length);

  function setField(field: "x" | "y" | "z" | "heading", value: string) {
    setForm((current) => (current ? { ...current, [field]: value } : current));
  }

  return <div className="choam-position-editor">
    <p className="choam-position-editor-hint">Edit the position directly, or stand where the terminal should go facing the way it should face and capture it from a character.</p>
    <div className="choam-position-editor-controls">
      <label className="compact-select choam-character-select"><span>Character</span>
        <select value={selectedPlayerId} onChange={(event) => { captureRunId.current += 1; setCapturing(false); setSelectedPlayerId(event.target.value); setCaptured(null); setCaptureMessage(""); }} disabled={playersLoading || capturing || !hasOnlinePlayers}>
          <option value="">{playersLoading || !hasOnlinePlayers ? "" : "Select an online character"}</option>
          {(players || []).map((player) => <option key={player.id} value={player.id}>{player.name}</option>)}
        </select>
      </label>
      <button disabled={!selectedPlayerId || capturing} onClick={() => void useCharacterPosition()}>Use Character Position</button>
    </div>
    {capturing ? <div className="choam-capture-steps">
      <div className="choam-capture-step">
        <span className="spinner choam-capture-spinner" aria-hidden="true" />
        <div className="choam-capture-step-body">
          <p className="choam-capture-step-label">Waiting for the game to save the character position</p>
          <span className="choam-capture-bar"><span style={{ width: `${Math.min(100, (cycleSeconds / CHOAM_HEARTBEAT_SECONDS) * 100)}%` }} /></span>
          <p className="choam-capture-step-note">
            {captureState === "moving"
              ? "That save caught the character moving. Waiting for the next one."
              : `Saves happen about once a minute. ${waited}s so far.`}
          </p>
        </div>
      </div>
      <div className="choam-capture-step choam-capture-step-pending">
        <span className="choam-capture-dot" aria-hidden="true" />
        <div className="choam-capture-step-body">
          <p className="choam-capture-step-label">Confirming the character held still across that save</p>
        </div>
      </div>
      <button className="choam-capture-stop" onClick={() => { captureRunId.current += 1; setCapturing(false); }}>Stop waiting</button>
    </div> : null}
    {players && !playersLoading && !players.length ? <p className="empty">No characters are online right now.</p> : null}
    {captureMessage ? <p className="choam-position-editor-message">{captureMessage}</p> : null}
    {form ? <>
      <div className="choam-position-sections">
        <fieldset className="choam-position-section">
          <legend>Position</legend>
          <label>X<input type="number" step="1" value={form.x} onChange={(event) => setField("x", event.target.value)} /></label>
          <label>Y<input type="number" step="1" value={form.y} onChange={(event) => setField("y", event.target.value)} /></label>
          <label>Z<input type="number" step="1" value={form.z} onChange={(event) => setField("z", event.target.value)} /></label>
        </fieldset>
        <fieldset className="choam-position-section choam-position-section-facing">
          <legend>Facing</legend>
          <HeadingDial value={Number(form.heading) || 0} onChange={(next) => setField("heading", String(Math.round(next * 10) / 10))} />
          <label className="choam-heading-value"><span className="sr-only">Facing in degrees</span><input type="number" step="1" value={form.heading} onChange={(event) => setField("heading", event.target.value)} /></label>
        </fieldset>
      </div>
      <p className="choam-position-editor-note">Drag the dial or type a heading. Arrow keys nudge by 1 degree, shift-arrow by 15.</p>
      {!editedValid ? <p className="choam-position-editor-warning">Every value must be a number.</p> : null}
      <div className="choam-position-editor-distance">
        <span>{distanceMeters.toFixed(1)} m from the trade post</span>
        <span className="choam-position-editor-limit">limit {limitMeters.toFixed(1)} m</span>
      </div>
      <div className={`choam-position-bar-track${withinBound ? "" : " choam-position-bar-danger"}`}>
        <span className="choam-position-bar-fill" style={{ width: `${barPercent}%` }} />
      </div>
      {editedValid && !withinBound ? <p className="choam-position-editor-warning">This position is outside the allowed range for this trade post.</p> : null}
    </> : null}
    <p className="choam-position-editor-note">The game writes character positions about once a minute. Capture waits for that write and for the character to hold still across it, so it can take up to two minutes.</p>
    <p className="choam-position-editor-restart">Saving records the position. An installed terminal only moves in-game after a map restart.</p>
    <div className="action-row">
      <button disabled={!editedValid || !withinBound || saving} onClick={() => edited && onSave(center, { x: edited.x, y: edited.y, z: edited.z, yaw: normalizeHeading(edited.heading - 90) }, selectedPlayerId)}>{saving ? "Saving..." : "Save Position"}</button>
      {center.custom ? <button className="danger" disabled={saving} onClick={() => onReset(center)}>{saving ? "Working..." : "Reset to Default"}</button> : null}
      <button disabled={saving} onClick={onClose}>Cancel</button>
    </div>
  </div>;
}

const CHOAM_CAPTURE_TIMEOUT_SECONDS = 150;
const CHOAM_HEARTBEAT_SECONDS = 60;
const CHOAM_CAPTURE_POLL_MS = 3000;

type ModifierSourceState = {
  source: "engine" | "game" | "serverCustom" | "spice";
  label: string;
  file: string;
  fields: UserSettingField[];
  draft: Record<string, string>;
  setDraft: (update: (current: Record<string, string>) => Record<string, string>) => void;
  dirty: string[];
  invalid: string[];
};

type MatchRegionControl = { fieldId: string; enabled: boolean; available: boolean; regionLabel: string; regionValueLabel: string; onToggle: (next: boolean) => void };

function SettingsCardGrid({ fields, values, onChange, viewMode = "grid", emptyMessage = "Select a modifier category.", matchRegionControls }: { fields: UserSettingField[]; values: Record<string, string>; onChange: (id: string, value: string) => void; viewMode?: "grid" | "list"; emptyMessage?: string; matchRegionControls?: MatchRegionControl[] }) {
  if (!fields.length) return <div className="empty">{emptyMessage}</div>;
  if (viewMode === "list") {
    return <div className="settings-list-wrap"><table className="settings-list-table"><thead><tr><th>Modifier</th><th>Setting Key</th><th>Value</th></tr></thead><tbody>{fields.map((field) => {
      const value = values[field.id] ?? field.default ?? "";
      const modified = isModifiedFromDefault(field, value);
      const matchRegion = matchRegionControls?.find((control) => control.fieldId === field.id);
      return <Fragment key={field.id}>
        {(field.clientFile || modified) && <tr className="settings-list-badge-row"><td colSpan={3}>
          {field.clientFile && <span className="badge badge-info settings-list-badge" title={`Also requires updating the client's ${field.clientFile}.`}>Client &quot;{field.clientFile}&quot;</span>}
          {modified && <ModifiedBadge field={field} label={friendlySettingLabel(field.id, field.key || field.id, field.label)} onReset={() => onChange(field.id, field.default ?? "")} />}
        </td></tr>}
        <tr>
          <td><strong>{friendlySettingLabel(field.id, field.key || field.id, field.label)}</strong><small>{fieldCategory(field)}</small></td>
          <td>{field.key || field.id}</td>
          <td>
            {matchRegion && <MatchRegionToggle control={matchRegion} idPrefix={`setting-list-${field.scope}`} fieldLabel={friendlySettingLabel(field.id, field.key || field.id, field.label)} />}
            <SettingInput field={field} value={value} inputId={`setting-list-${field.scope}-${field.id}`} onChange={(nextValue) => onChange(field.id, nextValue)} disabled={matchRegion?.enabled} />
          </td>
        </tr>
        {field.description && <tr className="settings-list-description-row"><td colSpan={3}><span className="settings-field-description"><Info size={14} aria-hidden="true" /><span className="settings-field-description-text">{field.description}</span></span></td></tr>}
      </Fragment>;
    })}</tbody></table></div>;
  }
  return <div className="settings-grid settings-grid-roomy">{fields.map((field) => <SettingControl key={field.id} field={field} value={values[field.id] ?? field.default ?? ""} onChange={(value) => onChange(field.id, value)} matchRegion={matchRegionControls?.find((control) => control.fieldId === field.id)} />)}</div>;
}

// Same visual spec as .bases-rank-segments / .vehicles-rank-segments, under
// its own settings-scoped class names per this repo's CSS scoping convention.
function MatchRegionToggle({ control, idPrefix, fieldLabel }: { control: MatchRegionControl; idPrefix: string; fieldLabel: string }) {
  const groupName = `${idPrefix}-${control.fieldId}-match-region`;
  const title = control.available
    ? `Set from the deployment's region: ${control.regionLabel}, ${control.regionValueLabel}.`
    : `No regional master schedule is defined for ${control.regionLabel || "this deployment's region"} -- set manually.`;
  return <div className="settings-match-region" title={title}>
    <span className="settings-match-region-label">Match Region</span>
    {/* More than one Coriolis field can carry a Match Region toggle at once
        (Cycle Start Hour and Day) -- a bare "Match Region" label would leave
        every toggle on the page indistinguishable to a screen reader. */}
    <div className="settings-match-region-segments" role="radiogroup" aria-label={`Match Region for ${fieldLabel}`}>
      {([["On", true], ["Off", false]] as const).map(([label, isOn]) => (
        <label className="settings-match-region-segment" key={label}>
          <input
            type="radio"
            name={groupName}
            checked={control.enabled === isOn}
            disabled={!control.available}
            onChange={() => control.onToggle(isOn)}
          />
          {label}
        </label>
      ))}
    </div>
  </div>;
}

function ModifiedBadge({ field, label, onReset }: { field: UserSettingField; label: string; onReset: () => void }) {
  const defaultLabel = field.default || "empty";
  return <span className="badge warn settings-modified-badge" title={`Changed from the default (${defaultLabel}).`}>
    Modified
    <button type="button" className="settings-reset-button" title={`Reset to default (${defaultLabel})`} aria-label={`Reset ${label} to its default value`} onClick={(event) => { event.preventDefault(); onReset(); }}><RotateCcw size={12} aria-hidden="true" /></button>
  </span>;
}

function SettingControl({ field, value, onChange, matchRegion }: { field: UserSettingField; value: string; onChange: (value: string) => void; matchRegion?: MatchRegionControl }) {
  const label = friendlySettingLabel(field.id, field.key || field.id, field.label);
  const inputId = `setting-${field.scope}-${field.id}`;
  const modified = isModifiedFromDefault(field, value), shownDefault = field.default || "empty";
  return <div className={`settings-field sp-maps-mod ${modified ? "changed" : ""} ${settingValueIsValid(field, value) ? "" : "invalid"}`}>
    <div className="sp-maps-mod-name" title={field.key || field.id}>
      {/* A label click activates a switch; for True/False fields the name only names it. */}
      <label htmlFor={inputId} onClick={booleanSettingValues(field) ? (event) => event.preventDefault() : undefined}><strong>{label}</strong></label>
      {field.description && <small>{field.description}</small>}
      {field.clientFile && <small><span className="sp-badge info" title={`Also requires updating the client's ${field.clientFile}.`}>Client &quot;{field.clientFile}&quot;</span></small>}
      {matchRegion && <MatchRegionToggle control={matchRegion} idPrefix={`setting-${field.scope}`} fieldLabel={label} />}
    </div>
    <div className="sp-maps-mod-input"><SettingInput field={field} value={value} inputId={inputId} onChange={onChange} disabled={matchRegion?.enabled} /></div>
    {modified ? <button type="button" className="sp-btn ghost square sm" title={`Reset to default (${shownDefault})`} aria-label={`Reset ${label} to its default value`} onClick={() => onChange(field.default ?? "")}><Undo2 size={16} aria-hidden="true" /></button> : <span />}
  </div>;
}

// True/False modifiers as a switch. Option lists that only hold True/False
// keep their own spelling of the two values.
function booleanSettingValues(field: UserSettingField): [string, string] | null {
  if (field.options?.length) {
    const on = field.options.find((option) => /^true$/i.test(option));
    const off = field.options.find((option) => /^false$/i.test(option));
    return field.options.length === 2 && on && off ? [on, off] : null;
  }
  return field.type === "boolean" ? ["True", "False"] : null;
}

function SettingInput({ field, value, inputId, onChange, disabled }: { field: UserSettingField; value: string; inputId: string; onChange: (value: string) => void; disabled?: boolean }) {
  const booleanValues = booleanSettingValues(field);
  // Numbers get a slider beside the field; True/False is a switch.
  const sliderRange = booleanValues ? null : settingSliderRange(field, value);
  // An empty value (inherit / game default) has no position; the track shows
  // without a handle until it is moved.
  const sliderUnset = Boolean(sliderRange) && String(value).trim() === "";
  // Seconds also read as days / hours / minutes, live while sliding or typing.
  const duration = isSecondsField(field) ? formatSecondsDuration(value) : "";
  const input = booleanValues
    ? <SettingSwitch inputId={inputId} checked={normalizeBooleanText(value) === "True"} onLabel={booleanValues[0]} offLabel={booleanValues[1]} disabled={disabled}
      onChange={(checked) => onChange(checked ? booleanValues[0] : booleanValues[1])} />
    : field.options?.length
    ? <select id={inputId} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>{field.options.map((option) => <option key={option} value={option}>{option}</option>)}</select>
    : field.type === "integer" || field.type === "number"
      ? <div className="setting-number-control">
        {sliderRange && <input type="range" className={`setting-slider${sliderUnset ? " unset" : ""}`} aria-label={`${friendlySettingLabel(field.id, field.key || field.id, field.label)} slider`} aria-valuetext={sliderUnset ? "Not set" : duration ? `${value} seconds, ${duration}` : undefined} style={{ "--slider-progress": sliderUnset ? 0 : sliderFraction(sliderRange, value) } as CSSProperties} min={sliderRange.origin} max={sliderRange.end} step={sliderRange.step} value={sliderPosition(sliderRange, value)} disabled={disabled} onChange={(event) => onChange(sliderValueText(sliderRange, Number(event.target.value)))} />}
        <input id={inputId} type="number" title={sliderRange && sliderRange.source !== "allowed" ? "The slider covers common values. You can type a value beyond it." : undefined} step={field.type === "integer" ? "1" : "any"} min={field.minimum ?? undefined} max={field.maximum ?? undefined} placeholder={field.allowEmpty ? "Use inherited or game defaults" : undefined} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
        {duration && <output className="setting-duration" htmlFor={inputId}>= {duration}</output>}
      </div>
      : String(value).length > 72 || value.includes("(")
        ? <textarea id={inputId} rows={3} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
        : <input id={inputId} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />;
  const bounded = field.minimum != null || field.maximum != null;
  const range = field.minimum != null && field.maximum != null
    ? `${field.minimum}–${field.maximum}`
    : field.minimum != null
      ? `${field.minimum} or greater`
      : `${field.maximum} or less`;
  const recommended = field.recommendedMinimum != null || field.recommendedMaximum != null;
  const recommendedRange = field.recommendedMinimum != null && field.recommendedMaximum != null
    ? `${field.recommendedMinimum}–${field.recommendedMaximum}`
    : field.recommendedMinimum != null
      ? `${field.recommendedMinimum} or greater`
      : `${field.recommendedMaximum} or less`;
  const numericCandidate = String(value).trim();
  const numericValue = Number(numericCandidate);
  const hasNumericValue = numericCandidate !== "" && Number.isFinite(numericValue);
  const belowRecommendation = recommended && hasNumericValue && field.recommendedMinimum != null && numericValue < field.recommendedMinimum;
  const aboveRecommendation = recommended && hasNumericValue && field.recommendedMaximum != null && numericValue > field.recommendedMaximum;
  return <>
    {input}
    {bounded && <small className="muted settings-value-constraint">Allowed: {range}{field.type === "integer" ? " (whole numbers)" : ""}{field.allowEmpty ? ". Leave empty to use inherited or game defaults." : ""}</small>}
    {recommended && <small className="muted settings-value-constraint">Recommended: {recommendedRange}</small>}
    {aboveRecommendation && <small className="settings-value-recommendation-warning">Above Funcom&apos;s recommended range. Higher values may increase server and client load.</small>}
    {belowRecommendation && <small className="settings-value-recommendation-warning">Below Funcom&apos;s recommended range. Lower values may produce unsupported gameplay behavior.</small>}
  </>;
}

export function MemoryUsageBar({ row, fallback, configuredLimit, swapEnabled = false }: { row: LiveMapMemoryRow | null; fallback: string; configuredLimit?: unknown; swapEnabled?: boolean }) {
  if (!row) return <span className="muted">{fallback}</span>;
  const configuredLimitBytes = memoryValueToBytes(String(configuredLimit || ""));
  const limitBytes = configuredLimitBytes || row.limitBytes;
  const showSwap = swapEnabled && row.swapSupported === true;
  const swapUsedBytes = showSwap ? Math.max(0, Number(row.swapUsedBytes) || 0) : 0;
  const swapLimitBytes = showSwap ? Math.max(0, Number(row.swapLimitBytes) || 0) : 0;
  const combinedLimitBytes = limitBytes + swapLimitBytes;
  const measuredUsedBytes = row.usedBytes + swapUsedBytes;
  const percentDenominator = showSwap && combinedLimitBytes > 0 ? combinedLimitBytes : limitBytes;
  const percent = percentDenominator > 0 ? Math.max(0, Math.min(100, (measuredUsedBytes / percentDenominator) * 100)) : Math.max(0, Math.min(100, Number(row.percent) || 0));
  const ramCapacityWidth = showSwap && combinedLimitBytes > 0 ? (limitBytes / combinedLimitBytes) * 100 : 100;
  const swapCapacityWidth = showSwap && combinedLimitBytes > 0 ? (swapLimitBytes / combinedLimitBytes) * 100 : 0;
  const ramFillWidth = limitBytes > 0 ? Math.max(0, Math.min(100, (row.usedBytes / limitBytes) * 100)) : percent;
  const swapFillWidth = swapLimitBytes > 0 ? Math.max(0, Math.min(100, (swapUsedBytes / swapLimitBytes) * 100)) : 0;
  const title = showSwap
    ? `${formatBytes(row.usedBytes)} RAM used of ${formatBytes(limitBytes)}; ${formatBytes(swapUsedBytes)} swap used of ${formatBytes(swapLimitBytes)}; ${formatBytes(combinedLimitBytes)} combined allowance.`
    : `${formatBytes(row.usedBytes)} RAM used of ${formatBytes(limitBytes)}.`;
  return <div className={`memory-usage-cell${showSwap ? " swap-active" : ""}`} title={title}>
    <div className="memory-usage-bar" role="progressbar" aria-label={showSwap ? "Combined RAM and swap usage" : "RAM usage"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Number(percent.toFixed(1))}>
      <span className="memory-usage-zone memory-usage-ram-zone" style={{ width: `${ramCapacityWidth}%` }}><span className="memory-usage-ram" style={{ width: `${ramFillWidth}%` }} /></span>
      {showSwap && swapCapacityWidth > 0 ? <span className="memory-usage-zone memory-usage-swap-zone" style={{ width: `${swapCapacityWidth}%` }}><span className="memory-usage-swap" style={{ width: `${swapFillWidth}%` }} /></span> : null}
    </div>
    <strong>{percent.toFixed(1)}%</strong>
    {showSwap
      ? <span className="memory-usage-detail"><span>{formatGiB(row.usedBytes)} / {formatGiB(limitBytes)} RAM</span><span className="memory-swap-used">+ {formatGiB(swapLimitBytes)} Swap</span><span className="memory-swap-consumed">({formatGiB(swapUsedBytes)} Used)</span></span>
      : <span className="memory-usage-detail">{formatBytes(row.usedBytes)} / {formatBytes(limitBytes)}</span>}
  </div>;
}

function sietchHasPassword(row: SietchRow | null | undefined, draft?: { password: string }) {
  return Boolean(row?.passwordSet || row?.password || (draft?.password && draft.password !== SIETCH_PASSWORD_MASK));
}

function sietchPasswordInputValue(row: SietchRow, draft: { password: string }, touched: boolean) {
  if (touched) return draft.password;
  return row.passwordSet ? SIETCH_PASSWORD_MASK : draft.password;
}

function defaultSietchName(row: SietchRow) {
  const dimension = Number(row.dimension);
  if (dimension === 0) return "Sietch Abbir";
  if (dimension === 1) return "Sietch Alraab";
  return `Sietch ${dimension + 1}`;
}

function sietchTargetDisplayName(row: SietchRow, draftDisplayName?: string) {
  const draft = String(draftDisplayName ?? "").trim();
  if (draft) return draft;
  return defaultSietchName(row) || row.displayName || `partition ${row.partitionId}`;
}

function PolarCombatFields({ maximum, partitions, combatByPartition, draft, disabled, renderAction, onChange }: {
  maximum: number;
  partitions: Record<string, unknown>[];
  combatByPartition: Map<string, PartitionCombatStateRow>;
  draft: Record<number, "pve" | "pvp">;
  disabled: boolean;
  renderAction: (index: number) => ReactNode;
  onChange: (world: number, mode: "pve" | "pvp" | "") => void;
}) {
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 64) return null;
  return <section className="action-section nested-action" aria-label="Combat Modes">
    <h4>Combat Modes</h4>
    <div className="polar-combat-fields">
      <div className="polar-combat-row polar-combat-heading" aria-hidden="true"><span>World</span><span>Combat Mode</span><span>Action</span></div>
      {Array.from({ length: maximum }, (_, index) => {
        const partitionId = String(partitions[index]?.partitionId || "");
        const state = combatByPartition.get(partitionId)?.configuredState;
        const savedMode = state === "PVP" ? "pvp" : state === "PVE" ? "pve" : "";
        return <div className="polar-combat-row" key={index}>
          <span>{maximum === 1 ? "Polar Sink" : `World ${index + 1}`}</span>
          <select aria-label={maximum === 1 ? "Combat Mode" : `World ${index + 1} Combat Mode`} value={draft[index + 1] || savedMode} disabled={disabled} onChange={(event) => {
            const mode = event.target.value === "pvp" ? "pvp" : event.target.value === "pve" ? "pve" : "";
            onChange(index + 1, mode === savedMode ? "" : mode);
          }}>
            {!savedMode && <option value="">{state === "CONFLICT" ? "Conflict" : partitionId ? "Unknown" : "Server Default"}</option>}
            <option value="pve">PvE</option>
            <option value="pvp">PvP</option>
          </select>
          <div className="polar-combat-action">{renderAction(index)}</div>
        </div>;
      })}
    </div>
  </section>;
}

export function MapDisplayName({ mapId, instanceName, sietch, draft, combatState, combatRestartRequired = false, hideMapId = false }: { mapId: string; instanceName?: string; sietch?: SietchRow | null; draft?: { password: string }; combatState?: PartitionCombatStateRow["configuredState"]; combatRestartRequired?: boolean; hideMapId?: boolean }) {
  const passwordSet = sietchHasPassword(sietch, draft);
  const friendlyName = friendlyMapName(mapId);
  const instanceLabel = String(instanceName || sietch?.displayName || "").trim();
  const rawLabel = hideMapId ? instanceLabel : instanceLabel ? `${mapId}: ${instanceLabel}` : mapId;
  const combatBadge = combatState ? <CombatStatusBadge state={combatState} restartRequired={combatRestartRequired} /> : null;
  const showDetails = hasFriendlyMapName(mapId) && Boolean(rawLabel);
  return <span className="map-display-name">
    <span className="map-display-name-primary">{passwordSet && <Lock size={15} aria-label="Password set" />}<strong>{friendlyName}</strong>{!showDetails ? combatBadge : null}</span>
    {showDetails && <span className="map-display-name-details"><small className="map-display-name-id">{rawLabel}</small>{combatBadge}</span>}
  </span>;
}

export function CombatStatusBadge({ state, restartRequired = false }: { state: PartitionCombatStateRow["configuredState"]; restartRequired?: boolean }) {
  const helpId = useId();
  const normalized = state === "PVP" || state === "PVE" || state === "CONFLICT" ? state : "UNKNOWN";
  const label = normalized === "PVP" ? "PvP" : normalized === "PVE" ? "PvE" : normalized === "CONFLICT" ? "Conflict" : "Unknown";
  const detail = normalized === "UNKNOWN"
    ? "The saved UserGame combat selection could not be determined."
    : normalized === "CONFLICT"
      ? "UserGame has overlapping PvP/PvE selections. This is a Console configuration warning, not a verified game error."
      : `Saved UserGame selection: ${label}. Custom Settings' PVPMode is separate; this badge does not verify combat rules in game.`;
  const title = restartRequired ? `${detail} Restart required to apply the saved setting.` : detail;
  return <span className={`combat-status-badge combat-status-${normalized.toLowerCase()}`}>{label}<InfoTooltip id={helpId} label={`About ${label} combat settings`} portal>{title}</InfoTooltip></span>;
}

// The status pill is the row's one status indicator. Anything but Ready gets
// an info button whose overlay says what the state means and why.
export function MapRuntimeStatus({ value, detail }: { value: unknown; detail?: unknown }) {
  const label = String(value || "Not Available");
  const explanation = String(detail || mapRuntimeStatusDetail(label));
  const tooltipId = useId();
  return <span className="map-runtime-status">
    <span className="map-runtime-status-line"><StatusPill value={label} />{/^Ready$/i.test(label) ? null : <InfoTooltip id={`map-status-${tooltipId}`} label={`About status ${label}`} portal>{detail ? `${mapRuntimeStatusDetail(label)} ${String(detail)}` : explanation}</InfoTooltip>}</span>
    {detail ? <small className="map-runtime-status-detail">{String(detail)}</small> : null}
  </span>;
}

function mapRuntimeStatusDetail(value: string) {
  if (/^Ready$/i.test(value)) return "Travel-ready: the map has a server ID, endpoint, and farm readiness.";
  if (/^Loading$/i.test(value)) return "The container/server is up, but travel should wait until farm readiness is true.";
  if (/^Starting$/i.test(value)) return "A server is assigned, but it has not reported alive yet.";
  if (/^Queued$/i.test(value)) return "This map is configured Always On and is waiting for the autoscaler to start it.";
  if (/^Not Running$/i.test(value)) return "No active server is assigned for this map.";
  if (/^Configuring$/i.test(value)) return "Map configuration is being updated.";
  return "Runtime state from map registration and readiness checks.";
}

function passwordPlaceholder(passwordSet: boolean) {
  return "Empty for none";
}

function filterSettingsFields(fields: UserSettingField[], query: string) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return fields;
  return fields.filter((field) => {
    const label = friendlySettingLabel(field.id, field.key || field.id, field.label);
    const category = fieldCategory(field);
    const haystack = `${label} ${field.id} ${field.key || ""} ${field.section || ""} ${category} ${field.description || ""}`.toLowerCase();
    return haystack.includes(needle);
  });
}

// "Select a modifier category." is only correct once the schema has arrived and
// actually has fields -- otherwise it points the admin at an empty dropdown.
export function modifierEmptyMessage(schemaLoaded: boolean, fieldCount: number, query: string, category = "") {
  if (!schemaLoaded) return "Settings schema is loading.";
  if (!fieldCount) return "No modifiers available for this target.";
  if (String(query || "").trim()) return "No modifiers match your filter.";
  if (category === MODIFIED_CATEGORY) return "Every setting is at its default value.";
  return "Select a modifier category.";
}

function filterActiveSpicefields(rows: ActiveSpicefieldRow[], query: string) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => `${row.map_name} ${friendlyMapName(row.map_name)} ${row.field_type} dimension ${row.dimension_index} ${row.field_id}`.toLowerCase().includes(needle));
}


function friendlySettingLabel(id: string, fallback: string, explicit = "") {
  return String(explicit || "").trim() || titleCaseWords(id.replace(/^partition_/, "").replace(/_/g, " ")) || titleCaseWords(fallback);
}

function normalizeBooleanText(value: string) {
  return /^(1|true|yes|on)$/i.test(String(value)) ? "True" : "False";
}

export function settingValueIsValid(field: UserSettingField, value: string) {
  const candidate = String(value ?? "").trim();
  if (!candidate && field.allowEmpty) return true;
  if (field.options?.length) return field.options.includes(candidate);
  if (field.type === "boolean") return /^(true|false)$/i.test(candidate);
  if (field.type !== "integer" && field.type !== "number") return true;
  if (!candidate || (field.type === "integer" && !/^-?\d+$/.test(candidate))) return false;
  const parsed = Number(candidate);
  if (!Number.isFinite(parsed)) return false;
  if (field.minimum != null && parsed < field.minimum) return false;
  if (field.maximum != null && parsed > field.maximum) return false;
  return true;
}

function parseUserSettingsMap(text: string) {
  return Object.fromEntries(parseUserSettingRows(text).map((row) => [String(row.key || row.setting), String(row.value ?? "")]));
}

// A boolean control always emits "True"/"False", but the stored value can be
// "1"/"0" (Hydration.SunExposureEnabled) or lowercase "true"/"false". Compare the
// normalized form so re-picking the value a field already has is not treated as a
// pending change -- saving UserEngine/UserGame restarts the maps.
function settingValueChanged(field: UserSettingField | undefined, original: string, draft: string) {
  if (original === draft) return false;
  if (field?.type === "boolean" && original !== "" && draft !== "") return normalizeBooleanText(original) !== normalizeBooleanText(draft);
  return true;
}

// How many settings a generated client ini actually carries: every line that is
// not blank, a "; comment", or a "[Section]" header.
export function countIniOverrides(content: string) {
  return String(content || "").split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    return trimmed !== "" && !trimmed.startsWith(";") && !trimmed.startsWith("[");
  }).length;
}

// Drives the "Modified" badge: does this field's current value differ from the
// schema default? Shares settingValueChanged so a boolean stored as 1/0 is not
// permanently flagged against a "True"/"False" selection.
export function isModifiedFromDefault(field: UserSettingField, value: string) {
  return settingValueChanged(field, String(field.default ?? ""), String(value ?? ""));
}

// Whether a Coriolis field's "Match Region" toggle should infer as On for a
// freshly loaded saved value: the value already equals the region's value
// for this field (hour or day -- the logic never depended on which). Any
// other saved value -- including the untouched schema default -- is treated
// as a deliberate value and must never be silently overwritten, so it infers
// Off. (A scope that has genuinely never had this field saved gets the
// region's value written once, server-side, at startup -- see
// migrate_coriolis_region_fields in usersettings.py -- so by the time this
// runs "default" and "unset" are no longer the same question.)
export function coriolisFieldMatchesRegionInference(field: UserSettingField | undefined, savedValue: string, regionValue: number | undefined): boolean {
  if (!field || regionValue === undefined) return false;
  const fieldDefault = String(field.default ?? "");
  const resolved = String(savedValue ?? fieldDefault);
  return Number(resolved) === regionValue;
}

// Pseudo-category listed alongside the real ones, so an admin can see just the
// settings this target overrides.
export const MODIFIED_CATEGORY = "Modified";

// A field would drop out of the "Modified" view the instant its value matched the
// default again -- typing "10" over "25" hits the default on the last keystroke and
// yanks the row out from under the cursor. Keep whatever is modified in the saved
// values visible until the next save settles it, and add anything the draft has
// changed since.
export function modifiedSettingsFields(fields: UserSettingField[], saved: Record<string, string>, draft: Record<string, string>) {
  return fields.filter((field) => {
    const savedValue = saved[field.id] ?? field.default ?? "";
    const draftValue = draft[field.id] ?? field.default ?? "";
    return isModifiedFromDefault(field, savedValue) || isModifiedFromDefault(field, draftValue);
  });
}

// The values a reload after a save brings, with every edit made while the save
// ran kept: a field whose draft no longer matches what was being saved was
// changed meanwhile, and the reload must not throw that change away.
export function keepEditsMadeDuringSave(loaded: Record<string, string>, current: Record<string, string>, draftAtSave?: Record<string, string>) {
  if (!draftAtSave) return loaded;
  const editedMeanwhile = Object.entries(current).filter(([fieldId, value]) => value !== (draftAtSave[fieldId] ?? ""));
  return editedMeanwhile.length ? { ...loaded, ...Object.fromEntries(editedMeanwhile) } : loaded;
}

export function changedKeys(original: Record<string, string>, draft: Record<string, string>, fields: UserSettingField[]) {
  return fields
    .filter((field) => settingValueChanged(field, String(original[field.id] ?? ""), String(draft[field.id] ?? "")))
    .map((field) => field.id);
}

export function valuesForDirtyFields(original: Record<string, string>, draft: Record<string, string>, fields: UserSettingField[]) {
  return Object.fromEntries(fields
    .filter((field) => settingValueChanged(field, String(original[field.id] ?? ""), String(draft[field.id] ?? "")))
    .map((field) => [field.id, String(draft[field.id] ?? field.default ?? "")]));
}


// Shown instead of writing when isSietchWriteTarget rejects a row, so a
// refused Restart or Save says why rather than appearing to do nothing.
const SIETCH_PARTITION_IDS_UNREADABLE =
  "Sietch partition IDs could not be read from the server, so this change cannot be applied to the right Sietch. Reload the Maps tab and try again.";

function memoryForMap(rows: LiveMapMemoryRow[], map: string, row?: Record<string, unknown>) {
  const normalized = normalizeMapKey(map);
  const partitionId = String(row?.partitionId || row?.partition || "").trim();
  const partitionMatch = partitionId ? rows.find((memoryRow) => {
    const container = memoryRow.container.toLowerCase();
    return container.endsWith(`-${partitionId.toLowerCase()}`);
  }) || null : null;
  if (partitionMatch) return partitionMatch;
  if (partitionId && (normalized === "survival_1" || normalized === "deepdesert_1" || normalized === "polarcap_1")) return null;
  return rows.find((memoryRow) => memoryRowBelongsToMap(memoryRow, map)) || null;
}

// Whether a live memory sample belongs to a map, partitions included
// (dune-server-survival-1-31 belongs to Survival_1).
function memoryRowBelongsToMap(sample: LiveMapMemoryRow, map: string) {
  const normalized = normalizeMapKey(map);
  const containerMap = normalizeContainerMapKey(map);
  const container = String(sample.container || "").toLowerCase();
  return normalizeMapKey(sample.map) === normalized
    || normalizeContainerMapKey(sample.map) === containerMap
    || container === `dune-server-${containerMap}`
    || container.startsWith(`dune-server-${containerMap}-`);
}

const MAP_MODE_DRAFTS_KEY = "arrakis.mapsModeDrafts";

function readMapModeDrafts(): Record<string, MapModeValue> {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(MAP_MODE_DRAFTS_KEY) || "null");
    if (stored && typeof stored === "object") {
      return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, MapModeValue] =>
        MAP_MODE_OPTIONS.some((option) => option.value === entry[1])));
    }
  } catch {
    // Storage blocked or unreadable: start without picks.
  }
  return {};
}

function countPlayers(players: { map: string; partitionId: string }[], partitionMaps: globalThis.Map<string, string>) {
  const byMap = new globalThis.Map<string, number>();
  const byPartition = new globalThis.Map<string, number>();
  for (const player of players) {
    const map = player.map || partitionMaps.get(player.partitionId) || "";
    if (map) byMap.set(normalizeMapKey(map), (byMap.get(normalizeMapKey(map)) || 0) + 1);
    if (player.partitionId && player.partitionId !== "0") byPartition.set(player.partitionId, (byPartition.get(player.partitionId) || 0) + 1);
  }
  return { byMap, byPartition };
}

function combinePolarWorldMemory(worlds: { measuredMemory: LiveMapMemoryRow | null; status: string }[]): LiveMapMemoryRow | null {
  const running = worlds.filter((world) => world.measuredMemory || mapCanForceDespawn(world));
  if (running.some((world) => !world.measuredMemory)) return null;
  const rows = running.flatMap((world) => world.measuredMemory ? [world.measuredMemory] : []);
  if (!rows.length) return null;
  return {
    container: "",
    map: "PolarCap_1",
    raw: "",
    percent: 0,
    usedBytes: rows.reduce((sum, row) => sum + row.usedBytes, 0),
    limitBytes: rows.reduce((sum, row) => sum + row.limitBytes, 0),
    swapUsedBytes: rows.reduce((sum, row) => sum + (row.swapUsedBytes ?? 0), 0),
    swapLimitBytes: rows.reduce((sum, row) => sum + (row.swapLimitBytes ?? 0), 0),
    swapSupported: rows.every((row) => row.swapSupported === true)
  };
}

export function memoryForDisplayedMap(rows: LiveMapMemoryRow[], map: string, row?: Record<string, unknown>, primaryDeepDesertPartition?: Record<string, unknown>) {
  if (/^DeepDesert_/i.test(map) && primaryDeepDesertPartition) {
    return memoryForMap(rows, map, {
      ...row,
      partitionId: primaryDeepDesertPartition.partitionId ?? primaryDeepDesertPartition.partition
    });
  }
  return memoryForMap(rows, map, row);
}

export function statusWithLiveMemory(status: string, memoryRow: LiveMapMemoryRow | null, mode?: unknown) {
  const normalized = String(status || "Not Available");
  if (/^Always On$/i.test(String(mode || "").trim()) && /^(Not Running|Not Available|Unallocated|Assigned|Idle|Starting|Queued)$/i.test(normalized)) {
    return memoryRow ? "Loading" : "Queued";
  }
  if (!memoryRow) return normalized;
  if (/^(Not Running|Not Available|Unallocated|Assigned|Idle|Starting)$/i.test(normalized)) {
    return "Loading";
  }
  return normalized;
}

function liveMemoryIsReadyMode(mode: unknown) {
  return /^(Always On|Core Map)$/i.test(String(mode || "").trim());
}

function liveMemoryIsPendingStatus(status: unknown) {
  return /^(Ready|Running|Starting|Loading|Warming|Assigned|Queued|Idle)$/i.test(String(status || "").trim());
}

function partitionMemoryValue(memoryText: string, partitionId: string, fallback: string, mapName = "Survival_1") {
  const target = `${mapName}:${partitionId}`;
  const row = parseMemoryRows(memoryText).find((item) => String(item.map || "") === target);
  return String(row?.memory || fallback || "");
}

// `combatRow`, when available, comes from the /api/maps/combat-state
// resolver (see console/api/src/services/mapCombatState.js), which derives
// PvP/PvE state from the partition's effective UserGame.ini configuration.
// This function must NOT infer PvP/PvE from `row.dimension` — dimension
// index is positional metadata only and does not determine combat state
// (see the "Dual Deep Desert" resolver contract).
//
// `combatRow.serverDisplayName`, when present, is the effective, merged
// Bgd.ServerDisplayName (partition -> map -> global UserEngine.ini) — the
// name a player actually sees in-game. It takes precedence over the
// synthesized "Deep Desert N (PvP/PvE)" text below.
type DeepDesertCombatDisplayRow = Partial<PartitionCombatStateRow> & Pick<PartitionCombatStateRow, "configuredState">;

// A layout change creates partition rows before every downstream combat-state
// read has caught up. During that short window, show the roles the operator
// selected instead of flashing each new row's template/default PvE badge and
// changing it later. Once the task finishes, the server-resolved state becomes
// authoritative again.
export function deepDesertLayoutCombatRow(
  row: Record<string, unknown>,
  resolved: PartitionCombatStateRow | null,
  configuring: boolean,
  thirdRole: "pve" | "pvp",
  primaryRole: "pve" | "pvp" | null = null
): DeepDesertCombatDisplayRow | null {
  if (!configuring) return resolved;
  const dimension = Number(row.dimension ?? row.dimensionIndex);
  const configuredState = dimension === 0
    ? (primaryRole === "pvp" ? "PVP" : "PVE")
    : dimension === 1
      ? (primaryRole === "pvp" ? "PVE" : "PVP")
      : dimension === 2
        ? (thirdRole === "pvp" ? "PVP" : "PVE")
        : "UNKNOWN";
  return { ...resolved, configuredState, configurationDrift: false, restartRequired: false };
}

export function deepDesertPartitionName(row: Record<string, unknown>, combatRow?: DeepDesertCombatDisplayRow | null) {
  const configuredName = String(combatRow?.serverDisplayName || "").trim();
  if (configuredName) {
    // Managed default names contain a role for readability. Always reconcile
    // that word with the same canonical combat state used by the adjacent
    // badge so a stale name cache can never display PvE beside a PvP badge.
    if (/^Deep Desert Pv[EP](?: \d+)?$/i.test(configuredName) && (combatRow?.configuredState === "PVP" || combatRow?.configuredState === "PVE")) {
      const role = combatRow.configuredState === "PVP" ? "PvP" : "PvE";
      return configuredName.replace(/Pv[EP]/i, role);
    }
    return configuredName;
  }
  const dimension = Number(row.dimension);
  const suffix = Number.isFinite(dimension) ? ` ${dimension + 1}` : "";
  if (combatRow) {
    if (combatRow.configuredState === "PVP") return `Deep Desert${suffix} (PvP)`;
    if (combatRow.configuredState === "PVE") return `Deep Desert${suffix} (PvE)`;
    if (combatRow.configuredState === "CONFLICT") return `Deep Desert${suffix} (Conflicting PvP/PvE config)`;
  }
  const label = String(row.label || "").trim();
  if (!combatRow && label && !/^[-\d\s]+$/.test(label)) return label;
  return `Deep Desert${suffix || " Instance"}`;
}

function deepDesertRowName(name: string | undefined, row: Record<string, unknown>) {
  const label = name?.replace(/\s*\((?:Pv[EP]|Conflicting PvP\/PvE config)\)$/i, "").trim() || "";
  if (label && !/^Deep Desert Pv[EP](?: \d+)?$/i.test(label)) return label;
  const dimension = Number(row.dimension ?? row.dimensionIndex);
  return Number.isInteger(dimension) ? `Deep Desert ${dimension + 1}` : "Deep Desert";
}

type UserGameTarget = { key: string; map: string; partitionId: string; label: string };

function settingsTargetKey(map: string, partitionId = "") {
  return `${map}::${partitionId}`;
}

function buildUserGameTargets(
  mapRows: Record<string, unknown>[],
  serverPartitionRows: Record<string, unknown>[],
  sietchRows: SietchRow[],
  deepDesertRows: Record<string, unknown>[]
): UserGameTarget[] {
  const targets: UserGameTarget[] = [];
  const seen = new Set<string>();
  function add(map: string, partitionId: string, label: string) {
    const normalizedMap = String(map || "").trim();
    const normalizedPartition = String(partitionId || "").trim();
    if (!normalizedMap) return;
    const key = settingsTargetKey(normalizedMap, normalizedPartition);
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ key, map: normalizedMap, partitionId: normalizedPartition, label });
  }

  add("__global__", "", "Global");
  for (const sietch of sietchRows) {
    add("Survival_1", sietch.partitionId, `Survival_1 - ${sietch.displayName || `Sietch ${sietch.dimension}`} (${sietch.partitionId})`);
  }
  for (const row of deepDesertRows) {
    const partitionId = String(row.partitionId || "").trim();
    if (partitionId) add("DeepDesert_1", partitionId, `DeepDesert_1 - ${deepDesertPartitionName(row)} (${partitionId})`);
  }
  for (const row of serverPartitionRows) {
    const map = String(row.map || "").trim();
    const partitionId = String(row.partitionId || "").trim();
    if (!map || !partitionId || map === "Survival_1" || /^DeepDesert_/i.test(map)) continue;
    const label = String(row.label || "").trim();
    add(map, partitionId, `${map}${label ? ` - ${label}` : ""} (${partitionId})`);
  }
  for (const row of mapRows) {
    const map = String(row.map || "").trim();
    const partitionId = String(row.partitionId || row.partition || (map === "Overmap" ? "2" : "")).trim();
    if (!map || map === "Survival_1" || /^DeepDesert_/i.test(map)) continue;
    add(map, partitionId, partitionId ? `${map} (${partitionId})` : map);
  }

  return targets;
}

function liveMemoryFallback(row: Record<string, unknown>) {
  const configured = String(row.memory || "").trim();
  if (configured && !/^Not Available$/i.test(configured) && liveMemoryIsReadyMode(row.mode)) return configured;
  if (liveMemoryIsPendingStatus(row.status)) return "Waiting for Sample";
  return "Unallocated";
}

function normalizeMapKey(value: unknown) {
  return String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function normalizeContainerMapKey(value: unknown) {
  return normalizeMapKey(value).replace(/_/g, "-");
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

const MAPS_RESULT_KEY = "dune.maps.result";

function loadPersistedMapsResult(): HomeTaskResult | null {
  return loadPersistedMapsTask()?.result || null;
}

function loadPersistedMapsResultScope(): MapsResultScope {
  return loadPersistedMapsTask()?.resultScope || "maps";
}

function loadPersistedMapsTask(): PersistedMapsTask | null {
  try {
    const raw = window.localStorage.getItem(MAPS_RESULT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedMapsTask;
    if (parsed?.result?.status !== "running" || (!parsed.taskId && !parsed.result.startupTargets?.length)) {
      window.localStorage.removeItem(MAPS_RESULT_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function persistMapsTask(state: PersistedMapsTask | null) {
  try {
    if (state?.result?.status !== "running" || (!state.taskId && !state.result.startupTargets?.length)) window.localStorage.removeItem(MAPS_RESULT_KEY);
    else window.localStorage.setItem(MAPS_RESULT_KEY, JSON.stringify(state));
  } catch {
    // Browser storage can be unavailable in hardened modes.
  }
}

function isMissingPersistedTaskError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || "");
  return /task not found|404/i.test(message);
}

export function parsePolarWorldCounts(text: string) {
  const match = /^\s*PolarCap_1\s+(\d+)\s+(\d+)\s+\S/m.exec(text);
  if (!match) return null;
  return { maximum: Number(match[1]), alwaysOn: Number(match[2]) };
}

export function parseMapRows(text: string): Record<string, unknown>[] {
  const parsed = parseJsonMaybe(text);
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    const candidate = firstArray(record.maps, record.rows, record.services, record.servers);
    if (candidate) return candidate.map((row) => {
      const item = row as Record<string, unknown>;
      return {
        map: firstDefined(item.map, item.name, item.service, item.id),
        status: firstDefined(item.status, item.ready, item.state, "Checked"),
        mode: firstDefined(item.mode, item.serverMode, item.kind, "Unknown"),
        memory: firstDefined(item.memory, item.mem, item.memoryLimit, "Unknown"),
        partitionId: firstDefined(item.partitionId, item.partition_id, item.partition, "")
      };
    });
  }
  const rows = stripAnsi(text).split(/\r?\n/).map((line) => line.trim()).filter((line) => {
    if (!line || /^=+/.test(line) || /^MAP\s+/i.test(line)) return false;
    return /\bCurrent:\s*(dynamic|always-on|overmap-active|disabled)\b/i.test(line) || /\bPartitions:\s*\d+/i.test(line) || /\bAssigned:\s*\d+/i.test(line);
  }).map((line) => {
    const map = line.split(/\s+/)[0];
    const assigned = line.match(/\bAssigned:\s*(\d+)/i)?.[1] || "";
    const partitions = line.match(/\bPartitions:\s*(\d+)/i)?.[1] || "";
    const mode = friendlyMapMode(line.match(/\bCurrent:\s*(dynamic|always-on|overmap-active|disabled)\b/i)?.[1] || line.match(/\b(dynamic|always-on|overmap-active|disabled)\b/i)?.[1] || "");
    const memoryBlock = line.match(/\bBlock:\s*host-memory\s+available=(\d+)GiB\s+required=(\d+)GiB\s+requested=(\d+)GiB\s+reserve=(\d+)GiB\s+swap-free=(\d+)GiB/i);
    const statusDetail = memoryBlock
      ? `Waiting for physical RAM: ${memoryBlock[1]} GB available; ${memoryBlock[2]} GB required (${memoryBlock[3]} GB map + ${memoryBlock[4]} GB safety reserve). Swap is emergency-only and is not used as startup capacity.`
      : "";
    return {
      map,
      status: assigned && Number(assigned) > 0 ? "Starting" : /^Always On$/i.test(mode) ? "Queued" : "Not Running",
      statusDetail,
      mode,
      partitions: partitions || "Unknown",
      assigned: assigned || "Unknown",
      memory: line.match(/\b\d+\s*[gGmM][bB]?\b/)?.[0] || "",
      dimensions: partitions ? `${partitions} partition${Number(partitions) === 1 ? "" : "s"}` : "Not Available"
    };
  });
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = String(row.map);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 50);
}

function parseMemoryRows(text: string): Record<string, unknown>[] {
  return stripAnsi(text).split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !/^===|^Default memory|^MAP\s+MEMORY/i.test(line)).map((line) => {
    const parsed = parseMemoryStatusLine(line);
    if (!parsed) return null;
    return { map: parsed.map, memory: formatMemoryValue(parsed.memory) };
  }).filter(Boolean) as Record<string, unknown>[];
}

function defaultMemoryFromStatus(text: string) {
  const line = stripAnsi(text).split(/\r?\n/).find((candidate) => /^Default memory:/i.test(candidate.trim())) || "";
  const value = line.replace(/^Default memory:\s*/i, "").trim();
  if (!value || /built-in per-map defaults/i.test(value)) return "";
  return formatMemoryValue(value);
}

function fallbackMemoryForMap(map: string, memoryText: string) {
  const globalDefault = defaultMemoryFromStatus(memoryText);
  if (globalDefault) return globalDefault;
  if (map === "Survival_1" || map === "DeepDesert_1") return "16.00 GB (Default)";
  if (map === "Overmap") return "3.00 GB (Default)";
  return "3.00 GB (Default)";
}

function updateMemoryStatusText(text: string, updates: Array<{ map: string; partitionId?: string; memory: string }>) {
  const normalizedUpdates = updates.map((update) => ({
    key: update.partitionId ? `${update.map}:${update.partitionId}` : update.map,
    memory: formatMemoryValue(update.memory)
  })).filter((update) => update.key && update.memory);
  if (!normalizedUpdates.length) return text;
  const pending = new globalThis.Map(normalizedUpdates.map((update) => [update.key, update.memory]));
  const lines = String(text || "").split(/\r?\n/);
  const nextLines = lines.map((line) => {
    const parsed = parseMemoryStatusLine(line.trim());
    if (!parsed) return line;
    const key = parsed.map;
    const memory = pending.get(key);
    if (!memory) return line;
    pending.delete(key);
    return `${key.padEnd(28)} ${memory}`;
  });
  const insertLines = Array.from(pending.entries()).map(([key, memory]) => `${key.padEnd(28)} ${memory}`);
  if (!insertLines.length) return nextLines.join("\n");
  const hasBody = nextLines.some((line) => line.trim());
  const base = hasBody ? nextLines : ["=== Memory configuration ===", "Default memory: built-in per-map defaults, or server catalog for other dynamic maps", "", "MAP                          MEMORY"];
  return [...base, ...insertLines].join("\n");
}

function parseMemoryStatusLine(line: string) {
  const match = String(line || "").trim().match(/^(.+?)\s+((?:\d+(?:\.\d+)?)\s*(?:[KMGT](?:i?B?|B)?)(?:\s+\(?default\)?)?)$/i);
  if (!match) return null;
  return { map: match[1].trim(), memory: match[2].trim() };
}

function parseServerPartitionRows(text: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const rawLine of stripAnsi(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/^\d+\s*\|/.test(line)) continue;
    const parts = line.split("|").map((part) => part.trim());
    if (parts.length < 9) continue;
    const [partitionId, map, dimension, label, assignedServer, gamePort, igwPort, ready, alive] = parts;
    rows.push({
      partitionId,
      map,
      dimension,
      label,
      assignedServer,
      gamePort,
      igwPort,
      ready,
      alive,
      status: mapRuntimeStatus({ assignedServer, ready, alive })
    });
  }
  return rows;
}

function parseReadinessPartitionStatuses(text: string) {
  const statuses = new globalThis.Map<string, string>();
  for (const rawLine of stripAnsi(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    const baseSurvivalMatch = line.match(/^(OK|WAIT|FAIL)\s+Survival_1\s+(.+)$/i);
    if (baseSurvivalMatch) {
      const [, state, detail] = baseSurvivalMatch;
      if (/^OK$/i.test(state) && /\bready\b/i.test(detail)) statuses.set("1", "Ready");
      else if (/^WAIT$/i.test(state) && /\bwarming\b/i.test(detail)) statuses.set("1", "Loading");
      else if (/^FAIL$/i.test(state)) statuses.set("1", "Not Running");
      continue;
    }
    const baseOvermapMatch = line.match(/^(OK|WAIT|FAIL)\s+Overmap\s+(.+)$/i);
    if (baseOvermapMatch) {
      const [, state, detail] = baseOvermapMatch;
      if (/^OK$/i.test(state) && /\bready\b/i.test(detail)) statuses.set("2", "Ready");
      else if (/^WAIT$/i.test(state) && /\bwarming\b/i.test(detail)) statuses.set("2", "Loading");
      else if (/^FAIL$/i.test(state)) statuses.set("2", "Not Running");
      continue;
    }
    const match = line.match(/^(OK|WAIT|FAIL)\s+dune-server-survival-1-(\d+)\s+(.+)$/i);
    if (!match) continue;
    const [, state, partitionId, detail] = match;
    if (/^OK$/i.test(state) && /\bready\b/i.test(detail)) statuses.set(partitionId, "Ready");
    else if (/^WAIT$/i.test(state) && /\bwarming\b/i.test(detail)) statuses.set(partitionId, "Loading");
    else if (/^FAIL$/i.test(state)) statuses.set(partitionId, "Not Running");
  }
  return statuses;
}

function mergeMapAndMemoryRows(mapsText: string, memoryText: string, serversText = "", readinessText = ""): Record<string, unknown>[] {
  const rows = new globalThis.Map<string, Record<string, unknown>>();
  const serverRows = new globalThis.Map<string, Record<string, unknown>>();
  const readinessStatuses = parseReadinessPartitionStatuses(readinessText);
  for (const row of parseServerPartitionRows(serversText)) {
    const map = String(row.map || "");
    if (!map) continue;
    const partitionId = String(row.partitionId || "").trim();
    const readinessStatus = partitionId ? readinessStatuses.get(partitionId) : "";
    const coreReadinessAuthoritative = /^(Survival_1|Overmap)$/i.test(map);
    const mergedStatus = readinessStatus && coreReadinessAuthoritative ? readinessStatus : readinessStatus ? strongestMapStatus(String(row.status || ""), readinessStatus) : "";
    const rowWithReadiness = mergedStatus ? { ...row, status: mergedStatus } : row;
    const existing = serverRows.get(map);
    const existingDimension = Number(existing?.dimension ?? Number.POSITIVE_INFINITY);
    const rowDimension = Number(rowWithReadiness.dimension ?? Number.POSITIVE_INFINITY);
    const existingPartitionId = Number(existing?.partitionId ?? Number.POSITIVE_INFINITY);
    const rowPartitionId = Number(rowWithReadiness.partitionId ?? Number.POSITIVE_INFINITY);
    const useRowAsBase = !existing || rowDimension < existingDimension || (rowDimension === existingDimension && rowPartitionId < existingPartitionId);
    const base = useRowAsBase ? rowWithReadiness : existing;
    const status = map === "DeepDesert_1" ? String(base?.status || "") : strongestMapStatus(String(existing?.status || ""), String(rowWithReadiness.status || ""));
    serverRows.set(map, {
      ...base,
      status,
      dimensions: existing?.dimensions ? `${String(existing.dimensions)}, ${String(rowWithReadiness.label || rowWithReadiness.partitionId)}` : String(rowWithReadiness.label || rowWithReadiness.partitionId || "")
    });
  }
  for (const row of parseMemoryRows(memoryText)) {
    const map = String(row.map || "");
    if (!map) continue;
    if (map.includes(":")) continue;
    const server = serverRows.get(map);
    rows.set(map, {
      map,
      status: server?.status || "Not Available",
      mode: map === "Survival_1" || map === "Overmap" ? "Core Map" : "Not Listed",
      memory: row.memory,
      partitionId: server?.partitionId || "",
      dimensions: server?.dimensions || "Not Available"
    });
  }
  for (const row of parseMapRows(mapsText)) {
    const map = String(row.map || "");
    if (!map) continue;
    const server = serverRows.get(map);
    rows.set(map, {
      ...(rows.get(map) || {}),
      ...row,
      status: server?.status || row.status || rows.get(map)?.status || "Not Available",
      mode: row.mode || rows.get(map)?.mode || "Not Available",
      memory: row.memory ? formatMemoryValue(String(row.memory)) : rows.get(map)?.memory || fallbackMemoryForMap(map, memoryText),
      partitionId: row.partitionId || row.partition || server?.partitionId || rows.get(map)?.partitionId || "",
      dimensions: row.dimensions || server?.dimensions || rows.get(map)?.dimensions || "Not Available"
    });
  }
  return Array.from(rows.values());
}

function mapRuntimeStatus(row: { assignedServer?: unknown; ready?: unknown; alive?: unknown }) {
  const assigned = Boolean(String(row.assignedServer || "").trim());
  const ready = isTruthyDbValue(row.ready);
  const alive = isTruthyDbValue(row.alive);
  if (ready && alive) return "Ready";
  if (alive) return "Loading";
  if (assigned) return "Loading";
  return "Not Running";
}

function isTruthyDbValue(value: unknown) {
  return /^(true|t|1|yes|y)$/i.test(String(value || "").trim());
}

function mapCanForceDespawn(row: Record<string, unknown>) {
  return /^(Ready|Loading|Starting|Warming|Running)$/i.test(String(row.status || "").trim());
}

function mapCanForceSpawn(row: Record<string, unknown>) {
  return /^(Not Running|Not Available|Stopped|Offline|Unassigned)$/i.test(String(row.status || "").trim());
}

function mapRuntimeNeedsLiveApply(status: unknown) {
  return /^(Ready|Loading|Starting|Assigned|Warming|Running|Queued)$/i.test(String(status || "").trim());
}

function strongestMapStatus(a: string, b: string) {
  const order = ["Not Available", "Not Running", "Queued", "Starting", "Loading", "Warming", "Running", "Ready"];
  return order.indexOf(b) > order.indexOf(a) ? b : a || b;
}

function friendlyMapMode(value: string) {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "dynamic") return "Dynamic";
  if (normalized === "always-on") return "Always On";
  if (normalized === "overmap-active") return "Overmap Active";
  if (normalized === "disabled") return "Disabled";
  if (normalized === "core map" || normalized === "core") return "Core Map";
  return value ? titleCase(value) : "Not Available";
}

function isVehicleDeployMap(value: string) {
  return /^CB_Overland_/i.test(String(value || "").trim());
}

function isFreshProcessMap(value: string) {
  return [
    "CB_Overland_S_06",
    "CB_Story_DestroyedZanovar",
    "CB_Story_OrbitalMonitor",
  ].includes(String(value || "").trim());
}

function allowsIdleDelay(map: string, mode: MapModeValue) {
  return !isCoreMapId(map) && !isFreshProcessMap(map) &&
    (mode === "dynamic" || (map === "PolarCap_1" && mode === "always-on"));
}

function modeInputValue(value: string) {
  return mapModeValue(value);
}

function memoryInputValue(value: string) {
  const match = String(value || "").match(/(\d+(?:\.\d+)?)\s*(GB|GiB?|MB|MiB?|[gGmM])?/i);
  if (!match) return "8";
  const amount = Number(match[1]) || 0;
  const unit = (match[2] || "GB").toLowerCase();
  const amountInGb = unit.startsWith("m") ? amount / 1024 : amount;
  return amountInGb.toFixed(2);
}

function memoryCliValue(value: string) {
  return `${String(value || "").trim()}g`;
}

function memoryValueToBytes(value: string) {
  const match = String(value || "").match(/(\d+(?:\.\d+)?)\s*(GiB?|GB|MiB?|MB|[gGmM])?/i);
  if (!match) return 0;
  const amount = Number(match[1]) || 0;
  const unit = (match[2] || "GB").toLowerCase();
  const multiplier = unit.startsWith("m") ? 1024 ** 2 : 1024 ** 3;
  return amount * multiplier;
}

function coreMapRank(row: Record<string, unknown>) {
  const map = String(row.map || "").trim().toLowerCase();
  if (map === "survival_1") return 0;
  if (map === "overmap") return 1;
  return String(row.mode || "").trim().toLowerCase() === "core map" ? 2 : Number.POSITIVE_INFINITY;
}

export function sortMapRows(rows: Record<string, unknown>[], column: MapSortColumn | null, direction: "asc" | "desc", liveMemoryRows: LiveMapMemoryRow[] = []) {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return rows.map((row, index) => ({ row, index })).sort((left, right) => {
    const leftCoreRank = coreMapRank(left.row);
    const rightCoreRank = coreMapRank(right.row);
    const leftIsCore = Number.isFinite(leftCoreRank);
    const rightIsCore = Number.isFinite(rightCoreRank);
    if (leftIsCore !== rightIsCore) return leftIsCore ? -1 : 1;
    if (leftIsCore && rightIsCore) return leftCoreRank - rightCoreRank || left.index - right.index;
    if (!column) return left.index - right.index;

    if (column === "memory") {
      const leftMemory = memoryForMap(liveMemoryRows, String(left.row.map || ""), left.row);
      const rightMemory = memoryForMap(liveMemoryRows, String(right.row.map || ""), right.row);
      if (Boolean(leftMemory) !== Boolean(rightMemory)) return leftMemory ? -1 : 1;
      if (!leftMemory || !rightMemory) return left.index - right.index;
      const compare = leftMemory.usedBytes - rightMemory.usedBytes || leftMemory.percent - rightMemory.percent;
      return (direction === "asc" ? compare : -compare) || left.index - right.index;
    }

    const compare = collator.compare(String(left.row[column] || ""), String(right.row[column] || ""));
    return (direction === "asc" ? compare : -compare) || left.index - right.index;
  }).map(({ row }) => row);
}

function normalizeRawIniContent(value: string) {
  return String(value || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\s+$/g, "");
}

function formatMemoryValue(value: string) {
  const text = String(value || "").trim();
  if (!text) return "Not Available";
  const isDefault = /\bdefault\b/i.test(text);
  const match = text.match(/(\d+(?:\.\d+)?)\s*(GiB?|GB|MiB?|MB|[gGmM])?/i);
  if (!match) return text;
  const unit = (match[2] || "GB").toLowerCase();
  const displayUnit = unit.startsWith("m") ? "MB" : "GB";
  const displayValue = (Number(match[1]) || 0).toFixed(2);
  return `${displayValue} ${displayUnit}${isDefault ? " (Default)" : ""}`;
}

function mapStartupResult(result: HomeTaskResult, runningTitle: string, targets?: MapStartupTarget[]): HomeTaskResult {
  if (result.status !== "succeeded" || !targets?.length) return result;
  return { status: "running", title: runningTitle, message: "Waiting for map startup.", warnings: result.warnings, startupTargets: targets };
}

function mapStartupPartition(rows: Record<string, unknown>[], target: MapStartupTarget) {
  const matching = rows.filter((row) => row.map === target.map);
  if (target.partitionId) return matching.find((row) => String(row.partitionId) === target.partitionId);
  return matching.sort((a, b) => Number(a.dimension) - Number(b.dimension) || Number(a.partitionId) - Number(b.partitionId))[target.worldIndex ?? 0];
}

function captureMapStartup(rows: Record<string, unknown>[], target: MapStartupTarget): MapStartupTarget {
  const row = mapStartupPartition(rows, target);
  return { ...target, previousServerId: String(row?.assignedServer || ""), previousAlive: isTruthyDbValue(row?.alive), previousReady: row?.status === "Ready" };
}

function mapStartupHasBegun(target: MapStartupTarget, rows: Record<string, unknown>[]) {
  const row = mapStartupPartition(rows, target);
  const serverId = String(row?.assignedServer || "");
  return Boolean(serverId && isTruthyDbValue(row?.alive) && (
    serverId !== target.previousServerId || !target.previousAlive || (target.previousReady && row?.status === "Loading")
  ));
}

function isSettingsRestartHandoffTask(task: Task) {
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
