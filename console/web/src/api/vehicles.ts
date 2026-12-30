import { api, post } from "./client";
import { accessQuery, type PlayerAccessFilter } from "../lib/playerAccess";

export type VehicleModule = {
  id?: string;
  canEditAugments?: boolean;
  templateId: string;
  name: string;
  condition: number | string | null;
  // Null when the DB holds <2 samples of this template_id, so no max can be
  // inferred -- render the raw condition with no bar in that case.
  maxCondition: number | string | null;
  conditionPercent: number | null;
  maxInferred?: boolean | null;
  // Server-flagged (isVehicleStorageModule) rather than matched here, so the
  // template-id pattern lives next to the query that reads the hold.
  isStorage?: boolean;
  augments?: { id: string; name: string }[];
};

// One stack in a vehicle's cargo hold. Same shape as bases.ts's
// BaseInventorySlot -- deliberately, so the two contents overlays render
// identically -- plus `image`, which the vehicle route resolves itself
// because there is no vehicle equivalent of the base inventory rollup the
// bases tab harvests icons from.
export type VehicleStorageSlot = {
  itemId: string;
  templateId: string;
  name: string;
  image: string;
  positionIndex: number | null;
  quantity: number;
  qualityLevel: number;
  currentDurability: number | null;
  maxDurability: number | null;
  augments: { templateId: string; name: string; qualityLevel: number }[];
};

// Whether the console will let cargo be deleted right now, and why not. The
// authoritative refusal happens inside the delete transaction; this rides on
// the read so the overlay can disable and explain before the click.
//
// `state` is the blocking dune.actor_state (Travel / VehicleBackup /
// VehicleRecovery) when there is one. `known: false` means the state could not
// be verified at all -- which withholds the control rather than assuming the
// vehicle is idle.
export type VehicleStorageDeleteSafety = {
  safe: boolean;
  known: boolean;
  state: string;
  reason: string;
};

// A vehicle has exactly one cargo hold (dune.inventories.actor_id =
// vehicle id, inventory_type = 0), so this is flat where BaseContainerSlots
// carries an inventories[] array.
export type VehicleStorage = {
  supported: boolean;
  found?: boolean;
  reason?: string;
  vehicleId: string;
  inventoryId?: string;
  maxSlots?: number;
  usedSlots?: number;
  maxVolume?: number;
  currentVolume?: number;
  // False when at least one item's per-unit volume is unknown, so the
  // reported total is a lower bound -- rendered with a leading "≥".
  volumeComplete?: boolean;
  slots: VehicleStorageSlot[];
  deleteSafety?: VehicleStorageDeleteSafety;
};

// What was actually destroyed. The grade and durability fields are declared
// here deliberately -- bases.ts's bulk equivalent under-declares them even
// though the server sends them, and that is not worth copying.
export type VehicleStorageRemovedItem = {
  itemId: string;
  templateId: string;
  count: number;
  positionIndex: number | null;
  qualityLevel: number;
  currentDurability: number | null;
  maxDurability: number | null;
};

export type VehicleStorageDeleteResult = {
  supported: boolean;
  error?: string;
  reason?: string;
  result?: {
    ok: boolean;
    vehicleId: string;
    inventoryId: string;
    partial: boolean;
    // `remaining` is what the stack still holds after a partial removal, and 0
    // for a whole-slot delete.
    removed: VehicleStorageRemovedItem & { remaining: number };
    message: string;
  };
};

export type VehicleStorageBulkDeleteResult = {
  supported: boolean;
  error?: string;
  reason?: string;
  result?: {
    ok: boolean;
    vehicleId: string;
    inventoryId: string;
    removed: VehicleStorageRemovedItem[];
    message: string;
  };
};

export type VehicleSharedEntry = { name: string; rank: number; label: string };

export type VehicleRow = {
  id: string;
  name: string;
  type: string;
  owner: string;
  relationship?: string | null;
  shared_with: VehicleSharedEntry[];
  condition_percent: number | null;
  condition_estimated?: boolean | null;
  // Null when fuel capacity cannot be inferred (<2 samples of the generator
  // template) -- render a muted dash, not a 0% bar.
  current_fuel: number | string | null;
  max_fuel: number | string | null;
  fuel_percent: number | null;
  map: string;
  partition_id: number | null;
  // Funcom's actor lifecycle. Non-default states explain vehicles that are
  // stored or in transit rather than deployed in the map shown by `map`.
  lifecycle_state?: "Default" | "Travel" | "VehicleBackup" | "VehicleRecovery" | "AbortedAuthorityTransfer" | string;
  // Set only for a Stored for Recovery vehicle.
  stored_at?: string | null;
  stored_reason?: string | null;
  x: number | string | null;
  y: number | string | null;
  z: number | string | null;
  // Nearest-marker sub-region name for maps with a region table (e.g. Hagga
  // Basin). Absent for maps without one, or when marker data is unavailable.
  region?: string | null;
  modules: VehicleModule[];
};

