import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createHmac, randomBytes } from "node:crypto";
import { appendRestartHistory, readRestartRowsSince } from "../src/services/restartHistory.js";
import {
  buildPayload,
  createWebhookNotifier,
  deliverWebhook,
  discordUrl,
  isRetryable,
  parseConsoleUpdate,
  parseGameUpdate,
  publicWebhookLookup,
  restartEvent,
  validateWebhookUrl
} from "../src/services/webhookNotifier.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const deliveryPath = randomBytes(12).toString("hex");
const DISCORD_URL = new URL(["api", "webhooks", 123456, deliveryPath].join("/"), "https://discord.com/").href;
// What is actually requested: Discord only reports a failed save with wait=true,
// and only honours the components of the message card with with_components=true.
const DISCORD_SEND_URL = `${DISCORD_URL}?wait=true&with_components=true`;

function repo() {
  const root = mkdtempSync(join(tmpdir(), "webhooks-"));
  mkdirSync(join(root, "runtime/generated"), { recursive: true });
  writeFileSync(join(root, "VERSION"), "v9.9.9\n");
  return { root, history: join(root, "runtime/generated/restart-history.jsonl") };
}

function restartRow(id, over = {}) {
  return { id, startedAt: "2026-11-01T00:00:00Z", finishedAt: `2026-11-01T00:01:${String(id).padStart(2, "0").slice(-2)}Z`, durationSeconds: 75, scope: "battlegroup", target: "Battlegroup", source: "Scheduled", reason: "Scheduled restart", result: "Succeeded", ...over };
}

// All Text Display contents of a Discord Components V2 payload, in order.
function discordTexts(payload) {
  const texts = [];
  const walk = (components = []) => components.forEach((component) => {
    if (component.type === 10) texts.push(component.content);
    walk(component.components);
  });
  walk(payload.components);
  return texts;
}

function notifierFor(root, history, over = {}) {
  return createWebhookNotifier({
    repoRoot: root,
    restartHistoryFile: history,
    version: "v9.9.9",
    readGameUpdate: async () => ({ code: 0, stdout: "" }),
    readConsoleUpdate: async () => ({ code: 0, stdout: "" }),
    firstUpdateCheckDelayMs: 0,
    ...over
  });
}

function recordingFetch(status = 204) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body), init }); return { status, headers: new Map() }; };
  return { calls, fetchImpl };
}

test("webhook URLs must be public HTTPS, and Discord URLs must be real webhook paths", () => {
  assert.equal(validateWebhookUrl(DISCORD_URL, "discord"), DISCORD_URL);
  assert.equal(validateWebhookUrl("https://hooks.example.com/x", "generic"), "https://hooks.example.com/x");
  const withUserInfo = new URL("https://example.test/endpoint");
  withUserInfo.username = "fixture";
  withUserInfo.password = randomBytes(4).toString("hex");
  for (const bad of ["http://hooks.example.com/x", "https://127.0.0.1/x", "https://10.1.2.3/x", "https://[::1]/x", "https://localhost/x", withUserInfo.href, "not a url", ""]) {
    assert.throws(() => validateWebhookUrl(bad, "generic"), /Webhook URL/, bad);
  }
  assert.throws(() => validateWebhookUrl("https://evil.example.com/api/webhooks/1/abc", "discord"), /Discord webhook URL/);
});

test("socket lookup only passes vetted public DNS answers to TLS", async () => {
  const connect = (records, all) => new Promise((resolve, reject) => {
    publicWebhookLookup("hooks.example.com", { all }, (error, address, family) =>
      error ? reject(error) : resolve(all ? address : { address, family }),
    (_host, options, done) => { assert.equal(options.all, true); done(null, records); });
  });
  const publicIp = { address: "1.1.1.1", family: 4 };
  const ipv6 = { address: "2606:4700:4700::1111", family: 6 };
  assert.deepEqual(await connect([publicIp, ipv6], true), [publicIp, ipv6]);
  assert.deepEqual(await connect([publicIp], false), publicIp);
  for (const address of ["10.0.0.1", "::ffff:127.0.0.1", "ff02::1", "2001:db8::1"]) {
    await assert.rejects(connect([publicIp, { address, family: address.includes(":") ? 6 : 4 }], false), /public addresses/);
  }
});

