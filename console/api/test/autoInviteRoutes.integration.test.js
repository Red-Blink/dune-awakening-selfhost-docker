// Exercises the fully-automated auto-invite routes over a real HTTP request
// through the real server.js entrypoint -- same discipline as
// hostedBotRegistrationRoutes.integration.test.js for the manual
// registration flow's hosted-bot OAuth routes, whose fake-listener /
// cookie-extraction helpers this file mirrors rather than re-deriving.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { SYNTHETIC_DISCORD_ID } from "../test-support/syntheticIds.js";

const apiRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const ADMIN_PASSWORD = "correct-password";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = createTcpServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on("error", reject);
  });
}

// Fake mentat-link /auto-invite/start proxy -- a real, local, listening
// server standing in for the hosted bot service via the
// MENTAT_LINK_AUTO_INVITE_START_URL test-only env override (config.js).
// `state` is deliberately the caller-controlled knob under test: the state
// value mentat "mints" and hands back to Core, which Core must then record
// verbatim (autoInvite.js's own documented reasoning for why issue() takes
// mentat's state as input rather than minting a second one).
function startFakeMentatLinkStart(port, { status = 200, state = "mentat-minted-state", body } = {}) {
  let hitCount = 0;
  const requests = [];
  const server = createServer((req, res) => {
    hitCount += 1;
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      requests.push(JSON.parse(raw || "{}"));
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body !== undefined ? body : { state }));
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

function startConsole(port, tempDir, extraEnv = {}, nodeArgs = []) {
  const child = spawn(process.execPath, [...nodeArgs, "server.js"], {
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

function api(port, path, { method, cookie, csrf, body, extraCookie } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = `asc_session=${cookie}${extraCookie ? `; ${extraCookie}` : ""}`;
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

test("POST /api/integrations/discord/hosted-bot/auto-invite/start requires a real session (401 unauthenticated)", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-unauth-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", { method: "POST", body: { consoleUrl: "https://console.example.test" } });
    assert.equal(res.status, 401, "an unauthenticated request must never reach the route handler");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST .../auto-invite/start is owner-only -- an admin-tier session gets a real 403, and mentat-link records zero hits", async () => {
  // Reuses the exact admin-tier-via-bot-handoff harness already proven in
  // hostedBotRegistrationRoutes.integration.test.js's own analogous test,
  // rather than re-deriving a second way to mint an admin session.
  const { createServer: createHttpServer } = await import("node:http");
  const { signPayload } = await import("../src/integrations/discord/handoff.js");
  const HOME_GUILD = "111111111111111111";
  const USER_ID = "222222222222222222";
  const HANDOFF_SECRET = "e2e-handoff-shared-secret";

  const consolePort = await getFreePort();
  const discordPort = await getFreePort();
  const botPort = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-admin403-"));

  const discordServer = await new Promise((resolve) => {
    const server = createHttpServer((req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/oauth2/token") {
        let body = "";
        req.on("data", (c) => { body += c; });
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
        res.end(JSON.stringify([{ id: HOME_GUILD }]));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
    server.listen(discordPort, "127.0.0.1", () => resolve(server));
  });
  const botServer = await new Promise((resolve) => {
    const server = createHttpServer((req, res) => {
      if (new URL(req.url, "http://localhost").pathname === "/resolve-console-tier") {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
          const { userId, guildId } = JSON.parse(body || "{}");
          const payload = { userId, guildId, tier: "admin", ts: Date.now() };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ...payload, signature: signPayload(payload, HANDOFF_SECRET) }));
        });
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
    server.listen(botPort, "127.0.0.1", () => resolve(server));
  });
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort);

  const console_ = startConsole(consolePort, tempDir, {
    DISCORD_OAUTH_CLIENT_ID: "client-id",
    DISCORD_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_OAUTH_REDIRECT_URI: `http://127.0.0.1:${consolePort}/api/auth/discord/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
    DISCORD_HOME_GUILD_ID: HOME_GUILD,
    DISCORD_BOT_HANDOFF_SECRET: HANDOFF_SECRET,
    DISCORD_BOT_HANDOFF_URL: `http://127.0.0.1:${botPort}`,
    DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP: "",
    DISCORD_OAUTH_OWNER_ALLOWLIST: "",
    // This admin signs in without Discord two-factor, which the default now requires.
    DISCORD_OAUTH_REQUIRE_MFA_TIERS: "none",
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`
  });
  try {
    await waitForHealth(consolePort);
    const start = await fetch(`http://127.0.0.1:${consolePort}/api/auth/discord/start`, { redirect: "manual" });
    const pendingStateValue = cookieFrom(start.headers.getSetCookie() || [], "__Secure-discord_oauth_state");
    const callback = await fetch(
      `http://127.0.0.1:${consolePort}/api/auth/discord/callback?code=validcode&state=${encodeURIComponent(pendingStateValue)}`,
      { redirect: "manual", headers: { cookie: `__Secure-discord_oauth_state=${pendingStateValue}` } }
    );
    const sessionValue = cookieFrom(callback.headers.getSetCookie(), "asc_session");
    assert.ok(sessionValue, "callback must mint a real session cookie");

    const response = await fetch(`http://127.0.0.1:${consolePort}/api/integrations/discord/hosted-bot/auto-invite/start`, {
      method: "POST",
      headers: { cookie: `asc_session=${sessionValue}`, "content-type": "application/json" },
      body: JSON.stringify({ consoleUrl: "https://console.example.test" })
    });
    assert.equal(response.status, 403, "an admin-tier session must be rejected over the wire -- the auto-invite flow is owner-only, matching the manual registration flow's own gating");
    assert.equal(mentatLink.hits(), 0, "the IAM gate must reject before the route body ever runs, so mentat-link must never see a request");

    // Self Hosted ends a hosted connection at the service, so it is owner-only on each route that takes it.
    const { csrfToken } = await (await api(consolePort, "/api/auth/state", { cookie: sessionValue })).json();
    assert.ok(csrfToken, "without the CSRF token every POST would be a 403");
    const owner = await loginAsOwner(consolePort);
    for (const route of ["choice", "role-ids", "enable"]) {
      const request = { body: { deploymentChoice: "self-hosted" } };
      const path = `/api/settings/discord-bot/${route}`;
      assert.equal((await api(consolePort, path, { cookie: sessionValue, csrf: csrfToken, ...request })).status, 403, `${route} as Admin`);
      assert.equal((await api(consolePort, path, { cookie: owner.cookie, csrf: owner.csrf, ...request })).status, 200, `${route} as Owner`);
    }
  } finally {
    await stopProcess(console_.child);
    await closeServer(discordServer);
    await closeServer(botServer);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST .../auto-invite/start rejects a non-https consoleUrl with 400 before ever calling mentat-link", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-nonhttps-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`
  });
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort);
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "http://insecure.example.com" }
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error || "", /https/i);
    assert.equal(mentatLink.hits(), 0, "an invalid consoleUrl must be rejected before any outbound call to mentat-link");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST .../auto-invite/start rejects a malformed consoleUrl with 400", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-malformed-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "not a url" }
    });
    assert.equal(res.status, 400);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST .../auto-invite/start succeeds end-to-end: silently enables the hosted adapter, forwards consoleUrl+adapterToken to mentat-link, and returns a real Discord authorizeUrl", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-success-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`,
    AUTO_INVITE_DISCORD_REDIRECT_URI: "https://hosted.example.test/api/consoles/auto-invite/callback"
  });
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort, { state: "real-mentat-state-value" });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);

    // Deliberately never called POST /api/settings/discord-bot/enable first
    // -- this route must silently enable the hosted deployment + mint an
    // adapter token on its own, so an operator never has to visit a separate
    // screen first.
    const consoleUrl = "https://console.example.test";
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl }
    });
    assert.equal(res.status, 200, "must succeed on a fresh console with no prior hosted-bot setup");
    const body = await res.json();
    assert.match(body.authorizeUrl || "", /^https:\/\/discord\.com\/oauth2\/authorize/);
    const authorizeUrl = new URL(body.authorizeUrl);
    assert.equal(authorizeUrl.searchParams.get("state"), "real-mentat-state-value", "must use mentat's own minted state, not a fresh one of Core's own");
    assert.equal(authorizeUrl.searchParams.get("redirect_uri"), "https://hosted.example.test/api/consoles/auto-invite/callback");

    const stateCookie = cookieFrom(res.headers.getSetCookie() || [], "auto_invite_state");
    assert.equal(stateCookie, "real-mentat-state-value", "the state cookie must carry the exact same value that round-trips through Discord and back");

    assert.equal(mentatLink.hits(), 1);
    const [forwarded] = mentatLink.requests();
    assert.equal(forwarded.consoleUrl, consoleUrl);
    assert.ok(forwarded.adapterToken, "must forward a real, freshly-minted adapter token");

    // Confirm the silent-enable side effect actually took -- a subsequent /api/settings/discord-bot read must reflect
    // deploymentChoice: hosted and tokenConfigured: true.
    const settingsState = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(settingsState.deploymentChoice, "hosted");
    assert.equal(settingsState.tokenConfigured, true);
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// Regression guard: tokenConfigured and role-ID
// configuration are independent env vars -- an operator can have real
// role IDs already set via the documented legacy env-var path
// (discordRoleMappingFromEnv()) while never having minted a hosted-bot
// adapter token. The silent-enable step above must never destroy that
// existing configuration just because it's minting a token for the
// first time.
test("POST .../auto-invite/start preserves an operator's existing role-ID configuration when silently minting a first-time adapter token", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-preserve-roles-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`,
    // Real, pre-existing role-ID configuration -- deliberately NOT going
    // through POST /api/settings/discord-bot/enable first, matching the
    // documented legacy path where these were hand-set in .env before the
    // hosted-bot adapter token ever existed.
    DISCORD_PLAYER_ROLE_IDS: "111111111111111111",
    DISCORD_MODERATOR_ROLE_IDS: "222222222222222222",
    DISCORD_ADMIN_ROLE_IDS: "333333333333333333"
  });
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort);
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);

    const before = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(before.tokenConfigured, false, "sanity check: no adapter token minted yet");
    assert.deepEqual(before.roleIds, { player: ["111111111111111111"], moderator: ["222222222222222222"], admin: ["333333333333333333"] });

    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
    });
    assert.equal(res.status, 200, "the route must still succeed while minting the first-time token");

    const after = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(after.tokenConfigured, true, "a token must now be minted");
    assert.deepEqual(
      after.roleIds,
      { player: ["111111111111111111"], moderator: ["222222222222222222"], admin: ["333333333333333333"] },
      "the operator's pre-existing role-ID configuration must survive the silent first-time token mint, not be wiped to empty"
    );
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST .../auto-invite/start returns 502 when mentat-link is unreachable, and never mints a pending state for it", async () => {
  const port = await getFreePort();
  const unreachablePort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-unreachable-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${unreachablePort}/api/consoles/auto-invite/start`
  });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
    });
    assert.equal(res.status, 502);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST .../auto-invite/start returns 502 when mentat-link rejects the request", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-rejected-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`
  });
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort, { status: 401, body: { error: "bad proxy secret" } });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
    });
    assert.equal(res.status, 502);
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST .../auto-invite/start returns 502 when mentat-link's response body has no usable state", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-badbody-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`
  });
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort, { body: { unexpected: "shape" } });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
    });
    assert.equal(res.status, 502);
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// The browser runs a page's inline script only if the response's policy names
// its hash. Type="application/json" blocks are data and are never run.
function assertInlineScriptPermitted(response, page) {
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(scripts.length, 1, "the page must carry exactly one script");
  const hash = createHash("sha256").update(scripts[0], "utf8").digest("base64");
  const directive = (response.headers.get("content-security-policy") || "").split(";").map((part) => part.trim()).find((part) => part.startsWith("script-src "));
  assert.equal(directive, `script-src 'self' 'sha256-${hash}'`);
}

