import { api, post } from "./client";
import type { Task } from "./setup";

export type LiveMapMarker = {
  id: number | string;
  // "picked_location" is the one member the API never sends: the Live Map builds
  // a marker-shaped value for a double-clicked point so it can reuse the marker
  // overlay and the marker teleport flow unchanged. It never enters the rows.
  type: "player" | "vehicle" | "base" | "storage" | "spice" | "spice_active" | "flour_sand" | "shipwreck_active" | "ore" | "scrap" | "flora" | "poi" | "house_representative" | "trainer" | "fortress" | "hazard" | "enemy" | "picked_location";
  name?: string;
  owner_name?: string;
  base_type?: string;
  map?: string;
  partition_id?: number;
  x?: number;
  y?: number;
  z?: number;
  sector?: string | null;
  confidence?: string;
  subtype?: string;
  subtypeLabel?: string;
  [key: string]: unknown;
};

/** One thing a point of interest yields: an item (with its id and, when the Console has one, a picture) or a service. */
export type LiveMapPoiYield = {
  id?: string;
  name: string;
  image?: string;
};

export type LiveMapRegion = {
  areaId: number;
  name: string;
  /** World position of the region's label. */
  label: [number, number];
  /** Outline in world coordinates. */
  points: [number, number][];
};

export type LiveMapConfig = {
  key: string;
  label: string;
  actorMap: string;
  image: string;
  /** Transparent layer the legend can switch on and off, same extent as `image`. */
  iceShelfImage?: string;
  /** Named regions the legend can outline. */
  regions?: LiveMapRegion[];
  /** Where a teleport may land, when narrower than the picture's rect. */
  teleportBounds?: { minX: number; maxX: number; minY: number; maxY: number };
  width: number;
  height: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  flipY: boolean;
  defaultPartitionId: number | string;
  /** Hide the map's tab until a partition for it exists (maps a server may not run yet). */
  requiresPartition?: boolean;
};

export type LiveMapPartition = {
  map: string;
  partition_id: number;
  name: string;
  marker_count: number;
  alive?: boolean | null;
  ready?: boolean | null;
};

export const liveMapApi = {
  shipwrecks: (partitionId: string) => api<{ status: "ready" | "unavailable" | "unsupported"; rows: LiveMapMarker[] }>(
    `/api/map/shipwrecks?partitionId=${encodeURIComponent(partitionId)}`
  ),
  capabilities: () => api<Record<string, unknown>>("/api/map/capabilities"),
  markers: (map = "", partitionId = "", includeStatic = true) => {
    const params = new URLSearchParams();
    if (map) params.set("map", map);
    if (partitionId) params.set("partitionId", partitionId);
    if (!includeStatic) params.set("static", "0");
    const query = params.toString();
    return api<{ rows: LiveMapMarker[]; overlays: Record<string, string>; capabilities: Record<string, unknown>; knownSubtypes?: Record<string, string[]>; subtypeLabels?: Record<string, Record<string, string>>; poiYields?: Record<string, LiveMapPoiYield[]>; map: LiveMapConfig; maps: Record<string, LiveMapConfig>; defaultMap: string; partitions: LiveMapPartition[]; coriolisSeed?: string; coriolisNextCycleAt?: string; coriolisSeedStaleSince?: string; coriolisLayout?: number | null }>(`/api/map/markers${query ? `?${query}` : ""}`);
  },
  teleportPlayer: (body: { playerId: string; x: number; y: number; z: number; yaw?: number; partitionId?: number; online?: boolean }) => post<{ ok?: boolean; task?: Task; message?: string; path?: "live" | "offline"; supported?: boolean; reason?: string }>("/api/map/teleport-player", body),
  partitions: () => api<{ rows: LiveMapPartition[] }>("/api/map/partitions"),
  players: (map = "") => api<{ rows: LiveMapMarker[]; reason?: string }>(`/api/map/players${map ? `?map=${encodeURIComponent(map)}` : ""}`),
  bases: (map = "") => api<{ rows: LiveMapMarker[]; reason?: string }>(`/api/map/bases${map ? `?map=${encodeURIComponent(map)}` : ""}`),
  storage: (map = "") => api<{ rows: LiveMapMarker[]; reason?: string }>(`/api/map/storage${map ? `?map=${encodeURIComponent(map)}` : ""}`),
  services: (map = "") => api<{ rows: LiveMapMarker[]; reason?: string }>(`/api/map/services${map ? `?map=${encodeURIComponent(map)}` : ""}`),
  spice: (map = "") => api<{ rows: LiveMapMarker[]; reason?: string; currentSeed?: string; generatedAt?: string }>(`/api/map/spice${map ? `?map=${encodeURIComponent(map)}` : ""}`)
};
