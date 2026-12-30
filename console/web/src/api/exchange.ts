import { api, post } from "./client";

export type ExchangeOwner = "all" | "player" | "bot";

export type ExchangeItem = {
  template_id: string;
  quality_level: number;
  display_name: string;
  category: string;
  tier: number | null;
  lowest_price: number;
  total_stock: number;
  npc_stock: number;
  listing_count: number;
  icon: string | null;
};

export type ExchangeItemsResponse = {
  rows: ExchangeItem[];
  totalCount: number;
  totalItems: number;
  categories: string[];
  capabilities: { exchange?: boolean } & Record<string, unknown>;
  reason?: string;
};

export type ExchangeBoardView = "all" | "player" | "bot" | "below";
export type ExchangeBoardSort = "display_name" | "lowest_price" | "delta" | "total_stock" | "listing_count";

export type ExchangeBoardGrade = {
  quality: number;
  lowest_price: number;
  player_price: number | null;
  bot_price: number | null;
  total_stock: number;
  listing_count: number;
};

export type ExchangeBoardRow = {
  template_id: string;
  display_name: string;
  category: string;
  tier: number | null;
  icon: string | null;
  grades: ExchangeBoardGrade[];
  lowest_price: number;
  total_stock: number;
  listing_count: number;
  // Lowest player price relative to the bot price of the same grade.
  delta: number | null;
  delta_quality: number | null;
};

export type ExchangeFacet<T> = { value: T; count: number };

export type ExchangeBoardResponse = {
  rows: ExchangeBoardRow[];
  totalCount: number;
  counts: Record<ExchangeBoardView, number>;
  categories: ExchangeFacet<string>[];
  tiers: ExchangeFacet<number>[];
  qualities: ExchangeFacet<number>[];
  capabilities: { exchange?: boolean } & Record<string, unknown>;
  reason?: string;
};

export type ExchangeListing = {
  order_id: string;
  template_id: string;
  owner_id?: string;
  owner_type: "player" | "bot";
  owner_name: string;
  price: number;
  stock: number;
  quality: number;
};

export type ExchangeListingsResponse = {
  rows: ExchangeListing[];
  capabilities: { exchange?: boolean } & Record<string, unknown>;
  reason?: string;
};

export type ExchangeConfig = {
  canConfigure?: boolean;
  includeNpcBroker: boolean;
  botOwnerIds: string[];
  blacklistedOwnerIds: string[];
};

export type ExchangeTransactionParty = "all" | "player" | "bot" | "npc";
export type ExchangeTransactionInterval = { account: string; from: string; to: string };

export type ExchangeTransaction = {
  id: string;
  capturedAt: string;
  eventKind: "insert" | "update";
  orderId: string;
  sourceOrderId: string | null;
  originalOrderId: string | null;
  completionType: number;
  units: string;
  cumulativeUnits: string;
  templateId: string;
  displayName: string;
  category: string;
  icon: string | null;
  unitPrice: string;
  qualityLevel: number;
  durabilityCurrent: number | null;
  durabilityMaximum: number | null;
  ownerId: string | null;
  ownerName: string;
  partyType: Exclude<ExchangeTransactionParty, "all">;
  exchangeId: string | null;
};

export type ExchangePartyAmounts = { events: number; solari: string };
export type ExchangeHistoryBucket = { from: string; to: string } & Record<Exclude<ExchangeTransactionParty, "all">, ExchangePartyAmounts>;

export type ExchangeTransactionOverview = {
  capabilities: { exchangeHistory?: boolean } & Record<string, unknown>;
  reason?: string;
  unit: "hour" | "day" | "week" | "month";
  buckets: ExchangeHistoryBucket[];
  previous: { events: number; units: string; solari: string } | null;
  topItems: { templateId: string; displayName: string; category: string; icon: string | null; events: number; solari: string }[];
  parties: Record<ExchangeTransactionParty, number>;
  exchangeIds: string[];
};

export type ExchangeTransactionFilters = {
  q?: string;
  hours?: number;
  party?: ExchangeTransactionParty;
  exchangeId?: string;
  templateId?: string;
  ownerId?: string;
  since?: string;
  until?: string;
};

