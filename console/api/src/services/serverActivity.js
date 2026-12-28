import { columnsFor, currencyStorageMode, tableExists } from "../duneDb.js";
import { xpToLevel } from "../duneDb/presentation.js";
import { exchangeActivityForWalletAlerts } from "./exchangeHistory.js";
import { cheatFlagDeathContext } from "./cheatFlagContext.js";
import { arrivalAugments } from "./arrivalProfile.js";
import { capturePendingArrivals, createArrivalHistory } from "./arrivalSnapshots.js";

const DEFAULT_LIMIT = "1000000";
const ROLES = new Set(["owner", "admin"]);
const RECEIPT_PAGE_SIZE = 10;
const GAME_TRANSFER_PAGE_SIZE = 25;
const DDL = [
  `create table if not exists dune.console_activity_settings (
    singleton boolean primary key default true check (singleton),
    wallet_alert bigint not null check (wallet_alert between 0 and 1000000000000)
  )`,
  `create table if not exists dune.console_activity_transfer (
    id bigint generated always as identity primary key,
    recorded_at timestamptz not null default clock_timestamp(),
    game_build text not null,
    players jsonb not null,
    bases jsonb not null
  )`,
  `create index if not exists console_activity_transfer_time on dune.console_activity_transfer (recorded_at)`,
  `create table if not exists dune.console_activity_session (
    account_id bigint not null,
    started_at timestamptz not null,
    last_seen_at timestamptz not null,
    active_seconds integer not null default 0,
    ended_at timestamptz,
    primary key (account_id, started_at)
  )`,
  `create unique index if not exists console_activity_open_session
    on dune.console_activity_session (account_id) where ended_at is null`,
  `create index if not exists console_activity_session_time
    on dune.console_activity_session (started_at desc)`,
  `create table if not exists dune.console_activity_day (
    day date primary key,
    peak_online integer not null
  )`,
  `create table if not exists dune.console_activity_wallet_event (
    account_id bigint not null,
    recorded_at timestamptz not null default clock_timestamp(),
    amount bigint not null
  )`,
  `create index if not exists console_activity_wallet_event_time
    on dune.console_activity_wallet_event (recorded_at)`,
  `create table if not exists dune.console_activity_wallet (
    sampled_at timestamptz not null,
    observed_at timestamptz not null default statement_timestamp(),
    account_id bigint not null,
    pawn_id bigint,
    xp numeric,
    credits numeric not null,
    primary key (sampled_at, account_id)
  )`,
  `create index if not exists console_activity_wallet_account_time
    on dune.console_activity_wallet (account_id, sampled_at desc)`
];

export function canOpenServerActivity(session) {
  return ROLES.has(session?.tier);
}

export function validWalletAlert(value) {
  if (typeof value !== "string" || !/^\d{1,13}$/.test(value) || BigInt(value) > 1000000000000n) return null;
  return String(BigInt(value));
}

const migrations = new WeakMap();
export async function ensureServerActivity(db) {
  if (await tableExists(db, "console_activity_wallet")) return;
  if (!migrations.has(db)) {
    const migration = db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtext('dune.console_activity_schema'))");
      for (const sql of DDL) await tx.query(sql);
    }).finally(() => migrations.delete(db));
    migrations.set(db, migration);
  }
  await migrations.get(db);
}

export async function walletAlertSetting(db) {
  const result = await db.query("select wallet_alert::text as value from dune.console_activity_settings where singleton");
  return result.rows[0]?.value ?? DEFAULT_LIMIT;
}

export async function saveWalletAlert(db, value) {
  await ensureServerActivity(db);
  await db.query(`insert into dune.console_activity_settings (wallet_alert) values ($1::bigint)
    on conflict (singleton) do update set wallet_alert = excluded.wallet_alert`, [value]);
  return { threshold: value };
}

export async function recordActivityWalletAdjustment(db, result) {
  const account = activityAccount(result.player?.accountId);
  if (!account || account === "0" || result.currencyId !== 0 || !result.ok) return;
  await ensureServerActivity(db);
  await db.query("insert into dune.console_activity_wallet_event (account_id, amount) values ($1, $2)", [account, result.amount]);
}

