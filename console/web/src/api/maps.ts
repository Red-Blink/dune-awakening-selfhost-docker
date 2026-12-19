import { api, post } from "./client";
import type { Task } from "./setup";
import type { RestartDispatchResponse } from "./server";

export type UserSettingField = {
  scope: "engine" | "mapEngine" | "partitionEngine" | "game" | "partition" | "serverCustom";
  id: string;
  section: string | null;
  key: string | null;
  default: string;
  type: "boolean" | "integer" | "number" | "text";
  clientFile: string;
  category: string;
  description: string;
  label?: string;
  minimum?: number | null;
  maximum?: number | null;
  allowEmpty?: boolean;
  recommendedMinimum?: number | null;
  recommendedMaximum?: number | null;
  options?: string[];
};

export type UserSettingsSchema = {
  engine: UserSettingField[];
  mapEngine: UserSettingField[];
  game: UserSettingField[];
  partition: UserSettingField[];
  partitionEngine: UserSettingField[];
  serverCustom?: UserSettingField[];
};

export type LiveMapMemoryRow = {
  container: string;
  map: string;
  usedBytes: number;
  limitBytes: number;
  percent: number;
  raw: string;
  swapUsedBytes?: number;
  swapLimitBytes?: number;
  swapSupported?: boolean;
};

export type MemoryBalancerState = {
  enabled: boolean;
  running: boolean;
  lastMessage: string;
  lastAction: string;
  lastError: string;
  updatedAt: string | null;
};

export type MemorySwapState = {
  enabled: boolean;
  hostPoolActive: boolean;
  poolGiB: number;
  perServerGiB: number;
  recommendedPoolGiB: number;
  worldServerCount: number;
  existingSwapGiB: number;
  physicalMemoryGiB: number;
  safeAvailableDiskGiB: number;
  swappiness: string;
  configuredSwappiness: number;
  swapFile: string;
};

export type MapRuntimeSettings = {
  alwaysOnStartupParallelism: number;
  configuredAlwaysOnStartupParallelism: number;
  defaultAlwaysOnStartupParallelism: number;
  maxAlwaysOnStartupParallelism: number;
  configured: boolean;
  hostMemoryProtectionEnabled: boolean;
  hostMemorySafetyLimited: boolean;
  physicalMemoryGiB: number;
  hostMemoryReserveGiB: number;
  automaticHostMemoryReserveGiB: number;
  hostMemoryReserveConfigured: boolean;
};

export type SpicefieldTypeRow = {
  spicefield_type_id: number;
  map_name: string;
  field_type: string;
  dimension_index: number;
  max_globally_active: number;
  max_globally_primed: number;
  current_globally_active: number | null;
  current_globally_primed: number | null;
  is_spawning_active: boolean | null;
  global_spawn_weight: number | null;
};

export type ActiveSpicefieldRow = {
  field_id: string;
  map_name: string;
  field_type: "Small" | "Medium" | "Large";
  dimension_index: number;
  spawn_time: number;
  value_remaining: number;
};

export type PartitionCombatState = "PVP" | "PVE" | "CONFLICT" | "UNKNOWN";
export type MapCombatState = "PVP" | "PVE" | "MIXED" | "CONFLICT" | "UNKNOWN";
export type PartitionRuntimeStatus = "RUNNING" | "STARTING" | "OFFLINE" | "STOPPED" | "UNASSIGNED" | "UNKNOWN";

export type PartitionCombatStateRow = {
  map: string;
  partitionId: string;
  dimensionIndex: number | null;
  databaseLabel: string | null;
  runtimeStatus: PartitionRuntimeStatus;
  serverDisplayName: string | null;
  configuredState: PartitionCombatState;
  materializedState: PartitionCombatState | null;
  customPvpMode?: string | null;
  customPvpModeSource?: "profile" | "runtime-file" | "default" | null;
  materializedCustomPvpMode?: string | null;
  source: string;
  securityZonesEnabled: boolean;
  restartRequired: boolean;
  configurationDrift: boolean;
  warnings: string[];
};

export type MapCombatStateResult = {
  map: string;
  mapState: MapCombatState;
  partitions: PartitionCombatStateRow[];
  reason?: string;
};

