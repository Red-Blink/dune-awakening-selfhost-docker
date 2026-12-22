// Per-item Market Bot catalog overrides: an admin-editable layer on top of the
// bundled, read-only runtime/data/market-seed-plan.json. Overrides can disable
// a bundled row, reprice it, or change its listing count; newItems adds a row
// the bundled plan does not have at all, sourced only from
// runtime/data/admin-items.json (never free text) so the bot can never be
// pointed at a template id that does not exist anywhere in the catalog.
//
// This module intentionally has no dependency on addonSeedJob.js/addonJobs.js
// (only server.js and those two modules import it) so loadMarketSeedPlan's
// merge call and this module's own file I/O never form an import cycle. The
// unsafe-ids lookup below duplicates the few lines of plan-path resolution
// addonSeedJob.js already duplicates into addonJobs.js for the same reason.

import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { writeJsonAtomic, clampInt } from "../jsonStore.js";
import { applyExchangeCategoryToSeedRow } from "./exchangeCategoryMask.js";
import { validateTemplateId } from "../duneDb/presentation.js";
import { MARKET_CONTENT_PACKS, marketSupportsBloodAndIce } from "./marketContentPacks.js";
import { installedWorldBuild } from "./installedGameBuild.js";
import { readMarketBotSettings } from "./marketBotSettings.js";
import { listCatalogItems } from "../adminCatalog.js";

const seedPlanFileCache = new Map();

