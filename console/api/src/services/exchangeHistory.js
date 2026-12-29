import { adminItemMetadata, columnsFor, tableExists } from "../duneDb.js";
import { itemImagePath } from "../adminCatalog.js";
import { intParam } from "../db.js";

const HISTORY_SCHEMA = "console_market_history";
const HISTORY_TABLE = "transactions";
const RECONCILE_INTERVAL_MS = 5 * 60_000;
const TIME_RANGES = new Set([0, 24, 168, 720, 2160]);
const PARTY_TYPES = new Set(["all", "player", "bot", "npc"]);
const migrationState = new WeakMap();

function retentionDays(env = process.env) {
  const raw = String(env.ADMIN_MARKET_HISTORY_RETENTION_DAYS || "0").trim();
  if (!raw) return 0;
  const value = Number(raw);
  return Number.isInteger(value) && (value === 0 || (value >= 7 && value <= 3650)) ? value : 0;
}

async function exchangeHistoryTablesSupported(db) {
  const result = await db.query(`
    select to_regclass('dune.dune_exchange_orders') is not null as orders,
           to_regclass('dune.dune_exchange_fulfilled_orders') is not null as fulfilled`);
  const row = result.rows?.[0] || {};
  return Boolean(row.orders && row.fulfilled);
}

async function migrateExchangeHistory(db, env) {
  if (!(await exchangeHistoryTablesSupported(db))) {
    return {
      supported: false,
      reason: "Unsupported by detected schema. Missing dune.dune_exchange_orders or dune.dune_exchange_fulfilled_orders."
    };
  }

  await db.query(`
    create schema if not exists ${HISTORY_SCHEMA};

    create table if not exists ${HISTORY_SCHEMA}.${HISTORY_TABLE} (
      id bigint generated always as identity primary key,
      captured_at timestamp with time zone not null default clock_timestamp(),
      event_kind text not null,
      order_id bigint not null,
      source_order_id bigint,
      original_order_id bigint,
      completion_type integer not null,
      stack_size bigint not null,
      cumulative_stack_size bigint not null,
      template_id text,
      unit_price bigint,
      quality_level bigint,
      durability_cur real,
      durability_max real,
      owner_id bigint,
      owner_is_npc boolean,
      source_owner_id bigint,
      source_owner_is_npc boolean,
      original_owner_id bigint,
      original_owner_is_npc boolean,
      exchange_id bigint,
      constraint transactions_event_kind_check check (event_kind in ('insert', 'update')),
      constraint transactions_stack_size_check check (stack_size > 0),
      constraint transactions_cumulative_stack_size_check check (cumulative_stack_size > 0)
    );

    create index if not exists transactions_captured_at_idx
      on ${HISTORY_SCHEMA}.${HISTORY_TABLE} (captured_at desc, id desc);
    create index if not exists transactions_exchange_captured_idx
      on ${HISTORY_SCHEMA}.${HISTORY_TABLE} (exchange_id, captured_at desc);
    create index if not exists transactions_template_captured_idx
      on ${HISTORY_SCHEMA}.${HISTORY_TABLE} (template_id, captured_at desc);
    create index if not exists transactions_owner_captured_idx
      on ${HISTORY_SCHEMA}.${HISTORY_TABLE} (owner_id, captured_at desc);

    create or replace function ${HISTORY_SCHEMA}.capture_fulfilled_order()
    returns trigger
    language plpgsql
    security definer
    set search_path = pg_catalog
    as $function$
    declare
      event_stack_size bigint;
    begin
      if tg_op = 'UPDATE' then
        event_stack_size := new.stack_size - old.stack_size;
        if event_stack_size <= 0 then
          return new;
        end if;
      else
        event_stack_size := new.stack_size;
      end if;

      insert into ${HISTORY_SCHEMA}.${HISTORY_TABLE} (
        event_kind, order_id, source_order_id, original_order_id,
        completion_type, stack_size, cumulative_stack_size,
        template_id, unit_price, quality_level, durability_cur, durability_max,
        owner_id, owner_is_npc, source_owner_id, source_owner_is_npc,
        original_owner_id, original_owner_is_npc, exchange_id
      )
      select lower(tg_op), new.order_id, new.source_order_id, new.original_order_id,
             new.completion_type, event_stack_size, new.stack_size,
             primary_order.template_id, primary_order.item_price, primary_order.quality_level,
             primary_order.durability_cur, primary_order.durability_max,
             primary_order.owner_id, primary_order.is_npc_order,
             source_order.owner_id, source_order.is_npc_order,
             original_order.owner_id, original_order.is_npc_order,
             primary_order.exchange_id
      from dune.dune_exchange_orders primary_order
      left join dune.dune_exchange_orders source_order on source_order.id = new.source_order_id
      left join dune.dune_exchange_orders original_order on original_order.id = new.original_order_id
      where primary_order.id = new.order_id;

      return new;
    exception when others then
      -- History is observability, never part of the game transaction. A schema
      -- drift or recorder problem must not reject a player's market action.
      raise warning 'Market history capture skipped (SQLSTATE %)', sqlstate;
      return new;
    end;
    $function$;

    revoke all on function ${HISTORY_SCHEMA}.capture_fulfilled_order() from public;

    do $block$
    begin
      if not exists (
        select 1
        from pg_catalog.pg_trigger
        where tgrelid = 'dune.dune_exchange_fulfilled_orders'::regclass
          and tgname = 'console_market_history_capture'
          and not tgisinternal
      ) then
        create trigger console_market_history_capture
        after insert or update of stack_size on dune.dune_exchange_fulfilled_orders
        for each row execute function ${HISTORY_SCHEMA}.capture_fulfilled_order();
      end if;
    end;
    $block$`);

  const keepDays = retentionDays(env);
  if (keepDays > 0) {
    await db.query(`
      delete from ${HISTORY_SCHEMA}.${HISTORY_TABLE}
      where captured_at < current_timestamp - make_interval(days => $1)`, [keepDays]);
  }

  return { supported: true, retentionDays: keepDays };
}