export type VehiclesListResponse = {
  rows: VehicleRow[];
  totalCount: number;
  totalVehicles: number;
  // Of everything matching the search; null while a lifecycle status narrows the list.
  serviceCounts?: VehicleServiceCounts | null;
  capabilities: { vehicles?: boolean; vehiclePermissions?: boolean; vehicleDelete?: boolean; vehicleDeleteQueue?: boolean; vehicleStorage?: boolean; vehicleStoredDelete?: boolean } & Record<string, unknown>;
  reason?: string;
};

export type QueuedVehicleDelete = {
  vehicleId: number;
  map: string;
  partitionId: number;
  queuedAt: string;
  attempts: number;
  lastError: string;
};

// Own type rather than reusing bases.ts's PendingRefills -- that one is keyed
// on baseId, and per-resource duplication is this codebase's convention (see
// the vehicle delete queue's own comment in duneDb.js for the same reasoning
// applied server-side).
export type PendingVehicleDeletes = {
  supported: boolean;
  total: number;
  pending: QueuedVehicleDelete[];
  byTarget: { map: string; partitionId: number; partitionMap: string; dimensionIndex: number; count: number }[];
};

// rank 1/2/3 = Owner/Co-Owner/Associate, same semantics as base permissions --
// shared_with above already surfaces the rank label, this is just the editor's
// own type for the roster it reads and writes.
export type VehiclePermissionRank = 1 | 2 | 3;

export type VehiclePermissionEntry = {
  playerId: string;
  name: string;
  rank: VehiclePermissionRank;
  label: string;
  // False when this row names an actor that is not the account's
  // player_controller_id. The game ignores such rows, but they are shown
  // rather than hidden -- it is a state the console can see and the game
  // client cannot.
  canonical: boolean;
};

export type VehiclePermissions = {
  supported: boolean;
  vehicleId: number;
  actorId: string;
  map: string;
  mapNameId: number;
  // False when the vehicle has no dune.permission_actor row -- unclaimed, so
  // the permission table's foreign key rejects every write against it.
  // Optional so an older API that omits it reads as claimed, matching the
  // behaviour that existed before the flag rather than a new lockout.
  claimed?: boolean;
  unclaimedReason?: string;
  systemCustodian?: {
    available: boolean;
    canCreate?: boolean;
    playerId?: string;
    name?: string;
    reason?: string;
  };
  entries: VehiclePermissionEntry[];
  reason?: string;
};

export type VehiclePermissionCandidate = { playerId: string; name: string };

export type SetVehiclePermissionsResult = {
  ok: boolean;
  vehicleId: number;
  actorId: string;
  map: string;
  added: number;
  reranked: number;
  removed: number;
  total: number;
  message: string;
};

// "owned" and "unowned" both exclude stored vehicles. Omitted means "all".
// "low_fuel" and "worn" leave stored vehicles out; "stored" is recovery and backup together.
export type VehicleStatusFilter = "owned" | "recovery" | "backup" | "unowned" | "all" | "low_fuel" | "worn" | "stored";
export type VehicleServiceCounts = { all: number; low_fuel: number; worn: number; stored: number };

