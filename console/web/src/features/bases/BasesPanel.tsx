import { errorText } from "../../lib/display";
import { finishedTask } from "../../lib/tasks";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Boxes, ChevronDown, ChevronUp, Download, Droplet, Fuel, Grid3X3, KeyRound, Lock, Trash2, Users, X, Zap } from "lucide-react";
import { BaseInventoryTab } from "./BaseInventoryTab";
import { BaseChildPermissionsTab } from "./BaseChildPermissionsTab";
import { BaseLandClaimTab } from "./BaseLandClaimTab";
import { BasePermissionsTab } from "./BasePermissionsTab";
import { BaseWaterTab } from "./BaseWaterTab";
import { AutoRefillSettingsOverlay } from "./AutoRefillSettingsOverlay";
import { DownloadBaseDialog, type DownloadBaseTarget } from "./DownloadBaseDialog";
import { AutoRefillCard, DangerZone, LOW_SUPPLY_PERCENT, NeedyBasesCard, SupplyGauge, reserveText, type NeedyBase } from "./BasePageParts";
import { PlayerAccessSelect } from "../../components/common/PlayerAccessSelect";
import { PLAYER_ACCESS_DEFAULT, accessCountLabel, accessEmptyAdjective, describePlayerAccess, filterRowsByAccess, type PlayerAccessFilter } from "../../lib/playerAccess";
import { basesApi, type AutoRefillBase, type AutoRefillWaterBase, type BaseNeed, type BaseSupply, type RefillDeviceResult, type RefillWaterDeviceResult } from "../../api/bases";
import { friendlyMapName } from "../maps/mapNames";
import { mapsApi } from "../../api/maps";
import { cachedInstanceNames, resolveInstanceNames } from "../maps/instanceNames";
import { InfoTooltip } from "../../components/common/DisplayPrimitives";
import { serverApi } from "../../api/server";
import { setupApi, type Task } from "../../api/setup";
import { DataTable, type SortDirection } from "../../components/common/DataTable";
import { QueueBadges, queueCountsSummary, queueCountsTotal, type QueueCounts } from "../../components/common/QueueBadges";
import { childAccessPieceCountForPartition, pendingRefillCountForPartition, usePendingBaseDeletes, usePendingChildAccess, usePendingRefills, usePendingWaterRefills } from "../../lib/usePendingRefills";
import { runGatedRestart, serviceRestartTarget, type RestartGate } from "../server/restartQueueGuard";
import { Building2, ChevronRight, Clock, RefreshCw, Upload } from "lucide-react";
import { Actions, Empty, Expand, Facts, MenuButton, Meter, PageHead, PulseButton, SearchExpand, Segments, Setting, Skeleton, openable, useContextMenu } from "../../spatial";
import { cssZoom } from "../../spatial/behaviors";
import "./spatial.css";
type BasesPanelProps = {
  onError: (text: string) => void;
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;
  restartGate: RestartGate;
  formatMutationResult: (result: unknown) => string;
  focusRequest?: { baseId: string; nonce: number };
  playerId?: string;
  playerName?: string;
  embedded?: boolean;
  // The Bases page's "Bases | Base Backups" toggle (BasesPage), in the title.
  viewSwitch?: ReactNode;
  // Reports how many bases there are, for the count beside the toggle.
  onCount?: (count: number) => void;
  onOpenBackups?: () => void;
};

type SharedWithEntry = { name: string; rank: number; label: string };

type GeneratorEntry = {
  type: "fuel" | "spice" | "isotope" | "windTurbineOmni" | "windTurbineDirectional" | "windtrap" | "largeWindtrap" | "coolingSystem";
  name: string;
  fuelName: string;
  fuelCells: number;
  generatorCount: number;
  // What the devices of this type can hold; null for a type without a known limit.
  fuelCapacity?: number | null;
  runtimeSeconds: number;
  // Generators of this type with no accepted fuel units queued in inventory.
  // This deliberately does not claim that a stale burn marker is still active.
  unstockedCount?: number;
};

type BaseRow = Record<string, unknown> & {
  base_id: string;
  name: string;
  base_type: string;
  owner_name: string;
  map: string;
  x: number;
  y: number;
  z: number;
  coordinates: string;
  piece_count: number;
  placeable_count: number;
  shared_with: SharedWithEntry[];
  generatorDataAvailable: boolean;
  generatorCount: number;
  // Windtraps are refilled with generators but kept out of the generator
  // totals above; this counts them for the refill button and confirm text.
  windtrapCount?: number;
  fuelCells: number;
  generatorRuntimeSeconds: number;
  generatorUptimeMultiplier: number;
  generatorUptimeEventLabel: string;
  generatorUptimeEventEndsAt: string;
  generatorUnstockedCount: number;
  generatorAllUnstocked: boolean;
  generators: GeneratorEntry[];
};

function formatRuntime(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function formatEventThroughDate(endsAt: string) {
  const exclusiveEnd = Date.parse(endsAt);
  if (!Number.isFinite(exclusiveEnd)) return "the announced event end";
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  }).format(new Date(exclusiveEnd - 1));
}

function hasNoQueuedFuel(unstockedCount: number | undefined, generatorCount: number) {
  return generatorCount > 0 && (unstockedCount || 0) >= generatorCount;
}

const QUEUED_RESERVE_EXPLANATION = "Queued Reserve counts fuel still in inventory. It excludes fuel currently burning, so the in-game Total Uptime may be higher.";

// A queued refill only applies while its map is confirmed down. On a map that
// never comes down an entry would otherwise sit unnoticed until the server-side
// age limit discards it, so entries past this age are called out in the banner.
const STALE_QUEUED_REFILL_MS = 24 * 60 * 60_000;

function formatAgo(iso: string) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const BASES_AUTO_REFRESH_MS = 15 * 60_000; // 15 minutes — listBases is expensive
const BASES_PAGE_SIZES = [25, 50, 100, 200] as const;
const BASES_DEFAULT_PAGE_SIZE = 50;

// The columns the list endpoint can sort by.
const BASES_SORTS = [
  { column: "supply", label: "Runs Out First" },
  { column: "name", label: "Base Name" },
  { column: "owner_name", label: "Owner" },
  { column: "base_type", label: "Base Type" },
  { column: "map", label: "Map" },
  { column: "piece_count", label: "Building Pieces" },
  { column: "placeable_count", label: "Placeables" },
  { column: "shared_with", label: "Shared With" },
  { column: "coordinates", label: "Coordinates" },
  { column: "base_id", label: "ID" }
];

type BasesCache = {
  scope: string;
  q: string;
  page: number;
  pageSize: number;
  sortColumn: string;
  sortDirection: SortDirection;
  rows: BaseRow[];
  totalCount: number;
  totalBases: number;
  totalOwned: number;
  totalShared: number;
  totalPieces: number;
  totalPlaceables: number;
  lastFetchedAt: number;
};

let basesCache: BasesCache | null = null;

type RefillStatusKind = "" | "running" | "ok" | "fail";

// Held at module scope for the same reason basesCache is: switching tabs unmounts
// this panel, but a map restart runs server-side for minutes. Without this,
// returning to Bases showed a blank banner with no hint that a restart was still
// in flight. Written through synchronously so the detached task-wait keeps
// recording progress after the component is gone.
let refillStatusCache: { text: string; kind: RefillStatusKind; at: number } = { text: "", kind: "", at: 0 };
let restartingTargetsCache: string[] = [];

const REFILL_STATUS_TTL_MS = 10_000;

// The task-wait that outlives a tab switch belongs to the unmounted instance, so
// it cannot push into the new one's state directly. Writes go to the cache and
// notify whichever instance is currently mounted, so a restart that finishes
// while you are on another tab still clears its spinner when you come back.
const refillStatusSubscribers = new Set<() => void>();

function writeRefillStatus(text: string, kind: RefillStatusKind) {
  refillStatusCache = { text, kind, at: Date.now() };
  refillStatusSubscribers.forEach((notify) => notify());
}

function writeRestartingTarget(key: string, active: boolean) {
  restartingTargetsCache = active
    ? [...restartingTargetsCache.filter((entry) => entry !== key), key]
    : restartingTargetsCache.filter((entry) => entry !== key);
  refillStatusSubscribers.forEach((notify) => notify());
}

// A finished success is only worth restoring for as long as it would have stayed
// on screen; past that it would read as news when it is history. Running and
// failed states are kept: one is still true, the other still needs reading.
function readCachedRefillStatus() {
  if (refillStatusCache.kind === "ok" && Date.now() - refillStatusCache.at > REFILL_STATUS_TTL_MS) {
    refillStatusCache = { text: "", kind: "", at: 0 };
  }
  return refillStatusCache;
}

function sameView(cache: BasesCache | null, scope: string, q: string, page: number, pageSize: number, sortColumn: string, sortDirection: SortDirection) {
  return !!cache && cache.scope === scope && cache.q === q && cache.page === page && cache.pageSize === pageSize && cache.sortColumn === sortColumn && cache.sortDirection === sortDirection;
}

type QueueRestartTarget =
  | { kind: "sietch"; partitionId: number; label: string }
  | { kind: "service"; service: string; label: string }
  | { kind: "respawn"; partitionId: number; label: string }
  | { kind: "none" };

// Chooses the restart action for a queued base's partition. The name compared
// here must be world_partition.map (supplied as partitionMap), never the base's
// own map: dune.actors reports "HaggaBasin" for partition 1 and "DeepDesert" for
// partition 8, while the restart machinery knows those as "Survival_1" and
// "DeepDesert_1".
//
// Survival_1 goes through the Sietch path, which resolves the partition itself:
// dimension 0 re-runs the primary server, any other dimension despawns and
// respawns just that partition's container. The Overmap is a single service.
// Everything else -- Deep Desert, the SH_* hubs, dungeon and story instances --
// has no managed service at all and only restarts by despawning and respawning
// its own partition.
function queueRestartTarget(partitionMap: string, partitionId: number, dimensionIndex: number): QueueRestartTarget {
  const key = String(partitionMap || "").trim().toLowerCase();
  // Nothing to target: the partition could not be resolved from world_partition
  // (including when the database was unreachable and every group's partitionMap
  // came back empty) -- guessing "respawn" here would pick the wrong mechanism
  // for Survival_1/Overmap, which need the sietch/service path instead.
  if (!partitionId || !key) return { kind: "none" };
  if (key === "survival_1") {
    return {
      kind: "sietch",
      partitionId,
      label: dimensionIndex > 0 ? `Restart Survival_1 Sietch ${partitionId}` : "Restart Survival_1"
    };
  }
  if (key === "overmap") return { kind: "service", service: "overmap", label: "Restart Overmap" };
  return { kind: "respawn", partitionId, label: `Restart ${partitionMap}` };
}

// Windtraps ride along with generator refill (their filters burn like fuel), but
// their cards and copy talk about filters rather than generators and fuel.
function isWindtrapType(type: string) {
  return type === "windtrap" || type === "largeWindtrap";
}

// Fuels whose name is already a mass noun, so a count takes no plural "s".
const UNCOUNTED_FUEL_TYPES = new Set(["isotope", "coolingSystem"]);

// Every device a generator refill writes to: generators plus windtraps, less
// Isotope Generators, which the API does not refill yet.
function refillDeviceCount(base: BaseRow) {
  const isotope = (base.generators ?? []).find((generator) => generator.type === "isotope");
  return (Number(base.generatorCount) || 0) + (Number(base.windtrapCount) || 0) - (Number(isotope?.generatorCount) || 0);
}

// Report what actually changed per device rather than a generic "Action
// completed." — "nothing was added" is a meaningful outcome here, not a failure.
function summarizeRefill(response: {
  result?: { queued?: boolean; map?: string; totalAdded?: number; devices?: RefillDeviceResult[] };
}) {
  const result = response.result;
  if (result?.queued) {
    return `Refill queued for ${result.map || "this base"}. It applies the next time that map restarts or stops, so a running server cannot overwrite it.`;
  }
  if (!result || !Array.isArray(result.devices) || typeof result.totalAdded !== "number") return "";
  const changed = result.devices.filter((device) => (device.added || 0) > 0);
  if (!changed.length) return `All ${result.devices.length} device${result.devices.length === 1 ? " was" : "s were"} already full. Nothing added.`;
  const detail = changed
    .map((device) => `${device.label}: +${device.added} ${device.fuelName}${device.added === 1 ? "" : "s"}${device.capped ? " (capped by inventory space)" : ""}`)
    .join(" · ");
  const skipped = result.devices.filter((device) => device.skipped).length;
  const windtraps = changed.filter((device) => isWindtrapType(device.type)).length;
  const unitName = windtraps === 0 ? "fuel unit" : windtraps === changed.length ? "filter unit" : "fuel and filter unit";
  return `Added ${result.totalAdded} ${unitName}${result.totalAdded === 1 ? "" : "s"} across ${changed.length} device${changed.length === 1 ? "" : "s"}. ${detail}${skipped ? ` · ${skipped} skipped (no inventory)` : ""}`;
}

// Mirrors summarizeRefill. No fuelName/capped/skipped -- water refill is a
// plain jsonb_set straight to capacity, not a stack of discrete items.
function summarizeWaterRefill(response: {
  result?: { queued?: boolean; map?: string; totalAdded?: number; devices?: RefillWaterDeviceResult[] };
}) {
  const result = response.result;
  if (result?.queued) {
    return `Water refill queued for ${result.map || "this base"}. It applies the next time that map restarts or stops, so a running server cannot overwrite it.`;
  }
  if (!result || !Array.isArray(result.devices) || typeof result.totalAdded !== "number") return "";
  const changed = result.devices.filter((device) => (device.added || 0) > 0);
  if (!changed.length) return `All ${result.devices.length} container${result.devices.length === 1 ? " was" : "s were"} already full. Nothing added.`;
  const detail = changed.map((device) => `${device.label}: +${device.added.toLocaleString()}`).join(" · ");
  return `Added ${result.totalAdded.toLocaleString()} water across ${changed.length} container${changed.length === 1 ? "" : "s"}. ${detail}`;
}

function withCoordinates(row: Record<string, unknown>): BaseRow {
  const x = Math.round(Number(row.x) || 0);
  const y = Math.round(Number(row.y) || 0);
  const z = Math.round(Number(row.z) || 0);
  return { ...row, x, y, z, coordinates: `${x}, ${y}, ${z}` } as BaseRow;
}

// Columns narrow enough to ellipsize; a title keeps the full value readable.
const TOOLTIP_COLUMNS = new Set(["base_type", "owner_name", "coordinates"]);