export async function ensureExchangeHistory(db, { force = false, env = process.env } = {}) {
  const previous = migrationState.get(db);
  if (previous?.promise) return previous.promise;
  if (!force && previous?.result && Date.now() - previous.checkedAt < RECONCILE_INTERVAL_MS) return previous.result;

  const promise = migrateExchangeHistory(db, env);
  migrationState.set(db, { promise, checkedAt: Date.now(), result: previous?.result });
  try {
    const result = await promise;
    migrationState.set(db, { promise: null, checkedAt: Date.now(), result });
    return result;
  } catch (error) {
    migrationState.delete(db);
    throw error;
  }
}

function partySql(alias, botParam) {
  return `case
    when coalesce(${alias}.owner_is_npc, false) then 'npc'
    when ${alias}.owner_id = any(${botParam}::bigint[]) then 'bot'
    else 'player'
  end`;
}

function bigintText(value) {
  return value === null || value === undefined ? "0" : String(value);
}

function visibleTransactionsSql(blacklistParam) {
  return ["owner_id", "source_owner_id", "original_owner_id"].map((column) =>
    `(h.${column} is null or h.${column} <> all(${blacklistParam}::bigint[]))`
  ).join(" and ");
}

function transactionsForAccountSql(account) {
  return `(${account} = 0 or exists (
    select 1 from dune.actors participant
    where participant.id in (h.owner_id, h.source_owner_id, h.original_owner_id)
      and participant.owner_account_id = ${account}
  ))`;
}

const alertTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const invalidInterval = () => Object.assign(new Error("Invalid Exchange transaction interval."), { statusCode: 400 });

function validateInterval({ account, from, to }) {
  if (!/^\d{1,19}$/.test(account ?? "") || BigInt(account) > 9223372036854775807n || !alertTimestamp.test(from ?? "") || !alertTimestamp.test(to ?? "")) {
    throw invalidInterval();
  }
  const start = new Date(from);
  const end = new Date(to);
  if (!Number.isFinite(+start) || !Number.isFinite(+end) || from >= to || +end - +start > 2 * 60 * 60_000 ||
    start.toISOString().slice(0, 19) !== from.slice(0, 19) || end.toISOString().slice(0, 19) !== to.slice(0, 19)) {
    throw invalidInterval();
  }
  return { account, from, to };
}

