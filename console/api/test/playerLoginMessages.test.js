import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actionForRoute } from "../src/actions.js";
import { createApiKeyStore } from "../src/apiKeys.js";
import { scopeAllowsAction } from "../src/apiKeyScopes.js";
import { evaluate } from "../src/policy.js";
import { createPlayerLoginMessages } from "../src/services/playerLoginMessages.js";

const TARGET = { actor_id: "42", character_name: "Fixture Player", funcom_id: "Fixture#1001", fls_id: "123456789ABCDEF0", online_status: "Offline" };
const SENT_BY = { funcomId: "Server#0001", hexFlsId: "A5C0DE5E12A00001", displayName: "Server" };
const TARGET_QUEUE = `${TARGET.fls_id}_queue`;
const time = (hourMinuteSecond) => new Date(`2026-12-09T${hourMinuteSecond}Z`);
const online = (at, extra = {}) => ({ ...TARGET, online_status: "Online", login_session: time(at).toISOString(), ...extra });

function fixture(t) {
  const generatedDir = mkdtempSync(join(tmpdir(), "dune-login-messages-test-"));
  t.after(() => rmSync(generatedDir, { recursive: true, force: true }));
  const calls = [];
  const controls = { rows: [], ready: new Set(), target: TARGET, otherTargets: [], send: async (fields) => { calls.push(fields); } };
  const start = () => createPlayerLoginMessages({ generatedDir }, {
    resolveRecipients: async (ids) => [controls.target, ...controls.otherTargets].filter((row) => ids.includes(row.actor_id)),
    loadOnlinePlayers: async () => controls.rows,
    resolveSender: async () => SENT_BY,
    listReadyQueues: async () => controls.ready,
    publish: async (_config, fields) => controls.send(fields)
  });
  return { start, controls, calls, file: join(generatedDir, "player-login-messages.json") };
}

async function queueOne(service, message, now) {
  const [entry] = await service.queue({ playerIds: ["42"], message }, now);
  return entry;
}

test("an offline player's message survives restart and waits for their mature chat session", async (t) => {
  const { start, controls, calls, file } = fixture(t);
  const existing = start();
  const queued = await queueOne(existing, " New .ini files\nAsk me for help. ", time("10:00:00"));
  const repeated = await queueOne(existing, "New .ini files Ask me for help.", time("10:00:01"));
  assert.equal(repeated.id, queued.id);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(queued.recipientId, undefined);
  assert.equal(queued.message, "New .ini files Ask me for help.");
  const restarted = start();
  controls.ready = new Set([TARGET_QUEUE]);
  controls.rows = [online("09:59:19")];
  await restarted.tick(time("10:00:03"));
  controls.rows = [online("10:01:00")];
  await restarted.tick(time("10:01:15"));
  assert.equal(calls.length, 0, "old or still-loading login is ineligible");
  controls.ready.clear();
  await restarted.tick(time("10:01:35"));
  assert.equal(restarted.list()[0].status, "pending");
  controls.ready.add(TARGET_QUEUE);
  // A different player displaying the same name must never receive this message.
  controls.rows = [online("10:01:00", { fls_id: "FEDCBA9876543210" })];
  await restarted.tick(time("10:01:45"));
  assert.equal(calls.length, 0);
  controls.rows = [online("10:01:00", { character_name: "Renamed Player" })];
  await restarted.tick(time("10:01:55"));
  await start().tick(time("10:02:05"));
  assert.deepEqual(calls, [{
    message: "New .ini files Ask me for help.", senderFuncomId: SENT_BY.funcomId, senderHexFlsId: SENT_BY.hexFlsId,
    senderDisplayName: "Server", recipientFuncomId: TARGET.funcom_id, recipientCharacterName: "Renamed Player", recipientQueue: TARGET_QUEUE
  }]);
  assert.deepEqual(restarted.list().map(({ status, message }) => [status, message]), [["sent", ""]]);
  assert.doesNotMatch(readFileSync(file, "utf8"), /Ask me for help|123456789ABCDEF0/i);
});

