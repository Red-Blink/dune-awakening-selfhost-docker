import { errorText } from "../../lib/display";
import { useCallback, useEffect, useRef, useState } from "react";
import { vehiclesApi, type VehicleRow, type VehicleServiceCounts, type VehicleStatusFilter } from "../../api/vehicles";
import type { SortDirection } from "../../components/common/DataTable";
import { usePendingVehicleDeletes } from "../../lib/usePendingRefills";
import { ArrowUpDown, RefreshCw } from "lucide-react";
import { Actions, Empty, MenuButton, PageHead, RunButton, SearchExpand, Segments, Skeleton } from "../../spatial";
import { VehicleGarage } from "./VehicleGarage";
import "./spatial.css";
type VehiclesPanelProps = {
  onError: (text: string) => void;
  // The permissions transfer-to-custodian confirmation reuses App.tsx's
  // confirmDialog, the same way BasesPanel does. formatMutationResult is
  // accepted for prop parity with the other panels but unused here.
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;
  formatMutationResult: (result: unknown) => string;
  focusRequest?: { vehicleId: string; nonce: number };
};

const VEHICLES_AUTO_REFRESH_MS = 15 * 60_000; // 15 minutes — listVehicles is expensive
const VEHICLES_PAGE_SIZES = [25, 50, 100, 200] as const;
const VEHICLES_DEFAULT_PAGE_SIZE = 50;
const VEHICLES_DEFAULT_STATUS: VehicleStatusFilter = "all";
const VEHICLES_DEFAULT_SORT = "service";
// The pills; the lifecycle buckets behind them are under More.
const VEHICLES_PILLS = [
  { id: "all", label: "All" },
  { id: "low_fuel", label: "Low Fuel" },
  { id: "worn", label: "Worn" },
  { id: "stored", label: "Stored" }
] as const;
const VEHICLES_MORE_FILTERS: { id: VehicleStatusFilter; label: string; note: string }[] = [
  { id: "owned", label: "Owned", note: "Has an owner or is in transit, and is not stored" },
  { id: "unowned", label: "Unowned", note: "No owner, not in transit and not stored" },
  { id: "recovery", label: "Stored for Recovery", note: "The owner can recover it in the game" },
  { id: "backup", label: "Vehicle Backup", note: "Put away with the vehicle backup tool" }
];

// The columns the list endpoint can sort by.
const VEHICLES_SORTS = [
  { column: "service", label: "Needs Service First" },
  { column: "name", label: "Name" },
  { column: "owner", label: "Owner" },
  { column: "type", label: "Type" },
  { column: "condition_percent", label: "Condition" },
  { column: "fuel_percent", label: "Fuel" }
];

type VehiclesViewParams = { q: string; status: VehicleStatusFilter; page: number; pageSize: number; sortColumn: string; sortDirection: SortDirection };

type VehiclesCache = VehiclesViewParams & {
  rows: VehicleRow[];
  totalCount: number;
  totalVehicles: number;
  counts: VehicleServiceCounts | null;
  supported: boolean;
  canEditPermissions: boolean;
  canDeleteVehicle: boolean;
  canQueueDeleteVehicle: boolean;
  storageSupported: boolean;
  canDeleteStoredVehicle: boolean;
  reason: string;
  lastFetchedAt: number;
};

let vehiclesCache: VehiclesCache | null = null;

// The cache outlives a mount, so tests clear it to stay order-independent.
export function _resetVehiclesCacheForTests() {
  vehiclesCache = null;
  handledFocusNonce = undefined;
}

// The last deep link applied. App.tsx never clears focusRequest and this panel
// remounts on every tab switch, so without this each return re-applied it.
let handledFocusNonce: number | undefined;

function sameView(cache: VehiclesCache | null, view: VehiclesViewParams) {
  return !!cache && cache.q === view.q && cache.status === view.status && cache.page === view.page && cache.pageSize === view.pageSize
    && cache.sortColumn === view.sortColumn && cache.sortDirection === view.sortDirection;
}