export async function exchangeActivityForWalletAlerts(db, alerts, blacklist) {
  if (!alerts.length || !(await tableExists(db, HISTORY_TABLE, HISTORY_SCHEMA)) ||
    !(await columnsFor(db, "actors")).has("owner_account_id")) return [];

  // Market history captures completed-order quantities and prices. Wallet
  // settlement or collection can happen later, so this is only order value.
  const intervals = alerts.map((row) => ({
    account_id: row.account_id, from_at: row.previous_at, to_at: row.sampled_at
  }));
  try {
    const result = await db.query(`
      select activity.events, activity.value
      from rows from (jsonb_to_recordset($1::jsonb)
        as (account_id bigint, from_at timestamptz, to_at timestamptz)) with ordinality
        as w(account_id, from_at, to_at, position)
      cross join lateral (
        select count(*)::int as events,
               coalesce(sum(h.stack_size::numeric * h.unit_price), 0)::text as value
        from ${HISTORY_SCHEMA}.${HISTORY_TABLE} h
        where h.captured_at >= w.from_at and h.captured_at < w.to_at
          and ${visibleTransactionsSql("$2")} and ${transactionsForAccountSql("w.account_id")}
      ) activity
      order by w.position`, [JSON.stringify(intervals), blacklist.map(String)]);
    return result.rows;
  } catch (error) {
    // The optional Exchange recorder may be out of date during a game
    // migration. Keep the wallet alerts available without that context.
    if (["42P01", "42703", "42501"].includes(error.code)) return [];
    throw error;
  }
}

const HISTORY_SQL = `from ${HISTORY_SCHEMA}.${HISTORY_TABLE} h`;
// Resolving names costs a lookup per sale. Only listing rows and searching need it.
const NAMED_HISTORY_SQL = `${HISTORY_SQL}
    left join dune.actors a on a.id = h.owner_id
    left join lateral (
      select min(nullif(p.character_name, '')) as character_name
      from dune.player_state p where p.account_id = a.owner_account_id
    ) ps on true`;
const PREVIOUS_PERIOD = "previous";
const BOT_PARAM = "$1";

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function ownerIdFilter(value) {
  const id = String(value || "").trim();
  if (!id) return "";
  if (!/^\d{1,19}$/.test(id) || BigInt(id) > 9223372036854775807n) throw badRequest("Invalid owner id.");
  return id;
}

function templateIdFilter(value) {
  const id = String(value || "").trim();
  if (id.length > 240 || /[\r\n\0]/.test(id)) throw badRequest("Invalid item template id.");
  return id;
}

function timeFilter(value, name) {
  if (!value) return "";
  const date = new Date(String(value));
  if (Number.isNaN(+date)) throw badRequest(`Invalid ${name} time.`);
  return date.toISOString();
}

// The filters shared by the transaction list and its overview.
function parseHistoryFilters(options) {
  const exchangeId = String(options.exchangeId || "").trim();
  if (exchangeId && !/^\d{1,19}$/.test(exchangeId)) throw badRequest("Invalid exchange id.");
  const requestedHours = intParam(options.hours, "hours", 0, 2160);
  const term = String(options.q || "").trim().slice(0, 120);
  return {
    botOwnerIds: options.botOwnerIds.map(String),
    blacklist: options.blacklist.map(String),
    walletInterval: options.interval ? validateInterval(options.interval) : null,
    hours: TIME_RANGES.has(requestedHours) ? requestedHours : 168,
    party: PARTY_TYPES.has(String(options.party)) ? String(options.party) : "all",
    exchangeId,
    templateId: templateIdFilter(options.templateId),
    ownerId: ownerIdFilter(options.ownerId),
    quality: String(options.quality ?? "").trim() === "" ? null : intParam(options.quality, "quality", 0, 99),
    since: timeFilter(options.since, "since"),
    until: timeFilter(options.until, "until"),
    term,
    catalogMatches: term
      ? [...adminItemMetadata().entries()]
        .filter(([templateId, item]) => `${templateId} ${item?.name || ""} ${item?.category || ""}`.toLowerCase().includes(term.toLowerCase()))
        .map(([templateId]) => templateId)
        .slice(0, 2000)
      : []
  };
}

