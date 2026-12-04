import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { actionForRoute } from "../src/actions.js";
import { keyAllows } from "../src/apiKeys.js";
import { playerLandsraad } from "../src/duneDb.js";

const COLUMNS = {
  landsraad_decree_term: ["term_id", "start_time", "end_time"],
  landsraad_tasks: ["id", "term_id", "board_index", "house_name", "goal_amount", "completed", "winning_faction_id"],
  landsraad_house_rewards: ["player_id", "house_name", "template_id", "amount", "last_updated"],
  landsraad_player_one_time_house_rewards: ["player_id", "house_name", "template_id", "term_id"],
  landsraad_one_time_house_rewards: ["house_name", "threshold", "template_id", "amount"]
};

function fakeDb({ missing = [], columns = COLUMNS, oneTimeRows = [{ house_name: "DA_HouseAlexin", term_id: "6" }], swatchStates = [{ house_name: "DA_HouseAlexin", amount: 1 }] } = {}) {
  const calls = [];
  return {
    calls,
    query: async (text, values = []) => {
      calls.push({ text: String(text), values });
      if (text.includes("to_regclass")) {
        const name = String(values[0]).replace(/^dune\./, "");
        return { rows: [{ exists: !missing.includes(name) }] };
      }
      if (text.includes("information_schema.columns")) {
        return { rows: (columns[values[1]] || []).map((column_name) => ({ column_name })) };
      }
      if (text.includes("from dune.actors a")) {
        // actor id 1001 -> controller 55
        return { rows: [{ actor_id: values[0], account_id: 9, controller_id: 55, player_state_id: 77, online_status: "Offline" }] };
      }
      if (text.includes("from dune.landsraad_decree_term")) return { rows: [{ term_id: "7", start_time: "s", end_time: "e" }] };
      if (text.includes("from dune.landsraad_tasks t")) {
        return {
          rows: [
            { task_id: "41", board_index: 0, house_name: "DA_HouseAlexin", goal_amount: 8000, completed: true, winning_faction: "Atreides" },
            { task_id: "42", board_index: 1, house_name: "DA_HouseVernius", goal_amount: 8000, completed: false, winning_faction: "" }
          ]
        };
      }
      if (text.includes("from dune.landsraad_task_player_contributions")) return { rows: [{ task_id: "41", amount: 3500.5 }] };
      if (text.includes("from dune.landsraad_task_rewards")) {
        return {
          rows: [
            { task_id: "41", threshold: 1000, template_id: "TierA", amount: 1 },
            { task_id: "41", threshold: 3000, template_id: "TierB", amount: 2 },
            { task_id: "41", threshold: 6000, template_id: "TierC", amount: 3 },
            { task_id: "42", threshold: 1000, template_id: "TierA", amount: 1 }
          ]
        };
      }
      if (text.includes("join dune.landsraad_one_time_house_rewards")) return { rows: swatchStates };
      if (text.includes("from dune.landsraad_one_time_house_rewards")) {
        return { rows: [{ house_name: "DA_HouseAlexin", template_id: "Alexin_Placeables_Swatch", threshold: 14000, amount: 1 }] };
      }
      if (text.includes("from dune.landsraad_house_rewards")) {
        return { rows: [{ house_name: "DA_HouseAlexin", template_id: "Pending", amount: 4, last_updated: "2026-12-01" }] };
      }
      if (text.includes("from dune.landsraad_player_one_time_house_rewards")) return { rows: oneTimeRows };
      return { rows: [] };
    }
  };
}

test("player landsraad reports contribution, reached tiers, pending rewards and the swatch per task", async () => {
  const db = fakeDb();
  const result = await playerLandsraad(db, "1001");
  assert.deepEqual(result.capabilities, { landsraad: true, playerContributions: true, rewardTiers: true, pendingRewards: true, oneTimeRewards: true });
  assert.deepEqual(result.player, { actorId: 1001 });
  assert.equal(result.term.termId, "7");
  assert.equal(result.tasks.length, 2);

  const [alexin, vernius] = result.tasks;
  assert.equal(alexin.taskId, "41");
  assert.equal(alexin.displayName, "Alexin");
  assert.equal(alexin.contribution, 3500.5);
  assert.deepEqual(alexin.tiers.map((tier) => [tier.threshold, tier.reached]), [[1000, true], [3000, true], [6000, false]]);
  assert.deepEqual(alexin.pendingRewards, [{ templateId: "Pending", amount: 4, lastUpdated: "2026-12-01" }]);
  assert.equal(alexin.oneTimeSwatchHeld, true);
  assert.equal(alexin.oneTimeSwatchTermId, "6");
  assert.deepEqual(alexin.oneTimeSwatch, { templateId: "Alexin_Placeables_Swatch", threshold: 14000, amount: 1 });
  assert.equal(alexin.oneTimeSwatchStatus, "pending");

  // Task with no contribution row: 0, no tier reached, nothing pending, no swatch.
  assert.equal(vernius.contribution, 0);
  assert.deepEqual(vernius.tiers.map((tier) => tier.reached), [false]);
  assert.deepEqual(vernius.pendingRewards, []);
  assert.equal(vernius.oneTimeSwatchHeld, false);
  assert.equal(vernius.oneTimeSwatchTermId, null);
  assert.equal(vernius.oneTimeSwatch, null);
  assert.equal(vernius.oneTimeSwatchStatus, "none");
});

