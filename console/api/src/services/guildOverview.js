import { guildBaseCounts, tableExists } from "../duneDb.js";
import { readGuildChanges } from "./guildChanges.js";

const DAYS = 14;
const DAY_MS = 86_400_000;
const CACHE_MS = 60_000;
const MAX_SESSIONS = 50_000;

async function storageTypes(db) {
  const required = ["placeables", "inventories", "items", "actor_fgl_entities", "permission_actor_rank"];
  for (const table of required) if (!(await tableExists(db, table))) return null;
  const { rows } = await db.query(`
    with guild_bases as (
      select distinct par.permission_actor_id as actor_id, gm.guild_id
      from dune.permission_actor_rank par
      join dune.guild_members gm on gm.player_id = par.player_id
      where par.rank = 1
    )
    select gb.guild_id::text as guild_id, count(distinct i.template_id)::int as item_types
    from guild_bases gb
    join dune.actor_fgl_entities afe on afe.actor_id = gb.actor_id
    join dune.placeables p on p.owner_entity_id = afe.entity_id and p.is_hologram = false
    join dune.inventories inv on inv.actor_id = p.id
    join dune.items i on i.inventory_id = inv.id
    group by gb.guild_id`);
  return new Map(rows.map((row) => [row.guild_id, row.item_types]));
}

// How many different members were online on each of the last days (UTC), from
// the sessions the console records. Null when nothing has been recorded.
async function membersByDay(db, now) {
  if (!(await tableExists(db, "console_activity_session"))) return null;
  const today = Math.floor(now / DAY_MS);
  const first = new Date((today - DAYS + 1) * DAY_MS).toISOString().slice(0, 10);
  const { rows } = await db.query(`
    select gm.guild_id::text as guild_id, s.account_id::text as account_id,
           (s.started_at at time zone 'UTC')::date - $1::date as from_day,
           (s.last_seen_at at time zone 'UTC')::date - $1::date as to_day
    from dune.console_activity_session s
    join dune.player_state ps on ps.account_id = s.account_id
    join dune.guild_members gm on gm.player_id = ps.player_controller_id
    where s.started_at >= $1::date - interval '7 days' and s.last_seen_at >= $1::date
    limit ${MAX_SESSIONS}`, [first]);
  const recorded = (await db.query("select min(started_at) as first from dune.console_activity_session")).rows[0]?.first;
  if (!recorded) return null;
  const seen = new Map();
  for (const row of rows) {
    if (!seen.has(row.guild_id)) seen.set(row.guild_id, Array.from({ length: DAYS }, () => new Set()));
    for (let day = Math.max(0, row.from_day); day <= Math.min(DAYS - 1, row.to_day); day += 1) seen.get(row.guild_id)[day].add(row.account_id);
  }
  const byGuild = new Map([...seen].map(([guildId, days]) => [guildId, days.map((accounts) => accounts.size)]));
  // Days before recording began are unknown, not empty.
  const missing = Math.max(0, Math.min(DAYS, Math.floor(+new Date(recorded) / DAY_MS) - (today - DAYS + 1)));
  return { byGuild, missing };
}

const cache = new WeakMap();

export function clearGuildOverview(db) {
  cache.delete(db);
}

/** The numbers on the guild cards: bases, stored item types and members online per day. */
export async function guildOverview(db, auditLog, now = Date.now()) {
  let entry = cache.get(db);
  if (!entry || now - entry.at >= CACHE_MS) {
    entry = { at: now, value: loadNumbers(db, now) };
    cache.set(db, entry);
    entry.value.catch(() => { if (cache.get(db) === entry) cache.delete(db); });
  }
  const [guilds, changes] = await Promise.all([entry.value, readGuildChanges(auditLog, null)]);
  return { guilds, days: DAYS, changes: changes.rows };
}

async function loadNumbers(db, now) {
  if (!(await tableExists(db, "guilds")) || !(await tableExists(db, "guild_members"))) return {};
  const ids = (await db.query("select guild_id::text as id from dune.guilds order by guild_id")).rows.map((row) => row.id);
  // Each number is an extra: one unreadable source must not hide the others.
  const [bases, storage, activity] = await Promise.all([
    guildBaseCounts(db).catch(() => null), storageTypes(db).catch(() => null), membersByDay(db, now).catch(() => null)
  ]);
  return Object.fromEntries(ids.map((id) => [id, {
    bases: bases ? bases.get(id) || 0 : null,
    itemTypes: storage ? storage.get(id) || 0 : null,
    online: activity ? (activity.byGuild.get(id) || Array(DAYS).fill(0)).slice(activity.missing) : null
  }]));
}
