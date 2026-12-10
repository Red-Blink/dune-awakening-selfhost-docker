import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getFreePort, waitForHealth, stopProcess, startConsole } from "../test-support/consoleHarness.js";

// The Discord identity the setup round trip captures into the owner session:
// how long it stays usable, and what happens when the session that started the
// round trip is no longer an owner by the time Discord calls back.
const GUILD = "111111111111111111";
const ADMIN_ROLE = "400000000000000002";
const USER = "222222222222222201";
const ADMIN_PASSWORD = "correct-password";
const MINUTE = 60 * 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Preloaded into the console: Date.now() moves forward by the number of
// milliseconds written in the file named by TEST_CLOCK_OFFSET_FILE.
const SHIFTABLE_CLOCK = `
import fs from "node:fs";
const realNow = Date.now.bind(Date);
Date.now = () => {
  let offset = 0;
  try { offset = Number(fs.readFileSync(process.env.TEST_CLOCK_OFFSET_FILE, "utf8")) || 0; } catch { /* no offset yet */ }
  return realNow() + offset;
};
`;

function startFakeDiscord(port, state) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/oauth2/token") { req.resume(); req.on("end", () => json({ access_token: "tok-1", token_type: "Bearer", expires_in: 604800 })); return; }
    if (url.pathname === "/users/@me") return json({ id: USER, username: "fleetyard-operator", mfa_enabled: false });
    if (url.pathname === "/users/@me/guilds") return json([{ id: GUILD, name: "Fleetyard", owner: state.owner }]);
    if (url.pathname === `/users/@me/guilds/${GUILD}/member`) return json({ user: { id: USER }, roles: state.roles });
    return json({}, 404);
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

function cookieValue(setCookies, name) {
  const entry = setCookies.find((value) => value.startsWith(`${name}=`));
  return entry ? entry.split(";")[0].slice(name.length + 1) : null;
}

function consoleEnv(port, discordPort, extra = {}) {
  return {
    ADMIN_PASSWORD,
    ADMIN_MOCK_MODE: "1",
    DISCORD_OAUTH_CLIENT_ID: "client-id",
    DISCORD_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}/api/auth/discord/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP: "0",
    DISCORD_OAUTH_OWNER_ALLOWLIST: "",
    DISCORD_OAUTH_REQUIRE_MFA_TIERS: "none",
    DISCORD_HOME_GUILD_ID: GUILD,
    DISCORD_CONSOLE_ADMIN_ROLE_IDS: ADMIN_ROLE,
    ...extra
  };
}

function auditRows(dir) {
  try {
    return readFileSync(join(dir, "runtime", "generated", "web-admin-audit.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

async function passwordOwner(base) {
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: ADMIN_PASSWORD }) });
  const { csrfToken } = await login.json();
  return { cookie: `asc_session=${cookieValue(login.headers.getSetCookie(), "asc_session")}`, csrfToken };
}

// Starts the setup round trip for `cookie` and returns the callback request that
// completes it, without sending it yet.
async function startSetup(base, cookie) {
  const start = await fetch(`${base}/api/auth/discord/start?setup=1`, { redirect: "manual", headers: { cookie } });
  assert.equal(start.status, 302);
  const state = cookieValue(start.headers.getSetCookie(), "__Secure-discord_oauth_state");
  return () => fetch(`${base}/api/auth/discord/callback?code=x&state=${encodeURIComponent(state)}`, { redirect: "manual", headers: { cookie: `__Secure-discord_oauth_state=${state}` } });
}