function readSeedPlanCached(path) {
  let stat;
  try {
    stat = statSync(path, { bigint: true });
  } catch {
    return JSON.parse(readFileSync(path, "utf8"));
  }
  const stamp = `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
  const cached = seedPlanFileCache.get(path);
  if (cached && cached.stamp === stamp) return cached.plan;
  const plan = JSON.parse(readFileSync(path, "utf8"));
  const unsafeIds = Array.isArray(plan?.unsafe_template_ids) ? plan.unsafe_template_ids.map(String) : [];
  const baseTemplateIds = [...new Set((Array.isArray(plan?.rows) ? plan.rows : [])
    .map((row) => String(row?.template_id ?? row?.templateId ?? "").trim())
    .filter(Boolean))];
  const contentByTemplate = new Map();
  for (const row of Array.isArray(plan?.rows) ? plan.rows : []) {
    if (row?.content) contentByTemplate.set(String(row.template_id ?? row.templateId ?? "").trim(), String(row.content));
  }
  if (seedPlanFileCache.size > 16) seedPlanFileCache.clear();
  seedPlanFileCache.set(path, { stamp, plan, unsafeIds, baseTemplateIds, contentByTemplate });
  return plan;
}

const OVERRIDES_PATH = "runtime/generated/market-bot/items.json";

// Categories from admin-items.json that must never appear in the "add item"
// picker: not sellable market items (buildings/contracts) or not physical
// items at all (emotes).
export const EXCLUDED_NEW_ITEM_CATEGORIES = new Set(["buildings", "contracts", "emotes"]);

const PRICE_MIN = 1;
const PRICE_MAX = 999999999;
const LISTINGS_MIN = 1;
const LISTINGS_MAX = 99;

function overridesFile(repoRoot) {
  return resolve(repoRoot, OVERRIDES_PATH);
}

function emptyState() {
  return { overrides: {}, newItems: {} };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// overrides is nested { templateId: { qualityLevel: {enabled?, price?, listings?} } }
// -- the same template id can carry a different price at every grade (Q0..Q5
// each have their own row in the bundled plan), so a template-only key would
// silently apply one edit to every grade of that item at once.
export function readMarketItemOverrides(repoRoot) {
  const file = overridesFile(repoRoot);
  if (!existsSync(file)) return emptyState();
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const overrides = {};
    if (isPlainObject(raw?.overrides)) {
      for (const [templateId, byQuality] of Object.entries(raw.overrides)) {
        if (!isPlainObject(byQuality)) continue;
        overrides[templateId] = { ...byQuality };
      }
    }
    const newItems = isPlainObject(raw?.newItems) ? raw.newItems : {};
    return { overrides, newItems };
  } catch {
    return emptyState();
  }
}

export function getOverrideRow(overrideMap, templateId, qualityLevel) {
  return overrideMap?.[templateId]?.[String(qualityLevel)];
}

// An imported plan can carry enabled:false; an explicit editor override wins.
export function isRowEnabled(overrideMap, row) {
  return (getOverrideRow(overrideMap, row.templateId, row.qualityLevel)?.enabled ?? row.enabled) !== false;
}

function planRowKeys(plan) {
  return new Set((plan.rows || []).map((row) => `${row.templateId}\0${row.qualityLevel}`));
}

// A plan built from an export already holds the added items as rows; skip the
// newItems copy so the same item and grade is never listed twice.
export function newItemKey(templateId, item) {
  return `${templateId}\0${Number(item?.qualityLevel) || 0}`;
}

function resolveSeedPlanFile(repoRoot) {
  const bundled = resolve(repoRoot, "runtime/data/market-seed-plan.json");
  if (existsSync(bundled)) return bundled;
  const addonFallback = resolve(repoRoot, "runtime/addons/installed/eda-exchange-bot/web/market-seed-plan.json");
  return existsSync(addonFallback) ? addonFallback : null;
}

// Items the Exchange must never carry. One source for every Exchange path (Market Bot seed and buyback, new items, the
// market item picker, CSV plans, the bot item rows): what the GAME keeps off the Exchange (items tagged
// Items.ExcludeFromExchange or Items.HideFromExchange), as a generated id list, plus the Console's own additions.
// Give, fill and add are not Exchange paths and never read this.
//
// The Console additions are built in, so a missing or damaged data file cannot open the hole: Processed Ice is a
// currency, and Solari is the main currency (the game already tags it; it is listed here too so the rule does not
// depend on the game data). A test fails if this list and the file's consoleAdditions differ. Glacial Ice is a farmed
// resource, not a currency, and is not excluded here (the shipped bot plan still leaves it out on its own).
export const CONSOLE_EXCHANGE_ADDITION_IDS = Object.freeze(["ProcessedIce", "SolarisCoin"]);
const EXCHANGE_EXCLUSIONS_FILE = "runtime/data/market-exchange-exclusions.json";
const EXCHANGE_EXCLUSIONS_LABEL = "market-exchange-exclusions.json";
const exchangeExclusionsCache = new Map();

// Where a warning about the list goes. A test replaces warn; nothing else should.
export const exchangeExclusionLog = { warn: (message) => console.warn(message) };

function idList(value, field, { optional = false } = {}) {
  if (value === undefined && optional) return [];
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !id.trim())) {
    throw new Error(`${EXCHANGE_EXCLUSIONS_LABEL} has no valid "${field}" list (expected a list of item ids)`);
  }
  return value.map((id) => id.trim());
}

// Throws on any wrong shape, so a half-written or hand-damaged file is never read as a smaller list.
function parseExchangeExclusions(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${EXCHANGE_EXCLUSIONS_LABEL} is not readable JSON (truncated or damaged)`);
  }
  if (!isPlainObject(data)) throw new Error(`${EXCHANGE_EXCLUSIONS_LABEL} is not an object`);
  const additions = data.consoleAdditions === undefined ? [] : data.consoleAdditions;
  if (!Array.isArray(additions) || additions.some((entry) => !isPlainObject(entry) || typeof entry.id !== "string" || !entry.id.trim())) {
    throw new Error(`${EXCHANGE_EXCLUSIONS_LABEL} has no valid "consoleAdditions" list`);
  }
  const game = idList(data.game, "game");
  const count = data.provenance?.gameCount;
  if (!game.length || new Set(game).size !== game.length || (count !== undefined && game.length !== count)) {
    throw new Error(EXCHANGE_EXCLUSIONS_LABEL + " has an incomplete or duplicate game list");
  }
  return {
    game,
    gameGrantIds: idList(data.gameGrantIds, "gameGrantIds", { optional: true }),
    console: additions.map((entry) => entry.id.trim()),
    build: typeof data.provenance?.gameBuild === "string" ? data.provenance.gameBuild : ""
  };
}

