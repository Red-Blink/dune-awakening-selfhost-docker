import test from "node:test";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DISCORD_LOGO_URL, MAP_PICTURES, discordMessage, mapsCard, restartProgressCard } from "../src/services/discordCards.js";
import { FRIENDLY_NAMES } from "../src/services/mapCatalog.js";
import { readRestartProgress } from "../src/services/restartProgress.js";
import { beginTaskRestart } from "../src/services/restartHistory.js";
import { buildPayload, createWebhookNotifier, deliverWebhook, discordUrl, mapInstanceEvent } from "../src/services/webhookNotifier.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const deliveryPath = randomBytes(12).toString("hex");
const DISCORD_URL = new URL(["api", "webhooks", 123456, deliveryPath].join("/"), "https://discord.com/").href;
const MINUTE = 60_000;
const START = Date.parse("2026-12-30T12:00:00Z");

const iso = (at) => new Date(at).toISOString();

function texts(payload) {
  const out = [];
  const walk = (components = []) => components.forEach((component) => { if (component.type === 10) out.push(component.content); walk(component.components); });
  walk(payload.components);
  return out.join("\n");
}

// Every component counts towards Discord's limit of 40, accessories included.
function componentCount(components = []) {
  return components.reduce((sum, component) => sum + 1 + componentCount(component.components) + (component.accessory ? 1 : 0), 0);
}

// A notifier with a clock, and a Discord that saves, edits and loses messages.
function harness(hooks = {}) {
  const root = mkdtempSync(join(tmpdir(), "webhook-discord-"));
  const generated = join(root, "runtime/generated");
  mkdirSync(generated, { recursive: true });
  const file = (name) => join(generated, name);
  const h = {
    root, clock: START, calls: [], messages: new Map(), respond: null, nextId: 100000, rows: 0,
    file, state: () => JSON.parse(readFileSync(file("webhook-state.json"), "utf8"))
  };
  const fetchImpl = async (url, init) => {
    const target = new URL(url);
    const body = JSON.parse(init.body);
    const call = { url, method: init.method, body, text: texts(body), id: target.pathname.match(/\/messages\/(\d+)$/)?.[1] };
    h.calls.push(call);
    const custom = h.respond?.(call);
    if (custom) return { status: custom, headers: new Map() };
    if (init.method === "PATCH" && !h.messages.has(call.id)) return { status: 404, headers: new Map() };
    call.id ||= String(++h.nextId);
    h.messages.set(call.id, call.text);
    return { status: 200, headers: new Map(), text: async () => JSON.stringify({ id: call.id }) };
  };
  h.create = () => createWebhookNotifier({
    repoRoot: root, restartHistoryFile: file("restart-history.jsonl"), version: "v9.9.9",
    readGameUpdate: async () => ({ code: 0, stdout: "" }), readConsoleUpdate: async () => ({ code: 0, stdout: "" }),
    fetchImpl, now: () => h.clock
  });
  h.notifier = h.create();
  h.hookId = h.notifier.save({ webhooks: [{ name: "Ops", type: "discord", url: DISCORD_URL, events: ["serverRestart", "mapStarted", "mapStopped"], ...hooks }] }).webhooks[0].id;
  h.tick = async (minutes = 0.25) => { h.clock += minutes * MINUTE; h.calls.length = 0; await h.notifier.tick(); return h.calls.map((call) => `${call.method} ${call.id || ""}`.trim()); };
  h.map = (over = {}) => appendFileSync(file("map-instance-history.jsonl"), `${JSON.stringify({ id: `map-${++h.rows}`, at: iso(h.clock), action: "started", map: "CB_Overland_M_01", partitionId: "77", label: "", source: "Autoscaler", reason: "", ...over })}\n`);
  h.restart = (over = {}) => appendFileSync(file("restart-history.jsonl"), `${JSON.stringify({ id: `restart-${++h.rows}`, startedAt: iso(START), finishedAt: iso(h.clock), durationSeconds: 180, scope: "battlegroup", target: "Battlegroup", source: "Scheduled", reason: "Scheduled restart", result: "Succeeded", ...over })}\n`);
  h.progress = (phase, over = {}) => phase
    ? writeFileSync(file("restart-progress.json"), JSON.stringify({ startedAt: iso(START), updatedAt: iso(h.clock), phase, source: "Scheduled", reason: "Scheduled restart", ...over }))
    : rmSync(file("restart-progress.json"), { force: true });
  return h;
}

