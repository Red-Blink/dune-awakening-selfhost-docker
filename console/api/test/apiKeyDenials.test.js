import test from "node:test";
import assert from "node:assert/strict";
import {
  SCOPE_REFUSAL_MESSAGE,
  UNKNOWN_ROUTE_MESSAGE,
  createApiKeyDenialRecorder,
  processInstance
} from "../src/apiKeyDenials.js";

const INSTANCE = { host: "console-a", pid: 4242, startedAt: "2026-12-10T00:00:00.000Z", version: "v1.4.77" };

function harness({ changedOnDisk = false, windowMs = 60_000, auditUnavailable = false } = {}) {
  let clock = Date.parse("2026-12-10T08:00:00.000Z");
  const rows = [];
  const lines = [];
  const denials = [];
  const responses = [];
  const apiKeys = {
    recordDenial: (id, action) => denials.push({ id, action }),
    changedOnDisk: () => changedOnDisk
  };
  const recorder = createApiKeyDenialRecorder({
    audit: (config, req, action, detail) => {
      if (auditUnavailable) throw new Error("Audit log unavailable");
      rows.push({ action, detail, req });
    },
    config: { version: "v1.4.77" },
    apiKeys,
    log: (line) => lines.push(line),
    now: () => clock,
    windowMs,
    instance: INSTANCE
  });
  const json = (res, status, body) => responses.push({ status, body });
  return {
    recorder, rows, lines, denials, responses, json,
    advance: (ms) => { clock += ms; }
  };
}

const levelKey = { id: "a1b2c3d4", name: "Exporter", scopes: { bases: "write" }, rateLimitPerMinute: 60 };
const listKey = { id: "e5f6a7b8", name: "Lister", scopes: { bases: ["bases:read"] }, rateLimitPerMinute: 2 };
const exportReq = { method: "GET", url: "/api/bases/8705/export-backup?x=1" };

test("a scope refusal answers 403 naming the missing action", () => {
  const h = harness();
  h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:export-backup");
  assert.deepEqual(h.responses, [{
    status: 403,
    body: { error: SCOPE_REFUSAL_MESSAGE, code: "api_key_scope", action: "bases:export-backup" }
  }]);
});

test("the audit row records the grant the key held at the time", () => {
  const h = harness();
  h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:export-backup");
  h.recorder.refuse(exportReq, {}, h.json, listKey, "bases:export-backup");
  assert.equal(h.rows.length, 2);
  assert.equal(h.rows[0].action, "auth.api-key-denied");
  assert.deepEqual(h.rows[0].detail, {
    keyId: "a1b2c3d4", action: "bases:export-backup",
    granted: "write", suppressed: 0, instance: INSTANCE
  });
  assert.deepEqual(h.rows[1].detail.granted, ["bases:read"]);
  // A copy: the row must not alias the live key's scope array.
  assert.notEqual(h.rows[1].detail.granted, listKey.scopes.bases);
});

test("a namespace the key does not hold is recorded as null", () => {
  const h = harness();
  h.recorder.refuse({ method: "GET", url: "/api/players" }, {}, h.json, listKey, "players:read");
  assert.equal(h.rows[0].detail.granted, null);
});

test("repeats are throttled per key and action, and the next row counts them", () => {
  const h = harness();
  for (let i = 0; i < 4; i++) h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:export-backup");
  assert.equal(h.rows.length, 1, "repeats inside the window wrote rows");
  assert.equal(h.responses.length, 4, "every request still gets its 403");

  h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:import-backup");
  h.recorder.refuse(exportReq, {}, h.json, listKey, "bases:export-backup");
  assert.equal(h.rows.length, 3, "another action, or another key, has its own throttle");

  h.advance(60_000);
  h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:export-backup");
  assert.equal(h.rows.length, 4);
  assert.equal(h.rows[3].detail.suppressed, 3);

  h.advance(60_000);
  h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:export-backup");
  assert.equal(h.rows[4].detail.suppressed, 0, "a reported count is not reported twice");
});

test("every refusal updates the Settings denial, throttled or not", () => {
  const h = harness();
  for (let i = 0; i < 3; i++) h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:export-backup");
  assert.deepEqual(h.denials, Array(3).fill({ id: "a1b2c3d4", action: "bases:export-backup" }));
});

test("diagnostics identify the key and action and omit the raw request target", () => {
  const h = harness();
  h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:export-backup");
  assert.deepEqual(h.lines, ["API key request refused. See the admin audit log for details."]);
  assert.equal(h.rows[0].req.url, undefined);
  assert.equal(h.rows[0].req.method, "GET");
  assert.deepEqual(h.rows[0].req.authSession, { apiKeyId: "a1b2c3d4" });
});

test("an unavailable audit log preserves the scope response", () => {
  const h = harness({ auditUnavailable: true });
  h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:export-backup");
  assert.equal(h.responses[0].status, 403);
  assert.match(h.lines[0], /Could not write API key diagnostics/);
});

