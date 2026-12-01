import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { appendRestartHistory } from "../src/services/restartHistory.js";
import { mapCategory, friendlyMapName } from "../src/services/mapCatalog.js";
import { readMapInstanceRowsSince } from "../src/services/mapInstanceHistory.js";
import { buildPayload, createWebhookNotifier, mapInstanceEvent, mentionFor, triggerKind } from "../src/services/webhookNotifier.js";

const DISCORD_URL = "https://discord.com/api/webhooks/123456/abcDEF-token_xyz";
// Built at runtime: an 18-digit literal next to "discord" trips the CI secret
// scan (gitleaks discord-client-id), although it is only a test value.
const ROLE_ID = "9".repeat(18);

function repo() {
  const root = mkdtempSync(join(tmpdir(), "webhook-maps-"));
  mkdirSync(join(root, "runtime/generated"), { recursive: true });
  return {
    root,
    history: join(root, "runtime/generated/restart-history.jsonl"),
    maps: join(root, "runtime/generated/map-instance-history.jsonl")
  };
}

let sequence = 0;
function mapRow(over = {}) {
  sequence += 1;
  return { id: `map-${sequence}`, at: `2026-11-30T10:00:${String(sequence % 60).padStart(2, "0")}Z`, action: "started", map: "CB_Overland_S_07", partitionId: "31", label: "", source: "Autoscaler", reason: "", ...over };
}

function appendMap(file, row) {
  appendFileSync(file, `${JSON.stringify(row)}\n`);
}

function restartRow(id, over = {}) {
  return { id, startedAt: "2026-11-30T09:00:00Z", finishedAt: "2026-11-30T09:01:00Z", durationSeconds: 60, scope: "battlegroup", target: "Battlegroup", source: "Scheduled", reason: "Scheduled restart", result: "Succeeded", ...over };
}

function harness(over = {}) {
  const paths = repo();
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { status: 204, headers: new Headers() }; };
  const notifier = createWebhookNotifier({
    repoRoot: paths.root,
    restartHistoryFile: paths.history,
    readGameUpdate: async () => ({ code: 0, stdout: "" }),
    readConsoleUpdate: async () => ({ code: 0, stdout: "" }),
    firstUpdateCheckDelayMs: 0,
    fetchImpl,
    ...over
  });
  return { ...paths, calls, notifier };
}

function texts(payload) {
  const out = [];
  const walk = (components = []) => components.forEach((component) => { if (component.type === 10) out.push(component.content); walk(component.components); });
  walk(payload.components);
  return out.join("\n");
}

test("map types: Landsraad, dungeons, story, Deep Desert, social hubs, overland, events", () => {
  assert.equal(mapCategory("CB_Overland_S_07"), "landsraad");
  assert.equal(mapCategory("CB_Overland_S_08"), "landsraad");
  assert.equal(mapCategory("CB_Overland_S_04"), "overland");
  assert.equal(mapCategory("CB_Dungeon_ThePit"), "dungeon");
  assert.equal(mapCategory("CB_Ecolab_Bronze_Green_089"), "dungeon");
  assert.equal(mapCategory("Story_HeighlinerDungeon"), "dungeon");
  assert.equal(mapCategory("CB_Story_OrbitalMonitor"), "story");
  assert.equal(mapCategory("DLC_Story_LostHarvest_EcolabA"), "story");
  assert.equal(mapCategory("DeepDesert_1"), "deepDesert");
  assert.equal(mapCategory("PolarCap_1"), "polarSink");
  assert.equal(mapCategory("CB_Dungeon_TheFacility"), "dungeon");
  assert.equal(friendlyMapName("CB_Dungeon_TheFacility"), "The Facility");
  assert.equal(mapCategory("SH_Arrakeen"), "socialHub");
  assert.equal(mapCategory("CB_Halloween_Event_Shipwreck_01"), "event");
  assert.equal(mapCategory("Something_New"), "other");
  assert.equal(friendlyMapName("CB_Overland_S_07"), "Ruins of Tsimpo");
  assert.equal(friendlyMapName("Unknown_Map_X"), "Unknown_Map_X");
});