test("GET .../auto-invite/complete requires a session (401 for a browser navigation without one)", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-complete-noauth-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    // Deliberately no asc_session cookie at all. This route sits alongside
    // the IAM-gated routes in server.js's central dispatch, so unlike a
    // typical "public" route it DOES pass through requireAuth()+evaluate()
    // -- the real question this test locks in is what actually happens.
    const res = await fetch(`http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/auto-invite/complete?state=x&ok=true`, { redirect: "manual" });
    assert.equal(res.status, 401, "an unauthenticated top-level navigation to this route is rejected the same way every other IAM-gated route is");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../auto-invite/complete rejects a state/cookie mismatch with 400 and clears the state cookie", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-complete-mismatch-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await fetch(`http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/auto-invite/complete?state=bogus-state&ok=true`, {
      redirect: "manual",
      headers: { cookie: `asc_session=${session.cookie}; auto_invite_state=bogus-state` }
    });
    assert.equal(res.status, 400, "an unrecognized state must be rejected -- no real /start call ever issued this state");
    assertInlineScriptPermitted(res, await res.text());
    assert.match(res.headers.get("content-type") || "", /text\/html/, "this is a top-level browser navigation, must return real HTML");
    const cleared = (res.headers.getSetCookie() || []).some((c) => c.startsWith("auto_invite_state=;"));
    assert.ok(cleared, "the auto_invite_state cookie must be cleared on a failed consume");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("auto-invite/start -> auto-invite/complete round trip succeeds and renders the real outcome on the return page, without touching persistHostedBotConnectedGuild", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-roundtrip-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`
  });
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort, { state: "roundtrip-state-value" });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);

    const start = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
    });
    assert.equal(start.status, 200);
    const stateCookie = cookieFrom(start.headers.getSetCookie() || [], "auto_invite_state");
    assert.equal(stateCookie, "roundtrip-state-value");

    // Simulates mentat-link's own bounce page performing a top-level
    // navigation back to this exact route with the signed-and-verified
    // outcome fields as query params -- Core's own job here is just to
    // consume its own double-submit state cookie and hand the outcome to
    // the popup's opener; the actual signature verification already
    // happened on mentat-link's side (see that repo's return.js), which is
    // out of scope for THIS integration test.
    const complete = await fetch(
      `http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/auto-invite/complete?state=${encodeURIComponent(stateCookie)}&ok=true&guildName=${encodeURIComponent("Fleetyard")}&reclaimed=false&confirmationId=confirmation-xyz`,
      { redirect: "manual", headers: { cookie: `asc_session=${session.cookie}; auto_invite_state=${stateCookie}` } }
    );
    assert.equal(complete.status, 200);
    const text = await complete.text();
    assertInlineScriptPermitted(complete, text);
    assert.match(text, /Request sent — check Discord to confirm the connection\./);
    assert.match(text, /"guildName":"Fleetyard"/);
    assert.match(text, /"ok":true/);
    assert.match(text, /"confirmationId":"confirmation-xyz"/);
    const clearedState = (complete.headers.getSetCookie() || []).some((c) => c.startsWith("auto_invite_state=;"));
    assert.ok(clearedState, "the now-consumed auto_invite_state cookie must be cleared");
    // On a real ok:true outcome with a confirmationId, /complete must set
    // the double-submit cookie the /confirmation-status route requires.
    const confirmationIdCookie = cookieFrom(complete.headers.getSetCookie() || [], "auto_invite_confirmation_id");
    assert.equal(confirmationIdCookie, "confirmation-xyz");

    // ok:true here means "staged and owner notified," not "connected" --
    // this route must never mark the guild as connected on its own (mirrored
    // in server.js's own comment at this route). A subsequent read of the
    // persisted hosted-bot connection state must show it untouched.
    const settingsState = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(settingsState.hostedBotConnection?.guildId, undefined, "auto-invite/complete must never itself persist a connected guild");

    // The state must be genuinely single-use -- replaying the exact same
    // completed URL a second time must fail, matching the manual
    // registration flow's own single-use pending-registration-handle
    // guarantee.
    const replay = await fetch(
      `http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/auto-invite/complete?state=${encodeURIComponent(stateCookie)}&ok=true`,
      { redirect: "manual", headers: { cookie: `asc_session=${session.cookie}; auto_invite_state=${stateCookie}` } }
    );
    assert.equal(replay.status, 400, "a state can never be consumed twice");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("auto-invite/complete renders ok:false with the caller's reason when mentat's own bounce reports a failure", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-failure-outcome-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`
  });
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort, { state: "failure-state-value" });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const start = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
    });
    const stateCookie = cookieFrom(start.headers.getSetCookie() || [], "auto_invite_state");

    const complete = await fetch(
      `http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/auto-invite/complete?state=${encodeURIComponent(stateCookie)}&ok=false&reason=owner_changed`,
      { redirect: "manual", headers: { cookie: `asc_session=${session.cookie}; auto_invite_state=${stateCookie}` } }
    );
    assert.equal(complete.status, 200, "a signaled ok:false outcome still gets a normal 200 render -- the 400 status is reserved for THIS route's own state-consume failure, not an upstream-reported failure");
    const text = await complete.text();
    assertInlineScriptPermitted(complete, text);
    assert.match(text, /Could not connect\. Check the console for details\./);
    assert.match(text, /"ok":false/);
    assert.match(text, /"reason":"owner_changed"/);
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// ─── GET /api/integrations/discord/hosted-bot/auto-invite/confirmation-status
// The completion-signal poll: without this route, Core would have no way
// to learn whether/when the Discord owner actually confirmed. ──────────

