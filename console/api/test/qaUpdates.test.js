import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createQaUpdates, readQaChannel } from "../src/services/qaUpdates.js";
import { createAuth } from "../src/auth.js";
import { SYNTHETIC_DISCORD_ID } from "../test-support/syntheticIds.js";

const SHA = "a".repeat(40);

test("QA authorization stays pending until the broker approves the Discord role", async () => {
  const root = mkdtempSync(join(tmpdir(), "dune-qa-"));
  let approved = false;
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/device")) return response({ requestId: "request_1234567890123456", token: "t".repeat(48), authorizeUrl: "https://dunedocker.app/api/v1/qa/authorize?request=test" });
    if (String(url).endsWith("/session")) return response(approved
      ? { status: "authorized", expiresAt: "2099-01-01T00:00:00Z", user: { id: SYNTHETIC_DISCORD_ID, username: "Tester", role: "Core Contributor" } }
      : { status: "pending" });
    if (String(url).endsWith("/build")) return response({ sha: SHA, ready: true, status: "Checks Passed", commitsAheadOfRelease: 2, commitUrl: `https://github.com/example/repo/commit/${SHA}` });
    throw new Error(`Unexpected URL: ${url}`);
  };
  const qa = createQaUpdates({ repoRoot: root }, { fetchImpl, brokerUrl: "https://dunedocker.app/api/v1/qa" });
  const started = await qa.start("console-session");
  assert.equal(started.status, "pending");
  assert.equal((await qa.status("console-session", { refresh: true })).authenticated, false);
  approved = true;
  const status = await qa.status("console-session", { refresh: true });
  assert.equal(status.authenticated, true);
  assert.equal(status.user.username, "Tester");
  assert.equal(status.user.role, "Core Contributor");
  const build = await qa.build("console-session");
  assert.equal(build.sha, SHA);
  assert.equal(build.updateAvailable, true);
});

test("QA channel state is read from the persistent generated marker", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-qa-state-"));
  mkdirSync(join(root, "runtime", "generated"), { recursive: true });
  writeFileSync(join(root, "runtime", "generated", "qa-update-channel.env"), `channel=qa\ncommit_sha=${SHA}\ninstalled_at=2026-08-24T10:00:00Z\n`);
  assert.deepEqual(readQaChannel(root), { channel: "qa", label: "QA Pre-Release", commitSha: SHA, shortSha: "aaaaaaaa", installedAt: "2026-08-24T10:00:00.000Z" });
});

test("a public release does not offer QA when main has no unreleased commits", async () => {
  const root = mkdtempSync(join(tmpdir(), "dune-qa-current-"));
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/device")) return response({ requestId: "request_1234567890123456", token: "u".repeat(48), authorizeUrl: "https://dunedocker.app/authorize" });
    if (String(url).endsWith("/session")) return response({ status: "authorized", expiresAt: "2099-01-01T00:00:00Z", user: { id: "1", username: "Tester" } });
    return response({ sha: SHA, ready: true, status: "Checks Passed", commitsAheadOfRelease: 0, commitUrl: `https://github.com/example/repo/commit/${SHA}` });
  };
  const qa = createQaUpdates({ repoRoot: root }, { fetchImpl, brokerUrl: "https://dunedocker.app/api/v1/qa" });
  await qa.start("console-session");
  assert.equal((await qa.build("console-session")).updateAvailable, false);
});

test("an approved QA login survives a Console restart and stays bound to its original login", async (t) => {
  const { auth, restart, session, config, token, setBrokerStatus, checks } = qaRestartFixture(t);
  const qa = restart(auth);
  await qa.start(session.id);
  assert.equal((await restart().status(session.id)).status, "signed_out");
  assert.equal((await qa.status(session.id)).authenticated, true);
  const saved = readFileSync(config.sessionStoreFile, "utf8");
  assert.equal(saved.includes(token), false);
  assert.equal(statSync(config.sessionStoreFile).mode & 0o777, 0o600);

  const freshAuth = createAuth(config);
  const restarted = restart(freshAuth);
  const another = freshAuth.makeSession();
  assert.equal((await restarted.status(another.id)).status, "signed_out");
  const previousChecks = checks();
  assert.equal((await restarted.status(session.id)).user.username, "Tester");
  assert.equal(checks(), previousChecks + 1);

  setBrokerStatus(503);
  await assert.rejects(restart().status(session.id), { statusCode: 503 });
  setBrokerStatus(200);
  assert.equal((await restart().status(session.id)).authenticated, true);

  await restarted.logout(session.id);
  assert.equal((await restart().status(session.id)).status, "signed_out");
});

test("restored QA grants expire and broker denial removes them", async (t) => {
  const { auth, restart, session, setBrokerStatus, advanceTime } = qaRestartFixture(t);
  const qa = restart(auth);
  await qa.start(session.id);
  assert.equal((await qa.status(session.id)).authenticated, true);
  setBrokerStatus(403);
  assert.equal((await restart().status(session.id)).status, "denied");
  setBrokerStatus(200);
  assert.equal((await restart().status(session.id)).status, "signed_out");

  const fresh = restart();
  await fresh.start(session.id);
  assert.equal((await fresh.status(session.id)).authenticated, true);
  advanceTime(60 * 60 * 1000);
  assert.equal((await restart().status(session.id)).status, "signed_out");
});

function qaRestartFixture(t) {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-qa-restart-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  let currentTime = Date.UTC(2026, 11, 1);
  const expiresAt = new Date(currentTime + 60 * 60 * 1000).toISOString();
  const now = () => currentTime;
  const token = "k".repeat(48);
  let brokerStatus = 200;
  let brokerChecks = 0;
  const config = { repoRoot, sessionStoreFile: join(repoRoot, "sessions.json"), sessionSecret: "test-secret", adminPassword: "test-password", now };
  const auth = createAuth(config);
  const session = auth.makeSession();
  const fetchImpl = async (url, options) => {
    if (url.endsWith("/device")) return response({ requestId: "request_1234567890123456", token, authorizeUrl: "https://dunedocker.app/authorize" });
    assert.equal(options.headers.authorization, `Bearer ${token}`);
    if (url.endsWith("/logout")) return response({ ok: true });
    assert.ok(url.endsWith("/session"));
    brokerChecks++;
    return brokerStatus === 200
      ? response({ status: "authorized", expiresAt, user: { username: "Tester" } })
      : response({ reason: "Broker rejected the request." }, brokerStatus);
  };
  const restart = (sessionAuth = createAuth(config)) => createQaUpdates(config, { auth: sessionAuth, fetchImpl, now });
  return { auth, restart, session, config, token, checks: () => brokerChecks, setBrokerStatus: (value) => { brokerStatus = value; }, advanceTime: (elapsed) => { currentTime += elapsed; } };
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}
