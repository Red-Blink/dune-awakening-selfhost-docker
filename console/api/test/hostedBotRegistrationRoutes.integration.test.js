// Exercises the 3 hosted-bot registration routes over a real HTTP request
// through the real server.js entrypoint, as
// discordAdapterSettingsRoutes.integration.test.js does for the sibling
// /api/settings/discord-bot* routes -- not just via direct function calls on
// the underlying modules (hostedBotOAuth.test.js,
// hostedBotOAuthPolicy.test.js).
//
// Note: the hosted bot service's registration endpoint (the URL these routes
// forward registration to) has no built-in default; it comes from
// `config.mentatBackendRegisterUrl` (`MENTAT_BACKEND_REGISTER_URL`). Every
// test below that needs to prove "zero outbound calls" does so against a
// real local listener set through that variable, so the claim is an
// observed fact, not an inference.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { signPayload } from "../src/integrations/discord/handoff.js";
import { createHash } from "node:crypto";
import { SYNTHETIC_DISCORD_ID } from "../test-support/syntheticIds.js";

const apiRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const ADMIN_PASSWORD = "correct-password";
const HOME_GUILD = "111111111111111111";
const USER_ID = "222222222222222222";
const HANDOFF_SECRET = "e2e-handoff-shared-secret";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = createTcpServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on("error", reject);
  });
}

// Minimal fake Discord API -- only used by the admin-tier test below, which
// needs a real Discord OAuth round trip to mint its session. Modeled
// directly on oauthRoutes.integration.test.js's own startFakeDiscord().
function startFakeDiscord(port) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/oauth2/token") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const code = new URLSearchParams(body).get("code") || "";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: `token-${code}`, token_type: "Bearer", expires_in: 604800 }));
      });
      return;
    }
    if (url.pathname === "/users/@me") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: USER_ID, username: "fleetyard-operator" }));
      return;
    }
    if (url.pathname === "/users/@me/guilds") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ id: HOME_GUILD }, { id: SYNTHETIC_DISCORD_ID }]));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

// Fake bot handoff endpoint -- declares a fixed tier directly, no real
// guild-role mocking needed. Modeled directly on
// oauthRoutes.integration.test.js's own startFakeBot().
function startFakeBot(port, { tier = "admin", secret = HANDOFF_SECRET } = {}) {
  const server = createServer((req, res) => {
    if (new URL(req.url, "http://localhost").pathname === "/resolve-console-tier") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const { userId, guildId } = JSON.parse(body || "{}");
        const payload = { userId, guildId, tier, ts: Date.now() };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...payload, signature: signPayload(payload, secret) }));
      });
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

// Fake Discord API for the HOSTED-BOT flow specifically -- distinct from
// startFakeDiscord() above, because fetchOwnedDiscordGuilds() (unlike
// console-login's fetchDiscordIdentity()) only counts a guild as "owned"
// when Discord's own /users/@me/guilds response marks it `owner: true`.
// `guilds` lets each test control exactly which owned guilds the caller
// gets back.
function startHostedBotFakeDiscord(port, { userId = USER_ID, guilds = [{ id: HOME_GUILD, name: "Fleetyard", owner: true }] } = {}) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/oauth2/token") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const code = new URLSearchParams(body).get("code") || "";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: `token-${code}`, token_type: "Bearer", expires_in: 604800 }));
      });
      return;
    }
    if (url.pathname === "/users/@me") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: userId, username: "fleetyard-operator" }));
      return;
    }
    if (url.pathname === "/users/@me/guilds") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(guilds));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

// Fake mentat-backend registration endpoint -- a real, local, listening
// server whose hit count is directly observable, standing in for the real
// hosted bot service via the MENTAT_BACKEND_REGISTER_URL env variable. Every test that needs
// to prove "no outbound call was made" asserts against `hits()` here,
// rather than arguing absence in a comment.
// `statuses`, when given, overrides `status` per-hit (1st hit gets
// statuses[0], 2nd gets statuses[1], etc., holding the last entry for any
// further hit) -- used by the retry test below to return 503 then 200 from
// the SAME listener, so the route's own retry-on-5xx path
// (fetchWithTimeoutAndRetry) is exercised through the real route, not just
// the standalone helper's unit tests. `requests()` exposes every parsed
// JSON body this listener has received, in order, so a test can assert
// exactly what Core forwarded -- not just that it forwarded something.
function startFakeMentatBackend(port, { status = 200, body = { ok: true }, statuses, delayMs = 0 } = {}) {
  let hitCount = 0;
  const requests = [];
  const server = createServer((req, res) => {
    hitCount += 1;
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      requests.push(JSON.parse(raw || "{}"));
      const responseStatus = Array.isArray(statuses) ? (statuses[hitCount - 1] ?? statuses[statuses.length - 1]) : status;
      setTimeout(() => {
        res.writeHead(responseStatus, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      }, delayMs);
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, hits: () => hitCount, requests: () => requests })));
}

// The hosted bot service has no built-in default, so every console this file
// starts is given the full set pointing at an unused local port (a test that
// needs a live fake listener overrides the one it uses; a test of the
// not-configured path lives in hostedServiceNotConfigured.integration.test.js).
const FAKE_HOSTED_SERVICE_ENV = {
  MENTAT_BACKEND_REGISTER_URL: "http://127.0.0.1:9/api/consoles/register",
  MENTAT_LINK_AUTO_INVITE_START_URL: "http://127.0.0.1:9/api/consoles/auto-invite/start",
  MENTAT_LINK_CONFIRMATION_STATUS_URL: "http://127.0.0.1:9/api/consoles/auto-invite/confirmation-status",
  AUTO_INVITE_DISCORD_REDIRECT_URI: "http://127.0.0.1:9/api/consoles/auto-invite/callback",
  AUTO_INVITE_DISCORD_CLIENT_ID: SYNTHETIC_DISCORD_ID
};