test("settings never expose stored URLs and keep the URL when saved without one", () => {
  const { root, history } = repo();
  const notifier = notifierFor(root, history);
  const view = notifier.save({ updateCheckMinutes: 30, webhooks: [{ name: "Ops", type: "discord", url: DISCORD_URL, events: ["serverRestart"] }] });
  const hook = view.webhooks[0];
  assert.equal(hook.hasUrl, true);
  assert.equal(hook.url, undefined);
  assert.match(hook.urlHint, /^discord\.com\/…/);
  assert.ok(!JSON.stringify(view).includes(deliveryPath));
  assert.equal(statSync(join(root, "runtime/generated/webhook-settings.json")).mode & 0o777, 0o600);

  const resaved = notifier.save({ updateCheckMinutes: 30, webhooks: [{ id: hook.id, name: "Renamed", type: "discord", events: ["gameUpdate"] }] });
  assert.equal(resaved.webhooks[0].name, "Renamed");
  const stored = JSON.parse(readFileSync(join(root, "runtime/generated/webhook-settings.json"), "utf8"));
  assert.equal(stored.webhooks[0].url, DISCORD_URL);

  assert.throws(() => notifier.save({ webhooks: [{ name: "No URL", type: "generic" }] }), /needs a URL/);
  assert.throws(() => notifier.save({ webhooks: [{ name: "x", url: DISCORD_URL, events: ["bogus"] }] }), /events/);
  assert.throws(() => notifier.save({ updateCheckMinutes: 15, webhooks: [] }), /updateCheckMinutes/);
  assert.deepEqual(notifier.view().webhooks.map((entry) => entry.name), ["Renamed"]);
  // A restarted Console reads the same settings back from disk.
  assert.deepEqual(notifierFor(root, history).view().webhooks.map((entry) => entry.name), ["Renamed"]);
});

test("restart journal tail starts at the end, returns new rows, and survives trimming", () => {
  const { history } = repo();
  appendRestartHistory(history, restartRow("old"));
  let { rows, cursor } = readRestartRowsSince(history, {});
  assert.deepEqual(rows, []);
  appendRestartHistory(history, restartRow("a"));
  appendRestartHistory(history, restartRow("b"));
  ({ rows, cursor } = readRestartRowsSince(history, cursor));
  assert.deepEqual(rows.map((row) => row.id), ["a", "b"]);
  ({ rows, cursor } = readRestartRowsSince(history, cursor));
  assert.deepEqual(rows, []);

  // Simulate the in-place trim: file shrinks, keeps "b", then gains "c".
  writeFileSync(history, `${JSON.stringify(restartRow("b"))}\n${JSON.stringify(restartRow("c"))}\n`);
  ({ rows, cursor } = readRestartRowsSince(history, cursor));
  assert.deepEqual(rows.map((row) => row.id), ["c"]);
});

test("a rotated-out cursor recovers bounded newer rows once and ignores older restored history", () => {
  const { history } = repo();
  appendRestartHistory(history, restartRow(10));
  const { cursor } = readRestartRowsSince(history);
  writeFileSync(history, [9,11,12,13].map(id => JSON.stringify(restartRow(id))).join("\n"));
  const recovered = readRestartRowsSince(history, cursor, { maxRows: 2 });
  assert.deepEqual(recovered.rows.map(row => row.id), ["12","13"]);
  assert.deepEqual(readRestartRowsSince(history, recovered.cursor).rows, []);
  writeFileSync(history, JSON.stringify(restartRow(9)));
  assert.deepEqual(readRestartRowsSince(history, recovered.cursor).rows, []);
});

test("restart events label manual and automatic triggers", () => {
  const manual = restartEvent({ ...restartRow("m"), source: "Console", reason: "Manual restart" });
  assert.equal(manual.title, "Server restarted");
  assert.equal(manual.fields.find((field) => field.name === "Trigger").value, "Manual (Console)");
  const failed = restartEvent({ ...restartRow("f"), result: "Failed" });
  assert.equal(failed.title, "Server restart failed");
  assert.equal(failed.fields.find((field) => field.name === "Trigger").value, "Automatic (scheduled restart)");
  assert.equal(failed.fields.find((field) => field.name === "Duration").value, "1m 15s");
});

test("the update scripts still print the version lines the parsers read", () => {
  const update = readFileSync(join(REPO_ROOT, "runtime/scripts/update.sh"), "utf8");
  const selfUpdate = readFileSync(join(REPO_ROOT, "runtime/scripts/self-update.sh"), "utf8");
  assert.match(update, /echo "Local build:  \$local_build"/);
  assert.match(update, /echo "Remote build: \$remote_build"/);
  assert.match(selfUpdate, /echo "Current stack version: \$CURRENT_VERSION"/);
  assert.match(selfUpdate, /echo "Latest release:        \$latest"/);
  assert.match(selfUpdate, /echo "GitHub repo:           \$GITHUB_REPO"/);
});

test("update check output is parsed into installed and latest versions", () => {
  assert.deepEqual(parseGameUpdate("Local build:  2162777\nRemote build: 2173753\nUpdate available.\n"), { installed: "2162777", latest: "2173753" });
  assert.deepEqual(parseConsoleUpdate("Current stack version: v1.4.52\nLatest release:        v1.4.69\nGitHub repo:           Red-Blink/dune-awakening-selfhost-docker\n"),
    { installed: "v1.4.52", latest: "v1.4.69", repository: "Red-Blink/dune-awakening-selfhost-docker" });
});

