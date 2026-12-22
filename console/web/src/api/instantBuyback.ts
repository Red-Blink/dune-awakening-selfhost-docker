import { api, post } from "./client";
import type { MarketCatalogPickItem } from "./marketBotItems";

// The buy-only list of the Market Bot. See console/api/src/services/instantBuyback.js.

export type InstantBuybackItem = {
  templateId: string;
  qualityLevel: number;
  // Most Solari the bot pays per unit.
  price: number;
  enabled: boolean;
};

export type InstantBuybackRow = InstantBuybackItem & {
  displayName: string;
  category: string;
  icon?: string | null;
  // The game keeps this item off the Exchange, so it is never bought.
  blocked: boolean;
  // The bot never pays more than this, because a game vendor sells the item for one Solari more.
  vendorCap: number | null;
  // What the bot asks for the item, or for Glacial Ice in the case of Processed Ice.
  botPrice: number | null;
};

export type InstantBuybackPurchase = {
  at: string;
  orderId: string;
  templateId: string;
  displayName: string;
  qualityLevel: number;
  units: string;
  unitPrice: string;
  total: string;
};

export type InstantBuybackView = {
  enabled: boolean;
  exchangeId: string;
  // Solari per UTC day; 0 means no limit.
  dailyLimit: number;
  revision: string;
  items: InstantBuybackRow[];
  today: { spent: string; units: string; purchases: number };
  lastError: string;
  lastErrorAt: string;
  recent: InstantBuybackPurchase[];
};

export type InstantBuybackSave = { revision: string; enabled: boolean; exchangeId: string; dailyLimit: number; items: InstantBuybackItem[] };

export const instantBuybackApi = {
  get: () => api<InstantBuybackView>("/api/exchange/market/instant-buyback"),
  catalog: (q: string) => api<{ rows: MarketCatalogPickItem[] }>(`/api/exchange/market/instant-buyback/catalog${q ? `?${new URLSearchParams({ q })}` : ""}`),
  save: (payload: InstantBuybackSave) => post<InstantBuybackView>("/api/exchange/market/instant-buyback", payload)
};