// Reuse the existing presence observation. Bridge a short handoff, while
// counting only time covered by consecutive samples.
export async function observeActivitySessions(db) {
  if (!(await tableExists(db, "console_player_playtime"))) return;
  await ensureServerActivity(db);
  return db.transaction(async (tx) => {
    const lock = await tx.query("select pg_try_advisory_xact_lock(hashtext('dune.console_activity_sessions')) as acquired");
    if (!lock.rows[0]?.acquired) return;
    await tx.query(`update dune.console_activity_session set ended_at = last_seen_at
      where ended_at is null and last_seen_at < now() - interval '5 minutes'`);
    await tx.query(`
      with observed as (
        select account_id, last_observed_at
        from dune.console_player_playtime
        where session_started_at is not null and last_observed_at >= now() - interval '30 seconds'
      ), recorded as (
        insert into dune.console_activity_session (account_id, started_at, last_seen_at)
        select account_id, last_observed_at, last_observed_at from observed
        on conflict (account_id) where ended_at is null do update set
          active_seconds = dune.console_activity_session.active_seconds +
            case when excluded.last_seen_at - dune.console_activity_session.last_seen_at <= interval '30 seconds'
              then greatest(0, floor(extract(epoch from
                excluded.last_seen_at - dune.console_activity_session.last_seen_at)))::int
              else 0 end,
          last_seen_at = excluded.last_seen_at
        where excluded.last_seen_at > dune.console_activity_session.last_seen_at
      )
      insert into dune.console_activity_day (day, peak_online)
      select (now() at time zone 'UTC')::date, count(*)::int from observed
      on conflict (day) do update set peak_online = excluded.peak_online
      where excluded.peak_online > dune.console_activity_day.peak_online`);
  });
}

export async function observeActivityWallets(db) {
  if (!(await tableExists(db, "player_state"))) return;
  await ensureServerActivity(db);
  const state = await columnsFor(db, "player_state");
  const wallet = await columnsFor(db, "player_virtual_currency_balances");
  const mode = await currencyStorageMode(db);
  const supportsWallet = ["account_id", "player_controller_id"].every((column) => state.has(column))
    && ["player_controller_id", "currency_id", "balance"].every((column) => wallet.has(column)) && mode;
  const [links, entities] = await Promise.all([columnsFor(db, "actor_fgl_entities"), columnsFor(db, "fgl_entities")]);
  const supportsProgression = state.has("player_pawn_id") && ["entity_id", "actor_id", "slot_name"].every((column) => links.has(column))
    && ["entity_id", "components"].every((column) => entities.has(column));
  await db.transaction(async (tx) => {
    const lock = await tx.query("select pg_try_advisory_xact_lock(hashtext('dune.console_activity_wallets')) as acquired");
    if (!lock.rows[0]?.acquired) return;
    if (supportsWallet) {
      // get_solaris_id() is only present in the older numeric wallet schema.
      const key = mode === "smallint" ? "dune.get_solaris_id()::text" : "'Solaris'";
      await tx.query(`
        with sample as (
          select date_trunc('hour', now(), 'UTC') as at
          where not exists (
            select 1 from dune.console_activity_wallet
            where account_id = 0 and sampled_at = date_trunc('hour', now(), 'UTC')
          )
        ), roster as (
          select distinct account_id, player_controller_id from dune.player_state
          where account_id > 0 and player_controller_id > 0
        ), holdings as (
          select r.account_id, coalesce(sum(w.balance), 0) as credits
          from roster r cross join sample
          left join dune.player_virtual_currency_balances w
            on w.player_controller_id = r.player_controller_id and w.currency_id::text = ${key}
          group by r.account_id
        )
        insert into dune.console_activity_wallet (sampled_at, account_id, credits, pawn_id, xp)
        select sample.at, h.account_id, h.credits, ${supportsProgression ? `progress.pawn_id,
          case when progress.xp ~ '^[0-9]{1,19}$' then progress.xp::numeric end` : "null::bigint, null::numeric"}
        from sample cross join holdings h
        ${supportsProgression ? `left join lateral (
          select ps.player_pawn_id as pawn_id, e.components->'FLevelComponent'->1->>'TotalXPEarned' as xp
          from dune.player_state ps
          join dune.actor_fgl_entities a on a.actor_id = ps.player_pawn_id and a.slot_name = 'DuneCharacter'
          join dune.fgl_entities e on e.entity_id = a.entity_id
          where ps.account_id = h.account_id
          order by ${state.has("last_login_time") ? "ps.last_login_time desc nulls last, " : ""}ps.player_pawn_id desc, a.entity_id
          limit 1
        ) progress on true` : ""}
        union all select sample.at, 0, coalesce((select sum(credits) from holdings), 0), null, null from sample
        on conflict do nothing`);
    }
    await tx.query("delete from dune.console_activity_wallet where sampled_at < now() - interval '7 days'");
    await tx.query("delete from dune.console_activity_wallet_event where recorded_at < now() - interval '7 days'");
    await tx.query("delete from dune.console_activity_session where ended_at < now() - interval '30 days'");
    await tx.query("delete from dune.console_activity_day where day < (now() at time zone 'UTC')::date - 29");
    await tx.query("delete from dune.console_activity_transfer where recorded_at < now() - interval '90 days'");
  });
}

