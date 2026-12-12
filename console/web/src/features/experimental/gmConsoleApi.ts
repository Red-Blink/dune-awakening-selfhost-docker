import { api, post, apiDownload } from "../../api/client";

export type GmConsoleStatus = {
  ok: boolean;
  installed: boolean;
  preloadConfigured: boolean;
  liveLoaded: "loaded" | "notloaded" | "unknown";
  active: boolean;
  buildId: string | null;
  whitelistCount: number;
  vaultPresent: boolean;
};

export type GmWhitelistEntry = {
  fls: string;
  found: boolean;
  name: string | null;
  online: string;
};

export type GmPlayerLookup = {
  ok: boolean;
  fls: string;
  found: boolean;
  name: string | null;
  online: string;
  whitelisted: boolean;
};

export type GmClientStatus = {
  ok: boolean;
  staged: boolean;
  fileCount: number;
  bytes: number;
  zipReady: boolean;
  zipBytes: number;
};

export type GmRelayParam = {
  name: string;
  label: string;
  type: "int" | "float" | "bool" | "select" | "text" | "name" | "item" | "raw";
  min?: number;
  max?: number;
  step?: number;
  default?: string | number | boolean;
  placeholder?: string;
  optional?: boolean;
  options?: { value: string; label: string }[];
};

export type GmRelayCommand = {
  key: string;
  label: string;
  description: string;
  kind: "switch" | "toggle" | "action";
  danger: boolean;
  params: GmRelayParam[];
};

export type GmRelayGroup = { title: string; commands: GmRelayCommand[] };
export type GmRelayCategory = { id: string; title: string; groups: GmRelayGroup[] };

export type GmRelayParamValues = Record<string, string | number | boolean>;

export type GmRelayDelivery = { fls: string; status: "delivered" | "executed" | "denied" | "failed"; at: number; message: string };

export type GmRelayEntry = {
  id: string;
  target: string;
  key: string;
  label: string;
  kind?: "switch" | "toggle" | "action" | null;
  action: "on" | "off";
  createdAt: number;
  expiresAt: number;
  expired: boolean;
  deliveries: GmRelayDelivery[];
};

// A player's relay helper that recently polled the console. fls is null when
// the client could not be matched to a whitelisted player.
export type GmRelayClient = { fls: string | null; name: string | null; via: "token" | "rejected" | null; at: number; secondsAgo: number };

export const gmConsoleApi = {
  status: () => api<GmConsoleStatus>("/api/gm-console/status"),
  whitelist: () => api<{ ok: boolean; entries: GmWhitelistEntry[] }>("/api/gm-console/whitelist"),
  clientStatus: () => api<GmClientStatus>("/api/gm-console/client-status"),
  clientSetup: () => api<{ ok: boolean; markdown: string }>("/api/gm-console/client-setup"),
  lookup: (fls: string) => api<GmPlayerLookup>(`/api/gm-console/player-lookup?fls=${encodeURIComponent(fls)}`),
  addWhitelist: (fls: string, force = false) =>
    post<{ ok: boolean; added?: boolean; found: boolean; name: string | null; online: string; error?: string }>("/api/gm-console/whitelist", { fls, force }),
  removeWhitelist: (fls: string) =>
    api<{ ok: boolean; removed: boolean }>(`/api/gm-console/whitelist?fls=${encodeURIComponent(fls)}`, { method: "DELETE" }),
  relayCatalog: () => api<{ ok: boolean; categories: GmRelayCategory[] }>("/api/gm-console/relay/catalog"),
  itemSearch: (q: string) => api<{ rows: { id: string; name?: string }[] }>(`/api/admin/items/catalog?q=${encodeURIComponent(q)}&limit=25`),
  relayRecent: () => api<{ ok: boolean; entries: GmRelayEntry[]; clients?: GmRelayClient[] }>("/api/gm-console/relay/recent"),
  relay: (target: string, key: string, action: "on" | "off", params: GmRelayParamValues = {}) =>
    post<{ ok: boolean; entry?: GmRelayEntry; message?: string; error?: string }>("/api/gm-console/relay", { target, key, action, params }),
  downloadClient: (fls: string) => apiDownload(`/api/gm-console/client-files.zip?fls=${encodeURIComponent(fls)}`),
};