test("a captured Discord identity is refused, and dropped, once it is more than ten minutes old", { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "setup-identity-expiry-"));
  const preload = join(dir, "shiftable-clock.mjs");
  const offsetFile = join(dir, "clock-offset");
  writeFileSync(preload, SHIFTABLE_CLOCK);
  writeFileSync(offsetFile, "0");
  const state = { owner: true, roles: [] };
  const discordPort = await getFreePort();
  const discord = await startFakeDiscord(discordPort, state);
  const port = await getFreePort();
  const consoleProcess = startConsole(port, dir, consoleEnv(port, discordPort, {
    NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
    TEST_CLOCK_OFFSET_FILE: offsetFile
  }));
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(port, 20000, consoleProcess.logs);
    const owner = await passwordOwner(base);
    const headers = { cookie: owner.cookie, "x-csrf-token": owner.csrfToken, "content-type": "application/json" };
    const identity = () => fetch(`${base}/api/setup/discord-identity`, { headers });
    const capture = async () => { const callback = await startSetup(base, owner.cookie); assert.equal((await callback()).status, 303); };

    await capture();
    const fresh = await identity();
    assert.equal(fresh.status, 200, "a fresh capture is served");
    assert.deepEqual((await fresh.json()).guilds.map((g) => g.name), ["Fleetyard"]);

    writeFileSync(offsetFile, String(11 * MINUTE));
    const stale = await identity();
    assert.equal(stale.status, 400, "an expired capture must not be served");
    const staleBody = await stale.json();
    assert.equal(staleBody.requiresAuthorization, true);
    assert.match(staleBody.error, /too old/);
    assert.equal(staleBody.guilds, undefined, "the expired guild list is not returned");
    assert.equal((await identity()).status, 404, "an expired capture is deleted, not just hidden");

    // Capture again (stamped with the shifted clock), let it age out, and save.
    await capture();
    assert.equal((await identity()).status, 200);
    writeFileSync(offsetFile, String(22 * MINUTE));
    const finalize = await fetch(`${base}/api/setup/discord-finalize`, { method: "POST", headers, body: JSON.stringify({ guildId: GUILD, adminRoleIds: ADMIN_ROLE, requireMfa: false }) });
    assert.equal(finalize.status, 400);
    const finalizeBody = await finalize.json();
    assert.equal(finalizeBody.requiresAuthorization, true);
    assert.match(finalizeBody.error, /too old/);
    assert.ok(auditRows(dir).some((row) => row.action === "setup.discord-finalize" && row.detail?.reason === "identity_expired"), "the refusal is audited as identity_expired");
    assert.equal((await identity()).status, 404, "finalize drops the expired capture too");
  } finally {
    await stopProcess(consoleProcess.child);
    discord.closeAllConnections?.();
    await new Promise((resolve) => discord.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the setup callback refuses a session that is no longer an owner by the time Discord calls back", { timeout: 90000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "setup-owner-demoted-"));
  const state = { owner: true, roles: [ADMIN_ROLE] };
  const discordPort = await getFreePort();
  const discord = await startFakeDiscord(discordPort, state);
  const port = await getFreePort();
  const consoleProcess = startConsole(port, dir, consoleEnv(port, discordPort, { DISCORD_SESSION_REVALIDATE_SECONDS: "5" }));
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(port, 20000, consoleProcess.logs);
    // Sign in through Discord as the server's owner.
    const start = await fetch(`${base}/api/auth/discord/start`, { redirect: "manual" });
    const pending = cookieValue(start.headers.getSetCookie(), "__Secure-discord_oauth_state");
    const signIn = await fetch(`${base}/api/auth/discord/callback?code=x&state=${encodeURIComponent(pending)}`, { redirect: "manual", headers: { cookie: `__Secure-discord_oauth_state=${pending}` } });
    await signIn.text();
    const cookie = `asc_session=${cookieValue(signIn.headers.getSetCookie(), "asc_session")}`;
    const tierOf = async () => { const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } }); return me.status === 200 ? (await me.json()).user?.tier : me.status; };
    assert.equal(await tierOf(), "owner");

    const callback = await startSetup(base, cookie);

    // Discord stops reporting this account as the owner; the revalidation sweep demotes the session.
    state.owner = false;
    const deadline = Date.now() + 40000;
    while (Date.now() < deadline && (await tierOf()) === "owner") await sleep(500);
    assert.equal(await tierOf(), "admin", `the session must be demoted before the callback. Console output:\n${consoleProcess.logs()}`);

    const response = await callback();
    assert.equal(response.status, 403);
    assert.match(await response.text(), /Only the console owner can set up Discord sign-in/);
    assert.equal(cookieValue(response.headers.getSetCookie(), "asc_session"), null, "setup mode mints no session");
    assert.ok(auditRows(dir).some((row) => row.action === "auth.oauth.callback" && row.detail?.reason === "owner_session_not_owner"), "the refusal is audited as owner_session_not_owner");
  } finally {
    await stopProcess(consoleProcess.child);
    discord.closeAllConnections?.();
    await new Promise((resolve) => discord.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