test("player landsraad reads the swatch from the house reward rows when the one-time table is empty (as on some installs)", async () => {
  const collected = await playerLandsraad(fakeDb({ oneTimeRows: [], swatchStates: [{ house_name: "DA_HouseAlexin", amount: 0 }] }), "1001");
  assert.equal(collected.tasks[0].oneTimeSwatchStatus, "collected");
  assert.equal(collected.tasks[0].oneTimeSwatchHeld, true);
  assert.equal(collected.tasks[0].oneTimeSwatchTermId, null);
  // A pending row beats a collected one for the same house.
  const both = await playerLandsraad(fakeDb({ oneTimeRows: [], swatchStates: [{ house_name: "DA_HouseAlexin", amount: 0 }, { house_name: "DA_HouseAlexin", amount: 2 }] }), "1001");
  assert.equal(both.tasks[0].oneTimeSwatchStatus, "pending");
  const none = await playerLandsraad(fakeDb({ oneTimeRows: [], swatchStates: [] }), "1001");
  assert.equal(none.tasks[0].oneTimeSwatchStatus, "none");
  assert.equal(none.tasks[0].oneTimeSwatchHeld, false);
  assert.equal(none.capabilities.oneTimeRewards, true);
});

test("player landsraad queries are read-only, parameterised and keyed by the controller id", async () => {
  const db = fakeDb();
  const result = await playerLandsraad(db, "1001");
  const sql = db.calls.map((call) => call.text);
  assert.ok(sql.every((text) => !/\b(insert|update|delete|alter|drop|truncate|create)\b/i.test(text.replace(/dune\.landsraad_[a-z_]*updated/gi, ""))), "no write statement");
  const playerQueries = db.calls.filter((call) => /player_id = \$1/.test(call.text));
  assert.equal(playerQueries.length, 4);
  for (const call of playerQueries) assert.equal(call.values[0], 55, "controller id, not actor id");
  // The answer never carries the controller id or any other player's id.
  assert.ok(!JSON.stringify(result).includes("controller"));
  assert.ok(!db.calls.some((call) => call.text.includes("1001") || call.text.includes("55")), "ids are bound, never interpolated");
});

test("player landsraad degrades per table when the build lacks it", async () => {
  const db = fakeDb({ missing: ["landsraad_house_rewards", "landsraad_player_one_time_house_rewards", "landsraad_one_time_house_rewards", "landsraad_task_player_contributions"] });
  const result = await playerLandsraad(db, "1001");
  assert.equal(result.capabilities.landsraad, true);
  assert.equal(result.capabilities.playerContributions, false);
  assert.equal(result.capabilities.pendingRewards, false);
  assert.equal(result.capabilities.oneTimeRewards, false);
  assert.equal(result.tasks[0].contribution, 0);
  assert.equal(result.tasks[0].oneTimeSwatchHeld, null);
  assert.equal(result.tasks[0].oneTimeSwatchStatus, null);
  assert.deepEqual(result.tasks[0].pendingRewards, []);
  assert.equal(result.tasks[0].tiers[0].reached, false);

  const noLandsraad = await playerLandsraad(fakeDb({ missing: ["landsraad_tasks"] }), "1001");
  assert.equal(noLandsraad.capabilities.landsraad, false);
});

test("player landsraad ignores a reward table that has no player column", async () => {
  const db = fakeDb({ columns: { ...COLUMNS, landsraad_house_rewards: ["house_name", "template_id", "amount"] } });
  const result = await playerLandsraad(db, "1001");
  assert.equal(result.capabilities.pendingRewards, false);
  assert.deepEqual(result.tasks[0].pendingRewards, []);
  assert.ok(!db.calls.some((call) => call.text.includes("from dune.landsraad_house_rewards")));
});

test("player landsraad is empty, not an error, between terms and for a character with no controller", async () => {
  const noTerm = fakeDb();
  const original = noTerm.query;
  noTerm.query = async (text, values) => (text.includes("from dune.landsraad_decree_term") ? { rows: [] } : original(text, values));
  const result = await playerLandsraad(noTerm, "1001");
  assert.equal(result.term, null);
  assert.deepEqual(result.tasks, []);

  const noController = fakeDb();
  const base = noController.query;
  noController.query = async (text, values) => (text.includes("from dune.actors a")
    ? { rows: [{ actor_id: 1001, account_id: 9, controller_id: 0, player_state_id: 77, online_status: "Offline" }] }
    : base(text, values));
  const none = await playerLandsraad(noController, "1001");
  assert.equal(none.tasks[0].contribution, 0);
  assert.ok(!noController.calls.some((call) => /player_id = \$1/.test(call.text)), "no per-player query without a controller id");
});

test("the landsraad route is a read: players:read, reachable by a read-only key", () => {
  assert.equal(actionForRoute("/api/players/1001/landsraad", "GET"), "players:read");
  // Any other verb on the path must not resolve to a read action.
  assert.equal(actionForRoute("/api/players/1001/landsraad", "POST"), "players:unclassified");
  assert.equal(keyAllows({ scopes: { players: "read" } }, actionForRoute("/api/players/1001/landsraad", "GET")), true);
  assert.equal(keyAllows({ scopes: { bases: "read" } }, actionForRoute("/api/players/1001/landsraad", "GET")), false);
  assert.equal(keyAllows({ scopes: { players: "read" } }, actionForRoute("/api/players/1001/landsraad", "POST")), false);
});

test("server registers the route as a GET through the shared player route helper", () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/server.js"), "utf8");
  assert.match(source, /\/api\\\/players\\\/\[\^\/\]\+\\\/landsraad\$\/\) && req\.method === "GET"\) return dbPlayerRoute\(res, path, duneDb\.playerLandsraad\)/);
});