function startConsole(port, tempDir, extraEnv = {}) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: apiRoot,
    env: {
      ...process.env,
      DUNE_DOCKER_DIR: tempDir,
      ADMIN_BIND_PORT: String(port),
      ADMIN_PASSWORD,
      ADMIN_SECURE_COOKIES: "0",
      ...FAKE_HOSTED_SERVICE_ENV,
      ...extraEnv
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", (c) => { logs += c; });
  child.stderr.on("data", (c) => { logs += c; });
  return { child, logs: () => logs };
}

async function waitForHealth(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("console did not become healthy in time");
}

function cookieFrom(setCookies, name) {
  const entries = Array.isArray(setCookies) ? setCookies : [setCookies];
  const entry = entries.find((v) => v && v.startsWith(`${name}=`));
  return entry ? entry.split(";")[0].slice(name.length + 1) : null;
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([new Promise((r) => child.once("exit", r)), new Promise((r) => setTimeout(r, 5000))]);
}

async function closeServer(server) {
  try { server.closeAllConnections?.(); } catch { /* best effort */ }
  return new Promise((resolve) => server.close(() => resolve()));
}

function api(port, path, { method, cookie, csrf, body } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = `asc_session=${cookie}`;
  if (csrf) headers["x-csrf-token"] = csrf;
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: method || (body !== undefined ? "POST" : "GET"),
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "manual"
  });
}

async function loginAsOwner(port, password = ADMIN_PASSWORD) {
  const res = await api(port, "/api/auth/login", { method: "POST", body: { password } });
  const body = await res.json();
  return { status: res.status, cookie: cookieFrom(res.headers.getSetCookie(), "asc_session"), csrf: body.csrfToken };
}

// Enables the Discord bot adapter with deploymentChoice: "hosted" (so both
// the /register route's deploymentChoice+tokenConfigured gates, and the
// /oauth/start + /oauth/callback deploymentChoice gates, all pass) for an
// already-logged-in owner session.
async function enableHostedDeployment(port, session) {
  const res = await api(port, "/api/settings/discord-bot/enable", {
    method: "POST",
    cookie: session.cookie,
    csrf: session.csrf,
    body: { playerRoleIds: "", moderatorRoleIds: "", adminRoleIds: "", deploymentChoice: "hosted" }
  });
  assert.equal(res.status, 200, "enabling the adapter with deploymentChoice: hosted must succeed");
}