test("Discord payloads disable mentions and generic payloads carry structured data", () => {
  const event = restartEvent({ ...restartRow("p"), target: "@everyone", finishedAt: "2026-11-01T00:01:15Z" });
  const discord = buildPayload("discord", event, "Dune Docker v1");
  assert.deepEqual(discord.allowed_mentions, { parse: [] });
  assert.equal(discord.flags, 1 << 15, "Components V2 card");
  assert.equal(discord.embeds, undefined, "V2 messages cannot carry embeds");
  assert.equal(discord.content, undefined);
  const text = discordTexts(discord).join("\n");
  assert.match(text, /<t:1793491275:R>/, "the time is shown in each reader's own language and zone");
  // Mentions stay text (allowed_mentions above); formatting characters are escaped.
  const formatted = buildPayload("discord", restartEvent(restartRow("q", { target: "Hagga_Basin *test*" })), "x");
  assert.match(discordTexts(formatted).join("\n"), /Hagga\\_Basin \\\*test\\\*/);
  const generic = buildPayload("generic", event, "Dune Docker v1");
  assert.equal(generic.event, "serverRestart");
  assert.equal(generic.fields.Trigger, "Automatic (scheduled restart)");
  assert.equal(generic.data.id, "p");
});

test("delivery reports HTTP failures, never follows redirects, and retries one 429", async () => {
  const hook = { type: "generic", url: "https://hooks.example.com/x" };
  const { calls, fetchImpl } = recordingFetch(500);
  const failed = await deliverWebhook(hook, restartEvent(restartRow("x")), { fetchImpl });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /HTTP 500/);
  assert.equal(calls[0].init.redirect, "manual");

  let attempts = 0;
  const retried = await deliverWebhook(hook, restartEvent(restartRow("y")), {
    fetchImpl: async () => (++attempts === 1 ? { status: 429, headers: new Map([["retry-after", "0"]]) } : { status: 204, headers: new Map() })
  });
  assert.equal(retried.ok, true);
  assert.equal(attempts, 2);

  const thrown = await deliverWebhook(hook, restartEvent(restartRow("z")), { fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND"); } });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /ENOTFOUND/);
});

test("notifier announces new restarts and each new update once", async () => {
  const { root, history } = repo();
  notifierFor(root, history).save({ updateCheckMinutes: 30, webhooks: [
    { name: "All", type: "generic", url: "https://hooks.example.com/all", events: ["serverRestart", "gameUpdate", "consoleUpdate"], includeMapRestarts: true },
    { name: "Battlegroup only", type: "discord", url: DISCORD_URL, events: ["serverRestart"] },
    { name: "Off", type: "generic", url: "https://hooks.example.com/off", enabled: false }
  ] });
  appendRestartHistory(history, restartRow("before-start"));
  const { calls, fetchImpl } = recordingFetch();
  let clock = 1_000_000;
  let game = { code: 100, stdout: "Local build:  1\nRemote build: 2\n" };
  const notifier = notifierFor(root, history, { readGameUpdate: async () => game, fetchImpl, now: () => clock });

  await notifier.tick();
  // No replay of history; one game-update announcement to the subscribed hook.
  assert.deepEqual(calls.map((call) => [call.url, call.body.event]), [["https://hooks.example.com/all", "gameUpdate"]]);
  assert.equal(calls[0].body.fields["New build"], "2");

  calls.length = 0;
  appendRestartHistory(history, restartRow("bg", { source: "Console" }));
  appendRestartHistory(history, restartRow("map", { scope: "map", target: "Hagga Basin" }));
  clock += 31 * 60_000;
  await notifier.tick();
  const restartCalls = calls.filter((call) => call.url !== "https://hooks.example.com/all" || call.body.event === "serverRestart");
  assert.equal(restartCalls.filter((call) => call.url === DISCORD_SEND_URL).length, 1, "battlegroup-only hook skips map restarts");
  assert.equal(restartCalls.filter((call) => call.url === "https://hooks.example.com/all").length, 2);
  assert.ok(!calls.some((call) => call.url.endsWith("/off")));
  assert.ok(!calls.some((call) => call.body.event === "gameUpdate"), "same build is not announced twice");

  calls.length = 0;
  game = { code: 100, stdout: "Local build:  1\nRemote build: 3\n" };
  clock += 31 * 60_000;
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.body.event), ["gameUpdate"]);
  assert.equal(notifier.view().webhooks[0].lastDelivery.ok, true);
  assert.match(calls[0].body.footer, /v9\.9\.9/);

  // State survives a Console restart: a fresh notifier does not re-announce.
  calls.length = 0;
  const restarted = notifierFor(root, history, { readGameUpdate: async () => game, fetchImpl, now: () => clock });
  await restarted.tick();
  assert.deepEqual(calls, []);
});

