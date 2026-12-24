// The hosted bot service's endpoints have no built-in default. A console that
// has not been given them must refuse the hosted-bot routes cleanly (503, an
// operator-readable message, a stable machine reason) before doing any other
// work and before any outbound request, and must say so in its settings state.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readDiscordBotSettingsState } from "../src/integrations/discord/adapterSettings.js";
import { hostedServiceConfigured, hostedRegisterConfigured, hostedAutoInviteStartConfigured, hostedConfirmationStatusConfigured } from "../src/integrations/discord/autoInvite.js";
import { SYNTHETIC_DISCORD_ID } from "../test-support/syntheticIds.js";

const apiRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const ADMIN_PASSWORD = "correct-password";
const EXPECTED_ERROR = "The hosted bot service is not configured on this console. Ask the console owner to set it up.";
const EXPECTED_REASON = "hosted_service_not_configured";

const ALL_ENV_NAMES = [
  "MENTAT_BACKEND_REGISTER_URL",
  "MENTAT_LINK_AUTO_INVITE_START_URL",
  "MENTAT_LINK_CONFIRMATION_STATUS_URL",
  "AUTO_INVITE_DISCORD_REDIRECT_URI",
  "AUTO_INVITE_DISCORD_CLIENT_ID"
];

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = createTcpServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on("error", reject);
  });
}

// A local listener that only counts requests: every value the console is given
// points at it, so a single hit anywhere proves an outbound call was made.
function startCountingListener(port) {
  let hitCount = 0;
  const server = createServer((req, res) => {
    hitCount += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ state: "x", status: "pending" }));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, hits: () => hitCount })));
}

function configuredEnv(listenerPort) {
  const base = `http://127.0.0.1:${listenerPort}/api/consoles`;
  return {
    MENTAT_BACKEND_REGISTER_URL: `${base}/register`,
    MENTAT_LINK_AUTO_INVITE_START_URL: `${base}/auto-invite/start`,
    MENTAT_LINK_CONFIRMATION_STATUS_URL: `${base}/auto-invite/confirmation-status`,
    AUTO_INVITE_DISCORD_REDIRECT_URI: `${base}/auto-invite/callback`,
    AUTO_INVITE_DISCORD_CLIENT_ID: SYNTHETIC_DISCORD_ID
  };
}

function startConsole(port, tempDir, extraEnv) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: apiRoot,
    env: {
      ...process.env,
      DUNE_DOCKER_DIR: tempDir,
      ADMIN_BIND_PORT: String(port),
      ADMIN_PASSWORD,
      ADMIN_SECURE_COOKIES: "0",
      ...Object.fromEntries(ALL_ENV_NAMES.map((name) => [name, ""])),
      ...extraEnv
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  return { child };
}

