import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api, auditLogPath, getFreePort, login, startConsole, stopProcess, waitForHealth } from "../test-support/consoleHarness.js";
import { OWNER_PASSWORD, startDiscordConsole } from "../test-support/discordConsole.js";

// #1787 through a real console: a restart, a host-side security change followed by a
// restart, and a security change made from a session all end the other sessions.

const PASSWORD = "generation-integration-password";
const auditRows = (dir) => (existsSync(auditLogPath(dir)) ? readFileSync(auditLogPath(dir), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const isSignedIn = async (port, cookie) => (await (await api(port, "/api/auth/state", { method: "GET", cookie })).json()).authenticated === true;

async function restartWith(t, firstEnv, secondEnv, { beforeRestart } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "security-generation-"));
  const port = await getFreePort();
  let proc = startConsole(port, dir, { ADMIN_PASSWORD: PASSWORD, ...firstEnv });
  t.after(async () => { await stopProcess(proc.child); rmSync(dir, { recursive: true, force: true }); });
  await waitForHealth(port, 20000, proc.logs);
  const session = await login(port, { password: PASSWORD });
  assert.equal(await isSignedIn(port, session.cookie), true, "signed in before the restart");
  await stopProcess(proc.child);
  beforeRestart?.(dir);
  proc = startConsole(port, dir, { ADMIN_PASSWORD: PASSWORD, ...secondEnv });
  await waitForHealth(port, 20000, proc.logs);
  return { dir, port, session };
}

test("a restart with nothing changed signs a password session out and says why in the audit log", async (t) => {
  const { dir, port, session } = await restartWith(t, {}, {});
  assert.equal(await isSignedIn(port, session.cookie), false);
  const rows = auditRows(dir).filter((r) => r.action === "auth.sessions.ended");
  assert.equal(rows.at(-1).detail.reason, "restart");
  assert.ok(rows.at(-1).detail.count >= 1);
});

const HOST_CHANGES = {
  "the second-factor flag": [{}, { CONSOLE_TOTP_ENABLED: "1" }],
  "the Discord client id": [{}, { DISCORD_OAUTH_CLIENT_ID: "123456789012345678" }],
  "the Discord role mapping": [{ DISCORD_CONSOLE_ADMIN_ROLE_IDS: "400000000000000002" }, { DISCORD_CONSOLE_ADMIN_ROLE_IDS: "400000000000000009" }],
  "the Discord second-factor requirement": [{ DISCORD_OAUTH_REQUIRE_MFA_TIERS: "none" }, { DISCORD_OAUTH_REQUIRE_MFA_TIERS: "owner,admin" }],
  "the admin password": [{}, { ADMIN_PASSWORD: "a-different-generation-password" }]
};
for (const [name, [first, second]] of Object.entries(HOST_CHANGES)) {
  test(`changing ${name} in the host settings and restarting refuses the old password session`, async (t) => {
    const { dir, port, session } = await restartWith(t, first, second);
    assert.equal(await isSignedIn(port, session.cookie), false);
    const last = auditRows(dir).filter((r) => r.action === "auth.sessions.ended").at(-1);
    assert.equal(last.detail.reason, "security_config_changed");
  });
}

test("a changed session secret file also refuses the old session", async (t) => {
  const { port, session } = await restartWith(t, {}, {}, {
    beforeRestart: (dir) => writeFileSync(join(dir, "runtime", "secrets", "admin-web-session-secret.txt"), "z".repeat(64) + "\n")
  });
  assert.equal(await isSignedIn(port, session.cookie), false);
});

test("disabling and re-enabling Discord sign-in ends the other password and Discord sessions but not the acting one", async (t) => {
  const d = await startDiscordConsole();
  t.after(() => d.stop());
  const port = Number(new URL(d.base).port);
  const acting = await login(port, { password: OWNER_PASSWORD });
  const other = await login(port, { password: OWNER_PASSWORD });
  d.discord.tier = "admin";
  const discord = await d.signIn();
  const asCookie = (s) => `asc_session=${s.cookie}`;

  const disable = await d.post("/api/settings/discord-oauth/disable", { cookie: asCookie(acting), csrf: acting.csrf }, { currentPassword: OWNER_PASSWORD });
  assert.equal(disable.status, 200, await disable.clone().text());
  assert.equal(await isSignedIn(port, acting.cookie), true, "the acting session is re-issued, not signed out");
  assert.equal(await isSignedIn(port, other.cookie), false, "another password session ends");
  assert.equal((await d.get("/api/auth/me", discord)).status, 401, "the Discord session ends");

  const second = await login(port, { password: OWNER_PASSWORD });
  const enable = await d.post("/api/settings/discord-oauth/enable", { cookie: asCookie(acting), csrf: acting.csrf }, {});
  assert.equal(enable.status, 200, await enable.clone().text());
  assert.equal(await isSignedIn(port, acting.cookie), true);
  assert.equal(await isSignedIn(port, second.cookie), false, "re-enabling ends the other sessions too");

  const reasons = auditRows(d.tempDir).filter((r) => r.action === "auth.sessions.ended").map((r) => r.detail.reason);
  assert.ok(reasons.includes("discord_sign_in_disabled") && reasons.includes("discord_sign_in_enabled"), reasons.join());
});