export const vehiclesApi = {
  updatePsuAugments: (vehicleId: string, moduleId: string, augments: string[], expectedAugments: string[], augmentQuality: number) =>
    api<{ supported: boolean; result: { changed: boolean; restartFailures?: string[] } }>(
      `/api/vehicles/${encodeURIComponent(vehicleId)}/modules/${encodeURIComponent(moduleId)}/augments`,
      { method: "PUT", body: JSON.stringify({ augments, expectedAugments, augmentQuality, confirmation: "EDIT VEHICLE AUGMENTS" }) }),
  list: (params: { q?: string; page?: number; pageSize?: number; sortColumn?: string; sortDirection?: "asc" | "desc"; status?: VehicleStatusFilter } = {}) => {
    const search = new URLSearchParams();
    if (params.q) search.set("q", params.q);
    if (params.page) search.set("page", String(params.page));
    if (params.pageSize) search.set("pageSize", String(params.pageSize));
    if (params.sortColumn) search.set("sortColumn", params.sortColumn);
    if (params.sortDirection) search.set("sortDirection", params.sortDirection);
    if (params.status) search.set("status", params.status);
    const qs = search.toString();
    return api<VehiclesListResponse>(`/api/vehicles${qs ? `?${qs}` : ""}`);
  },
  forPlayer: (playerId: string, params: { access?: PlayerAccessFilter } = {}) => {
    const query = accessQuery(params.access);
    return api<VehiclesListResponse>(`/api/players/${encodeURIComponent(playerId)}/vehicles${query ? `?${query}` : ""}`);
  },
  permissions: (vehicleId: string) =>
    api<VehiclePermissions>(`/api/vehicles/${encodeURIComponent(vehicleId)}/permissions`),
  // Fetched when the contents overlay opens rather than folded into the list
  // response -- slots would roughly triple a payload that already loads a
  // whole page of vehicles. Same reasoning as basesApi.containerSlots.
  storage: (vehicleId: string) =>
    api<VehicleStorage>(`/api/vehicles/${encodeURIComponent(vehicleId)}/storage`),
  // Destroys one stack, or part of one. `count` is OMITTED entirely for a
  // whole-slot delete rather than sent as null/undefined -- the server treats
  // an absent count as "the whole slot" and a present one as an exact request
  // it will refuse to widen.
  deleteStorageItem: (vehicleId: string, itemId: string, confirmation: string, count?: number) =>
    api<VehicleStorageDeleteResult>(
      `/api/vehicles/${encodeURIComponent(vehicleId)}/storage/items/${encodeURIComponent(itemId)}`,
      { method: "DELETE", body: JSON.stringify(count === undefined ? { confirmation } : { confirmation, count }) }),
  deleteStorageItems: (vehicleId: string, itemIds: string[], confirmation: string) =>
    api<VehicleStorageBulkDeleteResult>(
      `/api/vehicles/${encodeURIComponent(vehicleId)}/storage/items`,
      { method: "DELETE", body: JSON.stringify({ confirmation, itemIds }) }),
  deleteAllStorageItems: (vehicleId: string, confirmation: string) =>
    api<VehicleStorageBulkDeleteResult>(
      `/api/vehicles/${encodeURIComponent(vehicleId)}/storage/all-items`,
      { method: "DELETE", body: JSON.stringify({ confirmation }) }),
  // A whole roster, not a delta: the server diffs it against current state and
  // applies the difference through the game's own stored procedures in one
  // transaction. Changes reach a running map immediately -- no restart.
  setPermissions: (vehicleId: string, entries: { playerId: string; rank: VehiclePermissionRank }[]) =>
    api<{ supported: boolean; result?: SetVehiclePermissionsResult; reason?: string }>(
      `/api/vehicles/${encodeURIComponent(vehicleId)}/permissions`,
      { method: "PUT", body: JSON.stringify({ entries }) }),
  permissionCandidates: (q: string, limit = 25) => {
    const search = new URLSearchParams();
    if (q) search.set("q", q);
    search.set("limit", String(limit));
    return api<{ supported: boolean; rows: VehiclePermissionCandidate[]; reason?: string }>(
      `/api/vehicles/permission-candidates?${search.toString()}`);
  },
  transferToSystemCustodian: (vehicleId: string) =>
    post<{ supported: boolean; result?: SetVehiclePermissionsResult; reason?: string }>(
      `/api/vehicles/${encodeURIComponent(vehicleId)}/system-custodian`, {}),
  // Permanently deletes the vehicle and everything on it. Like Delete Base, a
  // delete for a map that is currently running comes back as `result.queued`:
  // it is deferred to the next time that map is down, and a full database
  // backup happens automatically, immediately before the delete actually
  // runs -- never before, never skipped.
  deleteVehicle: (vehicleId: string) =>
    api<{
      supported: boolean;
      backupCreated: boolean;
      result?: {
        ok: boolean;
        vehicleId: number;
        queued?: boolean;
        map?: string;
        partitionId?: number;
        actorId?: string;
        deletedModuleCount?: number;
      };
      reason?: string;
    }>(`/api/vehicles/${encodeURIComponent(vehicleId)}`, { method: "DELETE", body: JSON.stringify({ confirmation: "DELETE VEHICLE" }) }),
  // For a Stored for Recovery vehicle only; the server refuses while its owner
  // is online. Never queued.
  deleteStoredVehicle: (vehicleId: string) =>
    api<{
      supported: boolean;
      backupCreated: boolean;
      result?: { ok: boolean; vehicleId: number; actorId?: string; deletedModuleCount?: number; storedOwner?: string; storedAt?: string; storedReason?: string };
      reason?: string;
    }>(`/api/vehicles/${encodeURIComponent(vehicleId)}/stored`, { method: "DELETE", body: JSON.stringify({ confirmation: "DELETE STORED VEHICLE" }) }),
  cancelQueuedDelete: (vehicleId: string) =>
    api<{ supported: boolean; result?: { ok: boolean; vehicleId: number; pending: number }; reason?: string }>(
      `/api/vehicles/${encodeURIComponent(vehicleId)}/queued-delete`, { method: "DELETE" }),
  pendingDeletes: () => api<PendingVehicleDeletes>("/api/vehicles/pending-deletes")
};
