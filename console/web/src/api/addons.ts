import { api, post } from "./client";

export type CommunityAddonSummary = {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  sourceUrl: string;
  manifestUrl: string;
  lifecycle: AddonLifecycle;
  lifecycleMessage: string;
  lifecycleUrl: string;
  permissions: string[];
  provenance: AddonProvenance;
};

export type AddonLifecycle = "active" | "deprecated" | "unsupported" | "removed" | "blocked";

export type AddonProvenance = {
  coverSha256?: string;
  indexUrl?: string;
  manifestUrl?: string;
  sourceUrl?: string;
  downloadUrl?: string;
  version?: string;
  sha256?: string;
  installedAt?: string;
};

export type CommunityAddonsIndex = {
  checkedAt?: string;
  stale?: boolean;
  retryAt?: string;
  schemaVersion: number;
  sourceUrl: string;
  updatedAt: string;
  addons: CommunityAddonSummary[];
};

export type InstalledAddon = {
  uninstallNotice?: string;
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  type: string;
  status: string;
  enabled: boolean;
  lifecycle: AddonLifecycle;
  lifecycleMessage: string;
  lifecycleUrl: string;
  entryPath: string;
  permissions: string[];
  approvedPermissions: string[];
  provenance: AddonProvenance;
};

export type LeadershipPlayer = {
  actorId: string;
  controllerId: string;
  name: string;
  level: number;
  faction: string;
  guild: string;
  status: string;
  map: string;
  lastSeen: string;
};

export type AddonTestBuild = {
  cover?: string;
  coverSha256?: string;
  buildId: string;
  id: string;
  name: string;
  version: string;
  permissions: string[];
  previewPermissions: string[];
  uploadedAt: string;
  sha256: string;
  approved: boolean;
};

export type AddonTestingState = {
  enabled: boolean;
  current: AddonTestBuild | null;
  previous: AddonTestBuild | null;
  maxUploadBytes: number;
};

const TEST_ADDONS_PATH = "/api/addons/testing";

export const addonTestingApi = {
  status: () => api<AddonTestingState>(TEST_ADDONS_PATH, { cache: "no-store" }),
  setEnabled: (enabled: boolean) => post<AddonTestingState>(TEST_ADDONS_PATH, { enabled }),
  upload: (file: File, current?: AddonTestBuild | null) => {
    const query = current ? `?build=${encodeURIComponent(current.buildId)}` : "";
    return api<AddonTestingState>(`${TEST_ADDONS_PATH}/build${query}`, {
      method: "POST", headers: { "content-type": "application/zip" }, body: file
    });
  },
  approve: (build: AddonTestBuild) => post<AddonTestingState>(`${TEST_ADDONS_PATH}/approve`, { buildId: build.buildId, permissions: build.previewPermissions }),
  rollback: (buildId: string) => post<AddonTestingState>(`${TEST_ADDONS_PATH}/rollback`, { buildId }),
  remove: (buildId: string) => api<AddonTestingState>(`${TEST_ADDONS_PATH}/build`, { method: "DELETE", body: JSON.stringify({ buildId }) }),
  preview: (buildId: string) => post<{ src: string }>(`${TEST_ADDONS_PATH}/preview`, { buildId }),
  bridge: (buildId: string, action: string, payload: Record<string, unknown>) => post<{ ok: boolean; result: unknown }>(
    `${TEST_ADDONS_PATH}/${encodeURIComponent(buildId)}/bridge`, { ...payload, action }
  )
};

export const addonsApi = {
  community: (refresh = false) => api<CommunityAddonsIndex>(refresh ? "/api/addons/community?refresh=1" : "/api/addons/community", { cache: "no-store" }),
  installed: () => api<{ addons: InstalledAddon[] }>("/api/addons/installed"),
  installCommunity: (id: string, approvedPermissions: string[]) => post<{ ok: boolean; addon: InstalledAddon; sha256: string }>("/api/addons/community/install", { id, approvedPermissions }),
  updateCommunity: (id: string, approvedPermissions: string[]) => post<{ ok: boolean; addon: InstalledAddon; sha256: string; previousVersion: string; preservedConfiguration: boolean }>("/api/addons/community/update", { id, approvedPermissions }),
  enable: (id: string) => post<{ ok: boolean; addon: InstalledAddon }>(`/api/addons/installed/${encodeURIComponent(id)}/enable`),
  disable: (id: string) => post<{ ok: boolean; addon: InstalledAddon }>(`/api/addons/installed/${encodeURIComponent(id)}/disable`),
  remove: (id: string) => api<{ ok: boolean; id: string }>(`/api/addons/installed/${encodeURIComponent(id)}`, { method: "DELETE" }),
  bridge: (id: string, action: string, payload: Record<string, unknown> = {}) => post<{ ok: boolean; result: unknown }>(`/api/addons/installed/${encodeURIComponent(id)}/bridge`, { action, ...payload })
};
