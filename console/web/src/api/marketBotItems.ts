import { api, post } from "./client";
import type { MarketContentPack } from "./marketBot";

// Per-item Market Bot catalog overrides — an admin-editable layer on top of
// the bundled, read-only market seed plan. See console/api/src/services/marketItemOverrides.js.

export type MarketBotItemRow = {
  templateId: string;
  displayName: string;
  category: string;
  qualityLevel: number;
  price: number;
  listings: number;
  enabled: boolean;
  overridden: boolean;
  isNew: boolean;
  unsafe: boolean;
  content?: string;
  vendorOnly?: boolean;
  icon?: string | null;
  stackSize?: number;
  // The active plan's own values; absent for items an admin added.
  planPrice?: number;
  planListings?: number;
  planEnabled?: boolean;
  // What the next reseed would ask for the saved price.
  inGamePrice?: number;
  // In-game price per unit of `price`; null when the price follows the schematic.
  priceFactor?: number | null;
  playerPrice?: number | null;
};

export type MarketBotItemsResponse = {
  capabilities: { exchangeMarket?: boolean } & Record<string, unknown>;
  rows: MarketBotItemRow[];
  revision?: string;
  contentPacks?: MarketContentPack[];
  reason?: string;
};

export type MarketItemOverridePatch = { enabled?: boolean; price?: number; listings?: number };

export type MarketNewItemPayload = {
  name?: string;
  price: number;
  listings: number;
  enabled?: boolean;
  qualityLevel?: number;
  stackSize?: number;
};

// overrides is nested templateId -> qualityLevel (as a string key) -> patch,
// since the same template id has a distinct row (and price) per grade.
export type MarketItemsSavePayload = {
  revision?: string;
  overrides?: Record<string, Record<string, MarketItemOverridePatch>>;
  newItems?: Record<string, MarketNewItemPayload>;
  removedNewItems?: string[];
};

export type MarketCatalogPickItem = {
  id: string;
  itemId: string;
  name: string;
  category: string;
  image: string;
};

export const marketBotItemsApi = {
  list: () => api<MarketBotItemsResponse>("/api/exchange/market/items"),
  catalog: (params: { q?: string; category?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.q) query.set("q", params.q);
    if (params.category) query.set("category", params.category);
    const suffix = query.toString();
    return api<{ rows: MarketCatalogPickItem[] }>(`/api/exchange/market/items/catalog${suffix ? `?${suffix}` : ""}`);
  },
  save: (payload: MarketItemsSavePayload) => post<{ overrides: Record<string, Record<string, MarketItemOverridePatch>>; newItems: Record<string, MarketNewItemPayload> }>("/api/exchange/market/items", payload)
};
