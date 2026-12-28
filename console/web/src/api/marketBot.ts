import { api, apiDownload, post } from "./client";

// First-class Market Bot (console-managed NPC market seeding and buyback).
// Exchange ids are PostgreSQL BIGINTs that can exceed Number.MAX_SAFE_INTEGER,
// so they travel as decimal strings end-to-end.

export type MarketPriceBasis = "seeded" | "average" | "lowest";

// How the seed run prices standalone augment items (always listed as
// bottom-of-range rolls): "discounted" undercuts their schematics at half
// price, "original" keeps the seed plan's own augment item prices.
export type MarketAugmentPricing = "discounted" | "original";

// Per-category price multipliers (1-5x, 1 = no change) layered on top of the
// schedule's base priceMultiplier: augments & augment schematics, ranked
// (grade 1-5) armor, and ranked weapons.
export type MarketCategoryMultipliers = {
  augmentMultiplier: number;
  rankedArmorMultiplier: number;
  rankedWeaponMultiplier: number;
};

export type MarketBuybackSchedule = MarketCategoryMultipliers & {
  enabled: boolean;
  intervalMinutes: number;
  exchangeId: string;
  priceMultiplier: number;
  buybackPercent: number;
  buybackPriceBasis: MarketPriceBasis;
  maxBuys: number;
  source: "addon" | "console";
  lastRunAt: string;
  lastRunStatus: string;
  lastRunDetail: string;
  nextRunAt: string;
};

export type CommodityStackItem = {
  templateId: string;
  label: string;
  group: string;
  stackSize: number;
};

export type CommodityStackGroup = {
  id: string;
  label: string;
};

export type MarketSeedSchedule = MarketCategoryMultipliers & {
  enabled: boolean;
  intervalMinutes: number;
  exchangeId: string;
  priceMultiplier: number;
  augmentPricing: MarketAugmentPricing;
  commodityStacks: Record<string, number>;
  source: "addon" | "console";
  lastRunAt: string;
  lastRunStatus: string;
  lastRunDetail: string;
  nextRunAt: string;
};

export type MarketBotStatus = {
  canWrite?: boolean;
  capabilities: { exchangeMarket?: boolean } & Record<string, unknown>;
  plan: { available: boolean; source: "addon" | "bundled" | "custom" | null; rows: number; panelVersion: string; generatedAt: string; id?: string; name?: string };
  plans?: { activePlanId: string; items: MarketSeedPlanInfo[] };
  buyback: MarketBuybackSchedule;
  seed: MarketSeedSchedule;
  settings?: MarketBotSettings;
  contentPacks?: MarketContentPack[];
  /** Whether the game's Exchange exclusion list is in force: ok, degraded (last good list kept) or unavailable. */
  exchangeExclusions?: { state: "ok" | "degraded" | "unavailable"; usingLastGood: boolean; problem: string; gameBuild: string; gameCount: number };
  commodityStackCatalog?: CommodityStackItem[];
  commodityStackGroups?: CommodityStackGroup[];
  reason?: string;
};

export type MarketBotSettings = {
  safetyBackups: boolean;
  contentPacks?: string[];
  vendorOnlyBuyback?: boolean;
};

// Optional content in the bundled plan, left out until switched on.
export type MarketContentPack = {
  id: string;
  label: string;
  items: number;
  enabled: boolean;
};

// Server-checked phrase required to turn safety backups off.
export const MARKET_BOT_DISABLE_BACKUPS_PHRASE = "DISABLE MARKET BOT BACKUPS";

export type MarketSeedPlanInfo = {
  id: string;
  name: string;
  source: "bundled" | "addon" | "custom";
  readOnly: boolean;
  rows: number;
  panelVersion?: string;
  generatedAt?: string;
  active: boolean;
};

export type MarketSeedPlanImportResult = {
  id: string;
  name: string;
  rows: number;
  active: boolean;
  plans?: { activePlanId: string; items: MarketSeedPlanInfo[] };
  /** Rows the Exchange never carries that the import left out. */
  warnings?: string[];
};

export type MarketExchange = {
  exchangeId: string;
  // The game's internal name, such as HarkoVillage_EX. Empty when unknown.
  name?: string;
  // Open player listings, without payments that are still to be collected.
  playerListings?: number;
  isGlobal: boolean;
  accessPoints: number;
  orderCount: number;
  botOrders: number;
  playerOrders: number;
};