test("test messages go only to a saved webhook", async () => {
  const { root, history } = repo();
  const { calls, fetchImpl } = recordingFetch();
  const notifier = notifierFor(root, history, { fetchImpl });
  const view = notifier.save({ webhooks: [{ name: "Ops", type: "discord", url: DISCORD_URL }] });
  const result = await notifier.sendTest(view.webhooks[0].id);
  assert.equal(result.ok, true);
  assert.match(discordTexts(calls[0].body)[0], /^## 🔔 Webhook test$/);
  await assert.rejects(notifier.sendTest("missing"), /Save it before/);
});

test("Discord URLs with a versioned API path are accepted", () => {
  const versioned = DISCORD_URL.replace("/api/", "/api/v10/");
  assert.equal(validateWebhookUrl(versioned, "discord"), versioned);
});

test("delivery releases the response body", async () => {
  let cancelled = 0;
  const result = await deliverWebhook({ type: "generic", url: "https://hooks.example.com/x" }, restartEvent(restartRow("b")), {
    fetchImpl: async () => ({ status: 204, headers: new Map(), body: { cancel: async () => { cancelled += 1; } } })
  });
  assert.equal(result.ok, true);
  assert.equal(cancelled, 1);
});

test("a pending update reaches webhooks added later and is retried after a failed delivery", async () => {
  const { root, history } = repo();
  let failGeneric = true;
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { status: new URL(url).hostname === "hooks.example.com" && failGeneric ? 500 : 204, headers: new Map() };
  };
  let clock = 1_000_000;
  const notifier = notifierFor(root, history, { readGameUpdate: async () => ({ code: 100, stdout: "Local build:  1\nRemote build: 2\n" }), fetchImpl, now: () => clock });
  const first = notifier.save({ updateCheckMinutes: 30, webhooks: [{ name: "Generic", type: "generic", url: "https://hooks.example.com/a", events: ["gameUpdate"] }] });
  await notifier.tick();
  assert.equal(calls.length, 1, "first attempt fails");

  // Adding a second webhook runs a check right away: B is new, A is retried.
  failGeneric = false;
  calls.length = 0;
  notifier.save({ updateCheckMinutes: 30, webhooks: [
    { id: first.webhooks[0].id, name: "Generic", type: "generic", events: ["gameUpdate"] },
    { name: "Discord", type: "discord", url: DISCORD_URL, events: ["gameUpdate"] }
  ] });
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.url).sort(), [DISCORD_SEND_URL, "https://hooks.example.com/a"]);

  // Both succeeded, so the next check stays quiet.
  calls.length = 0;
  clock += 31 * 60_000;
  await notifier.tick();
  assert.deepEqual(calls, []);
});

test("a slow update check does not hold back restart announcements", async () => {
  const { root, history } = repo();
  let releaseCheck;
  const { calls, fetchImpl } = recordingFetch();
  const notifier = notifierFor(root, history, {
    readGameUpdate: () => new Promise((done) => { releaseCheck = () => done({ code: 0, stdout: "" }); }),
    fetchImpl
  });
  notifier.save({ webhooks: [{ name: "All", type: "generic", url: "https://hooks.example.com/all" }] });
  const pending = notifier.tick();
  await new Promise((done) => setImmediate(done));
  appendRestartHistory(history, restartRow("during-check"));
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.body.data.id), ["during-check"]);
  releaseCheck();
  await pending;
});

test("settings replaced on disk (backup restore) are picked up on the next tick", async () => {
  const { root, history } = repo();
  const { calls, fetchImpl } = recordingFetch();
  const notifier = notifierFor(root, history, { fetchImpl });
  notifier.save({ webhooks: [{ name: "Old", type: "generic", url: "https://old.example.com/x", events: ["serverRestart"] }] });
  await notifier.tick();
  await new Promise((done) => setTimeout(done, 20));
  const settingsFile = join(root, "runtime/generated/webhook-settings.json");
  writeFileSync(settingsFile, JSON.stringify({ webhooks: [{ id: "restored", name: "Restored", type: "generic", url: "https://new.example.com/x", events: ["serverRestart"] }] }));
  appendRestartHistory(history, restartRow("after-restore"));
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.url), ["https://new.example.com/x"]);
  assert.deepEqual(notifier.view().webhooks.map((hook) => hook.name), ["Restored"]);
});

// ---- Review follow-ups (PR #310) ----