export type ExchangeTransactionsResponse = {
  capabilities: { exchangeHistory?: boolean } & Record<string, unknown>;
  reason?: string;
  rows: ExchangeTransaction[];
  totalCount: number;
  summary: {
    events: number;
    units: string;
    solari: string;
    playerEvents?: number;
    botEvents?: number;
    npcEvents?: number;
    firstCapturedAt: string | null;
  };
  retentionDays: number;
};

function transactionSearch(params: ExchangeTransactionFilters) {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.hours !== undefined) search.set("hours", String(params.hours));
  if (params.party && params.party !== "all") search.set("party", params.party);
  for (const name of ["exchangeId", "templateId", "ownerId", "since", "until"] as const) {
    const value = params[name];
    if (value) search.set(name, value);
  }
  return search;
}

export const exchangeApi = {
  board: (params: { q?: string; templateId?: string; page?: number; pageSize?: number; sortColumn?: ExchangeBoardSort; sortDirection?: "asc" | "desc"; view?: ExchangeBoardView; category?: string; tier?: string; quality?: string } = {}) => {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) if (value !== undefined && value !== "") search.set(name, String(value));
    const qs = search.toString();
    return api<ExchangeBoardResponse>(`/api/exchange/board${qs ? `?${qs}` : ""}`);
  },
  // Average price per day of the last 30 days: item id to [day 0–29, price] pairs.
  priceTrends: () => api<{ capabilities: { exchangeHistory?: boolean }; reason?: string; days: number; trends: Record<string, [number, number][]> }>("/api/exchange/price-trends"),
  items: (params: { q?: string; page?: number; pageSize?: number; sortColumn?: string; sortDirection?: "asc" | "desc"; owner?: ExchangeOwner; category?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.q) search.set("q", params.q);
    if (params.page) search.set("page", String(params.page));
    if (params.pageSize) search.set("pageSize", String(params.pageSize));
    if (params.sortColumn) search.set("sortColumn", params.sortColumn);
    if (params.sortDirection) search.set("sortDirection", params.sortDirection);
    if (params.owner) search.set("owner", params.owner);
    if (params.category) search.set("category", params.category);
    const qs = search.toString();
    return api<ExchangeItemsResponse>(`/api/exchange/items${qs ? `?${qs}` : ""}`);
  },
  listings: (templateId: string, quality?: number | null, owner: ExchangeOwner = "all") => {
    const search = new URLSearchParams();
    search.set("templateId", templateId);
    if (quality !== null && quality !== undefined) search.set("quality", String(quality));
    if (owner) search.set("owner", owner);
    return api<ExchangeListingsResponse>(`/api/exchange/listings?${search.toString()}`);
  },
  stats: () => api<{ totalListings: number; botListings: number; playerListings: number; uniqueItems: number; capabilities: { exchange?: boolean }; reason?: string }>("/api/exchange/stats"),
  transactionOverview: (params: ExchangeTransactionFilters & { timeZone?: string } = {}) => {
    const search = transactionSearch(params);
    if (params.timeZone) search.set("timeZone", params.timeZone);
    const qs = search.toString();
    return api<ExchangeTransactionOverview>(`/api/exchange/transactions/overview${qs ? `?${qs}` : ""}`);
  },
  transactions: (params: ExchangeTransactionFilters & { page?: number; pageSize?: number; quality?: number; interval?: ExchangeTransactionInterval; exportMode?: boolean } = {}) => {
    const search = transactionSearch(params);
    if (params.page) search.set("page", String(params.page));
    if (params.pageSize) search.set("pageSize", String(params.pageSize));
    if (params.quality !== undefined) search.set("quality", String(params.quality));
    if (params.exportMode) search.set("export", "1");
    if (params.interval) {
      search.set("account", params.interval.account);
      search.set("from", params.interval.from);
      search.set("to", params.interval.to);
    }
    const qs = search.toString();
    return api<ExchangeTransactionsResponse>(`/api/exchange/transactions${qs ? `?${qs}` : ""}`);
  },
  getConfig: () => api<ExchangeConfig>("/api/exchange/config"),
  saveConfig: (config: ExchangeConfig) => post<ExchangeConfig>("/api/exchange/config", config)
};