function renderBaseCell(row: Record<string, unknown>, column: string, instanceNames?: Map<string, string>) {
  if (column === "map") {
    const mapId = String(row.map || "");
    if (!mapId) return <span className="muted">—</span>;
    const partitionId = String(row.partition_id || "");
    // Looked up under the same map-scoped key the effect writes: a bare
    // partition number is only unique once the map it belongs to is fixed.
    const partitionMap = String(row.partitionMap || "").trim();
    // The instance name if it has arrived, otherwise the partition number.
    // Something identifying always renders, because two instances of one map
    // are otherwise indistinguishable in this column.
    const instance = (partitionId && partitionMap && instanceNames?.get(`${partitionMap}:${partitionId}`))
      || (partitionId ? `Partition ${partitionId}` : "");
    return (
      <span className="bases-map-cell">
        <span className="bases-map-name" title={mapId}>{friendlyMapName(mapId)}</span>
        {instance && <span className="bases-map-instance" title={`Partition ${partitionId}`}>{instance}</span>}
      </span>
    );
  }
  if (column === "name") {
    const name = String(row.name || "");
    return name ? <span className="bases-name" title={name}>{name}</span> : "—";
  }
  if (column === "generators") {
    if (row.generatorDataAvailable === false) return <span className="muted" title="Generator data is unavailable">Unavailable</span>;
    const generatorCount = Number(row.generatorCount) || 0;
    if (!generatorCount) return <span className="muted">—</span>;
    if (row.generatorAllUnstocked) {
      const text = `${generatorCount} · No generators have queued fuel`;
      return (
        <span className="bases-generator-summary" title={`${text}. ${QUEUED_RESERVE_EXPLANATION}`}>
          {generatorCount} · <span className="bases-fuel-alert">No generators have queued fuel</span>
        </span>
      );
    }
    const unstockedCount = Number(row.generatorUnstockedCount) || 0;
    const runtimeSeconds = Number(row.generatorRuntimeSeconds) || 0;
    // The database can verify queued inventory, but active burn timestamps can
    // be stale after a restart/base load. Describe the value as a reserve rather
    // than promising an exact live depletion countdown.
    if (unstockedCount > 0) {
      const text = `${generatorCount} · ${unstockedCount} with no queued fuel · Lowest Queued Reserve ${formatRuntime(runtimeSeconds)}`;
      return (
        <span className="bases-generator-summary" title={`${text}. ${QUEUED_RESERVE_EXPLANATION}`}>
          {generatorCount} · <span className="bases-fuel-alert">{unstockedCount} with no queued fuel</span> <br />
          Lowest Queued Reserve {formatRuntime(runtimeSeconds)}
        </span>
      );
    }
    const text = `${generatorCount} · Lowest Queued Reserve ${formatRuntime(runtimeSeconds)}`;
    return <span className="bases-generator-summary" title={`${text}. ${QUEUED_RESERVE_EXPLANATION}`}>{text}</span>;
  }
  if (TOOLTIP_COLUMNS.has(column)) {
    const value = row[column];
    const text = value == null || value === "" ? "" : String(value);
    return text ? <span className="bases-ellipsis-cell" title={text}>{text}</span> : "—";
  }
  if (column !== "shared_with") {
    const value = row[column];
    if (Array.isArray(value)) return value.join(", ");
    return value == null || value === "" ? "—" : String(value);
  }
  const sharedWith = Array.isArray(row.shared_with) ? (row.shared_with as SharedWithEntry[]) : [];
  if (!sharedWith.length) return <span className="muted">—</span>;
  return (
    <span className="bases-shared-list">
      {sharedWith.map((entry) => (
        <span key={`${entry.name}-${entry.rank}`}>{entry.name} <em>({entry.label})</em></span>
      ))}
    </span>
  );
}

type PageTab = "overview" | "inventory" | "access" | "supply" | "land";