test("GET /api/integrations/discord/hosted-bot/oauth/start requires a real session (401 unauthenticated)", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-unauth-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/oauth/start", { method: "GET" });
    // No session cookie at all -- auth.requireAuth() denies with 401 (this
    // codebase's real convention for "not signed in", distinct from the 403
    // an authenticated-but-unauthorized session gets).
    assert.equal(res.status, 401, "an unauthenticated request must never reach the route handler");
    const body = await res.json();
    assert.ok(body.error, "must return an error message");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("hosted-bot/register requires owner tier -- an admin-tier session gets a real 403, and a fake mentat-backend listener records zero hits", async () => {
  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const botPort = await getFreePort();
  const mentatPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-admin403-"));
  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_OAUTH_CLIENT_ID: "client-id",
    DISCORD_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/auth/discord/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    DISCORD_HOME_GUILD_ID: HOME_GUILD,
    DISCORD_BOT_HANDOFF_SECRET: HANDOFF_SECRET,
    DISCORD_BOT_HANDOFF_URL: `http://127.0.0.1:${botPort}`,
    // Deliberately no owner-bootstrap allowlist -- tier comes from the bot
    // handoff below, matching oauthRoutes.integration.test.js's own
    // admin-tier harness.
    DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP: "",
    DISCORD_OAUTH_OWNER_ALLOWLIST: "",
    // This admin signs in without Discord two-factor, which the default now requires.
    DISCORD_OAUTH_REQUIRE_MFA_TIERS: "none",
    // Points the route's outbound call at our own local listener, so "zero
    // hits" below is a real, observed fact, not an inference.
    MENTAT_BACKEND_REGISTER_URL: `http://127.0.0.1:${mentatPort}/api/consoles/register`
  });
  const discordServer = await startFakeDiscord(discordPort);
  const botServer = await startFakeBot(botPort, { tier: "admin" });
  const mentat = await startFakeMentatBackend(mentatPort);
  try {
    await waitForHealth(consolePort);

    const start = await fetch(`http://127.0.0.1:${consolePort}/api/auth/discord/start`, { redirect: "manual" });
    const pendingStateValue = cookieFrom(start.headers.getSetCookie() || [], "__Secure-discord_oauth_state");

    const callback = await fetch(
      `http://127.0.0.1:${consolePort}/api/auth/discord/callback?code=validcode&state=${encodeURIComponent(pendingStateValue)}`,
      { redirect: "manual", headers: { cookie: `__Secure-discord_oauth_state=${pendingStateValue}` } }
    );
    assert.equal(callback.status, 303, "handoff-backed sign-in must complete");
    const sessionValue = cookieFrom(callback.headers.getSetCookie(), "asc_session");
    assert.ok(sessionValue, "callback must mint a real session cookie");

    const me = await (await fetch(`http://127.0.0.1:${consolePort}/api/auth/me`, {
      headers: { cookie: `asc_session=${sessionValue}` }
    })).json();
    assert.equal(me.user.tier, "admin", "sanity check: this really is an admin-tier session, not owner");

    const authState = await (await fetch(`http://127.0.0.1:${consolePort}/api/auth/state`, {
      headers: { cookie: `asc_session=${sessionValue}` }
    })).json();
    assert.ok(authState.csrfToken, "must have a real CSRF token to exercise the route properly");

    const response = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/register`, {
      method: "POST",
      headers: {
        cookie: `asc_session=${sessionValue}`,
        "x-csrf-token": authState.csrfToken,
        "content-type": "application/json"
      },
      body: JSON.stringify({ guildId: HOME_GUILD })
    });
    assert.equal(response.status, 403, "an admin-tier session must be rejected over the wire -- registering the hosted bot is owner-only");
    assert.equal(mentat.hits(), 0, "the IAM gate must reject before the route body ever runs, so mentat-backend must never see a request");

    // oauth/start (and, by the same action mapping, oauth/callback) is
    // ALSO owner-only, not just /register -- reusing the exact same real
    // admin-tier session this test already minted above.
    const oauthStart = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/start`, {
      headers: { cookie: `asc_session=${sessionValue}` }
    });
    assert.equal(oauthStart.status, 403, "an admin-tier session must be rejected over the wire -- starting the hosted-bot OAuth flow is owner-only");
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    await closeServer(botServer);
    await closeServer(mentat.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("hosted-bot/register with deploymentChoice !== \"hosted\" is blocked server-side even for owner, and a fake mentat-backend listener records zero hits", async () => {
  const port = await getFreePort();
  const mentatPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-notchoice-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_BACKEND_REGISTER_URL: `http://127.0.0.1:${mentatPort}/api/consoles/register`
  });
  const mentat = await startFakeMentatBackend(mentatPort);
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    assert.equal(session.status, 200);

    // deploymentChoice is deliberately left unset on this console instance
    // (never went through POST /api/settings/discord-bot/enable at all) --
    // readDiscordBotSettingsState(config).deploymentChoice is null, never
    // "hosted", so the route's own fail-closed gate must reject this
    // regardless of the owner-tier session.
    const res = await fetch(`http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/register`, {
      method: "POST",
      headers: {
        cookie: `asc_session=${session.cookie}`,
        "x-csrf-token": session.csrf,
        "content-type": "application/json"
      },
      body: JSON.stringify({ guildId: "111111111111111111" })
    });
    assert.equal(res.status, 403, "an owner session must still be rejected when this console has not opted into the hosted deployment");
    const body = await res.json();
    assert.match(body.error || "", /hosted bot/i);
    assert.equal(mentat.hits(), 0, "the deploymentChoice gate must reject before any network work, so mentat-backend must never see a request");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentat.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../hosted-bot/oauth/start and .../oauth/callback also fail closed on deploymentChoice !== \"hosted\" for an owner session", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-oauth-notchoice-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    assert.equal(session.status, 200);

    const start = await fetch(`http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/start`, {
      redirect: "manual",
      headers: { cookie: `asc_session=${session.cookie}` }
    });
    assert.equal(start.status, 403, "oauth/start must fail closed on deploymentChoice, before checking Discord OAuth configuration at all");
    // The status-only assertion above would pass for both
    // json(res,403,...) and html(res,403,oauthErrorPage(...)) -- both are
    // real 403s -- so it does not lock in the response format. This route is
    // reached by a top-level browser navigation, so its failure response
    // must be real HTML the operator sees, not a JSON body rendered as raw
    // text.
    assert.match(start.headers.get("content-type") || "", /text\/html/, "oauth/start's deploymentChoice-gate failure must be HTML, not JSON -- this is a top-level browser navigation, not an AJAX call");

    const callback = await fetch(`http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/callback?code=x&state=y`, {
      redirect: "manual",
      headers: { cookie: `asc_session=${session.cookie}; hosted_bot_oauth_state=y` }
    });
    assert.equal(callback.status, 403, "oauth/callback must fail closed on deploymentChoice, before checking the state cookie at all");
    assert.match(callback.headers.get("content-type") || "", /text\/html/, "oauth/callback's deploymentChoice-gate failure must be HTML, not JSON -- same reasoning as oauth/start above");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../hosted-bot/oauth/callback rejects a state/cookie mismatch with 400", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-statebad-"));
  const console_ = startConsole(port, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/callback`
  });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    await enableHostedDeployment(port, session);

    // No real pending PKCE state was ever issued for "bogus-state" -- the
    // module-scope hostedBotOAuthPendingStates store has no matching entry,
    // so consume() must fail regardless of what the request claims the
    // cookie holds.
    const res = await fetch(`http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/callback?code=somecode&state=bogus-state`, {
      redirect: "manual",
      headers: { cookie: `asc_session=${session.cookie}; hosted_bot_oauth_state=bogus-state` }
    });
    assert.equal(res.status, 400, "an unrecognized state must be rejected with 400, before any Discord token exchange is attempted");
    const text = await res.text();
    assert.match(text, /invalid or expired/i);
    // Cookie hygiene on a state mismatch: mirrors how the /register tests
    // already assert the cleared handle cookie -- the state cookie is either
    // already used, expired, or never matched a real pending entry either
    // way, so it must not be left in the browser for its remaining Max-Age.
    const clearedState = (res.headers.getSetCookie() || []).some((c) => c.startsWith("hosted_bot_oauth_state=;"));
    assert.ok(clearedState, "the hosted_bot_oauth_state cookie must be cleared on a state/cookie mismatch");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../hosted-bot/oauth/callback clears hosted_bot_oauth_state when the Discord token exchange itself fails", async () => {
  const port = await getFreePort();
  const unreachablePort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-exchangefail-"));
  const console_ = startConsole(port, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/callback`,
    // Deliberately nothing listening on this port -- exchangeDiscordAuthCode's
    // own fetch to Discord's token endpoint must fail at the connection
    // level, driving the callback route into its exchange-error catch
    // block.
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${unreachablePort}`
  });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    await enableHostedDeployment(port, session);

    const start = await fetch(`http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/start`, {
      redirect: "manual",
      headers: { cookie: `asc_session=${session.cookie}` }
    });
    const oauthStateValue = cookieFrom(start.headers.getSetCookie() || [], "hosted_bot_oauth_state");
    assert.ok(oauthStateValue, "start must still succeed -- the unreachable Discord endpoint only affects the callback's own token exchange");

    const callback = await fetch(
      `http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/callback?code=validcode&state=${encodeURIComponent(oauthStateValue)}`,
      { redirect: "manual", headers: { cookie: `asc_session=${session.cookie}; hosted_bot_oauth_state=${oauthStateValue}` } }
    );
    assert.equal(callback.status, 400, "a Discord token-exchange failure must be surfaced as a real failure to the browser");
    const text = await callback.text();
    assert.match(text, /connecting to discord failed/i);
    const clearedState = (callback.headers.getSetCookie() || []).some((c) => c.startsWith("hosted_bot_oauth_state=;"));
    assert.ok(clearedState, "the hosted_bot_oauth_state cookie must be cleared on a Discord token-exchange failure -- the state was already successfully consumed to reach this point");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../hosted-bot/oauth/callback clears hosted_bot_oauth_state when the pending-registration store is at capacity", async () => {
  const port = await getFreePort();
  const discordPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-toomanypending-"));
  const console_ = startConsole(port, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`
  });
  const discordServer = await startHostedBotFakeDiscord(discordPort);
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    await enableHostedDeployment(port, session);

    // hostedBotPendingRegistrations (hostedBotOAuth.js,
    // HOSTED_BOT_MAX_PENDING_REGISTRATIONS = 256) never proactively evicts
    // -- an entry is only ever removed by a matching /register consuming
    // it. Fill it to exactly capacity with real, completed OAuth round
    // trips (never calling /register), then confirm the NEXT callback is
    // rejected with 429 and its own state cookie cleared. This is real
    // (not simulated) exhaustion of the actual module-scope store the
    // route uses, matching this file's own "no outbound call was made" /
    // real-listener discipline elsewhere -- see the file-level comment.
    async function completeOneOAuthRoundTrip() {
      const start = await fetch(`http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/start`, {
        redirect: "manual",
        headers: { cookie: `asc_session=${session.cookie}` }
      });
      const oauthStateValue = cookieFrom(start.headers.getSetCookie() || [], "hosted_bot_oauth_state");
      return fetch(
        `http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/callback?code=validcode&state=${encodeURIComponent(oauthStateValue)}`,
        { redirect: "manual", headers: { cookie: `asc_session=${session.cookie}; hosted_bot_oauth_state=${oauthStateValue}` } }
      );
    }

    for (let i = 0; i < 256; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- must be sequential: each
      // iteration needs its own freshly-issued oauth_state cookie value from
      // the previous iteration's /start response.
      const res = await completeOneOAuthRoundTrip();
      assert.equal(res.status, 200, `round trip ${i + 1}/256 must succeed while the registration store still has room`);
    }

    const overflow = await completeOneOAuthRoundTrip();
    assert.equal(overflow.status, 429, "the 257th completed callback must be rejected once the registration store is genuinely at capacity");
    const overflowText = await overflow.text();
    assert.match(overflowText, /too many connection attempts/i);
    const clearedState = (overflow.headers.getSetCookie() || []).some((c) => c.startsWith("hosted_bot_oauth_state=;"));
    assert.ok(clearedState, "the hosted_bot_oauth_state cookie must be cleared on a too-many-pending rejection -- the state was already successfully consumed to reach this point");
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("hosted-bot OAuth start -> callback round trip succeeds end-to-end and returns the caller's real owned guilds", async () => {
  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const OWNED_GUILD_A = "333333333333333333";
  const OWNED_GUILD_B = "444444444444444444";
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-oauth-success-"));
  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`
  });
  const discordServer = await startHostedBotFakeDiscord(discordPort, {
    guilds: [
      { id: OWNED_GUILD_A, name: "Owned Alpha", owner: true },
      { id: OWNED_GUILD_B, name: "Owned Beta", owner: true },
      { id: "555555555555555555", name: "Not Owned", owner: false }
    ]
  });
  try {
    await waitForHealth(consolePort);
    const session = await loginAsOwner(consolePort);
    await enableHostedDeployment(consolePort, session);

    const start = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/start`, {
      redirect: "manual",
      headers: { cookie: `asc_session=${session.cookie}` }
    });
    assert.equal(start.status, 302, "start must redirect to Discord's authorize URL");
    assert.match(start.headers.get("location") || "", /^https:\/\/discord\.com\/oauth2\/authorize/);
    const oauthStateValue = cookieFrom(start.headers.getSetCookie() || [], "hosted_bot_oauth_state");
    assert.ok(oauthStateValue, "start must set a real hosted_bot_oauth_state cookie");

    const callback = await fetch(
      `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback?code=validcode&state=${encodeURIComponent(oauthStateValue)}`,
      {
        redirect: "manual",
        headers: { cookie: `asc_session=${session.cookie}; hosted_bot_oauth_state=${oauthStateValue}` }
      }
    );
    assert.equal(callback.status, 200, "a valid callback must succeed");
    const handleCookie = cookieFrom(callback.headers.getSetCookie() || [], "hosted_bot_registration_handle");
    assert.ok(handleCookie, "callback must set a real hosted_bot_registration_handle cookie");
    const clearedState = (callback.headers.getSetCookie() || []).some((c) => c.startsWith("hosted_bot_oauth_state=;"));
    assert.ok(clearedState, "callback must clear the now-consumed hosted_bot_oauth_state cookie");

    const text = await callback.text();
    assert.match(text, new RegExp(OWNED_GUILD_A), "the return page must embed the caller's real owned guilds, not a placeholder");
    assert.match(text, new RegExp(OWNED_GUILD_B));
    assert.doesNotMatch(text, /555555555555555555/, "a guild the caller does NOT own must never be embedded in the return page");
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("hosted-bot/register rejects a guildId the caller does not own with 403, and a fake mentat-backend listener records zero hits", async () => {
  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const mentatPort = await getFreePort();
  const OWNED_GUILD = "333333333333333333";
  const NOT_OWNED_GUILD = "666666666666666666";
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-guildnotowned-"));
  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    MENTAT_BACKEND_REGISTER_URL: `http://127.0.0.1:${mentatPort}/api/consoles/register`
  });
  const discordServer = await startHostedBotFakeDiscord(discordPort, {
    guilds: [{ id: OWNED_GUILD, name: "Owned Alpha", owner: true }]
  });
  const mentat = await startFakeMentatBackend(mentatPort);
  try {
    await waitForHealth(consolePort);
    const session = await loginAsOwner(consolePort);
    await enableHostedDeployment(consolePort, session);

    const start = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/start`, {
      redirect: "manual",
      headers: { cookie: `asc_session=${session.cookie}` }
    });
    const oauthStateValue = cookieFrom(start.headers.getSetCookie() || [], "hosted_bot_oauth_state");

    const callback = await fetch(
      `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback?code=validcode&state=${encodeURIComponent(oauthStateValue)}`,
      {
        redirect: "manual",
        headers: { cookie: `asc_session=${session.cookie}; hosted_bot_oauth_state=${oauthStateValue}` }
      }
    );
    assert.equal(callback.status, 200);
    const handleCookie = cookieFrom(callback.headers.getSetCookie() || [], "hosted_bot_registration_handle");
    assert.ok(handleCookie, "callback must set a real registration-handle cookie for the next step");

    // The caller genuinely completed OAuth and has a real, live pending
    // registration entry -- but requests a guildId that was never in
    // their owned-guilds set. This must be rejected, and must never reach
    // the outbound call to the hosted bot service.
    const register = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/register`, {
      method: "POST",
      headers: {
        cookie: `asc_session=${session.cookie}; hosted_bot_registration_handle=${handleCookie}`,
        "x-csrf-token": session.csrf,
        "content-type": "application/json"
      },
      body: JSON.stringify({ guildId: NOT_OWNED_GUILD, consoleUrl: "https://console.example.test" })
    });
    assert.equal(register.status, 403, "a guildId outside the caller's owned-guilds set must be rejected");
    const body = await register.json();
    assert.match(body.error || "", /could not verify you own/i);
    assert.equal(mentat.hits(), 0, "an unowned guildId must be rejected before the outbound call to mentat-backend is ever attempted");

    const clearedHandle = (register.headers.getSetCookie() || []).some((c) => c.startsWith("hosted_bot_registration_handle=;"));
    assert.ok(clearedHandle, "the now-consumed registration-handle cookie must be cleared even on a guild_not_owned rejection");
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    await closeServer(mentat.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// Runs the real /oauth/start -> /oauth/callback round trip and returns the
// registration-handle cookie the next /register call needs -- factored out
// for the two success-path tests below, which otherwise duplicate every
// line of this already-covered-elsewhere round trip.
// The browser runs a page's inline script only if the response's policy names
// its hash. Type="application/json" blocks are data and are never run.
function assertInlineScriptPermitted(response, page) {
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(scripts.length, 1, "the page must carry exactly one script");
  const hash = createHash("sha256").update(scripts[0], "utf8").digest("base64");
  const directive = (response.headers.get("content-security-policy") || "").split(";").map((part) => part.trim()).find((part) => part.startsWith("script-src "));
  assert.equal(directive, `script-src 'self' 'sha256-${hash}'`);
}

async function completeHostedBotOAuth(consolePort, session) {
  const start = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/start`, {
    redirect: "manual",
    headers: { cookie: `asc_session=${session.cookie}` }
  });
  const oauthStateValue = cookieFrom(start.headers.getSetCookie() || [], "hosted_bot_oauth_state");
  const callback = await fetch(
    `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback?code=validcode&state=${encodeURIComponent(oauthStateValue)}`,
    { redirect: "manual", headers: { cookie: `asc_session=${session.cookie}; hosted_bot_oauth_state=${oauthStateValue}` } }
  );
  assert.equal(callback.status, 200, "the OAuth round trip itself must succeed before a /register test can proceed");
  const handleCookie = cookieFrom(callback.headers.getSetCookie() || [], "hosted_bot_registration_handle");
  assert.ok(handleCookie, "callback must set a real registration-handle cookie");
  assert.equal(callback.headers.get("cache-control"), "no-store", "the owned-guilds page must never be cached");
  assertInlineScriptPermitted(callback, await callback.text());
  return handleCookie;
}

// Every other /register test above is negative (403/429/502) except the
// OAuth round-trip test, which never actually reaches /register's own
// outbound call -- so this test covers the real Core -> mentat wire
// contract (exactly which fields get forwarded, and that a real 200 makes
// it back to the browser as {ok:true}).
test("hosted-bot/register succeeds end-to-end: mentat-backend receives exactly the 4 expected fields (no roleMappings), and a 200 response returns {ok:true} to the browser", async () => {
  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const mentatPort = await getFreePort();
  const OWNED_GUILD = "333333333333333333";
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-register-success-"));
  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    MENTAT_BACKEND_REGISTER_URL: `http://127.0.0.1:${mentatPort}/api/consoles/register`
  });
  const discordServer = await startHostedBotFakeDiscord(discordPort, {
    guilds: [{ id: OWNED_GUILD, name: "Owned Alpha", owner: true }]
  });
  const mentat = await startFakeMentatBackend(mentatPort, { status: 200, body: { ok: true } });
  try {
    await waitForHealth(consolePort);
    const session = await loginAsOwner(consolePort);
    await enableHostedDeployment(consolePort, session);
    const handleCookie = await completeHostedBotOAuth(consolePort, session);

    const consoleUrl = "https://console.example.test";
    const register = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/register`, {
      method: "POST",
      headers: {
        cookie: `asc_session=${session.cookie}; hosted_bot_registration_handle=${handleCookie}`,
        "x-csrf-token": session.csrf,
        "content-type": "application/json"
      },
      body: JSON.stringify({ guildId: OWNED_GUILD, guildName: "Owned Alpha", consoleUrl })
    });
    assert.equal(register.status, 200, "a successful mentat response must return 200 to the browser");
    assert.deepEqual(await register.json(), { ok: true });

    assert.equal(mentat.hits(), 1, "exactly one outbound call to mentat-backend on a clean success");
    const [forwarded] = mentat.requests();
    assert.ok(forwarded, "mentat-backend must have received a request body");
    assert.deepEqual(
      Object.keys(forwarded).sort(),
      ["adapterToken", "consoleUrl", "discordAccessToken", "guildId"].sort(),
      "the outbound body must carry exactly these 4 fields -- nothing more, nothing less"
    );
    assert.equal(forwarded.guildId, OWNED_GUILD);
    assert.equal(forwarded.consoleUrl, consoleUrl);
    assert.ok(forwarded.discordAccessToken, "must forward the real Discord access token obtained during the OAuth round trip");
    assert.ok(forwarded.adapterToken, "must forward the console's real adapter token");
    assert.equal(forwarded.roleMappings, undefined, "roleMappings must never be sent to mentat -- global plan constraint");
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    await closeServer(mentat.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// Retry path: exercises the retry policy of httpWithRetry.js through this
// ACTUAL route -- not just the
// helper's own standalone unit tests (httpWithRetry.test.js). The fake
// mentat-backend would answer 503 and then 200, and must be asked only once:
// it may already have acted on the request it answered with 503.
test("hosted-bot/register does not send the registration a second time after a 503", async () => {
  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const mentatPort = await getFreePort();
  const OWNED_GUILD = "333333333333333333";
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-register-retry-"));
  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    MENTAT_BACKEND_REGISTER_URL: `http://127.0.0.1:${mentatPort}/api/consoles/register`
  });
  const discordServer = await startHostedBotFakeDiscord(discordPort, {
    guilds: [{ id: OWNED_GUILD, name: "Owned Alpha", owner: true }]
  });
  const mentat = await startFakeMentatBackend(mentatPort, { statuses: [503, 200], body: { ok: true } });
  try {
    await waitForHealth(consolePort);
    const session = await loginAsOwner(consolePort);
    await enableHostedDeployment(consolePort, session);
    const handleCookie = await completeHostedBotOAuth(consolePort, session);

    const register = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/register`, {
      method: "POST",
      headers: {
        cookie: `asc_session=${session.cookie}; hosted_bot_registration_handle=${handleCookie}`,
        "x-csrf-token": session.csrf,
        "content-type": "application/json"
      },
      body: JSON.stringify({ guildId: OWNED_GUILD, guildName: "Owned Alpha", consoleUrl: "https://console.example.test" })
    });
    assert.equal(register.status, 502);
    assert.equal(mentat.hits(), 1);
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    await closeServer(mentat.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("hosted-bot/register refuses a console URL that is not https://, sends nothing, and keeps the pending registration", async () => {
  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const mentatPort = await getFreePort();
  const OWNED_GUILD = "333333333333333333";
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-register-https-"));
  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    MENTAT_BACKEND_REGISTER_URL: `http://127.0.0.1:${mentatPort}/api/consoles/register`
  });
  const discordServer = await startHostedBotFakeDiscord(discordPort, {
    guilds: [{ id: OWNED_GUILD, name: "Owned Alpha", owner: true }]
  });
  const mentat = await startFakeMentatBackend(mentatPort);
  try {
    await waitForHealth(consolePort);
    const session = await loginAsOwner(consolePort);
    await enableHostedDeployment(consolePort, session);
    const handleCookie = await completeHostedBotOAuth(consolePort, session);
    const register = (consoleUrl) => api(consolePort, "/api/integrations/discord/hosted-bot/register", {
      method: "POST",
      cookie: `${session.cookie}; hosted_bot_registration_handle=${handleCookie}`,
      csrf: session.csrf,
      body: { guildId: OWNED_GUILD, guildName: "Owned Alpha", consoleUrl }
    });

    for (const consoleUrl of ["http://console.example.test:8088", "console.example.test", "", undefined]) {
      const refused = await register(consoleUrl);
      assert.equal(refused.status, 400, `${consoleUrl} must be refused`);
      assert.match((await refused.json()).error, /https:\/\//);
    }
    assert.equal(mentat.hits(), 0, "nothing may be sent for a refused console URL");

    const accepted = await register("https://console.example.test");
    assert.equal(accepted.status, 200, "the same sign-in must still be usable with an https:// URL");
    assert.equal(mentat.hits(), 1);
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    await closeServer(mentat.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// node:http rather than fetch(): the Sec-Fetch-* headers must arrive exactly as
// written here.
function getWithHeaders(port, path, headers) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, path, headers }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, setCookie: res.headers["set-cookie"] || [] }));
    });
    request.on("error", reject);
    request.end();
  });
}

