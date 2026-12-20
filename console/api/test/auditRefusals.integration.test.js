import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  api, auditLogPath, codeForStep, cookieFrom, currentTotpStep, enroll, getFreePort, login,
  nextTotpCode, startConsole, stopProcess, waitForHealth
} from "../test-support/consoleHarness.js";
import { startDiscordConsole, OWNER_PASSWORD } from "../test-support/discordConsole.js";

// Refused actions and logouts must leave an audit row with the signed-in
// identity (user id and tier, never a token) and the client address.

const PASSWORD = "audit-refusals-test-password";
const NEW_PASSWORD = "New-Correct-Horse-9!Battery";

// The console writes audit rows in batches (about every 200 ms), so a read straight after a request
// can miss the newest row on a loaded machine. Wait out one flush before every read.
const settleAudit = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
const rows = (tempDir) => {
  settleAudit();
  const file = auditLogPath(tempDir);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const rowsFor = (tempDir, action, pick = () => true) => rows(tempDir).filter((r) => r.action === action && pick(r));

async function plainConsole(t, env = {}) {
  const root = mkdtempSync(join(tmpdir(), "audit-refusals-"));
  const port = await getFreePort();
  const proc = startConsole(port, root, { ADMIN_PASSWORD: PASSWORD, ...env });
  t.after(async () => { await stopProcess(proc.child); rmSync(root, { recursive: true, force: true }); });
  await waitForHealth(port, 20000, proc.logs);
  return { root, port };
}

function assertNoSecrets(tempDir, ...secrets) {
  settleAudit();
  const text = readFileSync(auditLogPath(tempDir), "utf8");
  for (const secret of secrets.filter(Boolean)) assert.ok(!text.includes(secret), "audit log must not contain a credential value");
}

test("a bad password is one auth.login row with reason bad_password and the client address (not auth.login-failed)", async (t) => {
  const { root, port } = await plainConsole(t);
  const res = await login(port, { password: "wrong-password-value" });
  assert.equal(res.status, 401);
  const failed = rowsFor(root, "auth.login", (r) => r.detail?.ok === false);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].detail.reason, "bad_password");
  assert.ok(failed[0].remote, "row carries the client address");
  assert.equal(rowsFor(root, "auth.login-failed").length, 0, "one action name for a failed sign-in");
  assertNoSecrets(root, "wrong-password-value");
});

test("a sign-in blocked by the limiter writes one auth.login rate_limited row, not one per blocked request", async (t) => {
  const { root, port } = await plainConsole(t);
  let last;
  for (let i = 0; i < 12; i += 1) last = await login(port, { password: "nope" + i });
  assert.equal(last.status, 429);
  const blocked = rowsFor(root, "auth.login", (r) => r.detail?.reason === "rate_limited");
  assert.equal(blocked.length, 1, "throttled to one row per client per window");
  assert.equal(blocked[0].detail.ok, false);
  assert.ok(blocked[0].remote);
});

test("a successful sign-in row carries the principal; logout rows carry principal for password and Discord sessions", async (t) => {
  const d = await startDiscordConsole();
  t.after(() => d.stop());
  const pw = await login(Number(new URL(d.base).port), { password: OWNER_PASSWORD });
  assert.equal(pw.body.authenticated, true);
  d.discord.tier = "admin";
  const discord = await d.signIn();
  const loginRow = rowsFor(d.tempDir, "auth.login", (r) => r.detail?.ok === true)[0];
  assert.equal(loginRow.principal?.type, "session");
  assert.equal(loginRow.principal?.tier, "owner");

  const out1 = await d.post("/api/auth/logout", { cookie: `asc_session=${pw.cookie}`, csrf: pw.csrf });
  const out2 = await d.post("/api/auth/logout", discord);
  assert.equal(out1.status, 200);
  assert.equal(out2.status, 200);
  const outs = rowsFor(d.tempDir, "auth.logout");
  assert.equal(outs.length, 2);
  const passwordRow = outs.find((r) => r.principal?.tier === "owner");
  const discordRow = outs.find((r) => r.principal?.userId === d.discord.userId);
  assert.ok(passwordRow && discordRow, "the two logouts can be told apart");
  assert.equal(passwordRow.principal.userId, undefined);
  assert.equal(discordRow.principal.tier, "admin");
  assert.ok(passwordRow.remote && discordRow.remote);
  assertNoSecrets(d.tempDir, pw.cookie, pw.csrf, discord.cookie.split("=")[1], discord.csrf);
});

