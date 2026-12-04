import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { actionForRoute } from "../src/actions.js";
import { keyAllows } from "../src/apiKeys.js";
import { _resetPlayerTargetCacheForTests, playerLandsraad } from "../src/duneDb.js";

const COLUMNS = {
  landsraad_decree_term: ["term_id", "start_time", "end_time"],
  landsraad_tasks: ["id", "term_id", "board_index", "house_name", "goal_amount", "completed", "winning_faction_id"],
  landsraad_task_player_contributions: ["player_id", "faction_id", "task_id", "amount"],
  landsraad_task_rewards: ["task_id", "threshold", "template_id", "amount"],
  landsraad_house_rewards: ["player_id", "house_name", "template_id", "amount", "last_updated"],
  landsraad_player_one_time_house_rewards: ["player_id", "house_name", "template_id", "term_id"],
  landsraad_one_time_house_rewards: ["house_name", "threshold", "template_id", "amount"]
};

function fakeDb({
  missing = [],
  columns = COLUMNS,
  oneTimeRows = [{ house_name: "DA_HouseAlexin", term_id: "6" }],
  swatchStates = [{ house_name: "DA_HouseAlexin", template_id: "Alexin_Placeables_Swatch", amount: 1 }],
  contributions = [{ task_id: "41", amount: 3500.5 }],
  pendingRows = [{ house_name: "DA_HouseAlexin", template_id: "Pending", amount: 4, last_updated: "2026-12-01" }],
  failOn = null,
  failMessage = null,
  controllerId = 55,
  actorFound = true
} = {}) {
  const calls = [];
  // The route resolves the player through the short-lived read cache; start each fake database from an empty one.
  _resetPlayerTargetCacheForTests();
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
      if (failOn && new RegExp(failOn).test(text)) throw new Error(failMessage || "column type mismatch");
      if (text.includes("from dune.actors a")) {
        // actor id 1001 -> controller 55
        if (!actorFound) return { rows: [] };
        return { rows: [{ actor_id: values[0], account_id: 9, controller_id: controllerId, player_state_id: 77, online_status: "Offline" }] };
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
      if (text.includes("from dune.landsraad_task_player_contributions")) return { rows: contributions };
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
      if (text.includes("from dune.landsraad_house_rewards")) return { rows: pendingRows };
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
  assert.equal(alexin.boardIndex, 0);
  assert.equal(alexin.houseName, "DA_HouseAlexin");
  assert.equal(alexin.displayName, "Alexin");
  assert.equal(alexin.goalAmount, 8000);
  assert.equal(alexin.completed, true);
  assert.equal(alexin.winningFaction, "Atreides");
  assert.equal(result.term.startTime, "s");
  assert.equal(result.term.endTime, "e");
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
  assert.equal(vernius.boardIndex, 1);
  assert.equal(vernius.completed, false);
  assert.equal(vernius.winningFaction, "");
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
  assert.ok(sql.every((text) => !/\b(insert|update|delete|alter|drop|truncate|create)\b/i.test(text)), "no write statement");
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
  assert.deepEqual(result.capabilities, { landsraad: true, playerContributions: false, rewardTiers: false, pendingRewards: false, oneTimeRewards: false });

  const noController = fakeDb();
  const base = noController.query;
  noController.query = async (text, values) => (text.includes("from dune.actors a")
    ? { rows: [{ actor_id: 1001, account_id: 9, controller_id: 0, player_state_id: 77, online_status: "Offline" }] }
    : base(text, values));
  const none = await playerLandsraad(noController, "1001");
  assert.equal(none.tasks[0].contribution, 0);
  assert.ok(!noController.calls.some((call) => /player_id = \$1/.test(call.text)), "no per-player query without a controller id");
  assert.equal(none.capabilities.playerContributions, false);
  assert.equal(none.capabilities.pendingRewards, false);
});

test("the landsraad route is a read: players:read, reachable by a read-only key", () => {
  assert.equal(actionForRoute("/api/players/1001/landsraad", "GET"), "players:read");
  // A POST on the path must not resolve to a read action.
  assert.equal(actionForRoute("/api/players/1001/landsraad", "POST"), "players:unclassified");
  assert.equal(keyAllows({ scopes: { players: "read" } }, actionForRoute("/api/players/1001/landsraad", "GET")), true);
  assert.equal(keyAllows({ scopes: { bases: "read" } }, actionForRoute("/api/players/1001/landsraad", "GET")), false);
  assert.equal(keyAllows({ scopes: { players: "read" } }, actionForRoute("/api/players/1001/landsraad", "POST")), false);
});