// Fake mentat-link /confirmation-status proxy, mirroring
// startFakeMentatLinkStart()'s own pattern above.
function startFakeMentatLinkConfirmationStatus(port, { status = 200, body = { status: "pending" } } = {}) {
  let hitCount = 0;
  const requestUrls = [];
  const server = createServer((req, res) => {
    hitCount += 1;
    requestUrls.push(req.url);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, hits: () => hitCount, urls: () => requestUrls })));
}

test("GET .../auto-invite/confirmation-status requires a real session (401 unauthenticated)", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-confirmation-status-noauth-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const res = await fetch(`http://127.0.0.1:${port}/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=x`, { redirect: "manual" });
    assert.equal(res.status, 401);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../auto-invite/confirmation-status requires the confirmationId query param (400, never calls mentat-link)", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-confirmation-status-missing-id-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/confirmation-status`
  });
  const mentatLink = await startFakeMentatLinkConfirmationStatus(mentatLinkPort);
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status", { cookie: session.cookie });
    assert.equal(res.status, 400);
    assert.equal(mentatLink.hits(), 0, "a missing confirmationId must never reach mentat-link at all");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// A valid session alone is not enough to trust an arbitrary
// caller-supplied confirmationId -- persisting the wrong guild has a real,
// if narrow, blast radius. These two tests lock in the double-submit-cookie
// protection.
test("GET .../auto-invite/confirmation-status rejects a confirmationId with no matching cookie at all (403), never reaching mentat-link", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-confirmation-status-no-cookie-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/confirmation-status`
  });
  const mentatLink = await startFakeMentatLinkConfirmationStatus(mentatLinkPort, { body: { status: "confirmed", guildId: "999999999999999999", guildName: "Attacker Guild" } });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    // A valid session, but this browser never went through /complete for
    // this (or any) confirmationId -- no auto_invite_confirmation_id
    // cookie at all, simulating an attacker-crafted link/CSRF attempt.
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=attacker-chosen-id", { cookie: session.cookie });
    assert.equal(res.status, 403);
    assert.equal(mentatLink.hits(), 0, "an unverified confirmationId must never even reach mentat-link");

    const settings = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(settings.hostedBotConnectedGuildId, null, "nothing must be persisted from an unverified request");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../auto-invite/confirmation-status rejects a confirmationId that does NOT match the double-submit cookie (403) -- the actual CSRF-style attack this fix closes", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-confirmation-status-mismatch-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/confirmation-status`
  });
  const mentatLink = await startFakeMentatLinkConfirmationStatus(mentatLinkPort, { body: { status: "confirmed", guildId: "999999999999999999", guildName: "Attacker Guild" } });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    // This browser DID legitimately go through /complete for its OWN
    // confirmationId ("real-own-id") -- but the request here asks about a
    // DIFFERENT one ("attacker-chosen-id"), exactly what an attacker
    // exploiting a leaked/staged confirmationId would attempt against a
    // logged-in operator's browser.
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=attacker-chosen-id", {
      cookie: session.cookie,
      extraCookie: "auto_invite_confirmation_id=real-own-id"
    });
    assert.equal(res.status, 403);
    assert.equal(mentatLink.hits(), 0);
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../auto-invite/confirmation-status forwards confirmationId to mentat-link and returns its status verbatim when still pending", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-confirmation-status-pending-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/confirmation-status`
  });
  const mentatLink = await startFakeMentatLinkConfirmationStatus(mentatLinkPort, { body: { status: "pending" } });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc123", { cookie: session.cookie, extraCookie: "auto_invite_confirmation_id=abc123" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "pending");
    assert.equal(mentatLink.hits(), 1);
    assert.match(mentatLink.urls()[0], /confirmationId=abc123/);
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// The closing test for this flow -- the console actually learning a
// connection succeeded, and persisting it the same way the manual
// registration flow's own /register route does.
test("GET .../auto-invite/confirmation-status persists the connected guild via persistHostedBotConnectedGuild when mentat-link reports confirmed", async () => {
  await withSharedToken("persist", { returned: true, confirmation: { status: "confirmed", guildId: "111111111111111111", guildName: "Fleetyard" } }, async ({ call }) => {
    const res = await call("/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc123", { extraCookie: "auto_invite_confirmation_id=abc123" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "confirmed");
    assert.equal(body.guildName, "Fleetyard");

    // The real assertion: this actually reached persistHostedBotConnectedGuild(),
    // reflected on a subsequent settings read -- the console actually
    // learning that the connection succeeded.
    const settings = await (await call("/api/settings/discord-bot")).json();
    assert.equal(settings.hostedBotConnectedGuildId, "111111111111111111");
    assert.equal(settings.hostedBotConnectedGuildName, "Fleetyard");
  });
});

// guildId (unlike guildName) is not independently verified by Core before it
// reaches persistHostedBotConnectedGuild() -- this route sources guildId
// from a response Core doesn't re-verify, so a compromised/buggy/MITM'd
// mentat-link could otherwise inject a malicious guildId into the same
// .env-write/shell-source path guildName is already hardened against.
test("GET .../auto-invite/confirmation-status does NOT persist a malformed (non-snowflake) guildId from mentat-link", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-confirmation-status-bad-guildid-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/confirmation-status`
  });
  const mentatLink = await startFakeMentatLinkConfirmationStatus(mentatLinkPort, { body: { status: "confirmed", guildId: "not-a-real-snowflake-$(evil)", guildName: "Fleetyard" } });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc123", { cookie: session.cookie, extraCookie: "auto_invite_confirmation_id=abc123" });
    assert.equal(res.status, 200, "the poll response itself is still returned normally to the frontend");

    const settings = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(settings.hostedBotConnectedGuildId, null, "a malformed guildId must never be persisted, regardless of what mentat-link claims");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// A guildId check built on validateDiscordRoleIds() would accept
// comma-separated role-ID LISTS -- "11111111111111111,
// 22222222222222222" (two valid-looking snowflakes) would pass it, even
// though a guildId must be exactly one. The malformed-non-digit test above
// would NOT catch this (that string fails such a check too); this test
// covers that gap.
test("GET .../auto-invite/confirmation-status does NOT persist a comma-separated guildId from mentat-link", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-confirmation-status-comma-guildid-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/confirmation-status`
  });
  const mentatLink = await startFakeMentatLinkConfirmationStatus(mentatLinkPort, { body: { status: "confirmed", guildId: "111111111111111111,222222222222222222", guildName: "Fleetyard" } });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc123", { cookie: session.cookie, extraCookie: "auto_invite_confirmation_id=abc123" });
    assert.equal(res.status, 200, "the poll response itself is still returned normally to the frontend");

    const settings = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(settings.hostedBotConnectedGuildId, null, "a comma-separated guildId must never be persisted -- a guildId is exactly one snowflake, not a list");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../auto-invite/confirmation-status does NOT persist anything when the status is denied/pending/not_found", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-confirmation-status-denied-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/confirmation-status`
  });
  const mentatLink = await startFakeMentatLinkConfirmationStatus(mentatLinkPort, { body: { status: "denied" } });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc123", { cookie: session.cookie, extraCookie: "auto_invite_confirmation_id=abc123" });
    const body = await res.json();
    assert.equal(body.status, "denied");

    const settings = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(settings.hostedBotConnectedGuildId, null, "a denied outcome must never persist a connected guild");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET .../auto-invite/confirmation-status returns 502 when mentat-link is unreachable", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-confirmation-status-unreachable-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/confirmation-status`
  });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc123", { cookie: session.cookie, extraCookie: "auto_invite_confirmation_id=abc123" });
    assert.equal(res.status, 502);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

