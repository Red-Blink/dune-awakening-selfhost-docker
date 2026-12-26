// Instant Buyback settings: the items an admin wants bought from players right
// after they are listed, each at its own fixed maximum price per unit. This is
// a buy-only list. Nothing here is ever seeded, and it is separate from the Bot
// Items overrides, so an item can be bought without being sold.
//
// This module only reads and writes the file. The runner lives in
// instantBuyback.js; the scheduled buyback (addonJobs.js) reads the list to
// leave these items alone, so one listing never has two buyers.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeExchangeId } from "../addonSeedJob.js";
import { catalogItemIds } from "../adminCatalog.js";
import { validateTemplateId } from "../duneDb/presentation.js";
import { writeJsonAtomic } from "../jsonStore.js";
import { EXCLUDED_NEW_ITEM_CATEGORIES, exchangeIdSet, readMarketVendorCaps, readUnsafeTemplateIds, readVendorOnlyTemplateIds } from "./marketItemOverrides.js";
import { readMarketBotSettings } from "./marketBotSettings.js";

export const INSTANT_BUYBACK_MAX_ITEMS = 500;
export const INSTANT_BUYBACK_PRICE_MAX = 999_999_999;
export const INSTANT_BUYBACK_LIMIT_MAX = 999_999_999_999;
export const INSTANT_BUYBACK_HOURLY_DEFAULT = 100;
export const INSTANT_BUYBACK_HOURLY_MAX = 10_000;

export function instantBuybackPath(config) {
  return resolve(config.repoRoot, "runtime/generated/market-bot", "instant-buyback.json");
}

export function instantBuybackKey(templateId, qualityLevel) {
  return `${templateId}\0${Number(qualityLevel) || 0}`;
}

function defaults() {
  return { enabled: false, exchangeId: "", dailyLimit: 0, hourlyPurchases: INSTANT_BUYBACK_HOURLY_DEFAULT, items: [] };
}

function wholeNumber(value, name, min, max) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function normalizeItem(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Each Instant Buyback item must be an object.");
  const templateId = validateTemplateId(raw.templateId);
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") throw new Error(`${templateId} enabled must be true or false.`);
  return {
    templateId,
    qualityLevel: wholeNumber(raw.qualityLevel ?? 0, `${templateId} grade`, 0, 5),
    price: wholeNumber(raw.price, `${templateId} price`, 1, INSTANT_BUYBACK_PRICE_MAX),
    enabled: raw.enabled !== false
  };
}

function normalizeSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Instant Buyback settings must be a JSON object.");
  if (typeof raw.enabled !== "boolean") throw new Error("Instant Buyback enabled must be true or false.");
  const exchangeId = normalizeExchangeId(raw.exchangeId) ?? "";
  if (!exchangeId && String(raw.exchangeId ?? "").trim()) throw new Error("Instant Buyback exchangeId must be a positive whole number.");
  if (raw.enabled && !exchangeId) throw new Error("Select an exchange before turning Instant Buyback on.");
  const dailyLimit = wholeNumber(raw.dailyLimit ?? 0, "Daily Solari limit", 0, INSTANT_BUYBACK_LIMIT_MAX);
  if (raw.enabled && !dailyLimit) throw new Error("Set a daily Solari limit before turning Instant Buyback on.");
  if (!Array.isArray(raw.items)) throw new Error("Instant Buyback items must be a list.");
  if (raw.items.length > INSTANT_BUYBACK_MAX_ITEMS) throw new Error(`Instant Buyback can hold at most ${INSTANT_BUYBACK_MAX_ITEMS} items.`);
  const items = raw.items.map(normalizeItem);
  const seen = new Set();
  for (const item of items) {
    const key = instantBuybackKey(item.templateId, item.qualityLevel).toLowerCase();
    if (seen.has(key)) throw new Error(`${item.templateId} is listed twice at the same grade.`);
    seen.add(key);
  }
  return {
    enabled: raw.enabled,
    exchangeId,
    dailyLimit,
    hourlyPurchases: wholeNumber(raw.hourlyPurchases ?? INSTANT_BUYBACK_HOURLY_DEFAULT, "Purchases per hour", 1, INSTANT_BUYBACK_HOURLY_MAX),
    items
  };
}

// Fails closed: a missing, damaged or hand-edited file that does not validate
// buys nothing.
export function readInstantBuyback(config) {
  try {
    return normalizeSettings(JSON.parse(readFileSync(instantBuybackPath(config), "utf8")));
  } catch {
    return defaults();
  }
}