test("server registers the route as a GET through the shared player route helper", () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/server.js"), "utf8");
  assert.match(source, /\/api\\\/players\\\/\[\^\/\]\+\\\/landsraad\$\/\) && req\.method === "GET"\) return dbPlayerRoute\(res, path, duneDb\.playerLandsraad\)/);
});

test("player landsraad marks a tier reached when the contribution equals its threshold exactly", async () => {
  const result = await playerLandsraad(fakeDb({ contributions: [{ task_id: "41", amount: 3000 }] }), "1001");
  assert.deepEqual(result.tasks[0].tiers.map((tier) => [tier.threshold, tier.reached]), [[1000, true], [3000, true], [6000, false]]);
});

test("player landsraad scopes every term-bound query to the newest term and orders tiers by threshold", async () => {
  const db = fakeDb();
  await playerLandsraad(db, "1001");
  const termQuery = db.calls.find((call) => call.text.includes("from dune.landsraad_decree_term"));
  assert.match(termQuery.text, /order by t\.term_id desc\s+limit 1/);
  for (const needle of ["from dune.landsraad_tasks t", "from dune.landsraad_task_player_contributions", "from dune.landsraad_task_rewards"]) {
    const call = db.calls.find((entry) => entry.text.includes(needle));
    assert.ok(call.values.includes("7"), `${needle} is bound to term 7`);
    assert.match(call.text, /t\.term_id = \$[12]/, `${needle} filters by term`);
  }
  const rewardsQuery = db.calls.find((call) => call.text.includes("from dune.landsraad_task_rewards"));
  assert.match(rewardsQuery.text, /order by r\.task_id, r\.threshold/);
  const pendingQuery = db.calls.find((call) => call.text.includes("from dune.landsraad_house_rewards") && !call.text.includes("join"));
  assert.match(pendingQuery.text, /coalesce\(amount, 0\) > 0/);
  const swatchState = db.calls.find((call) => call.text.includes("join dune.landsraad_one_time_house_rewards"));
  assert.match(swatchState.text, /o\.house_name = hr\.house_name and o\.template_id = hr\.template_id/);
  const swatchConfig = db.calls.find((call) => call.text.includes("from dune.landsraad_one_time_house_rewards") && !call.text.includes("join"));
  assert.match(swatchConfig.text, /order by house_name, threshold, template_id/);
});

test("player landsraad lists the swatch only through the swatch fields, not as a pending reward", async () => {
  const pendingRows = [
    { house_name: "DA_HouseAlexin", template_id: "Alexin_Placeables_Swatch", amount: 1, last_updated: "2026-12-01" },
    { house_name: "DA_HouseAlexin", template_id: "Pending", amount: 4, last_updated: "2026-12-01" }
  ];
  const result = await playerLandsraad(fakeDb({ pendingRows }), "1001");
  assert.deepEqual(result.tasks[0].pendingRewards.map((reward) => reward.templateId), ["Pending"]);
  assert.equal(result.tasks[0].oneTimeSwatchStatus, "pending");
});

test("player landsraad status and held agree when only the one-time table records the swatch", async () => {
  const result = await playerLandsraad(fakeDb({ swatchStates: [] }), "1001");
  assert.equal(result.tasks[0].oneTimeSwatchHeld, true);
  assert.equal(result.tasks[0].oneTimeSwatchStatus, "collected");
  // A house with no record in either source is still "none" and not held.
  assert.equal(result.tasks[1].oneTimeSwatchHeld, false);
  assert.equal(result.tasks[1].oneTimeSwatchStatus, "none");
});

test("player landsraad reports a pending swatch whichever order the reward rows arrive in", async () => {
  const result = await playerLandsraad(fakeDb({ oneTimeRows: [], swatchStates: [{ house_name: "DA_HouseAlexin", amount: 2 }, { house_name: "DA_HouseAlexin", amount: 0 }] }), "1001");
  assert.equal(result.tasks[0].oneTimeSwatchStatus, "pending");
});