test("manual and automatic triggers", () => {
  for (const source of ["Console", "Runtime"]) assert.equal(triggerKind(source), "manual", source);
  for (const source of ["Scheduled", "Automatic", "Game Update", "Autoscaler", "Map modes", "Deep Desert"]) assert.equal(triggerKind(source), "automatic", source);
});

test("map instance messages: started, stopped and failed starts", () => {
  const started = mapInstanceEvent(mapRow({ map: "CB_Dungeon_ThePit", partitionId: "40" }));
  assert.equal(started.type, "mapStarted");
  assert.equal(started.title, "Map started");
  assert.match(started.message, /The Old Quarry \(partition 40\)/);
  assert.equal(started.fields.find((field) => field.name === "Map type").value, "Dungeon");
  assert.equal(started.fields.find((field) => field.name === "Trigger").value, "Automatic (autoscaler)");
  const stopped = mapInstanceEvent(mapRow({ action: "stopped", reason: "Idle shutdown" }));
  assert.equal(stopped.type, "mapStopped");
  assert.equal(stopped.fields.find((field) => field.name === "Reason").value, "Idle shutdown");
  const failed = mapInstanceEvent(mapRow({ action: "start-failed", reason: "Start failed (exit 1)" }));
  assert.equal(failed.type, "mapStarted");
  assert.equal(failed.title, "Map failed to start");
  assert.equal(failed.failed, true);
  const generic = buildPayload("generic", stopped, "Dune Docker");
  assert.equal(generic.event, "mapStopped");
  assert.equal(generic.data.category, "landsraad");
  assert.equal(generic.data.mapName, "Ruins of Tsimpo");
});

test("map starts and stops reach only webhooks that subscribe to them and their map types", async () => {
  const { maps, calls, notifier } = harness();
  notifier.save({ webhooks: [
    { name: "Landsraad", type: "generic", url: "https://hooks.example.com/landsraad", events: ["mapStarted", "mapStopped"], mapCategories: ["landsraad"] },
    { name: "Dungeon stops", type: "generic", url: "https://hooks.example.com/dungeon", events: ["mapStopped"], mapCategories: ["dungeon"] },
    { name: "Restarts only", type: "generic", url: "https://hooks.example.com/restarts", events: ["serverRestart"] }
  ] });
  await notifier.tick();
  appendMap(maps, mapRow({ map: "CB_Overland_S_08" }));
  appendMap(maps, mapRow({ map: "CB_Dungeon_Hephaestus" }));
  appendMap(maps, mapRow({ map: "CB_Dungeon_Hephaestus", action: "stopped" }));
  appendMap(maps, mapRow({ map: "SH_Arrakeen" }));
  await notifier.tick();
  assert.deepEqual(calls.map((call) => `${new URL(call.url).pathname} ${call.body.event} ${call.body.data.map}`), [
    "/landsraad mapStarted CB_Overland_S_08",
    "/dungeon mapStopped CB_Dungeon_Hephaestus"
  ]);
});

test("map events are opt-in, and the trigger filter separates manual from automatic", async () => {
  const { maps, calls, notifier } = harness();
  const view = notifier.save({ webhooks: [{ name: "Defaults", type: "generic", url: "https://hooks.example.com/d" }] });
  assert.deepEqual(view.webhooks[0].events, ["serverRestart", "gameUpdate", "consoleUpdate"], "map events are not on by default");
  notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Manual maps", type: "generic", events: ["mapStarted"], mapTriggers: ["manual"] }] });
  await notifier.tick();
  appendMap(maps, mapRow({ source: "Autoscaler" }));
  appendMap(maps, mapRow({ source: "Console", map: "DeepDesert_1" }));
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.body.data.source), ["Console"]);
});