export type ChoamTransform = { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number };
export type ChoamSietch = { partition_id: string; dimension_index: number; label: string };
export type ChoamTradeCenter = {
  key: string;
  name: string;
  mapName?: string;
  transform: ChoamTransform;
  defaultTransform: ChoamTransform;
  custom: boolean;
  updatedAt?: string;
  // Active partitions of this post's own map. Older APIs omit both fields.
  instances?: ChoamSietch[];
  instanceCount?: number;
};
export type ChoamTerminalPlacement = {
  trade_center_key: string;
  trade_center_name: string;
  dimension_index: number;
  partition_id: string;
  actor_id: string;
  source_player_id: string;
  created_at: string;
  actor_present: boolean;
};
export type ChoamPositionLimits = { radiusUu: number; verticalUu: number };
export type ChoamTerminalOverview = {
  supported: boolean;
  reason?: string;
  tradeCenters: ChoamTradeCenter[];
  sietches: ChoamSietch[];
  placements: ChoamTerminalPlacement[];
  positionLimits: ChoamPositionLimits;
};
export type ChoamCapturedPlacement = { x: number; y: number; z: number; yaw: number; distanceUu: number; verticalUu: number; withinBound: boolean; limits: ChoamPositionLimits };
export type ChoamCaptureBaseline = { serial: string; x: number; y: number; z: number; yaw: number };
export type ChoamCaptureResult = { supported: boolean; reason?: string; serial?: string; ready?: boolean; state?: "waiting" | "moving" | "ready" | "unavailable"; movedUu?: number; source?: { x: number; y: number; z: number; yaw?: number; serial?: string }; placement?: ChoamCapturedPlacement };
export type ChoamPositionSaveResult = { ok: boolean; tradeCenter: ChoamTradeCenter; distanceUu: number; verticalUu: number; withinBound: boolean; limits: ChoamPositionLimits; yaw: number; moved: { removed: number; created: number } | null; restartRequired: boolean; reinstallRequired: boolean };
export type ChoamPositionClearResult = { ok: boolean; tradeCenter: ChoamTradeCenter; cleared: number; reinstallRequired: boolean };

type CommandResult = { operation?: string; stdout: string; stderr?: string; exitCode: number };

export type MapStatusResponse = {
  maps: CommandResult;
  services: CommandResult;
  readiness: CommandResult;
  autoscaler: CommandResult;
  schemaVersion: 1;
  ok: boolean;
  data: {
    maps: Array<{ map: string; mode: string | null; partitions: number | null; assigned: number | null }>;
    partitions: Array<{
      partitionId: number | null;
      map: string;
      dimension: number | null;
      label: string;
      serverId: string | null;
      gamePort: number | null;
      igwPort: number | null;
      ready: boolean | null;
      alive: boolean | null;
      status: string;
    }>;
    readiness: {
      status: "ready" | "waiting" | "failed" | "unknown";
      message: string | null;
      checks: Array<{ section: string | null; status: string; label: string }>;
    };
    autoscaler: { state: string | null; container: string | null; status: string | null };
  };
};

export type MapIdleObservation = { map: string; partitionId: string; deadline: number; observedAt: number };
export type MapIdleState = {
  defaultSeconds: number;
  overrides: Record<string, number | undefined>;
  countdowns: MapIdleObservation[];
  now: number;
};

