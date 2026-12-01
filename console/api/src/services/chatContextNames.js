import { columnsFor, tableExists } from "../duneDb.js";
import { mapChatRegionForServerMap } from "./mapChatRegions.js";

// Names for the two stored chat contexts: a guild id, and a "Region.dimension"
// map routing key. A missing source is null, which leaves rows unresolved: tables
// vanish briefly during a database restore.
export async function loadChatContextNames(db) {
  let guilds = null;
  let maps = null;
  if (await tableExists(db, "guilds")) {
    const columns = await columnsFor(db, "guilds");
    if (columns.has("guild_id") && columns.has("guild_name")) {
      const result = await db.query("select guild_id::text as id, guild_name as name from dune.guilds where nullif(guild_name, '') is not null");
      guilds = new Map();
      for (const row of result.rows) guilds.set(String(row.id), String(row.name));
    }
  }
  if (await tableExists(db, "world_partition")) {
    const columns = await columnsFor(db, "world_partition");
    if (["map", "dimension_index", "label"].every(name => columns.has(name))) {
      const result = await db.query(`select map, dimension_index, label from dune.world_partition
        where nullif(map, '') is not null and dimension_index is not null and nullif(label, '') is not null`);
      maps = new Map();
      const ambiguous = new Set();
      for (const row of result.rows) {
        const key = `${mapChatRegionForServerMap(row.map)}.${Number(row.dimension_index)}`;
        if (maps.has(key) && maps.get(key) !== row.label) ambiguous.add(key);
        else maps.set(key, String(row.label));
      }
      // Several partitions can share one routing key; naming one would be a guess.
      for (const key of ambiguous) maps.delete(key);
    }
  }
  return { guilds, maps };
}
