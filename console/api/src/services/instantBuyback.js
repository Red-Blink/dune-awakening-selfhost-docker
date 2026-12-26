// Instant Buyback runner: once a second it asks the database whether a player
// listed one of the chosen items at or below its price, and buys it if so.
//
// It is a separate job from the scheduled buyback on purpose:
// - It takes no safety backup per purchase. A backup covers the whole database
//   and takes far longer than a second. With Safety Backups on, one is taken
//   at activation. Each purchase is recorded in the same transaction.
// - It has its own running flag, so a reseed or its backup does not delay it.
//   Row locks (SKIP LOCKED) keep two buyers off the same listing.
//
// The daily limit, the automatic pause and the purchase record live in the
// database and change with the purchase itself (instantBuybackLedger.js).

import { statSync } from "node:fs";
import { BUYBACK_ORDER_GRADE_SQL, BUYBACK_PREPARE_BOT_SQL, BUYBACK_SETTLE_ORDER_SQL, normalizeExchangeId, sqlLiteral } from "../addonJobs.js";
import { createListedMarketUnitPrice, loadMarketSeedPlan, readSeedSchedule } from "../addonSeedJob.js";
import { itemImagePath, listCatalogItems } from "../adminCatalog.js";
import { audit } from "../audit.js";
import { adminItemMetadata, runSql } from "../duneDb.js";
import { redact } from "../redact.js";
import { LEDGER_MISSING, LEDGER_SCHEMA, PAUSE_REASONS, UTC_DAY_SQL, isLedgerMissing, readInstantBuybackLedger } from "./instantBuybackLedger.js";
import { marketBotSettingsPath } from "./marketBotSettings.js";
import { activeInstantBuybackItems, buybackRestoreGeneration, instantBuybackEligibility, instantBuybackKey, instantBuybackPath, instantBuybackRevision, readInstantBuyback, vendorOnlyBlockedIds } from "./instantBuybackConfig.js";
import { EXCLUDED_NEW_ITEM_CATEGORIES, exchangeIdSet, mergeMarketSeedPlanWithOverrides, readExcludedTemplateIds, readMarketItemOverrides, readMarketVendorCaps, readUnsafeTemplateIds } from "./marketItemOverrides.js";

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

// budget is an SQL expression for what the daily limit still allows.
function matchSql(items, exchangeId, budget, sameExchange = true) {
  const id = normalizeExchangeId(exchangeId);
  if (!id) throw new Error("Instant Buyback requires a valid exchangeId.");
  const values = items.map((item) => `(${sqlLiteral(item.templateId)}::text,${Number(item.qualityLevel)}::bigint,${Number(item.price)}::bigint)`).join(",");
  // Every interpolated value is either a validated BIGINT string, a number that
  // passed the settings validation, or a quoted template id.
  return `FROM (VALUES ${values}) AS p(template_id, quality_level, max_unit_price)
    JOIN dune.dune_exchange_orders o ON o.template_id = p.template_id
    JOIN dune.dune_exchange_sell_orders s ON s.order_id = o.id
    JOIN dune.items i ON i.id = o.item_id
    WHERE o.exchange_id ${sameExchange ? "=" : "<>"} ${id}
      AND COALESCE(o.is_npc_order, FALSE) = FALSE
      AND ${BUYBACK_ORDER_GRADE_SQL} = p.quality_level
      AND o.item_price > 0 AND o.item_price <= p.max_unit_price
      AND (${STACK_SQL}) > 0
      AND o.item_price::numeric * (${STACK_SQL}) <= ${budget}`;
}

function limitOf({ dailyLimit, hourlyPurchases }) {
  const limit = BigInt(dailyLimit);
  const hourly = BigInt(hourlyPurchases);
  if (limit <= 0n || hourly <= 0n) throw new Error("Instant Buyback requires a daily limit and an hourly purchase limit.");
  return { limit, hourly };
}

