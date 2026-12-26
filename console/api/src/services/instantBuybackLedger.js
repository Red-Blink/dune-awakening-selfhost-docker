// The spending record of Instant Buyback, kept in the game's own database.
//
// Everything that limits purchases lives here and changes in the transaction
// that buys, so a crash, a restart or a second console can never spend more
// than the limit: either the purchase and its record are both committed or
// neither is. The one row in "guard" is locked first by every purchase, by
// Pause and by Resume, which puts all of them in one queue.
//
// The tables are created only when an admin turns Instant Buyback on. If they
// are missing later, spending is unknown and nothing is bought: a missing
// record is never read as "nothing spent yet".

import { randomUUID } from "node:crypto";

export const LEDGER_SCHEMA = "console_instant_buyback";
export const LEDGER_MISSING = "The spending record of Instant Buyback is missing, so nothing is bought. Turn Instant Buyback off and on again to start a new record.";
export const PAUSE_REASONS = Object.freeze({ operator: "operator", burst: "burst", mismatch: "mismatch", restore: "restore" });
const RECENT_LIMIT = 50;
export const PURCHASE_EXPORT_LIMIT = 10_000;

// Counted by the database, so consoles with different clocks agree on the day.
export const UTC_DAY_SQL = "(clock_timestamp() AT TIME ZONE 'UTC')::date";

// createDb replaces database errors and drops their code, so ask the database.
export async function isLedgerMissing(db, error) {
  const message = String(error?.message || "");
  if (message.includes(LEDGER_MISSING) || message.includes("instant_buyback_ledger_missing")) return true;
  try {
    const { rows } = await db.query(`SELECT to_regclass('${LEDGER_SCHEMA}.guard') IS NULL OR to_regclass('${LEDGER_SCHEMA}.days') IS NULL OR to_regclass('${LEDGER_SCHEMA}.purchases') IS NULL AS missing`);
    return rows[0]?.missing === true;
  } catch {
    return false;
  }
}

// Returns once no purchase that started before this call is still running.
export async function waitForInstantPurchase(db) {
  await db.query(`SELECT 1 FROM ${LEDGER_SCHEMA}.guard FOR UPDATE`);
}

export async function createInstantBuybackLedger(db) {
  await db.transaction(async (tx) => {
    // Two consoles creating the schema at once would otherwise race on the catalog.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('console_instant_buyback'))");
    await tx.query(`
      CREATE SCHEMA IF NOT EXISTS ${LEDGER_SCHEMA};
      CREATE TABLE IF NOT EXISTS ${LEDGER_SCHEMA}.guard (
        id boolean PRIMARY KEY DEFAULT true CHECK (id),
        ledger_id text NOT NULL,
        paused_at timestamptz,
        pause_reason text,
        burst_since timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE TABLE IF NOT EXISTS ${LEDGER_SCHEMA}.days (
        day date PRIMARY KEY,
        spent numeric NOT NULL DEFAULT 0 CHECK (spent >= 0),
        purchases bigint NOT NULL DEFAULT 0 CHECK (purchases >= 0)
      );
      CREATE TABLE IF NOT EXISTS ${LEDGER_SCHEMA}.purchases (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        bought_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        day date NOT NULL,
        order_id bigint NOT NULL,
        exchange_id bigint NOT NULL,
        seller_actor_id bigint NOT NULL,
        template_id text NOT NULL,
        quality_level integer NOT NULL,
        unit_price bigint NOT NULL,
        units bigint NOT NULL,
        max_unit_price bigint NOT NULL,
        total numeric NOT NULL
      );
      CREATE INDEX IF NOT EXISTS purchases_day_idx ON ${LEDGER_SCHEMA}.purchases (day);
      CREATE INDEX IF NOT EXISTS purchases_bought_at_idx ON ${LEDGER_SCHEMA}.purchases (bought_at DESC);`);
    await tx.query(`INSERT INTO ${LEDGER_SCHEMA}.guard (ledger_id) VALUES ($1) ON CONFLICT (id) DO NOTHING`, [randomUUID()]);
  });
}

// Waits for a purchase that is already running, so nothing is bought once this
// has returned.
export async function pauseInstantBuyback(db) {
  await updateGuard(db, `UPDATE ${LEDGER_SCHEMA}.guard SET paused_at = clock_timestamp(), pause_reason = '${PAUSE_REASONS.operator}'`);
}