const decimalId = /^\d{1,19}$/;
export function activityAccount(value) {
  return decimalId.test(String(value ?? "")) && BigInt(value) <= 9223372036854775807n ? String(BigInt(value)) : null;
}

async function hasCharacterNames(db) {
  const columns = await columnsFor(db, "player_state");
  return columns.has("account_id") && columns.has("character_name");
}

export async function searchPlayers(db, query) {
  if (!(await hasCharacterNames(db))) return [];
  return (await db.query(`
    select account_id::text as id, min(character_name) as name
    from dune.player_state where account_id > 0 and nullif(character_name, '') is not null
      and ($1 = '' or strpos(lower(character_name), lower($1)) > 0)
    group by account_id
    order by name, id limit 40`, [query])).rows;
}

async function nameAccounts(db, rows) {
  if (!rows.length || !(await hasCharacterNames(db))) return rows;
  const ids = [...new Set(rows.map((row) => row.account_id).filter((id) => id !== "0"))];
  if (!ids.length) return rows;
  const result = await db.query(`select account_id::text as id, min(nullif(character_name, '')) as name
    from dune.player_state where account_id = any($1::bigint[]) group by account_id`, [ids]);
  const names = new Map(result.rows.map(({ id, name }) => [id, name]));
  return rows.map((row) => ({ ...row, name: names.get(row.account_id) ?? null }));
}

export async function activitySessionView(db, account, query) {
  await ensureServerActivity(db);
  const [daily, sessions, players, progression] = await Promise.all([
    db.query(`
      with daily as (
        select (started_at at time zone 'UTC')::date as day, count(*)::int as logins,
               round(avg(active_seconds) filter (where ended_at is not null))::int as average_seconds
        from dune.console_activity_session
        where (started_at at time zone 'UTC')::date >= (now() at time zone 'UTC')::date - 29
          and ($1::bigint = 0 or account_id = $1::bigint)
        group by 1
      )
      select coalesce(daily.day, sampled.day)::text as day, coalesce(daily.logins, 0) as logins,
        daily.average_seconds, case when $1::bigint = 0 then sampled.peak_online end as peak_online
      from daily full join dune.console_activity_day sampled using (day)
      order by coalesce(daily.day, sampled.day) desc limit 30`, [account]),
    db.query(`
      select s.account_id::text as account_id, s.started_at, s.last_seen_at, s.active_seconds,
             s.ended_at, (s.ended_at is null and s.last_seen_at >= now() - interval '30 seconds') as active
      from dune.console_activity_session s
      where $1::bigint = 0 or s.account_id = $1::bigint
      order by s.started_at desc, s.account_id desc limit 100`, [account]),
    searchPlayers(db, query),
    account === "0" ? { rows: [] } : db.query(`
      with samples as (
        select observed_at, xp, credits, pawn_id,
          lag(observed_at) over history as previous_at, lag(xp) over history as previous_xp,
          lag(pawn_id) over history as previous_pawn, lag(credits) over history as previous_credits
        from dune.console_activity_wallet where account_id = $1::bigint
        window history as (order by sampled_at)
      )
      select observed_at as sampled_at, xp::text, credits::text,
        case when observed_at - previous_at <= interval '2 hours' and pawn_id = previous_pawn
          then (xp - previous_xp)::text end as xp_change,
        case when observed_at - previous_at <= interval '2 hours'
          then (credits - previous_credits)::text end as credits_change
      from samples order by observed_at desc`, [account])
  ]);
  return {
    days: daily.rows, sessions: await nameAccounts(db, sessions.rows), players,
    progression: progression.rows.map((row) => ({ ...row, level: row.xp === null ? null : xpToLevel(Number(row.xp)) }))
  };
}

