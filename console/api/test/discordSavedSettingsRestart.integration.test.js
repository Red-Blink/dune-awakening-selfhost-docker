// Compose bakes .env into the container's environment when the container is
// created. A bare restart brings that older copy back, so the console has to
// take the settings Settings -> Discord Bot saved from .env itself. Each test
// starts the real server with a stale environment and a newer .env.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer as createTcpServer } from "node:net";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { waitForLog } from "../test-support/consoleHarness.js";
import { applySavedDiscordSettings } from "../src/integrations/discord/managedEnv.js";

const apiRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const ADMIN_PASSWORD = "correct-password";
const KEPT_ROLE = "111111111111111111";
const REMOVED_ROLE = "999999999999999999";
const OLD_TOKEN = "old-adapter-token-from-container-environment";
const NEW_TOKEN = "new-adapter-token-saved-by-settings";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = createTcpServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on("error", reject);
  });
}

function startConsole(port, tempDir, env) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: apiRoot,
    env: { ...process.env, DUNE_DOCKER_DIR: tempDir, ADMIN_BIND_PORT: String(port), ADMIN_PASSWORD, ADMIN_SECURE_COOKIES: "0", ...env },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = "";
  child.stdout.on("data", (chunk) => { log += chunk; });
  child.stderr.on("data", (chunk) => { log += chunk; });
  return { child, log: () => log };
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

async function login(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: ADMIN_PASSWORD })
  });
  const cookie = (res.headers.getSetCookie() || []).find((v) => v.startsWith("asc_session=")).split(";")[0];
  return { cookie, csrf: (await res.json()).csrfToken };
}

function post(port, session, path, body) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: session.cookie, "x-csrf-token": session.csrf },
    body: JSON.stringify(body)
  });
}

async function settingsState(port, session) {
  return (await fetch(`http://127.0.0.1:${port}/api/settings/discord-bot`, { headers: { cookie: session.cookie } })).json();
}

async function adapterStatus(port, token) {
  return (await fetch(`http://127.0.0.1:${port}/api/integrations/discord/health`, { headers: { authorization: `Bearer ${token}` } })).status;
}

function writeSaved(tempDir, envLines, files = {}) {
  writeFileSync(join(tempDir, ".env"), `${envLines.join("\n")}\n`);
  mkdirSync(join(tempDir, "runtime", "secrets"), { recursive: true });
  for (const [name, value] of Object.entries(files)) writeFileSync(join(tempDir, "runtime", "secrets", name), `${value}\n`);
}

const STALE_ENVIRONMENT = {
  DUNE_DISCORD_ADAPTER_ENABLED: "true",
  DUNE_DISCORD_ADAPTER_TOKEN: OLD_TOKEN,
  DUNE_DISCORD_ADAPTER_TOKEN_FILE: "",
  DISCORD_ADMIN_ROLE_IDS: `${KEPT_ROLE},${REMOVED_ROLE}`,
  DISCORD_PLAYER_ROLE_IDS: "",
  DISCORD_MODERATOR_ROLE_IDS: ""
};

