import type { MarketBotItemRow, MarketItemsSavePayload } from "../../api/marketBotItems";
import { roundInGamePrice } from "./format";

export const PRICE_MAX = 999_999_999;
export const LISTINGS_MAX = 99;

export type ItemValues = { price: number; listings: number; enabled: boolean };
export type ItemDraft = Partial<ItemValues>;
// Unsaved work on the bot's catalog. `drafts` holds only values that differ from
// the saved row, keyed by item and grade, because each grade has its own price.
export type BotItemEdits = { drafts: Record<string, ItemDraft>; added: MarketBotItemRow[]; removed: string[] };
export const NO_EDITS: BotItemEdits = { drafts: {}, added: [], removed: [] };

export function rowKey(row: Pick<MarketBotItemRow, "templateId" | "qualityLevel">) {
  return `${row.templateId}::${row.qualityLevel}`;
}

export function valuesOf(row: MarketBotItemRow, edits: BotItemEdits): ItemValues {
  return { price: row.price, listings: row.listings, enabled: row.enabled, ...edits.drafts[rowKey(row)] };
}

export function editCount(edits: BotItemEdits) {
  const added = new Set(edits.added.map(rowKey));
  return edits.added.length + edits.removed.length + Object.keys(edits.drafts).filter((key) => !added.has(key)).length;
}

// Only items an admin added can be removed. A custom plan may list other grades
// of the same template, and those stay.
export function isRemoved(row: MarketBotItemRow, edits: BotItemEdits) {
  return row.isNew && edits.removed.includes(row.templateId);
}

export function isEdited(row: MarketBotItemRow, edits: BotItemEdits) {
  return Boolean(edits.drafts[rowKey(row)]) || isRemoved(row, edits) || edits.added.includes(row);
}

export function applyDraft(edits: BotItemEdits, rows: MarketBotItemRow[], patchOf: (row: MarketBotItemRow) => ItemDraft): BotItemEdits {
  const drafts = { ...edits.drafts };
  for (const row of rows) {
    if (row.unsafe) continue;
    const key = rowKey(row);
    const next = { ...drafts[key], ...patchOf(row) };
    const changed = Object.fromEntries(Object.entries(next).filter(([field, value]) => value !== row[field as keyof ItemValues])) as ItemDraft;
    if (Object.keys(changed).length) drafts[key] = changed;
    else delete drafts[key];
  }
  return { ...edits, drafts };
}

export function planValues(row: MarketBotItemRow): ItemDraft {
  return row.planPrice === undefined ? {} : { price: row.planPrice, listings: row.planListings, enabled: row.planEnabled };
}

export function differsFromPlan(row: MarketBotItemRow, values: ItemValues) {
  return row.planPrice !== undefined && (values.price !== row.planPrice || values.listings !== row.planListings || values.enabled !== row.planEnabled);
}

export function dropEdits(edits: BotItemEdits, row: MarketBotItemRow): BotItemEdits {
  const drafts = { ...edits.drafts };
  delete drafts[rowKey(row)];
  return {
    drafts,
    added: edits.added.filter((item) => item !== row),
    removed: row.isNew ? edits.removed.filter((templateId) => templateId !== row.templateId) : edits.removed
  };
}

// The price players would see, or null when only the server can tell.
export function inGamePrice(row: MarketBotItemRow, price: number) {
  if (row.inGamePrice === undefined) return null;
  if (row.priceFactor === null || row.priceFactor === undefined || price === row.price) return row.inGamePrice;
  return roundInGamePrice(price * row.priceFactor);
}

export function draftsMatchRows(rows: MarketBotItemRow[], edits: BotItemEdits) {
  const available = new Set([...rows, ...edits.added].filter((row) => !row.unsafe).map(rowKey));
  const custom = new Set(rows.filter((row) => row.isNew).map((row) => row.templateId));
  const existing = new Set(rows.map((row) => row.templateId));
  return Object.keys(edits.drafts).every((key) => available.has(key))
    && edits.removed.every((id) => custom.has(id))
    && edits.added.every((row) => !existing.has(row.templateId));
}

export function buildSavePayload(rows: MarketBotItemRow[], edits: BotItemEdits, revision?: string): MarketItemsSavePayload {
  if (!draftsMatchRows(rows, edits)) throw new Error("The market plan changed. Reload the current items before saving.");
  const overrides: NonNullable<MarketItemsSavePayload["overrides"]> = {};
  const newItems: NonNullable<MarketItemsSavePayload["newItems"]> = {};
  const addItem = (row: MarketBotItemRow) => {
    newItems[row.templateId] = { name: row.displayName, ...valuesOf(row, edits), qualityLevel: row.qualityLevel, ...(row.stackSize ? { stackSize: row.stackSize } : {}) };
  };
  edits.added.forEach(addItem);
  for (const row of rows) {
    const draft = edits.drafts[rowKey(row)];
    if (!draft || isRemoved(row, edits)) continue;
    if (row.isNew) {
      addItem(row);
      continue;
    }
    // An empty patch removes the override, so a row set back to the plan
    // follows later plan updates again.
    const back = row.planPrice !== undefined && !differsFromPlan(row, valuesOf(row, edits));
    overrides[row.templateId] = { ...overrides[row.templateId], [String(row.qualityLevel)]: back ? {} : draft };
  }
  return { overrides, newItems, removedNewItems: edits.removed, ...(revision ? { revision } : {}) };
}