test("a 429 without Retry-After waits the 2 s fallback instead of retrying at once", async () => {
  const waits = [];
  let attempts = 0;
  const result = await deliverWebhook({ type: "generic", url: "https://hooks.example.com/x" }, restartEvent(restartRow("r")), {
    fetchImpl: async () => (++attempts === 1 ? { status: 429, headers: new Headers() } : { status: 204, headers: new Headers() }),
    wait: async (ms) => { waits.push(ms); }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(waits, [2000]);
});

test("host names with a trailing dot are still treated as private", () => {
  for (const bad of ["https://localhost./x", "https://printer.local./x", "https://db.internal./x"]) {
    assert.throws(() => validateWebhookUrl(bad, "generic"), /public host/, bad);
  }
});

test("restart messages that fail are queued and retried in order", async () => {
  const { root, history } = repo();
  let down = true;
  let clock = 1_000_000;
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push(JSON.parse(init.body).data.id); return { status: down ? 503 : 204, headers: new Headers() }; };
  const notifier = notifierFor(root, history, { fetchImpl, now: () => clock });
  notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://hooks.example.com/ops", events: ["serverRestart"] }] });
  await notifier.tick();
  appendRestartHistory(history, restartRow("first"));
  appendRestartHistory(history, restartRow("second"));
  await notifier.tick();
  assert.deepEqual(calls, ["first"], "stops at the first failure to keep the order");

  // Within the retry delay nothing is sent, a new restart is only queued.
  calls.length = 0;
  appendRestartHistory(history, restartRow("third"));
  clock += 30_000;
  await notifier.tick();
  assert.deepEqual(calls, []);

  // The endpoint is back after the delay: everything goes out in order, once.
  down = false;
  clock += 31_000;
  await notifier.tick();
  assert.deepEqual(calls, ["first", "second", "third"]);
  calls.length = 0;
  clock += 61_000;
  await notifier.tick();
  assert.deepEqual(calls, []);
});

test("the restart retry queue is capped and dropped for disabled webhooks", async () => {
  const { root, history } = repo();
  const { calls, fetchImpl } = recordingFetch(500);
  let clock = 1_000_000;
  const notifier = notifierFor(root, history, { fetchImpl, now: () => clock });
  const view = notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://hooks.example.com/ops", events: ["serverRestart"] }] });
  await notifier.tick();
  for (let index = 0; index < 25; index += 1) appendRestartHistory(history, restartRow(`row-${index}`));
  await notifier.tick();
  const state = () => JSON.parse(readFileSync(join(root, "runtime/generated/webhook-state.json"), "utf8"));
  const queued = state().journalQueue[view.webhooks[0].id].items.map((item) => item.row);
  assert.equal(queued.length, 20);
  assert.equal(queued[0].id, "row-5", "oldest rows are dropped first");

  notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Ops", type: "generic", enabled: false, events: ["serverRestart"] }] });
  clock += 61_000;
  calls.length = 0;
  await notifier.tick();
  assert.deepEqual(calls, []);
  assert.deepEqual(state().journalQueue, {});
});

test("pointing a webhook at a new URL announces a pending update there", async () => {
  const { root, history } = repo();
  const { calls, fetchImpl } = recordingFetch();
  let clock = 1_000_000;
  const notifier = notifierFor(root, history, { readGameUpdate: async () => ({ code: 100, stdout: "Local build:  1\nRemote build: 2\n" }), fetchImpl, now: () => clock });
  const view = notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://old.example.com/x", events: ["gameUpdate"] }] });
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.url), ["https://old.example.com/x"]);

  calls.length = 0;
  notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Ops", type: "generic", url: "https://new.example.com/x", events: ["gameUpdate"] }] });
  await notifier.tick();
  assert.deepEqual(calls.map((call) => call.url), ["https://new.example.com/x"]);

  // A rename alone is not a new destination (past the 60-minute default interval).
  calls.length = 0;
  notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Renamed", type: "generic", events: ["gameUpdate"] }] });
  clock += 61 * 60_000;
  await notifier.tick();
  assert.deepEqual(calls, []);
});

test("generic webhooks with a signing secret carry a verifiable HMAC signature", async () => {
  const { root, history } = repo();
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { status: 204, headers: new Headers() }; };
  const notifier = notifierFor(root, history, { fetchImpl });
  // Generated, not a literal: a fixed key-like string in source trips the CI secret scan.
  const secret = randomBytes(24).toString("base64url");
  const view = notifier.save({ webhooks: [
    { name: "Signed", type: "generic", url: "https://hooks.example.com/signed", signingSecret: secret },
    { name: "Unsigned", type: "generic", url: "https://hooks.example.com/plain" },
    { name: "Discord", type: "discord", url: DISCORD_URL, signingSecret: secret }
  ] });
  assert.deepEqual(view.webhooks.map((hook) => hook.hasSigningSecret), [true, false, false], "Discord never keeps a secret");
  assert.ok(!JSON.stringify(view).includes(secret), "the secret never reaches the browser");

  for (const hook of view.webhooks) await notifier.sendTest(hook.id);
  const [signed, plain, discord] = calls;
  const expected = `sha256=${createHmac("sha256", secret).update(signed.init.body).digest("hex")}`;
  assert.equal(signed.init.headers["x-dunedocker-signature"], expected);
  assert.equal(plain.init.headers["x-dunedocker-signature"], undefined);
  assert.equal(discord.init.headers["x-dunedocker-signature"], undefined, "Discord ignores custom headers");

  // Saving without the field keeps the secret, "" removes it, short ones and
  // ones with surrounding spaces are rejected (never trimmed silently).
  const kept = notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Signed", type: "generic" }] });
  assert.equal(kept.webhooks[0].hasSigningSecret, true);
  const removed = notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Signed", type: "generic", signingSecret: "" }] });
  assert.equal(removed.webhooks[0].hasSigningSecret, false);
  assert.throws(() => notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Signed", type: "generic", signingSecret: secret.slice(0, 5) }] }), /Signing secret/);
  assert.throws(() => notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Signed", type: "generic", signingSecret: ` ${secret} ` }] }), /must not start or end with spaces/);
});

// ---- Second review round (PR #310) and Discord components ----

test("only network errors, timeouts, 408, 429 and 5xx are worth retrying", () => {
  for (const status of [0, 408, 429, 500, 502, 503]) assert.equal(isRetryable({ ok: false, status }), true, String(status));
  for (const status of [301, 400, 401, 403, 404, 413]) assert.equal(isRetryable({ ok: false, status }), false, String(status));
  assert.equal(isRetryable({ ok: true, status: 204 }), false);
});

test("a permanent error drops the restart message instead of blocking the queue", async () => {
  const { root, history } = repo();
  let clock = 1_000_000;
  const calls = [];
  // "gone" answers 404 like a deleted Discord webhook; the rest succeed.
  const fetchImpl = async (url, init) => {
    const id = JSON.parse(init.body).data.id;
    calls.push(id);
    return { status: id === "gone" ? 404 : 204, headers: new Headers() };
  };
  const notifier = notifierFor(root, history, { fetchImpl, now: () => clock });
  notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://hooks.example.com/ops", events: ["serverRestart"] }] });
  await notifier.tick();
  appendRestartHistory(history, restartRow("gone"));
  appendRestartHistory(history, restartRow("after"));
  await notifier.tick();
  assert.deepEqual(calls, ["gone", "after"], "the 404 is not retried and does not hold back the next restart");
  const state = JSON.parse(readFileSync(join(root, "runtime/generated/webhook-state.json"), "utf8"));
  assert.deepEqual(state.journalQueue, {});
  assert.equal(notifier.view().webhooks[0].lastDelivery.ok, true);
});

test("an update that failed, even permanently, is retried once per interval until delivered", async () => {
  const { root, history } = repo();
  let clock = 1_000_000;
  let status = 404;
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { status, headers: new Headers() }; };
  const notifier = notifierFor(root, history, { readGameUpdate: async () => ({ code: 100, stdout: "Local build:  1\nRemote build: 2\n" }), fetchImpl, now: () => clock });
  // The default interval is 60 minutes; every step below waits longer than that.
  notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://hooks.example.com/ops", events: ["gameUpdate"] }] });
  await notifier.tick();
  assert.equal(calls.length, 1);
  clock += 30 * 60_000;
  await notifier.tick();
  assert.equal(calls.length, 1, "not before the interval");
  clock += 31 * 60_000;
  await notifier.tick();
  assert.equal(calls.length, 2, "retried at the next interval");
  status = 204; // the endpoint was repaired at the same URL
  clock += 61 * 60_000;
  await notifier.tick();
  assert.equal(calls.length, 3, "delivered");
  clock += 61 * 60_000;
  await notifier.tick();
  assert.equal(calls.length, 3, "and then not repeated");
});