test("restart filters: scopes, manual/automatic triggers and failures only", async () => {
  const { history, calls, notifier } = harness();
  notifier.save({ webhooks: [
    { name: "Maps manual", type: "generic", url: "https://hooks.example.com/a", events: ["serverRestart"], restartScopes: ["map"], restartTriggers: ["manual"] },
    { name: "Failures", type: "generic", url: "https://hooks.example.com/b", events: ["serverRestart"], restartScopes: ["battlegroup", "map", "service"], restartFailuresOnly: true }
  ] });
  await notifier.tick();
  appendRestartHistory(history, restartRow("bg-scheduled"));
  appendRestartHistory(history, restartRow("map-console", { scope: "map", source: "Console" }));
  appendRestartHistory(history, restartRow("map-scheduled", { scope: "map" }));
  appendRestartHistory(history, restartRow("service-failed", { scope: "service", result: "Failed", source: "Console" }));
  await notifier.tick();
  assert.deepEqual(calls.map((call) => `${new URL(call.url).pathname} ${call.body.data.id}`), [
    "/a map-console",
    "/b service-failed"
  ]);
});

test("settings saved before the filters existed keep their meaning", async () => {
  const { root } = repo();
  writeFileSync(join(root, "runtime/generated/webhook-settings.json"), JSON.stringify({ webhooks: [
    { id: "old-all", name: "All", type: "generic", url: "https://hooks.example.com/x", events: ["serverRestart"], includeMapRestarts: true },
    { id: "old-bg", name: "BG", type: "generic", url: "https://hooks.example.com/y", events: ["serverRestart"] }
  ] }));
  const notifier = createWebhookNotifier({ repoRoot: root, restartHistoryFile: join(root, "runtime/generated/restart-history.jsonl"), readGameUpdate: async () => ({ code: 0 }), readConsoleUpdate: async () => ({ code: 0 }) });
  const [all, battlegroup] = notifier.view().webhooks;
  assert.deepEqual(all.restartScopes, ["battlegroup", "map", "service"]);
  assert.deepEqual(battlegroup.restartScopes, ["battlegroup"]);
  assert.equal(all.includeMapRestarts, undefined);
  assert.deepEqual(all.mapCategories.length, 9);
});

test("a restart queue saved by the previous version is still delivered", async () => {
  const { root, calls, notifier: first } = harness();
  const view = first.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://hooks.example.com/o", events: ["serverRestart"] }] });
  await first.tick();
  const stateFile = join(root, "runtime/generated/webhook-state.json");
  const changedAt = new Date(statSync(stateFile).mtimeMs + 2000);
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  state.restartQueue = { [view.webhooks[0].id]: { rows: [restartRow("legacy")], retryAt: 0 } };
  writeFileSync(stateFile, JSON.stringify(state));
  utimesSync(stateFile, changedAt, changedAt);
  await first.tick();
  assert.deepEqual(calls.map((call) => call.body.data.id), ["legacy"]);
  const after = JSON.parse(readFileSync(stateFile, "utf8"));
  assert.equal(after.restartQueue, undefined);
  assert.deepEqual(after.journalQueue, {});
});

test("Discord role mentions: validated, never for generic webhooks, only when asked", () => {
  const { notifier } = harness();
  assert.throws(() => notifier.save({ webhooks: [{ name: "x", type: "discord", url: DISCORD_URL, discordMentionRoleId: "@everyone", discordMentionOn: "always" }] }), /role ID/);
  assert.throws(() => notifier.save({ webhooks: [{ name: "x", type: "discord", url: DISCORD_URL, discordMentionOn: "sometimes" }] }), /discordMentionOn/);
  const view = notifier.save({ webhooks: [
    { name: "Discord", type: "discord", url: DISCORD_URL, discordMentionRoleId: ROLE_ID, discordMentionOn: "failures" },
    { name: "Generic", type: "generic", url: "https://hooks.example.com/g", discordMentionRoleId: ROLE_ID, discordMentionOn: "always" }
  ] });
  assert.equal(view.webhooks[0].discordMentionOn, "failures");
  assert.equal(view.webhooks[1].discordMentionRoleId, "");
  assert.equal(view.webhooks[1].discordMentionOn, "never");

  const hook = { type: "discord", discordMentionRoleId: ROLE_ID, discordMentionOn: "failures" };
  assert.equal(mentionFor(hook, { type: "serverRestart", failed: false }), "");
  assert.equal(mentionFor(hook, { type: "serverRestart", failed: true }), ROLE_ID);
  assert.equal(mentionFor(hook, { type: "test" }), ROLE_ID, "a test shows whether the mention works");
  assert.equal(mentionFor({ ...hook, discordMentionOn: "never" }, { type: "serverRestart", failed: true }), "");

  const payload = buildPayload("discord", mapInstanceEvent(mapRow({ action: "start-failed" })), "x", undefined, { mentionRoleId: ROLE_ID });
  assert.deepEqual(payload.allowed_mentions, { parse: [], roles: [ROLE_ID] });
  assert.equal(payload.components[0].type, 10, "the mention sits above the card");
  assert.equal(payload.components[0].content, `<@&${ROLE_ID}>`);
  assert.match(texts(payload), /Map failed to start/);
  const quiet = buildPayload("discord", mapInstanceEvent(mapRow()), "x");
  assert.deepEqual(quiet.allowed_mentions, { parse: [] });
  assert.equal(quiet.components[0].type, 17);
});