// ---- Cards ----

test("every picture exists in the repository and belongs to a known map", () => {
  for (const [map, picture] of Object.entries(MAP_PICTURES)) {
    assert.ok(Object.hasOwn(FRIENDLY_NAMES, map), map);
    assert.ok(existsSync(join(REPO_ROOT, `assets/webhooks/maps/${picture}.webp`)), picture);
  }
  assert.deepEqual(Object.keys(FRIENDLY_NAMES).filter((map) => !Object.hasOwn(MAP_PICTURES, map)), [], "maps without a picture");
  for (const scene of ["activity", "server", "dusk"]) assert.ok(existsSync(join(REPO_ROOT, `assets/webhooks/scenes/${scene}.webp`)), scene);
  assert.ok(existsSync(join(REPO_ROOT, "console/web/public/dune-docker-logo.png")));
});

test("journal text cannot format, ping or break out of a card", () => {
  const event = mapInstanceEvent({ id: "1", at: iso(START), action: "start-failed", map: "constructor", partitionId: "<@&1>", label: "", source: "**x**", reason: "# @everyone <@123> [a](https://x.test)" });
  const payload = buildPayload("discord", event, "x");
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.match(texts(payload), /\\# @everyone \\<@123\\> \\\[a\\\]\(https/);
  assert.doesNotMatch(texts(payload), /(^|[^\\])<@/);
  assert.equal(payload.components[0].components[0].accessory.media.url, DISCORD_LOGO_URL, "no inherited property is taken for a picture");
});

test("the largest maps message stays within Discord's limits", () => {
  const maps = Array.from({ length: 6 }, (_, index) => ({ map: "*".repeat(100), partitionId: "_".repeat(30), source: "s", startedAt: index ? iso(START) : "", stoppedAt: index % 2 ? iso(START) : "", reason: "*".repeat(160) }));
  const payload = discordMessage(mapsCard(maps, iso(START)), "9".repeat(18));
  assert.ok(componentCount(payload.components) <= 40, String(componentCount(payload.components)));
  assert.ok(texts(payload).length <= 4000, String(texts(payload).length));
});

test("restart cards show the phase, the result and where a failure happened", () => {
  const show = (over) => texts(discordMessage(restartProgressCard({ phase: "maps", reason: "Scheduled restart", updatedAt: iso(START), ...over })));
  assert.match(show({}), /## Restarting battlegroup\n`█{8}░{8}` 50 %\n✅ Servers stopped\n✅ Database and services started\n⏳ \*\*Starting maps\*\*\n▫️ Starting gateway/);
  assert.match(show({ result: "Succeeded", durationSeconds: 180 }), /## Battlegroup restarted\n`█{16}` 100 %[\s\S]*Took 3m 0s/);
  assert.match(show({ result: "Failed", durationSeconds: 5 }), /restart failed[\s\S]*50 %[\s\S]*❌ \*\*Starting maps\*\*/);
});

// ---- Sending and editing ----

test("edits use PATCH on the message and keep the thread", () => {
  assert.equal(discordUrl(`${DISCORD_URL}?thread_id=42`, { components: [] }, "100001"), `${DISCORD_URL}/messages/100001?thread_id=42&with_components=true`);
});

test("only a real message id is taken from Discord's answer", async () => {
  const hook = { type: "discord", url: DISCORD_URL };
  const send = (body) => deliverWebhook(hook, mapInstanceEvent({ id: "1", at: iso(START), action: "started", map: "Overmap" }), { fetchImpl: async () => ({ status: 200, headers: new Map(), text: async () => body }) });
  assert.equal((await send('{"id":"123456789"}')).messageId, "123456789");
  for (const body of ["", "not json", "null", '{"id":"../../x"}', '{"id":5}']) {
    const result = await send(body);
    assert.equal(result.ok, true);
    assert.equal(result.messageId, "", body);
  }
});

test("maps that start together share one message", async () => {
  const h = harness();
  await h.tick();
  h.map();
  assert.deepEqual(await h.tick(), ["POST 100001"]);
  assert.match(h.calls[0].text, /### Wreck of the Tyche\n🟢 \*\*Map started\*\* · Overland\n-# Autoscaler · Partition 77 · <t:\d+:R>/);
  assert.match(h.calls[0].body.components[0].components[0].accessory.media.url, /maps\/shipwreck\.webp$/);

  h.map({ map: "CB_Overland_S_07", partitionId: "81" });
  h.map({ map: "CB_Ecolab_Bronze_Green_089", partitionId: "84" });
  assert.deepEqual(await h.tick(), ["PATCH 100001"], "a burst is one edit");
  assert.match(h.calls[0].text, /## 🟢 3 maps started/);
  assert.equal(h.calls[0].body.username, undefined, "edits cannot change the sender");
});

test("a stop is written into the message that announced the start, also after a Console restart", async () => {
  const h = harness();
  await h.tick();
  h.map();
  h.map({ map: "CB_Overland_S_07", partitionId: "81" });
  await h.tick();
  h.notifier = h.create();
  await h.tick(90);
  h.map({ action: "stopped", reason: "Idle shutdown" });
  assert.deepEqual(await h.tick(), ["PATCH 100001"]);
  assert.match(h.calls[0].text, /## 🟢 1 of 2 maps running[\s\S]*Wreck of the Tyche\*\*\n⚪ Stopped · Idle shutdown · <t:/);
  h.map({ map: "CB_Overland_S_07", partitionId: "81", action: "stopped", reason: "Idle shutdown" });
  assert.deepEqual(await h.tick(), ["PATCH 100001"]);
  assert.match(h.calls[0].text, /### ⚪ 2 maps stopped\nWreck of the Tyche · Ruins of Tsimpo\n-# Idle shutdown/);
  await h.tick();
  assert.deepEqual(h.state().mapMessages[h.hookId], [], "a finished message is forgotten");
});

test("a new message starts after ten minutes, after six maps and once all maps stopped", async () => {
  const h = harness();
  await h.tick();
  h.map({ partitionId: "1" });
  await h.tick();
  h.map({ partitionId: "2" });
  assert.deepEqual(await h.tick(11), ["POST 100002"]);
  for (let id = 3; id <= 9; id += 1) h.map({ partitionId: String(id) });
  assert.deepEqual(await h.tick(), ["PATCH 100002", "POST 100003"]);
  assert.match(h.messages.get("100002"), /6 map instances started/);
  assert.match(h.messages.get("100003"), /2 map instances started/);
  h.map({ partitionId: "8", action: "stopped" });
  h.map({ partitionId: "9", action: "stopped" });
  h.map({ partitionId: "10" });
  assert.deepEqual(await h.tick(), ["PATCH 100003", "POST 100004"]);
});

test("stops nobody announced collect in their own message; failed starts are sent alone", async () => {
  const h = harness();
  await h.tick();
  h.map({ partitionId: "1", action: "stopped", reason: "Idle shutdown" });
  h.map({ partitionId: "2", action: "stopped", reason: "Idle shutdown" });
  h.map({ partitionId: "3", action: "start-failed", reason: "Start failed (exit 1)" });
  h.map({ partitionId: "4" });
  assert.deepEqual(await h.tick(), ["POST 100001", "POST 100002", "POST 100003"]);
  assert.match(h.messages.get("100001"), /2 map instances stopped/);
  assert.match(h.messages.get("100002"), /Map failed to start[\s\S]*Start failed \(exit 1\)/);
  assert.match(h.messages.get("100003"), /Map started/);
});

test("a deleted message is replaced, and an unreachable Discord loses nothing", async () => {
  const h = harness();
  await h.tick();
  h.map({ partitionId: "1" });
  await h.tick();
  h.messages.delete("100001");
  h.map({ partitionId: "2" });
  assert.deepEqual(await h.tick(), ["PATCH 100001", "POST 100002"]);
  assert.match(h.messages.get("100002"), /Partition 2/);

  h.respond = () => 503;
  h.map({ partitionId: "3" });
  await h.tick();
  assert.equal(h.state().journalQueue[h.hookId].items.length, 1);
  h.respond = null;
  assert.deepEqual(await h.tick(2), ["PATCH 100002"]);
  assert.match(h.messages.get("100002"), /2 map instances started/);
  assert.deepEqual(h.state().journalQueue, {});
});

test("a webhook moved to another channel no longer edits its old messages", async () => {
  const h = harness();
  await h.tick();
  h.map({ partitionId: "1" });
  await h.tick();
  h.notifier.save({ webhooks: [{ id: h.hookId, name: "Ops", type: "discord", url: `${DISCORD_URL}2`, events: ["mapStarted"] }] });
  h.map({ partitionId: "2" });
  assert.deepEqual(await h.tick(), ["POST 100002"]);
});

test("generic webhooks still get one message per map event and no restart phases", async () => {
  const h = harness({ type: "generic", url: "https://hooks.example.com/x" });
  await h.tick();
  h.map({ partitionId: "1" });
  h.map({ partitionId: "2" });
  h.progress("stopping");
  await h.tick();
  assert.deepEqual(h.calls.map((call) => [call.method, call.body.event]), [["POST", "mapStarted"], ["POST", "mapStarted"]]);
});

// ---- Restart in one message ----

test("a battlegroup restart is one message from its first phase to its result", async () => {
  const h = harness();
  await h.tick();
  h.progress("stopping");
  assert.deepEqual(await h.tick(), ["POST 100001"]);
  assert.deepEqual(await h.tick(), [], "no request without a new phase");
  h.progress("maps");
  h.notifier = h.create();
  assert.deepEqual(await h.tick(), ["PATCH 100001"]);
  assert.match(h.calls[0].text, /⏳ \*\*Starting maps/);
  h.restart();
  h.progress(null);
  assert.deepEqual(await h.tick(), ["PATCH 100001"]);
  assert.match(h.calls[0].text, /## Battlegroup restarted[\s\S]*100 %/);
  assert.deepEqual(await h.tick(30), []);
});

test("a finished restart cannot be reopened by a lingering progress file", async () => {
  const h = harness();
  await h.tick();
  h.progress("maps");
  await h.tick();
  h.restart();
  assert.deepEqual(await h.tick(), ["PATCH 100001"]);
  h.notifier = h.create();
  assert.deepEqual(await h.tick(), []);
  h.progress("stopping", { startedAt: iso(h.clock) });
  assert.deepEqual(await h.tick(), ["POST 100002"]);
});

test("a failed restart is also sent as a message, because edits do not notify", async () => {
  const role = "9".repeat(18);
  const h = harness({ discordMentionRoleId: role, discordMentionOn: "failures" });
  await h.tick();
  h.progress("services");
  await h.tick();
  h.restart({ result: "Failed", reason: "Scheduled restart failed during startup (exit 1)" });
  h.progress(null);
  assert.deepEqual(await h.tick(), ["PATCH 100001", "POST 100002"]);
  assert.match(h.messages.get("100001"), /❌ \*\*Starting database/);
  assert.deepEqual(h.calls[1].body.allowed_mentions.roles, [role]);
  assert.match(h.messages.get("100002"), /Battlegroup restart failed/);
});

test("restart phases follow the webhook's filters", async () => {
  for (const hook of [{ restartFailuresOnly: true }, { restartTriggers: ["manual"] }, { restartScopes: ["map"] }, { events: ["mapStarted"] }]) {
    const h = harness(hook);
    await h.tick();
    h.progress("stopping");
    assert.deepEqual(await h.tick(), [], JSON.stringify(hook));
  }
});

test("a restart that never reports a result does not stay \"restarting\"", async () => {
  const h = harness();
  await h.tick();
  h.progress("maps");
  await h.tick();
  h.progress(null);
  assert.deepEqual(await h.tick(5), []);
  assert.deepEqual(await h.tick(11), ["PATCH 100001"]);
  assert.match(h.calls[0].text, /did not report a result/);
  assert.deepEqual(await h.tick(), []);
});

test("a restart is announced once, even if Discord refuses it or its answer is unreadable", async () => {
  for (const status of [404, 204]) {
    const h = harness();
    await h.tick();
    h.progress("stopping");
    h.respond = () => status;
    assert.deepEqual(await h.tick(), ["POST"]);
    h.progress("maps");
    assert.deepEqual(await h.tick(), [], String(status));
    h.respond = null;
    h.restart();
    h.progress(null);
    assert.deepEqual(await h.tick(), ["POST 100001"], "the result is sent as a normal message");
    assert.deepEqual(await h.tick(20), []);
  }
});

test("a killed restart is closed before the next one is announced", async () => {
  const h = harness();
  await h.tick();
  h.progress("services");
  await h.tick();
  h.progress("stopping", { startedAt: iso(START + 5 * MINUTE) });
  assert.deepEqual(await h.tick(5), [], "its result may still be on the way");
  assert.deepEqual(await h.tick(), ["PATCH 100001", "POST 100002"]);
  assert.match(h.messages.get("100001"), /did not report a result/);
  assert.match(h.messages.get("100002"), /Restarting battlegroup/);
});

test("a result that is journaled late, after a long last phase, still counts", async () => {
  const h = harness();
  await h.tick();
  h.progress("finishing");
  await h.tick();
  await h.tick(12);
  h.progress(null);
  assert.deepEqual(await h.tick(), []);
  h.restart();
  assert.deepEqual(await h.tick(), ["PATCH 100001"]);
  assert.match(h.calls[0].text, /## Battlegroup restarted/);
});

test("the result reaches the progress message although the filters changed meanwhile", async () => {
  const h = harness();
  await h.tick();
  h.progress("maps");
  await h.tick();
  h.notifier.save({ webhooks: [{ id: h.hookId, name: "Ops", events: ["serverRestart"], restartFailuresOnly: true }] });
  h.restart();
  h.progress(null);
  assert.deepEqual(await h.tick(), ["PATCH 100001"]);
  assert.match(h.calls[0].text, /## Battlegroup restarted/);
  assert.deepEqual(await h.tick(20), []);
});

test("maps after a battlegroup restart never join a message from before it", async () => {
  const h = harness({ events: ["mapStarted", "mapStopped"] });
  await h.tick();
  h.map({ partitionId: "1" });
  h.map({ partitionId: "2" });
  await h.tick(1);
  h.clock += MINUTE;
  h.progress("finishing", { startedAt: iso(h.clock) });
  h.clock += MINUTE;
  h.map({ partitionId: "1" });
  assert.deepEqual(await h.tick(), ["POST 100002"], "started while the restart finishes");
  h.map({ partitionId: "1", action: "stopped" });
  assert.deepEqual(await h.tick(), ["PATCH 100002"]);
});

test("restart-progress.sh and restart-history.sh keep the progress file", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "restart-progress-"));
  const history = join(dir, "restart-history.jsonl");
  const file = join(dir, "restart-progress.json");
  const run = (script, ...args) => spawnSync("bash", [join(REPO_ROOT, "runtime/scripts", script), ...args], { env: { ...process.env, DUNE_RESTART_HISTORY_FILE: history }, encoding: "utf8" });
  assert.equal(run("restart-progress.sh", "phase", "maps").status, 0);
  assert.equal(existsSync(file), false, "a plain start is not a restart");
  assert.notEqual(run("restart-progress.sh", "phase", "bogus").status, 0);

  const startedAt = iso(START);
  await beginTaskRestart({ restartHistoryFile: history }, { operation: "restartAll", startedAt });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readRestartProgress(history), { startedAt, phase: "stopping", source: "Console", reason: "Battlegroup restart" });
  assert.equal(run("restart-progress.sh", "phase", "maps").status, 0);
  assert.equal(readRestartProgress(history).phase, "maps");
  assert.equal(readRestartProgress(history, Date.now() + 3 * 60 * MINUTE), null, "left behind by a killed restart");

  assert.equal(run("restart-history.sh", "record", "map", "Hagga", "Console", "x", "Succeeded", startedAt, startedAt, "1").status, 0);
  assert.equal(existsSync(file), true, "a single map restart is another one");
  assert.equal(run("restart-history.sh", "record", "battlegroup", "Battlegroup", "Console", "x", "Failed", iso(START + 1000), startedAt, "1").status, 0);
  assert.equal(existsSync(file), true, "a refused restart leaves the running one alone");
  assert.equal(run("restart-history.sh", "record", "battlegroup", "Battlegroup", "Console", "x", "Succeeded", startedAt, startedAt, "1").status, 0);
  assert.equal(existsSync(file), false);

  assert.equal(run("restart-progress.sh", "begin", "services", "Game Update", "a\"b\\c\nd $(x)", startedAt).status, 0);
  assert.equal(readRestartProgress(history).reason, "abcd (x)");
  const old = new Date(Date.now() - 3 * 60 * MINUTE);
  utimesSync(file, old, old);
  run("restart-progress.sh", "phase", "maps");
  assert.equal(existsSync(file), false);
  await beginTaskRestart({ restartHistoryFile: history }, { operation: "restartService", startedAt }, { service: "director" });
  assert.equal(existsSync(file), false, "only battlegroup restarts have phases");
});

// ---- Daily report ----

test("the daily report is sent once a day at its local time with the last 24 hours", async () => {
  // 13:00 in Berlin; the report is due at 13:30.
  const h = harness({ events: ["dailyReport"], dailyReportTime: "13:30", dailyReportTimezone: "Europe/Berlin" });
  h.map({ at: iso(START - 25 * 60 * MINUTE) });
  for (const id of ["1", "2"]) h.map({ partitionId: id, at: iso(START - 60 * MINUTE) });
  h.map({ map: "CB_Overland_S_07", at: iso(START - 30 * MINUTE) });
  h.map({ action: "start-failed", at: iso(START - 30 * MINUTE) });
  h.restart({ finishedAt: iso(START - 120 * MINUTE) });
  h.restart({ finishedAt: iso(START - 130 * MINUTE), result: "Failed" });
  assert.deepEqual(await h.tick(), []);
  assert.deepEqual(await h.tick(20), []);
  assert.deepEqual(await h.tick(10), ["POST 100001"]);
  assert.match(h.calls[0].text, /## Daily report\n\*\*3\*\* maps started · \*\*1\*\* restart · \*\*2\*\* failures\n\*\*Most started maps\*\*\n1\. Wreck of the Tyche · 2×\n2\. Ruins of Tsimpo · 1×/);
  assert.deepEqual(await h.tick(1), []);
  h.notifier = h.create();
  assert.deepEqual(await h.tick(23 * 60), []);
  assert.deepEqual(await h.tick(60), ["POST 100002"]);
  assert.match(h.calls[0].text, /\*\*0\*\* maps started/);
  assert.doesNotMatch(h.calls[0].text, /Most started/);
});

test("a late daily report is sent within the hour, a missed one is skipped", async () => {
  const h = harness({ events: ["dailyReport"], dailyReportTime: "12:30" });
  await h.tick();
  h.respond = () => 503;
  assert.deepEqual(await h.tick(31), ["POST"]);
  assert.deepEqual(await h.tick(0.25), [], "retried once a minute");
  h.respond = null;
  assert.deepEqual(await h.tick(1), ["POST 100001"]);
  assert.deepEqual(await h.tick(26 * 60), [], "two hours late: skipped");
  assert.deepEqual(await h.tick(22 * 60 + 5), ["POST 100002"]);
});

test("switching the report on, or changing its time, never sends one at once", async () => {
  const h = harness({ events: ["dailyReport"], dailyReportTime: "11:59" });
  assert.deepEqual(await h.tick(), []);
  h.notifier.save({ webhooks: [{ id: h.hookId, name: "Ops", events: ["dailyReport"], dailyReportTime: "12:10" }] });
  assert.deepEqual(await h.tick(5), []);
  assert.deepEqual(await h.tick(6), ["POST 100001"]);
});

test("replacing a webhook does not redirect a pending daily report", async () => {
  const h = harness({ events: ["dailyReport"], dailyReportTime: "12:01" });
  await h.tick();
  h.respond = () => 503;
  await h.tick(1);
  h.respond = null;
  const hook = h.notifier.view().webhooks[0];
  h.notifier.save({ webhooks: [{ ...hook, type: "generic", url: "https://reports.example.test/events" }] });
  h.notifier = h.create();
  assert.deepEqual(await h.tick(2), []);
  assert.deepEqual(await h.tick(24 * 60 - 2), ["POST 100001"]);
});

test("a report enabled just before its minute survives the first polling delay", async () => {
  const h = harness({ events: ["dailyReport"], dailyReportTime: "12:01" });
  h.notifier = h.create();
  assert.deepEqual(await h.tick(1.1), ["POST 100001"]);
  assert.deepEqual(await h.tick(1), []);
});

test("after days offline the latest daily report still has its one-hour grace period", async () => {
  const h = harness({ events: ["dailyReport"], dailyReportTime: "12:01" });
  await h.tick();
  h.notifier = h.create();
  assert.deepEqual(await h.tick(48 * 60 + 10), ["POST 100001"]);
  assert.equal(h.state().dailyReports[h.hookId].nextAt, START + (72 * 60 + 1) * MINUTE);
  assert.deepEqual(await h.tick(), []);
});

test("after days offline even a fraction over the hour expires the report", async () => {
  const h = harness({ events: ["dailyReport"], dailyReportTime: "12:01" });
  await h.tick();
  h.notifier = h.create();
  assert.deepEqual(await h.tick(48 * 60 + 61.1), []);
  assert.equal(h.state().dailyReports[h.hookId].nextAt, START + (72 * 60 + 1) * MINUTE);
});

test("the daily report's time and timezone are validated and have defaults", () => {
  const { notifier, hookId } = harness();
  const view = notifier.view().webhooks[0];
  assert.deepEqual([view.dailyReportTime, view.dailyReportTimezone, view.events.includes("dailyReport")], ["09:00", "", false]);
  for (const bad of [{ dailyReportTime: "25:00" }, { dailyReportTime: "" }, { dailyReportTimezone: "Mars/Arrakeen" }]) {
    assert.throws(() => notifier.save({ webhooks: [{ id: hookId, name: "Ops", ...bad }] }), (error) => error.statusCode === 400 && /Daily report/.test(error.message), JSON.stringify(bad));
  }
});

test("generic webhooks get the daily report as data", async () => {
  const h = harness({ type: "generic", url: "https://hooks.example.com/x", events: ["dailyReport"], dailyReportTime: "12:01" });
  await h.tick();
  h.map({ at: iso(START - MINUTE) });
  await h.tick(1);
  const { body } = h.calls[0];
  assert.equal(body.event, "dailyReport");
  assert.equal(body.id, "dailyReport:2026-12-30T12:01:00.000Z");
  assert.deepEqual(body.fields, { "Map starts": "1", Restarts: "0", Failures: "0" });
  assert.deepEqual(body.data.topMaps, [{ name: "Wreck of the Tyche", count: 1 }]);
});

test("one map heading keeps each partition's status when a second instance starts and stops", async () => {
  for (const [map, name, first, second] of [
    ["CB_Story_BanditFortress01", "The Broodworks", "27", "79"],
    ["CB_Ecolab_Bronze_Green_152", "Electricity Lab", "20", "75"]
  ]) {
    const h = harness();
    await h.tick();
    h.map({ map, partitionId: first });
    await h.tick();
    h.map({ map, partitionId: second });
    assert.deepEqual(await h.tick(), ["PATCH 100001"]);
    const message = () => h.calls[0].text;
    assert.equal(message().split(name).length, 2);
    assert.match(message(), /2 map instances started/);
    for (const id of [first, second]) assert.ok(message().includes("Partition " + id + " · Started"));
    h.map({ map, partitionId: second, action: "stopped", reason: "Idle shutdown" });
    await h.tick();
    assert.ok(message().includes("Partition " + first + " · Started"));
    assert.ok(message().includes("Partition " + second + " · Stopped · Idle shutdown"));
    h.map({ map, partitionId: first, action: "stopped", reason: "Idle shutdown" });
    await h.tick();
    assert.match(message(), /2 map instances stopped/);
    assert.equal(message().split(name).length, 2);
    for (const id of [first, second]) assert.ok(message().includes("Partition " + id + " · Stopped"));
  }
});