test("Discord requests ask Discord to confirm the save and keep a thread_id", () => {
  assert.equal(discordUrl(DISCORD_URL, { components: [{ type: 17 }] }), DISCORD_SEND_URL);
  assert.equal(discordUrl(DISCORD_URL, {}), `${DISCORD_URL}?wait=true`);
  const thread = discordUrl(`${DISCORD_URL}?thread_id=42`, { components: [] });
  const params = new URL(thread).searchParams;
  assert.equal(params.get("thread_id"), "42");
  assert.equal(params.get("wait"), "true");
  assert.equal(params.get("with_components"), "true");
});

test("the Console update message carries a release link button for Discord", async () => {
  const { root, history } = repo();
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { status: 200, headers: new Headers() }; };
  const notifier = notifierFor(root, history, {
    readConsoleUpdate: async () => ({ code: 100, stdout: "Current stack version: v1.4.69\nLatest release:        v1.4.70\nGitHub repo:           Red-Blink/dune-awakening-selfhost-docker\n" }),
    fetchImpl
  });
  notifier.save({ webhooks: [
    { name: "Discord", type: "discord", url: DISCORD_URL, events: ["consoleUpdate"] },
    { name: "Generic", type: "generic", url: "https://hooks.example.com/g", events: ["consoleUpdate"] }
  ] });
  await notifier.tick();
  const discord = calls.find((call) => call.url.startsWith(DISCORD_URL));
  const generic = calls.find((call) => call.url.startsWith("https://hooks.example.com/"));
  const releaseUrl = "https://github.com/Red-Blink/dune-awakening-selfhost-docker/releases/tag/v1.4.70";
  // Link button inside the card, the version change as highlight instead of
  // repeating both versions as fields.
  const card = discord.body.components[0];
  assert.equal(card.type, 17);
  assert.deepEqual(card.components.at(-1), { type: 1, components: [{ type: 2, style: 5, label: "View release", url: releaseUrl }] });
  const text = discordTexts(discord.body).join("\n");
  assert.match(text, /## Console update available/);
  assert.match(text, /### `v1\.4\.69` ➜ `v1\.4\.70`/);
  assert.doesNotMatch(text, /Installed version/);
  assert.equal(new URL(discord.url).searchParams.get("with_components"), "true");
  assert.equal(generic.body.components, undefined);
  assert.equal(generic.body.data.releaseUrl, releaseUrl);
  assert.equal(generic.body.fields["New version"], "v1.4.70", "generic JSON keeps its fields");
});

test("Discord restart cards: a banner for the battlegroup, a picture for maps, red for failures", () => {
  const card = (over) => buildPayload("discord", restartEvent(restartRow("10", { source: "Console", ...over })), "Dune Docker v1.4.69");
  const battlegroup = card({});
  assert.equal(battlegroup.components[0].accent_color, 0x2e9d5b);
  assert.match(battlegroup.avatar_url, /dune-docker-logo\.png$/);
  assert.equal(battlegroup.components[0].components[0].type, 12);
  assert.match(discordTexts(battlegroup).join("\n"), /## Battlegroup restarted\n✅ \*\*Scheduled restart\*\* · 1m 15s\n-# Manual \(Console\) · <t:/);

  const map = card({ scope: "map", target: "Hagga Basin", map: "Survival_1" }).components[0].components[0];
  assert.equal(map.type, 9);
  assert.match(map.accessory.media.url, /maps\/hagga-basin\.webp$/);
  const service = card({ scope: "service", target: "Director" }).components[0].components[0];
  assert.match(service.accessory.media.url, /dune-docker-logo\.png$/, "the logo when there is no picture");

  const failed = card({ result: "Failed" });
  assert.equal(failed.components[0].accent_color, 0xd64545);
  assert.match(discordTexts(failed).join("\n"), /## Battlegroup restart failed\n⚠️/);
});

// ---- Third review round (PR #310) ----

test("an update check sends to the webhook as configured after the check, not before", async () => {
  const { root, history } = repo();
  let clock = 1_000_000;
  let finishCheck;
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { status: 204, headers: new Headers() }; };
  const notifier = notifierFor(root, history, {
    // Only the first check is slow; later ones answer at once.
    readGameUpdate: () => finishCheck
      ? Promise.resolve({ code: 100, stdout: "Local build:  1\nRemote build: 2\n" })
      : new Promise((done) => { finishCheck = () => done({ code: 100, stdout: "Local build:  1\nRemote build: 2\n" }); }),
    fetchImpl, now: () => clock
  });
  const view = notifier.save({ webhooks: [
    { name: "Moved", type: "generic", url: "https://old.example.com/x", events: ["gameUpdate"] },
    { name: "Disabled", type: "generic", url: "https://off.example.com/x", events: ["gameUpdate"] }
  ] });
  const pending = notifier.tick();
  await new Promise((done) => setImmediate(done));
  // While the (slow) Steam check runs, one webhook is repointed and one disabled.
  notifier.save({ webhooks: [
    { id: view.webhooks[0].id, name: "Moved", type: "generic", url: "https://new.example.com/x", events: ["gameUpdate"] },
    { id: view.webhooks[1].id, name: "Disabled", type: "generic", enabled: false, events: ["gameUpdate"] }
  ] });
  finishCheck();
  await pending;
  assert.deepEqual(calls, ["https://new.example.com/x"]);
  // Recorded for the new destination: the next check does not resend.
  clock += 61 * 60_000;
  await notifier.tick();
  assert.deepEqual(calls, ["https://new.example.com/x"]);
});

test("a delivery to a URL replaced meanwhile does not count for the new URL", async () => {
  const { root, history } = repo();
  let clock = 1_000_000;
  let notifier;
  let view;
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    // The webhook is repointed while its update message is being delivered.
    if (url === "https://old.example.com/x") {
      notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Ops", type: "generic", url: "https://new.example.com/x", events: ["gameUpdate"] }] });
    }
    return { status: 204, headers: new Headers() };
  };
  notifier = notifierFor(root, history, { readGameUpdate: async () => ({ code: 100, stdout: "Local build:  1\nRemote build: 2\n" }), fetchImpl, now: () => clock });
  view = notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://old.example.com/x", events: ["gameUpdate"] }] });
  await notifier.tick();
  await notifier.tick();
  assert.deepEqual(calls, ["https://old.example.com/x", "https://new.example.com/x"]);
});

test("restart messages in flight follow settings saved mid-batch", async () => {
  const { root, history } = repo();
  let notifier;
  let view;
  const calls = [];
  let change;
  const fetchImpl = async (url, init) => {
    calls.push(`${url} ${JSON.parse(init.body).data.id}`);
    if (calls.length === 1) change();
    return { status: 204, headers: new Headers() };
  };
  notifier = notifierFor(root, history, { fetchImpl });
  view = notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://old.example.com/x", events: ["serverRestart"] }] });
  await notifier.tick();

  // Disabled during the first of three messages: the other two are not sent.
  change = () => notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Ops", type: "generic", enabled: false, events: ["serverRestart"] }] });
  for (const id of ["a", "b", "c"]) appendRestartHistory(history, restartRow(id));
  await notifier.tick();
  assert.deepEqual(calls, ["https://old.example.com/x a"]);

  // Repointed during the first message: its queue is dropped, nothing reaches either URL.
  calls.length = 0;
  notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Ops", type: "generic", enabled: true, events: ["serverRestart"] }] });
  change = () => notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Ops", type: "generic", url: "https://new.example.com/x", events: ["serverRestart"] }] });
  for (const id of ["d", "e", "f"]) appendRestartHistory(history, restartRow(id));
  await notifier.tick();
  await notifier.tick();
  assert.deepEqual(calls, ["https://old.example.com/x d"]);
});

test("a queued restart message is dropped, not redirected, when the URL or type changes", async () => {
  const { root, history } = repo();
  let clock = 1_000_000;
  let status = 503;
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { status, headers: new Headers() }; };
  const notifier = notifierFor(root, history, { fetchImpl, now: () => clock });
  const view = notifier.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://a.example.com/x", events: ["serverRestart"] }] });
  await notifier.tick();
  appendRestartHistory(history, restartRow("queued"));
  await notifier.tick();
  assert.deepEqual(calls, ["https://a.example.com/x"]);
  status = 204;
  notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Ops", type: "generic", url: "https://b.example.com/x", events: ["serverRestart"] }] });
  clock += 61_000;
  await notifier.tick();
  assert.deepEqual(calls, ["https://a.example.com/x"]);
  notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Ops", type: "discord", url: DISCORD_URL, events: ["serverRestart"] }] });
  clock += 61_000;
  await notifier.tick();
  assert.deepEqual(calls, ["https://a.example.com/x"]);
});