async function waitForHealth(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("console did not become healthy in time");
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

function cookieFrom(setCookies, name) {
  const entry = (Array.isArray(setCookies) ? setCookies : [setCookies]).find((v) => v && v.startsWith(`${name}=`));
  return entry ? entry.split(";")[0].slice(name.length + 1) : null;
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

async function loginAsOwner(port) {
  const res = await api(port, "/api/auth/login", { method: "POST", body: { password: ADMIN_PASSWORD } });
  const body = await res.json();
  return { cookie: cookieFrom(res.headers.getSetCookie(), "asc_session"), csrf: body.csrfToken };
}

function auditRows(tempDir) {
  try {
    return readFileSync(join(tempDir, "runtime", "generated", "web-admin-audit.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

const ROUTES = [
  {
    name: "POST .../hosted-bot/register",
    action: "hosted-bot.register",
    call: (port, session) => api(port, "/api/integrations/discord/hosted-bot/register", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { guildId: "111111111111111111", consoleUrl: "https://console.example.test" }
    }),
    // Each entry is a set of variables the route needs; leaving ANY one empty
    // (with everything else set) must give the refusal.
    needs: [["MENTAT_BACKEND_REGISTER_URL"]]
  },
  {
    name: "POST .../hosted-bot/auto-invite/start",
    action: "hosted-bot.auto-invite.start",
    call: (port, session) => api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "https://console.example.test" }
    }),
    needs: [["MENTAT_LINK_AUTO_INVITE_START_URL"], ["AUTO_INVITE_DISCORD_REDIRECT_URI"], ["AUTO_INVITE_DISCORD_CLIENT_ID"]]
  },
  {
    name: "GET .../hosted-bot/auto-invite/confirmation-status",
    action: "hosted-bot.auto-invite.confirmation-status",
    call: (port, session) => api(port, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=abc", { cookie: session.cookie }),
    needs: [["MENTAT_LINK_CONFIRMATION_STATUS_URL"]]
  }
];

for (const route of ROUTES) {
  for (const [missing] of route.needs) {
    test(`${route.name} answers 503 with the exact text and makes no outbound request when ${missing} is empty`, async () => {
      const port = await getFreePort();
      const listenerPort = await getFreePort();
      const tempDir = mkdtempSync(join(tmpdir(), "hosted-service-unconfigured-"));
      const listener = await startCountingListener(listenerPort);
      // Every other hosted-service value points at the counting listener.
      const console_ = startConsole(port, tempDir, { ...configuredEnv(listenerPort), [missing]: "" });
      try {
        await waitForHealth(port);
        const session = await loginAsOwner(port);
        const res = await route.call(port, session);
        assert.equal(res.status, 503);
        const body = await res.json();
        assert.equal(body.error, EXPECTED_ERROR);
        assert.equal(body.reason, EXPECTED_REASON);
        assert.equal(listener.hits(), 0, "an unconfigured console must not make any outbound request");
        const row = auditRows(tempDir).find((r) => r.action === route.action);
        assert.ok(row, "the refusal must be audited");
        assert.equal(row.detail.ok, false);
        assert.equal(row.detail.reason, EXPECTED_REASON);
      } finally {
        await stopProcess(console_.child);
        await closeServer(listener.server);
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  }
}

test("auto-invite/start with nothing configured refuses before it enables the adapter or reads the request", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-service-unconfigured-start-"));
  const console_ = startConsole(port, tempDir, {});
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    // A body that would otherwise be rejected with 400 still gets the refusal.
    const res = await api(port, "/api/integrations/discord/hosted-bot/auto-invite/start", {
      method: "POST", cookie: session.cookie, csrf: session.csrf, body: { consoleUrl: "not a url" }
    });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, EXPECTED_ERROR);
    const state = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(state.tokenConfigured, false, "no adapter token may be minted");
    assert.equal(state.deploymentChoice, null, "the deployment choice must not change");
    assert.equal(state.hostedServiceConfigured, false);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GET /api/settings/discord-bot reports hostedServiceConfigured true only when every value is set", async () => {
  const port = await getFreePort();
  const listenerPort = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-service-configured-"));
  const console_ = startConsole(port, tempDir, configuredEnv(listenerPort));
  try {
    await waitForHealth(port);
    const session = await loginAsOwner(port);
    const state = await (await api(port, "/api/settings/discord-bot", { cookie: session.cookie })).json();
    assert.equal(state.hostedServiceConfigured, true);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("readDiscordBotSettingsState reports hostedServiceConfigured false until all five values are set", () => {
  const full = {
    mentatBackendRegisterUrl: "http://127.0.0.1:1/register",
    mentatLinkAutoInviteStartUrl: "http://127.0.0.1:1/start",
    mentatLinkConfirmationStatusUrl: "http://127.0.0.1:1/status",
    autoInviteDiscordRedirectUri: "http://127.0.0.1:1/callback",
    autoInviteDiscordClientId: SYNTHETIC_DISCORD_ID
  };
  assert.equal(readDiscordBotSettingsState({}).hostedServiceConfigured, false);
  assert.equal(readDiscordBotSettingsState(full).hostedServiceConfigured, true);
  for (const key of Object.keys(full)) {
    assert.equal(readDiscordBotSettingsState({ ...full, [key]: "" }).hostedServiceConfigured, false, `${key} empty must report not configured`);
    assert.equal(readDiscordBotSettingsState({ ...full, [key]: "   " }).hostedServiceConfigured, false, `${key} blank must report not configured`);
  }
});

test("each route's own requirement is checked separately", () => {
  assert.equal(hostedRegisterConfigured({ mentatBackendRegisterUrl: "http://127.0.0.1:1/r" }), true);
  assert.equal(hostedRegisterConfigured({}), false);
  assert.equal(hostedAutoInviteStartConfigured({ mentatLinkAutoInviteStartUrl: "u", autoInviteDiscordRedirectUri: "r", autoInviteDiscordClientId: "c" }), true);
  assert.equal(hostedAutoInviteStartConfigured({ mentatLinkAutoInviteStartUrl: "u", autoInviteDiscordRedirectUri: "r" }), false);
  assert.equal(hostedConfirmationStatusConfigured({ mentatLinkConfirmationStatusUrl: "u" }), true);
  assert.equal(hostedConfirmationStatusConfigured({}), false);
  assert.equal(hostedServiceConfigured({}), false);
});

test("config has no built-in default for the hosted bot service values", async () => {
  const saved = Object.fromEntries(ALL_ENV_NAMES.map((name) => [name, process.env[name]]));
  for (const name of ALL_ENV_NAMES) delete process.env[name];
  try {
    const { loadConfig } = await import("../src/config.js");
    const config = loadConfig();
    {
      assert.equal(config.mentatBackendRegisterUrl, "");
      assert.equal(config.mentatLinkAutoInviteStartUrl, "");
      assert.equal(config.mentatLinkConfirmationStatusUrl, "");
      assert.equal(config.autoInviteDiscordRedirectUri, "");
      assert.equal(config.autoInviteDiscordClientId, "");
    }
  } finally {
    for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value;
  }
});