test("GET .../hosted-bot/oauth/start refuses a navigation that another site started", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-fetchsite-"));
  const console_ = startConsole(port, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/oauth/callback`
  });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    await enableHostedDeployment(port, session);
    const start = (site) => getWithHeaders(port, "/api/integrations/discord/hosted-bot/oauth/start", {
      cookie: `asc_session=${session.cookie}`,
      ...(site ? { "sec-fetch-site": site } : {})
    });

    for (const site of ["cross-site", "same-site"]) {
      const refused = await start(site);
      assert.equal(refused.status, 403, `a ${site} navigation must be refused`);
      assert.equal(cookieFrom(refused.setCookie, "hosted_bot_oauth_state"), null, "no sign-in may be started");
    }
    for (const site of ["same-origin", "none", ""]) {
      const served = await start(site);
      assert.equal(served.status, 302, `a navigation with Sec-Fetch-Site "${site}" must be served`);
    }
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("a registration the hosted service rejects refuses the token that was sent and switches off what the setup enabled", async () => {
  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const mentatPort = await getFreePort();
  const OWNED_GUILD = "333333333333333333";
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-register-revoke-"));
  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    MENTAT_BACKEND_REGISTER_URL: `http://127.0.0.1:${mentatPort}/api/consoles/register`
  });
  const discordServer = await startHostedBotFakeDiscord(discordPort, {
    guilds: [{ id: OWNED_GUILD, name: "Owned Alpha", owner: true }]
  });
  const mentat = await startFakeMentatBackend(mentatPort, { status: 403 });
  try {
    await waitForHealth(consolePort);
    const session = await loginAsOwner(consolePort);
    await enableHostedDeployment(consolePort, session);
    const handleCookie = await completeHostedBotOAuth(consolePort, session);
    const register = await api(consolePort, "/api/integrations/discord/hosted-bot/register", {
      method: "POST",
      cookie: `${session.cookie}; hosted_bot_registration_handle=${handleCookie}`,
      csrf: session.csrf,
      body: { guildId: OWNED_GUILD, consoleUrl: "https://console.example.test" }
    });
    assert.equal(register.status, 502);
    // The hosted setup was all that had enabled the adapter, so it is switched
    // off again and there is no token to regenerate.
    const { error } = await register.json();
    assert.match(error, /setup was reset/);
    assert.doesNotMatch(error, /Regenerate Token/);
    const [forwarded] = mentat.requests();
    const health = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/health`, { headers: { authorization: `Bearer ${forwarded.adapterToken}` } });
    assert.notEqual(health.status, 200, "the token that was sent must no longer work");
    const settings = await (await api(consolePort, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(settings.enabled, false);
    assert.equal(settings.tokenConfigured, false);
    assert.equal(settings.deploymentChoice, null);
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    await closeServer(mentat.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// --- A console that never enabled the adapter: the registration does it ---
//
// Picking Hosted Bot in the wizard saves nothing, so the first time the adapter
// is enabled and its token minted is the registration itself (the Manual
// Connection's Authorize records only the hosted choice).

async function chooseHostedOnly(port, session) {
  const res = await api(port, "/api/settings/discord-bot/choice", { method: "POST", cookie: session.cookie, csrf: session.csrf, body: { deploymentChoice: "hosted" } });
  assert.equal(res.status, 200);
  const state = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
  assert.equal(state.enabled, false, "choosing hosted must not enable the adapter");
  assert.equal(state.tokenConfigured, false, "choosing hosted must not mint a token");
}

async function withFreshHostedConsole(label, mentatOptions, check) {
  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const mentatPort = await getFreePort();
  const OWNED_GUILD = "333333333333333333";
  const tempDir = mkdtempSync(join(tmpdir(), `hosted-bot-routes-e2e-fresh-${label}-`));
  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    MENTAT_BACKEND_REGISTER_URL: `http://127.0.0.1:${mentatPort}/api/consoles/register`
  });
  const discordServer = await startHostedBotFakeDiscord(discordPort, { guilds: [{ id: OWNED_GUILD, name: "Owned Alpha", owner: true }] });
  const mentat = await startFakeMentatBackend(mentatPort, mentatOptions);
  try {
    await waitForHealth(consolePort);
    const session = await loginAsOwner(consolePort);
    await chooseHostedOnly(consolePort, session);
    const handleCookie = await completeHostedBotOAuth(consolePort, session);
    const register = await api(consolePort, "/api/integrations/discord/hosted-bot/register", {
      method: "POST",
      cookie: `${session.cookie}; hosted_bot_registration_handle=${handleCookie}`,
      csrf: session.csrf,
      body: { guildId: OWNED_GUILD, guildName: "Owned Alpha", consoleUrl: "https://console.example.test" }
    });
    const settings = async () => (await api(consolePort, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    await check({ consolePort, tempDir, register, mentat, settings });
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    await closeServer(mentat.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
}

test("hosted-bot/register enables the adapter and mints the token it sends when the console had not enabled it yet", async () => {
  await withFreshHostedConsole("success", { status: 200, body: { ok: true } }, async ({ consolePort, register, mentat, settings }) => {
    assert.equal(register.status, 200);
    assert.deepEqual(await register.json(), { ok: true });
    const [forwarded] = mentat.requests();
    assert.ok(forwarded.adapterToken, "the registration must carry a real token");
    const state = await settings();
    assert.equal(state.enabled, true);
    assert.equal(state.tokenConfigured, true);
    assert.equal(state.deploymentChoice, "hosted");
    assert.equal(state.hostedBotConnectedGuildName, "Owned Alpha");
    const health = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/health`, { headers: { authorization: `Bearer ${forwarded.adapterToken}` } });
    assert.equal(health.status, 200, "the token that was sent must be the live one");
    // The actor holds no role, so past the server check readiness stops at the role check.
    const readinessFor = async (guildId) => {
      const res = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/readiness`, {
        method: "POST",
        headers: { authorization: `Bearer ${forwarded.adapterToken}`, "content-type": "application/json" },
        body: JSON.stringify({ actor: { guildId, channelId: "1", userId: USER_ID, username: "tester", roleIds: [] } })
      });
      return { status: res.status, code: (await res.json()).code };
    };
    assert.deepEqual(await readinessFor(HOME_GUILD), { status: 403, code: "guild_mismatch" }, "another server must be refused");
    assert.deepEqual(await readinessFor(forwarded.guildId), { status: 403, code: "not_authorized" }, "the registered server must reach the role check");
  });
});

test("a registration the hosted service rejects leaves a console that had not enabled the adapter as it was", async () => {
  await withFreshHostedConsole("rejected", { status: 403 }, async ({ tempDir, register, mentat, settings }) => {
    assert.equal(register.status, 502);
    const { error } = await register.json();
    assert.doesNotMatch(error, /Regenerate Token/, "there is no token to regenerate: the setup was reset");
    assert.match(error, /setup was reset/);
    assert.equal(mentat.hits(), 1);
    const state = await settings();
    assert.equal(state.enabled, false, "the adapter this registration enabled must be off again");
    assert.equal(state.tokenConfigured, false);
    assert.equal(state.deploymentChoice, null);
    assert.equal(state.hostedBotConnectedGuildId, null);
    assert.equal(existsSync(join(tempDir, "runtime", "secrets", "discord-adapter-token.txt")), false, "the token must be deleted");
  });
});

// A second registration while one is in progress (a double click, a second tab) must not
// run: both would enable the adapter, mint and share its token, and a failure of one would
// pull the adapter out from under the other.
test("hosted-bot/register refuses a second registration while one is in progress, and sends the hosted service one request", async () => {
  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const mentatPort = await getFreePort();
  const OWNED_GUILD = "333333333333333333";
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-bot-routes-e2e-register-concurrent-"));
  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id",
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    MENTAT_BACKEND_REGISTER_URL: `http://127.0.0.1:${mentatPort}/api/consoles/register`
  });
  const discordServer = await startHostedBotFakeDiscord(discordPort, { guilds: [{ id: OWNED_GUILD, name: "Owned Alpha", owner: true }] });
  const mentat = await startFakeMentatBackend(mentatPort, { status: 200, body: { ok: true }, delayMs: 1500 });
  try {
    await waitForHealth(consolePort);
    const session = await loginAsOwner(consolePort);
    await chooseHostedOnly(consolePort, session);
    const handleCookie = await completeHostedBotOAuth(consolePort, session);
    const send = () => api(consolePort, "/api/integrations/discord/hosted-bot/register", {
      method: "POST",
      cookie: `${session.cookie}; hosted_bot_registration_handle=${handleCookie}`,
      csrf: session.csrf,
      body: { guildId: OWNED_GUILD, guildName: "Owned Alpha", consoleUrl: "https://console.example.test" }
    });
    const first = send();
    for (let i = 0; i < 100 && mentat.hits() < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(mentat.hits(), 1, "the first registration is waiting on the hosted service");

    const second = await send();
    assert.equal(second.status, 409);
    assert.match((await second.json()).error, /already in progress/i);

    const firstResult = await first;
    assert.equal(firstResult.status, 200);
    assert.equal(mentat.hits(), 1, "only one registration reached the hosted service");
    const state = await (await api(consolePort, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(state.enabled, true);
    assert.equal(state.hostedBotConnectedGuildName, "Owned Alpha");

    // The guard is released when the registration ends: a later one gets past it (the
    // registration handle is spent, so it fails for that reason, not with a 409).
    const third = await send();
    assert.notEqual(third.status, 409);
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    await closeServer(mentat.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});