// The list as it is now. A file that cannot be read or has the wrong shape never replaces a list that was read
// before: the last good one stays in force and the problem is kept for the status and logged once. With no good list
// yet, only the built-in additions apply (stricter than nothing, never looser than before this list existed).
function loadExchangeExclusions(repoRoot) {
  const path = resolve(repoRoot, EXCHANGE_EXCLUSIONS_FILE);
  let entry = exchangeExclusionsCache.get(path);
  let stamp;
  try {
    const stat = statSync(path, { bigint: true });
    stamp = `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
  } catch {
    stamp = "missing";
  }
  if (entry && entry.stamp === stamp) return entry;
  if (!entry) {
    if (exchangeExclusionsCache.size > 16) exchangeExclusionsCache.clear();
    entry = { stamp, good: null, problem: "", reported: "" };
    exchangeExclusionsCache.set(path, entry);
  }
  entry.stamp = stamp;
  if (stamp === "missing") {
    entry.problem = `${EXCHANGE_EXCLUSIONS_LABEL} is missing`;
  } else {
    let text = null;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      entry.problem = `${EXCHANGE_EXCLUSIONS_LABEL} could not be read`;
    }
    if (text !== null) {
      try {
        entry.good = parseExchangeExclusions(text);
        entry.problem = "";
      } catch (error) {
        // Only this module's own shape messages reach here (they name the file, never a path).
        entry.problem = error instanceof Error ? error.message : `${EXCHANGE_EXCLUSIONS_LABEL} is damaged`;
      }
    }
  }
  if (entry.problem !== entry.reported) {
    const using = entry.good ? "keeping the last good list" : "only the built-in Processed Ice and Solari rules apply";
    if (entry.problem) exchangeExclusionLog.warn(`[exchange exclusions] ${entry.problem}; ${using}.`);
    else exchangeExclusionLog.warn(`[exchange exclusions] ${EXCHANGE_EXCLUSIONS_LABEL} is readable again.`);
    entry.reported = entry.problem;
  }
  return entry;
}

// For the market bot status: whether the game's list is in force, and why not if it is not.
export function readExchangeExclusionStatus(repoRoot) {
  const entry = loadExchangeExclusions(repoRoot);
  return {
    state: entry.good ? (entry.problem ? "degraded" : "ok") : "unavailable",
    usingLastGood: Boolean(entry.good && entry.problem),
    problem: entry.problem,
    gameBuild: entry.good?.build || "",
    gameCount: entry.good?.game.length || 0
  };
}

// id -> "console" | "game": the built-in additions, plus the game list, its grant ids and the file's additions.
function exchangeExclusionSources(repoRoot) {
  const sources = new Map(CONSOLE_EXCHANGE_ADDITION_IDS.map((id) => [id, "console"]));
  const good = loadExchangeExclusions(repoRoot).good;
  if (good) {
    for (const id of [...good.game, ...good.gameGrantIds]) if (!sources.has(id)) sources.set(id, "game");
    for (const id of good.console) sources.set(id, "console");
  }
  return sources;
}

// Every id the Exchange never carries (the game's list and the Console's additions).
// Template ids are case-insensitive in the game. Keep their original spelling
// for the UI and diagnostics, but compare all Exchange blocklists folded.
export function exchangeIdSet(ids) {
  const folded = new Set(ids.map((id) => String(id).trim().toLowerCase()));
  return { has: (id) => folded.has(String(id).trim().toLowerCase()) };
}

export function readExchangeExclusionIds(repoRoot) {
  return [...exchangeExclusionSources(repoRoot).keys()];
}

// The shared reader for anything that needs the full set (the sweep of listings already on the Exchange, the CSV import):
// the game list, its grant ids and the Console additions, with the same last-good and fail-closed behaviour. Nothing
// else may read runtime/data/market-exchange-exclusions.json (a test enforces it).
export function listExchangeExcludedTemplateIds(repoRoot) {
  return readExchangeExclusionIds(repoRoot);
}

function exchangeExclusionMessage(templateId, source, verb) {
  return source === "game"
    ? `${templateId} is an item the game keeps off the Exchange, so it cannot be ${verb}.`
    : `${templateId} is a currency item that the Exchange never sells, so it cannot be ${verb}.`;
}

// The upstream generator's own blocklist (NPC-only weapon variants, story-unique items, etc.) plus everything the
// Exchange never carries (above) — used here as a hard block, not a warning.
export function readUnsafeTemplateIds(repoRoot) {
  return [...new Set([...readExchangeExclusionIds(repoRoot), ...readPlanUnsafeTemplateIds(repoRoot)])];
}

// What Instant Buyback may not buy. Processed Ice is the one difference from the
// list above: the Console keeps the bot from SELLING it because it is a currency,
// but the game itself lets players list it, and a buy-only list never sells. An
// item the game keeps off the Exchange stays blocked, Processed Ice included if a
// later build tags it.
export function readInstantBuybackBlockedIds(repoRoot) {
  const good = loadExchangeExclusions(repoRoot).good;
  const gameBlocked = exchangeIdSet([...(good?.game || []), ...(good?.gameGrantIds || [])]);
  return readUnsafeTemplateIds(repoRoot).filter((id) => id !== "ProcessedIce" || gameBlocked.has(id));
}

// Only the shipped plan's own unsafe list (NPC-only variants and the like), without the Exchange exclusions.
export function readPlanUnsafeTemplateIds(repoRoot) {
  const path = resolveSeedPlanFile(repoRoot);
  if (!path) return [];
  try {
    readSeedPlanCached(path);
    return [...(seedPlanFileCache.get(path)?.unsafeIds || [])];
  } catch {
    return [];
  }
}

// templateId -> content pack id, from the shipped plan. Keyed by template so a
// custom CSV plan, which has no content column, follows the same switch.
export function readContentByTemplate(repoRoot, { bundledOnly = false } = {}) {
  const path = resolveSeedPlanFile(repoRoot);
  if (!path) return new Map();
  try {
    const plan = readSeedPlanCached(path);
    const content = new Map(seedPlanFileCache.get(path)?.contentByTemplate);
    if (!bundledOnly) {
      // An operator can set custom Solari prices for these schematics
      // while the same Polar Cap content gate still applies.
      for (const templateId of plan?.vendor_pricing?.polar_cap_scrip_or_ice_templates || []) {
        content.set(templateId, "1.6.0");
      }
    }
    return content;
  } catch {
    return new Map();
  }
}

export function readMarketVendorCaps(repoRoot) {
  const path = resolveSeedPlanFile(repoRoot);
  if (!path) return new Map();
  let pricing;
  try {
    pricing = readSeedPlanCached(path)?.vendor_pricing;
  } catch {
    return new Map();
  }
  if (!Number.isSafeInteger(pricing?.world_image_build) || !Array.isArray(pricing.solari_prices)) return new Map();
  const build = installedWorldBuild(repoRoot);
  const compatibleBuilds = pricing.assumed_compatible_world_image_builds;
  const extra = build > 0 && pricing.verified_builds?.[build]?.additional_solari_prices;
  if (build !== pricing.world_image_build && !Array.isArray(extra) &&
      !(build > 0 && Array.isArray(compatibleBuilds) && compatibleBuilds.includes(build))) return new Map();
  const prices = Array.isArray(extra) ? pricing.solari_prices.concat(extra) : pricing.solari_prices;
  return new Map(prices
    .filter(([templateId, grade, price]) => typeof templateId === "string" && templateId &&
      Number.isInteger(grade) && grade >= 0 && grade <= 5 &&
      Number.isSafeInteger(price) && price >= 1)
    .map(([templateId, grade, price]) => [`${templateId}\0${grade}`, price - 1]));
}

// Every template the bot must leave out of reseeds and buyback: the unsafe list
// plus content packs that are switched off.
export function readExcludedTemplateIds(config) {
  const supportsBloodAndIce = marketSupportsBloodAndIce(config.repoRoot);
  const enabled = new Set(supportsBloodAndIce ? readMarketBotSettings(config).contentPacks : []);
  const excluded = readUnsafeTemplateIds(config.repoRoot);
  if (!supportsBloodAndIce) {
    const path = resolveSeedPlanFile(config.repoRoot);
    const legacyUnsafe = path ? readSeedPlanCached(path)?.unsafe_before_1_6 : null;
    if (Array.isArray(legacyUnsafe)) excluded.push(...legacyUnsafe.map(String));
  }
  for (const [templateId, pack] of readContentByTemplate(config.repoRoot)) {
    if (!enabled.has(pack)) excluded.push(templateId);
  }
  return excluded;
}

export function marketContentPackStatus(config) {
  if (!marketSupportsBloodAndIce(config.repoRoot)) return [];
  const enabled = new Set(readMarketBotSettings(config).contentPacks);
  const counts = new Map();
  for (const pack of readContentByTemplate(config.repoRoot, { bundledOnly: true }).values()) counts.set(pack, (counts.get(pack) || 0) + 1);
  return MARKET_CONTENT_PACKS
    .filter((pack) => counts.has(pack.id))
    .map((pack) => ({ ...pack, items: counts.get(pack.id), enabled: enabled.has(pack.id) }));
}

// Polar Cap schematics whose native vendor takes only Processed Ice or House
// Scrip. Their bundled rows start switched off; buyback leaves them out unless
// the operator also allows it, since players could otherwise turn Scrip or Ice
// into Solari. Keyed by template so custom plans and added items follow suit.
export function readVendorOnlyTemplateIds(repoRoot) {
  const path = resolveSeedPlanFile(repoRoot);
  if (!path) return [];
  try {
    const list = readSeedPlanCached(path)?.vendor_pricing?.polar_cap_scrip_or_ice_templates;
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

// New items are additions to the bundled plan, not another way to edit an
// existing row. Keep this check on the server: the picker is only a convenience
// and API clients can submit save payloads directly.
export function readBaseMarketTemplateIds(repoRoot) {
  const path = resolveSeedPlanFile(repoRoot);
  if (!path) return [];
  try {
    readSeedPlanCached(path);
    const cached = seedPlanFileCache.get(path);
    return [
      ...(cached?.baseTemplateIds || []),
      ...(cached?.plan?.vendor_pricing?.polar_cap_scrip_or_ice_templates || [])
    ];
  } catch {
    return [];
  }
}

function findCatalogEntry(repoRoot, templateId) {
  try {
    const items = JSON.parse(readFileSync(resolve(repoRoot, "runtime/data/admin-items.json"), "utf8"));
    return Array.isArray(items) ? items.find(item => String(item?.id || '') === templateId) || null : null;
  } catch {
    return null;
  }
}

function normalizeOverrideRow(raw) {
  const out = {};
  if (raw?.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean") throw new Error("Item override 'enabled' must be true or false.");
    out.enabled = raw.enabled;
  }
  if (raw?.price !== undefined) {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price < PRICE_MIN || price > PRICE_MAX) throw new Error("Item override price must be a positive number.");
    out.price = Math.trunc(price);
  }
  if (raw?.listings !== undefined) {
    const listings = Number(raw.listings);
    if (!Number.isInteger(listings) || listings < LISTINGS_MIN || listings > LISTINGS_MAX) {
      throw new Error(`Item override listings must be an integer from ${LISTINGS_MIN} to ${LISTINGS_MAX}.`);
    }
    out.listings = listings;
  }
  return out;
}

function normalizeNewItemRow(raw, templateId, catalogEntry) {
  const price = Number(raw?.price);
  if (!Number.isFinite(price) || price < PRICE_MIN || price > PRICE_MAX) throw new Error(`New item ${templateId} price must be a positive number.`);
  const listings = Number(raw?.listings);
  if (!Number.isInteger(listings) || listings < LISTINGS_MIN || listings > LISTINGS_MAX) {
    throw new Error(`New item ${templateId} listings must be an integer from ${LISTINGS_MIN} to ${LISTINGS_MAX}.`);
  }
  const durabilityMax = clampInt(raw?.durabilityMax, 100, 100, 200);
  const kind = String(raw?.kind || "equippable").slice(0, 40);
  const categorized = applyExchangeCategoryToSeedRow({
    templateId,
    categoryMask: Math.trunc(Number(raw?.categoryMask) || 0),
    categoryDepth: clampInt(raw?.categoryDepth, 1, 0, 4),
    kind
  });
  return {
    name: String(raw?.name || catalogEntry.name || templateId).slice(0, 200),
    category: String(catalogEntry.category || "misc").toLowerCase(),
    qualityLevel: clampInt(raw?.qualityLevel, 0, 0, 5),
    categoryDepth: categorized.categoryDepth,
    categoryMask: categorized.categoryMask,
    kind,
    stackSize: Math.max(1, Math.trunc(Number(raw?.stackSize) || 1)),
    price: Math.trunc(price),
    listings,
    enabled: raw?.enabled !== false,
    durabilityMax,
    durabilityCur: Math.min(clampInt(raw?.durabilityCur ?? durabilityMax, durabilityMax, 100, 200), durabilityMax),
    addedAt: new Date().toISOString()
  };
}

export function saveMarketItemOverrides(repoRoot, payload = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Bot item overrides payload must be a JSON object.");
  }
  const unsafeSet = exchangeIdSet(readUnsafeTemplateIds(repoRoot));
  const exclusionSources = new Map([...exchangeExclusionSources(repoRoot)].map(([id, source]) => [id.toLowerCase(), source]));
  const baseTemplateIds = new Set(readBaseMarketTemplateIds(repoRoot));
  const previous = readMarketItemOverrides(repoRoot);
  const nextOverrides = {};
  for (const [templateId, byQuality] of Object.entries(previous.overrides)) nextOverrides[templateId] = { ...byQuality };
  const nextNewItems = { ...previous.newItems };

  if (payload.overrides !== undefined && !isPlainObject(payload.overrides)) {
    throw new Error("overrides must be an object of templateId to {qualityLevel: patch}.");
  }
  for (const [rawId, byQuality] of Object.entries(payload.overrides || {})) {
    const templateId = validateTemplateId(rawId);
    // An old override for an excluded or unsafe id can be cleared (an empty patch) but never set again.
    const source = exclusionSources.get(templateId.toLowerCase());
    const blocked = source
      ? exchangeExclusionMessage(templateId, source, "edited")
      : (unsafeSet.has(templateId) ? `${templateId} is flagged unsafe and cannot be edited.` : "");
    if (!isPlainObject(byQuality)) throw new Error(`Item override for ${templateId} must be an object keyed by quality level.`);
    for (const [rawQuality, rawRow] of Object.entries(byQuality)) {
      const qualityLevel = clampInt(rawQuality, -1, -1, 5);
      if (qualityLevel < 0 || String(qualityLevel) !== String(rawQuality).trim()) {
        throw new Error(`${templateId} has an invalid quality level override key: ${rawQuality}.`);
      }
      const normalized = normalizeOverrideRow(rawRow);
      if (blocked && Object.keys(normalized).length > 0) throw new Error(blocked);
      const key = String(qualityLevel);
      if (Object.keys(normalized).length === 0) {
        if (nextOverrides[templateId]) {
          delete nextOverrides[templateId][key];
          if (Object.keys(nextOverrides[templateId]).length === 0) delete nextOverrides[templateId];
        }
      } else {
        nextOverrides[templateId] = { ...nextOverrides[templateId], [key]: { ...nextOverrides[templateId]?.[key], ...normalized } };
      }
    }
  }

  for (const [rawId, rawRow] of Object.entries(payload.newItems || {})) {
    const templateId = validateTemplateId(rawId);
    const source = exclusionSources.get(templateId.toLowerCase());
    if (source) throw new Error(exchangeExclusionMessage(templateId, source, "added"));
    if (unsafeSet.has(templateId)) throw new Error(`${templateId} is flagged unsafe and cannot be added.`);
    if (baseTemplateIds.has(templateId)) throw new Error(`${templateId} is already in the base catalog; edit it there instead of adding it as new.`);
    const catalogEntry = findCatalogEntry(repoRoot, templateId);
    if (!catalogEntry) throw new Error(`${templateId} was not found in the item catalog.`);
    const category = String(catalogEntry.category || "").toLowerCase();
    if (EXCLUDED_NEW_ITEM_CATEGORIES.has(category)) {
      throw new Error(`${templateId} is in an excluded category (${category}) and cannot be added.`);
    }
    if (!isPlainObject(rawRow)) throw new Error(`New item ${templateId} must be an object.`);
    const existing = Object.hasOwn(nextNewItems, templateId) ? nextNewItems[templateId] : undefined;
    const normalized = normalizeNewItemRow({ ...existing, ...rawRow }, templateId, catalogEntry);
    nextNewItems[templateId] = { ...normalized, addedAt: existing?.addedAt || normalized.addedAt };
  }

  for (const rawId of Array.isArray(payload.removedNewItems) ? payload.removedNewItems : []) {
    delete nextNewItems[validateTemplateId(rawId)];
  }

  const next = { overrides: nextOverrides, newItems: nextNewItems };
  writeJsonAtomic(overridesFile(repoRoot), next, 0o600);
  return next;
}

function newItemStatsJson(durCur, durMax) {
  return JSON.stringify({
    FItemStackAndDurabilityStats: [[], {
      CurrentDurability: durCur,
      MaxDurability: durMax,
      DecayedMaxDurability: durMax
    }]
  });
}

// Applies overrides to the full seed-run row shape from addonSeedJob.js's
// loadMarketSeedPlan (templateId/stackSize/price/categoryMask/categoryDepth/
// qualityLevel/kind/listings/itemStats). A disabled row (explicit override,
// enabled:false plan row, or unsafe id) is dropped entirely, matching what the old commodityStacks-only
// override could never do for anything outside its ~30-item allowlist.
export function mergeMarketSeedPlanWithOverrides(plan, overrides, unsafeIds = []) {
  const unsafeSet = exchangeIdSet([...unsafeIds, ...CONSOLE_EXCHANGE_ADDITION_IDS]);
  const overrideMap = overrides?.overrides || {};
  const newItems = overrides?.newItems || {};
  const planKeys = planRowKeys(plan);
  const rows = (plan.rows || [])
    .filter((row) => !unsafeSet.has(row.templateId))
    .filter((row) => isRowEnabled(overrideMap, row))
    .map(({ enabled: _enabled, ...row }) => {
      const o = getOverrideRow(overrideMap, row.templateId, row.qualityLevel);
      if (!o) return row;
      return { ...row, price: o.price ?? row.price, listings: o.listings ?? row.listings };
    });
  for (const [templateId, item] of Object.entries(newItems)) {
    if (unsafeSet.has(templateId) || item.enabled === false || planKeys.has(newItemKey(templateId, item))) continue;
    const categorized = applyExchangeCategoryToSeedRow({
      templateId,
      stackSize: item.stackSize,
      price: item.price,
      categoryMask: item.categoryMask,
      categoryDepth: item.categoryDepth,
      qualityLevel: item.qualityLevel,
      kind: item.kind,
      listings: item.listings,
      itemStats: newItemStatsJson(item.durabilityCur, item.durabilityMax)
    });
    rows.push(categorized);
  }
  return { ...plan, rows };
}

// Same idea for addonJobs.js's loadBuybackSeedPlan, whose rows are a smaller
// shape (no stackSize/listings/itemStats — buyback only needs a reference
// price per template+grade). Listings overrides don't apply here; only price
// and enabled/disable matter for a buyback cap.
export function mergeBuybackSeedPlanWithOverrides(plan, overrides, unsafeIds = []) {
  const unsafeSet = exchangeIdSet([...unsafeIds, ...CONSOLE_EXCHANGE_ADDITION_IDS]);
  const overrideMap = overrides?.overrides || {};
  const newItems = overrides?.newItems || {};
  const planKeys = planRowKeys(plan);
  const disabledGrades = [];
  const rows = (plan.rows || [])
    .filter((row) => !unsafeSet.has(row.templateId))
    .filter((row) => {
      if (isRowEnabled(overrideMap, row)) return true;
      disabledGrades.push([row.templateId, row.qualityLevel]);
      return false;
    })
    .map(({ enabled: _enabled, ...row }) => {
      const o = getOverrideRow(overrideMap, row.templateId, row.qualityLevel);
      if (!o || o.price === undefined) return row;
      return { ...row, price: o.price };
    });
  for (const [templateId, item] of Object.entries(newItems)) {
    if (unsafeSet.has(templateId) || planKeys.has(newItemKey(templateId, item))) continue;
    if (item.enabled === false) {
      disabledGrades.push([templateId, item.qualityLevel]);
      continue;
    }
    rows.push({
      templateId,
      displayName: item.name,
      price: item.price,
      qualityLevel: item.qualityLevel,
      categoryMask: applyExchangeCategoryToSeedRow({
        templateId,
        categoryMask: item.categoryMask,
        categoryDepth: item.categoryDepth,
        kind: item.kind
      }).categoryMask,
      kind: item.kind
    });
  }
  return { ...plan, rows, disabledGrades };
}

// Picker results for the "add item" flow: the admin-items.json catalog minus
// excluded categories and anything the upstream generator flagged unsafe.
export function listBotItemCatalogPickerItems(repoRoot, { q = "", category = "" } = {}) {
  const unsafe = exchangeIdSet(readUnsafeTemplateIds(repoRoot));
  const baseTemplateIds = new Set(readBaseMarketTemplateIds(repoRoot));
  const safeCategory = String(category || "").trim().toLowerCase();
  return listCatalogItems(repoRoot, { q, limit: 3000 })
    .filter((item) => !EXCLUDED_NEW_ITEM_CATEGORIES.has(String(item.category || "").toLowerCase()))
    .filter((item) => !unsafe.has(item.id))
    .filter((item) => !baseTemplateIds.has(item.id))
    .filter((item) => !safeCategory || String(item.category || "").toLowerCase() === safeCategory);
}
