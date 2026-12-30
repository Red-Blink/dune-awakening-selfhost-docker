import { currencyStorageMode, tableExists } from "../duneDb.js";
import { xpToLevel } from "../duneDb/presentation.js";

const MAX_PLAYERS = 200;

const cleanIds = (ids) => [...new Set(String(ids || "").split(",").map((id) => id.trim()).filter((id) => /^\d{1,19}$/.test(id)))].slice(0, MAX_PLAYERS);

// Narrows the roster to the given characters, for example one guild. No parameter means everybody.
export const requestedActorIds = (ids) => ids === null ? undefined : cleanIds(ids);

// Level, guild and Solari of the players one roster page shows. The roster
// itself stays free of these joins, because every player picker reads it.
export async function playerRosterDetails(db, ids) {
  const pawnIds = cleanIds(ids);
  if (!pawnIds.length || !(await tableExists(db, "player_state"))) return { players: {} };
  const [hasLevels, hasGuilds, currency] = await Promise.all([
    Promise.all([tableExists(db, "actor_fgl_entities"), tableExists(db, "fgl_entities")]).then((found) => found.every(Boolean)),
    Promise.all([tableExists(db, "guilds"), tableExists(db, "guild_members")]).then((found) => found.every(Boolean)),
    currencyStorageMode(db)
  ]);
  // The wallet names Solari by an enum label or by the small number 0.
  const solari = currency === "enum" ? "'Solaris'" : "'0'";
  const { rows } = await db.query(`
    select ps.player_pawn_id::text as id,
           ${hasLevels ? `(select (fe.components->'FLevelComponent'->1->>'TotalXPEarned')::bigint
              from dune.actor_fgl_entities afe join dune.fgl_entities fe on fe.entity_id = afe.entity_id
              where afe.actor_id = ps.player_pawn_id and afe.slot_name = 'DuneCharacter' and fe.components ? 'FLevelComponent' limit 1)` : "null::bigint"} as xp,
           ${hasGuilds ? `(select g.guild_name from dune.guild_members gm join dune.guilds g on g.guild_id = gm.guild_id
              where gm.player_id = ps.player_controller_id limit 1)` : "null::text"} as guild,
           ${currency ? `(select sum(b.balance)::text from dune.player_virtual_currency_balances b
              where b.player_controller_id = ps.player_controller_id and b.currency_id::text = ${solari})` : "null::text"} as solari
    from dune.player_state ps
    where ps.player_pawn_id = any($1::bigint[])`, [pawnIds]);
  return {
    players: Object.fromEntries(rows.map((row) => [row.id, {
      level: row.xp === null ? null : xpToLevel(Number(row.xp)),
      guild: row.guild || "",
      solari: currency ? row.solari || "0" : null
    }]))
  };
}