export async function activityEconomyView(db, account, query, { exchangeBlacklist = [] } = {}) {
  await ensureServerActivity(db);
  // Check all accounts in each compared snapshot pair, including changes
  // below the alert threshold, before assigning a server change to one player.
  const [samples, alertRows, players, threshold] = await Promise.all([
    db.query(`select observed_at as sampled_at, credits::text from dune.console_activity_wallet
      where account_id = $1::bigint order by sampled_at`, [account]),
    db.query(`
      with steps as (
        select account_id, sampled_at as sample_bucket, observed_at as sampled_at, credits,
          lag(sampled_at) over by_account as previous_bucket,
          lag(credits) over by_account as previous, lag(observed_at) over by_account as previous_at
        from dune.console_activity_wallet where ($1::bigint = 0 or account_id = $1::bigint)
        window by_account as (partition by account_id order by sampled_at)
      ), setting as (
        select coalesce((select wallet_alert from dune.console_activity_settings where singleton), $2::bigint) as threshold
      ), alerts as (
        select account_id, sampled_at, previous_at, sample_bucket, previous_bucket, credits, previous, credits - previous as delta
        from steps cross join setting
        where threshold > 0 and abs(credits - previous) >= threshold
          and sampled_at - previous_at <= interval '2 hours'
        order by sampled_at desc, abs(credits - previous) desc, account_id limit 100
      )
      select a.account_id::text,
        to_char(a.sampled_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as sampled_at,
        to_char(a.previous_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as previous_at,
        delta::text,
        credits::text, previous::text,
        contributor.account_id::text as "soleAccountId",
        (select sum(e.amount)::text from dune.console_activity_wallet_event e
          where (a.account_id = 0 or e.account_id = a.account_id)
            and e.recorded_at >= previous_at and e.recorded_at < sampled_at) as admin_adjustment,
        exists (select 1 from dune.console_activity_transfer t
          where t.recorded_at >= previous_at and t.recorded_at < sampled_at
            and (a.account_id = 0 or t.players @> jsonb_build_array(jsonb_build_object('accountId', a.account_id::text)))) as "recordedTransfer"
      from alerts a
      left join lateral (
        select min(changes.account_id) as account_id
        from (
          select w.account_id,
            sum(case when w.sampled_at = a.sample_bucket then w.credits else -w.credits end) as delta
          from dune.console_activity_wallet w
          where a.account_id = 0 and w.account_id > 0 and w.sampled_at in (a.previous_bucket, a.sample_bucket)
          group by w.account_id
        ) changes
        where changes.delta <> 0
        having count(*) = 1 and min(changes.delta) = a.delta
      ) contributor on a.account_id = 0
      order by a.sampled_at desc, abs(a.delta) desc, a.account_id`, [account, DEFAULT_LIMIT]),
    searchPlayers(db, query),
    walletAlertSetting(db)
  ]);
  const alerts = await nameAccounts(db, alertRows.rows);
  const exchange = exchangeBlacklist === null ? [] : await exchangeActivityForWalletAlerts(db, alerts, exchangeBlacklist);
  return {
    samples: samples.rows,
    alerts: alerts.map((row, index) => ({ ...row, exchange: exchange[index]?.events ? exchange[index] : null })),
    players,
    threshold
  };
}

// The game's import increments the character's cumulative counter without
// calling the Console transfer service. The counter is evidence of a change,
// never of the origin, arrival time or the player's source inventory.
async function gameTransferSource(db) {
  const [players, states] = await Promise.all([
    columnsFor(db, "player_state"), columnsFor(db, "encrypted_player_state")
  ]);
  if (!players.has("character_name") || !players.has("transfer_count")) return null;
  if (!players.has("id")) return "counts";
  // player_state filters out deleted characters. A new character on the
  // same account must not inherit the previous character's transfer count.
  if (players.has("account_id") && ["id", "account_id", "character_state", "encrypted_character_name", "transfer_count"]
    .every((column) => states.has(column))) return "encrypted_player_state";
  return "player_state";
}

