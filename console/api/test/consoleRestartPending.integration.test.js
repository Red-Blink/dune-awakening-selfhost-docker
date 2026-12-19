import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  getFreePort, startConsole, waitForHealth, stopProcess, api, login,
  readGeneratedPassword, auditLogPath,
} from "../test-support/consoleHarness.js";

// #1786: a saved change that needs a console restart is remembered by the
// server (shown to every signed-in administrator), and the restart can be asked
// for with a one-time token, because disabling Discord sign in ends the session
// that would otherwise have to ask.
const DISCORD_ENV = {
  DISCORD_OAUTH_CLIENT_ID: "123456789012345678",
  DISCORD_OAUTH_CLIENT_SECRET: "shh-its-a-secret",
  DISCORD_OAUTH_REDIRECT_URI: "https://console.example.org/api/auth/discord/callback",
  DISCORD_HOME_GUILD_ID: "111111111111111111",
  DISCORD_CONSOLE_ADMIN_ROLE_IDS: "400000000000000002",
};

const audit = (tempDir) => (existsSync(auditLogPath(tempDir))
  ? readFileSync(auditLogPath(tempDir), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  : []);
const restartWith = (port, token) => fetch(`http://127.0.0.1:${port}/api/setup/discord-restart`, { method: "POST", headers: { "content-type": "application/json", "x-console-restart-token": token }, body: "{}" });
const meOf = async (port, session) => (await api(port, "/api/auth/me", { method: "GET", cookie: session.cookie })).json();

async function withConsole(name, fn) {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), `${name}-`));
  const consoleProc = startConsole(port, tempDir, { ...DISCORD_ENV, DUNE_COMPOSE_PROJECT_NAME: "", COMPOSE_PROJECT_NAME: "" });
  try {
    await waitForHealth(port, 20000, consoleProc.logs);
    const password = readGeneratedPassword(tempDir);
    const session = await login(port, { password });
    await fn({ port, tempDir, password, session });
  } finally {
    await stopProcess(consoleProc.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("Console restart pending and the restart token (#1786)", { concurrency: 2 }, () => {
  test("a disable marks the restart pending, and the token asks for it once without any session", async () => {
    await withConsole("restart-token", async ({ port, tempDir, password, session }) => {
      assert.equal((await meOf(port, session)).consoleRestartPending, null);

      const disabled = await api(port, "/api/settings/discord-oauth/disable", { cookie: session.cookie, csrf: session.csrf, body: { currentPassword: password } });
      assert.equal(disabled.status, 200);
      const { restartToken, restartRequired } = await disabled.json();
      assert.equal(restartRequired, true);
      assert.match(restartToken, /^[0-9a-f]{64}$/);

      const pending = (await meOf(port, session)).consoleRestartPending;
      assert.ok(pending && pending.since && /disabled/i.test(pending.reason));

      // No cookie at all: the token is the whole proof, as after a session ended.
      const accepted = await restartWith(port, restartToken);
      assert.equal(accepted.status, 202);
      assert.equal((await accepted.json()).ok, true);
      // Single use.
      assert.equal((await restartWith(port, restartToken)).status, 403);

      const rows = audit(tempDir).filter((row) => row.action === "setup.discord-restart");
      assert.deepEqual(rows.map((row) => [row.detail.ok, row.detail.via]), [[true, "restart-token"], [false, "restart-token"]]);
    });
  });

  test("a wrong or missing token never restarts, and without a token the route still needs a session", async () => {
    await withConsole("restart-token-bad", async ({ port, tempDir, password, session }) => {
      const disabled = await api(port, "/api/settings/discord-oauth/disable", { cookie: session.cookie, csrf: session.csrf, body: { currentPassword: password } });
      const { restartToken } = await disabled.json();

      assert.equal((await restartWith(port, "0".repeat(64))).status, 403);
      assert.equal((await restartWith(port, restartToken.slice(0, 63))).status, 403);
      assert.equal((await api(port, "/api/setup/discord-restart", { body: {} })).status, 401);
      // The real token was not spent by the failures.
      assert.equal((await restartWith(port, restartToken)).status, 202);
      assert.equal(audit(tempDir).filter((row) => row.action === "setup.discord-restart" && row.detail.ok === true).length, 1);
    });
  });

  test("a refused disable (wrong password) marks nothing pending and hands out no token", async () => {
    await withConsole("restart-token-refused", async ({ port, session }) => {
      const refused = await api(port, "/api/settings/discord-oauth/disable", { cookie: session.cookie, csrf: session.csrf, body: { currentPassword: "not-the-password" } });
      assert.equal(refused.status, 400);
      assert.equal("restartToken" in (await refused.json()), false);
      assert.equal((await meOf(port, session)).consoleRestartPending, null);
    });
  });
});