// Read-only and cheap. It decides nothing: the purchase below checks the
// budget again under the lock. No row means the record is missing.
export function buildInstantBuybackProbeSql(items, exchangeId, limits) {
  const { limit } = limitOf(limits);
  const budget = `(${limit} - COALESCE((SELECT d.spent FROM ${LEDGER_SCHEMA}.days d WHERE d.day = ${UTC_DAY_SQL}), 0))`;
  return `SELECT g.paused_at IS NULL AND EXISTS (SELECT 1 ${matchSql(items, exchangeId, budget)}) AS found
  FROM ${LEDGER_SCHEMA}.guard g;`;
}

// Listings the bot would buy if it watched the exchange they are on. An admin
// can easily pick the wrong one: the game adds an exchange only when a player
// first uses it, and "Global" is an exchange of its own, not all of them.
async function matchesElsewhere(config, db, settings) {
  const items = activeInstantBuybackItems(config);
  if (!items.length) return null;
  try {
    const { limit } = limitOf(settings);
    const result = await runSql(db, `SELECT o.exchange_id::text AS exchange_id, COUNT(*)::int AS listings ${matchSql(items, settings.exchangeId, limit, false)}
      GROUP BY o.exchange_id ORDER BY COUNT(*) DESC, o.exchange_id LIMIT 1;`, false);
    const row = result?.rows?.[0];
    return row?.exchange_id ? { exchangeId: row.exchange_id, listings: Number(row.listings) } : null;
  } catch {
    return null;
  }
}

