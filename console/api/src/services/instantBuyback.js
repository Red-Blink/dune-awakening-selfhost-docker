// Instant Buyback runner: once a second it asks the database whether a player
// listed one of the chosen items at or below its price, and buys it if so.
//
// It is a separate job from the scheduled buyback on purpose:
// - It takes no safety backup. A backup covers the whole database and takes far
//   longer than a second. Each purchase is one transaction, so a failure rolls
//   back completely.
// - It has its own running flag, so a reseed or its backup does not delay it.
//   Row locks (SKIP LOCKED) keep two buyers off the same listing.

import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { BUYBACK_ORDER_GRADE_SQL, BUYBACK_PREPARE_BOT_SQL, BUYBACK_SETTLE_ORDER_SQL, normalizeExchangeId, sqlLiteral } from "../addonJobs.js";
import { createListedMarketUnitPrice, loadMarketSeedPlan, readSeedSchedule } from "../addonSeedJob.js";
import { itemImagePath, listCatalogItems } from "../adminCatalog.js";
import { audit } from "../audit.js";
import { adminItemMetadata, runSql } from "../duneDb.js";
import { writeJsonAtomic } from "../jsonStore.js";
import { redact } from "../redact.js";
import { activeInstantBuybackItems, instantBuybackKey, instantBuybackPath, instantBuybackRevision, readInstantBuyback } from "./instantBuybackConfig.js";
import { EXCLUDED_NEW_ITEM_CATEGORIES, exchangeIdSet, mergeMarketSeedPlanWithOverrides, readExcludedTemplateIds, readInstantBuybackBlockedIds, readMarketItemOverrides, readMarketVendorCaps } from "./marketItemOverrides.js";

export const INSTANT_BUYBACK_INTERVAL_MS = 1000;
// Vendor prices and blocked items change with a game update, not with a save.
const PLAN_REFRESH_MS = 30_000;
const FAILURE_BACKOFF_MS = 30_000;
// Something matched but could not be claimed. Usually a player is just reading
// the market and the row is free again a moment later, so the next tick tries
// again. Only a listing that stays locked slows the runner down.
const EMPTY_RUNS_BEFORE_BACKOFF = 5;
const EMPTY_RUN_BACKOFF_MS = 5_000;
const MAX_BUYS_PER_RUN = 100;
const RECENT_LIMIT = 50;

function statePath(config) {
  return resolve(config.repoRoot, "runtime/generated/market-bot", "instant-buyback-state.json");
}

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function whole(value) {
  const text = String(value ?? "");
  return /^[0-9]+$/.test(text) ? text : "0";
}

export function readInstantBuybackState(config) {
  let raw = {};
  try { raw = JSON.parse(readFileSync(statePath(config), "utf8")) || {}; } catch { /* no purchases yet */ }
  return {
    day: String(raw.day || ""),
    spentToday: whole(raw.spentToday),
    purchasesToday: Number.isSafeInteger(raw.purchasesToday) ? raw.purchasesToday : 0,
    lastError: String(raw.lastError || ""),
    lastErrorAt: String(raw.lastErrorAt || ""),
    recent: Array.isArray(raw.recent) ? raw.recent.slice(0, RECENT_LIMIT) : []
  };
}

function forDay(state, day) {
  return state.day === day ? state : { ...state, day, spentToday: "0", purchasesToday: 0 };
}

// How many units a listing really holds. A partial sale lowers items.stack_size
// but leaves initial_stack_size as it was, and it raises the order's revision.
// So only an untouched order may use the larger value (some fresh listings keep
// a stale stack_size of 1). On a touched order a 1 can mean either case, so the
// bot leaves that listing alone rather than pay the wrong amount.
const STACK_SQL = `CASE
        WHEN o.revision <= 1 THEN GREATEST(COALESCE(i.stack_size, 0), s.initial_stack_size)
        WHEN i.stack_size > 1 OR s.initial_stack_size <= 1 THEN i.stack_size
        ELSE 0
    END`;

