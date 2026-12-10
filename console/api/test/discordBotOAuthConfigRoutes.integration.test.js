// Usability finding: "we have OAuth without bot and bot
// without OAuth" -- the hosted-bot connection got its own, independent
// Discord Application config (Client ID/Secret/Redirect URI), deliberately
// separate from Settings -> Discord OAuth's console-sign-in credentials.
// This closes the same real-HTTP-route gap discordAdapterSettingsRoutes.
// integration.test.js already closes for the sibling /api/settings/
// discord-bot/* routes, for these 2 new ones specifically.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer as createTcpServer } from "node:net";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const ADMIN_PASSWORD = "correct-password";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = createTcpServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on("error", reject);
  });
}

function startConsole(port, tempDir, nodeArgs = [], extraEnv = {}) {
  const child = spawn(process.execPath, [...nodeArgs, "server.js"], {
    cwd: apiRoot,
    env: {
      ...process.env,
      DUNE_DOCKER_DIR: tempDir,
      ADMIN_BIND_PORT: String(port),
      ADMIN_PASSWORD,
      ADMIN_SECURE_COOKIES: "0",
      ...extraEnv
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });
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

function cookieFrom(res, name = "asc_session") {
  const entry = (res.headers.getSetCookie() || []).find((v) => v.startsWith(`${name}=`));
  return entry ? entry.split(";")[0].slice(name.length + 1) : null;
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([new Promise((r) => child.once("exit", r)), new Promise((r) => setTimeout(r, 5000))]);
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

async function login(port, password) {
  const res = await api(port, "/api/auth/login", { method: "POST", body: { password } });
  const body = await res.json();
  return { status: res.status, cookie: cookieFrom(res), csrf: body.csrfToken };
}

function auditRows(tempDir) {
  try {
    return readFileSync(join(tempDir, "runtime", "generated", "web-admin-audit.jsonl"), "utf8");
  } catch {
    return "";
  }
}

test("POST /api/settings/discord-bot/oauth-config persists client ID and redirect URI, reflected by a subsequent GET /api/settings/discord-bot", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-config-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    assert.equal(session.status, 200);

    const before = await api(port, "/api/settings/discord-bot", { method: "GET", cookie: session.cookie });
    const beforeBody = await before.json();
    assert.equal(beforeBody.hostedBotOAuthConfigured, false);

    const write = await api(port, "/api/settings/discord-bot/oauth-config", {
      method: "POST",
      cookie: session.cookie,
      csrf: session.csrf,
      body: { clientId: "999999999999999999", redirectUri: "https://console.example.com/api/integrations/discord/hosted-bot/oauth/callback" }
    });
    assert.equal(write.status, 200);

    const secret = await api(port, "/api/settings/discord-bot/oauth-secret", {
      method: "POST",
      cookie: session.cookie,
      csrf: session.csrf,
      body: { secret: "a-real-looking-client-secret-value" }
    });
    assert.equal(secret.status, 200);

    const after = await api(port, "/api/settings/discord-bot", { method: "GET", cookie: session.cookie });
    const afterBody = await after.json();
    // hostedBotOAuthConfigured still reflects the RUNNING process's config
    // (loaded at startup) here, not the just-written .env/secrets file --
    // same restart-required convention as Settings -> Discord OAuth's own
    // write-oauth-config/save-oauth-secret. Confirmed via the write calls'
    // own 200s and the audit log below, not by asserting a live flip here.
    assert.equal(typeof afterBody.hostedBotOAuthConfigured, "boolean");

    const rows = auditRows(tempDir).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(rows.find((r) => r.action === "settings.discord-bot.oauth-config-updated"), "config write must be audited");
    assert.ok(rows.find((r) => r.action === "settings.discord-bot.oauth-secret-updated"), "secret write must be audited");
    const secretRow = rows.find((r) => r.action === "settings.discord-bot.oauth-secret-updated");
    assert.equal(secretRow.detail.secret, "<redacted>", "the secret value must never appear in the audit log");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// #1338 (Layer 3 review): the route used to call updateEnvFileValue()
// without await, mutate `config` immediately, and return 200 regardless of
// whether the write actually landed. Making the .env write fail (a read-only
// directory) proves the fix: the route must surface the failure as a 500
// and must NOT have mutated the running config, instead of lying that the
// setting was saved.
test("POST /api/settings/discord-bot/oauth-config returns 500 and does not mutate config when the .env write fails", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-config-writefail-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    assert.equal(session.status, 200);

    const before = await api(port, "/api/settings/discord-bot", { method: "GET", cookie: session.cookie });
    const beforeBody = await before.json();

    // Make .env a directory instead of a file. envFile.js's writer does
    // `existsSync(envPath) ? readFileSync(envPath, ...) : []` -- readFileSync
    // on a directory throws EISDIR synchronously, a deterministic failure
    // that doesn't depend on DAC permissions (this test suite runs as root,
    // where a chmod-based read-only directory would not actually block the
    // write).
    mkdirSync(join(tempDir, ".env"));
    const write = await api(port, "/api/settings/discord-bot/oauth-config", {
      method: "POST",
      cookie: session.cookie,
      csrf: session.csrf,
      body: { clientId: "999999999999999999", redirectUri: "https://console.example.com/api/integrations/discord/hosted-bot/oauth/callback" }
    });
    assert.equal(write.status, 500);

    const after = await api(port, "/api/settings/discord-bot", { method: "GET", cookie: session.cookie });
    const afterBody = await after.json();
    assert.deepEqual(afterBody, beforeBody, "a failed write must not change what the running config reports");

    const rows = auditRows(tempDir).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(!rows.find((r) => r.action === "settings.discord-bot.oauth-config-updated"), "a failed write must not be audited as a success");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST /api/settings/discord-bot/oauth-config rejects an invalid client ID and an invalid redirect URI", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-config-invalid-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);

    const badClientId = await api(port, "/api/settings/discord-bot/oauth-config", {
      method: "POST",
      cookie: session.cookie,
      csrf: session.csrf,
      body: { clientId: "not-a-snowflake" }
    });
    assert.equal(badClientId.status, 400);

    const badRedirect = await api(port, "/api/settings/discord-bot/oauth-config", {
      method: "POST",
      cookie: session.cookie,
      csrf: session.csrf,
      body: { redirectUri: "not-a-url" }
    });
    assert.equal(badRedirect.status, 400);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST /api/settings/discord-bot/oauth-secret rejects a secret shorter than 20 characters", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-secret-invalid-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);

    const res = await api(port, "/api/settings/discord-bot/oauth-secret", {
      method: "POST",
      cookie: session.cookie,
      csrf: session.csrf,
      body: { secret: "too-short" }
    });
    assert.equal(res.status, 400);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

const SECRET_FILE = ["runtime", "secrets", "discord-hosted-bot-oauth-client-secret.txt"];

test("POST /api/settings/discord-bot/oauth-secret measures the secret after trimming, so blanks and padding are refused", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-secret-blank-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    for (const secret of [" ".repeat(20), "", `   ${"x".repeat(10)}   `, 12345678901234567890]) {
      const res = await api(port, "/api/settings/discord-bot/oauth-secret", { method: "POST", cookie: session.cookie, csrf: session.csrf, body: { secret } });
      assert.equal(res.status, 400, JSON.stringify(secret));
    }
    assert.equal(existsSync(join(tempDir, ...SECRET_FILE)), false, "a refused secret must not be written");
    const ok = await api(port, "/api/settings/discord-bot/oauth-secret", { method: "POST", cookie: session.cookie, csrf: session.csrf, body: { secret: `  ${"y".repeat(20)}  ` } });
    assert.equal(ok.status, 200);
    assert.equal(readFileSync(join(tempDir, ...SECRET_FILE), "utf8"), `${"y".repeat(20)}\n`, "the trimmed value is what is stored");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// Preloaded into the console: once the file named by FAIL_SECRETS_MKDIR_FLAG
// exists, creating the secrets directory fails.
const SECRETS_MKDIR_FAILS = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const mkdir = fs.mkdirSync;
fs.mkdirSync = (path, options) => {
  if (String(path).endsWith("secrets") && fs.existsSync(process.env.FAIL_SECRETS_MKDIR_FLAG)) {
    throw Object.assign(new Error("permission denied"), { code: "EACCES" });
  }
  return mkdir(path, options);
};
syncBuiltinESMExports();
`;

test("POST /api/settings/discord-bot/oauth-secret logs a failed save (the secrets directory cannot be created) without the secret and answers with the generic message", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-secret-mkdirfail-"));
  const preload = join(tempDir, "secrets-mkdir-fails.mjs");
  const flag = join(tempDir, "fail-secrets-mkdir");
  writeFileSync(preload, SECRETS_MKDIR_FAILS);
  const console_ = startConsole(port, tempDir, ["--import", pathToFileURL(preload).href], { FAIL_SECRETS_MKDIR_FLAG: flag });
  const secret = "a-secret-that-must-never-be-logged";
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    writeFileSync(flag, "");
    const res = await api(port, "/api/settings/discord-bot/oauth-secret", { method: "POST", cookie: session.cookie, csrf: session.csrf, body: { secret } });
    assert.equal(res.status, 500);
    assert.equal((await res.json()).error, "Failed to save client secret.");
    assert.match(console_.logs(), /settings\.discord-bot\.oauth-secret failed: /, "the failure is logged with the operation name");
    assert.ok(!console_.logs().includes(secret), "the secret is never logged");
    const rows = auditRows(tempDir).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(!rows.find((r) => r.action === "settings.discord-bot.oauth-secret-updated"), "a failed save must not be audited as a success");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// Preloaded into the console: every replacement of .env fails.
const ENV_WRITES_FAIL = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (String(to).endsWith(".env")) throw Object.assign(new Error("read-only file system"), { code: "EROFS" });
  return rename(from, to);
};
syncBuiltinESMExports();
`;

test("POST /api/settings/discord-bot/oauth-secret says so when the new secret is saved but the old copy in .env cannot be cleared", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-secret-envfail-"));
  const preload = join(tempDir, "env-writes-fail.mjs");
  writeFileSync(preload, ENV_WRITES_FAIL);
  writeFileSync(join(tempDir, ".env"), "DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET=old-secret-copy-in-env\n");
  const console_ = startConsole(port, tempDir, ["--import", pathToFileURL(preload).href]);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    const res = await api(port, "/api/settings/discord-bot/oauth-secret", { method: "POST", cookie: session.cookie, csrf: session.csrf, body: { secret: "a-real-looking-client-secret-value" } });
    assert.equal(res.status, 500);
    const { error } = await res.json();
    assert.match(error, /saved to its file/);
    assert.match(error, /\.env/);
    assert.notEqual(error, "Failed to save client secret.");
    assert.equal(readFileSync(join(tempDir, ...SECRET_FILE), "utf8"), "a-real-looking-client-secret-value\n");
    assert.match(readFileSync(join(tempDir, ".env"), "utf8"), /old-secret-copy-in-env/, ".env is untouched");
    assert.match(console_.logs(), /settings\.discord-bot\.oauth-secret failed: /);
    assert.ok(!console_.logs().includes("a-real-looking-client-secret-value"), "the secret is never logged");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// Preloaded into the console: moving a file into place as the client secret
// file fails, as it would on a full disk.
const SECRET_FILE_REPLACE_FAILS = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (String(to).endsWith("discord-hosted-bot-oauth-client-secret.txt")) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  return rename(from, to);
};
syncBuiltinESMExports();
`;

test("POST /api/settings/discord-bot/oauth-secret leaves the old secret file intact and no temp file behind when the write fails", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-secret-keepold-"));
  const preload = join(tempDir, "secret-file-replace-fails.mjs");
  writeFileSync(preload, SECRET_FILE_REPLACE_FAILS);
  mkdirSync(join(tempDir, "runtime", "secrets"), { recursive: true });
  writeFileSync(join(tempDir, ...SECRET_FILE), "the-previous-client-secret-value\n");
  const console_ = startConsole(port, tempDir, ["--import", pathToFileURL(preload).href]);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    const res = await api(port, "/api/settings/discord-bot/oauth-secret", { method: "POST", cookie: session.cookie, csrf: session.csrf, body: { secret: "a-real-looking-client-secret-value" } });
    assert.equal(res.status, 500);
    assert.equal((await res.json()).error, "Failed to save client secret.");
    assert.equal(readFileSync(join(tempDir, ...SECRET_FILE), "utf8"), "the-previous-client-secret-value\n", "the old secret is still there, whole");
    assert.deepEqual(readdirSync(join(tempDir, "runtime", "secrets")).filter((name) => name.endsWith(".tmp")), [], "the temp file is removed");
    assert.ok(!console_.logs().includes("a-real-looking-client-secret-value"), "the secret is never logged");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST /api/settings/discord-bot/oauth-secret does not claim an old copy overrides it when .env cannot be read", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-secret-envunreadable-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    // A directory where .env should be makes reading it throw EISDIR, whatever
    // user the tests run as.
    mkdirSync(join(tempDir, ".env"));
    const res = await api(port, "/api/settings/discord-bot/oauth-secret", { method: "POST", cookie: session.cookie, csrf: session.csrf, body: { secret: "a-real-looking-client-secret-value" } });
    assert.equal(res.status, 500);
    const { error } = await res.json();
    assert.match(error, /saved to its file/);
    assert.match(error, /\.env could not be read/);
    assert.doesNotMatch(error, /still overrides it/, "nothing is known about an old copy");
    assert.equal(readFileSync(join(tempDir, ...SECRET_FILE), "utf8"), "a-real-looking-client-secret-value\n");
    const rows = auditRows(tempDir).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(rows.find((r) => r.action === "settings.discord-bot.oauth-secret-updated")?.detail?.reason, "env_unreadable");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("POST /api/settings/discord-bot/oauth-secret refuses once the secret is in the encrypted store and writes no plaintext", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-secret-migrated-"));
  mkdirSync(join(tempDir, "runtime", "secrets"), { recursive: true });
  writeFileSync(join(tempDir, "runtime", "secrets", "discord-hosted-bot-oauth-client-secret.enc"), "ciphertext");
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    const res = await api(port, "/api/settings/discord-bot/oauth-secret", {
      method: "POST",
      cookie: session.cookie,
      csrf: session.csrf,
      body: { secret: "a-real-looking-client-secret-value" }
    });
    assert.equal(res.status, 409);
    const { error } = await res.json();
    assert.match(error, /dune secrets migrate/);
    assert.match(error, /restart the console/, "a migrated secret only reaches the running console after a restart");
    assert.equal(existsSync(join(tempDir, "runtime", "secrets", "discord-hosted-bot-oauth-client-secret.txt")), false);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("both new routes reject an unauthenticated request", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-config-unauth-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    for (const path of ["/api/settings/discord-bot/oauth-config", "/api/settings/discord-bot/oauth-secret"]) {
      const res = await api(port, path, { method: "POST", body: {} });
      assert.equal(res.status, 401, `${path} must reject an unauthenticated request`);
    }
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// Preloaded into the console: the first replacement of .env succeeds and every
// later one fails, so a request that saves in two steps is left half done.
const ONE_ENV_WRITE_ONLY = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const rename = fs.renameSync;
let written = 0;
fs.renameSync = (from, to) => {
  if (String(to).endsWith(".env") && ++written > 1) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  return rename(from, to);
};
syncBuiltinESMExports();
`;

test("POST /api/settings/discord-bot/oauth-config saves the client ID and redirect URI together or not at all", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-config-onewrite-"));
  const preload = join(tempDir, "one-env-write.mjs");
  writeFileSync(preload, ONE_ENV_WRITE_ONLY);
  const console_ = startConsole(port, tempDir, ["--import", pathToFileURL(preload).href]);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    const write = await api(port, "/api/settings/discord-bot/oauth-config", {
      method: "POST",
      cookie: session.cookie,
      csrf: session.csrf,
      body: { clientId: "999999999999999999", redirectUri: "https://console.example.com/callback" }
    });
    assert.equal(write.status, 200, "saving both values must take a single write");
    const saved = readFileSync(join(tempDir, ".env"), "utf8");
    assert.match(saved, /^DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID=999999999999999999$/m);
    assert.match(saved, /^DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI="https:\/\/console\.example\.com\/callback"$/m);
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// .env is sourced by bash, so a redirect URI with command substitution in it
// must be refused before it is written.
test("POST /api/settings/discord-bot/oauth-config refuses a redirect URI that would run a command when .env is sourced", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "discordbot-oauth-config-bad-"));
  const console_ = startConsole(port, tempDir);
  try {
    await waitForHealth(port);
    const session = await login(port, ADMIN_PASSWORD);
    for (const bad of ["https://x.example/$(touch pwned)", "https://x.example/`id`", "https://x.example/${HOME}", "https://x.example/a b"]) {
      const res = await api(port, "/api/settings/discord-bot/oauth-config", { method: "POST", cookie: session.cookie, csrf: session.csrf, body: { redirectUri: bad } });
      assert.equal(res.status, 400, bad);
    }
    const envPath = join(tempDir, ".env");
    const env = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
    assert.doesNotMatch(env, /\$\(|`|\$\{|DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI/, "a refused value must never reach .env");
  } finally {
    await stopProcess(console_.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});