test("an already online target waits for a distinct login across map travel", async (t) => {
  const { start, controls, calls } = fixture(t);
  const service = start();
  controls.target = online("09:50:00");
  controls.rows = [controls.target];
  controls.ready.add(TARGET_QUEUE);
  await queueOne(service, "For your next session", time("10:00:00"));
  await service.tick(time("10:00:10"));
  controls.rows = [];
  await service.tick(time("10:00:20"));
  controls.rows = [online("10:00:25", { partition_id: 44 })];
  await service.tick(time("10:00:55"));
  assert.equal(calls.length, 0);
  controls.rows = [];
  await service.tick(time("10:02:00"));
  controls.rows = [online("10:08:00")];
  await start().tick(time("10:08:35"));
  assert.equal(calls.length, 1);
});

test("cancellation and interrupted publish remain consistent with later queue edits", async (t) => {
  const { start, controls, calls, file } = fixture(t);
  const service = start();
  const cancelled = await queueOne(service, "Cancel me", time("10:00:00"));
  service.cancel(cancelled.id, time("10:00:05"));
  const inFlight = await queueOne(service, "Published with uncertain outcome", time("10:00:10"));
  let resolvePublish;
  controls.send = (fields) => {
    calls.push(fields);
    return new Promise((resolve) => { resolvePublish = resolve; });
  };
  controls.ready.add(TARGET_QUEUE);
  controls.rows = [online("10:01:00")];
  const tick = service.tick(time("10:01:35"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.list().find((entry) => entry.id === inFlight.id).status, "sending");
  assert.throws(() => service.cancel(inFlight.id), /Only a pending message/);
  await service.tick(time("10:01:36"));
  assert.equal(calls.length, 1);
  const later = await queueOne(service, "Another message", time("10:02:00"));
  const beforePublishResult = readFileSync(file, "utf8");
  resolvePublish();
  await tick;
  assert.equal(service.list().find((entry) => entry.id === later.id).status, "pending");

  writeFileSync(file, beforePublishResult);
  const restarted = start();
  await restarted.tick(time("10:02:30"));
  const interrupted = restarted.list().find((entry) => entry.id === inFlight.id);
  assert.equal(interrupted.status, "failed");
  assert.match(interrupted.error, /restarted during delivery/);
  assert.equal(calls.length, 1);
  assert.equal(restarted.list().find((entry) => entry.id === cancelled.id).status, "cancelled");
});

test("malformed input and unavailable chat identities are rejected without writing", async (t) => {
  const { start, controls } = fixture(t);
  const service = start();
  await assert.rejects(service.queue({ playerIds: ["x"], message: "Hello" }), { statusCode: 400 });
  await assert.rejects(service.queue({ playerIds: ["9223372036854775808"], message: "Hello" }), { statusCode: 400 });
  await assert.rejects(queueOne(service, { arbitrary: "input" }), { statusCode: 400 });
  await assert.rejects(queueOne(service, "A".repeat(501)), { statusCode: 400 });
  await assert.rejects(service.queue({ playerIds: ["43"], message: "Hello" }), { statusCode: 404 });
  controls.target = { ...TARGET, fls_id: "" };
  await assert.rejects(queueOne(service, "Hello"), { statusCode: 409 });
  assert.deepEqual(service.list(), []);
});

test("queues a private message per selected player atomically and deduplicates a retried batch", async (t) => {
  const { start, controls, calls } = fixture(t);
  const service = start();
  const second = { ...TARGET, actor_id: "43", character_name: "Other Player", funcom_id: "Other#1002", fls_id: "ABCDEF1234567890" };
  controls.otherTargets = [second];
  await assert.rejects(service.queue({ playerIds: ["42", "99"], message: "Hello" }), { statusCode: 404 });
  assert.deepEqual(service.list(), []);
  const queued = await service.queue({ playerIds: ["42", 43, "42"], message: "Hello" }, time("10:00:00"));
  assert.deepEqual(queued.map(({ recipientName }) => recipientName), ["Fixture Player", "Other Player"]);
  const repeated = await service.queue({ playerIds: ["42", "43"], message: "Hello" }, time("10:00:01"));
  assert.deepEqual(repeated.map(({ id }) => id), queued.map(({ id }) => id));
  controls.rows = [online("10:01:00")];
  controls.ready.add(TARGET_QUEUE);
  await service.tick(time("10:01:40"));
  assert.equal(calls[0].recipientQueue, TARGET_QUEUE);
  assert.equal(service.list().find(({ id }) => id === queued[1].id).status, "pending");
  controls.rows = [online("10:02:00", { ...second, online_status: "Online" })];
  controls.ready.add(`${second.fls_id}_queue`);
  await service.tick(time("10:02:40"));
  assert.deepEqual(calls.map(({ recipientQueue }) => recipientQueue), [TARGET_QUEUE, `${second.fls_id}_queue`]);
});

test("a failed publish records a safe terminal result without retrying the same whisper", async (t) => {
  const { start, controls, file } = fixture(t);
  const service = start();
  let attempts = 0;
  controls.send = async () => { attempts++; throw new Error("Private payload in transport error"); };
  controls.ready.add(TARGET_QUEUE);
  controls.rows = [online("10:01:00")];
  await queueOne(service, "Private payload", time("10:00:00"));
  await service.tick(time("10:01:40"));
  await service.tick(time("10:01:50"));
  assert.equal(service.list()[0].status, "failed");
  assert.equal(service.list()[0].error, "The game chat service did not confirm the send.");
  assert.equal(attempts, 1);
  assert.doesNotMatch(readFileSync(file, "utf8"), /Private payload/);
});

test("the queue routes are restricted to administrative roles by default", () => {
  for (const method of ["GET", "POST"]) {
    const action = actionForRoute("/api/admin/player-login-messages", method);
    assert.equal(action, `admin:player-login-messages:${method === "GET" ? "read" : "write"}`);
    for (const tier of ["owner", "admin"]) assert.equal(evaluate({ tier }, action), true);
    for (const tier of ["moderator", "player", "observer"]) assert.equal(evaluate({ tier }, action), false);
    assert.equal(scopeAllowsAction("admin", "write", action), false);
    assert.equal(scopeAllowsAction("admin", [action], action), true);
  }
});

test("a write-only API key can cancel a queued message without reading the other private messages", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "dune-login-messages-http-"));
  const generatedDir = join(root, "runtime", "generated");
  mkdirSync(generatedDir, { recursive: true });
  const messages = ["target", "private"].map((id) => ({
    id, recipientId: TARGET.fls_id.toLowerCase(), recipientName: TARGET.character_name,
    message: `Message ${id}`, createdAt: time("10:00:00").toISOString(), status: "pending"
  }));
  writeFileSync(join(generatedDir, "player-login-messages.json"), JSON.stringify({ version: 1, messages }), { mode: 0o600 });
  const store = createApiKeyStore({ file: join(root, "runtime", "secrets", "api-keys.json") });
  const { secret: writer } = await store.create({ name: "Fixture Writer", scopes: { admin: ["admin:player-login-messages:write"] } });
  const { secret: reader } = await store.create({ name: "Fixture Reader", scopes: { admin: ["admin:player-login-messages:read"] } });
  const port = 43_000 + process.pid % 5_000;
  const base = `http://127.0.0.1:${port}`;
  const endpoint = `${base}/api/admin/player-login-messages`;
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: new URL("..", import.meta.url), stdio: "ignore",
    env: { ...process.env, NODE_ENV: "test", DUNE_DOCKER_DIR: root, ADMIN_MOCK_MODE: "1",
      ADMIN_AUTH_DISABLED: "0", ADMIN_PASSWORD: "Fixture Console Password 42", ADMIN_BIND_HOST: "127.0.0.1",
      ADMIN_BIND_PORT: String(port), ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "",
      ADMIN_DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:1/fixture" }
  });
  const exited = once(child, "exit");
  try {
    let ready = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      ready = await fetch(`${base}/api/health`).then((response) => response.ok).catch(() => false);
      if (ready || child.exitCode !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(ready, true);
    const authorization = { authorization: `Bearer ${writer}` };
    assert.equal((await fetch(endpoint)).status, 401);
    assert.equal((await fetch(endpoint, { headers: authorization })).status, 403);
    const cancelled = await fetch(endpoint, { method: "POST", headers: { ...authorization, "content-type": "application/json" },
      body: JSON.stringify({ action: "cancel", id: "target" }) });
    assert.equal(cancelled.status, 200);
    const publicQueue = await cancelled.json();
    assert.deepEqual(publicQueue.messages.map(({ id, status }) => [id, status]), [["target", "cancelled"]]);
    const readBack = await fetch(endpoint, { headers: { authorization: `Bearer ${reader}` } });
    assert.equal(readBack.status, 200);
    assert.equal((await readBack.json()).messages.find((entry) => entry.id === "private").message, "Message private");
  } finally {
    child.kill("SIGTERM");
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});
