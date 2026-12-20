import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getFreePort, waitForHealth, stopProcess } from "../test-support/consoleHarness.js";

// Removing a Discord role must end/demote the console session within a couple of sweeps,
// not at expiry. Real console process, fake Discord whose roles the test changes mid-session.
const apiRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const GUILD = "111111111111111111";
const ADMIN_ROLE = "400000000000000002";
const MOD_ROLE = "400000000000000003";
const USER = "222222222222222201";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("role removal/demotion/ban reach a live Discord session within the sweep interval", { timeout: 120000 }, async () => {
  const state = { roles: [ADMIN_ROLE], memberStatus: 200 };
  const discord = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/oauth2/token") { req.resume(); req.on("end", () => json({ access_token: "tok-1", token_type: "Bearer", expires_in: 604800 })); return; }
    if (url.pathname === "/users/@me") return json({ id: USER, username: "revalidate", mfa_enabled: false });
    if (url.pathname === "/users/@me/guilds") return json([{ id: GUILD, name: "G", owner: false }]);
    if (url.pathname === `/users/@me/guilds/${GUILD}/member`) return state.memberStatus === 200 ? json({ user: { id: USER }, roles: state.roles }) : json({}, state.memberStatus);
    json({}, 404);
  });
  const discordPort = await getFreePort();
  await new Promise((r) => discord.listen(discordPort, "127.0.0.1", r));
  const port = await getFreePort();
  const dir = mkdtempSync(join(tmpdir(), "revalidate-"));
  const child = spawn(process.execPath, ["server.js"], {
    cwd: apiRoot,
    env: {
      PATH: dirname(process.execPath), HOME: dir, DUNE_DOCKER_DIR: dir, ADMIN_BIND_PORT: String(port), ADMIN_PASSWORD: "correct-password",
      ADMIN_SECURE_COOKIES: "0", ADMIN_MOCK_MODE: "1", DISCORD_SESSION_REVALIDATE_SECONDS: "5", DISCORD_OAUTH_REQUIRE_MFA_TIERS: "none",
      DISCORD_OAUTH_CLIENT_ID: "c", DISCORD_OAUTH_CLIENT_SECRET: "s",
      DISCORD_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}/api/auth/discord/callback`,
      DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`, DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP: "0", DISCORD_OAUTH_OWNER_ALLOWLIST: "",
      DISCORD_HOME_GUILD_ID: GUILD, DISCORD_CONSOLE_ADMIN_ROLE_IDS: ADMIN_ROLE, DISCORD_CONSOLE_MODERATOR_ROLE_IDS: MOD_ROLE
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", (c) => { logs += c; });
  child.stderr.on("data", (c) => { logs += c; });
  const base = `http://127.0.0.1:${port}`;
  const cookieValue = (list, name) => { const e = list.find((v) => v.startsWith(`${name}=`)); return e ? e.split(";")[0].slice(name.length + 1) : null; };
  const signIn = async () => {
    const start = await fetch(`${base}/api/auth/discord/start`, { redirect: "manual" });
    const pending = cookieValue(start.headers.getSetCookie(), "__Secure-discord_oauth_state");
    const cb = await fetch(`${base}/api/auth/discord/callback?code=x&state=${encodeURIComponent(pending)}`, { redirect: "manual", headers: { cookie: `__Secure-discord_oauth_state=${pending}` } });
    await cb.text();
    return `asc_session=${cookieValue(cb.headers.getSetCookie(), "asc_session")}`;
  };
  const tierOf = async (cookie) => { const r = await fetch(`${base}/api/auth/me`, { headers: { cookie } }); return r.status === 200 ? (await r.json()).user?.tier : r.status; };
  const waitFor = async (pred, ms = 25000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await pred()) return true; await sleep(500); } return false; };
  try {
    await waitForHealth(port, 20000, () => logs);
    // 1. demotion admin -> moderator
    let cookie = await signIn();
    assert.equal(await tierOf(cookie), "admin");
    state.roles = [MOD_ROLE];
    assert.ok(await waitFor(async () => (await tierOf(cookie)) === "moderator"), "demotion must apply without a new sign-in");
    // 2. role removed entirely -> session ends
    state.roles = [];
    assert.ok(await waitFor(async () => (await tierOf(cookie)) === 401), "role removal must end the session");
    // 3. left/banned from guild (member 404 with the guild gone from the list is covered by no-roles); token revoked (401)
    state.roles = [ADMIN_ROLE];
    cookie = await signIn();
    assert.equal(await tierOf(cookie), "admin");
    state.memberStatus = 200;
    discord.removeAllListeners("request");
    discord.on("request", (req, res) => { res.writeHead(401, { "content-type": "application/json" }); res.end("{}"); });
    assert.ok(await waitFor(async () => (await tierOf(cookie)) === 401), "a revoked Discord token must end the session");
  } finally {
    discord.closeAllConnections?.();
    await new Promise((r) => discord.close(() => r()));
    await stopProcess(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

// #1781: the sweep runs on an interval, so on its own a removed admin keeps acting until it
// notices. Every change is checked with Discord first: here the sweep interval is a minute,
// and the admin's first change after the role is removed is still refused, and ends the session.
test("a removed admin's next change is refused at once, long before the sweep", { timeout: 60000 }, async () => {
  const state = { roles: [ADMIN_ROLE] };
  const discord = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/oauth2/token") { req.resume(); req.on("end", () => json({ access_token: "tok-w", token_type: "Bearer", expires_in: 604800 })); return; }
    if (url.pathname === "/users/@me") return json({ id: USER, username: "writer", mfa_enabled: false });
    if (url.pathname === "/users/@me/guilds") return json([{ id: GUILD, name: "G", owner: false }]);
    if (url.pathname === `/users/@me/guilds/${GUILD}/member`) return json({ user: { id: USER }, roles: state.roles });
    json({}, 404);
  });
  const discordPort = await getFreePort();
  await new Promise((r) => discord.listen(discordPort, "127.0.0.1", r));
  const port = await getFreePort();
  const dir = mkdtempSync(join(tmpdir(), "revalidate-write-"));
  const child = spawn(process.execPath, ["server.js"], {
    cwd: apiRoot,
    env: {
      PATH: dirname(process.execPath), HOME: dir, DUNE_DOCKER_DIR: dir, ADMIN_BIND_PORT: String(port), ADMIN_PASSWORD: "correct-password",
      ADMIN_SECURE_COOKIES: "0", ADMIN_MOCK_MODE: "1", DISCORD_SESSION_REVALIDATE_SECONDS: "60", DISCORD_OAUTH_REQUIRE_MFA_TIERS: "none",
      DISCORD_OAUTH_CLIENT_ID: "c", DISCORD_OAUTH_CLIENT_SECRET: "s",
      DISCORD_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}/api/auth/discord/callback`,
      DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`, DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP: "0", DISCORD_OAUTH_OWNER_ALLOWLIST: "",
      DISCORD_HOME_GUILD_ID: GUILD, DISCORD_CONSOLE_ADMIN_ROLE_IDS: ADMIN_ROLE, DISCORD_CONSOLE_MODERATOR_ROLE_IDS: MOD_ROLE
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", (c) => { logs += c; });
  child.stderr.on("data", (c) => { logs += c; });
  const base = `http://127.0.0.1:${port}`;
  const cookieValue = (list, name) => { const e = list.find((v) => v.startsWith(`${name}=`)); return e ? e.split(";")[0].slice(name.length + 1) : null; };
  try {
    await waitForHealth(port, 20000, () => logs);
    const start = await fetch(`${base}/api/auth/discord/start`, { redirect: "manual" });
    const pending = cookieValue(start.headers.getSetCookie(), "__Secure-discord_oauth_state");
    const cb = await fetch(`${base}/api/auth/discord/callback?code=x&state=${encodeURIComponent(pending)}`, { redirect: "manual", headers: { cookie: `__Secure-discord_oauth_state=${pending}` } });
    await cb.text();
    const cookie = `asc_session=${cookieValue(cb.headers.getSetCookie(), "asc_session")}`;
    const { csrfToken } = await (await fetch(`${base}/api/auth/state`, { headers: { cookie } })).json();
    assert.ok(csrfToken, "signed in");
    const broadcast = () => fetch(`${base}/api/admin/broadcast?probe=attacker-query-value`, {
      method: "POST", headers: { cookie, "x-csrf-token": csrfToken, "content-type": "application/json" }, body: JSON.stringify({})
    });
    await sleep(5500); // past the few seconds in which a fresh sign-in counts as confirmed
    const allowed = await broadcast();
    await allowed.text();
    assert.ok(![401, 503].includes(allowed.status), `an admin with the role reaches the route (got ${allowed.status})`);
    state.roles = [];
    await sleep(5500);
    const refused = await broadcast();
    assert.equal(refused.status, 401, "the first change after the role is removed is refused");
    assert.match((await refused.json()).error, /Discord roles no longer allow/);
    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } });
    await me.text();
    assert.equal(me.status, 401, "and the session is over");
    const auditLog = readFileSync(join(dir, "runtime", "generated", "web-admin-audit.jsonl"), "utf8");
    assert.match(auditLog, /"auth\.session\.write-refused"[^\n]*"reason":"revoked"[^\n]*"action":"admin:broadcast"/);
    const refusedRow = auditLog.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.action === "auth.session.write-refused");
    assert.equal(refusedRow.path, "/api/admin/broadcast", "the refused-write row stores the path without the query string");
    assert.ok(!JSON.stringify(refusedRow).includes("attacker-query-value"));
  } finally {
    discord.closeAllConnections?.();
    await new Promise((r) => discord.close(() => r()));
    await stopProcess(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

// #1784: the console's own request right after Edit Access hit a Discord 429 and was refused as
// "unconfirmed". A rate limit must not refuse a member confirmed seconds ago; a removed role must
// still be refused as soon as Discord answers again.
for (const limitedCall of ["guilds", "member"]) {
test(`a Discord 429 on the ${limitedCall} call of the re-check does not refuse a recently confirmed admin, and a removed role is still refused after it`, { timeout: 60000 }, async () => {
  const state = { roles: [ADMIN_ROLE], guildsStatus: 200, memberStatus: 200 };
  const discord = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (body, status = 200, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/oauth2/token") { req.resume(); req.on("end", () => json({ access_token: "tok-r", token_type: "Bearer", expires_in: 604800 })); return; }
    if (url.pathname === "/users/@me") return json({ id: USER, username: "limited", mfa_enabled: false });
    if (url.pathname === "/users/@me/guilds") return state.guildsStatus === 429 ? json({ message: "rate limited" }, 429, { "retry-after": "1" }) : json([{ id: GUILD, name: "G", owner: false }]);
    if (url.pathname === `/users/@me/guilds/${GUILD}/member`) { state.memberCalls = (state.memberCalls || 0) + 1; return state.memberStatus === 429 ? json({ message: "rate limited" }, 429, { "retry-after": "1" }) : json({ user: { id: USER }, roles: state.roles }); }
    json({}, 404);
  });
  const discordPort = await getFreePort();
  await new Promise((r) => discord.listen(discordPort, "127.0.0.1", r));
  const port = await getFreePort();
  const dir = mkdtempSync(join(tmpdir(), "revalidate-429-"));
  const child = spawn(process.execPath, ["server.js"], {
    cwd: apiRoot,
    env: {
      PATH: dirname(process.execPath), HOME: dir, DUNE_DOCKER_DIR: dir, ADMIN_BIND_PORT: String(port), ADMIN_PASSWORD: "correct-password",
      ADMIN_SECURE_COOKIES: "0", ADMIN_MOCK_MODE: "1", DISCORD_SESSION_REVALIDATE_SECONDS: "60", DISCORD_OAUTH_REQUIRE_MFA_TIERS: "none",
      DISCORD_OAUTH_CLIENT_ID: "c", DISCORD_OAUTH_CLIENT_SECRET: "s",
      DISCORD_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}/api/auth/discord/callback`,
      DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`, DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP: "0", DISCORD_OAUTH_OWNER_ALLOWLIST: "",
      DISCORD_HOME_GUILD_ID: GUILD, DISCORD_CONSOLE_ADMIN_ROLE_IDS: ADMIN_ROLE, DISCORD_CONSOLE_MODERATOR_ROLE_IDS: MOD_ROLE
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", (c) => { logs += c; });
  child.stderr.on("data", (c) => { logs += c; });
  const base = `http://127.0.0.1:${port}`;
  const cookieValue = (list, name) => { const e = list.find((v) => v.startsWith(`${name}=`)); return e ? e.split(";")[0].slice(name.length + 1) : null; };
  try {
    await waitForHealth(port, 20000, () => logs);
    const start = await fetch(`${base}/api/auth/discord/start`, { redirect: "manual" });
    const pending = cookieValue(start.headers.getSetCookie(), "__Secure-discord_oauth_state");
    const cb = await fetch(`${base}/api/auth/discord/callback?code=x&state=${encodeURIComponent(pending)}`, { redirect: "manual", headers: { cookie: `__Secure-discord_oauth_state=${pending}` } });
    await cb.text();
    const cookie = `asc_session=${cookieValue(cb.headers.getSetCookie(), "asc_session")}`;
    const { csrfToken } = await (await fetch(`${base}/api/auth/state`, { headers: { cookie } })).json();
    assert.ok(csrfToken, "signed in");
    const broadcast = () => fetch(`${base}/api/admin/broadcast?probe=attacker-query-value`, {
      method: "POST", headers: { cookie, "x-csrf-token": csrfToken, "content-type": "application/json" }, body: JSON.stringify({})
    });
    await sleep(5500); // past the fresh window, so the change asks Discord
    if (limitedCall === "guilds") state.guildsStatus = 429; else state.memberStatus = 429;
    const before = state.memberCalls || 0;
    const limited = await broadcast();
    await limited.text();
    assert.ok(![401, 503].includes(limited.status), `a rate-limited re-check does not refuse a member confirmed seconds ago (got ${limited.status})`);
    // The change let through on the grace window leaves an audit row, and it carries no token.
    const auditFile = join(dir, "runtime", "generated", "web-admin-audit.jsonl");
    const graced = readFileSync(auditFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.action === "auth.session.write-graced");
    assert.equal(graced.length, 1, "one auth.session.write-graced row");
    assert.equal(graced[0].detail.tier, "admin");
    assert.equal(graced[0].detail.action, "admin:broadcast");
    assert.ok(!JSON.stringify(graced[0]).includes("tok-r"), "no token in the row");
    assert.ok(!JSON.stringify(graced[0]).includes("attacker-query-value"), "the graced-write row stores the path without the query string");
    assert.equal(graced[0].path, "/api/admin/broadcast");
    if (limitedCall === "member") {
      // retry-after (1 s) is honoured: an immediate second change asks Discord for the roles no more than once more.
      await (await broadcast()).text();
      assert.ok((state.memberCalls || 0) - before <= 1, "Discord was not asked again for the roles inside retry-after");
    }
    state.roles = [];
    state.guildsStatus = 200; state.memberStatus = 200;
    await sleep(1200); // retry-after (1 s) has passed
    const refused = await broadcast();
    assert.equal(refused.status, 401, "a removed role is still refused as soon as Discord answers");
  } finally {
    discord.closeAllConnections?.();
    await new Promise((r) => discord.close(() => r()));
    await stopProcess(child);
    rmSync(dir, { recursive: true, force: true });
  }
});
}

// The revalidator's token store (`_tokens`) lives inside the spawned console process, so the
// harness above cannot read it. These two checks read the wiring in server.js instead: a
// route that ends sessions must also drop the Discord tokens held for them, or a live token
// outlives its session until the next sweep.
const serverSource = readFileSync(join(apiRoot, "server.js"), "utf8");
const functionBody = (name) => {
  const start = serverSource.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} exists`);
  const next = serverSource.indexOf("\nasync function ", start + 1);
  return serverSource.slice(start, next === -1 ? undefined : next);
};

test("signing out drops that session's token from the revalidator", () => {
  const start = serverSource.indexOf('path === "/api/auth/logout"');
  assert.notEqual(start, -1);
  const block = serverSource.slice(start, serverSource.indexOf("\n  }\n", start));
  assert.match(block, /auth\.invalidateSession\(session\.id\)/);
  assert.match(block, /sessionRevalidator\.forget\(session\.id\)/, "logout must forget the token held for the signed-out session");
});

test("Discord sign-in disable and forget clear every held token", () => {
  for (const name of ["discordOAuthDisableRoute", "discordOAuthForgetRoute"]) {
    const body = functionBody(name);
    assert.match(body, /auth\.invalidateDiscordSessions\(\)/, `${name} ends the Discord sessions`);
    assert.match(body, /sessionRevalidator\.forgetAll\(\)/, `${name} must also clear all held Discord tokens`);
  }
});