export async function observeActivityTransfers(db) {
  const source = await gameTransferSource(db);
  if (!source || source === "counts") return source;
  const pending = await db.transaction(async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtext('dune.console_activity_game_transfer'))");
    const initialized = await tableExists(tx, "console_activity_game_transfer");
    const recording = await tableExists(tx, "console_activity_arrival");
    if (!recording) await createArrivalHistory(tx);
    // Create and seed together, including on upgrades with existing receipts.
    // An empty first scan still establishes the baseline.
    if (!initialized) await tx.query(`create table dune.console_activity_game_transfer (
      character_id bigint primary key,
      transfer_count integer not null,
      detected_at timestamptz
    )`);
    // Only changes after the baseline qualify. Existing detection timestamps
    // from an older Console must not be backfilled with present-day inventory.
    const added = await tx.query(`with changed as (
      insert into dune.console_activity_game_transfer (character_id, transfer_count, detected_at)
      select p.id, p.transfer_count, case when $1 then statement_timestamp() end
      from dune.${source} p
      left join dune.console_activity_game_transfer seen on seen.character_id = p.id
      where p.transfer_count > 0 and (seen.character_id is null or p.transfer_count > seen.transfer_count)
      on conflict (character_id) do update set transfer_count = excluded.transfer_count, detected_at = excluded.detected_at
      returning character_id, transfer_count, detected_at
    )
    insert into dune.console_activity_arrival (character_id, transfer_count, detected_at, retry_at)
      select character_id, transfer_count, detected_at, detected_at from changed where $2 and detected_at is not null
      on conflict (character_id, transfer_count) do nothing`,
    [initialized, recording]);
    await tx.query("delete from dune.console_activity_arrival where detected_at <= now() - interval '90 days'");
    return added.rowCount > 0 || (await tx.query(
      "select 1 from dune.console_activity_arrival where retry_at <= now() limit 1"
    )).rows.length > 0;
  });
  if (pending) await capturePendingArrivals(db);
  return source;
}

async function gameTransferPage(db, page) {
  const source = await observeActivityTransfers(db);
  if (!source) return [];
  const params = [GAME_TRANSFER_PAGE_SIZE + 1, page * GAME_TRANSFER_PAGE_SIZE];
  if (source === "counts") return (await db.query(`
    select character_name as name, transfer_count as count from dune.player_state
    where transfer_count > 0 order by transfer_count desc, character_name limit $1 offset $2`, params)).rows;
  const history = source === "encrypted_player_state";
  return (await db.query(`
    select ${history ? "dune.decrypt_user_data(p.encrypted_character_name)" : "p.character_name"} as name,
           p.transfer_count as count, seen.detected_at,
           a.id::text as arrival_id, a.captured_at, a.retry_at,
           case when a.captured_at is null then (
             select max(prior.id)::text from dune.console_activity_arrival prior
             where prior.character_id=p.id and prior.transfer_count<p.transfer_count
               and prior.captured_at is not null and prior.detected_at > now() - interval '90 days'
           ) end as previous_arrival_id,
           ${history ? `p.character_state = 'Deleted' as deleted,
             case when p.character_state = 'Deleted' then (
               select active.character_name from dune.player_state active
               where active.account_id = p.account_id limit 1
             ) end as current_name` : "false as deleted, null as current_name"}
    from dune.${source} p
    left join dune.console_activity_game_transfer seen on seen.character_id = p.id and seen.transfer_count = p.transfer_count
    left join dune.console_activity_arrival a on a.character_id = p.id and a.transfer_count = p.transfer_count
      and a.detected_at > now() - interval '90 days'
    where p.transfer_count > 0
    order by seen.detected_at desc nulls last, p.id desc limit $1 offset $2`, params)).rows
    .map(({ arrival_id, captured_at, retry_at, previous_arrival_id, ...row }) => {
      if (previous_arrival_id) row.previous_arrival_id = previous_arrival_id;
      if (!arrival_id) return row;
      if (captured_at) return { ...row, arrival_id, arrival_status: "captured" };
      return { ...row, arrival_status: retry_at ? "pending" : "unavailable" };
    });
}