test("a write refused for permission (player tier) writes a request.refused row with identity", async (t) => {
  const d = await startDiscordConsole();
  t.after(() => d.stop());
  d.discord.tier = "player";
  const player = await d.signIn();
  const res = await d.post("/api/setup/write-config", player, {});
  assert.equal(res.status, 403);
  const refused = rowsFor(d.tempDir, "request.refused");
  assert.equal(refused.length, 1);
  assert.equal(refused[0].detail.reason, "forbidden");
  assert.equal(refused[0].detail.status, 403);
  assert.equal(refused[0].method, "POST");
  assert.equal(refused[0].path, "/api/setup/write-config");
  assert.equal(refused[0].principal.tier, "player");
  assert.equal(refused[0].principal.userId, d.discord.userId);
  assert.ok(refused[0].remote);
});

test("a write refused for a bad CSRF token or no session is audited (identity only where there is one)", async (t) => {
  const { root, port } = await plainConsole(t);
  const owner = await login(port, { password: PASSWORD });
  const badCsrf = await api(port, "/api/setup/write-config", { cookie: owner.cookie, csrf: "wrong", body: {} });
  assert.equal(badCsrf.status, 403);
  const noSession = await api(port, "/api/setup/write-config", { body: {} });
  assert.equal(noSession.status, 401);
  const refused = rowsFor(root, "request.refused");
  const csrfRow = refused.find((r) => r.detail.reason === "csrf");
  const sessionRow = refused.find((r) => r.detail.reason === "no_session");
  assert.ok(csrfRow, "csrf refusal audited");
  assert.equal(csrfRow.principal?.tier, "owner");
  assert.ok(sessionRow, `unauthenticated write audited: ${JSON.stringify(refused)}`);
  assert.equal(sessionRow.principal, null);
  assert.ok(sessionRow.remote);
  assertNoSecrets(root, owner.cookie, owner.csrf);
});

test("a write blocked by the admin-change limiter (429) is audited with the signed-in identity", async (t) => {
  const { root, port } = await plainConsole(t);
  const owner = await login(port, { password: PASSWORD });
  let last;
  for (let i = 0; i < 24; i += 1) {
    last = await api(port, "/api/server/restart-history", { method: "DELETE", cookie: owner.cookie, csrf: owner.csrf, body: {} });
  }
  assert.equal(last.status, 429);
  const limited = rowsFor(root, "request.refused", (r) => r.detail.reason === "rate_limited");
  assert.equal(limited.length, 1, "one row per window, not one per blocked request");
  assert.equal(limited[0].principal.tier, "owner");
});

async function enrollmentFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "audit-refusals-2fa-"));
  const port = await getFreePort();
  const proc = startConsole(port, root, { CONSOLE_TOTP_ENABLED: "1", ADMIN_PASSWORD: PASSWORD });
  t.after(async () => { await stopProcess(proc.child); rmSync(root, { recursive: true, force: true }); });
  await waitForHealth(port, 20000, proc.logs);
  const parent = await login(port, { password: PASSWORD });
  const enable = await api(port, "/api/auth/2fa/enable", { cookie: parent.cookie, csrf: parent.csrf, body: { currentPassword: PASSWORD } });
  const body = await enable.json();
  return { root, port, enrollment: { cookie: cookieFrom(enable), csrf: body.csrfToken } };
}

test("a wrong code at two-factor enrolment is audited with identity and address, and the limiter block is audited too", async (t) => {
  const { root, port, enrollment } = await enrollmentFixture(t);
  await api(port, "/api/auth/2fa/setup", enrollment);
  let last;
  for (let i = 0; i < 10; i += 1) last = await api(port, "/api/auth/2fa/confirm", { ...enrollment, body: { code: "000000" } });
  assert.equal(last.status, 429);
  const bad = rowsFor(root, "auth.2fa.confirm", (r) => r.detail?.reason === "invalid_code");
  assert.ok(bad.length >= 1);
  assert.equal(bad[0].principal?.type, "session", "enrolment rows carry the session principal");
  assert.ok(bad[0].remote);
  const limited = rowsFor(root, "auth.2fa.confirm", (r) => r.detail?.reason === "rate_limited");
  assert.equal(limited.length, 1);
  assert.equal(limited[0].principal?.type, "session");
});

