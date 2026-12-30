import { columnsFor, tableExists } from "../duneDb.js";

// What the Landsraad board shows beside the overview: both factions' amounts per
// house, the strongest contributors, the exact term times and the last vote.
// Read-only and limited to the newest term.
const TOP_CONTRIBUTORS = 6;

// The term columns carry no zone in some schemas. Letting the database cast them
// uses the zone the game wrote them in, so the browser gets a real instant.
const instant = (column) => `to_char(t.${column}::timestamptz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

async function lastVote(db) {
  if (!(await tableExists(db, "landsraad_decree_votes")) || !(await tableExists(db, "landsraad_decrees"))) return null;
  const columns = await columnsFor(db, "landsraad_decree_votes");
  if (!columns.has("term_id") || !columns.has("decree_id")) return null;
  const { rows } = await db.query(`
    select v.term_id::text as term_id, d.decree_name as name, count(*)::int as votes
    from dune.landsraad_decree_votes v
    join dune.landsraad_decrees d on d.id = v.decree_id
    where v.term_id = (select max(term_id) from dune.landsraad_decree_votes)
    group by v.term_id, d.decree_name
    order by count(*) desc, d.decree_name
    limit 20`);
  if (!rows.length) return null;
  return { termId: rows[0].term_id, decrees: rows.map((row) => ({ name: row.name, votes: row.votes })) };
}

export async function landsraadBoard(db) {
  const none = { termId: "", startsAt: null, endsAt: null, factions: [], contributors: [], lastVote: null };
  if (!(await tableExists(db, "landsraad_decree_term")) || !(await tableExists(db, "landsraad_tasks"))) return none;
  const columns = await columnsFor(db, "landsraad_decree_term");
  const term = (await db.query(`
    select t.term_id::text as term_id,
           ${columns.has("start_time") ? instant("start_time") : "null"} as starts_at,
           ${columns.has("end_time") ? instant("end_time") : "null"} as ends_at
    from dune.landsraad_decree_term t
    order by t.term_id desc
    limit 1`)).rows[0];
  if (!term) return none;

  const hasFactions = await tableExists(db, "factions");
  const factions = hasFactions && await tableExists(db, "landsraad_task_faction_contributions") ? (await db.query(`
    select fc.task_id::text as task_id, f.name as faction, sum(fc.amount)::float8 as amount
    from dune.landsraad_task_faction_contributions fc
    join dune.landsraad_tasks t on t.id = fc.task_id
    join dune.factions f on f.id = fc.faction_id
    where t.term_id = $1 and f.name <> 'None'
    group by fc.task_id, f.name
    order by fc.task_id, f.name`, [term.term_id])).rows : [];

  const contributors = hasFactions && await tableExists(db, "landsraad_task_player_contributions") ? (await db.query(`
    select ranked.task_id, ranked.player_id, coalesce(ps.character_name, '') as name, coalesce(f.name, '') as faction, ranked.amount
    from (
      select pc.task_id::text as task_id, pc.player_id, pc.faction_id, pc.amount::float8 as amount,
             row_number() over (partition by pc.task_id order by pc.amount desc, pc.player_id) as place
      from dune.landsraad_task_player_contributions pc
      join dune.landsraad_tasks t on t.id = pc.task_id
      where t.term_id = $1 and pc.amount > 0
    ) ranked
    left join dune.player_state ps on ps.player_controller_id = ranked.player_id
    left join dune.factions f on f.id = ranked.faction_id
    where ranked.place <= ${TOP_CONTRIBUTORS}
    order by ranked.task_id, ranked.place`, [term.term_id])).rows : [];

  return {
    termId: term.term_id,
    startsAt: term.starts_at || null,
    endsAt: term.ends_at || null,
    factions: factions.map((row) => ({ taskId: row.task_id, faction: row.faction, amount: Number(row.amount) || 0 })),
    contributors: contributors.map((row) => ({ taskId: row.task_id, playerId: String(row.player_id), name: row.name, faction: row.faction, amount: Number(row.amount) || 0 })),
    lastVote: await lastVote(db)
  };
}