export async function activityTransfersView(db, before, gamePage = 0) {
  await ensureServerActivity(db);
  const [recent, hasLedger, gameRows] = await Promise.all([
    db.query(`select t.id::text, t.recorded_at, t.game_build,
        jsonb_array_length(t.players) as player_count, jsonb_array_length(t.bases) as base_count
      from dune.console_activity_transfer t where $1::bigint is null or t.id < $1
      order by t.id desc limit 26`, [before]),
    tableExists(db, "console_character_transfer_ledger"),
    before ? [] : gameTransferPage(db, gamePage)
  ]);
  const ledger = hasLedger && !before ? (await db.query(`
    select l.kind, l.transferred_at, l.details->>'mode' as mode, l.target_ref,
           coalesce(ps.character_name, '') as name
    from dune.console_character_transfer_ledger l
    left join lateral (
      select p.character_name from dune.accounts a
      join dune.player_state p on p.account_id = a.id
      where upper(a."user") = l.fls limit 1
    ) ps on true
    where l.kind in ('run', 'base') order by l.transferred_at desc limit 100`)).rows : [];
  const entries = recent.rows.slice(0, 25);
  return { entries, next: recent.rows.length > entries.length ? entries.at(-1).id : null, ledger,
    gameCounts: gameRows.slice(0, GAME_TRANSFER_PAGE_SIZE), hasMoreGameCounts: gameRows.length > GAME_TRANSFER_PAGE_SIZE };
}

export async function activityTransferReceipt(db, id, offset) {
  await ensureServerActivity(db);
  const result = await db.query(`select
    jsonb_path_query_array(players, '$[$start to $end]', bounds) as players,
    jsonb_path_query_array(bases, '$[$start to $end]', bounds) as bases,
    greatest(jsonb_array_length(players), jsonb_array_length(bases)) > ($2::int + $3::int) as more
    from dune.console_activity_transfer
    cross join lateral (select jsonb_build_object('start', $2::int, 'end', $2::int + $3::int - 1) as bounds) range
    where id = $1::bigint`, [id, offset, RECEIPT_PAGE_SIZE]);
  const row = result.rows[0];
  return row ? { players: row.players, bases: row.bases, next: row.more ? offset + RECEIPT_PAGE_SIZE : null } : null;
}

// The game's own cheat log (dune.cheater_tracking, written by dune.log_cheating).
// Severity is the Console's grouping; a type added by a newer game build is
// shown under its raw name as "review".
const CHEAT_FLAG_SEVERITY = {
  item_dup_on_store_vbt: "high",
  item_dup_on_restore_vbt: "high",
  item_dup_on_suicide_after_travel: "high",
  exchange_order_dupe: "high",
  exchange_negative_solaris: "high",
  negative_solaris: "high",
  item_action_while_persistence_off: "review",
  player_undermeshed: "review",
  forced_respawn: "review",
  died_in_no_dying_map: "review",
  player_died: "info"
};
const SEVERITY_RANK = { info: 0, review: 1, high: 2 };
const CHEAT_FLAG_PAGE_SIZE = 50;

const cheatFlagSeverity = (type) => Object.hasOwn(CHEAT_FLAG_SEVERITY, type) ? CHEAT_FLAG_SEVERITY[type] : "review";

export function cheatFlagFilters(type, minSeverity) {
  const cleanType = type ?? "";
  const cleanSeverity = minSeverity ?? "";
  if (cleanType && !/^[a-zA-Z0-9_-]{1,64}$/.test(cleanType)) return null;
  if (cleanSeverity && !Object.hasOwn(SEVERITY_RANK, cleanSeverity)) return null;
  return { type: cleanType, minSeverity: cleanSeverity };
}