function auditRows(tempDir) {
  try {
    return readFileSync(join(tempDir, "runtime", "generated", "web-admin-audit.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

const adapterTokenPath = (tempDir) => join(tempDir, "runtime", "secrets", "discord-adapter-token.txt");

for (const [outcome, response] of [
  ["is unreachable", null],
  ["rejects the request", { status: 401, body: { error: "refused" } }],
  ["answers without a state", { body: { unexpected: "shape" } }]
]) {
  test(`a failed .../auto-invite/start leaves a fresh console as it was, and audits what it did (service ${outcome})`, async () => {
    const port = await getFreePort();
    const mentatLinkPort = await getFreePort();
    const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-rollback-"));
    const console_ = startConsole(port, tempDir, {
      MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`,
      DISCORD_PLAYER_ROLE_IDS: "111111111111111111"
    });
    const mentatLink = response ? await startFakeMentatLinkStart(mentatLinkPort, response) : null;
    try {
      await waitForHealth(port);
      const session = await loginAsOwner(port);
      const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
        method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
      });
      assert.equal(res.status, 502);

      const settings = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
      assert.equal(settings.enabled, false, "the adapter this attempt enabled must be disabled again");
      assert.equal(settings.tokenConfigured, false);
      assert.equal(settings.deploymentChoice, null);
      assert.deepEqual(settings.roleIds.player, ["111111111111111111"], "role IDs are kept");
      assert.equal(existsSync(adapterTokenPath(tempDir)), false, "the minted token must be deleted");

      const rows = auditRows(tempDir);
      const details = (action) => rows.filter((row) => row.action === action).map((row) => row.detail);
      // The audit log redacts any field named after a token, this flag included.
      assert.deepEqual(details("settings.discord-bot.enable").map((detail) => detail.tokenMinted), ["<redacted>"]);
      assert.deepEqual(details("settings.discord-bot.choice-updated").map((detail) => detail.deploymentChoice), ["hosted", null]);
      assert.equal(details("settings.discord-bot.disabled").length, 1);
      assert.equal(details("hosted-bot.auto-invite.start").at(-1).ok, false);
    } finally {
      await stopProcess(console_.child);
      if (mentatLink) await closeServer(mentatLink.server);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
}

test("a second .../auto-invite/start is refused while one is still waiting for the service", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-overlap-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`
  });
  let answer;
  let received;
  const arrived = new Promise((resolve) => { received = resolve; });
  const held = createServer((req, res) => {
    req.resume();
    answer = () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ state: "held-state" })); };
    received();
  });
  await new Promise((resolve) => held.listen(mentatLinkPort, "127.0.0.1", resolve));
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const start = () => api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
    });
    const first = start();
    await arrived;
    assert.equal((await start()).status, 409);
    answer();
    assert.equal((await first).status, 200);
  } finally {
    await stopProcess(console_.child);
    await closeServer(held);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// ─── The adapter token sent to the hosted service stops working when a
// connection ends without being confirmed, or when the console leaves it. ───

// 200: a connected server is served. LIVE_UNCONNECTED: the token is in force, but no
// server is connected, so every request is refused. 401: the token was replaced.
const LIVE_UNCONNECTED = 403;
async function tokenStatus(port, token) {
  return (await fetch(`http://127.0.0.1:${port}/api/integrations/discord/health`, { headers: { authorization: `Bearer ${token}` } })).status;
}

const completeAttempt = (call) => call("/api/integrations/discord/hosted-bot/auto-invite/complete?state=token-state-value&ok=true&confirmationId=abc123", { extraCookie: "auto_invite_state=token-state-value" });

// roles: false leaves no role mapped, which is how the wizard's first step leaves
// the adapter: an attempt that ends then switches it off again.
async function withSharedToken(label, { confirmation = { status: "pending" }, confirmationHttpStatus = 200, nodeArgs = [], roles = true, operatorEnabled = false, returned = false } = {}, check) {
  const port = await getFreePort();
  const startPort = await getFreePort();
  const statusPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), `auto-invite-routes-e2e-token-${label}-`));
  const env = {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${startPort}/api/consoles/auto-invite/start`,
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `http://127.0.0.1:${statusPort}/api/consoles/auto-invite/confirmation-status`,
    ...(roles ? { DISCORD_PLAYER_ROLE_IDS: "111111111111111111" } : {})
  };
  let console_ = startConsole(port, tempDir, env, nodeArgs);
  const startService = await startFakeMentatLinkStart(startPort, { state: "token-state-value" });
  const statusService = await startFakeMentatLinkConfirmationStatus(statusPort, { status: confirmationHttpStatus, body: confirmation });
  try {
    await waitForHealth(port);
    let session = await loginAsOwner(port);
    const call = (path, options = {}) => api(port, path, { cookie: session.cookie, csrf: session.csrf, ...options });
    // An operator who turned the adapter on themselves (no roles mapped) before choosing the hosted bot.
    // (Enabling with the hosted choice is the wizard's own enable; the operator enabled it as self-hosted first.)
    if (operatorEnabled) {
      assert.equal((await call("/api/settings/discord-bot/enable", { body: { deploymentChoice: "self-hosted" } })).status, 200);
      assert.equal((await call("/api/settings/discord-bot/choice", { body: { deploymentChoice: "hosted" } })).status, 200);
    }
    const restart = async () => {
      await stopProcess(console_.child);
      console_ = startConsole(port, tempDir, env, nodeArgs);
      await waitForHealth(port);
      session = await loginAsOwner(port);
    };
    const start = await call("/api/integrations/discord/hosted-bot/auto-invite/start", { body: { consoleUrl: "https://console.example.test" } });
    assert.equal(start.status, 200);
    const token = startService.requests()[0].adapterToken;
    assert.equal(await tokenStatus(port, token), LIVE_UNCONNECTED, "sanity check: the shared token is in force while the attempt is open");
    // The Discord window returns: the owner can now confirm.
    if (returned) assert.equal((await completeAttempt(call)).status, 200);
    await check({ port, tempDir, call, token, restart, statusService });
  } finally {
    await stopProcess(console_.child);
    await closeServer(startService.server);
    await closeServer(statusService.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const replacementAudits = (tempDir) => auditRows(tempDir).filter((row) => row.action === "settings.discord-bot.token-regenerated").map((row) => row.detail.reason);

for (const [route, body] of [
  ["/api/settings/discord-bot/choice", { deploymentChoice: "self-hosted" }],
  ["/api/settings/discord-bot/role-ids", { deploymentChoice: "self-hosted" }],
  ["/api/settings/discord-bot/enable", { deploymentChoice: "self-hosted" }]
]) {
  test(`switching to self-hosted through ${route} refuses the token sent to the hosted service`, async () => {
    await withSharedToken("switch", {}, async ({ port, tempDir, call, token }) => {
      const switched = await call(route, { body });
      assert.equal(switched.status, 200);
      assert.equal((await switched.json()).tokenReplaced, true);
      assert.equal(await tokenStatus(port, token), 401);
      assert.deepEqual(replacementAudits(tempDir), ["left_hosted_bot"]);
    });
  });
}

test("an attempt that comes back from the hosted service as failed refuses the token it sent", async () => {
  await withSharedToken("complete-failed", {}, async ({ port, tempDir, call, token }) => {
    const complete = await call("/api/integrations/discord/hosted-bot/auto-invite/complete?state=token-state-value&ok=false&reason=denied", { extraCookie: "auto_invite_state=token-state-value" });
    assert.equal(complete.status, 200);
    assert.equal(await tokenStatus(port, token), 401);
    assert.deepEqual(replacementAudits(tempDir), ["hosted_bot_attempt_unconfirmed"]);
  });
});

test("a completion request with an unknown state leaves the token alone", async () => {
  await withSharedToken("complete-unknown", {}, async ({ port, call, token }) => {
    const complete = await call("/api/integrations/discord/hosted-bot/auto-invite/complete?state=unknown&ok=false", { extraCookie: "auto_invite_state=unknown" });
    assert.equal(complete.status, 400);
    assert.equal(await tokenStatus(port, token), LIVE_UNCONNECTED);
  });
});

for (const [status, expected] of [["denied", 401], ["owner_changed", 401], ["timed_out", 401], ["pending", LIVE_UNCONNECTED], ["not_found", LIVE_UNCONNECTED]]) {
  test(`a confirmation status of ${status} ${expected === 401 ? "refuses" : "keeps"} the shared token`, async () => {
    await withSharedToken(`status-${status}`, { returned: true, confirmation: { status } }, async ({ port, call, token }) => {
      const poll = await call("/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc123", { extraCookie: "auto_invite_confirmation_id=abc123" });
      assert.equal(poll.status, 200);
      assert.equal(await tokenStatus(port, token), expected);
    });
  });
}

test("a confirmed connection keeps its token, also when a later attempt is reported as denied", async () => {
  await withSharedToken("confirmed", { returned: true, confirmation: { status: "confirmed", guildId: "111111111111111111", guildName: "Fleetyard" } }, async ({ port, call, token }) => {
    await call("/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc123", { extraCookie: "auto_invite_confirmation_id=abc123" });
    assert.equal(await tokenStatus(port, token), 200);
    assert.equal((await call("/api/integrations/discord/hosted-bot/auto-invite/start", { body: { consoleUrl: "https://console.example.test" } })).status, 200);
    await call("/api/integrations/discord/hosted-bot/auto-invite/complete?state=token-state-value&ok=false&reason=denied", { extraCookie: "auto_invite_state=token-state-value" });
    assert.equal(await tokenStatus(port, token), 200);
  });
});

test("a failed attempt on an already enabled adapter replaces the token it sent and says so", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-token-enabled-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`
  });
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort, { status: 401 });
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const call = (path, body) => api(port, path, { cookie: session.cookie, csrf: session.csrf, body });
    const { token } = await (await call("/api/settings/discord-bot/enable", { deploymentChoice: "self-hosted" })).json();
    assert.equal(await tokenStatus(port, token), 200);

    const start = await call("/api/integrations/discord/hosted-bot/auto-invite/start", { consoleUrl: "https://console.example.test" });
    assert.equal(start.status, 502);
    assert.match((await start.json()).error, /select Self Hosted, then select Regenerate Token/, "Regenerate Token alone does not open the adapter for an own bot");
    assert.equal(await tokenStatus(port, token), 401);
    const settings = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(settings.enabled, true, "an adapter that was already enabled stays enabled");
    assert.equal(settings.deploymentChoice, "self-hosted");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// --- What an attempt that ends without a connection leaves behind ---

const abandonRoute = "/api/integrations/discord/hosted-bot/auto-invite/abandon";
// The browser that started an attempt holds its state cookie until the Discord window returns, then the
// confirmation cookie. The abandon route answers only to a browser that holds one of them.
const withStateCookie = { method: "POST", body: {}, extraCookie: "auto_invite_state=token-state-value" };
const withConfirmationCookie = { method: "POST", body: {}, extraCookie: "auto_invite_confirmation_id=abc123" };

// The adapter as the wizard's first step leaves it, once the attempt is over:
// off, no token, no choice, nothing marked as shared.
async function assertSetupUndone({ port, tempDir, call, token }) {
  assert.notEqual(await tokenStatus(port, token), 200, "the shared token must not work");
  const settings = await (await call("/api/settings/discord-bot")).json();
  assert.equal(settings.enabled, false);
  assert.equal(settings.tokenConfigured, false);
  assert.equal(settings.deploymentChoice, null);
  assert.equal(existsSync(adapterTokenPath(tempDir)), false, "the token file must be deleted");
  assert.doesNotMatch(readFileSync(join(tempDir, ".env"), "utf8"), /^DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED="?true"?$/m);
}

test("an attempt that fails on the hosted side switches off the adapter that the setup had enabled", async () => {
  await withSharedToken("failed-undo", { roles: false }, async (ctx) => {
    const { call, tempDir, token } = ctx;
    const complete = await call("/api/integrations/discord/hosted-bot/auto-invite/complete?state=token-state-value&ok=false&reason=discord_unreachable", { extraCookie: "auto_invite_state=token-state-value" });
    assert.equal(complete.status, 200);
    await assertSetupUndone(ctx);
    assert.deepEqual(replacementAudits(tempDir), ["hosted_bot_attempt_unconfirmed"]);
    const disabled = auditRows(tempDir).filter((row) => row.action === "settings.discord-bot.disabled").map((row) => row.detail.reason);
    assert.deepEqual(disabled, ["hosted_bot_attempt_unconfirmed"]);
    assert.notEqual(await tokenStatus(ctx.port, token), 200);
  });
});

test("an attempt that ends without a connection leaves an adapter with mapped roles enabled, with a new token", async () => {
  await withSharedToken("failed-keeps-roles", {}, async ({ port, call, tempDir, token }) => {
    await call("/api/integrations/discord/hosted-bot/auto-invite/complete?state=token-state-value&ok=false&reason=denied", { extraCookie: "auto_invite_state=token-state-value" });
    assert.equal(await tokenStatus(port, token), 401);
    const settings = await (await call("/api/settings/discord-bot")).json();
    assert.equal(settings.enabled, true);
    assert.equal(settings.tokenConfigured, true);
    assert.deepEqual(settings.roleIds.player, ["111111111111111111"]);
    assert.equal(auditRows(tempDir).filter((row) => row.action === "settings.discord-bot.disabled").length, 0);
  });
});

for (const status of ["denied", "owner_changed", "timed_out", "failed", "expired"]) {
  test(`a confirmation status of ${status} switches off the adapter that the setup had enabled`, async () => {
    await withSharedToken(`status-undo-${status}`, { returned: true, roles: false, confirmation: { status } }, async (ctx) => {
      const poll = await ctx.call(...confirmationPoll);
      assert.equal(poll.status, 200);
      assert.equal((await poll.json()).status, status);
      await assertSetupUndone(ctx);
    });
  });
}

test("the page's report that an attempt was abandoned replaces the token and switches off what the setup enabled", async () => {
  await withSharedToken("abandon", { roles: false }, async (ctx) => {
    const res = await ctx.call(abandonRoute, withStateCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, tokenReplaced: true, disabled: true });
    await assertSetupUndone(ctx);
    assert.deepEqual(replacementAudits(ctx.tempDir), ["hosted_bot_attempt_unconfirmed"]);
    const row = auditRows(ctx.tempDir).filter((entry) => entry.action === "hosted-bot.auto-invite.abandon").at(-1);
    assert.equal(row.detail.ok, true);
    assert.equal(row.detail.replaced, true);
    assert.equal(row.detail.disabled, true);
  });
});

test("reporting an abandoned attempt twice changes nothing the second time", async () => {
  await withSharedToken("abandon-twice", { roles: false }, async ({ call, tempDir }) => {
    assert.equal((await (await call(abandonRoute, withStateCookie)).json()).tokenReplaced, true);
    // The attempt is retired: the same browser asking again holds nothing live any more.
    const again = await call(abandonRoute, withStateCookie);
    assert.equal(again.status, 409);
    assert.deepEqual(replacementAudits(tempDir), ["hosted_bot_attempt_unconfirmed"]);
  });
});

test("an attempt that was abandoned cannot be completed afterwards", async () => {
  await withSharedToken("abandon-then-complete", { roles: false }, async ({ call }) => {
    assert.equal((await call(abandonRoute, withStateCookie)).status, 200);
    const late = await call("/api/integrations/discord/hosted-bot/auto-invite/complete?state=token-state-value&ok=true&confirmationId=abc123", { extraCookie: "auto_invite_state=token-state-value" });
    assert.equal(late.status, 400);
  });
});

// Another operator's pending attempt must not be ended by a caller that did not start it: an API key,
// a second browser or a script holds neither attempt cookie.
test("the abandon route refuses a caller that holds no attempt cookie and changes nothing", async () => {
  await withSharedToken("abandon-no-cookie", { roles: false }, async ({ port, call, token, tempDir }) => {
    for (const options of [{ method: "POST", body: {} }, { method: "POST", body: {}, extraCookie: "auto_invite_state=some-other-state" }]) {
      const res = await call(abandonRoute, options);
      assert.equal(res.status, 409);
      assert.match((await res.json()).error, /this browser/);
    }
    assert.equal(await tokenStatus(port, token), LIVE_UNCONNECTED, "the other operator's shared token keeps working");
    assert.equal((await (await call("/api/settings/discord-bot")).json()).enabled, true);
    assert.deepEqual(replacementAudits(tempDir), []);
    const row = auditRows(tempDir).filter((entry) => entry.action === "hosted-bot.auto-invite.abandon").at(-1);
    assert.equal(row.detail.ok, false);
    assert.equal(row.detail.reason, "no_attempt");
  });
});

for (const [label, confirmation] of [["no guild id", { status: "confirmed" }], ["an invalid guild id", { status: "confirmed", guildId: "not-a-guild;rm -rf" }]]) {
  test(`abandoning while the hosted service says confirmed with ${label} changes nothing and is not reported as confirmed`, async () => {
    await withSharedToken(`abandon-confirmed-bad-guild-${label.replaceAll(" ", "-")}`, { roles: false, confirmation }, async ({ port, call, token, tempDir }) => {
      const res = await call(abandonRoute, withConfirmationCookie);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, tokenReplaced: false, disabled: false, unverified: true });
      assert.equal(await tokenStatus(port, token), LIVE_UNCONNECTED, "a connection that may be real keeps its token");
      const settings = await (await call("/api/settings/discord-bot")).json();
      assert.equal(settings.enabled, true);
      assert.ok(!settings.hostedBotConnectedGuildId, "nothing was recorded as the connected server");
      assert.deepEqual(replacementAudits(tempDir), []);
    });
  });
}

test("reporting an abandoned attempt leaves a confirmed connection and its token alone", async () => {
  await withSharedToken("abandon-confirmed", { returned: true, roles: false, confirmation: confirmedGuild }, async ({ port, call, token, tempDir }) => {
    await call(...confirmationPoll);
    const res = await call(abandonRoute, withConfirmationCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, tokenReplaced: false, disabled: false, confirmed: true });
    assert.equal(await tokenStatus(port, token), 200);
    const settings = await (await call("/api/settings/discord-bot")).json();
    assert.equal(settings.enabled, true);
    assert.equal(settings.hostedBotConnectedGuildId, "111111111111111111");
    assert.deepEqual(replacementAudits(tempDir), []);
  });
});

test("abandoning while the hosted service already has the owner's confirmation records the connection and replaces nothing", async () => {
  await withSharedToken("abandon-hosted-confirmed", { returned: true, roles: false, confirmation: confirmedGuild }, async ({ port, call, token, tempDir, statusService }) => {
    // The page gave up (grace after the popup closed) before the console ever polled.
    const res = await call(abandonRoute, withConfirmationCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, tokenReplaced: false, disabled: false, confirmed: true });
    assert.equal(statusService.hits(), 1, "the hosted service was asked");
    assert.equal(await tokenStatus(port, token), 200, "the token of a confirmed connection keeps working");
    const settings = await (await call("/api/settings/discord-bot")).json();
    assert.equal(settings.enabled, true);
    assert.equal(settings.hostedBotConnectedGuildId, "111111111111111111");
    assert.deepEqual(replacementAudits(tempDir), []);
  });
});

test("abandoning while the hosted service cannot say changes nothing", async () => {
  await withSharedToken("abandon-hosted-unreachable", { roles: false, confirmationHttpStatus: 500 }, async ({ port, call, token, tempDir }) => {
    const res = await call(abandonRoute, withConfirmationCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, tokenReplaced: false, disabled: false, unverified: true });
    assert.equal(await tokenStatus(port, token), LIVE_UNCONNECTED);
    assert.equal((await (await call("/api/settings/discord-bot")).json()).enabled, true);
    assert.deepEqual(replacementAudits(tempDir), []);
  });
});

test("abandoning while the hosted service says the attempt is still pending ends it", async () => {
  await withSharedToken("abandon-hosted-pending", { returned: true, roles: false }, async (ctx) => {
    const res = await ctx.call(abandonRoute, withConfirmationCookie);
    assert.deepEqual(await res.json(), { ok: true, tokenReplaced: true, disabled: true });
    assert.equal(ctx.statusService.hits(), 1);
    await assertSetupUndone(ctx);
  });
});

test("an attempt that ends leaves an adapter the operator enabled themselves enabled, with a new token", async () => {
  await withSharedToken("abandon-operator-enabled", { roles: false, operatorEnabled: true }, async ({ port, call, token, tempDir }) => {
    const res = await call(abandonRoute, withStateCookie);
    assert.deepEqual(await res.json(), { ok: true, tokenReplaced: true, disabled: false });
    assert.equal(await tokenStatus(port, token), 401, "the shared token is replaced");
    const settings = await (await call("/api/settings/discord-bot")).json();
    assert.equal(settings.enabled, true, "the operator's adapter stays on");
    assert.equal(settings.tokenConfigured, true);
    assert.equal(auditRows(tempDir).filter((row) => row.action === "settings.discord-bot.disabled").length, 0);
  });
});

test("the abandon route needs a real session", async () => {
  await withSharedToken("abandon-anonymous", {}, async ({ port, token }) => {
    const res = await fetch(`http://127.0.0.1:${port}${abandonRoute}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401);
    assert.equal(await tokenStatus(port, token), LIVE_UNCONNECTED, "an anonymous caller must not end the attempt");
  });
});