test("player landsraad answers a task with no reward rows and a build without the reward table", async () => {
  const withRewards = await playerLandsraad(fakeDb(), "1001");
  assert.deepEqual(withRewards.tasks[1].tiers.length, 1);
  const noTable = await playerLandsraad(fakeDb({ missing: ["landsraad_task_rewards"] }), "1001");
  assert.equal(noTable.capabilities.rewardTiers, false);
  assert.deepEqual(noTable.tasks.map((task) => task.tiers), [[], []]);
  const noRows = fakeDb();
  const original = noRows.query;
  noRows.query = async (text, values) => (text.includes("from dune.landsraad_task_rewards") ? { rows: [] } : original(text, values));
  const empty = await playerLandsraad(noRows, "1001");
  assert.equal(empty.capabilities.rewardTiers, true);
  assert.deepEqual(empty.tasks.map((task) => task.tiers), [[], []]);
});

test("player landsraad degrades one section, not the whole answer, when a reward table has an unexpected column type", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const pending = await playerLandsraad(fakeDb({ failOn: "from dune\\.landsraad_house_rewards\\s+where player_id" }), "1001");
  assert.equal(pending.capabilities.pendingRewards, false);
  assert.deepEqual(pending.tasks[0].pendingRewards, []);
  assert.equal(pending.tasks[0].contribution, 3500.5);
  const oneTime = await playerLandsraad(fakeDb({ failOn: "from dune\\.landsraad_player_one_time_house_rewards" }), "1001");
  assert.equal(oneTime.tasks[0].oneTimeSwatchTermId, null);
  assert.equal(oneTime.tasks[0].contribution, 3500.5);
  // The reward-row source still works, so the swatch is still known for the house that has it; the other house cannot be told.
  assert.equal(oneTime.capabilities.oneTimeRewards, true);
  assert.equal(oneTime.tasks[0].oneTimeSwatchStatus, "pending");
  assert.equal(oneTime.tasks[1].oneTimeSwatchStatus, null);
  const state = await playerLandsraad(fakeDb({ failOn: "join dune\\.landsraad_one_time_house_rewards" }), "1001");
  assert.equal(state.tasks[0].oneTimeSwatchStatus, "collected");
  assert.equal(state.tasks[0].tiers.length, 3);
  // The definition and the one-time table are readable but the swatch-state read failed: the house with no record cannot be called "none".
  assert.equal(state.capabilities.oneTimeRewards, true);
  assert.equal(state.tasks[1].oneTimeSwatchStatus, null);
  assert.equal(state.tasks[1].oneTimeSwatchHeld, null);
  // A failed swatch-state read keeps the swatch definition, so the swatch row is still not listed as a pending reward.
  const swatchRow = { house_name: "DA_HouseAlexin", template_id: "Alexin_Placeables_Swatch", amount: 1, last_updated: "x" };
  const kept = await playerLandsraad(fakeDb({ failOn: "join dune\.landsraad_one_time_house_rewards", pendingRows: [swatchRow] }), "1001");
  assert.deepEqual(kept.tasks[0].pendingRewards, []);
  assert.equal(kept.tasks[0].oneTimeSwatch.templateId, "Alexin_Placeables_Swatch");
  assert.ok(logged.some((line) => /playerLandsraad: swatch state skipped \(column type mismatch\)/.test(line)), "the reason is logged");
});

test("player landsraad does not join factions on a build without that table", async () => {
  const db = fakeDb({ missing: ["factions"] });
  const result = await playerLandsraad(db, "1001");
  assert.ok(!db.calls.some((call) => call.text.includes("dune.factions")), "no factions join");
  const call = db.calls.find((entry) => entry.text.includes("from dune.landsraad_tasks t"));
  assert.match(call.text, /'' as winning_faction/);
  assert.ok(!/wf\./.test(call.text), "no reference to the factions alias");
  assert.equal(result.tasks.length, 2);
});

test("player landsraad sums contributions per task in SQL, from a double-precision cast of the column", async () => {
  const db = fakeDb();
  await playerLandsraad(db, "1001");
  const call = db.calls.find((entry) => entry.text.includes("from dune.landsraad_task_player_contributions"));
  assert.match(call.text, /sum\(pc\.amount::float8\)/);
  assert.match(call.text, /group by pc\.task_id/);
  assert.ok(!/::real|::numeric/.test(call.text), "no single-precision or numeric rounding step");
});