test("cursor and queue are saved before sending, so a stop mid-delivery loses nothing", async () => {
  const { root, history } = repo();
  const stateFile = join(root, "runtime/generated/webhook-state.json");
  let seenOnDisk;
  let hang = true;
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(JSON.parse(init.body).data.id);
    if (hang) {
      seenOnDisk = JSON.parse(readFileSync(stateFile, "utf8"));
      return new Promise(() => {}); // the Console "stops" while this request is open
    }
    return { status: 204, headers: new Headers() };
  };
  const first = notifierFor(root, history, { fetchImpl });
  const view = first.save({ webhooks: [{ name: "Ops", type: "generic", url: "https://hooks.example.com/ops", events: ["serverRestart"] }] });
  await first.tick();
  appendRestartHistory(history, restartRow("mid"));
  void first.tick();
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(seenOnDisk.restart.lastKey, "mid|" + restartRow("mid").finishedAt, "cursor saved");
  assert.deepEqual(seenOnDisk.journalQueue[view.webhooks[0].id].items.map((item) => item.row.id), ["mid"], "queued together with it");

  // A fresh Console process picks the message up from the saved queue.
  hang = false;
  calls.length = 0;
  const restarted = notifierFor(root, history, { fetchImpl });
  await restarted.tick();
  assert.deepEqual(calls, ["mid"]);
  assert.deepEqual(JSON.parse(readFileSync(stateFile, "utf8")).journalQueue, {});
});