export async function activityCheatFlagsView(db, account, query, filters, before) {
  const players = await searchPlayers(db, query);
  if (!(await tableExists(db, "cheater_tracking"))) return { supported: false, flags: [], types: [], total: 0, next: null, players };
  const [hasAccounts, hasNames] = await Promise.all([tableExists(db, "accounts"), hasCharacterNames(db)]);
  // A character filter matches the account's FLS id; without dune.accounts it matches nothing.
  const forAccount = hasAccounts
    ? `($1::bigint = 0 or upper(ct.fls_id) in (select upper(a."user") from dune.accounts a where a.id = $1::bigint))`
    : "$1::bigint = 0";
  const counts = await db.query(`select ct.cheat_type::text as type, count(*)::int as count
    from dune.cheater_tracking ct where ${forAccount} group by 1 order by 2 desc, 1`, [account]);
  const types = counts.rows.map((row) => ({ ...row, severity: cheatFlagSeverity(row.type) }));
  // Severity lives here, not in the game, so both filters resolve to a list of types.
  const selected = types.filter((row) => (!filters.type || row.type === filters.type)
    && (!filters.minSeverity || SEVERITY_RANK[row.severity] >= SEVERITY_RANK[filters.minSeverity]));
  const filtered = Boolean(filters.type || filters.minSeverity);
  const rows = await db.query(`
    select ct.id::text, ct.event_time, ct.fls_id, ct.cheat_type::text as type,
      ${hasAccounts ? "who.account_id, who.name" : "null::text as account_id, null::text as name"}
    from dune.cheater_tracking ct
    ${hasAccounts ? `left join lateral (
      select a.id::text as account_id, ${hasNames ? "nullif(p.character_name, '')" : "null::text"} as name
      from dune.accounts a ${hasNames ? "left join dune.player_state p on p.account_id = a.id" : ""}
      where upper(a."user") = upper(ct.fls_id)
      order by name nulls last, a.id limit 1
    ) who on true` : ""}
    where ${forAccount}
      and (not $2::boolean or ct.cheat_type::text = any($3::text[]))
      and ($4::bigint is null or ct.id < $4::bigint)
    order by ct.id desc limit ${CHEAT_FLAG_PAGE_SIZE + 1}`,
  [account, filtered, selected.map((row) => row.type), before]);
  const page = rows.rows.slice(0, CHEAT_FLAG_PAGE_SIZE);
  const context = await cheatFlagDeathContext(db, page);
  const flags = page.map((row) => ({ ...row, severity: cheatFlagSeverity(row.type), death: context.get(row.id) ?? null }));
  return {
    supported: true,
    flags,
    types,
    total: selected.reduce((sum, row) => sum + row.count, 0),
    next: rows.rows.length > CHEAT_FLAG_PAGE_SIZE ? flags.at(-1).id : null,
    players
  };
}

function addStack(total, value) {
  const text = String(value ?? "");
  return /^\d{1,30}$/.test(text) && (typeof value !== "number" || Number.isSafeInteger(value)) ? total + BigInt(text) : total;
}

export function baseTransferCoins(exported) {
  try {
    const entries = JSON.parse(exported.text).entries;
    if (!Array.isArray(entries)) return null;
    return String(entries.reduce((total, row) => row.kind === "itm" && row.data?.template_id === "SolarisCoin"
      ? addStack(total, row.data.stack_size) : total, 0n));
  } catch {
    return null;
  }
}

// Summarize the persisted roll fields only. A shape anomaly is independently
// reviewable and doesn't depend on guessing combat formulas or grade caps.
export function summarizeActivityInventory(rows) {
  let coins = 0n;
  let augmentedItems = 0;
  const gear = [];
  for (const row of rows) {
    if (row.template_id === "SolarisCoin") coins = addStack(coins, row.stack_size);
    const augments = arrivalAugments(row.stats);
    if (!augments) continue;
    augmentedItems++;
    if (gear.length < 50) gear.push({ template: String(row.template_id).slice(0, 120), augments });
  }
  return { coins: String(coins), gear, augmentedItems };
}

export async function captureTransferProfile(db, player) {
  const wallet = await db.query(`select currency_id::text as currency, balance::text as balance
    from dune.player_virtual_currency_balances where player_controller_id = $1 order by currency_id`, [player.controllerId]);
  const items = await db.query(`select i.template_id, i.stack_size::text, i.stats
      from dune.items i join dune.inventories inv on inv.id = i.inventory_id
      where inv.actor_id = $1 and (i.template_id = 'SolarisCoin' or i.stats ? 'FAugmentedItemStats')
      order by i.id`, [player.pawnId]);
  const account = await db.query("select account_id::text from dune.player_state where player_controller_id = $1 limit 1", [player.controllerId]);
  return { wallet: wallet.rows, accountId: account.rows[0]?.account_id ?? null, ...summarizeActivityInventory(items.rows) };
}

export async function recordTransferActivity(tx, build, players, bases) {
  if (!players.length && !bases.length) return;
  await tx.query(`insert into dune.console_activity_transfer (game_build, players, bases)
    values ($1, $2::jsonb, $3::jsonb)`, [String(build ?? "").slice(0, 64), JSON.stringify(players), JSON.stringify(bases)]);
}