function historyWhere(filters, { period = "current" } = {}) {
  const params = [filters.botOwnerIds, filters.blacklist];
  const add = (value) => `$${params.push(value)}`;
  const where = [visibleTransactionsSql("$2")];
  if (filters.walletInterval) {
    where.push(transactionsForAccountSql(`${add(filters.walletInterval.account)}::bigint`));
    where.push(`h.captured_at >= ${add(filters.walletInterval.from)}::timestamptz and h.captured_at < ${add(filters.walletInterval.to)}::timestamptz`);
  } else if (filters.hours > 0) {
    const hours = add(filters.hours);
    where.push(period === PREVIOUS_PERIOD
      ? `h.captured_at >= current_timestamp - make_interval(hours => ${hours} * 2) and h.captured_at < current_timestamp - make_interval(hours => ${hours})`
      : `h.captured_at >= current_timestamp - make_interval(hours => ${hours})`);
  }
  if (filters.since) where.push(`h.captured_at >= ${add(filters.since)}::timestamptz`);
  if (filters.until) where.push(`h.captured_at < ${add(filters.until)}::timestamptz`);
  if (filters.party !== "all") where.push(`${partySql("h", BOT_PARAM)} = ${add(filters.party)}`);
  if (filters.exchangeId) where.push(`h.exchange_id = ${add(filters.exchangeId)}::bigint`);
  if (filters.templateId) where.push(`h.template_id = ${add(filters.templateId)}`);
  if (filters.ownerId) where.push(`h.owner_id = ${add(filters.ownerId)}::bigint`);
  if (filters.quality !== null) where.push(`coalesce(h.quality_level, 0) = ${add(filters.quality)}`);
  if (filters.term) {
    const like = add(`%${filters.term}%`);
    where.push(`(h.template_id ilike ${like} or coalesce(ps.character_name, a.class, '') ilike ${like} or h.template_id = any(${add(filters.catalogMatches)}::text[]))`);
  }
  // $1 is only referenced by the party expression. Naming it here keeps its
  // type known to PostgreSQL in queries that do not classify parties.
  where.push(`${BOT_PARAM}::bigint[] is not null`);
  return { params, add, from: filters.term ? NAMED_HISTORY_SQL : HISTORY_SQL, whereSql: `where ${where.join(" and ")}` };
}