// Resuming starts a new purchase count for the automatic pause. If the day's
// total and its purchases disagree, the higher of the two counts as spent.
export async function resumeInstantBuyback(db, checkRestore) {
  await db.transaction(async (tx) => {
    const guard = await tx.query(`SELECT 1 FROM ${LEDGER_SCHEMA}.guard FOR UPDATE`);
    if (!guard.rowCount) throw missing();
    checkRestore?.();
    await tx.query(`
      INSERT INTO ${LEDGER_SCHEMA}.days AS d (day, spent, purchases)
      SELECT ${UTC_DAY_SQL}, COALESCE(SUM(total), 0), COUNT(*) FROM ${LEDGER_SCHEMA}.purchases WHERE day = ${UTC_DAY_SQL}
      ON CONFLICT (day) DO UPDATE SET spent = GREATEST(d.spent, EXCLUDED.spent), purchases = GREATEST(d.purchases, EXCLUDED.purchases)`);
    await tx.query(`UPDATE ${LEDGER_SCHEMA}.guard SET paused_at = NULL, pause_reason = NULL, burst_since = clock_timestamp()`);
  }).catch(async (error) => { throw await isLedgerMissing(db, error) ? missing() : error; });
}

async function updateGuard(db, sql) {
  const result = await db.query(sql).catch(async (error) => { throw await isLedgerMissing(db, error) ? missing() : error; });
  if (!result.rowCount) throw missing();
}

function missing() {
  return Object.assign(new Error(LEDGER_MISSING), { statusCode: 409 });
}

const purchaseColumns = `bought_at, order_id::text, exchange_id::text, seller_actor_id::text, template_id, quality_level, units::text, unit_price::text, max_unit_price::text, total::text`;

function purchase(row) {
  return {
    at: new Date(row.bought_at).toISOString(),
    orderId: row.order_id,
    exchangeId: row.exchange_id,
    sellerActorId: row.seller_actor_id,
    templateId: row.template_id,
    qualityLevel: Number(row.quality_level),
    units: row.units,
    unitPrice: row.unit_price,
    maxUnitPrice: row.max_unit_price,
    total: row.total
  };
}

// What the tab shows. A database problem is reported instead of hidden: the
// settings must stay reachable so an admin can still turn the feature off.
export async function readInstantBuybackLedger(db) {
  try {
    const [guard, today, recent] = await Promise.all([
      db.query(`SELECT paused_at, pause_reason,
        (SELECT COUNT(*) FROM ${LEDGER_SCHEMA}.purchases p WHERE p.bought_at > GREATEST(g.burst_since, clock_timestamp() - interval '1 hour'))::int AS last_hour
        FROM ${LEDGER_SCHEMA}.guard g`),
      db.query(`SELECT spent::text, purchases::int FROM ${LEDGER_SCHEMA}.days WHERE day = ${UTC_DAY_SQL}`),
      db.query(`SELECT ${purchaseColumns} FROM ${LEDGER_SCHEMA}.purchases ORDER BY id DESC LIMIT ${RECENT_LIMIT}`)
    ]);
    if (!guard.rows[0]) return { state: "missing" };
    return {
      state: "ready",
      pausedAt: guard.rows[0].paused_at ? new Date(guard.rows[0].paused_at).toISOString() : "",
      pauseReason: guard.rows[0].pause_reason || "",
      lastHour: guard.rows[0].last_hour,
      spentToday: today.rows[0]?.spent || "0",
      purchasesToday: today.rows[0]?.purchases || 0,
      recent: recent.rows.map(purchase)
    };
  } catch (error) {
    return { state: await isLedgerMissing(db, error) ? "missing" : "unavailable" };
  }
}

// For working out what an accidental price or a mass purchase bought.
export async function listInstantBuybackPurchases(db, days) {
  const span = Number(days);
  if (!Number.isInteger(span) || span < 1 || span > 366) throw new Error("Choose between 1 and 366 days.");
  try {
    const result = await db.query(`SELECT ${purchaseColumns} FROM ${LEDGER_SCHEMA}.purchases
      WHERE bought_at > clock_timestamp() - make_interval(days => $1) ORDER BY id DESC LIMIT ${PURCHASE_EXPORT_LIMIT + 1}`, [span]);
    return { truncated: result.rows.length > PURCHASE_EXPORT_LIMIT, rows: result.rows.slice(0, PURCHASE_EXPORT_LIMIT).map(purchase) };
  } catch (error) {
    if (await isLedgerMissing(db, error)) return { truncated: false, rows: [] };
    throw error;
  }
}