// --- Attempts the console never hears the end of ---

const modulePreload = (source) => ["--import", `data:text/javascript,${encodeURIComponent(source)}`];
// Runs the 21 minute attempt window in three seconds.
const ATTEMPT_WINDOW_MS = 3000;
const shortAttemptWindow = modulePreload(`const real = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms === ${21 * 60 * 1000} ? ${ATTEMPT_WINDOW_MS} : ms, ...rest);`);
const confirmedGuild = { status: "confirmed", guildId: "111111111111111111", guildName: "Fleetyard" };
const confirmationPoll = ["/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc123", { extraCookie: "auto_invite_confirmation_id=abc123" }];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForRefusal(port, token) {
  const deadline = Date.now() + ATTEMPT_WINDOW_MS + 6000;
  while (Date.now() < deadline) {
    if (await tokenStatus(port, token) === 401) return true;
    await pause(200);
  }
  return false;
}

test("an attempt that is never heard of again stops the token it sent once its time is up", async () => {
  await withSharedToken("abandoned", { nodeArgs: shortAttemptWindow }, async ({ port, tempDir, call, token }) => {
    assert.equal(await waitForRefusal(port, token), true);
    assert.deepEqual(replacementAudits(tempDir), ["hosted_bot_attempt_unconfirmed"]);
    const settings = await (await call("/api/settings/discord-bot")).json();
    assert.equal(settings.hostedBotConnectedGuildId, null);
  });
});