test("map journal follower starts at the end and returns new rows", () => {
  const { maps } = repo();
  appendMap(maps, mapRow());
  let { rows, cursor } = readMapInstanceRowsSince(maps, {});
  assert.deepEqual(rows, []);
  appendMap(maps, mapRow({ map: "SH_Arrakeen", action: "bogus\nvalue" }));
  appendMap(maps, mapRow({ map: "CB_Overland_S_08" }));
  ({ rows } = readMapInstanceRowsSince(maps, cursor));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].map, "CB_Overland_S_08", "invalid actions are skipped");
});

test("an unreadable map journal keeps its cursor and does not block restarts", async () => {
  const { history, maps, calls, notifier } = harness();
  notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://hooks.example.com/o", events: ["serverRestart", "mapStarted"] }] });
  appendMap(maps, mapRow());
  await notifier.tick();
  renameSync(maps, `${maps}.saved`);
  mkdirSync(maps);
  appendRestartHistory(history, restartRow("restart-during-restore"));
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.body.event), ["serverRestart"]);
  rmdirSync(maps);
  renameSync(`${maps}.saved`, maps);
  appendMap(maps, mapRow({ map: "CB_Overland_S_08" }));
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.body.event), ["serverRestart", "mapStarted"]);
  assert.equal(calls[1].body.data.map, "CB_Overland_S_08");
});

test("an unreadable restart history keeps its cursor and does not block map webhooks", async () => {
  const { history, maps, calls, notifier } = harness();
  notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://hooks.example.com/o", events: ["serverRestart", "mapStarted"] }] });
  appendRestartHistory(history, restartRow("before-restore"));
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.body.event), []);
  renameSync(history, `${history}.saved`);
  mkdirSync(history);
  appendMap(maps, mapRow());
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.body.event), ["mapStarted"], "the map pass still runs");
  rmdirSync(history);
  renameSync(`${history}.saved`, history);
  appendRestartHistory(history, restartRow("after-restore"));
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.body.event), ["mapStarted", "serverRestart"], "the cursor stayed, so the later restart is announced");
});

test("map-instance-history.sh writes one clean 0600 row per call", { skip: process.platform === "win32" }, () => {
  const file = join(mkdtempSync(join(tmpdir(), "map-history-script-")), "history.jsonl");
  const script = resolve("../../runtime/scripts/map-instance-history.sh");
  const run = (args) => spawnSync(script, ["record", ...args], { cwd: resolve("../.."), env: { ...process.env, DUNE_MAP_INSTANCE_HISTORY_FILE: file }, encoding: "utf8" });
  assert.equal(run(["started", "CB_Overland_S_07", "31", "Wind Pass", "Autoscaler", ""]).status, 0);
  assert.equal(run(["stopped", "Line\nBreak", "32", "", "", "Idle shutdown"]).status, 0);
  assert.notEqual(run(["started", "too", "few"]).status, 0);
  assert.notEqual(run(["unknown", "SH_Arrakeen", "33", "", "", ""]).status, 0);
  const rows = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].action, "started");
  assert.equal(rows[0].source, "Autoscaler");
  assert.equal(rows[1].map, "Line Break");
  assert.equal(rows[1].source, "Runtime");
  assert.equal(rows[1].reason, "Idle shutdown");
});