export async function listExchangeTransactions(db, {
  q = "",
  page = 0,
  pageSize = 50,
  hours = 168,
  party = "all",
  exchangeId = "",
  templateId = "",
  ownerId = "",
  quality = "",
  since = "",
  until = "",
  botOwnerIds = [],
  blacklist = [],
  repoRoot = "",
  interval = null,
  exportMode = false
} = {}) {
  if (interval) validateInterval(interval);
  const capability = await ensureExchangeHistory(db);
  if (!capability.supported) {
    return {
      capabilities: { exchangeHistory: false },
      reason: capability.reason,
      rows: [], totalCount: 0,
      summary: { events: 0, units: "0", solari: "0", firstCapturedAt: null },
      retentionDays: capability.retentionDays || 0
    };
  }

  // Export is a bounded snapshot using the same filters and access checks as
  // the table. One request avoids fifty full history aggregates for 10k rows.
  const exporting = exportMode === true && !interval;
  const safePage = exporting ? 0 : intParam(page, "page", 0);
  const safePageSize = exporting ? 10_000 : intParam(pageSize, "pageSize", 1, 200);
  const filters = parseHistoryFilters({ q, hours, party, exchangeId, templateId, ownerId, quality, since, until, botOwnerIds, blacklist, interval });
  const metadata = adminItemMetadata();
  const { params, from, whereSql } = historyWhere(filters);
  const botParam = BOT_PARAM;

  const summaryResult = await db.query(`
    select count(*)::int as events,
           coalesce(sum(h.stack_size), 0)::text as units,
           coalesce(sum(h.stack_size::numeric * coalesce(h.unit_price, 0)::numeric), 0)::text as solari,
           count(*) filter (where ${partySql("h", botParam)} = 'player')::int as player_events,
           count(*) filter (where ${partySql("h", botParam)} = 'bot')::int as bot_events,
           count(*) filter (where ${partySql("h", botParam)} = 'npc')::int as npc_events,
           min(h.captured_at) as first_captured_at
    ${from}
    ${whereSql}`, params);

  const rowParams = [...params, safePageSize, safePage * safePageSize];
  const rowsResult = await db.query(`
    select h.id::text, h.captured_at, h.event_kind,
           h.order_id::text, h.source_order_id::text, h.original_order_id::text,
           h.completion_type, h.stack_size::text, h.cumulative_stack_size::text,
           h.template_id, h.unit_price::text, h.quality_level::text,
           h.durability_cur, h.durability_max, h.owner_id::text,
           coalesce(ps.character_name, a.class, '') as owner_name,
           ${partySql("h", botParam)} as party_type,
           h.exchange_id::text
    ${NAMED_HISTORY_SQL}
    ${whereSql}
    order by h.captured_at desc, h.id desc
    limit $${rowParams.length - 1} offset $${rowParams.length}`, rowParams);

  const rows = rowsResult.rows.map((row) => {
    const templateId = String(row.template_id || "");
    const item = metadata.get(templateId);
    return {
      id: String(row.id),
      capturedAt: row.captured_at,
      eventKind: String(row.event_kind),
      orderId: String(row.order_id),
      sourceOrderId: row.source_order_id === null ? null : String(row.source_order_id),
      originalOrderId: row.original_order_id === null ? null : String(row.original_order_id),
      completionType: Number(row.completion_type),
      units: bigintText(row.stack_size),
      cumulativeUnits: bigintText(row.cumulative_stack_size),
      templateId,
      displayName: item?.name || templateId || "Unknown Item",
      category: item?.category || "",
      icon: !exporting && templateId ? itemImagePath(repoRoot, templateId) : null,
      unitPrice: bigintText(row.unit_price),
      qualityLevel: Number(row.quality_level || 0),
      durabilityCurrent: row.durability_cur === null ? null : Number(row.durability_cur),
      durabilityMaximum: row.durability_max === null ? null : Number(row.durability_max),
      ownerId: row.owner_id === null ? null : String(row.owner_id),
      ownerName: String(row.owner_name || ""),
      partyType: String(row.party_type),
      exchangeId: row.exchange_id === null ? null : String(row.exchange_id)
    };
  });
  const summary = summaryResult.rows?.[0] || {};
  return {
    capabilities: { exchangeHistory: true },
    rows,
    totalCount: Number(summary.events || 0),
    summary: {
      events: Number(summary.events || 0),
      units: bigintText(summary.units),
      solari: bigintText(summary.solari),
      playerEvents: Number(summary.player_events || 0),
      botEvents: Number(summary.bot_events || 0),
      npcEvents: Number(summary.npc_events || 0),
      firstCapturedAt: summary.first_captured_at || null
    },
    retentionDays: capability.retentionDays || 0
  };
}

const OVERVIEW_UNITS = { 24: "hour", 168: "day", 720: "day", 2160: "week" };
const DAY_MS = 24 * 60 * 60_000;

function overviewUnit(hours, firstCapturedAt) {
  if (hours > 0) return OVERVIEW_UNITS[hours];
  const days = (Date.now() - +new Date(firstCapturedAt || Date.now())) / DAY_MS;
  return days <= 60 ? "day" : days <= 366 ? "week" : "month";
}

function safeTimeZone(value) {
  const zone = String(value || "").trim();
  if (!/^[A-Za-z0-9_+\-/]{1,64}$/.test(zone)) return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
}