test("an attempt left waiting for the owner's confirmation also ends when its time is up", async () => {
  await withSharedToken("waiting", { nodeArgs: shortAttemptWindow }, async ({ port, call, token }) => {
    const complete = await call("/api/integrations/discord/hosted-bot/auto-invite/complete?state=token-state-value&ok=true&confirmationId=abc123", { extraCookie: "auto_invite_state=token-state-value" });
    assert.equal(complete.status, 200);
    assert.equal(await tokenStatus(port, token), LIVE_UNCONNECTED, "the token stays in force while the owner can still confirm");
    assert.equal(await waitForRefusal(port, token), true);
  });
});

test("a connection confirmed in time keeps its token after the attempt window", async () => {
  await withSharedToken("in-time", { returned: true, confirmation: confirmedGuild, nodeArgs: shortAttemptWindow }, async ({ port, call, token }) => {
    await call(...confirmationPoll);
    await pause(ATTEMPT_WINDOW_MS + 1000);
    assert.equal(await tokenStatus(port, token), 200);
  });
});

test("restarting the console during an attempt stops the token it sent", async () => {
  await withSharedToken("restart", {}, async ({ port, tempDir, call, token, restart }) => {
    await restart();
    assert.equal(await tokenStatus(port, token), 401);
    const complete = await call("/api/integrations/discord/hosted-bot/auto-invite/complete?state=token-state-value&ok=true&confirmationId=abc123", { extraCookie: "auto_invite_state=token-state-value" });
    assert.equal(complete.status, 400);
    assert.deepEqual(replacementAudits(tempDir), ["hosted_bot_attempt_unconfirmed"]);
  });
});