test("player landsraad falls back to constants when the task table lacks board, house and winner columns", async () => {
  const db = fakeDb({ columns: { ...COLUMNS, landsraad_tasks: ["id", "term_id"] } });
  const result = await playerLandsraad(db, "1001");
  const call = db.calls.find((entry) => entry.text.includes("from dune.landsraad_tasks t"));
  assert.match(call.text, /0 as board_index/);
  assert.match(call.text, /'' as house_name/);
  assert.match(call.text, /0 as goal_amount/);
  assert.match(call.text, /false as completed/);
  assert.match(call.text, /order by t\.id, t\.id/);
  assert.ok(!call.text.includes("dune.factions"), "no factions join without winning_faction_id");
  assert.match(call.text, /'' as winning_faction/);
  assert.ok(!/wf\./.test(call.text), "no reference to the factions alias");
  assert.equal(result.tasks.length, 2);
});

test("player landsraad joins factions for the winning faction when the column and table exist", async () => {
  const db = fakeDb();
  await playerLandsraad(db, "1001");
  const call = db.calls.find((entry) => entry.text.includes("from dune.landsraad_tasks t"));
  assert.match(call.text, /left join dune\.factions wf on wf\.id = t\.winning_faction_id/);
  assert.match(call.text, /coalesce\(wf\.name, ''\)/);
});

test("player landsraad guards the contribution and tier reads like the other optional sections", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const noColumns = await playerLandsraad(fakeDb({ columns: { ...COLUMNS, landsraad_task_player_contributions: ["task_id"], landsraad_task_rewards: ["task_id"] } }), "1001");
  assert.equal(noColumns.capabilities.playerContributions, false);
  assert.equal(noColumns.capabilities.rewardTiers, false);
  assert.equal(noColumns.tasks[0].contribution, 0);
  assert.deepEqual(noColumns.tasks[0].tiers, []);
  assert.equal(noColumns.tasks.length, 2);

  const failing = await playerLandsraad(fakeDb({ failOn: "from dune\\.landsraad_task_player_contributions|from dune\\.landsraad_task_rewards" }), "1001");
  assert.equal(failing.capabilities.playerContributions, false);
  assert.equal(failing.capabilities.rewardTiers, false);
  assert.equal(failing.tasks.length, 2);
  assert.equal(failing.capabilities.pendingRewards, true);
  assert.ok(logged.some((line) => /playerLandsraad: contributions skipped/.test(line)));
  assert.ok(logged.some((line) => /playerLandsraad: reward tiers skipped/.test(line)));
});

test("player landsraad does not leak the swatch row into pendingRewards when the swatch definition cannot be read", async (t) => {
  t.mock.method(console, "error", () => {});
  const swatchRow = { house_name: "DA_HouseAlexin", template_id: "Alexin_Placeables_Swatch", amount: 1, last_updated: "x" };
  // The definition and the state read both fail: the swatch template is unknown, so pending rewards are not read at all.
  const both = await playerLandsraad(fakeDb({ failOn: "landsraad_one_time_house_rewards", pendingRows: [swatchRow] }), "1001");
  assert.equal(both.capabilities.pendingRewards, false);
  assert.deepEqual(both.tasks[0].pendingRewards, []);
  assert.equal(both.tasks[0].oneTimeSwatch, null);
  assert.equal(both.tasks[0].oneTimeSwatchStatus, "collected");
  // A house with no record cannot be told from a held swatch: unknown, not "none".
  assert.equal(both.tasks[1].oneTimeSwatchStatus, null);
  assert.equal(both.tasks[1].oneTimeSwatchHeld, null);

  // The definition table lacks threshold and amount: the join still finds the swatch template.
  const noColumns = await playerLandsraad(fakeDb({ columns: { ...COLUMNS, landsraad_one_time_house_rewards: ["house_name", "template_id"] }, pendingRows: [swatchRow, { ...swatchRow, template_id: "Pending", amount: 4 }] }), "1001");
  assert.deepEqual(noColumns.tasks[0].pendingRewards.map((reward) => reward.templateId), ["Pending"]);
  assert.equal(noColumns.tasks[0].oneTimeSwatch, null);
  assert.equal(noColumns.tasks[0].oneTimeSwatchStatus, "pending");
  assert.equal(noColumns.tasks[1].oneTimeSwatchStatus, null);
});

