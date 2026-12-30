import assert from "node:assert/strict";
import test from "node:test";
import { actionForRoute } from "../src/actions.js";
import { landsraadBoard } from "../src/services/landsraadBoard.js";

function fakeDb({ missing = [], voteColumns = ["term_id", "decree_id", "player_id"], term = { term_id: "42", starts_at: "2026-12-23T18:00:00Z", ends_at: "2026-12-30T18:00:00Z" } } = {}) {
  const calls = [];
  return {
    calls,
    query: async (text, values = []) => {
      calls.push({ text, values });
      if (text.includes("to_regclass")) return { rows: [{ exists: !missing.some((name) => String(values[0]).endsWith(name)) }] };
      if (text.includes("information_schema.columns")) return { rows: (values.includes("landsraad_decree_votes") ? voteColumns : ["term_id", "start_time", "end_time"]).map((column_name) => ({ column_name })) };
      if (text.includes("from dune.landsraad_decree_votes")) return { rows: [{ term_id: "41", name: "ExperienceRateIncrease", votes: 5 }, { term_id: "41", name: "MeleeDamageIncreased", votes: 2 }] };
      if (text.includes("landsraad_task_faction_contributions")) return { rows: [{ task_id: "601", faction: "Atreides", amount: "12000" }, { task_id: "601", faction: "Harkonnen", amount: 9000 }] };
      if (text.includes("landsraad_task_player_contributions")) return { rows: [{ task_id: "601", player_id: 7, name: "Chani", faction: "Atreides", amount: 8000 }] };
      if (text.includes("from dune.landsraad_decree_term")) return { rows: term ? [term] : [] };
      throw new Error(`unexpected query: ${text}`);
    }
  };
}

test("the board reports both factions, the top contributors, exact times and the last vote", async () => {
  const db = fakeDb();
  assert.deepEqual(await landsraadBoard(db), {
    termId: "42", startsAt: "2026-12-23T18:00:00Z", endsAt: "2026-12-30T18:00:00Z",
    factions: [{ taskId: "601", faction: "Atreides", amount: 12000 }, { taskId: "601", faction: "Harkonnen", amount: 9000 }],
    contributors: [{ taskId: "601", playerId: "7", name: "Chani", faction: "Atreides", amount: 8000 }],
    lastVote: { termId: "41", decrees: [{ name: "ExperienceRateIncrease", votes: 5 }, { name: "MeleeDamageIncreased", votes: 2 }] }
  });
  // Bound to the newest term, bounded per house, and read-only.
  const reads = db.calls.filter((call) => call.text.includes("_contributions"));
  assert.ok(reads.filter((call) => call.text.includes("t.term_id = $1")).every((call) => call.values[0] === "42"));
  assert.match(reads.at(-1).text, /ranked\.place <= 6/);
  assert.ok(db.calls.every((call) => !/\b(insert|update|delete)\b/i.test(call.text)));
});

test("missing contribution, vote or term data leaves its part empty", async () => {
  const bare = await landsraadBoard(fakeDb({ missing: ["landsraad_task_faction_contributions", "landsraad_task_player_contributions", "landsraad_decree_votes"] }));
  assert.deepEqual([bare.termId, bare.factions, bare.contributors, bare.lastVote], ["42", [], [], null]);
  assert.equal((await landsraadBoard(fakeDb({ voteColumns: ["id"] }))).lastVote, null);
  assert.equal((await landsraadBoard(fakeDb({ term: null }))).termId, "");
  assert.equal((await landsraadBoard(fakeDb({ missing: ["landsraad_decree_term"] }))).termId, "");
});

test("the board needs the Landsraad read permission", () => {
  assert.equal(actionForRoute("/api/admin/landsraad/board", "GET"), "landsraad:read");
});
