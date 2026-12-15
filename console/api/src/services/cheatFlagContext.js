import { columnsFor } from "../duneDb.js";
import { DEATH_EVENT_KEY_SQL } from "./combatHistory.js";

const DEATH_RELATED_FLAGS = new Set(["player_died", "died_in_no_dying_map", "player_undermeshed"]);
const NATIVE_COLUMNS = ["actor_id", "universe_time", "map", "partition_id", "event_type", "custom_data"];
const HISTORY_COLUMNS = ["event_key", "happened_at", "map", "victim_id", "victim_name", "killer_id", "killer_type", "killer_name"];
const POSITION_COLUMNS = ["x", "y", "z"];
// These are separate game records with no shared ID. The two known local
// matches are within a second. Leave a small margin and reject ambiguity.
const MATCH_WINDOW = "interval '2 seconds'";

const unavailableContext = new Set(["42P01", "42703", "42501", "42883", "57014"]);
const hasColumns = (columns, required) => required.every((name) => columns.has(name));

function nativeMatchSql(hasPosition) {
  return `
    select ${DEATH_EVENT_KEY_SQL} as event_key, 'game' as source, e.universe_time as happened_at,
      left(e.map, 128) as map, nullif(e.partition_id, 0)::text as partition_id,
      ${hasPosition ? "e.x, e.y, e.z" : "null::float8 as x, null::float8 as y, null::float8 as z"},
      left(e.custom_data->>'m_KillerType', 64) as cause, left(e.custom_data->>'m_DamageType', 128) as damage,
      substring(e.custom_data->>'m_KillerPlayerId' from '^!!act#([1-9][0-9]{0,18})$') as killer_id,
      null::text as killer_name, e.actor_id::text as victim_id, null::text as victim_name
    from controllers c join dune.game_events e on e.actor_id = c.id
    where e.event_type = 0 and e.universe_time between f.event_time - ${MATCH_WINDOW} and f.event_time + ${MATCH_WINDOW}
    limit 2`;
}

const historyMatchSql = `
  select e.event_key, 'combat' as source, e.happened_at, e.map, null::text as partition_id,
    null::float8 as x, null::float8 as y, null::float8 as z, e.killer_type as cause,
    null::text as damage, e.killer_id, e.killer_name, e.victim_id, e.victim_name
  from controllers c join dune_console_combat.combat_events e on e.victim_id = c.id::text
  where e.happened_at between f.event_time - ${MATCH_WINDOW} and f.event_time + ${MATCH_WINDOW}
  limit 2`;

function recordedText(value) {
  const text = value?.trim();
  return text && !/^(none|unknown)$/i.test(text) ? text : null;
}
const validControllerId = (value) => /^[1-9]\d{0,18}$/.test(value ?? "") && BigInt(value) <= 9223372036854775807n;

