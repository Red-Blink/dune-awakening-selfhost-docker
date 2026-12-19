import test from "node:test";
import assert from "node:assert/strict";
import { loadChatContextNames } from "../src/services/chatContextNames.js";

function fakeDb(tables) {
  return { query: async (sql, params = []) => {
    if (sql.includes("to_regclass")) return { rows: [{ exists: Object.hasOwn(tables, params[0].replace("dune.", "")) }] };
    if (sql.includes("information_schema.columns")) return { rows: tables[params[1]].columns.map(column_name => ({ column_name })) };
    return { rows: tables[sql.includes("dune.guilds") ? "guilds" : "world_partition"].rows };
  } };
}
const partitionColumns = ["map", "dimension_index", "label"];

test("names are keyed by guild id and chat routing key", async () => {
  const { guilds, maps } = await loadChatContextNames(fakeDb({
    guilds: { columns: ["guild_id", "guild_name"], rows: [{ id: "1", name: "Fixture Guild" }] },
    world_partition: { columns: partitionColumns, rows: [
      { map: "Survival_1", dimension_index: 0, label: "Abbir" }, { map: "Survival_1", dimension_index: 1, label: "Alraab" },
      { map: "DeepDesert_1", dimension_index: "1", label: "PvE" }
    ] }
  }));
  assert.deepEqual([...guilds], [["1", "Fixture Guild"]]);
  assert.deepEqual([...maps], [["HaggaBasin.0", "Abbir"], ["HaggaBasin.1", "Alraab"], ["DeepDesert.1", "PvE"]]);
});

test("partitions sharing a routing key are not named", async () => {
  const row = label => ({ map: "Survival_1", dimension_index: 0, label });
  const { maps } = await loadChatContextNames(fakeDb({ world_partition: { columns: partitionColumns, rows: [row("A"), row("B"), row("A")] } }));
  assert.equal(maps.size, 0);
});

test("missing tables or columns leave names unresolved", async () => {
  for (const tables of [{}, { guilds: { columns: ["guild_id"], rows: [] }, world_partition: { columns: ["map"], rows: [] } }]) {
    const { guilds, maps } = await loadChatContextNames(fakeDb(tables));
    assert.equal(guilds, null);
    assert.equal(maps, null);
  }
});