// Calendar days, not 24-hour periods. The game's restore time limit is not in
// the database, so this can say how long ago, never "expired".
function formatStoredAt(value: string | null | undefined, now = Date.now()) {
  const stored = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(stored)) return "Unknown";
  const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.max(0, Math.round((startOfDay(now) - startOfDay(stored)) / 86_400_000));
  const date = new Date(stored).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const ago = days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return `${date} (${ago})`;
}

// "Normal" is not shown.
const STORED_REASON_LABELS: Record<string, string> = {
  Migrated: "Migrated",
  RecoveredFromLostState: "Recovered from a lost state"
};

export function VehiclesPanel({ onError, confirmAction, focusRequest }: VehiclesPanelProps) {
  const [q, setQ] = useState(() => vehiclesCache?.q ?? "");
  const [submittedQ, setSubmittedQ] = useState(() => vehiclesCache?.q ?? "");
  const [status, setStatus] = useState<VehicleStatusFilter>(() => vehiclesCache?.status ?? VEHICLES_DEFAULT_STATUS);
  const [page, setPage] = useState(() => vehiclesCache?.page ?? 0);
  const [pageSize, setPageSize] = useState<number>(() => vehiclesCache?.pageSize ?? VEHICLES_DEFAULT_PAGE_SIZE);
  const [sortColumn, setSortColumn] = useState(() => vehiclesCache?.sortColumn ?? VEHICLES_DEFAULT_SORT);
  const [sortDirection, setSortDirection] = useState<SortDirection>(() => vehiclesCache?.sortDirection ?? "asc");
  const [rows, setRows] = useState<VehicleRow[]>(() => vehiclesCache?.rows ?? []);
  const [totalCount, setTotalCount] = useState(() => vehiclesCache?.totalCount ?? 0);
  const [totalVehicles, setTotalVehicles] = useState(() => vehiclesCache?.totalVehicles ?? 0);
  const [counts, setCounts] = useState<VehicleServiceCounts | null>(() => vehiclesCache?.counts ?? null);
  const [supported, setSupported] = useState(() => vehiclesCache?.supported ?? true);
  const [canEditPermissions, setCanEditPermissions] = useState(() => vehiclesCache?.canEditPermissions ?? false);
  const [canDeleteVehicle, setCanDeleteVehicle] = useState(() => vehiclesCache?.canDeleteVehicle ?? false);
  const [canQueueDeleteVehicle, setCanQueueDeleteVehicle] = useState(() => vehiclesCache?.canQueueDeleteVehicle ?? false);
  const [storageSupported, setStorageSupported] = useState(() => vehiclesCache?.storageSupported ?? false);
  const [canDeleteStoredVehicle, setCanDeleteStoredVehicle] = useState(() => vehiclesCache?.canDeleteStoredVehicle ?? false);
  const [reason, setReason] = useState(() => vehiclesCache?.reason ?? "");
  const [loading, setLoading] = useState(() => vehiclesCache === null);
  const [deletingId, setDeletingId] = useState("");
  const [cancelingDeleteId, setCancelingDeleteId] = useState("");
  const [deleteStatus, setDeleteStatus] = useState("");
  const [deleteStatusKind, setDeleteStatusKind] = useState<"" | "ok" | "fail">("");
  const { pending: pendingVehicleDeletes, refresh: refreshPendingVehicleDeletes } = usePendingVehicleDeletes(canQueueDeleteVehicle);
  const requestIdRef = useRef(0);
  const skipNextSearchReset = useRef(true);

  useEffect(() => {
    if (deleteStatusKind !== "ok") return undefined;
    const timer = window.setTimeout(() => { setDeleteStatus(""); setDeleteStatusKind(""); }, 10_400);
    return () => window.clearTimeout(timer);
  }, [deleteStatus, deleteStatusKind]);

  useEffect(() => {
    if (skipNextSearchReset.current) {
      skipNextSearchReset.current = false;
      return;
    }
    setPage(0);
  }, [submittedQ]);

  useEffect(() => {
    const id = String(focusRequest?.vehicleId || "").trim();
    if (!id || !/^\d+$/.test(id)) return;
    if (focusRequest?.nonce === handledFocusNonce) return;
    handledFocusNonce = focusRequest?.nonce;
    vehiclesCache = null;
    setQ(id);
    setSubmittedQ(id);
    // The deep-linked vehicle may be in any bucket.
    setStatus("all");
    setPage(0);
  }, [focusRequest?.nonce]);

  function submitSearch() {
    setSubmittedQ(q);
  }

  function handleClearSearch() {
    setQ("");
    setSubmittedQ("");
  }

  function changeStatus(nextStatus: VehicleStatusFilter) {
    setStatus(nextStatus);
    setPage(0);
  }

  function changeSort(column: string, direction: SortDirection) {
    setPage(0);
    setSortColumn(column);
    setSortDirection(direction);
  }

  function changePageSize(nextSize: number) {
    setPageSize(nextSize);
    setPage(0);
  }

  const load = useCallback(async (params: VehiclesViewParams, options: { silent?: boolean } = {}) => {
    const requestId = ++requestIdRef.current;
    if (!options.silent) onError("");
    try {
      const result = await vehiclesApi.list(params);
      if (requestIdRef.current !== requestId) return;
      const nextRows = result.rows || [];
      const nextSupported = result.capabilities?.vehicles !== false;
      const nextCanEditPermissions = result.capabilities?.vehiclePermissions === true;
      const nextCanDeleteVehicle = result.capabilities?.vehicleDelete === true;
      const nextCanQueueDeleteVehicle = result.capabilities?.vehicleDeleteQueue === true;
      const nextStorageSupported = result.capabilities?.vehicleStorage === true;
      const nextCanDeleteStoredVehicle = result.capabilities?.vehicleStoredDelete === true;
      setRows(nextRows);
      // A page past the end (its last row was just deleted) comes back empty.
      if (!nextRows.length && params.page > 0) {
        setPage(Math.max(0, Math.ceil((result.totalCount || 0) / params.pageSize) - 1));
      }
      setTotalCount(result.totalCount || 0);
      setTotalVehicles(result.totalVehicles || 0);
      // Absent while a lifecycle filter narrows the list: the last counts stay.
      if (result.serviceCounts) setCounts(result.serviceCounts);
      setSupported(nextSupported);
      setCanEditPermissions(nextCanEditPermissions);
      setCanDeleteVehicle(nextCanDeleteVehicle);
      setCanQueueDeleteVehicle(nextCanQueueDeleteVehicle);
      setStorageSupported(nextStorageSupported);
      setCanDeleteStoredVehicle(nextCanDeleteStoredVehicle);
      setReason(result.reason || "");
      vehiclesCache = {
        ...params,
        rows: nextRows,
        totalCount: result.totalCount || 0,
        totalVehicles: result.totalVehicles || 0,
        counts: result.serviceCounts || vehiclesCache?.counts || null,
        supported: nextSupported,
        canEditPermissions: nextCanEditPermissions,
        canDeleteVehicle: nextCanDeleteVehicle,
        canQueueDeleteVehicle: nextCanQueueDeleteVehicle,
        storageSupported: nextStorageSupported,
        canDeleteStoredVehicle: nextCanDeleteStoredVehicle,
        reason: result.reason || "",
        lastFetchedAt: Date.now()
      };
    } catch (error) {
      if (requestIdRef.current === requestId && !options.silent) onError(errorText(error));
    } finally {
      if (requestIdRef.current === requestId) setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    let cancelled = false;
    let timeoutId: number | undefined;
    const params = { q: submittedQ, status, page, pageSize, sortColumn, sortDirection };
    const cacheHit = sameView(vehiclesCache, params) ? vehiclesCache : null;

    if (cacheHit) {
      setRows(cacheHit.rows);
      setTotalCount(cacheHit.totalCount);
      setTotalVehicles(cacheHit.totalVehicles);
      if (cacheHit.counts) setCounts(cacheHit.counts);
      setSupported(cacheHit.supported);
      setCanEditPermissions(cacheHit.canEditPermissions);
      setCanDeleteVehicle(cacheHit.canDeleteVehicle);
      setCanQueueDeleteVehicle(cacheHit.canQueueDeleteVehicle);
      setStorageSupported(cacheHit.storageSupported);
      setCanDeleteStoredVehicle(cacheHit.canDeleteStoredVehicle);
      setReason(cacheHit.reason);
      setLoading(false);
    }

    const scheduleNext = () => {
      if (cancelled) return;
      window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(() => { void tick(); }, VEHICLES_AUTO_REFRESH_MS);
    };

    const tick = async () => {
      if (document.visibilityState !== "hidden") await load(params, { silent: true });
      scheduleNext();
    };

    void load(params, { silent: Boolean(cacheHit) }).then(scheduleNext);

    const onVisibilityChange = () => {
      const currentCache = sameView(vehiclesCache, params) ? vehiclesCache : null;
      if (document.visibilityState === "visible" && (!currentCache || Date.now() - currentCache.lastFetchedAt >= VEHICLES_AUTO_REFRESH_MS)) {
        void load(params, { silent: true }).then(scheduleNext);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [submittedQ, status, page, pageSize, sortColumn, sortDirection, load]);

  // A stored vehicle still belongs to a player, so its delete has its own
  // route and a dialog that names who loses it.
  async function handleDeleteStoredVehicle(vehicle: VehicleRow) {
    const id = String(vehicle.id);
    const label = vehicle.name || `vehicle ${id}`;
    const owner = vehicle.owner || "its owner";
    const details: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] = [
      { label: "Owner", value: vehicle.owner || "—", tone: "danger" },
      { label: "Stored", value: formatStoredAt(vehicle.stored_at) }
    ];
    if (vehicle.stored_reason && vehicle.stored_reason !== "Normal") {
      details.push({ label: "Reason", value: STORED_REASON_LABELS[vehicle.stored_reason] || vehicle.stored_reason });
    }
    const confirmed = await confirmAction(
      `Delete "${label}"? It is stored for recovery, and ${owner} will no longer be able to recover it. This permanently deletes the vehicle and everything stored in it.`,
      {
        title: "Delete Stored Vehicle",
        confirmLabel: "Delete Stored Vehicle",
        danger: true,
        details,
        warning: "A full database backup is taken automatically before the delete runs. The delete is refused while the owner is online."
      }
    );
    if (!confirmed) return;
    onError("");
    setDeletingId(id);
    try {
      await vehiclesApi.deleteStoredVehicle(id);
      setDeleteStatus(`Stored vehicle "${label}" was deleted.`);
      setDeleteStatusKind("ok");
      vehiclesCache = null;
      await load({ q: submittedQ, status, page, pageSize, sortColumn, sortDirection });
    } catch (error) {
      const text = errorText(error);
      setDeleteStatus(text);
      setDeleteStatusKind("fail");
      onError(text);
    } finally {
      setDeletingId("");
    }
  }

  // No component-count mention here the way Delete Base's dialog cites piece/
  // placeable counts: VehicleRow has no equivalent field, only the fitted
  // modules shown inside the expanded row, which this dialog does not have
  // access to. A full database "SQL Safety Backup" is still taken
  // automatically and unconditionally before any delete SQL runs -- see
  // vehiclesApi.deleteVehicle and docs/console/vehicle-deletion.md.
  async function handleDeleteVehicle(vehicle: VehicleRow) {
    if (canDeleteStoredVehicle && vehicle.lifecycle_state === "VehicleRecovery") return handleDeleteStoredVehicle(vehicle);
    const id = String(vehicle.id);
    const label = vehicle.name || `vehicle ${id}`;
    const confirmed = await confirmAction(
      `Delete "${label}"? This permanently deletes the vehicle and everything stored in it.`,
      {
        title: "Delete Vehicle",
        confirmLabel: "Delete",
        danger: true,
        details: [{ label: "Owner", value: vehicle.owner || "—", tone: "danger" }],
        warning: canQueueDeleteVehicle
          ? "A full database backup is taken automatically before the delete runs. If this vehicle's map is running, the delete is queued and applied the next time that map restarts or stops, so a live server cannot overwrite it. If the map is already down, it is deleted now."
          : "A full database backup is taken automatically before the delete runs, straight to the database. A running game server may not reflect the removal in-game until the map server restarts."
      }
    );
    if (!confirmed) return;
    onError("");
    setDeletingId(id);
    try {
      const response = await vehiclesApi.deleteVehicle(id);
      if (response.result?.queued) {
        setDeleteStatus(`Delete for "${label}" is queued and applies when this map next restarts or stops.`);
        setDeleteStatusKind("ok");
        await refreshPendingVehicleDeletes();
      } else {
        setDeleteStatus(`"${label}" was deleted.`);
        setDeleteStatusKind("ok");
        vehiclesCache = null;
        await load({ q: submittedQ, status, page, pageSize, sortColumn, sortDirection });
      }
    } catch (error) {
      const text = errorText(error);
      setDeleteStatus(text);
      setDeleteStatusKind("fail");
      onError(text);
    } finally {
      setDeletingId("");
    }
  }

  async function handleCancelQueuedDelete(vehicle: VehicleRow) {
    const id = String(vehicle.id);
    const label = vehicle.name || `vehicle ${id}`;
    onError("");
    setCancelingDeleteId(id);
    try {
      await vehiclesApi.cancelQueuedDelete(id);
      setDeleteStatus(`Queued delete for "${label}" was canceled.`);
      setDeleteStatusKind("ok");
      await refreshPendingVehicleDeletes();
    } catch (error) {
      const text = errorText(error);
      setDeleteStatus(text);
      setDeleteStatusKind("fail");
      onError(text);
    } finally {
      setCancelingDeleteId("");
    }
  }

  const refresh = () => load({ q: submittedQ, status, page, pageSize, sortColumn, sortDirection });
  const head = <PageHead title="Vehicles" intro="Every vehicle on the server. The ones that need fuel or repair come first.">
    <Actions primary={<RunButton className="sp-btn primary" run={refresh} busyLabel="Refreshing…" doneLabel="Refreshed"><RefreshCw size={16} aria-hidden="true" />Refresh Vehicles</RunButton>} more={supported ? [
      { heading: "Show Only" },
      ...VEHICLES_MORE_FILTERS.map(({ id, label, note }) => ({ label, note, checked: status === id, run: () => changeStatus(status === id ? VEHICLES_DEFAULT_STATUS : id) })),
      "-",
      { heading: "Vehicles per Page" },
      ...VEHICLES_PAGE_SIZES.map((size) => ({ label: String(size), checked: size === pageSize, run: () => changePageSize(size) }))
    ] : undefined} />
  </PageHead>;
  if (loading && !rows.length) return <>{head}<Skeleton kinds={["cards"]} label="Loading Vehicles" /></>;

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rangeStart = totalCount === 0 ? 0 : page * pageSize + 1;
  const rangeEnd = totalCount === 0 ? 0 : rangeStart + rows.length - 1;
  const hasPreviousPage = page > 0;
  const hasNextPage = page + 1 < totalPages;
  const queuedDeleteVehicleIds = new Set((pendingVehicleDeletes?.pending || []).map((entry) => String(entry.vehicleId)));
  const sortLabel = VEHICLES_SORTS.find((sort) => sort.column === sortColumn)?.label || sortColumn;
  const notice = deleteStatus && <p
    className={`inline-task-result${deleteStatusKind ? ` result-${deleteStatusKind}` : ""}`}
    role={deleteStatusKind === "fail" ? "alert" : "status"}
    onAnimationEnd={() => { if (deleteStatusKind === "ok") { setDeleteStatus(""); setDeleteStatusKind(""); } }}
  ><strong>{deleteStatus}</strong></p>;

  if (!supported) return <>{head}<div className="sp-card"><Empty title={reason || "Vehicles are unsupported by the detected database schema."} /></div></>;

  return <>
    {head}
    <div className="sp-flex between">
      <Segments label="Filter Vehicles" value={status} onChange={changeStatus} items={[
        ...VEHICLES_PILLS.map(({ id, label }) => ({ id: id as VehicleStatusFilter, label, count: counts ? counts[id] : id === "all" ? totalVehicles : undefined })),
        ...VEHICLES_MORE_FILTERS.filter((item) => item.id === status).map(({ id, label }) => ({ id, label, count: totalCount }))
      ]} />
      <div className="sp-flex">
        <SearchExpand label="Search Vehicles or Owners" width={280} value={q}
          onChange={(value) => { setQ(value); if (!value) setSubmittedQ(""); }}
          onKeyDown={(event) => { if (event.key === "Enter") submitSearch(); }} />
        {q !== submittedQ && <button type="button" className="sp-btn" onClick={submitSearch}>Search</button>}
        <MenuButton icon={ArrowUpDown} text={sortLabel} label="Sort Vehicles" items={[
          ...VEHICLES_SORTS.map(({ column, label }) => ({ label, checked: column === sortColumn, run: () => changeSort(column, column === sortColumn ? sortDirection : "asc") })),
          "-",
          { label: "Reverse Order", checked: sortDirection === "desc", run: () => changeSort(sortColumn, sortDirection === "desc" ? "asc" : "desc") }
        ]} />
      </div>
    </div>
    {!rows.length && notice}
    <VehicleGarage
      rows={rows}
      empty={status === "all" && !submittedQ ? { title: "No vehicles have been found yet.", text: "Vehicles show up here once players build them." } : { title: "No Matching Vehicles", text: submittedQ ? "Try a name, a type or an owner." : "Nothing here needs attention." }}
      canEditPermissions={canEditPermissions}
      focusVehicleId={focusRequest?.vehicleId}
      focusNonce={focusRequest?.nonce}
      confirmAction={confirmAction}
      // Owner and Shared With come from the list response, so a saved roster
      // has to refetch or the card keeps showing the old names.
      onPermissionsSaved={() => {
        vehiclesCache = null;
        void load({ q: submittedQ, status, page, pageSize, sortColumn, sortDirection }, { silent: true });
      }}
      canDeleteVehicle={canDeleteVehicle}
      storageSupported={storageSupported}
      canDeleteStoredVehicle={canDeleteStoredVehicle}
      onError={onError}
      queuedDeleteVehicleIds={queuedDeleteVehicleIds}
      deletingId={deletingId}
      cancelingDeleteId={cancelingDeleteId}
      notice={notice}
      onDeleteVehicle={(vehicle) => void handleDeleteVehicle(vehicle)}
      onCancelQueuedDelete={(vehicle) => void handleCancelQueuedDelete(vehicle)}
    />
    {totalPages > 1 && <div className="sp-flex between">
      <span className="muted sp-small">Showing {rangeStart}-{rangeEnd} of {totalCount} vehicles.</span>
      <div className="sp-flex">
        <button type="button" className="sp-btn sm" disabled={!hasPreviousPage} onClick={() => setPage(0)}>First</button>
        <button type="button" className="sp-btn sm" disabled={!hasPreviousPage} onClick={() => setPage(page - 1)}>Previous</button>
        <span className="muted sp-small">Page {page + 1} of {totalPages}</span>
        <button type="button" className="sp-btn sm" disabled={!hasNextPage} onClick={() => setPage(page + 1)}>Next</button>
        <button type="button" className="sp-btn sm" disabled={!hasNextPage} onClick={() => setPage(totalPages - 1)}>Last</button>
      </div>
    </div>}
  </>;
}