async function historyBuckets(db, filters, unit, zone, firstCapturedAt) {
  const { params, add, from, whereSql } = historyWhere(filters);
  // Hours are cut in UTC: a local hour can occur twice when the clocks change.
  const tz = add(unit === "hour" ? "UTC" : zone);
  const unitParam = add(unit);
  const start = filters.hours > 0
    ? `current_timestamp - make_interval(hours => ${add(filters.hours)})`
    : `${add(new Date(firstCapturedAt || Date.now()).toISOString())}::timestamptz`;
  const result = await db.query(`
    with sales as (
      select date_trunc(${unitParam}::text, h.captured_at at time zone ${tz}::text) as bucket,
             ${partySql("h", BOT_PARAM)} as party,
             count(*)::int as events,
             sum(h.stack_size::numeric * coalesce(h.unit_price, 0)::numeric) as solari
      ${from}
      ${whereSql}
      group by 1, 2
    ), series as (
      select generate_series(
        date_trunc(${unitParam}::text, (${start}) at time zone ${tz}::text),
        current_timestamp at time zone ${tz}::text,
        ('1 ' || ${unitParam}::text)::interval) as bucket
    )
    select series.bucket at time zone ${tz}::text as from_at,
           (series.bucket + ('1 ' || ${unitParam}::text)::interval) at time zone ${tz}::text as to_at,
           sales.party, coalesce(sales.events, 0) as events, coalesce(sales.solari, 0)::text as solari
    from series left join sales on sales.bucket = series.bucket
    order by series.bucket`, params);
  const buckets = new Map();
  for (const row of result.rows) {
    const from = new Date(row.from_at).toISOString();
    if (!buckets.has(from)) {
      const empty = () => ({ events: 0, solari: "0" });
      buckets.set(from, { from, to: new Date(row.to_at).toISOString(), player: empty(), bot: empty(), npc: empty() });
    }
    if (row.party) buckets.get(from)[row.party] = { events: Number(row.events), solari: bigintText(row.solari) };
  }
  return [...buckets.values()];
}

// Everything the Transactions tab shows above its table: sales over time, the
// period before, the best-selling items, and the choices for its filters.
// `since`/`until` narrow only the item ranking, because they select one bar of
// the chart that this response draws.
export async function exchangeTransactionOverview(db, {
  q = "", hours = 168, party = "all", exchangeId = "", templateId = "", ownerId = "", since = "", until = "",
  timeZone = "UTC", botOwnerIds = [], blacklist = [], repoRoot = ""
} = {}) {
  const capability = await ensureExchangeHistory(db);
  if (!capability.supported) {
    return {
      capabilities: { exchangeHistory: false }, reason: capability.reason,
      unit: "day", buckets: [], previous: null, topItems: [], parties: { all: 0, player: 0, bot: 0, npc: 0 }, exchangeIds: []
    };
  }
  const selected = parseHistoryFilters({ q, hours, party, exchangeId, templateId, ownerId, since, until, botOwnerIds, blacklist });
  const filters = { ...selected, since: "", until: "" };

  const recorded = (await db.query(`
    select min(h.captured_at) as first_captured_at,
           array(select distinct e.exchange_id::text from ${HISTORY_SCHEMA}.${HISTORY_TABLE} e where e.exchange_id is not null order by 1 limit 50) as exchange_ids
    from ${HISTORY_SCHEMA}.${HISTORY_TABLE} h`)).rows[0] || {};
  const unit = overviewUnit(filters.hours, recorded.first_captured_at);

  const everyParty = historyWhere({ ...filters, party: "all" });
  const before = historyWhere(filters, { period: PREVIOUS_PERIOD });
  const ranking = historyWhere(selected);
  // A comparison needs a fully recorded period before this one.
  const comparable = filters.hours > 0 && recorded.first_captured_at
    && Date.now() - +new Date(recorded.first_captured_at) >= filters.hours * 2 * 60 * 60_000;
  const [partyRows, beforeRows, topRows, buckets] = await Promise.all([
    db.query(`
      select ${partySql("h", BOT_PARAM)} as party, count(*)::int as events
      ${everyParty.from} ${everyParty.whereSql} group by 1`, everyParty.params),
    comparable ? db.query(`
      select count(*)::int as events,
             coalesce(sum(h.stack_size), 0)::text as units,
             coalesce(sum(h.stack_size::numeric * coalesce(h.unit_price, 0)::numeric), 0)::text as solari
      ${before.from} ${before.whereSql}`, before.params) : null,
    db.query(`
      select h.template_id, count(*)::int as events,
             sum(h.stack_size::numeric * coalesce(h.unit_price, 0)::numeric)::text as solari
      ${ranking.from} ${ranking.whereSql} and h.template_id is not null
      group by h.template_id
      order by sum(h.stack_size::numeric * coalesce(h.unit_price, 0)::numeric) desc, h.template_id
      limit 5`, ranking.params),
    historyBuckets(db, filters, unit, safeTimeZone(timeZone), recorded.first_captured_at).catch((error) => {
      // Node can know a newer zone name than this PostgreSQL does.
      if (error.code !== "22023") throw error;
      return historyBuckets(db, filters, unit, "UTC", recorded.first_captured_at);
    })
  ]);
  const previousRow = beforeRows?.rows[0];

  const metadata = adminItemMetadata();
  const counts = Object.fromEntries(partyRows.rows.map((row) => [row.party, Number(row.events)]));
  return {
    capabilities: { exchangeHistory: true },
    unit,
    buckets,
    previous: previousRow ? { events: Number(previousRow.events || 0), units: bigintText(previousRow.units), solari: bigintText(previousRow.solari) } : null,
    topItems: topRows.rows.map((row) => ({
      templateId: String(row.template_id),
      displayName: metadata.get(row.template_id)?.name || String(row.template_id),
      category: metadata.get(row.template_id)?.category || "",
      icon: itemImagePath(repoRoot, row.template_id),
      events: Number(row.events),
      solari: bigintText(row.solari)
    })),
    parties: {
      all: (counts.player || 0) + (counts.bot || 0) + (counts.npc || 0),
      player: counts.player || 0, bot: counts.bot || 0, npc: counts.npc || 0
    },
    exchangeIds: (recorded.exchange_ids || []).map(String)
  };
}