test("player landsraad answers from the one-time table alone on a build without the swatch definition table", async () => {
  const result = await playerLandsraad(fakeDb({ missing: ["landsraad_one_time_house_rewards"] }), "1001");
  assert.equal(result.capabilities.oneTimeRewards, true);
  assert.equal(result.tasks[0].oneTimeSwatch, null);
  assert.equal(result.tasks[0].oneTimeSwatchStatus, "collected");
  assert.equal(result.tasks[0].oneTimeSwatchHeld, true);
  assert.equal(result.tasks[1].oneTimeSwatchStatus, "none");
  assert.equal(result.tasks[1].oneTimeSwatchHeld, false);
});

test("player landsraad reports the swatch as unknown, not none, when a source that exists cannot be read", async (t) => {
  t.mock.method(console, "error", () => {});
  const noPlayerColumn = await playerLandsraad(fakeDb({ columns: { ...COLUMNS, landsraad_house_rewards: ["house_name", "template_id", "amount"] } }), "1001");
  assert.equal(noPlayerColumn.tasks[1].oneTimeSwatchStatus, null);
  assert.equal(noPlayerColumn.tasks[1].oneTimeSwatchHeld, null);
  // Same for a one-time table that fails while the reward-row source is fine and empty.
  const tableFails = await playerLandsraad(fakeDb({ failOn: "from dune\\.landsraad_player_one_time_house_rewards", swatchStates: [] }), "1001");
  assert.equal(tableFails.tasks[0].oneTimeSwatchStatus, null);
  assert.equal(tableFails.tasks[1].oneTimeSwatchStatus, null);
});

test("player landsraad: a character with no controller id reads as unknown, not as having contributed nothing", async () => {
  const db = fakeDb({ controllerId: 0 });
  const result = await playerLandsraad(db, "1001");
  assert.deepEqual(result.capabilities, { landsraad: true, playerContributions: false, rewardTiers: true, pendingRewards: false, oneTimeRewards: false });
  assert.equal(result.tasks[0].contribution, 0);
  assert.equal(result.tasks[0].oneTimeSwatchStatus, null);
  assert.equal(result.tasks[0].oneTimeSwatchHeld, null);
  assert.deepEqual(result.tasks[0].pendingRewards, []);
  assert.ok(!db.calls.some((call) => /player_id = \$1/.test(call.text)), "no per-player query without a controller id");
});

test("player landsraad answers an unsupported build with the same shape: capabilities, rows, reason, term and tasks", async () => {
  const result = await playerLandsraad(fakeDb({ missing: ["landsraad_tasks"] }), "1001");
  assert.deepEqual(result.capabilities, { landsraad: false });
  assert.deepEqual(result.rows, []);
  assert.match(result.reason, /landsraad_tasks/);
  assert.equal(result.term, null);
  assert.deepEqual(result.tasks, []);
  assert.deepEqual(result.tasks.map((task) => task.taskId), []);
});

test("player landsraad answers an unsupported build when only the decree term table is missing", async () => {
  const result = await playerLandsraad(fakeDb({ missing: ["landsraad_decree_term"] }), "1001");
  assert.deepEqual(result.capabilities, { landsraad: false });
  assert.equal(result.term, null);
  assert.deepEqual(result.tasks, []);
});

test("player landsraad logs the reason of a skipped section redacted and cut to 200 characters", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const message = `password=hunter2 ${"x".repeat(400)}`;
  await playerLandsraad(fakeDb({ failOn: "join dune\.landsraad_one_time_house_rewards", failMessage: message }), "1001");
  const line = logged.find((entry) => entry.startsWith("playerLandsraad: swatch state skipped ("));
  assert.ok(line, "the skipped section is logged");
  assert.ok(!line.includes("hunter2"), "the secret is redacted");
  const reason = line.slice("playerLandsraad: swatch state skipped (".length, -1);
  assert.ok(reason.length <= 200, `the reason is cut to 200 characters (${reason.length})`);
});

test("player landsraad rejects an unknown character and a non-numeric id", async () => {
  await assert.rejects(playerLandsraad(fakeDb({ actorFound: false }), "999"), (error) => error.statusCode === 404 && /Player not found/.test(error.message));
  await assert.rejects(playerLandsraad(fakeDb(), "abc"), /Invalid player id/);
});