test("generic messages carry a stable id and a sentAt set on every delivery attempt", async () => {
  const { root, history } = repo();
  let clock = Date.parse("2026-11-28T10:00:00Z");
  let status = 503;
  const bodies = [];
  const fetchImpl = async (url, init) => { bodies.push({ raw: init.body, headers: init.headers }); return { status, headers: new Headers() }; };
  const notifier = notifierFor(root, history, { fetchImpl, now: () => clock });
  const secret = randomBytes(24).toString("base64url");
  notifier.save({ webhooks: [{ name: "Signed", type: "generic", url: "https://hooks.example.com/s", events: ["serverRestart"], signingSecret: secret }] });
  await notifier.tick();
  appendRestartHistory(history, restartRow("late", { finishedAt: "2026-11-28T09:00:00Z" }));
  await notifier.tick();
  await new Promise((done) => setTimeout(done, 5));
  status = 204;
  clock += 61_000;
  await notifier.tick();
  const [first, retry] = bodies.map((entry) => ({ ...entry, body: JSON.parse(entry.raw) }));
  assert.equal(first.body.id, "serverRestart:late");
  assert.equal(retry.body.id, first.body.id, "stable across retries");
  assert.equal(retry.body.timestamp, "2026-11-28T09:00:00Z", "timestamp stays the event time");
  assert.ok(Date.parse(retry.body.sentAt) > Date.parse(first.body.sentAt), "sentAt is fresh on every attempt");
  assert.equal(retry.headers["x-dunedocker-signature"], `sha256=${createHmac("sha256", secret).update(retry.raw).digest("hex")}`, "sentAt is covered by the signature");
});

test("a Discord webhook never keeps a signing secret", () => {
  const { root, history } = repo();
  const notifier = notifierFor(root, history);
  const secret = randomBytes(24).toString("base64url");
  const view = notifier.save({ webhooks: [{ name: "Hook", type: "generic", url: "https://hooks.example.com/h", signingSecret: secret }] });
  assert.equal(view.webhooks[0].hasSigningSecret, true);
  // Switching to Discord removes the stored secret; a short one sent along is ignored, not rejected.
  const switched = notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Hook", type: "discord", url: DISCORD_URL, signingSecret: secret.slice(0, 5) }] });
  assert.equal(switched.webhooks[0].hasSigningSecret, false);
  const back = notifier.save({ webhooks: [{ id: view.webhooks[0].id, name: "Hook", type: "generic", url: "https://hooks.example.com/h" }] });
  assert.equal(back.webhooks[0].hasSigningSecret, false, "switching back needs a new secret");
});