export const mapsApi = {
  maps: () => api<{ stdout: string }>("/api/maps"),
  status: () => api<MapStatusResponse>("/api/map/status"),
  mode: (map = "") => api<{ stdout: string }>(`/api/maps/mode${map ? `?map=${encodeURIComponent(map)}` : ""}`),
  idle: () => api<MapIdleState>("/api/maps/idle"),
  saveMapSettings: (body: { map: string; partitionId?: string; mode?: string; memory?: string; idleSeconds?: number | null; modeChanged: boolean; memoryChanged: boolean; running: boolean; confirmation: string }) => post<{ task: Task }>("/api/maps/settings", body),
  runtimeSettings: () => api<MapRuntimeSettings>("/api/maps/runtime-settings"),
  saveRuntimeSettings: (body: { alwaysOnStartupParallelism: number; hostMemoryProtectionEnabled: boolean; hostMemoryReserveGiB: number | null }) => post<MapRuntimeSettings>("/api/maps/runtime-settings", body),
  spawn: (target: string, confirmation: string) => post<{ task: Task }>("/api/maps/spawn", { target, confirmation }),
  despawn: (target: string, confirmation: string) => post<{ task: Task }>("/api/maps/despawn", { target, confirmation }),
  // Use a partition ID for one world, or PolarCap_1 for a rolling restart.
  respawn: (target: string, confirmation: string, opts?: { immediate?: boolean; label?: string; map?: string }) => post<RestartDispatchResponse>(`/api/maps/respawn${opts?.immediate ? "?restartQueue=immediate" : ""}`, { target, confirmation, restartLabel: opts?.label, map: opts?.map }),
  autoscaler: () => api<{ stdout: string }>("/api/maps/autoscaler"),
  memory: () => api<{ stdout: string }>("/api/maps/memory"),
  liveMemory: () => api<{ rows: LiveMapMemoryRow[]; sampledAt: string; error?: string }>("/api/maps/memory/live"),
  memoryBalancer: () => api<MemoryBalancerState>("/api/maps/memory/balancer"),
  setMemoryBalancer: (enabled: boolean) => post<MemoryBalancerState>("/api/maps/memory/balancer", { enabled }),
  memorySwap: () => api<MemorySwapState>("/api/maps/memory/swap"),
  setMemorySwap: (body: { enabled: boolean; perServerGiB?: number; poolGiB?: number; swappiness?: number; confirmation: string }) => post<{ task: Task }>("/api/maps/memory/swap", body),
  setMemory: (body: { map: string; memory: string; confirmation: string }) => post<{ task: Task }>("/api/maps/memory", { ...body, action: "set" }),
  unsetMemory: (map: string) => post<{ task: Task }>("/api/maps/memory", { map, action: "unset", confirmation: "UNSET MAP MEMORY" }),
  spicefields: () => api<{ capabilities?: Record<string, boolean>; mode?: "legacy" | "resourcefields"; rows: SpicefieldTypeRow[]; activeFields?: ActiveSpicefieldRow[]; reason?: string }>("/api/maps/spicefields"),
  updateSpicefield: (typeId: number | string, body: { max_globally_active: number; max_globally_primed: number; is_spawning_active: boolean; global_spawn_weight: number }) =>
    api<{ ok: boolean; updatedRows: number; row: SpicefieldTypeRow }>(`/api/maps/spicefields/${encodeURIComponent(String(typeId))}`, { method: "PATCH", body: JSON.stringify(body) }),
  choamTerminals: () => api<ChoamTerminalOverview>("/api/maps/choam-terminals"),
  // dimensionIndex limits the call to one partition; omitted means all of them.
  installChoamTerminals: (tradeCenterKey: string, dimensionIndex?: number) =>
    post<{ ok: boolean; created: { dimensionIndex: number; partitionId: string; actorId: string; label: string }[]; unchanged: number; restartRequired: boolean }>("/api/maps/choam-terminals", { tradeCenterKey, dimensionIndex }),
  removeChoamTerminals: (tradeCenterKey: string, dimensionIndex?: number) =>
    api<{ ok: boolean; removed: number; restartRequired: boolean }>("/api/maps/choam-terminals", { method: "DELETE", body: JSON.stringify({ tradeCenterKey, dimensionIndex }) }),
  // Polled rather than awaited: the caller passes back the baseline from its
  // first call and keeps calling until `ready`, because waiting for the game's
  // row heartbeat can take up to ~2 minutes.
  captureChoamPosition: (tradeCenterKey: string, playerId: string, baseline?: ChoamCaptureBaseline | null) => {
    const search = new URLSearchParams({ tradeCenterKey, playerId });
    if (baseline?.serial) {
      search.set("afterSerial", baseline.serial);
      search.set("afterX", String(baseline.x));
      search.set("afterY", String(baseline.y));
      search.set("afterZ", String(baseline.z));
      search.set("afterYaw", String(baseline.yaw));
    }
    return api<ChoamCaptureResult>(`/api/maps/choam-terminals/capture?${search.toString()}`);
  },
  setChoamPosition: (body: { tradeCenterKey: string; x: number; y: number; z: number; yaw: number; sourcePlayerId?: string; applyNow?: boolean }) =>
    post<ChoamPositionSaveResult>("/api/maps/choam-terminals/position", body),
  clearChoamPosition: (tradeCenterKey: string) =>
    api<ChoamPositionClearResult>("/api/maps/choam-terminals/position", { method: "DELETE", body: JSON.stringify({ tradeCenterKey }) }),
  userEngine: () => api<{ stdout: string; stderr?: string; exitCode?: number }>("/api/maps/userengine"),
  userGame: (map: string, partitionId?: string) => api<{ stdout: string; stderr?: string; exitCode?: number }>(`/api/maps/usergame?map=${encodeURIComponent(map)}${partitionId ? `&partitionId=${encodeURIComponent(partitionId)}` : ""}`),
  userSettingsSchema: () => api<UserSettingsSchema>("/api/maps/user-settings/schema"),
  userSettingsRestartPending: () => api<{ pending: boolean }>("/api/maps/user-settings/restart-pending"),
  // Generic "Restart later" pending indicator (see maps.ts's saveUserSettings/
  // resetUserSettings/saveRawUserSettings deferRestart field) -- distinct
  // from userSettingsRestartPending above, which only covers Landsraad fields.
  deferredRestartPending: () => api<{ pending: boolean; since?: string; label?: string }>("/api/maps/user-settings/deferred-pending"),
  userSettingsValues: (scope: "engine" | "mapEngine" | "partitionEngine" | "global" | "map" | "partition" | "serverCustomGlobal" | "serverCustomMap" | "serverCustomPartition", map?: string, partitionId?: string) => api<{ stdout: string }>(`/api/maps/user-settings/values?scope=${encodeURIComponent(scope)}${map ? `&map=${encodeURIComponent(map)}` : ""}${partitionId ? `&partitionId=${encodeURIComponent(partitionId)}` : ""}`),
  rawUserSettings: (kind: "engine" | "game" | "profile" | "client-game" | "client-engine", map?: string, partitionId?: string) => api<{ content: string }>(`/api/maps/user-settings/raw?kind=${encodeURIComponent(kind)}${map ? `&map=${encodeURIComponent(map)}` : ""}${partitionId ? `&partitionId=${encodeURIComponent(partitionId)}` : ""}`),
  saveUserSettings: ({ immediate, ...body }: { scope: "engine" | "mapEngine" | "partitionEngine" | "global" | "map" | "partition" | "serverCustomGlobal" | "serverCustomMap" | "serverCustomPartition"; map?: string; partitionId?: string; values: Record<string, string>; restart?: boolean; immediate?: boolean; deferRestart?: boolean }) =>
    post<RestartDispatchResponse>(`/api/maps/user-settings/save${immediate ? "?restartQueue=immediate" : ""}`, body),
  resetUserSettings: ({ immediate, ...body }: { scope: "engine" | "mapEngine" | "partitionEngine" | "global" | "map" | "partition"; map?: string; partitionId?: string; confirmation: string; immediate?: boolean; deferRestart?: boolean }) =>
    post<RestartDispatchResponse>(`/api/maps/user-settings/reset${immediate ? "?restartQueue=immediate" : ""}`, body),
  saveRawUserSettings: ({ immediate, ...body }: { scope: "engine" | "game" | "global" | "profile"; map?: string; partitionId?: string; content: string; immediate?: boolean; deferRestart?: boolean }) =>
    post<RestartDispatchResponse>(`/api/maps/user-settings/raw${immediate ? "?restartQueue=immediate" : ""}`, body),
  sietches: () => api<{ stdout: string }>("/api/sietches"),
  // exitCode is surfaced because commandJson answers 200 even when the CLI
  // fails: a caller that only reads stdout cannot tell "no sietches" from
  // "the command did not run".
  sietchDimensions: (map = "Survival_1", ids = false) => api<{ stdout: string; exitCode?: number }>(`/api/sietches/dimensions?map=${encodeURIComponent(map)}${ids ? "&ids=1" : ""}`),
  updateSietches: (body: Record<string, unknown>) => post<{ task: Task }>("/api/sietches/update", body),
  restartSietch: (partitionId: string, opts?: { immediate?: boolean; label?: string }) => post<RestartDispatchResponse>(`/api/sietches/update${opts?.immediate ? "?restartQueue=immediate" : ""}`, { action: "restart", partitionId, confirmation: "RESTART SIETCH", restartLabel: opts?.label }),
  deepdesert: () => api<{ stdout: string }>("/api/deepdesert"),
  updateDeepdesert: (body: { instances: 1 | 2 | 3; thirdRole?: "pve" | "pvp"; singleRole?: "pve" | "pvp"; fromInstances?: number; confirmation: string }) => post<{ task: Task }>("/api/deepdesert/update", body),
  combatState: (map: string) => api<MapCombatStateResult>(`/api/maps/combat-state?map=${encodeURIComponent(map)}`)
};