// The restore command atomically replaces this marker outside the restored
// directories. No marker is normal on a host that has never restored a DB.
export function buybackRestoreGeneration(config) {
  try {
    const state = readFileSync(resolve(config.repoRoot, "runtime/backups/.instant-buyback-restore"), "utf8").trim();
    return /^ready [a-zA-Z0-9]{12}$/.test(state) ? state : null;
  } catch (error) {
    return error.code === "ENOENT" ? "" : null;
  }
}

export function checkBuybackRestore(config, expected) {
  const current = buybackRestoreGeneration(config);
  if (current === null || (expected !== undefined && current !== expected)) {
    throw Object.assign(new Error("A database restore interrupted Instant Buyback. Review the restore result and reload before continuing."), { statusCode: 409 });
  }
  return current;
}

export function instantBuybackRevision(settings, generation = "") {
  return createHash("sha256").update(JSON.stringify(settings)).update(generation ?? "pending").digest("hex");
}

// Schematics the game's vendor sells only for Processed Ice or House Scrip.
// Buying them would turn Ice or Scrip into Solari, so they need the same switch
// as in the scheduled buyback.
export function vendorOnlyBlockedIds(config) {
  return exchangeIdSet(readMarketBotSettings(config).vendorOnlyBuyback ? [] : readVendorOnlyTemplateIds(config.repoRoot));
}

// Recheck saved entries against the current catalog as well as the exclusion
// lists. An update can retire or reclassify an item without changing its ID.
export function instantBuybackEligibility(config) {
  const catalog = catalogItemIds(config.repoRoot);
  const blocked = exchangeIdSet(readUnsafeTemplateIds(config.repoRoot));
  const vendorOnly = vendorOnlyBlockedIds(config);
  const excluded = (entry) => EXCLUDED_NEW_ITEM_CATEGORIES.has(String(entry.category || "").toLowerCase());
  return {
    catalog, blocked, vendorOnly, excluded,
    allows(id) {
      const entry = catalog.get(id);
      return Boolean(entry && !excluded(entry) && !blocked.has(id) && !vendorOnly.has(id));
    }
  };
}

// Checks a change without writing it, so a backup is only taken for settings
// that can be saved.
export function checkInstantBuyback(config, payload) {
  const next = normalizeSettings(payload);
  const known = new Set(readInstantBuyback(config).items.map((item) => item.templateId));
  const { catalog, blocked, vendorOnly, excluded } = instantBuybackEligibility(config);
  for (const { templateId, enabled } of next.items) {
    // A saved item that a later game update blocks may stay in the list while
    // it is off, so it never stops the admin from saving the other items.
    if (!enabled && known.has(templateId)) continue;
    if (blocked.has(templateId)) throw new Error(`${templateId} cannot be traded on the Exchange, so the bot cannot buy it. Turn it off or remove it.`);
    if (vendorOnly.has(templateId)) {
      throw new Error(`${templateId} is sold by a vendor only for Processed Ice or House Scrip. Turn on Buy Back Vendor-Only Schematics in the Market Bot settings first, or turn it off or remove it here.`);
    }
    const entry = catalog.get(templateId);
    if (!entry) throw new Error(`${templateId} was not found in the item catalog.`);
    if (excluded(entry)) {
      throw new Error(`${templateId} is in a category that cannot be bought on the Exchange.`);
    }
  }
  return next;
}

export function saveInstantBuyback(config, payload) {
  const next = checkInstantBuyback(config, payload);
  writeJsonAtomic(instantBuybackPath(config), next);
  return next;
}

// The items Instant Buyback is really buying on this exchange, at the price it
// really pays: the saved maximum, kept below a known vendor price. The runner
// buys from this list and the scheduled buyback leaves it alone. Empty while Instant Buyback is off or runs
// on another exchange.
export function activeInstantBuybackItems(config, exchangeId = "") {
  const settings = readInstantBuyback(config);
  if (!settings.enabled || (exchangeId && settings.exchangeId !== String(exchangeId))) return [];
  const active = settings.items.filter((item) => item.enabled);
  if (!active.length) return [];
  const { allows } = instantBuybackEligibility(config);
  const vendorCaps = readMarketVendorCaps(config.repoRoot);
  return active
    .filter((item) => allows(item.templateId))
    .map((item) => ({ ...item, price: Math.min(item.price, vendorCaps.get(instantBuybackKey(item.templateId, item.qualityLevel)) ?? Infinity) }))
    .filter((item) => item.price > 0);
}