test("a confirmed hosted connection is unchanged by a restart", async () => {
  await withSharedToken("restart-confirmed", { returned: true, confirmation: confirmedGuild }, async ({ port, tempDir, call, token, restart }) => {
    await call(...confirmationPoll);
    const saved = readFileSync(adapterTokenPath(tempDir), "utf8");
    await restart();
    assert.equal(await tokenStatus(port, token), 200);
    assert.equal(readFileSync(adapterTokenPath(tempDir), "utf8"), saved);
    const settings = await (await call("/api/settings/discord-bot")).json();
    assert.equal(settings.hostedBotConnectedGuildId, "111111111111111111");
    assert.equal(settings.hostedBotConnectedGuildName, "Fleetyard");
    // A page that still polls hears the same as before the restart.
    assert.equal((await (await call(...confirmationPoll)).json()).status, "confirmed");
    assert.deepEqual(replacementAudits(tempDir), []);
  });
});

test("a confirmation for an attempt this console did not start records no connection", async () => {
  await withSharedToken("unknown-attempt", { confirmation: confirmedGuild }, async ({ call }) => {
    const poll = await call(...confirmationPoll);
    assert.deepEqual(await poll.json(), { status: "timed_out" });
    assert.equal((await (await call("/api/settings/discord-bot")).json()).hostedBotConnectedGuildId, null);
  });
});