export const exchangeHistoryInternals = Object.freeze({
  HISTORY_SCHEMA,
  HISTORY_TABLE,
  retentionDays,
  resetMigrationState: (db) => migrationState.delete(db)
});

const TREND_DAYS = 30;
const TREND_ITEMS = 2000;

// The average price per day of every item sold in the last 30 days, for the
// small trend lines on the Market Board. An item sold in several grades follows
// its most traded one, because grades differ too much in price to be mixed.
export async function exchangePriceTrends(db, { botOwnerIds = [], blacklist = [] } = {}) {
  const capability = await ensureExchangeHistory(db);
  if (!capability.supported) return { capabilities: { exchangeHistory: false }, reason: capability.reason, days: TREND_DAYS, trends: {} };
  const filters = historyWhere(parseHistoryFilters({ hours: TREND_DAYS * 24, botOwnerIds, blacklist }));
  const { rows } = await db.query(`
    with sales as (
      select h.template_id, coalesce(h.quality_level, 0) as quality,
             least(${TREND_DAYS - 1}, floor(extract(epoch from current_timestamp - h.captured_at) / 86400))::int as age,
             h.stack_size::numeric as units, h.unit_price::numeric as price
      ${filters.from} ${filters.whereSql} and h.template_id is not null and h.unit_price is not null
    ), graded as (
      select template_id, quality, count(*) as events,
             row_number() over (partition by template_id order by count(*) desc, quality) as place
      from sales group by template_id, quality
    ), chosen as (
      select template_id, quality from graded where place = 1 order by events desc, template_id limit ${TREND_ITEMS}
    )
    select s.template_id, s.age, round(sum(s.units * s.price) / sum(s.units))::float8 as price
    from sales s join chosen c using (template_id, quality)
    group by s.template_id, s.age
    order by s.template_id, s.age desc`, filters.params);
  const trends = {};
  for (const row of rows) (trends[row.template_id] ??= []).push([TREND_DAYS - 1 - row.age, row.price]);
  return { capabilities: { exchangeHistory: true }, days: TREND_DAYS, trends };
}