async function addCombatDetails(db, matches, playerColumns, historyColumns) {
  if (!matches.length) return;
  const [actors, recorder] = await Promise.all([
    columnsFor(db, "actors"), columnsFor(db, "combat_recorder_state", "dune_console_combat")
  ]);
  const canLink = playerColumns.has("player_pawn_id") && hasColumns(actors, ["id", "class"]);
  const canCount = hasColumns(historyColumns, ["victim_id", "happened_at", "killer_type"])
    && hasColumns(recorder, ["singleton", "started_at", "last_capture"]);
  if (!canLink && !canCount) return;

  // Only count the archived events. Each native death can also appear in that
  // archive, and counting both sources would count the same death twice.
  const inputs = matches.map(({ id, account, controller, time }) => ({ id, account, controller, time }));
  try {
    const rows = await db.transaction(async (tx) => {
      await tx.query("set transaction read only; set local statement_timeout = '3s'");
      return (await tx.query(`
        select m.id::text,
          ${canLink ? "pawn.player_id" : "null::text as player_id"},
          ${canCount ? `case when recording.last_capture is not null then deaths.total end as npc_deaths,
            recording.started_at <= m.time - interval '24 hours' and recording.last_capture >= m.time as full_window`
            : "null::int as npc_deaths, false as full_window"}
        from jsonb_to_recordset($1::jsonb) as m(id bigint, account bigint, controller bigint, time timestamptz)
        ${canLink ? `left join lateral (
          select case when count(distinct p.player_pawn_id) = 1 then min(p.player_pawn_id)::text end as player_id
          from dune.player_state p
          join dune.actors a on a.id = p.player_pawn_id and a.class ilike '%PlayerCharacter%'
          where p.account_id = m.account and p.player_controller_id = m.controller and p.player_pawn_id > 0
            and not exists (
              select 1 from dune.player_state other
              where other.player_pawn_id = p.player_pawn_id
                and (other.account_id, other.player_controller_id) is distinct from (m.account, m.controller)
            )
        ) pawn on true` : ""}
        ${canCount ? `left join dune_console_combat.combat_recorder_state recording on recording.singleton
        left join lateral (
          select count(*)::int as total from dune_console_combat.combat_events e
          where e.victim_id = m.controller::text and e.killer_type = 'NPC'
            and e.happened_at >= m.time - interval '24 hours' and e.happened_at <= m.time
        ) deaths on true` : ""}
      `, [JSON.stringify(inputs)])).rows;
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const { id, death } of matches) {
      const row = byId.get(id);
      if (row?.player_id) death.playerId = row.player_id;
      if (row?.npc_deaths != null) death.npcDeaths = { count: row.npc_deaths, partial: row.full_window !== true };
    }
  } catch (error) {
    if (!unavailableContext.has(error.code)) throw error;
  }
}

export async function cheatFlagDeathContext(db, flags) {
  const wanted = flags.filter((flag) => flag.account_id && DEATH_RELATED_FLAGS.has(flag.type))
    .map((flag) => ({ id: flag.id, account_id: flag.account_id }));
  if (!wanted.length) return new Map();

  const [playerColumns, gameColumns, historyColumns] = await Promise.all([
    columnsFor(db, "player_state"), columnsFor(db, "game_events"), columnsFor(db, "combat_events", "dune_console_combat")
  ]);
  if (!hasColumns(playerColumns, ["account_id", "player_controller_id"])) return new Map();
  const sources = [];
  if (hasColumns(gameColumns, NATIVE_COLUMNS)) sources.push(nativeMatchSql(hasColumns(gameColumns, POSITION_COLUMNS)));
  if (hasColumns(historyColumns, HISTORY_COLUMNS)) sources.push(historyMatchSql);
  if (!sources.length) return new Map();

  let matches;
  try {
    matches = await db.transaction(async (tx) => {
      await tx.query("set transaction read only; set local statement_timeout = '3s'");
      const result = await tx.query(`
        select f.id::text as flag_id, m.*,
          exists (
            select 1 from dune.cheater_tracking other
            where other.id <> f.id and other.cheat_type = f.cheat_type and upper(other.fls_id) = upper(f.fls_id)
              and other.event_time between m.happened_at - ${MATCH_WINDOW} and m.happened_at + ${MATCH_WINDOW}
          ) as shared
        from jsonb_to_recordset($1::jsonb) as wanted(id bigint, account_id bigint)
        join dune.cheater_tracking f on f.id = wanted.id
        cross join lateral (
          with controllers as (
            select distinct p.player_controller_id as id from dune.player_state p
            where p.account_id = wanted.account_id and p.player_controller_id > 0
              and not exists (
                select 1 from dune.player_state other where other.player_controller_id = p.player_controller_id
                  and other.account_id > 0 and other.account_id <> p.account_id
              )
          )
          ${sources.map((source) => `(${source})`).join(" union all ")}
        ) m`, [JSON.stringify(wanted)]);

      const byFlag = new Map();
      for (const row of result.rows) {
        const group = byFlag.get(row.flag_id) ?? [];
        group.push(row);
        byFlag.set(row.flag_id, group);
      }
      const selected = [];
      for (const rows of byFlag.values()) {
        const game = rows.filter((row) => row.source === "game");
        const archive = rows.filter((row) => row.source === "combat");
        if (game.length > 1 || archive.length > 1 || rows.some((row) => row.shared)) continue;
        if (game.length && archive.length && game[0].event_key !== archive[0].event_key) continue;
        const event = game[0] ?? archive[0];
        selected.push({
          ...event,
          killer_name: archive[0]?.killer_name ?? event.killer_name,
          victim_name: archive[0]?.victim_name ?? event.victim_name
        });
      }

      const unnamedIds = new Set();
      for (const event of selected) {
        if (!event.victim_name && validControllerId(event.victim_id)) unnamedIds.add(event.victim_id);
        if (event.cause === "Player" && !event.killer_name && validControllerId(event.killer_id)) unnamedIds.add(event.killer_id);
      }
      const names = unnamedIds.size && playerColumns.has("character_name") ? await tx.query(`
        select player_controller_id::text as id, min(nullif(character_name, '')) as name
        from dune.player_state where player_controller_id = any($1::bigint[])
        group by player_controller_id having count(distinct nullif(character_name, '')) = 1`, [[...unnamedIds]]) : { rows: [] };
      const playerNames = new Map(names.rows.map((row) => [row.id, row.name]));

      return selected.map((event) => {
        const coordinates = { x: event.x, y: event.y, z: event.z };
        return { id: event.flag_id, controller: event.victim_id, death: {
          source: event.source,
          time: event.happened_at,
          map: event.map || null,
          partitionId: event.partition_id,
          coordinates: Object.values(coordinates).every(Number.isFinite) ? coordinates : null,
          cause: recordedText(event.cause),
          damage: recordedText(event.damage),
          killer: event.cause === "Player" ? event.killer_name ?? playerNames.get(event.killer_id) ?? null : null,
          victim: event.victim_name ?? playerNames.get(event.victim_id) ?? null
        } };
      });
    });
  } catch (error) {
    // The optional event tables can disappear or change during a game
    // update. The game flag itself remains readable in that case.
    if (unavailableContext.has(error.code)) return new Map();
    throw error;
  }
  const flagsById = new Map(flags.map((flag) => [flag.id, flag]));
  const identified = matches.filter(({ controller }) => validControllerId(controller)).map((match) => {
    const flag = flagsById.get(match.id);
    return { ...match, account: flag.account_id, time: flag.event_time };
  });
  await addCombatDetails(db, identified, playerColumns, historyColumns);
  return new Map(matches.map(({ id, death }) => [id, death]));
}