test("a restarted console keeps a removed role and a replaced token revoked", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discord-saved-restart-"));
  writeSaved(tempDir, [
    "DUNE_DISCORD_ADAPTER_ENABLED=true",
    "DUNE_DISCORD_ADAPTER_TOKEN=\"\"",
    "DUNE_DISCORD_ADAPTER_TOKEN_FILE=\"runtime/secrets/discord-adapter-token.txt\"",
    `DISCORD_ADMIN_ROLE_IDS=${KEPT_ROLE}`
  ], { "discord-adapter-token.txt": NEW_TOKEN });
  const console_ = startConsole(port, tempDir, STALE_ENVIRONMENT);
  try {
    await waitForHealth(port);
    assert.equal(await adapterStatus(port, OLD_TOKEN), 401, "the replaced token must stay refused");
    assert.equal(await adapterStatus(port, NEW_TOKEN), 200);
    const state = await settingsState(port, await login(port));
    assert.deepEqual(state.roleIds.admin, [KEPT_ROLE], "the removed role must stay unmapped");
    const warning = console_.log().split("\n").find((line) => line.includes("differ from the container environment"));
    assert.ok(warning, "the disagreement must be reported at start");
    assert.match(warning, /DUNE_DISCORD_ADAPTER_TOKEN\b/);
    assert.match(warning, /DISCORD_ADMIN_ROLE_IDS/);
    assert.ok(![OLD_TOKEN, NEW_TOKEN, REMOVED_ROLE].some((value) => console_.log().includes(value)), "the log names keys, never values");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("a restarted console stays disabled after Disable", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discord-saved-disabled-"));
  writeSaved(tempDir, ["DUNE_DISCORD_ADAPTER_ENABLED=false", "DUNE_DISCORD_ADAPTER_TOKEN=\"\"", "DISCORD_ADMIN_ROLE_IDS=\"\""]);
  const console_ = startConsole(port, tempDir, STALE_ENVIRONMENT);
  try {
    await waitForHealth(port);
    assert.notEqual(await adapterStatus(port, OLD_TOKEN), 200);
    const state = await settingsState(port, await login(port));
    assert.equal(state.enabled, false);
    assert.equal(state.tokenConfigured, false);
    assert.deepEqual(state.roleIds.admin, []);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST /api/settings/discord-bot/restart applies the settings saved in .env", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discord-saved-apply-"));
  writeSaved(tempDir, [`DISCORD_ADMIN_ROLE_IDS="${KEPT_ROLE},${REMOVED_ROLE}"`]);
  const console_ = startConsole(port, tempDir, STALE_ENVIRONMENT);
  try {
    await waitForHealth(port);
    const session = await login(port);
    writeSaved(tempDir, [
      `DISCORD_ADMIN_ROLE_IDS=${KEPT_ROLE}`,
      "DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID=222222222222222222"
    ]);
    assert.equal((await post(port, session, "/api/settings/discord-bot/restart", {})).status, 200);
    const state = await settingsState(port, session);
    assert.deepEqual(state.roleIds.admin, [KEPT_ROLE]);
    assert.equal(state.hostedBotOAuthClientId, "222222222222222222");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("a client secret saved in Settings survives a restart with the older environment", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discord-saved-secret-"));
  const stale = "old-client-secret-from-the-environment";
  const saved = "new-client-secret-saved-in-settings";
  writeSaved(tempDir, [`DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET=${stale}`]);
  const console_ = startConsole(port, tempDir, { DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: stale });
  try {
    await waitForHealth(port);
    const session = await login(port);
    assert.equal((await post(port, session, "/api/settings/discord-bot/oauth-secret", { secret: saved })).status, 200);
    assert.ok(!readFileSync(join(tempDir, ".env"), "utf8").includes(stale), "the replaced secret must leave .env");
    const env = { DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: stale };
    applySavedDiscordSettings(tempDir, env);
    assert.equal(env.DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET, saved);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// #1856: what #1849 refuses after an upgrade, and what the owner can do about it.
const savedAdapter = (choice) => [
  "DUNE_DISCORD_ADAPTER_ENABLED=true",
  "DUNE_DISCORD_ADAPTER_TOKEN=\"\"",
  "DUNE_DISCORD_ADAPTER_TOKEN_FILE=\"runtime/secrets/discord-adapter-token.txt\"",
  `DISCORD_ADMIN_ROLE_IDS=${KEPT_ROLE}`,
  `DUNE_DISCORD_ADAPTER_DEPLOYMENT_CHOICE=${choice}`
];
const CLOSED = /WARNING: Hosted Bot is selected but no Discord server is connected[^\n]*/;

test("an own bot with \"hosted\" still stored is refused, the start says so and names the way out, and that way works with the same token", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discord-saved-hosted-"));
  writeSaved(tempDir, savedAdapter("hosted"), { "discord-adapter-token.txt": NEW_TOKEN });
  const console_ = startConsole(port, tempDir, {});
  try {
    await waitForHealth(port);
    assert.equal(await adapterStatus(port, NEW_TOKEN), 403, "#1849 still holds");
    await waitForLog(console_.log, CLOSED);
    const warning = CLOSED.exec(console_.log())?.[0] || "";
    assert.match(warning, /refuses every request from a bot/, "the start did not say that the adapter is closed");
    assert.match(warning, /select Self Hosted/);
    assert.equal(console_.log().includes(NEW_TOKEN), false);
    const session = await login(port);
    assert.equal((await post(port, session, "/api/settings/discord-bot/choice", { deploymentChoice: "self-hosted" })).status, 200);
    assert.equal(await adapterStatus(port, NEW_TOKEN), 200, "the bot works again without a new token");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

for (const [name, lines] of [
  ["self-hosted", savedAdapter("self-hosted")],
  ["no choice", savedAdapter("")],
  ["hosted with the adapter off", [...savedAdapter("hosted"), "DUNE_DISCORD_ADAPTER_ENABLED=false"]],
  ["hosted with a server connected", [...savedAdapter("hosted"), "DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_ID=222222222222222222"]]
]) {
  test(`no such warning at the start: ${name}`, async () => {
    const port = await getFreePort();
    const tempDir = mkdtempSync(join(tmpdir(), "discord-saved-quiet-"));
    writeSaved(tempDir, lines, { "discord-adapter-token.txt": NEW_TOKEN });
    const console_ = startConsole(port, tempDir, {});
    try {
      await waitForHealth(port);
      assert.doesNotMatch(console_.log(), CLOSED);
    } finally {
      await stopProcess(console_.child);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
}

test("settings that could not be read at the start: the page is told, and reading them again opens the adapter", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discord-saved-unreadable-"));
  mkdirSync(join(tempDir, ".env"));
  const console_ = startConsole(port, tempDir, STALE_ENVIRONMENT);
  try {
    await waitForHealth(port);
    assert.equal(await adapterStatus(port, OLD_TOKEN), 503);
    const session = await login(port);
    assert.equal((await settingsState(port, session)).settingsUnreadable, true);
    assert.equal((await post(port, session, "/api/settings/discord-bot/restart", {})).status, 500, "still not readable");
    assert.equal((await settingsState(port, session)).settingsUnreadable, true);
    rmSync(join(tempDir, ".env"), { recursive: true });
    writeSaved(tempDir, savedAdapter("self-hosted"), { "discord-adapter-token.txt": NEW_TOKEN });
    assert.equal((await post(port, session, "/api/settings/discord-bot/restart", {})).status, 200);
    assert.equal((await settingsState(port, session)).settingsUnreadable, false);
    assert.equal(await adapterStatus(port, NEW_TOKEN), 200);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});