function matchSql(items, exchangeId, budget) {
  const id = normalizeExchangeId(exchangeId);
  if (!id) throw new Error("Instant Buyback requires a valid exchangeId.");
  const values = items.map((item) => `(${sqlLiteral(item.templateId)}::text,${Number(item.qualityLevel)}::bigint,${Number(item.price)}::bigint)`).join(",");
  // Every interpolated value is either a validated BIGINT string, a number that
  // passed the settings validation, or a quoted template id.
  return `FROM (VALUES ${values}) AS p(template_id, quality_level, max_unit_price)
    JOIN dune.dune_exchange_orders o ON o.template_id = p.template_id
    JOIN dune.dune_exchange_sell_orders s ON s.order_id = o.id
    JOIN dune.items i ON i.id = o.item_id
    WHERE o.exchange_id = ${id}
      AND COALESCE(o.is_npc_order, FALSE) = FALSE
      AND ${BUYBACK_ORDER_GRADE_SQL} = p.quality_level
      AND o.item_price > 0 AND o.item_price <= p.max_unit_price
      AND (${STACK_SQL}) > 0${budget === null ? "" : `
      AND o.item_price::numeric * (${STACK_SQL}) <= ${BigInt(budget)}`}`;
}

export function buildInstantBuybackProbeSql(items, exchangeId, budget = null) {
  return `SELECT EXISTS (SELECT 1 ${matchSql(items, exchangeId, budget)}) AS found;`;
}

// budget is what the daily limit still allows, or null for no limit. A listing
// is bought whole or not at all.
export function buildInstantBuybackSql(items, exchangeId, budget = null) {
  return `CREATE TEMP TABLE instant_buy_log (order_id BIGINT PRIMARY KEY, seller_actor_id BIGINT NOT NULL, template_id TEXT NOT NULL, quality_level BIGINT NOT NULL, item_price BIGINT NOT NULL, stack_size BIGINT NOT NULL) ON COMMIT DROP;
DO $$
DECLARE
    v_owner_id BIGINT; v_partition_id BIGINT; v_log_order_id BIGINT; v_balance BIGINT; v_spent NUMERIC := 0; rec RECORD;
BEGIN
${BUYBACK_PREPARE_BOT_SQL}    FOR rec IN
        SELECT o.id AS order_id, o.exchange_id, o.access_point_id, o.owner_id AS seller_actor_id, o.template_id, o.item_price, o.item_id,
               ${BUYBACK_ORDER_GRADE_SQL} AS quality_level, ${STACK_SQL} AS actual_stack
        ${matchSql(items, exchangeId, budget)}
          AND o.owner_id IS DISTINCT FROM v_owner_id
        ORDER BY o.id ASC
        LIMIT ${MAX_BUYS_PER_RUN} FOR UPDATE OF o, s, i SKIP LOCKED
    LOOP
${budget === null ? "" : `        CONTINUE WHEN v_spent + rec.item_price::numeric * rec.actual_stack > ${BigInt(budget)};
`}${BUYBACK_SETTLE_ORDER_SQL}        v_spent := v_spent + rec.item_price::numeric * rec.actual_stack;
        INSERT INTO instant_buy_log VALUES (rec.order_id, rec.seller_actor_id, rec.template_id, rec.quality_level, rec.item_price, rec.actual_stack);
    END LOOP;
END $$;
SELECT order_id::text, seller_actor_id::text, template_id, quality_level::int, item_price::text, stack_size::text FROM instant_buy_log ORDER BY order_id;`;
}