test("scope and rate-limit diagnostics omit free-form labels, credential fields and raw requests", () => {
  const h = harness();
  const key = { ...levelKey, name: "private-key-label\nsecond-line", hash: "private-key-hash" };
  const req = { ...exportReq, authApiKey: key, headers: { authorization: "private-request-credential" } };
  h.recorder.refuse(req, {}, h.json, key, "bases:export-backup");
  h.recorder.rateLimited(req, key, { ceiling: "key" });
  assert.equal(h.lines.length, 2);
  assert.equal(h.rows.length, 2);
  const diagnostics = JSON.stringify({ lines: h.lines, rows: h.rows });
  for (const value of [key.name, "private-key-label", key.hash, req.headers.authorization, req.url]) {
    assert.equal(diagnostics.includes(value), false);
  }
  assert.equal(h.lines.some((line) => line.includes(key.id)), false);
  assert.deepEqual(h.rows.map((row) => row.detail.keyId), [key.id, key.id]);
});

test("a key file changed on disk is flagged on the row and the line", () => {
  const h = harness({ changedOnDisk: true });
  h.recorder.refuse(exportReq, {}, h.json, levelKey, "bases:export-backup");
  assert.equal(h.rows[0].detail.storeChangedOnDisk, true);
  assert.match(h.lines[0], /changed on disk\. Restart the Console to load it\.$/);

  const clean = harness();
  clean.recorder.refuse(exportReq, {}, clean.json, levelKey, "bases:export-backup");
  assert.equal("storeChangedOnDisk" in clean.rows[0].detail, false);
});

test("an unknown route gets its own body and no Settings denial", () => {
  const h = harness();
  const req = { method: "POST", url: "/api/does-not-exist?a=b" };
  h.recorder.refuse(req, {}, h.json, levelKey, null);
  h.recorder.refuse(req, {}, h.json, levelKey, null);
  assert.deepEqual(h.responses[0], { status: 403, body: { error: UNKNOWN_ROUTE_MESSAGE, code: "api_key_unknown_route" } });
  assert.deepEqual(h.denials, []);
  assert.equal(h.rows.length, 1, "unknown-route repeats are throttled too");
  assert.deepEqual(h.rows[0].detail, {
    keyId: "a1b2c3d4", action: null, reason: "unknown_route", suppressed: 0, instance: INSTANCE
  });
  assert.deepEqual(h.lines, ["API key request refused. See the admin audit log for details."]);

  h.recorder.refuse({ method: "GET", url: "/api/also-missing" }, {}, h.json, levelKey, null);
  assert.equal(h.rows.length, 1, "unknown routes share one throttle per key");
});

test("a rate-limited key writes one throttled row with the ceiling", () => {
  const h = harness();
  const req = { method: "GET", url: "/api/players?page=2" };
  for (let i = 0; i < 3; i++) h.recorder.rateLimited(req, listKey, { allowed: false, ceiling: "key", retryAfterSeconds: 30 });
  assert.equal(h.rows.length, 1);
  assert.equal(h.rows[0].action, "auth.api-key-rate-limited");
  assert.deepEqual(h.rows[0].detail, {
    keyId: "e5f6a7b8", limitPerMinute: 2, ceiling: "key", suppressed: 0, instance: INSTANCE
  });
  assert.deepEqual(h.lines, ["An API key rate limit was reached. See the admin audit log for details."]);
  assert.deepEqual(h.responses, [], "the caller writes the 429, not the recorder");

  h.advance(60_000);
  h.recorder.rateLimited(req, listKey, { allowed: false, ceiling: "global" });
  assert.equal(h.rows[1].detail.suppressed, 2);
  assert.match(h.lines[1], /The shared API key rate limit was reached/);
});

test("a rate limit without a ceiling omits the field", () => {
  const h = harness();
  h.recorder.rateLimited({ method: "GET", url: "/api/x" }, listKey, { allowed: false });
  assert.equal("ceiling" in h.rows[0].detail, false);
});

test("the throttle evicts old keys when it reaches capacity", () => {
  const h = harness();
  for (let i = 0; i < 1001; i++) {
    h.recorder.refuse(exportReq, {}, h.json, { ...levelKey, id: `k${i}` }, "bases:export-backup");
  }
  h.recorder.refuse(exportReq, {}, h.json, { ...levelKey, id: "k0" }, "bases:export-backup");
  h.recorder.refuse(exportReq, {}, h.json, { ...levelKey, id: "k1000" }, "bases:export-backup");
  assert.equal(h.rows.at(-1).detail.suppressed, 0);
  assert.equal(h.rows.length, 1002);
});

test("processInstance identifies this process", () => {
  const instance = processInstance({ version: "v9.9.9" }, Date.parse("2026-12-10T01:02:03.000Z"));
  assert.equal(instance.pid, process.pid);
  assert.equal(instance.version, "v9.9.9");
  assert.equal(instance.startedAt, "2026-12-10T01:02:03.000Z");
  assert.equal(typeof instance.host, "string");
});