// A listing is bought whole or not at all. The guard row is locked before the
// budget is read and stays locked until the commit, so concurrent runners see
// each other's spending and the record can never lag behind a purchase.
export function buildInstantBuybackSql(items, exchangeId, limits) {
  const { limit, hourly } = limitOf(limits);
  return `CREATE TEMP TABLE instant_buy_log (order_id BIGINT PRIMARY KEY, seller_actor_id BIGINT NOT NULL, template_id TEXT NOT NULL, quality_level BIGINT NOT NULL, item_price BIGINT NOT NULL, stack_size BIGINT NOT NULL) ON COMMIT DROP;
DO $$
DECLARE
    v_owner_id BIGINT; v_partition_id BIGINT; v_log_order_id BIGINT; v_balance BIGINT; rec RECORD;
    v_paused TIMESTAMPTZ; v_burst_since TIMESTAMPTZ; v_day DATE; v_spent NUMERIC; v_recorded NUMERIC; v_recent BIGINT;
BEGIN
    SELECT paused_at, burst_since INTO v_paused, v_burst_since FROM ${LEDGER_SCHEMA}.guard FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'instant_buyback_ledger_missing'; END IF;
    IF v_paused IS NOT NULL THEN RETURN; END IF;
    v_day := ${UTC_DAY_SQL};
    INSERT INTO ${LEDGER_SCHEMA}.days (day) VALUES (v_day) ON CONFLICT (day) DO NOTHING;
    SELECT spent INTO v_spent FROM ${LEDGER_SCHEMA}.days WHERE day = v_day FOR UPDATE;
    SELECT COALESCE(SUM(total), 0) INTO v_recorded FROM ${LEDGER_SCHEMA}.purchases WHERE day = v_day;
    IF v_spent < v_recorded THEN
        UPDATE ${LEDGER_SCHEMA}.guard SET paused_at = clock_timestamp(), pause_reason = '${PAUSE_REASONS.mismatch}';
        RETURN;
    END IF;
    SELECT COUNT(*) INTO v_recent FROM ${LEDGER_SCHEMA}.purchases WHERE bought_at > GREATEST(v_burst_since, clock_timestamp() - interval '1 hour');
${BUYBACK_PREPARE_BOT_SQL}    FOR rec IN
        SELECT o.id AS order_id, o.exchange_id, o.access_point_id, o.owner_id AS seller_actor_id, o.template_id, o.item_price, o.item_id, p.max_unit_price,
               ${BUYBACK_ORDER_GRADE_SQL} AS quality_level, ${STACK_SQL} AS actual_stack
        ${matchSql(items, exchangeId, `(${limit} - v_spent)`)}
          AND o.owner_id IS DISTINCT FROM v_owner_id
        ORDER BY o.id ASC
        LIMIT ${MAX_BUYS_PER_RUN} FOR UPDATE OF o, s, i SKIP LOCKED
    LOOP
        CONTINUE WHEN v_spent + rec.item_price::numeric * rec.actual_stack > ${limit};
        EXIT WHEN v_recent >= ${hourly};
${BUYBACK_SETTLE_ORDER_SQL}        v_spent := v_spent + rec.item_price::numeric * rec.actual_stack;
        v_recent := v_recent + 1;
        INSERT INTO ${LEDGER_SCHEMA}.purchases (day, order_id, exchange_id, seller_actor_id, template_id, quality_level, unit_price, units, max_unit_price, total)
        VALUES (v_day, rec.order_id, rec.exchange_id, rec.seller_actor_id, rec.template_id, rec.quality_level, rec.item_price, rec.actual_stack, rec.max_unit_price, rec.item_price::numeric * rec.actual_stack);
        UPDATE ${LEDGER_SCHEMA}.days SET spent = v_spent, purchases = purchases + 1 WHERE day = v_day;
        INSERT INTO instant_buy_log VALUES (rec.order_id, rec.seller_actor_id, rec.template_id, rec.quality_level, rec.item_price, rec.actual_stack);
    END LOOP;
    -- The final listing can be the one that hits the limit. Persist the
    -- pause now, even if no other order arrives during the rolling hour.
    IF v_recent >= ${hourly} THEN
        UPDATE ${LEDGER_SCHEMA}.guard SET paused_at = clock_timestamp(), pause_reason = '${PAUSE_REASONS.burst}';
    END IF;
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
  // Only the last problem, for the tab. Spending is never kept in memory.
  let problem = { lastError: "", lastErrorAt: "" };

  const settingsStamp = () => `${fileStamp(instantBuybackPath(config))}|${fileStamp(marketBotSettingsPath(config))}`;

  // A saved change takes effect on the next tick because it changes a file.
  function currentPlan(at) {
    const stamp = settingsStamp();
    if (cached && cached.stamp === stamp && at - cached.at < PLAN_REFRESH_MS && at >= cached.at) return cached;
    const settings = readInstantBuyback(config);
    cached = { stamp, at, exchangeId: settings.exchangeId, limits: { dailyLimit: settings.dailyLimit, hourlyPurchases: settings.hourlyPurchases }, items: activeInstantBuybackItems(config) };
    return cached;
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
      const generation = buybackRestoreGeneration(config);
      if (generation === null) return;
      const db = getDb();
      const probe = (await runSql(db, buildInstantBuybackProbeSql(plan.items, plan.exchangeId, plan.limits), false))?.rows?.[0];
      if (!probe) throw new Error(LEDGER_MISSING);
      if (problem.lastError) problem = { lastError: "", lastErrorAt: "" };
      if (probe.found !== true) {
        emptyRuns = 0;
        return;
      }
      // A first reseed creates the bot's actor. Two jobs creating it at the same
      // time would leave two, so wait for the other job in that one case.
      if (marketJobRunning()) {
        const bot = await runSql(db, "SELECT EXISTS (SELECT 1 FROM dune.actors WHERE class = 'Revy') AS found;", false);
        if (bot?.rows?.[0]?.found !== true) return;
      }
      const { stale, rows, pause } = await db.transaction(async (tx) => {
        // Settings saved while this waited for the lock win: the save route
        // writes the file and then waits for the same lock.
        await tx.query(`SELECT 1 FROM ${LEDGER_SCHEMA}.guard FOR UPDATE`);
        if (buybackRestoreGeneration(config) !== generation || settingsStamp() !== plan.stamp) return { stale: true };
        const bought = await runSql(tx, buildInstantBuybackSql(plan.items, plan.exchangeId, plan.limits), true);
        const guard = await runSql(tx, `SELECT pause_reason FROM ${LEDGER_SCHEMA}.guard WHERE paused_at IS NOT NULL;`, false);
        return { rows: bought?.rows || [], pause: guard?.rows?.[0]?.pause_reason || "" };
      });
      if (stale) return;
      // Reported once: from the next tick on, the probe already sees the pause.
      if (pause && pause !== PAUSE_REASONS.operator) {
        safeAudit({ ok: false, paused: pause, exchangeId: plan.exchangeId });
        log.error(`Instant Buyback paused itself: ${pause === PAUSE_REASONS.burst ? "too many purchases within an hour" : "the spending record does not add up"}.`);
      }
      if (!rows.length) {
        emptyRuns += 1;
        if (emptyRuns >= EMPTY_RUNS_BEFORE_BACKOFF) nextAttemptAt = now() + EMPTY_RUN_BACKOFF_MS;
        return;
      }
      emptyRuns = 0;
      const solari = rows.reduce((sum, row) => sum + BigInt(row.item_price) * BigInt(row.stack_size), 0n);
      const units = rows.reduce((sum, row) => sum + BigInt(row.stack_size), 0n);
      safeAudit({ purchased: rows.length, totalUnits: String(units), totalSolari: String(solari), exchangeId: plan.exchangeId, backupSkipped: true, ok: true });
      onPurchase();
    } catch (error) {
      nextAttemptAt = now() + FAILURE_BACKOFF_MS;
      const message = await isLedgerMissing(getDb(), error) ? LEDGER_MISSING : redact(String(error?.message || "Unexpected error.")).slice(0, 400);
      // A stopped database fails every attempt. Report each problem once.
      if (problem.lastError !== message) {
        problem = { lastError: message, lastErrorAt: new Date(now()).toISOString() };
        safeAudit({ ok: false, error: message });
        log.error(`Instant Buyback failed: ${message}`);
      }
    } finally {
      running = false;
    }
  }

  return { tick, problem: () => problem };
}

export function listInstantBuybackCatalog(config, { q = "" } = {}) {
  const { repoRoot } = config;
  const blocked = exchangeIdSet(readUnsafeTemplateIds(repoRoot));
  const vendorOnly = vendorOnlyBlockedIds(config);
  return listCatalogItems(repoRoot, { q, limit: 3000 })
    .filter((item) => !EXCLUDED_NEW_ITEM_CATEGORIES.has(String(item.category || "").toLowerCase()))
    .filter((item) => !blocked.has(item.id) && !vendorOnly.has(item.id));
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
export async function instantBuybackView(config, db, { now = Date.now(), problem = { lastError: "", lastErrorAt: "" } } = {}) {
  const settings = readInstantBuyback(config);
  const metadata = adminItemMetadata();
  const { allows, vendorOnly } = instantBuybackEligibility(config);
  const vendorCaps = readMarketVendorCaps(config.repoRoot);
  const botPrices = botSellPrices(config, now);
  const [ledger, elsewhere] = await Promise.all([readInstantBuybackLedger(db), matchesElsewhere(config, db, settings)]);
  const generation = buybackRestoreGeneration(config);
  const nameOf = (templateId) => metadata.get(templateId)?.name || templateId;
  return {
    enabled: settings.enabled,
    exchangeId: settings.exchangeId,
    dailyLimit: settings.dailyLimit,
    hourlyPurchases: settings.hourlyPurchases,
    revision: instantBuybackRevision(settings, generation),
    items: settings.items.map((item) => {
      const key = instantBuybackKey(item.templateId, item.qualityLevel);
      return {
        ...item,
        displayName: nameOf(item.templateId),
        category: metadata.get(item.templateId)?.category || "",
        icon: itemImagePath(config.repoRoot, item.templateId),
        blocked: !allows(item.templateId),
        vendorOnly: vendorOnly.has(item.templateId),
        vendorCap: vendorCaps.get(key) ?? null,
        botPrice: botPrices.get(key) ?? null
      };
    }),
    // Matching listings on an exchange the bot does not watch, or null.
    elsewhere,
    ledger: generation === null ? "restore-pending" : ledger.state,
    paused: ledger.pausedAt ? { at: ledger.pausedAt, reason: ledger.pauseReason } : null,
    // Unknown spending is null, never zero.
    today: ledger.state === "ready" ? { spent: ledger.spentToday, purchases: ledger.purchasesToday, lastHour: ledger.lastHour } : null,
    lastError: problem.lastError,
    lastErrorAt: problem.lastErrorAt,
    recent: (ledger.recent || []).map(({ sellerActorId: _seller, ...entry }) => ({ ...entry, displayName: nameOf(entry.templateId) }))
  };
}