export type MarketProbeResult = MarketCategoryMultipliers & {
  eligible: number;
  playerListings: number;
  knownListings: number;
  aboveThreshold: number;
  unknownTemplate: number;
  invalidPriceOrStack: number;
  exchangeId: string;
  priceMultiplier: number;
  buybackPercent: number;
  buybackPriceBasis: MarketPriceBasis;
  maxBuys: number;
};

export type MarketRunResult = {
  status: string;
  detail?: string;
  // true when the run wrote without a safety backup (disabled in settings)
  backupSkipped?: boolean;
  exchangeId?: string;
  // buyback run
  eligible?: number;
  purchased?: number;
  totalUnits?: string;
  totalSolari?: string;
  // seed run
  listingCount?: string;
  // unseed run
  removedListings?: string;
  removedItems?: string;
  schedule?: MarketBuybackSchedule | MarketSeedSchedule;
};

export type MarketBuybackLogEntry = {
  orderId: string;
  templateId: string;
  displayName: string;
  qualityLevel: string;
  itemPrice: string;
  stackSize: string;
  maxUnitPrice: string;
  resultCode: number;
  resultHex: string;
  resultLabel: string;
  detail: string;
};

export type MarketBuybackLogBatch = {
  source: string;
  exchangeId: string;
  at: string;
  note: string;
  summary: string;
  buybackPercent?: number | null;
  buybackPriceBasis?: string;
  maxBuys?: number | null;
  truncatedFrom?: number;
  entries: MarketBuybackLogEntry[];
};

export type MarketBuybackLog = {
  batches: MarketBuybackLogBatch[];
  entries?: MarketBuybackLogEntry[];
  exchangeId?: string;
  removed?: number;
};

export const marketBotApi = {
  status: () => api<MarketBotStatus>("/api/exchange/market"),
  exchanges: () => api<{ rows: MarketExchange[]; capabilities: { exchangeMarket?: boolean } }>("/api/exchange/market/exchanges"),
  probeBuyback: (overrides: Partial<{ exchangeId: string; priceMultiplier: number; buybackPercent: number; buybackPriceBasis: MarketPriceBasis; maxBuys: number } & MarketCategoryMultipliers> = {}) =>
    post<MarketProbeResult>("/api/exchange/market/buyback/probe", overrides),
  buybackLog: () => api<MarketBuybackLog>("/api/exchange/market/buyback/log"),
  refreshBuybackLog: (overrides: Partial<{ exchangeId: string; priceMultiplier: number; buybackPercent: number; buybackPriceBasis: MarketPriceBasis; maxBuys: number } & MarketCategoryMultipliers> = {}) =>
    post<MarketBuybackLog>("/api/exchange/market/buyback/log", overrides),
  clearBuybackLog: () => post<MarketBuybackLog>("/api/exchange/market/buyback/log/clear", {}),
  saveBuybackSchedule: (schedule: Partial<MarketBuybackSchedule>) => post<MarketBuybackSchedule>("/api/exchange/market/buyback/schedule", schedule),
  saveSeedSchedule: (schedule: Partial<MarketSeedSchedule>) => post<MarketSeedSchedule>("/api/exchange/market/seed/schedule", schedule),
  runBuyback: () => post<MarketRunResult>("/api/exchange/market/buyback/run", {}),
  runSeed: () => post<MarketRunResult>("/api/exchange/market/seed/run", {}),
  // Remove the bot's NPC listings from one exchange without reseeding.
  unseed: (payload: { exchangeId?: string } = {}) => post<MarketRunResult>("/api/exchange/market/seed/clear", payload),
  saveSettings: (payload: Partial<MarketBotSettings> & { confirmation?: string }) => post<MarketBotSettings>("/api/exchange/market/settings", payload),
  setActivePlan: (payload: { planId: string }) => post<{ activePlanId: string; items: MarketSeedPlanInfo[] }>("/api/exchange/market/plans/active", payload),
  renamePlan: (payload: { planId: string; name: string }) => post<{ activePlanId: string; items: MarketSeedPlanInfo[] }>("/api/exchange/market/plans/name", payload),
  savePlanAs: (payload: { planId: string; name: string }) => post<MarketSeedPlanImportResult>("/api/exchange/market/plans/save-as", payload),
  downloadPlanCsv: (planId: string) => apiDownload(`/api/exchange/market/plans/csv?planId=${encodeURIComponent(planId)}`),
  uploadPlanCsv: (form: FormData) => api<MarketSeedPlanImportResult>("/api/exchange/market/plans/csv", { method: "POST", body: form })
};