export function BasesPanel({ onError, confirmAction, restartGate, formatMutationResult, focusRequest, playerId = "", playerName = "", embedded = false, viewSwitch, onCount, onOpenBackups }: BasesPanelProps) {
  // Per-player view only: which of the player's bases to list. The access level
  // is part of the cache scope so each choice keeps its own cached view.
  const [access, setAccess] = useState<PlayerAccessFilter>(PLAYER_ACCESS_DEFAULT);
  // The page's pills. Part of the scope for the same reason.
  const [need, setNeed] = useState<BaseNeed>("");
  const scope = playerId ? `player:${playerId}:${access}` : `all:${need}`;
  // Drop the previous level's rows at once so they cannot be acted on under the new level's header.
  // The loading branch swaps in a separate header, so the select the user just used is unmounted;
  // hand focus back to the live one once loading ends so keyboard users are not dropped on <body>.
  const accessSelectRef = useRef<HTMLSelectElement>(null);
  const refocusAccessSelect = useRef(false);
  function changeAccess(next: PlayerAccessFilter) {
    refocusAccessSelect.current = true;
    setRows([]);
    setTotalCount(0);
    setTotalBases(0);
    setTotalOwned(0);
    setTotalShared(0);
    setTotalPieces(0);
    setTotalPlaceables(0);
    setLoading(true);
    setAccess(next);
  }
  const initialCache = basesCache?.scope === scope ? basesCache : null;
  const [q, setQ] = useState(() => initialCache?.q ?? "");
  const [submittedQ, setSubmittedQ] = useState(() => initialCache?.q ?? "");
  const [page, setPage] = useState(() => initialCache?.page ?? 0);
  const [pageSize, setPageSize] = useState<number>(() => initialCache?.pageSize ?? (playerId ? 5000 : BASES_DEFAULT_PAGE_SIZE));
  const [sortColumn, setSortColumn] = useState(() => initialCache?.sortColumn ?? (playerId ? "name" : "supply"));
  const [sortDirection, setSortDirection] = useState<SortDirection>(() => initialCache?.sortDirection ?? "asc");
  const [rows, setRows] = useState<BaseRow[]>(() => initialCache?.rows ?? []);
  // partition id -> operator-chosen instance name ("Deep Desert PvE", "Sietch
  // Abbir"). Loaded after the table renders, never blocking it: the names come
  // from a CLI-backed endpoint, and the partition number alone already
  // distinguishes instances if that call is slow or fails outright.
  const [instanceNames, setInstanceNames] = useState<Map<string, string>>(new Map());
  // Bumped by the same refresh cycle that reloads the rows, so a stale TTL is
  // re-checked on the panel's own schedule rather than only on remount.
  const [instanceNamesTick, setInstanceNamesTick] = useState(0);
  const [totalCount, setTotalCount] = useState(() => initialCache?.totalCount ?? 0);
  const [totalBases, setTotalBases] = useState(() => initialCache?.totalBases ?? 0);
  const [totalOwned, setTotalOwned] = useState(() => initialCache?.totalOwned ?? 0);
  const [totalShared, setTotalShared] = useState(() => initialCache?.totalShared ?? 0);
  const [totalPieces, setTotalPieces] = useState(() => initialCache?.totalPieces ?? 0);
  const [totalPlaceables, setTotalPlaceables] = useState(() => initialCache?.totalPlaceables ?? 0);
  const [loading, setLoading] = useState(() => initialCache === null);
  useEffect(() => {
    if (!loading && refocusAccessSelect.current) {
      refocusAccessSelect.current = false;
      accessSelectRef.current?.focus();
    }
  }, [loading]);
  // Fill levels of every base, not just this page of the list. Null until the
  // first answer; false when it could not be read.
  const [supplies, setSupplies] = useState<BaseSupply[] | null | false>(null);
  const [pageTab, setPageTab] = useState<PageTab>("overview");
  const [refillingMany, setRefillingMany] = useState<Set<number>>(new Set());
  const [savingAll, setSavingAll] = useState<"" | "fuel" | "water">("");
  const context = useContextMenu();
  const loadSupplies = useCallback(async (fresh = false) => {
    if (playerId) return;
    try {
      const result = await basesApi.supplies(fresh);
      setSupplies(result.supported ? result.bases : false);
    } catch {
      setSupplies((current) => current || false);
    }
  }, [playerId]);
  const [downloadTarget, setDownloadTarget] = useState<DownloadBaseTarget | null>(null);
  const [refillingId, setRefillingId] = useState("");
  const [refillResult, setRefillResult] = useState(() => readCachedRefillStatus().text);
  // Drives the status line's styling: "running" keeps it on screen with a
  // spinner, "ok"/"fail" colour it.
  const [refillStatus, setRefillStatus] = useState<RefillStatusKind>(() => readCachedRefillStatus().kind);
  const [canRefill, setCanRefill] = useState(false);
  const [canQueue, setCanQueue] = useState(false);
  const [canEditPermissions, setCanEditPermissions] = useState(false);
  const [canEditChildAccess, setCanEditChildAccess] = useState(false);
  const [canRefillWater, setCanRefillWater] = useState(false);
  const [canQueueWater, setCanQueueWater] = useState(false);
  const [canDeleteBase, setCanDeleteBase] = useState(false);
  const [canQueueDelete, setCanQueueDelete] = useState(false);
  const [canQueueChildAccess, setCanQueueChildAccess] = useState(false);
  // Which tab the expanded row is showing. Power is the default so expanding a
  // row behaves exactly as it did before this feature existed.
  const [expandedTab, setExpandedTab] = useState<"power" | "water" | "inventory" | "land-claim" | "permissions" | "child-access">("power");
  const [cancelingId, setCancelingId] = useState("");
  const [cancelingWaterId, setCancelingWaterId] = useState("");
  const [refillingWaterId, setRefillingWaterId] = useState("");
  const [deletingId, setDeletingId] = useState("");
  const [cancelingDeleteId, setCancelingDeleteId] = useState("");
  const [cancelingChildAccessId, setCancelingChildAccessId] = useState("");
  // Bumped after an immediate (non-queued) water refill so an already-open
  // Water tab knows to refetch -- it fetches its own data independently of
  // the bases list/row, so nothing else tells it a refill just landed.
  const [waterRefreshToken, setWaterRefreshToken] = useState(0);
  // A list, not one key: each row shows its own progress, so the other rows stay
  // clickable and a second restart cannot erase the first one's spinner.
  const [restartingTargets, setRestartingTargets] = useState<string[]>(() => restartingTargetsCache);
  const [expandedBaseId, setExpandedBaseId] = useState<string | null>(null);
  // The open base as last listed: a refill can move it to another page or out of the filter.
  const openedBase = useRef<BaseRow | null>(null);
  const [expandOrigin, setExpandOrigin] = useState<HTMLElement | null>(null);
  // Enrollment is console-owned config, not part of a base row, so it is fetched
  // once rather than polled: it only changes when this panel changes it.
  const [autoRefillBases, setAutoRefillBases] = useState<Map<string, AutoRefillBase>>(new Map());
  const [autoRefillThreshold, setAutoRefillThreshold] = useState(50);
  const [autoRefillWindtrapThreshold, setAutoRefillWindtrapThreshold] = useState(40);
  const [autoRefillIntervalHours, setAutoRefillIntervalHours] = useState(24);
  const [savingAutoRefillId, setSavingAutoRefillId] = useState("");
  // Distinct from "no bases enrolled": the enrollment read itself failed, so
  // what is on screen may not reflect reality.
  const [autoRefillUnavailable, setAutoRefillUnavailable] = useState(false);
  // Mirrors the block above, for water auto-refill -- own enrollment state so
  // the two subsystems never share or interfere with each other.
  const [autoRefillWaterBases, setAutoRefillWaterBases] = useState<Map<string, AutoRefillWaterBase>>(new Map());
  const [autoRefillWaterThreshold, setAutoRefillWaterThreshold] = useState(50);
  const [autoRefillWaterIntervalHours, setAutoRefillWaterIntervalHours] = useState(24);
  const [savingAutoRefillWaterId, setSavingAutoRefillWaterId] = useState("");
  const [autoRefillWaterUnavailable, setAutoRefillWaterUnavailable] = useState(false);
  const [autoRefillSettingsOpen, setAutoRefillSettingsOpen] = useState(false);
  const requestIdRef = useRef(0);
  const lastExpandedRef = useRef<string | null>(null);
  const skipNextSearchReset = useRef(true);
  const { pending: pendingRefills, refresh: refreshPendingRefills } = usePendingRefills(canQueue);
  const { pending: pendingWaterRefills, refresh: refreshPendingWaterRefills } = usePendingWaterRefills(canQueueWater);
  const { pending: pendingBaseDeletes, refresh: refreshPendingBaseDeletes } = usePendingBaseDeletes(canQueueDelete);
  const { pending: pendingChildAccess, refresh: refreshPendingChildAccess } = usePendingChildAccess(canQueueChildAccess);
  const previousPendingTotal = useRef<number | null>(null);

  useEffect(() => {
    if (skipNextSearchReset.current) {
      skipNextSearchReset.current = false;
      return;
    }
    setPage(0);
  }, [submittedQ]);

  useEffect(() => {
    const id = String(focusRequest?.baseId || "").trim();
    if (!id || !/^\d+$/.test(id)) return;
    basesCache = null;
    setQ(id);
    setSubmittedQ(id);
    setPage(0);
    setNeed("");
    setExpandedTab("power");
    setPageTab("overview");
    setExpandedBaseId(id);
  }, [focusRequest?.nonce]);

  function submitSearch() {
    setSubmittedQ(q);
  }

  function handleClearSearch() {
    setQ("");
    setSubmittedQ("");
  }

  const load = useCallback(async (params: { q: string; page: number; pageSize: number; sortColumn: string; sortDirection: SortDirection }, options: { silent?: boolean } = {}) => {
    const requestId = ++requestIdRef.current;
    if (!options.silent) onError("");
    void loadSupplies();
    try {
      const result = playerId ? await basesApi.forPlayer(playerId, { ...params, access }) : await basesApi.list(need ? { ...params, need } : params);
      if (requestIdRef.current !== requestId) return;
      // The server applies the access filter. Re-checking it here also covers an
      // older API that ignores the parameter; the endpoint is unpaginated for a
      // player, so a client-side narrowing can derive the totals from the rows.
      const allRows = (result.rows || []).map(withCoordinates);
      const narrowed = Boolean(playerId) && access !== "all";
      const nextRows = playerId ? filterRowsByAccess(allRows, access) : allRows;
      // Only derive totals from the rows when the client had to drop some (an
      // older API that ignored `access`); otherwise the server's totals stand.
      const ownedOnlyTotals = narrowed && nextRows.length !== allRows.length ? {
        count: nextRows.length,
        pieces: nextRows.reduce((sum, row) => sum + (Number(row.piece_count) || 0), 0),
        placeables: nextRows.reduce((sum, row) => sum + (Number(row.placeable_count) || 0), 0)
      } : null;
      setRows(nextRows);
      setCanRefill(Boolean(result.capabilities?.generatorRefill));
      setCanQueue(Boolean(result.capabilities?.generatorRefillQueue));
      setCanEditPermissions(Boolean(result.capabilities?.basePermissions));
      setCanEditChildAccess(Boolean(result.capabilities?.baseChildAccess));
      setCanQueueChildAccess(Boolean(result.capabilities?.baseChildAccessQueue));
      setCanRefillWater(Boolean(result.capabilities?.waterRefill));
      setCanQueueWater(Boolean(result.capabilities?.waterRefillQueue));
      setCanDeleteBase(Boolean(result.capabilities?.baseDelete));
      setCanQueueDelete(Boolean(result.capabilities?.baseDeleteQueue));
      const nextTotalCount = ownedOnlyTotals ? ownedOnlyTotals.count : result.totalCount || 0;
      const nextTotalBases = ownedOnlyTotals ? ownedOnlyTotals.count : result.totalBases || 0;
      const nextTotalOwned = ownedOnlyTotals ? (access === "owner" ? ownedOnlyTotals.count : 0) : result.totalOwned || 0;
      const nextTotalShared = ownedOnlyTotals ? (access === "coowner" ? ownedOnlyTotals.count : 0) : result.totalShared || 0;
      const nextTotalPieces = ownedOnlyTotals ? ownedOnlyTotals.pieces : result.totalPieces || 0;
      const nextTotalPlaceables = ownedOnlyTotals ? ownedOnlyTotals.placeables : result.totalPlaceables || 0;
      setTotalCount(nextTotalCount);
      setTotalBases(nextTotalBases);
      setTotalOwned(nextTotalOwned);
      setTotalShared(nextTotalShared);
      setTotalPieces(nextTotalPieces);
      setTotalPlaceables(nextTotalPlaceables);
      basesCache = {
        scope,
        q: params.q,
        page: params.page,
        pageSize: params.pageSize,
        sortColumn: params.sortColumn,
        sortDirection: params.sortDirection,
        rows: nextRows,
        totalCount: nextTotalCount,
        totalBases: nextTotalBases,
        totalOwned: nextTotalOwned,
        totalShared: nextTotalShared,
        totalPieces: nextTotalPieces,
        totalPlaceables: nextTotalPlaceables,
        lastFetchedAt: Date.now()
      };
      // Re-run the instance-name effect on the same cycle. Its own dependency
      // (the set of partition maps) does not change when a sietch is renamed
      // elsewhere, so without this the TTL would only ever be re-checked on a
      // remount.
      setInstanceNamesTick((tick) => tick + 1);
    } catch (error) {
      if (requestIdRef.current === requestId && !options.silent) onError(errorText(error));
    } finally {
      if (requestIdRef.current === requestId) setLoading(false);
    }
  }, [onError, playerId, scope, access, need, loadSupplies]);

  useEffect(() => {
    let cancelled = false;
    let timeoutId: number | undefined;
    const params = { q: submittedQ, page, pageSize, sortColumn, sortDirection };
    const cacheHit = sameView(basesCache, scope, submittedQ, page, pageSize, sortColumn, sortDirection) ? basesCache : null;

    if (cacheHit) {
      setRows(cacheHit.rows);
      setTotalCount(cacheHit.totalCount);
      setTotalBases(cacheHit.totalBases);
      setTotalOwned(cacheHit.totalOwned);
      setTotalShared(cacheHit.totalShared);
      setTotalPieces(cacheHit.totalPieces);
      setTotalPlaceables(cacheHit.totalPlaceables);
      setLoading(false);
    }

    const scheduleNext = () => {
      if (cancelled) return;
      window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(() => { void tick(); }, BASES_AUTO_REFRESH_MS);
    };

    const tick = async () => {
      if (document.visibilityState !== "hidden") await load(params, { silent: true });
      scheduleNext();
    };

    // Always refresh on entry. Cached rows remain visible while the current data is fetched.
    void load(params, { silent: Boolean(cacheHit) }).then(scheduleNext);

    const onVisibilityChange = () => {
      const currentCache = sameView(basesCache, scope, submittedQ, page, pageSize, sortColumn, sortDirection) ? basesCache : null;
      if (document.visibilityState === "visible" && (!currentCache || Date.now() - currentCache.lastFetchedAt >= BASES_AUTO_REFRESH_MS)) {
        void load(params, { silent: true }).then(scheduleNext);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [submittedQ, page, pageSize, sortColumn, sortDirection, load, scope]);

  // Upgrade "Partition 59" to "Deep Desert PvE" once the names arrive. One
  // request pair per distinct partition map on the page (the dimension table
  // plus its partition ids, which pair up by row order), fired after the table
  // is already on screen. Failures are swallowed on purpose -- these endpoints
  // shell out to the runtime CLI and are absent on a console-only install, and
  // a missing instance name must never take the base list down with it.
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
  }, [partitionMapsKey, instanceNamesTick]);

  // A background flush drains the queue whenever a map goes down, which can
  // happen without anyone touching this panel. When the count drops, the fuel
  // numbers on screen are stale, so refetch the table.
  useEffect(() => {
    if (!canQueue || !pendingRefills) return;
    const previous = previousPendingTotal.current;
    previousPendingTotal.current = pendingRefills.total;
    if (previous === null || pendingRefills.total >= previous) return;
    basesCache = null;
    void load({ q: submittedQ, page, pageSize, sortColumn, sortDirection }, { silent: true });
  }, [canQueue, pendingRefills, load, submittedQ, page, pageSize, sortColumn, sortDirection]);

  // Mirror the module cache into this instance's state, and stay subscribed so a
  // restart still in flight from a previous mount reports here when it finishes.
  useEffect(() => {
    const sync = () => {
      const cached = readCachedRefillStatus();
      setRefillResult(cached.text);
      setRefillStatus(cached.kind);
      setRestartingTargets(restartingTargetsCache);
    };
    refillStatusSubscribers.add(sync);
    sync();
    return () => { refillStatusSubscribers.delete(sync); };
  }, []);

  // The .result-ok/.result-fail rules animate a "fade-result" keyframes that does
  // not exist, so nothing clears a finished message by itself -- which is why a
  // restart notice used to sit on screen indefinitely. Retire the success case
  // here. Failures stay until the next action: losing an error is worse than a
  // stale one, and a running notice must never vanish mid-restart.
  useEffect(() => {
    if (refillStatus !== "ok") return;
    const timer = window.setTimeout(() => writeRefillStatus("", ""), REFILL_STATUS_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [refillStatus, refillResult]);

  async function handleRefillGenerators(base: BaseRow) {
    const id = String(base.base_id);
    const count = refillDeviceCount(base);
    const hasWindtraps = (Number(base.windtrapCount) || 0) > 0;
    const confirmed = await confirmAction(
      `Refill ${count} power device${count === 1 ? "" : "s"} at "${base.name || `base ${id}`}" to full ${hasWindtraps ? "fuel and filters" : "fuel"}?`,
      {
        title: "Refill Generators",
        confirmLabel: "Refill",
        warning: canQueue
          ? "If this base's map is running, the refill is queued and applied the next time that map restarts or stops, so a live server cannot overwrite it. If the map is already down, it is written now."
          : "Refill writes fuel straight to the database. A running game server will not show the new fuel in-game until the map server restarts."
      }
    );
    if (!confirmed) return;
    onError("");
    setRefillingId(id);
    try {
      const response = await basesApi.refillGenerators(id);
      writeRefillStatus(summarizeRefill(response) || formatMutationResult(response), "ok");
      if (response.result?.queued) {
        await refreshPendingRefills();
      } else {
        // The module cache still holds pre-refill fuel counts for this view.
        basesCache = null;
        await Promise.all([loadSupplies(true), load({ q: submittedQ, page, pageSize, sortColumn, sortDirection }, { silent: !playerId })]);
      }
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      setRefillingId("");
    }
  }

  async function handleCancelQueuedRefill(base: BaseRow) {
    const id = String(base.base_id);
    const label = base.name || `base ${id}`;
    onError("");
    setCancelingId(id);
    try {
      await basesApi.cancelQueuedRefill(id);
      writeRefillStatus(`Queued refill for "${label}" was canceled.`, "ok");
      await refreshPendingRefills();
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      setCancelingId("");
    }
  }

  // Mirrors handleRefillGenerators. No generatorCount-style count in the
  // confirm copy: the Water tab's own container list is fetched on demand,
  // not part of this row's data, so there is nothing to count without an
  // extra request just for the confirm dialog's wording.
  async function handleRefillWater(base: BaseRow) {
    const id = String(base.base_id);
    const confirmed = await confirmAction(
      `Refill water storage at "${base.name || `base ${id}`}" to full?`,
      {
        title: "Refill Water",
        confirmLabel: "Refill",
        warning: canQueueWater
          ? "If this base's map is running, the refill is queued and applied the next time that map restarts or stops, so a live server cannot overwrite it. If the map is already down, it is written now. Blood is never touched -- only water."
          : "Refill writes water straight to the database. A running game server will not show the new water in-game until the map server restarts. Blood is never touched -- only water."
      }
    );
    if (!confirmed) return;
    onError("");
    setRefillingWaterId(id);
    try {
      const response = await basesApi.refillWater(id);
      writeRefillStatus(summarizeWaterRefill(response) || formatMutationResult(response), "ok");
      if (response.result?.queued) {
        await refreshPendingWaterRefills();
      } else {
        // Unlike generator fuel, water isn't part of the row/list data --
        // BaseWaterTab fetches it separately -- so an immediate (non-queued)
        // write needs its own signal to make an already-open Water tab refetch.
        setWaterRefreshToken((token) => token + 1);
        void loadSupplies(true);
      }
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      setRefillingWaterId("");
    }
  }

  async function handleCancelQueuedWaterRefill(base: BaseRow) {
    const id = String(base.base_id);
    const label = base.name || `base ${id}`;
    onError("");
    setCancelingWaterId(id);
    try {
      await basesApi.cancelQueuedWaterRefill(id);
      writeRefillStatus(`Queued water refill for "${label}" was canceled.`, "ok");
      await refreshPendingWaterRefills();
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      setCancelingWaterId("");
    }
  }

  // No blueprint-export mention in this dialog: base deletion is permanent
  // and irreversible from the operator's perspective, but a full database
  // "SQL Safety Backup" is taken automatically and unconditionally before any
  // delete SQL runs -- see basesApi.deleteBase and docs/console/base-deletion.md.
  async function handleDeleteBase(base: BaseRow) {
    const id = String(base.base_id);
    const label = base.name || `base ${id}`;
    const confirmed = await confirmAction(
      `Delete "${label}"? This permanently deletes the base and everything built or stored in it.`,
      {
        title: "Delete Base",
        confirmLabel: "Delete",
        danger: true,
        details: [
          { label: "Building Pieces", value: base.piece_count.toLocaleString(), tone: "danger" },
          { label: "Placeables", value: base.placeable_count.toLocaleString(), tone: "danger" }
        ],
        warning: canQueueDelete
          ? "A full database backup is taken automatically before the delete runs. If this base's map is running, the delete is queued and applied the next time that map restarts or stops, so a live server cannot overwrite it. If the map is already down, it is deleted now."
          : "A full database backup is taken automatically before the delete runs, straight to the database. A running game server may not reflect the removal in-game until the map server restarts."
      }
    );
    if (!confirmed) return;
    onError("");
    setDeletingId(id);
    try {
      const response = await basesApi.deleteBase(id);
      if (response.result?.queued) {
        writeRefillStatus(`Delete for "${label}" is queued and applies when this map next restarts or stops.`, "ok");
        await refreshPendingBaseDeletes();
      } else {
        writeRefillStatus(`"${label}" was deleted.`, "ok");
        // The row is gone: collapse it if it was the one expanded, then
        // reload the list rather than try to splice one row out locally --
        // the module cache still holds pre-delete counts for this view.
        setExpandedBaseId((current) => current === id ? null : current);
        setExpandedBaseId(null);
        basesCache = null;
        await load({ q: submittedQ, page, pageSize, sortColumn, sortDirection });
      }
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      setDeletingId("");
    }
  }

  // Mirrors handleCancelQueuedDelete. Discards every queued piece for the
  // base at once -- the queue holds one entry per base, not per piece.
  async function handleCancelQueuedChildAccess(base: BaseRow) {
    const id = String(base.base_id);
    const label = base.name || `base ${id}`;
    const count = queuedChildAccessBaseIds.get(id) || 0;
    const confirmed = await confirmAction(
      `Discard the ${count} queued permission change(s) for "${label}"?`,
      { title: "Discard Queued Permission Changes", confirmLabel: "Discard", danger: true });
    if (!confirmed) return;
    onError("");
    setCancelingChildAccessId(id);
    try {
      await basesApi.cancelQueuedChildAccess(id);
      writeRefillStatus(`Queued permission changes for "${label}" were discarded.`, "ok");
      await refreshPendingChildAccess();
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      setCancelingChildAccessId("");
    }
  }

  async function handleCancelQueuedDelete(base: BaseRow) {
    const id = String(base.base_id);
    const label = base.name || `base ${id}`;
    onError("");
    setCancelingDeleteId(id);
    try {
      await basesApi.cancelQueuedDelete(id);
      writeRefillStatus(`Queued delete for "${label}" was canceled.`, "ok");
      await refreshPendingBaseDeletes();
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      setCancelingDeleteId("");
    }
  }

  const refreshAutoRefill = useCallback(async () => {
    try {
      const state = await basesApi.autoRefill();
      setAutoRefillBases(new Map(state.bases.map((entry) => [String(entry.baseId), entry])));
      setAutoRefillThreshold(state.thresholdPercent);
      setAutoRefillWindtrapThreshold(state.windtrapThresholdPercent ?? 40);
      setAutoRefillIntervalHours(state.intervalHours);
      setAutoRefillUnavailable(false);
    } catch {
      // Failing to read enrollment must not blank the bases list, which is this
      // panel's actual job -- but it must not be reported as "off" either.
      // Clearing the map here would render every enrolled base as OFF and let an
      // operator conclude automation had stopped, so whatever was last known is
      // kept and the state is flagged as unread instead.
      setAutoRefillUnavailable(true);
    }
  }, []);

  // canQueue arrives with the first list response, so this fires once the
  // capability is known rather than on mount with an unknown capability.
  useEffect(() => {
    if (!canQueue) return;
    void refreshAutoRefill();
  }, [canQueue, refreshAutoRefill]);

  const refreshAutoRefillWater = useCallback(async () => {
    try {
      const state = await basesApi.autoRefillWater();
      setAutoRefillWaterBases(new Map(state.bases.map((entry) => [String(entry.baseId), entry])));
      setAutoRefillWaterThreshold(state.thresholdPercent);
      setAutoRefillWaterIntervalHours(state.intervalHours);
      setAutoRefillWaterUnavailable(false);
    } catch {
      setAutoRefillWaterUnavailable(true);
    }
  }, []);

  useEffect(() => {
    if (!canQueueWater) return;
    void refreshAutoRefillWater();
  }, [canQueueWater, refreshAutoRefillWater]);

  async function handleToggleAutoRefill(base: BaseRow, nextEnabled: boolean) {
    const id = String(base.base_id);
    const label = base.name || `base ${id}`;
    if (nextEnabled) {
      const confirmed = await confirmAction(
        `Turn on auto-refill for "${label}"?`,
        {
          title: "Auto-Refill",
          confirmLabel: "Turn On",
          warning: `Every ${autoRefillIntervalHours}h this base is checked, and a refill is queued if any generator holds less than ${autoRefillThreshold}% of its fuel cap or any windtrap less than ${autoRefillWindtrapThreshold}% of its filters. Queued refills are written the next time this base's map restarts or stops — auto-refill never restarts a map by itself.`
        }
      );
      if (!confirmed) return;
    }
    onError("");
    setSavingAutoRefillId(id);
    try {
      const result = await basesApi.setAutoRefill(id, nextEnabled);
      // A successful write proves the endpoint is reachable again, so recover the
      // full picture rather than leaving the rest of the panel on stale data.
      if (autoRefillUnavailable) {
        void refreshAutoRefill();
      }
      // The response is authoritative, so no list refetch: enrollment is not
      // part of a base row, and basesApi.list is expensive.
      setAutoRefillBases((current) => {
        const next = new Map(current);
        if (result.enabled) {
          next.set(id, next.get(id) || {
            baseId: Number(id),
            enabledAt: new Date().toISOString(),
            lastCheckedAt: "",
            lastQueuedAt: "",
            lastLowestPercent: null,
            consecutiveQueues: 0,
            stalledAt: ""
          });
        } else {
          next.delete(id);
        }
        return next;
      });
      writeRefillStatus(
        result.enabled
          ? `Auto-refill is on for "${label}". Checked every ${autoRefillIntervalHours}h.`
          : `Auto-refill is off for "${label}".`,
        "ok"
      );
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      setSavingAutoRefillId("");
    }
  }

  // Mirrors handleToggleAutoRefill.
  async function handleToggleAutoRefillWater(base: BaseRow, nextEnabled: boolean) {
    const id = String(base.base_id);
    const label = base.name || `base ${id}`;
    if (nextEnabled) {
      const confirmed = await confirmAction(
        `Turn on water auto-refill for "${label}"?`,
        {
          title: "Auto-Refill Water",
          confirmLabel: "Turn On",
          warning: `This base is checked now, then every ${autoRefillWaterIntervalHours}h. A refill is queued if any water container holds less than ${autoRefillWaterThreshold}% of its capacity. Queued refills are written the next time this base's map restarts or stops — auto-refill never restarts a map by itself. Blood is never touched -- only water.`
        }
      );
      if (!confirmed) return;
    }
    onError("");
    setSavingAutoRefillWaterId(id);
    try {
      const result = await basesApi.setAutoRefillWater(id, nextEnabled);
      if (autoRefillWaterUnavailable) {
        void refreshAutoRefillWater();
      }
      setAutoRefillWaterBases((current) => {
        const next = new Map(current);
        if (result.enabled) {
          next.set(id, next.get(id) || {
            baseId: Number(id),
            enabledAt: new Date().toISOString(),
            lastCheckedAt: "",
            lastQueuedAt: "",
            lastLowestPercent: null,
            consecutiveQueues: 0,
            stalledAt: ""
          });
        } else {
          next.delete(id);
        }
        return next;
      });
      writeRefillStatus(
        result.enabled && (result.initialCheck?.status === "fail" || Boolean(result.initialCheck?.failures))
          ? `Water auto-refill is on for "${label}", but the initial check failed: ${result.initialCheck?.detail || "unknown error"}. It will retry automatically.`
          : result.enabled && (result.initialCheck?.queued || result.initialCheck?.alreadyQueued)
          ? `Water auto-refill is on for "${label}". A refill is queued for the next map stop or restart.`
          : result.enabled && result.initialCheck?.checked
          ? `Water auto-refill is on for "${label}". Checked now; no refill is currently needed.`
          : result.enabled
          ? `Water auto-refill is on for "${label}". Checked every ${autoRefillWaterIntervalHours}h.`
          : `Water auto-refill is off for "${label}".`,
        result.initialCheck?.status === "fail" || result.initialCheck?.failures ? "fail" : "ok"
      );
      if (result.enabled) {
        void refreshAutoRefillWater();
        void refreshPendingWaterRefills();
      }
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      setSavingAutoRefillWaterId("");
    }
  }

  // Restarting a partition/service already flushes whichever queue(s) have
  // entries waiting on it -- server.js's onMapDown hook fires both
  // flushQueuedGeneratorRefills and flushQueuedWaterRefills unconditionally --
  // so one restart call covers a target with fuel, water, or both queued, and
  // the combined banner below only needs a single handler rather than two.
  async function handleRestartForCombinedQueue(group: CombinedQueueTarget) {
    const target = queueRestartTarget(group.partitionMap, group.partitionId, group.dimensionIndex);
    if (target.kind === "none") return;
    const key = `${group.map}|${group.partitionId}`;
    const parts = [];
    if (group.fuelCount) parts.push(`${group.fuelCount} queued generator refill${group.fuelCount === 1 ? "" : "s"}`);
    if (group.waterCount) parts.push(`${group.waterCount} queued water refill${group.waterCount === 1 ? "" : "s"}`);
    if (group.deleteCount) parts.push(`${group.deleteCount} queued base delete${group.deleteCount === 1 ? "" : "s"}`);
    if (group.permissionCount) parts.push(`${group.permissionCount} queued permission change${group.permissionCount === 1 ? "" : "s"}`);
    onError("");
    const label = group.partitionMap || group.map;
    // Route through the restart queue: when it is enabled and players are online
    // this becomes a countdown (the queued refills apply when the map finally
    // goes down) rather than an immediate restart. The guard shows the single
    // confirmation, carrying the refill context and disconnect warning.
    const gated = await runGatedRestart({
      restartGate,
      label,
      note: `Applies ${parts.length > 2 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts.join(" and ")}. Players on this map are disconnected while it restarts.`,
      target: target.kind === "sietch" || target.kind === "respawn" ? { partitionId: target.partitionId } : serviceRestartTarget(target.service),
      dispatch: (opts) => target.kind === "sietch" ? mapsApi.restartSietch(String(target.partitionId), { ...opts, label })
        : target.kind === "respawn" ? mapsApi.respawn(String(target.partitionId), "RESTART MAP", { ...opts, label })
        : serverApi.restartService(target.service, opts)
    });
    if (gated.outcome === "cancelled") return;
    if (gated.outcome === "queued") {
      writeRefillStatus(`${label} restart queued. Its queued refills apply once the countdown completes and the map is down.`, "ok");
      return;
    }
    if (!gated.task) return;
    const startedTask = gated.task;
    writeRestartingTarget(key, true);
    try {
      // No trailing period: the running state appends animated dots.
      writeRefillStatus(`Restarting ${label}, its queued refills apply while it is down`, "running");
      // Report what the restart actually did. Without this the running line
      // stands forever and a failed restart reads as a successful one.
      const finished = await finishedTask(startedTask, 1800);
      const [refreshedFuel, refreshedWater, refreshedDeletes, refreshedPermissions] = await Promise.all([
        refreshPendingRefills(), refreshPendingWaterRefills(), refreshPendingBaseDeletes(), refreshPendingChildAccess()
      ]);
      if (finished.status === "succeeded") {
        // The flush races the restart's own write-safety window, so a
        // succeeded task does not guarantee the refill/delete actually
        // landed -- check every queue rather than assume.
        const stillQueued = Boolean(
          pendingRefillCountForPartition(refreshedFuel, group.partitionId)
          || pendingRefillCountForPartition(refreshedWater, group.partitionId)
          || pendingRefillCountForPartition(refreshedDeletes, group.partitionId)
          || childAccessPieceCountForPartition(refreshedPermissions, group.partitionId)
        );
        writeRefillStatus(
          stillQueued
            ? `${label} restarted. Its queued base writes are still queued and will apply once the map is confirmed down.`
            : `${label} restarted. Any base writes queued for it have been applied.`,
          "ok"
        );
      } else {
        const text = `${label} restart ${finished.status}. Its queued base writes are still queued.`;
        writeRefillStatus(text, "fail");
        onError(text);
      }
    } catch (error) {
      const text = errorText(error);
      writeRefillStatus(text, "fail");
      onError(text);
    } finally {
      writeRestartingTarget(key, false);
    }
  }

  // Move focus into a base's details after it has opened. Without this the focus
  // stays on the chevron and the content can
  // open below the fold. Keyed on the base id alone: switching tabs already
  // focuses the tab that was clicked, and re-focusing on every tab change would
  // fight the user.
  //
  // Must stay above the `loading` early return -- a hook after it changes the
  // hook count between renders.
  useEffect(() => {
    if (!expandedBaseId || lastExpandedRef.current === expandedBaseId) return;
    // Synchronous, not deferred to a frame: the expanded row is committed by the
    // time this effect runs, and a requestAnimationFrame callback never fires
    // while the tab is backgrounded -- which would silently drop the focus move.
    const tab = document.querySelector<HTMLButtonElement>(".bases-expanded-tab.active");
    tab?.focus({ preventScroll: true });
    // Bring the opened panel into view. The table lives in a `.table-wrap`
    // scrollport with its own overflow-y, so the element that needs scrolling is
    // usually that container rather than the window -- scrollIntoView walks every
    // scrollable ancestor and handles both, which hand-rolled window.scrollBy
    // arithmetic does not.
    //
    // block:"nearest" leaves an already-visible panel alone, so opening a row
    // near the top never jumps the view, and aligns the top edge when the panel
    // is taller than the scrollport (showing its start rather than its middle).
    // No behavior:"smooth" -- it is compositor-driven and does not settle
    // reliably in a backgrounded tab.
    //
    // Optional call: jsdom does not implement scrollIntoView, and scrolling is a
    // nicety -- the focus move is the part that matters.
    const panel = document.querySelector<HTMLElement>(".bases-expanded-tabs");
    const target = panel ?? tab;
    if (!target) return;
    lastExpandedRef.current = expandedBaseId;
    // The Bases page opens details in their own panel, already in view.
    if (playerId) target.scrollIntoView?.({ block: "nearest" });
  }, [expandedBaseId, rows]);

  // The expanded row's own height varies with its content (a wrapped
  // Generators/Shared With cell makes some bases' rows taller than others),
  // so the sticky tablist below it can't use a fixed pixel offset -- it has
  // to know this specific row's real height. Measured via ResizeObserver
  // (not just once on expand) because the row can reflow after mount, e.g.
  // once generator data finishes loading and wraps onto another line.
  // Must stay above the `loading` early return -- see the effect above.
  useEffect(() => {
    if (!expandedBaseId) return undefined;
    const wrap = document.querySelector<HTMLElement>(".table-wrap.bases-table-wrap");
    const row = wrap?.querySelector<HTMLElement>("tr.row-expanded");
    if (!wrap || !row) return undefined;
    // The header row is measured for the same reason as the expanded row, and
    // must not be assumed either: the table is table-layout:fixed with
    // percentage columns and `th { white-space: normal }`, so headers wrap to
    // two or three lines as the viewport narrows -- and the fixed-width
    // actions column squeezes the percentage columns further. A hardcoded
    // header height leaves the expanded row stuck at the same offset as a
    // taller header, which then paints over it (the header has the higher
    // z-index).
    const header = wrap.querySelector<HTMLElement>(".bases-table > thead > tr");
    const update = () => {
      wrap.style.setProperty("--bases-expanded-row-height", `${row.getBoundingClientRect().height / cssZoom(row)}px`);
      if (header) wrap.style.setProperty("--bases-header-height", `${header.getBoundingClientRect().height / cssZoom(header)}px`);
    };
    const clear = () => {
      wrap.style.removeProperty("--bases-expanded-row-height");
      wrap.style.removeProperty("--bases-header-height");
    };
    update();
    // Not available under jsdom in tests -- degrade to the one-time
    // measurement above rather than throwing.
    if (typeof ResizeObserver === "undefined") return clear;
    const observer = new ResizeObserver(update);
    observer.observe(row);
    if (header) observer.observe(header);
    return () => {
      observer.disconnect();
      clear();
    };
  }, [expandedBaseId, expandedTab, rows]);

  useEffect(() => { if (!loading) onCount?.(totalBases); }, [loading, totalBases, onCount]);

  // Several refills behind one confirmation: every base in the list, or power
  // and water of one base. Each supply is its own request, exactly as when it
  // is refilled alone.
  async function refillMany(bases: { baseId: number; name: string; fuel: boolean; water: boolean }[]) {
    const jobs = bases.flatMap((base) => [base.fuel && { base, kind: "fuel" as const }, base.water && { base, kind: "water" as const }].filter((job) => job !== false));
    if (!jobs.length) return false;
    const name = bases[0].name || `base ${bases[0].baseId}`, what = bases[0].fuel && bases[0].water ? "power and water" : bases[0].fuel ? "power" : "water";
    const queueable = canQueue || canQueueWater;
    const confirmed = await confirmAction(bases.length === 1 ? `Refill ${what} at "${name}" to full?` : `Refill what is low at ${bases.length} bases to full?`, {
      title: bases.length === 1 ? "Refill Base" : "Refill Bases", confirmLabel: "Refill",
      details: bases.length === 1 ? undefined : [{ label: "Power", value: `${jobs.filter((job) => job.kind === "fuel").length} bases` }, { label: "Water", value: `${jobs.filter((job) => job.kind === "water").length} bases` }],
      warning: queueable
        ? "If a base's map is running, the refill is queued and applied the next time that map restarts or stops, so a live server cannot overwrite it. If the map is already down, it is written now. Blood is never touched -- only water."
        : "Refill writes fuel and water straight to the database. A running game server will not show it in-game until the map server restarts. Blood is never touched -- only water."
    });
    if (!confirmed) return false;
    onError("");
    setRefillingMany(new Set(bases.map((base) => base.baseId)));
    let queued = 0, written = 0;
    const failures: string[] = [];
    for (const { base, kind } of jobs) {
      try {
        const response = kind === "fuel" ? await basesApi.refillGenerators(String(base.baseId)) : await basesApi.refillWater(String(base.baseId));
        if (response.result?.queued) queued += 1; else written += 1;
      } catch (error) {
        failures.push(`${base.name || `Base ${base.baseId}`}, ${kind === "fuel" ? "power" : "water"}: ${errorText(error)}`);
      }
    }
    const done = [queued && `${queued} refill${queued === 1 ? "" : "s"} queued for the next map restart.`, written && `${written} refill${written === 1 ? "" : "s"} written now.`].filter(Boolean).join(" ");
    writeRefillStatus([done, failures.length ? `Not refilled: ${failures.join("; ")}` : ""].filter(Boolean).join(" "), failures.length ? "fail" : "ok");
    if (failures.length) onError(failures.join("; "));
    await Promise.all([refreshPendingRefills(), refreshPendingWaterRefills()]);
    if (written) {
      basesCache = null;
      setWaterRefreshToken((token) => token + 1);
      await Promise.all([loadSupplies(true), load({ q: submittedQ, page, pageSize, sortColumn, sortDirection }, { silent: true })]);
    }
    setRefillingMany(new Set());
    return !failures.length;
  }

  // Automatic refill is a setting of each base; the page's switch sets it for
  // all of them, one request per base that has to change.
  async function toggleAutoRefillForAll(kind: "fuel" | "water", enabled: boolean) {
    if (!supplies) return;
    const enrolled = kind === "fuel" ? autoRefillBases : autoRefillWaterBases;
    const targets = enabled ? supplies.map((base) => String(base.baseId)).filter((id) => !enrolled.has(id)) : [...enrolled.keys()];
    if (!targets.length) return;
    const what = kind === "fuel" ? "generators" : "water", threshold = kind === "fuel" ? autoRefillThreshold : autoRefillWaterThreshold, hours = kind === "fuel" ? autoRefillIntervalHours : autoRefillWaterIntervalHours;
    const confirmed = await confirmAction(`Turn ${enabled ? "on" : "off"} automatic refill of ${what} for ${targets.length} base${targets.length === 1 ? "" : "s"}?`, {
      title: "Automatic Refill", confirmLabel: enabled ? "Turn On" : "Turn Off",
      warning: enabled ? `Each base is checked every ${hours}h, and a refill is queued below ${threshold}%. Queued refills are written the next time the base's map restarts or stops — automatic refill never restarts a map by itself.` : "Bases that were turned on one by one are turned off too."
    });
    if (!confirmed) return;
    onError("");
    setSavingAll(kind);
    let failed = 0, reason = "";
    for (const id of targets) {
      try {
        await (kind === "fuel" ? basesApi.setAutoRefill(id, enabled) : basesApi.setAutoRefillWater(id, enabled));
      } catch (error) {
        failed += 1;
        reason ||= errorText(error);
      }
    }
    const changed = targets.length - failed;
    writeRefillStatus(`Automatic refill of ${what} is ${enabled ? "on" : "off"} for ${changed} more base${changed === 1 ? "" : "s"}.${failed ? ` ${failed} could not be changed: ${reason}` : ""}`, failed ? "fail" : "ok");
    if (failed) onError(reason);
    await Promise.all([refreshAutoRefill(), refreshAutoRefillWater(), ...(kind === "water" ? [refreshPendingWaterRefills()] : [])]);
    setSavingAll("");
  }

  const panelClassName = embedded ? "playerAdmin_box player-bases-panel" : "panel";
  const PanelHeading = embedded ? "h4" : "h2";

  const reload = () => { basesCache = null; void loadSupplies(true); void load({ q: submittedQ, page, pageSize, sortColumn, sortDirection }); };
  const pageHead = <>
    <PageHead title="Bases" intro="Keep every base powered and supplied. The bases that run out first are on top.">
      <Actions more={[
        { label: "Refresh", icon: RefreshCw, disabled: loading, run: reload },
        onOpenBackups && { label: "Upload Base File", icon: Upload, run: onOpenBackups },
        "-",
        { heading: "Sort Bases By" },
        ...BASES_SORTS.map(({ column, label }) => ({ label, checked: column === sortColumn, run: () => { if (column !== sortColumn) handleSort(column); } })),
        { label: "Reverse Order", checked: sortDirection === "desc", run: () => { setPage(0); setSortDirection(sortDirection === "desc" ? "asc" : "desc"); } },
        "-",
        { heading: "Bases per Page" },
        ...BASES_PAGE_SIZES.map((size) => ({ label: String(size), checked: size === pageSize, run: () => changePageSize(size) }))
      ]} />
    </PageHead>
    {viewSwitch && <div>{viewSwitch}</div>}
  </>;

  if (loading && !playerId) return <>{pageHead}<Skeleton kinds={["split", "rows"]} label="Loading Bases" /></>;

  if (loading) {
    return <section className={panelClassName}>
      <div className="panel-title">
        <div>
          <PanelHeading className={embedded ? "sr-only" : undefined}>Bases</PanelHeading>
          {playerId && <p className="playerAdmin_note">{describePlayerAccess("Bases", playerName, access)} Expand a row to use the same tools available on the main Bases page.</p>}
        </div>
        {playerId && <div className="action-row players-filter-row"><PlayerAccessSelect value={access} onChange={changeAccess} disabled /></div>}
      </div>
      <div className="loading-panel">
        <span className="spinner" aria-hidden="true" />
        <strong className="loading-dots">Loading Bases</strong>
      </div>
    </section>;
  }

  const pendingTotal = pendingRefills?.total || 0;
  const queuedBaseIds = new Set((pendingRefills?.pending || []).map((entry) => String(entry.baseId)));
  const staleQueued = (pendingRefills?.pending || []).filter((entry) => {
    const queuedAt = Date.parse(entry.queuedAt);
    return Number.isFinite(queuedAt) && Date.now() - queuedAt > STALE_QUEUED_REFILL_MS;
  });
  const staleTargetKeys = new Set(staleQueued.map((entry) => `${entry.map || "Unknown"}|${entry.partitionId}`));
  // With no enrollment read at all, the toggle cannot honestly show ON or OFF.
  const autoRefillUnrecoverable = autoRefillUnavailable && autoRefillBases.size === 0;
  // autoRefillBases is fetched globally (GET /api/bases/auto-refill), same
  // scope as pendingRefills, so this counts stalled bases across the whole
  // battlegroup -- not just whatever page of the list happens to be loaded.
  const stalledFuelBaseIds = new Set([...autoRefillBases.entries()].filter(([, entry]) => entry.stalledAt).map(([baseId]) => baseId));

  // Mirrors the block above, for the water refill queue.
  const pendingWaterTotal = pendingWaterRefills?.total || 0;
  const queuedWaterBaseIds = new Set((pendingWaterRefills?.pending || []).map((entry) => String(entry.baseId)));
  const staleQueuedWater = (pendingWaterRefills?.pending || []).filter((entry) => {
    const queuedAt = Date.parse(entry.queuedAt);
    return Number.isFinite(queuedAt) && Date.now() - queuedAt > STALE_QUEUED_REFILL_MS;
  });
  const staleWaterTargetKeys = new Set(staleQueuedWater.map((entry) => `${entry.map || "Unknown"}|${entry.partitionId}`));
  const autoRefillWaterUnrecoverable = autoRefillWaterUnavailable && autoRefillWaterBases.size === 0;
  const stalledWaterBaseIds = new Set([...autoRefillWaterBases.entries()].filter(([, entry]) => entry.stalledAt).map(([baseId]) => baseId));

  // Mirrors the block above, for the pending base-delete queue.
  const pendingDeleteTotal = pendingBaseDeletes?.total || 0;
  const queuedDeleteBaseIds = new Set((pendingBaseDeletes?.pending || []).map((entry) => String(entry.baseId)));
  const staleQueuedDeletes = (pendingBaseDeletes?.pending || []).filter((entry) => {
    const queuedAt = Date.parse(entry.queuedAt);
    return Number.isFinite(queuedAt) && Date.now() - queuedAt > STALE_QUEUED_REFILL_MS;
  });
  const staleDeleteTargetKeys = new Set(staleQueuedDeletes.map((entry) => `${entry.map || "Unknown"}|${entry.partitionId}`));

  // Mirrors the block above, for the pending base-permission queue. The badge
  // counts pieces, not bases: one base with six queued pieces is six pending
  // writes, and reading it as "1" would understate what a restart applies.
  const pendingChildAccessTotal = (pendingChildAccess?.pending || [])
    .reduce((total, entry) => total + entry.updates.length, 0);
  const queuedChildAccessBaseIds = new Map((pendingChildAccess?.pending || [])
    .map((entry) => [String(entry.baseId), entry.updates.length] as const));
  const staleQueuedChildAccess = (pendingChildAccess?.pending || []).filter((entry) => {
    const queuedAt = Date.parse(entry.queuedAt);
    return Number.isFinite(queuedAt) && Date.now() - queuedAt > STALE_QUEUED_REFILL_MS;
  });
  const staleChildAccessTargetKeys = new Set(staleQueuedChildAccess.map((entry) => `${entry.map || "Unknown"}|${entry.partitionId}`));

  // Combined queue banner: one box covering all three queues. Merge byTarget
  // rows keyed on map|partitionId -- restarting a target already flushes
  // whichever queue(s) are waiting on it (see handleRestartForCombinedQueue),
  // so one restart button per target is correct even though the fuel/water/
  // delete counts come from three separate endpoints.
  type CombinedQueueTarget = { map: string; partitionId: number; partitionMap: string; dimensionIndex: number; fuelCount: number; waterCount: number; deleteCount: number; permissionCount: number };
  const combinedQueueTargets: CombinedQueueTarget[] = (() => {
    const byKey = new Map<string, CombinedQueueTarget>();
    for (const group of pendingRefills?.byTarget || []) {
      byKey.set(`${group.map}|${group.partitionId}`, {
        map: group.map, partitionId: group.partitionId, partitionMap: group.partitionMap, dimensionIndex: group.dimensionIndex,
        fuelCount: group.count, waterCount: 0, deleteCount: 0, permissionCount: 0
      });
    }
    for (const group of pendingWaterRefills?.byTarget || []) {
      const key = `${group.map}|${group.partitionId}`;
      const existing = byKey.get(key);
      if (existing) existing.waterCount = group.count;
      else byKey.set(key, {
        map: group.map, partitionId: group.partitionId, partitionMap: group.partitionMap, dimensionIndex: group.dimensionIndex,
        fuelCount: 0, waterCount: group.count, deleteCount: 0, permissionCount: 0
      });
    }
    for (const group of pendingBaseDeletes?.byTarget || []) {
      const key = `${group.map}|${group.partitionId}`;
      const existing = byKey.get(key);
      if (existing) existing.deleteCount = group.count;
      else byKey.set(key, {
        map: group.map, partitionId: group.partitionId, partitionMap: group.partitionMap, dimensionIndex: group.dimensionIndex,
        fuelCount: 0, waterCount: 0, deleteCount: group.count, permissionCount: 0
      });
    }
    // Counted from the entries rather than byTarget: byTarget counts queued
    // bases, and this badge counts pieces, matching the headline above.
    for (const group of pendingChildAccess?.byTarget || []) {
      const key = `${group.map}|${group.partitionId}`;
      const pieces = (pendingChildAccess?.pending || [])
        .filter((entry) => `${entry.map || "Unknown"}|${entry.partitionId}` === key)
        .reduce((total, entry) => total + entry.updates.length, 0);
      const existing = byKey.get(key);
      if (existing) existing.permissionCount = pieces;
      else byKey.set(key, {
        map: group.map, partitionId: group.partitionId, partitionMap: group.partitionMap, dimensionIndex: group.dimensionIndex,
        fuelCount: 0, waterCount: 0, deleteCount: 0, permissionCount: pieces
      });
    }
    return [...byKey.values()];
  })();
  const combinedQueueCounts: QueueCounts = {
    fuel: pendingTotal, water: pendingWaterTotal,
    deletes: pendingDeleteTotal, vehicleDeletes: 0, permissions: pendingChildAccessTotal
  };
  const combinedQueueTotal = queueCountsTotal(combinedQueueCounts);
  // The banner's own heading names only the kinds of writes actually queued,
  // so "Refills queued" stays exactly as it read before this feature existed
  // when there is nothing to delete, rather than a permanently generic label.
  // Shared with the Server panel's battlegroup note so both word it the same.
  const combinedQueueHeading = queueCountsSummary(combinedQueueCounts);
  // Whether any stale entry actually has a restart button in the list above. A
  // group whose partition does not resolve renders "Restart this map from the
  // Maps tab" instead, so pointing at a button that is not there would be wrong.
  const combinedStaleTargetKeys = new Set([...staleTargetKeys, ...staleWaterTargetKeys, ...staleDeleteTargetKeys, ...staleChildAccessTargetKeys]);
  const combinedStaleCount = staleQueued.length + staleQueuedWater.length + staleQueuedDeletes.length + staleQueuedChildAccess.length;
  const combinedStaleHasRestartButton = combinedQueueTargets.some((group) =>
    combinedStaleTargetKeys.has(`${group.map}|${group.partitionId}`)
    && queueRestartTarget(group.partitionMap, group.partitionId, group.dimensionIndex).kind !== "none");

  // Combined stalled auto-refill banner: the headline counts unique bases,
  // not queue entries -- a base stalled on both fuel and water should not
  // read as "2 bases have stalled auto-refill" when it is one base with two
  // badges (each badge below does count occurrences, i.e. queue entries).
  const stalledCombinedBaseIds = new Set([...stalledFuelBaseIds, ...stalledWaterBaseIds]);
  const stalledCombinedCount = stalledCombinedBaseIds.size;
  const stalledFuelCount = stalledFuelBaseIds.size;
  const stalledWaterCount = stalledWaterBaseIds.size;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rangeStart = totalCount === 0 ? 0 : page * pageSize + 1;
  const rangeEnd = totalCount === 0 ? 0 : rangeStart + rows.length - 1;
  const hasPreviousPage = page > 0;
  const hasNextPage = page + 1 < totalPages;

  function changePageSize(nextSize: number) {
    setPageSize(nextSize);
    setPage(0);
  }

  function toggleExpanded(id: string) {
    setExpandedBaseId((current) => {
      // Opening a different base starts on Power again; leaving the previous
      // row's tab selected would drop you into Permissions for a base you only
      // wanted to glance at.
      if (current !== id) setExpandedTab("power");
      return current === id ? null : id;
    });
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

  const rowActions = (row: Record<string, unknown>) => {
          const base = row as BaseRow;
          const id = String(base.base_id);
          const refillable = canRefill && base.generatorDataAvailable && refillDeviceCount(base) > 0;
          // Auto-refill is shown by restyling this button rather than by adding a
          // control: the column is a fixed width and already holds one button per
          // refillable resource. The button stays clickable when enrolled, so
          // turning automation on never costs the on-demand refill.
          const autoRefillEntryForRow = autoRefillBases.get(id);
          const autoRefillOn = Boolean(autoRefillEntryForRow);
          const autoRefillStalled = Boolean(autoRefillEntryForRow?.stalledAt);
          const refillTitle = !canRefill ? "Refill is unsupported on this database"
            : !base.generatorDataAvailable ? "Generator data is unavailable for this base"
            : !refillable && (Number(base.generatorCount) || 0) > 0 ? "Isotope Generators cannot be refilled yet"
            : !refillable ? "No generators or windtraps at this base"
            : autoRefillStalled ? `Auto-refill has stalled after ${autoRefillEntryForRow?.consecutiveQueues || 3} refills that did not raise the fuel. Click to refill now.`
            : autoRefillOn ? `Auto-refill is on — checked every ${autoRefillIntervalHours}h below ${autoRefillThreshold}%. Click to refill now.`
            // The accessible name stays "Refill Generators" for every base; only
            // this visible tooltip names what a windtrap-only base will get.
            : (Number(base.generatorCount) || 0) === 0 ? "Refill Windtrap Filters"
            : "Refill Generators";
          // Water isn't bundled into this row's data (fetched on demand in the
          // Water tab instead), so there is no per-row "has water storage"
          // signal to disable on the way generator's `refillable` does --
          // this is enabled whenever the capability exists, and a base with
          // none simply reports "No water storage was found" on click.
          const autoRefillWaterEntryForRow = autoRefillWaterBases.get(id);
          const autoRefillWaterOn = Boolean(autoRefillWaterEntryForRow);
          const autoRefillWaterStalled = Boolean(autoRefillWaterEntryForRow?.stalledAt);
          const refillWaterTitle = !canRefillWater ? "Water refill is unsupported on this database"
            : autoRefillWaterStalled ? `Water auto-refill has stalled after ${autoRefillWaterEntryForRow?.consecutiveQueues || 3} refills that did not raise the water. Click to refill now.`
            : autoRefillWaterOn ? `Water auto-refill is on — checked every ${autoRefillWaterIntervalHours}h below ${autoRefillWaterThreshold}%. Click to refill now.`
            : "Refill Water";
          // A base with a delete queued is frozen server-side (see
          // baseDeletePending in server.js): the refill buttons would just 409,
          // so they gray out here instead of offering a control that fails on
          // click. Blueprint export is deliberately left enabled -- it is not
          // part of that lock, and exporting before an imminent delete is
          // exactly the kind of thing an operator might still want to do.
          const deletePending = queuedDeleteBaseIds.has(id);
          return <span className="icon-toggle-group">
            {/* The actions column is a fixed width, so the queued state stays a
                compact glyph pill rather than a text label: the banner above
                carries the wording, and each glyph has its own tooltip. */}
            {queuedBaseIds.has(id)
              ? <span className="bases-queued-refill" title="Refill queued — applies when this map next restarts or stops">
                  <Fuel size={16} aria-label="Refill queued for this base" />
                  <PulseButton
                    ask="Cancel Refill?"
                    className="icon-toggle-button bases-queued-refill-cancel"
                    title="Cancel Queued Refill"
                    aria-label="Cancel Queued Refill"
                    disabled={cancelingId === id}
                    onConfirm={() => void handleCancelQueuedRefill(base)}
                  ><X size={14} /></PulseButton>
                </span>
              : <button
                  className={`icon-toggle-button${autoRefillStalled ? " bases-auto-refill-stalled-icon" : autoRefillOn ? " bases-auto-refill-on" : ""}`}
                  title={deletePending ? "Blocked while a delete is queued for this base" : refillTitle}
                  aria-label={autoRefillStalled ? "Refill Generators (auto-refill stalled)" : autoRefillOn ? "Refill Generators (auto-refill on)" : "Refill Generators"}
                  disabled={deletePending || !refillable || refillingId === id}
                  onClick={(event) => { event.stopPropagation(); void handleRefillGenerators(base); }}
                ><Fuel size={16} /></button>}
            {queuedWaterBaseIds.has(id)
              ? <span className="bases-queued-refill" title="Water refill queued — applies when this map next restarts or stops">
                  <Droplet size={16} aria-label="Water refill queued for this base" />
                  <PulseButton
                    ask="Cancel Refill?"
                    className="icon-toggle-button bases-queued-refill-cancel"
                    title="Cancel Queued Refill"
                    aria-label="Cancel Queued Water Refill"
                    disabled={cancelingWaterId === id}
                    onConfirm={() => void handleCancelQueuedWaterRefill(base)}
                  ><X size={14} /></PulseButton>
                </span>
              : <button
                  className={`icon-toggle-button${autoRefillWaterStalled ? " bases-auto-refill-stalled-icon" : autoRefillWaterOn ? " bases-auto-refill-on" : ""}`}
                  title={deletePending ? "Blocked while a delete is queued for this base" : refillWaterTitle}
                  aria-label={autoRefillWaterStalled ? "Refill Water (auto-refill stalled)" : autoRefillWaterOn ? "Refill Water (auto-refill on)" : "Refill Water"}
                  disabled={deletePending || !canRefillWater || refillingWaterId === id}
                  onClick={(event) => { event.stopPropagation(); void handleRefillWater(base); }}
                ><Droplet size={16} /></button>}
            <button className="icon-toggle-button" title="Download Base" aria-label="Download Base" onClick={(event) => { event.stopPropagation(); setDownloadTarget({ id, name: String(base.name || ""), ownerName: String(base.owner_name || "") }); }}><Download size={16} /></button>
            {canDeleteBase && (deletePending
              ? <span className="bases-queued-delete" title="Delete queued — applies when this map next restarts or stops">
                  <Trash2 size={16} aria-label="Delete queued for this base" />
                  <PulseButton
                    ask="Cancel Delete?"
                    className="icon-toggle-button bases-queued-delete-cancel"
                    title="Cancel Queued Delete"
                    aria-label="Cancel Queued Delete"
                    disabled={cancelingDeleteId === id}
                    onConfirm={() => void handleCancelQueuedDelete(base)}
                  ><X size={14} /></PulseButton>
                </span>
              : <button
                  className="icon-toggle-button danger"
                  title="Delete Base"
                  aria-label="Delete Base"
                  disabled={deletingId === id}
                  onClick={(event) => { event.stopPropagation(); void handleDeleteBase(base); }}
                ><Trash2 size={16} /></button>)}
            {/* Unlike the four controls above, this one has no always-present
                button: permissions are edited inside the expanded row, not
                from here. It appears only while something is queued, so it
                costs the fixed-width column nothing the rest of the time. */}
            {queuedChildAccessBaseIds.has(id) && <span
              className="bases-queued-permission"
              title={`${queuedChildAccessBaseIds.get(id)} permission change(s) queued — applies when this map next restarts or stops`}
            >
              <KeyRound size={16} aria-label="Permission changes queued for this base" />
              <button
                className="icon-toggle-button bases-queued-permission-cancel"
                title="Discard Queued Permission Changes"
                aria-label="Discard Queued Permission Changes"
                disabled={cancelingChildAccessId === id}
                onClick={(event) => { event.stopPropagation(); void handleCancelQueuedChildAccess(base); }}
              ><X size={14} /></button>
            </span>}
          </span>;
        };

  const detailTabs = (row: Record<string, unknown>) => {
          const base = row as BaseRow;
          const id = String(base.base_id);
          return (
            <div className="bases-expanded-tablist" role="tablist" aria-label="Base details" onClick={(event) => event.stopPropagation()}>
              <button
                role="tab"
                id={`bases-tab-power-${id}`}
                aria-selected={expandedTab === "power"}
                aria-controls={`bases-panel-power-${id}`}
                className={`bases-expanded-tab${expandedTab === "power" ? " active" : ""}`}
                onClick={() => setExpandedTab("power")}
              ><Zap size={15} aria-hidden="true" />Power</button>
              <button
                role="tab"
                id={`bases-tab-water-${id}`}
                aria-selected={expandedTab === "water"}
                aria-controls={`bases-panel-water-${id}`}
                className={`bases-expanded-tab${expandedTab === "water" ? " active" : ""}`}
                onClick={() => setExpandedTab("water")}
              ><Droplet size={15} aria-hidden="true" />Water</button>
              <button
                role="tab"
                id={`bases-tab-inventory-${id}`}
                aria-selected={expandedTab === "inventory"}
                aria-controls={`bases-panel-inventory-${id}`}
                className={`bases-expanded-tab${expandedTab === "inventory" ? " active" : ""}`}
                onClick={() => setExpandedTab("inventory")}
              ><Boxes size={15} aria-hidden="true" />Inventory</button>
              <button
                role="tab"
                id={`bases-tab-land-claim-${id}`}
                aria-selected={expandedTab === "land-claim"}
                aria-controls={`bases-panel-land-claim-${id}`}
                className={`bases-expanded-tab${expandedTab === "land-claim" ? " active" : ""}`}
                onClick={() => setExpandedTab("land-claim")}
              ><Grid3X3 size={15} aria-hidden="true" />Land Claim Editor</button>
              {canEditPermissions && <button
                role="tab"
                id={`bases-tab-permissions-${id}`}
                aria-selected={expandedTab === "permissions"}
                aria-controls={`bases-panel-permissions-${id}`}
                className={`bases-expanded-tab${expandedTab === "permissions" ? " active" : ""}`}
                // The label wraps onto two deliberate lines, so name the tab
                // explicitly rather than letting the accessible name be
                // assembled from two adjacent inline spans.
                aria-label="Sub-Fief Permissions"
                onClick={() => setExpandedTab("permissions")}
              ><Users size={15} aria-hidden="true" /><span className="bases-expanded-tab-lines">
                <span>Sub-Fief</span>
                <span>Permissions</span>
              </span></button>}
              {canEditChildAccess && <button
                role="tab"
                id={`bases-tab-child-access-${id}`}
                aria-selected={expandedTab === "child-access"}
                aria-controls={`bases-panel-child-access-${id}`}
                className={`bases-expanded-tab${expandedTab === "child-access" ? " active" : ""}`}
                // See the Sub-Fief Permissions tab's matching comment: the
                // label wraps onto two deliberate lines, so name the tab
                // explicitly rather than letting the accessible name be
                // assembled from two adjacent inline spans.
                aria-label="Base Permissions"
                onClick={() => setExpandedTab("child-access")}
              ><Lock size={15} aria-hidden="true" /><span className="bases-expanded-tab-lines">
                <span>Base</span>
                <span>Permissions</span>
              </span></button>}
            </div>
          );
        };

  const detailPanels = (row: Record<string, unknown>) => {
          const base = row as BaseRow;
          const id = String(base.base_id);
          const renderPower = () => {
          if (!base.generatorDataAvailable) return <p className="muted">Generator data is currently unavailable.</p>;
          const generators = base.generators ?? [];
          if (!generators.length) return <p className="muted">No generators or windtraps built at this base.</p>;
          const autoRefillEntry = autoRefillBases.get(id);
          const savingAutoRefill = savingAutoRefillId === id;
          const lastChecked = autoRefillEntry?.lastCheckedAt ? formatAgo(autoRefillEntry.lastCheckedAt) : "";
          // An InfoTooltip (the same component Maps uses for Host Memory
          // Protection / Memory Balancer / Memory Swap) rather than inline
          // text: the expanded row sits in a CSS grid of 240px generator-type
          // columns, so inline text here has no guaranteed width to render
          // into and either wraps unpredictably or silently truncates.
          // InfoTooltip's popover is absolutely positioned with its own fixed
          // max-width, so it has no such constraint -- and it matches the
          // rest of the app rather than a bare native title attribute.
          const autoRefillTooltip = `Checked every ${autoRefillIntervalHours}h. Queues a refill when any generator drops below ${autoRefillThreshold}% or any windtrap below ${autoRefillWindtrapThreshold}%.`
            + (autoRefillEntry && lastChecked ? ` Last checked ${lastChecked}${autoRefillEntry.lastLowestPercent === null ? "" : ` — lowest ${autoRefillEntry.lastLowestPercent}%`}.` : "")
            + (autoRefillEntry && !lastChecked ? " Not checked yet." : "")
            + (autoRefillUnavailable ? " Last known state — the latest read failed." : "");
          return (
            <div className="bases-tab-body">
              {/* Hidden entirely without the queue capability: automating a
                  refill that cannot wait for a safe window would write into a
                  possibly-live base, which is the hazard the queue prevents. */}
              {(canQueue || base.generatorUptimeMultiplier > 1) && <div className="bases-auto-refill" onClick={(event) => event.stopPropagation()}>
                {base.generatorUptimeMultiplier > 1 && <div className="bases-uptime-event-inline" role="status">
                  <span className="bases-uptime-event-badge">{base.generatorUptimeMultiplier}× Uptime Event</span>
                  <small>Ends {formatEventThroughDate(base.generatorUptimeEventEndsAt)}</small>
                </div>}
                {canQueue && <>
                  {/* With no enrollment data at all, an OFF pill would be a claim
                      this panel cannot make. Say what is actually known instead. */}
                  {autoRefillUnrecoverable
                    ? <p className="bases-auto-refill-unknown" role="status">
                        Auto-refill state could not be read. <button onClick={() => void refreshAutoRefill()}>Retry</button>
                      </p>
                    : <div className="memory-feature-toggle">
                        <InfoTooltip id={`auto-refill-help-${id}`} label="About Auto-Refill" portal>{autoRefillTooltip}</InfoTooltip>
                        <label className={`switch-checkbox bases-auto-refill-toggle ${autoRefillEntry ? "enabled" : "disabled"}`}>
                          <input
                            type="checkbox"
                            checked={Boolean(autoRefillEntry)}
                            disabled={savingAutoRefill || !canRefill}
                            onChange={(event) => { void handleToggleAutoRefill(base, event.target.checked); }}
                          />
                          <span className="switch-label">Auto-Refill</span>
                          <strong className="switch-state">{savingAutoRefill ? "Saving" : autoRefillEntry ? "ON" : "OFF"}</strong>
                        </label>
                      </div>}
                  {/* Giving up has to be visible, or the operator believes fuel is
                      being handled while this base quietly stays empty. */}
                  {autoRefillEntry?.stalledAt && <p className="bases-auto-refill-stalled" role="alert">
                    Paused after {autoRefillEntry.consecutiveQueues} refills that did not raise this base's fuel or filters. Refill manually to check why, or turn auto-refill off and on to resume.
                  </p>}
                </>}
              </div>}
              <p className="bases-generator-reserve-note" role="note">
                {QUEUED_RESERVE_EXPLANATION}
              </p>
              <div className="bases-card-grid">
              {generators.map((generator, index) => {
                const windtrap = isWindtrapType(generator.type);
                return (
                <div className="bases-card" key={`${generator.type}-${index}`}>
                  <div className="bases-card-title">{generator.name}</div>
                  <dl className="bases-card-stats">
                    <dt>{windtrap ? "Windtraps" : generator.type === "coolingSystem" ? "Cooling Systems" : "Generators"}</dt>
                    <dd>{generator.generatorCount.toLocaleString()}</dd>
                    <dt>{windtrap ? "Filters Queued" : "Fuel Queued"}</dt>
                    <dd>{generator.fuelCells.toLocaleString()} {generator.fuelName}{generator.fuelCells === 1 || UNCOUNTED_FUEL_TYPES.has(generator.type) ? "" : "s"}</dd>
                    {!hasNoQueuedFuel(generator.unstockedCount, generator.generatorCount) ? (
                      <>
                        <dt>Lowest Queued <br />Reserve</dt>
                        <dd>{formatRuntime(Number(generator.runtimeSeconds) || 0)}</dd>
                      </>
                    ) : null}
                    {generator.unstockedCount ? (
                      <>
                        <dt>{windtrap ? "No Queued Filters" : "No Queued Fuel"}</dt>
                        <dd>{generator.unstockedCount.toLocaleString()} of {generator.generatorCount.toLocaleString()}</dd>
                      </>
                    ) : null}
                  </dl>
                </div>
                );
              })}
              </div>
            </div>
          );
          };

          const autoRefillWaterEntry = autoRefillWaterBases.get(id);
          const savingAutoRefillWater = savingAutoRefillWaterId === id;
          const lastCheckedWater = autoRefillWaterEntry?.lastCheckedAt ? formatAgo(autoRefillWaterEntry.lastCheckedAt) : "";
          const autoRefillWaterTooltip = `Checked every ${autoRefillWaterIntervalHours}h. Queues a refill when any water container drops below ${autoRefillWaterThreshold}%. Blood is never touched.`
            + (autoRefillWaterEntry && lastCheckedWater ? ` Last checked ${lastCheckedWater}${autoRefillWaterEntry.lastLowestPercent === null ? "" : ` — lowest ${autoRefillWaterEntry.lastLowestPercent}%`}.` : "")
            + (autoRefillWaterEntry && !lastCheckedWater ? " Not checked yet." : "")
            + (autoRefillWaterUnavailable ? " Last known state — the latest read failed." : "");

          // Power and Water always render (Water needs no capability the way
          // Permissions does -- see baseWater's "no capability gate" note in
          // the plan); Permissions only when the schema supports it. The tab
          // strip itself now renders via renderExpandedSticky above, in its
          // own sticky <tr> -- this is the tabpanel content only.
          return (
            <div className="bases-expanded-tabs" onClick={(event) => event.stopPropagation()}>
              {expandedTab === "power"
                ? <div role="tabpanel" id={`bases-panel-power-${id}`} aria-labelledby={`bases-tab-power-${id}`}>{renderPower()}</div>
                : expandedTab === "water"
                ? <div role="tabpanel" id={`bases-panel-water-${id}`} aria-labelledby={`bases-tab-water-${id}`}>
                    <BaseWaterTab
                      baseId={id}
                      refreshToken={waterRefreshToken}
                      onCargoChange={() => { void refreshPendingWaterRefills(); }}
                      autoRefill={{
                        supported: canQueueWater,
                        unavailable: autoRefillWaterUnrecoverable,
                        enabled: Boolean(autoRefillWaterEntry),
                        saving: savingAutoRefillWater,
                        stalledAt: autoRefillWaterEntry?.stalledAt || "",
                        consecutiveQueues: autoRefillWaterEntry?.consecutiveQueues || 0,
                        canToggle: canRefillWater,
                        tooltip: autoRefillWaterTooltip,
                        onToggle: (enabled) => { void handleToggleAutoRefillWater(base, enabled); },
                        onRetry: () => { void refreshAutoRefillWater(); }
                      }}
                    />
                  </div>
                : expandedTab === "inventory"
                ? <div role="tabpanel" id={`bases-panel-inventory-${id}`} aria-labelledby={`bases-tab-inventory-${id}`}>
                    <BaseInventoryTab
                      baseId={id}
                      baseName={String(base.name || `base ${id}`)}
                      confirmAction={confirmAction}
                      onError={onError}
                    />
                  </div>
                : expandedTab === "land-claim"
                ? <div role="tabpanel" id={`bases-panel-land-claim-${id}`} aria-labelledby={`bases-tab-land-claim-${id}`}>
                    <BaseLandClaimTab
                      baseId={id}
                      baseName={String(base.name || `base ${id}`)}
                      confirmAction={confirmAction}
                      onError={onError}
                    />
                  </div>
                : expandedTab === "permissions"
                ? <div role="tabpanel" id={`bases-panel-permissions-${id}`} aria-labelledby={`bases-tab-permissions-${id}`}>
                    <BasePermissionsTab
                      baseId={id}
                      baseName={String(base.name || `base ${id}`)}
                      confirmAction={confirmAction}
                      // Owner and Shared With are rendered from the list
                      // response, so a saved roster has to refetch or the row
                      // above keeps showing the pre-edit names.
                      onSaved={() => {
                        basesCache = null;
                        void load({ q: submittedQ, page, pageSize, sortColumn, sortDirection }, { silent: true });
                      }}
                    />
                  </div>
                : <div role="tabpanel" id={`bases-panel-child-access-${id}`} aria-labelledby={`bases-tab-child-access-${id}`}>
                    <BaseChildPermissionsTab
                      baseId={id}
                      baseName={String(base.name || `base ${id}`)}
                      queueSupported={canQueueChildAccess}
                      confirmAction={confirmAction}
                      onError={onError}
                    />
                  </div>}
            </div>
          );
        };

  const stalledBanner = !playerId && stalledCombinedCount > 0 && <div className="bases-stalled-banner" role="alert">
        <p className="bases-stalled-banner-title">
          {stalledCombinedCount.toLocaleString()} base{stalledCombinedCount === 1 ? " has" : "s have"} stalled auto-refill
          {stalledFuelCount > 0 && <span className="bases-queue-badge bases-queue-badge-fuel">
            <Fuel size={13} aria-hidden="true" />{stalledFuelCount.toLocaleString()} fuel
          </span>}
          {stalledWaterCount > 0 && <span className="bases-queue-badge bases-queue-badge-water">
            <Droplet size={13} aria-hidden="true" />{stalledWaterCount.toLocaleString()} water
          </span>}
        </p>
        <p className="action-help-note">
          Auto-refill queued 3 refills without raising the {stalledFuelCount > 0 && stalledWaterCount > 0 ? "fuel or water" : stalledFuelCount > 0 ? "fuel" : "water"} on {stalledCombinedCount === 1 ? "this base" : "these bases"}. Refill manually to find out why, or turn auto-refill off and back on to resume trying.
        </p>
      </div>;
  const queueBanner = !playerId && combinedQueueTotal > 0 && <div className="bases-pending-refills">
        {/* Per-resource counts rather than two bare icons over a combined
            total: "2 refills queued" beside a fuel and a water icon does not
            say which is which, and the split is what decides whether you go
            looking at generators or at water containers. Same badge vocabulary
            as the stalled banner above and the per-map rows below. */}
        <p className="bases-pending-refills-title">
          {/* Explicit spaces around the badges: they are inline elements, so
              without them the text content reads "Refills queued2 fuel1 water"
              to a screen reader and to anyone copying it. */}
          {combinedQueueHeading} queued
          {" "}<QueueBadges counts={combinedQueueCounts} />
        </p>
        <p className="action-help-note">
          {/* No battlegroup-level advice here: this banner only offers the
              per-map restart buttons below, so pointing at a control that
              lives on another page is noise. Server Control's note still
              covers the battlegroup case, next to the button that does it. */}
          Each one is written when its map next restarts.
        </p>
        <ul className="bases-pending-refills-list">
          {combinedQueueTargets.map((group) => {
            const target = queueRestartTarget(group.partitionMap, group.partitionId, group.dimensionIndex);
            const key = `${group.map}|${group.partitionId}`;
            return <li key={key}>
              <span>
                {group.map}
                {group.partitionMap && group.partitionMap !== group.map ? ` (${group.partitionMap})` : ""}
                {group.partitionId ? ` · partition ${group.partitionId}` : ""}
              </span>
              <QueueBadges labels={false} counts={{
                fuel: group.fuelCount, water: group.waterCount,
                deletes: group.deleteCount, vehicleDeletes: 0, permissions: group.permissionCount
              }} />
              {target.kind === "none"
                ? <span className="muted">Restart this map from the Maps tab</span>
                : restartingTargets.includes(key)
                  ? <span className="bases-restarting-pill">
                      <span className="spinner" aria-hidden="true" />
                      <span className="loading-dots" role="status">Restarting</span>
                    </span>
                  : <button onClick={() => void handleRestartForCombinedQueue(group)}>{target.label}</button>}
            </li>;
          })}
        </ul>
        {combinedStaleCount > 0 && <p className="bases-pending-refills-stale" role="status">
          {combinedStaleCount.toLocaleString()} queued over 24h — {combinedStaleCount === 1 ? "its map has" : "their maps have"} not been down since. {combinedStaleHasRestartButton ? "Restart above to apply." : "Restart from the Maps tab to apply."}
        </p>}
      </div>;
  const refillNotice = refillResult && <p
        className={`inline-task-result bases-refill-status${refillStatus ? ` result-${refillStatus}` : ""}`}
        role={refillStatus === "fail" ? "alert" : "status"}
      >
        {refillStatus === "running" && <span className="spinner" aria-hidden="true" />}
        <strong className={refillStatus === "running" ? "loading-dots" : ""}>{refillResult}</strong>
      </p>;

  if (!playerId) {
    openedBase.current = rows.find((row) => String(row.base_id) === expandedBaseId) ?? (String(openedBase.current?.base_id) === expandedBaseId ? openedBase.current : null);
    const opened = openedBase.current;
    const levels = new Map((supplies || []).map((entry) => [String(entry.baseId), entry]));
    const lowOf = (entry: BaseSupply): NeedyBase => {
      const id = String(entry.baseId), gone = queuedDeleteBaseIds.has(id);
      return { ...entry, fuelLow: !gone && entry.power !== null && entry.power < LOW_SUPPLY_PERCENT && !queuedBaseIds.has(id), waterLow: !gone && entry.water !== null && entry.water < LOW_SUPPLY_PERCENT && !queuedWaterBaseIds.has(id) };
    };
    const needy = (supplies || []).map(lowOf).filter((entry) => entry.fuelLow || entry.waterLow);
    const manual = (supplies || []).filter((entry) => !autoRefillBases.has(String(entry.baseId)) && !autoRefillWaterBases.has(String(entry.baseId))).length;
    const nameOf = (base: BaseRow) => String(base.name || `base ${base.base_id}`);
    const changeNeed = (next: BaseNeed) => { if (next === need) return; setPage(0); setNeed(next); };
    const show = (id: string, origin: HTMLElement | null, tab: PageTab = "overview") => { setExpandOrigin(origin); setPageTab(tab); setExpandedBaseId(id); };
    const powerNote = (level?: BaseSupply) => level?.hours == null ? "" : reserveText(level.hours).short;
    const chips = (base: BaseRow) => {
      const id = String(base.base_id), pieces = queuedChildAccessBaseIds.get(id);
      return [
        queuedDeleteBaseIds.has(id) && <span key="delete" className="sp-badge bad" title="Delete queued — applies when this map next restarts or stops"><Clock size={13} aria-hidden="true" />Delete Queued</span>,
        (queuedBaseIds.has(id) || queuedWaterBaseIds.has(id)) && <span key="refill" className="sp-badge info" title="Refill queued — applies when this map next restarts or stops"><Clock size={13} aria-hidden="true" />Refill Queued</span>,
        pieces && <span key="access" className="sp-badge info" title={`${pieces} permission change(s) queued — applies when this map next restarts or stops`}><Clock size={13} aria-hidden="true" />Permissions Queued</span>,
        (stalledFuelBaseIds.has(id) || stalledWaterBaseIds.has(id)) && <span key="stalled" className="sp-badge warn" title="Automatic refill paused after refills that did not raise the level">Refill Stalled</span>
      ].filter((chip) => Boolean(chip));
    };
    // What a refill of this base can write at all.
    const refillOf = (base: BaseRow) => {
      const id = String(base.base_id), level = levels.get(id), free = !queuedDeleteBaseIds.has(id);
      return { baseId: Number(id), name: String(base.name || ""), fuel: free && canRefill && base.generatorDataAvailable && refillDeviceCount(base) > 0 && !queuedBaseIds.has(id), water: free && canRefillWater && level?.water !== null && !queuedWaterBaseIds.has(id) };
    };

    const overviewPane = (base: BaseRow) => {
      const id = String(base.base_id), level = levels.get(id), fuelQueued = queuedBaseIds.has(id), waterQueued = queuedWaterBaseIds.has(id), refill = refillOf(base), deletePending = queuedDeleteBaseIds.has(id), pieces = queuedChildAccessBaseIds.get(id);
      const reserve = level?.hours == null ? "" : `${reserveText(level.hours).value} ${reserveText(level.hours).unit} left`;
      return <>
        <div className="sp-cols sp-bases-pane">
          <section className="sp-stack"><h3>Supplies</h3>
            <SupplyGauge kind="power" percent={level?.power} note={reserve} queued={fuelQueued} />
            <SupplyGauge kind="water" percent={level?.water} note="Cisterns and tanks" queued={waterQueued} />
            <div className="sp-flex">
              {fuelQueued || waterQueued ? <button type="button" className="sp-btn" disabled={cancelingId === id || cancelingWaterId === id} onClick={() => { if (fuelQueued) void handleCancelQueuedRefill(base); if (waterQueued) void handleCancelQueuedWaterRefill(base); }}><X size={16} aria-hidden="true" />Cancel Queued Refill</button>
                : <button type="button" className="sp-btn primary" disabled={(!refill.fuel && !refill.water) || refillingMany.has(Number(id))} title={deletePending ? "Blocked while a delete is queued for this base" : !refill.fuel && !refill.water ? "Nothing at this base can be refilled" : undefined} onClick={() => void refillMany([refill])}><Zap size={16} aria-hidden="true" />{refill.fuel && !refill.water ? "Refill Power" : refill.water && !refill.fuel ? "Refill Water" : "Refill Power and Water"}</button>}
              <MenuButton text="More Base Actions" label="More Base Actions" items={[
                { label: "Download Base", icon: Download, run: () => setDownloadTarget({ id, name: String(base.name || ""), ownerName: String(base.owner_name || "") }) },
                pieces ? { label: "Discard Queued Permission Changes", icon: KeyRound, disabled: cancelingChildAccessId === id, run: () => void handleCancelQueuedChildAccess(base) } : null
              ]} />
            </div>
            {base.generatorUnstockedCount > 0 && <p className="sp-small sp-bad">{base.generatorUnstockedCount} of {base.generatorCount} generators have no queued fuel.</p>}
          </section>
          <Facts items={[["Owner", base.owner_name], ["Map", renderBaseCell(base, "map", instanceNames)], ["Type", base.base_type], ["Building Pieces", Number(base.piece_count).toLocaleString()], ["Placeables", Number(base.placeable_count).toLocaleString()], ["Shared With", base.shared_with?.length ? renderBaseCell(base, "shared_with", instanceNames) : null], ["Coordinates", base.coordinates], ["Base ID", id]]} />
        </div>
        {canDeleteBase && (deletePending
          ? <DangerZone title="Delete Queued" note="The base disappears with the next restart of its map."><PulseButton ask="Keep Base?" aria-label="Cancel Queued Delete" disabled={cancelingDeleteId === id} onConfirm={() => void handleCancelQueuedDelete(base)}>Keep Base</PulseButton></DangerZone>
          : <DangerZone title="Delete Base" note={`Removes all ${Number(base.piece_count).toLocaleString()} pieces and everything stored inside.`}><button type="button" className="sp-btn danger" disabled={deletingId === id} onClick={() => void handleDeleteBase(base)}><Trash2 size={16} aria-hidden="true" />Delete Base</button></DangerZone>)}
      </>;
    };

    const supplyPane = (base: BaseRow) => {
      const id = String(base.base_id), entry = autoRefillBases.get(id), waterEntry = autoRefillWaterBases.get(id), generators = base.generators ?? [], refill = refillOf(base);
      const checked = (row?: { lastCheckedAt: string; lastLowestPercent: number | null }) => row?.lastCheckedAt ? ` Last checked ${formatAgo(row.lastCheckedAt)}${row.lastLowestPercent === null ? "" : `, lowest ${row.lastLowestPercent}%`}.` : row ? " Not checked yet." : "";
      return <div className="sp-cols sp-bases-pane">
        <section>
          <div className="sp-flex between"><h3>Generators</h3><button type="button" className="sp-btn sm" disabled={!refill.fuel || refillingId === id} onClick={() => void handleRefillGenerators(base)}><Fuel size={15} aria-hidden="true" />{queuedBaseIds.has(id) ? "Refill Queued" : "Refill Fuel"}</button></div>
          {base.generatorUptimeMultiplier > 1 && <p className="sp-badge info sp-bases-event" role="status">{base.generatorUptimeMultiplier}× Uptime Event, Ends {formatEventThroughDate(base.generatorUptimeEventEndsAt)}</p>}
          {!base.generatorDataAvailable ? <p className="muted">Generator data is currently unavailable.</p> : !generators.length ? <p className="muted">No generators or windtraps built at this base.</p>
            : <div className="sp-bases-gens">{generators.map((generator, index) => {
              const full = Number(generator.fuelCapacity) || 0, share = full ? generator.fuelCells / full * 100 : null, empty = Number(generator.unstockedCount) || 0;
              return <div className="sp-bases-gen" key={`${generator.type}-${index}`}><span>{generator.name}{generator.generatorCount > 1 && <small> × {generator.generatorCount.toLocaleString()}</small>}</span>
                <span className="muted sp-small sp-num" title={QUEUED_RESERVE_EXPLANATION}>{hasNoQueuedFuel(empty, generator.generatorCount) ? isWindtrapType(generator.type) ? "No Queued Filters" : "No Queued Fuel" : `${formatRuntime(Number(generator.runtimeSeconds) || 0)} left`}</span>
                {share !== null && <Meter label={generator.name} value={share} tone={share < 25 ? "bad" : ""} />}
                <small>{generator.fuelCells.toLocaleString()}{full ? ` of ${full.toLocaleString()}` : ""} {generator.fuelName}{(full || generator.fuelCells) === 1 || UNCOUNTED_FUEL_TYPES.has(generator.type) ? "" : "s"}{empty > 0 && empty < generator.generatorCount ? `, ${empty} of ${generator.generatorCount} empty` : ""}</small></div>;
            })}</div>}
          {canQueue && (autoRefillUnrecoverable ? <p className="sp-small muted" role="status">Auto-refill state could not be read. <button type="button" className="sp-btn sm" onClick={() => void refreshAutoRefill()}>Retry</button></p>
            : <Setting id={`bases-fuel-${id}`} title="Automatic Refill" note={`Below ${autoRefillThreshold}%, windtraps below ${autoRefillWindtrapThreshold}%.${checked(entry)}`} checked={Boolean(entry)} disabled={savingAutoRefillId === id || !canRefill} onChange={(enabled) => void handleToggleAutoRefill(base, enabled)} />)}
          {entry?.stalledAt && <p className="sp-note bad" role="alert">Paused after {entry.consecutiveQueues} refills that did not raise this base's fuel or filters. Refill manually to check why, or turn auto-refill off and on to resume.</p>}
        </section>
        <BaseWaterTab page baseId={id} refreshToken={waterRefreshToken} onCargoChange={() => { void refreshPendingWaterRefills(); }}
          refill={<button type="button" className="sp-btn sm" disabled={!refill.water || refillingWaterId === id} onClick={() => void handleRefillWater(base)}><Droplet size={15} aria-hidden="true" />{queuedWaterBaseIds.has(id) ? "Refill Queued" : "Refill Water"}</button>}
          autoRefill={{
            supported: canQueueWater, unavailable: autoRefillWaterUnrecoverable, enabled: Boolean(waterEntry), saving: savingAutoRefillWaterId === id, stalledAt: waterEntry?.stalledAt || "", consecutiveQueues: waterEntry?.consecutiveQueues || 0, canToggle: canRefillWater,
            tooltip: `Below ${autoRefillWaterThreshold}%.${checked(waterEntry)}`,
            onToggle: (enabled) => { void handleToggleAutoRefillWater(base, enabled); }, onRetry: () => { void refreshAutoRefillWater(); }
          }} />
      </div>;
    };

    const pane = (base: BaseRow) => {
      const id = String(base.base_id), name = nameOf(base);
      if (pageTab === "inventory") return <BaseInventoryTab key={id} board baseId={id} baseName={name} confirmAction={confirmAction} onError={onError} />;
      if (pageTab === "land") return <BaseLandClaimTab page baseId={id} baseName={name} confirmAction={confirmAction} onError={onError} />;
      if (pageTab === "supply") return supplyPane(base);
      if (pageTab === "access" && (canEditPermissions || canEditChildAccess)) return <div className="sp-cols sp-bases-pane sp-bases-access">
        {canEditPermissions && <section className="sp-stack-s"><h3>Players</h3><BasePermissionsTab baseId={id} baseName={name} confirmAction={confirmAction}
          // Owner and Shared With come from the list response, so a saved roster has to refetch.
          onSaved={() => { basesCache = null; void load({ q: submittedQ, page, pageSize, sortColumn, sortDirection }, { silent: true }); }} /></section>}
        {canEditChildAccess && <section className="sp-stack-s"><h3>Who Can Use What</h3><BaseChildPermissionsTab page baseId={id} baseName={name} queueSupported={canQueueChildAccess} confirmAction={confirmAction} onError={onError} /></section>}
      </div>;
      return overviewPane(base);
    };
    const tabs = [{ id: "overview" as const, label: "Overview" }, { id: "inventory" as const, label: "Inventory" }, ...(canEditPermissions || canEditChildAccess ? [{ id: "access" as const, label: "Permissions" }] : []), { id: "supply" as const, label: "Power and Water" }, { id: "land" as const, label: "Land Claim" }];
    const total = supplies ? supplies.length : totalBases;
    const autoState = (kind: "fuel" | "water") => ({
      supported: kind === "fuel" ? canQueue : canQueueWater, unknown: kind === "fuel" ? autoRefillUnrecoverable : autoRefillWaterUnrecoverable,
      enrolled: kind === "fuel" ? autoRefillBases.size : autoRefillWaterBases.size, total: supplies ? supplies.length : 0,
      percent: kind === "fuel" ? autoRefillThreshold : autoRefillWaterThreshold, hours: kind === "fuel" ? autoRefillIntervalHours : autoRefillWaterIntervalHours, saving: savingAll === kind
    });
    const identity = (base: BaseRow) => <div className="sp-cell"><img className="sp-picture" src="/images/maps/Base.webp" alt="" loading="lazy" /><div><strong data-no-translate>{base.name || `Base ${base.base_id}`}</strong><small>{[base.owner_name || "No Owner", base.base_type].filter(Boolean).join(", ")}</small></div></div>;

    return <>
      {pageHead}
      {!opened && refillNotice}
      <div className="sp-cols sp-bases-top">
        <NeedyBasesCard needy={needy} known={supplies !== false} queued={combinedQueueTotal > 0} busyIds={refillingMany}
          canRefill={(base) => (base.fuelLow && canRefill) || (base.waterLow && canRefillWater)}
          onRefill={(bases) => refillMany(bases.map((base) => ({ baseId: base.baseId, name: base.name, fuel: base.fuelLow && canRefill, water: base.waterLow && canRefillWater })))}
          onShowAll={() => { changeNeed("low"); document.getElementById("bases-list")?.scrollIntoView?.({ behavior: "smooth" }); }} />
        <AutoRefillCard fuel={autoState("fuel")} water={autoState("water")} onToggleAll={(kind, enabled) => void toggleAutoRefillForAll(kind, enabled)}
          onSaved={() => { void refreshAutoRefill(); void refreshAutoRefillWater(); }} onError={onError} onOpenSettings={() => setAutoRefillSettingsOpen(true)} onRetry={() => { void refreshAutoRefill(); void refreshAutoRefillWater(); }} />
      </div>
      {stalledBanner}
      {queueBanner}
      <section className="sp-card flush" id="bases-list">
        <div className="sp-card-head"><h2>All Bases</h2><div className="sp-push sp-flex">
          <Segments label="Filter Bases" value={need || "all"} onChange={(next) => changeNeed(next === "all" ? "" : next)} items={[{ id: "all", label: "All", count: total }, { id: "low", label: "Needs Refill", count: supplies ? needy.length : undefined }, { id: "manual", label: "No Auto Refill", count: supplies ? manual : undefined }]} />
          <SearchExpand label="Search Bases or Owners" width={260} value={q}
            onChange={(value) => { setQ(value); if (!value) handleClearSearch(); }}
            onKeyDown={(event) => { if (event.key === "Enter") submitSearch(); }} />
          {q !== submittedQ && <button type="button" className="sp-btn" onClick={submitSearch}>Search</button>}
        </div></div>
        {rows.length ? <div className="sp-rows">{rows.map((base) => {
          const id = String(base.base_id), level = levels.get(id), state = chips(base);
          return <div className={`sp-row sp-bases-row ${queuedDeleteBaseIds.has(id) ? "gone" : ""}`} key={id} data-base-id={id} {...openable((origin) => show(id, origin), `Open ${nameOf(base)}`)}
            onContextMenu={(event) => { const origin = event.currentTarget, refill = refillOf(base); context.open([
              { label: "Open", icon: Building2, run: () => show(id, origin) }, { label: "Inventory", icon: Boxes, run: () => show(id, origin, "inventory") }, ...(canEditPermissions || canEditChildAccess ? [{ label: "Permissions", icon: KeyRound, run: () => show(id, origin, "access") }] : []), "-",
              { label: "Refill Power and Water", icon: Zap, disabled: !refill.fuel && !refill.water, run: () => void refillMany([refill]) }
            ])(event); }}>
            {identity(base)}
            <div className="hide-s"><SupplyGauge kind="power" percent={level?.power} note={powerNote(level)} queued={queuedBaseIds.has(id)} /></div>
            <div className="hide-s"><SupplyGauge kind="water" percent={level?.water} queued={queuedWaterBaseIds.has(id)} /></div>
            <span className="hide-s right muted sp-small sp-num">{Number(base.piece_count).toLocaleString()} pieces</span>
            <div className="right sp-bases-state">{state[0] || <span className={`sp-bases-phone sp-small sp-num ${level?.power != null && level.power < LOW_SUPPLY_PERCENT ? "sp-bad" : "muted"}`}>{powerNote(level)}</span>}<ChevronRight size={18} aria-hidden="true" /></div>
          </div>;
        })}</div> : <Empty icon={Building2} title={submittedQ || need ? "No Matching Bases" : "No Bases Yet"}>{submittedQ ? "Try an owner, a base name or an ID." : need === "low" ? "Every base is supplied." : need === "manual" ? "Every base has an automatic refill." : "Bases appear here once players build them."}</Empty>}
        {totalPages > 1 && <div className="sp-flex between sp-bases-pages">
          <span className="muted sp-small">Showing {rangeStart}-{rangeEnd} of {totalCount} rows.</span>
          <div className="sp-flex">
            <button type="button" className="sp-btn sm" disabled={!hasPreviousPage} onClick={() => setPage(0)}>First</button>
            <button type="button" className="sp-btn sm" disabled={!hasPreviousPage} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="muted sp-small">Page {page + 1} of {totalPages}</span>
            <button type="button" className="sp-btn sm" disabled={!hasNextPage} onClick={() => setPage(page + 1)}>Next</button>
            <button type="button" className="sp-btn sm" disabled={!hasNextPage} onClick={() => setPage(totalPages - 1)}>Last</button>
          </div>
        </div>}
      </section>
      {context.element}
      {opened && <Expand inline origin={expandOrigin?.isConnected ? expandOrigin : null} label={nameOf(opened)} width={940} height={600} className="sp-bases-open" onClose={() => setExpandedBaseId(null)} header={identity(opened)}>
        {chips(opened).length > 0 && <div className="sp-flex">{chips(opened)}</div>}
        {refillNotice}
        <Segments label="Base Details" idPrefix={`bases-tab-${opened.base_id}`} panelId={`bases-panel-${opened.base_id}`} value={tabs.some((tab) => tab.id === pageTab) ? pageTab : "overview"} onChange={setPageTab} items={tabs} />
        <div className="sp-stack" role="tabpanel" id={`bases-panel-${opened.base_id}`} aria-labelledby={`bases-tab-${opened.base_id}-${pageTab}`}>{pane(opened)}</div>
      </Expand>}
      {autoRefillSettingsOpen && <AutoRefillSettingsOverlay
        onClose={() => setAutoRefillSettingsOpen(false)}
        // The card shows these values, so it reads stale until both are refetched.
        onSaved={() => { void refreshAutoRefill(); void refreshAutoRefillWater(); }}
        onError={onError}
      />}
      {downloadTarget && <DownloadBaseDialog base={downloadTarget} onClose={() => setDownloadTarget(null)} />}
    </>;
  }

  return (
    <section className={panelClassName}>
      <div className="panel-title">
        <div>
          <PanelHeading className={embedded ? "sr-only" : undefined}>Bases</PanelHeading>
          {playerId && <p className="playerAdmin_note">{describePlayerAccess("Bases", playerName, access)} Expand a row to use the same tools available on the main Bases page.</p>}
        </div>
        <div className={playerId ? "action-row players-filter-row" : "action-row"}>
          {playerId && <PlayerAccessSelect value={access} onChange={changeAccess} selectRef={accessSelectRef} />}
          <button onClick={() => void load({ q: submittedQ, page, pageSize, sortColumn, sortDirection })}>Refresh</button>
        </div>
      </div>
      {playerId
        ? <div className="player-vehicles-summary player-bases-summary" aria-label="Player base totals">
            {access === "all"
              ? <>
                  <span><strong>{totalBases.toLocaleString()}</strong> Total</span>
                  <span><strong>{totalOwned.toLocaleString()}</strong> Owned</span>
                  <span><strong>{totalShared.toLocaleString()}</strong> Shared</span>
                </>
              : <span><strong>{totalBases.toLocaleString()}</strong> {accessCountLabel(access)}</span>}
            <span><strong>{totalPieces.toLocaleString()}</strong> Building Pieces</span>
            <span><strong>{totalPlaceables.toLocaleString()}</strong> Placeables</span>
          </div>
        : <p className="action-help-note">Total Bases: {totalBases.toLocaleString()} · Total Building Pieces: {totalPieces.toLocaleString()} · Total Placeables: {totalPlaceables.toLocaleString()}</p>}
      {playerId && totalCount > rows.length && <p className="playerAdmin_note danger">This player has more bases than can be listed here; some bases may be missing.</p>}
      {stalledBanner}
      {queueBanner}
      {refillNotice}
      <DataTable
        rows={rows}
        columns={["base_id", "name", "base_type", "owner_name", "shared_with", "map", "generators", "piece_count", "placeable_count", "coordinates"]}
        columnLabels={{
          base_id: "ID",
          name: "Base Name",
          base_type: "Base Type",
          owner_name: "Owner",
          shared_with: "Shared With",
          map: "Map",
          generators: "Generators",
          piece_count: "Building Pieces",
          placeable_count: "Placeables",
          coordinates: "Coordinates"
        }}
        tableClassName="bases-table"
        wrapClassName="bases-table-wrap"
        headerTitles
        actionClassName="actions-column bases-actions-column"
        renderCell={(row, column) => renderBaseCell(row, column, instanceNames)}
        action={rowActions}
        secondaryActionPosition="start"
        secondaryActionLabel=""
        secondaryActionClassName="bases-expand-column"
        secondaryAction={(row) => {
          const base = row as BaseRow;
          const id = String(base.base_id);
          const isExpanded = expandedBaseId === id;
          // The chevron always renders now: every base can always be expanded
          // into at least the Water tab (fetched on demand, not gated on
          // per-row data the way generators are), so there is no longer a case
          // with nothing to expand into, and no need to pick a granular label.
          const label = `${isExpanded ? "Collapse" : "Show"} details for ${base.name || `base ${id}`}`;
          return <button
            className="bases-expand-button"
            title={label}
            aria-label={label}
            aria-expanded={isExpanded}
            onClick={(event) => { event.stopPropagation(); toggleExpanded(id); }}
          >{isExpanded ? <ChevronUp size={14} className="bases-expand-chevron" /> : <ChevronDown size={14} className="bases-expand-chevron" />}</button>;
        }}
        sortColumn={sortColumn}
        sortDirection={sortDirection}
        onSort={handleSort}
        nonSortableColumns={["generators"]}
        rowKey={(row) => String(row.base_id)}
        onRowClick={(row) => toggleExpanded(String(row.base_id))}
        isRowExpanded={(row) => expandedBaseId === String(row.base_id)}
        // Its own <tr>, sticky beneath the expanded row above (see that CSS
        // rule's comment): position: sticky on an element nested inside a
        // <td> does not reliably hold once scrolled past, only on a <tr>
        // itself -- verified live. Everything the tab strip needs
        // (expandedTab, setExpandedTab, the capability flags) is already in
        // this component's scope, same as renderExpandedRow below.
        renderExpandedSticky={detailTabs}
        renderExpandedRow={detailPanels}
        emptyMessage={playerId
          ? `${playerName || "This player"} has no ${accessEmptyAdjective(access)}bases.${access === "all" ? "" : " Try another Permission level."}`
          : "No bases have been found yet."}
      />
      {downloadTarget && <DownloadBaseDialog base={downloadTarget} onClose={() => setDownloadTarget(null)} />}
    </section>
  );
}