test("a confirmation that arrives after the token was replaced records no connection", async () => {
  await withSharedToken("late-confirmation", { returned: true, confirmation: confirmedGuild }, async ({ call, restart }) => {
    await restart();
    const poll = await call(...confirmationPoll);
    assert.equal(poll.status, 200);
    assert.deepEqual(await poll.json(), { status: "timed_out" });
    const settings = await (await call("/api/settings/discord-bot")).json();
    assert.equal(settings.hostedBotConnectedGuildId, null);
  });
});

test("an attempt from before a start that could not read .env ends when the settings are read again", async () => {
  await withSharedToken("unreadable-env", {}, async ({ port, tempDir, call, restart, token }) => {
    const env = join(tempDir, ".env");
    renameSync(env, `${env}.away`);
    mkdirSync(env);
    await restart();
    assert.notEqual(await tokenStatus(port, token), 200);
    rmSync(env, { recursive: true });
    renameSync(`${env}.away`, env);
    assert.equal((await call("/api/settings/discord-bot/restart", { body: {} })).status, 200);
    assert.equal(await tokenStatus(port, token), 401);
  });
});

// Makes the one .env write that records the share fail, as a full disk would.
const shareRecordFails = modulePreload(`import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const real = fs.writeFileSync;
fs.writeFileSync = (path, data, ...rest) => {
  if (String(data).includes("DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED=true")) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  return real(path, data, ...rest);
};
syncBuiltinESMExports();`);

test("when the share cannot be recorded, nothing is sent and the setup is undone", async () => {
  const port = await getFreePort();
  const mentatLinkPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "auto-invite-routes-e2e-share-record-"));
  const console_ = startConsole(port, tempDir, {
    MENTAT_LINK_AUTO_INVITE_START_URL: `http://127.0.0.1:${mentatLinkPort}/api/consoles/auto-invite/start`
  }, shareRecordFails);
  const mentatLink = await startFakeMentatLinkStart(mentatLinkPort);
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
    });
    assert.equal(res.status, 500);
    assert.equal(mentatLink.hits(), 0, "the token must not be sent");

    const settings = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(settings.enabled, false);
    assert.equal(settings.tokenConfigured, false);
    assert.equal(settings.deploymentChoice, null);
    assert.equal(existsSync(adapterTokenPath(tempDir)), false);
    assert.match(readFileSync(join(tempDir, ".env"), "utf8"), /^DUNE_DISCORD_ADAPTER_ENABLED=false$/m);
    const rows = auditRows(tempDir);
    assert.equal(rows.filter((row) => row.action === "settings.discord-bot.disabled").length, 1);
    assert.equal(rows.filter((row) => row.action === "hosted-bot.auto-invite.start").at(-1).detail.reason, "token_share_not_recorded");
  } finally {
    await stopProcess(console_.child);
    await closeServer(mentatLink.server);
    rmSync(tempDir, { recursive: true, force: true });
  }
});
