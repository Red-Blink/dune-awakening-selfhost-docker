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
  // Blocked because a vendor sells it only for Processed Ice or House Scrip.
  vendorOnly: boolean;
  // The bot never pays more than this, because a game vendor sells the item for one Solari more.
  vendorCap: number | null;
  // What the bot asks for the item.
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
  // The most the bot would have paid when it bought.
  maxUnitPrice: string;
  total: string;
};

export type InstantBuybackPause = { at: string; reason: "operator" | "burst" | "mismatch" | "restore" };

export type InstantBuybackView = {
  enabled: boolean;
  exchangeId: string;
  // Solari per UTC day. Required while Instant Buyback is on.
  dailyLimit: number;
  // The bot pauses itself after this many purchases within an hour.
  hourlyPurchases: number;
  revision: string;
  items: InstantBuybackRow[];
  // Matching listings on an exchange the bot does not watch.
  elsewhere: { exchangeId: string; listings: number } | null;
  // Whether the spending record in the database can be read. Nothing is bought without it.
  ledger: "ready" | "missing" | "unavailable" | "restore-pending";
  paused: InstantBuybackPause | null;
  // Null while the spending is unknown.
  today: { spent: string; purchases: number; lastHour: number } | null;
  lastError: string;
  lastErrorAt: string;
  recent: InstantBuybackPurchase[];
};

export type InstantBuybackSave = { revision: string; enabled: boolean; exchangeId: string; dailyLimit: number; hourlyPurchases: number; items: InstantBuybackItem[] };

export const instantBuybackApi = {
  get: () => api<InstantBuybackView>("/api/exchange/market/instant-buyback"),
  catalog: (q: string) => api<{ rows: MarketCatalogPickItem[] }>(`/api/exchange/market/instant-buyback/catalog${q ? `?${new URLSearchParams({ q })}` : ""}`),
  purchases: (days: number) => api<{ truncated: boolean; rows: (Omit<InstantBuybackPurchase, "displayName"> & { exchangeId: string; sellerActorId: string })[] }>(`/api/exchange/market/instant-buyback/purchases?days=${days}`),
  pause: () => post<InstantBuybackView>("/api/exchange/market/instant-buyback/pause"),
  resume: () => post<InstantBuybackView>("/api/exchange/market/instant-buyback/resume"),
  save: (payload: InstantBuybackSave) => post<InstantBuybackView>("/api/exchange/market/instant-buyback", payload)
};