test("a wrong authenticator code at a password change is audited with identity and address", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "audit-refusals-pwchange-"));
  const port = await getFreePort();
  const proc = startConsole(port, root, { CONSOLE_TOTP_ENABLED: "1" });
  t.after(async () => { await stopProcess(proc.child); rmSync(root, { recursive: true, force: true }); });
  await waitForHealth(port, 20000, proc.logs);
  const { password, secret, step } = await enroll(port, root, { assert });
  const next = await nextTotpCode(secret, step);
  const session = await login(port, { password, totpCode: next.code });
  assert.equal(session.body.authenticated, true);
  const res = await api(port, "/api/settings/admin-password", {
    cookie: session.cookie, csrf: session.csrf,
    body: { currentPassword: password, newPassword: NEW_PASSWORD, totpCode: "000000" }
  });
  assert.equal(res.status, 400);
  const refusal = rowsFor(root, "settings.change-admin-password", (r) => r.detail?.ok === false)[0];
  assert.ok(refusal);
  assert.equal(refusal.principal?.tier, "owner");
  assert.ok(refusal.remote);
  assertNoSecrets(root, "000000", NEW_PASSWORD);
});

test("every audit row names its client address and no row type leaks a code or secret field", async (t) => {
  const { root, port } = await plainConsole(t);
  await login(port, { password: "bad" });
  const owner = await login(port, { password: PASSWORD });
  await api(port, "/api/auth/logout", { cookie: owner.cookie, csrf: owner.csrf });
  // Rows the console writes about itself (start-up, periodic summaries) are not requests and have no caller.
  const all = rows(root).filter((row) => !String(row.path || "").startsWith("/internal/"));
  assert.ok(all.length >= 3);
  for (const row of all) {
    assert.ok(row.remote, `${row.action} row has a client address`);
    const text = JSON.stringify(row.detail || {});
    assert.ok(!/"(code|totpCode|password|currentPassword|token|secret)"/i.test(text), `${row.action} detail has no code or secret field`);
  }
});

test("behind a trusted proxy the row carries the forwarded client address next to the proxy address", async (t) => {
  const { root, port } = await plainConsole(t, { CONSOLE_TRUSTED_PROXY_IPS: "127.0.0.1" });
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" },
    body: JSON.stringify({ password: "wrong" })
  });
  assert.equal(res.status, 401);
  const row = rowsFor(root, "auth.login", (r) => r.detail?.ok === false)[0];
  assert.equal(row.client, "198.51.100.7");
  assert.ok(row.remote);
});

// #1821 review: a refusal row used to store the raw request URL, query string included
// (attacker-controlled, up to 16 KB). Like every other row it stores the path only.
test("a refused write stores the path without the query string", async (t) => {
  const { root, port } = await plainConsole(t);
  const query = "x=" + "A".repeat(4000) + "&token=should-not-be-stored";
  const res = await api(port, `/api/setup/write-config?${query}`, { body: {} });
  assert.equal(res.status, 401);
  const owner = await login(port, { password: PASSWORD });
  const badCsrf = await api(port, `/api/setup/write-config?${query}`, { cookie: owner.cookie, csrf: "wrong", body: {} });
  assert.equal(badCsrf.status, 403);
  const refused = rowsFor(root, "request.refused");
  assert.ok(refused.length >= 2, JSON.stringify(refused));
  for (const row of refused) {
    assert.equal(row.path, "/api/setup/write-config", "path only");
    assert.ok(!JSON.stringify(row).includes("should-not-be-stored"), "no query value in the row");
  }
  const text = readFileSync(auditLogPath(root), "utf8");
  assert.ok(!text.includes("AAAAAAAAAA"), "the 4000-character query is not in the audit file");
});

// After merging with the known-browser limiter: a blocked known browser is its own bucket, so its
// 429 is audited on its own, not held back because the shared address bucket was noted first.
test("a blocked known browser and a blocked address each leave their own rate_limited row", async (t) => {
  const { root, port } = await plainConsole(t);
  const signIn = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(signIn.status, 200);
  const device = `asc_device=${cookieFrom(signIn, "asc_device")}`;
  const attempt = (password, cookie = "") => fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ password }) });
  let last;
  for (let i = 0; i < 10; i += 1) last = await attempt(`stranger-${i}`);
  assert.equal(last.status, 429, "the address is blocked");
  for (let i = 0; i < 10; i += 1) last = await attempt(`device-${i}`, device);
  assert.equal(last.status, 429, "the known browser is blocked on its own");
  const blocked = rowsFor(root, "auth.login", (r) => r.detail?.reason === "rate_limited");
  assert.equal(blocked.length, 2, "one row for the address bucket and one for the device bucket");
});