function fileStamp(path) {
  try {
    const stat = statSync(path, { bigint: true });
    return `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
  } catch {
    return "";
  }
}

export function createInstantBuybackRunner(config, { getDb = () => null, marketJobRunning = () => false, now = () => Date.now(), auditImpl = audit, onPurchase = () => {}, log = console } = {}) {
  let running = false;
  let nextAttemptAt = 0;
  let emptyRuns = 0;
  let cached = null;
  let state = null;

  // A saved change takes effect on the next tick because it changes the file.
  function currentPlan(at) {
    const stamp = fileStamp(instantBuybackPath(config));
    if (cached && cached.stamp === stamp && at - cached.at < PLAN_REFRESH_MS && at >= cached.at) return cached;
    const settings = readInstantBuyback(config);
    cached = { stamp, at, exchangeId: settings.exchangeId, dailyLimit: settings.dailyLimit, items: activeInstantBuybackItems(config) };
    return cached;
  }

  function persist() {
    try {
      writeJsonAtomic(statePath(config), state);
    } catch (error) {
      // The purchase is already committed and the limit stays exact in memory.
      log.error(`Instant Buyback could not save its state: ${redact(error?.message || "Unexpected error.")}`);
    }
  }

  function safeAudit(detail) {
    try {
      auditImpl(config, null, "exchange.market", { op: "instant-buyback", ...detail });
    } catch (error) {
      log.error(`Instant Buyback audit failed: ${redact(error?.message || "Unexpected error.")}`);
    }
  }

  async function tick() {
    const at = now();
    if (running || config.mockMode || at < nextAttemptAt) return;
    running = true;
    try {
      const plan = currentPlan(at);
      if (!plan.items.length) return;
      state = forDay(state || readInstantBuybackState(config), utcDay(at));
      let budget = null;
      if (plan.dailyLimit > 0) {
        const left = BigInt(plan.dailyLimit) - BigInt(state.spentToday);
        if (left <= 0n) return;
        budget = String(left);
      }
      const db = getDb();
      const probe = await runSql(db, buildInstantBuybackProbeSql(plan.items, plan.exchangeId, budget), false);
      if (state.lastError) {
        state = { ...state, lastError: "", lastErrorAt: "" };
        persist();
      }
      if (probe?.rows?.[0]?.found !== true) {
        emptyRuns = 0;
        return;
      }
      // A first reseed creates the bot's actor. Two jobs creating it at the same
      // time would leave two, so wait for the other job in that one case.
      if (marketJobRunning()) {
        const bot = await runSql(db, "SELECT EXISTS (SELECT 1 FROM dune.actors WHERE class = 'Revy') AS found;", false);
        if (bot?.rows?.[0]?.found !== true) return;
      }
      const result = await db.transaction((tx) => runSql(tx, buildInstantBuybackSql(plan.items, plan.exchangeId, budget), true));
      const rows = result?.rows || [];
      if (!rows.length) {
        emptyRuns += 1;
        if (emptyRuns >= EMPTY_RUNS_BEFORE_BACKOFF) nextAttemptAt = now() + EMPTY_RUN_BACKOFF_MS;
        return;
      }
      emptyRuns = 0;
      const boughtAt = new Date(now()).toISOString();
      let solari = 0n;
      let units = 0n;
      const bought = rows.map((row) => {
        const total = BigInt(row.item_price) * BigInt(row.stack_size);
        solari += total;
        units += BigInt(row.stack_size);
        return { at: boughtAt, orderId: row.order_id, sellerActorId: row.seller_actor_id, templateId: row.template_id, qualityLevel: Number(row.quality_level), units: row.stack_size, unitPrice: row.item_price, total: String(total) };
      });
      state = {
        ...state,
        spentToday: String(BigInt(state.spentToday) + solari),
        purchasesToday: state.purchasesToday + bought.length,
        recent: [...bought.reverse(), ...state.recent].slice(0, RECENT_LIMIT)
      };
      persist();
      safeAudit({ purchased: rows.length, totalUnits: String(units), totalSolari: String(solari), exchangeId: plan.exchangeId, backupSkipped: true, ok: true });
      onPurchase();
    } catch (error) {
      nextAttemptAt = now() + FAILURE_BACKOFF_MS;
      const message = redact(String(error?.message || "Unexpected error.")).slice(0, 400);
      // A stopped database fails every attempt. Report each problem once.
      if (state?.lastError !== message) {
        state = { ...(state || readInstantBuybackState(config)), lastError: message, lastErrorAt: new Date(now()).toISOString() };
        persist();
        safeAudit({ ok: false, error: message });
        log.error(`Instant Buyback failed: ${message}`);
      }
    } finally {
      running = false;
    }
  }

  return { tick };
}

export function listInstantBuybackCatalog(repoRoot, { q = "" } = {}) {
  const blocked = exchangeIdSet(readInstantBuybackBlockedIds(repoRoot));
  return listCatalogItems(repoRoot, { q, limit: 3000 })
    .filter((item) => !EXCLUDED_NEW_ITEM_CATEGORIES.has(String(item.category || "").toLowerCase()))
    .filter((item) => !blocked.has(item.id));
}

// What the bot sells each item for: only a hint for the price warnings, so a
// damaged seed plan must not close the tab and a price may be 30 seconds old.
// The open tab asks every few seconds, and the seed plan is large.
let botPriceCache = null;

function botSellPrices(config, now) {
  const age = now - (botPriceCache?.at ?? 0);
  if (botPriceCache?.repoRoot === config.repoRoot && age >= 0 && age < PLAN_REFRESH_MS) return botPriceCache.prices;
  const prices = new Map();
  try {
    const plan = mergeMarketSeedPlanWithOverrides(loadMarketSeedPlan(config), readMarketItemOverrides(config.repoRoot), readExcludedTemplateIds(config));
    const unitPrice = createListedMarketUnitPrice(plan, readSeedSchedule(config));
    for (const row of plan.rows) {
      const key = instantBuybackKey(row.templateId, row.qualityLevel);
      prices.set(key, Math.min(prices.get(key) ?? Infinity, unitPrice(row)));
    }
  } catch { /* no price hints */ }
  botPriceCache = { repoRoot: config.repoRoot, at: now, prices };
  return prices;
}

// Everything the tab shows.
export function instantBuybackView(config, { now = Date.now() } = {}) {
  const settings = readInstantBuyback(config);
  const metadata = adminItemMetadata();
  const blocked = exchangeIdSet(readInstantBuybackBlockedIds(config.repoRoot));
  const vendorCaps = readMarketVendorCaps(config.repoRoot);
  const botPrices = botSellPrices(config, now);
  const state = forDay(readInstantBuybackState(config), utcDay(now));
  const nameOf = (templateId) => metadata.get(templateId)?.name || templateId;
  return {
    enabled: settings.enabled,
    exchangeId: settings.exchangeId,
    dailyLimit: settings.dailyLimit,
    revision: instantBuybackRevision(settings),
    items: settings.items.map((item) => {
      const key = instantBuybackKey(item.templateId, item.qualityLevel);
      return {
        ...item,
        displayName: nameOf(item.templateId),
        category: metadata.get(item.templateId)?.category || "",
        icon: itemImagePath(config.repoRoot, item.templateId),
        blocked: blocked.has(item.templateId),
        vendorCap: vendorCaps.get(key) ?? null,
        // Processed Ice is refined 1:1 from Glacial Ice, so what matters is
        // what the bot asks for the raw ice.
        botPrice: botPrices.get(item.templateId === "ProcessedIce" ? instantBuybackKey("GlacialIce", 0) : key) ?? null
      };
    }),
    today: { spent: state.spentToday, purchases: state.purchasesToday },
    lastError: state.lastError,
    lastErrorAt: state.lastErrorAt,
    recent: state.recent.map(({ sellerActorId: _seller, ...entry }) => ({ ...entry, displayName: nameOf(entry.templateId) }))
  };
}
