import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { readFileSync as readSource } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  getFreePort, startConsole, waitForHealth, stopProcess, api, login, cookieFrom,
  readGeneratedPassword, auditLogPath,
} from "../test-support/consoleHarness.js";
import { SYNTHETIC_DISCORD_ID } from "../test-support/syntheticIds.js";

// #1786: a saved change that needs a console restart is remembered by the
// server (shown to every signed-in administrator), and the restart can be asked
// for with a one-time token, because disabling Discord sign in ends the session
// that would otherwise have to ask.
const DISCORD_ENV = {
  DISCORD_OAUTH_CLIENT_ID: SYNTHETIC_DISCORD_ID,
  DISCORD_OAUTH_CLIENT_SECRET: "shh-its-a-secret",
  DISCORD_OAUTH_REDIRECT_URI: "https://console.example.org/api/auth/discord/callback",
  DISCORD_HOME_GUILD_ID: "111111111111111111",
  DISCORD_CONSOLE_ADMIN_ROLE_IDS: "400000000000000002",
};

const audit = (tempDir) => (existsSync(auditLogPath(tempDir))
  ? readFileSync(auditLogPath(tempDir), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  : []);
const restartWith = (port, token, session) => fetch(`http://127.0.0.1:${port}/api/setup/discord-restart`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-console-restart-token": token, ...(session ? { cookie: `asc_session=${session.cookie}`, "x-csrf-token": session.csrf } : {}) },
  body: "{}",
});
const meOf = async (port, session) => (await api(port, "/api/auth/me", { method: "GET", cookie: session.cookie })).json();
// #1787: a security change ends every other session and moves the acting one to a new
// session id and cookie (the old cookie is dead). Follow the new cookie the way a browser
// does, and keep the old one in session.previousCookie so a test can pin that it is dead.
const secure = async (port, session, route, body) => {
  const res = await api(port, `/api/settings/discord-oauth/${route}`, { cookie: session.cookie, csrf: session.csrf, body });
  const next = cookieFrom(res);
  if (next) { session.previousCookie = session.cookie; session.cookie = next; }
  return res;
};

// Mock mode: the restart takes its in-flight guard but starts no helper container.
// fileSecret: the Client Secret lives in its file, not in the environment (Forget refuses an
// environment-managed secret), as discordOAuthDisable.integration.test.js sets it up.
async function withConsole(name, fn, { mock = true, fileSecret = false, extraEnv = {} } = {}) {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), `${name}-`));
  const { DISCORD_OAUTH_CLIENT_SECRET: secret, ...envWithoutSecret } = DISCORD_ENV;
  if (fileSecret) {
    mkdirSync(join(tempDir, "runtime", "secrets"), { recursive: true });
    writeFileSync(join(tempDir, "runtime", "secrets", "discord-oauth-client-secret.txt"), `${secret}\n`, { mode: 0o600 });
    writeFileSync(join(tempDir, ".env"), [
      `DISCORD_OAUTH_CLIENT_ID=${DISCORD_ENV.DISCORD_OAUTH_CLIENT_ID}`,
      `DISCORD_OAUTH_REDIRECT_URI="${DISCORD_ENV.DISCORD_OAUTH_REDIRECT_URI}"`,
      `DISCORD_HOME_GUILD_ID=${DISCORD_ENV.DISCORD_HOME_GUILD_ID}`,
      `DISCORD_CONSOLE_ADMIN_ROLE_IDS=${DISCORD_ENV.DISCORD_CONSOLE_ADMIN_ROLE_IDS}`,
    ].join("\n") + "\n");
  }
  const consoleProc = startConsole(port, tempDir, { ...(fileSecret ? envWithoutSecret : DISCORD_ENV), DUNE_COMPOSE_PROJECT_NAME: "", COMPOSE_PROJECT_NAME: "", ...(mock ? { ADMIN_MOCK_MODE: "1" } : {}), ...extraEnv });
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

      const disabled = await secure(port, session, "disable", { currentPassword: password });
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

  test("the acting session is moved to a new cookie by the change; the old cookie is dead and the token still restarts without any session (#1787)", async () => {
    await withConsole("restart-token-rotated-session", async ({ port, password, session }) => {
      const disabled = await secure(port, session, "disable", { currentPassword: password });
      assert.equal(disabled.status, 200);
      const { restartToken } = await disabled.json();
      assert.ok(session.previousCookie && session.cookie !== session.previousCookie, "the acting session got a new cookie");
      // The cookie taken before the change ends with the generation: neither /me nor a restart accepts it.
      assert.equal((await api(port, "/api/auth/me", { method: "GET", cookie: session.previousCookie })).status, 401);
      assert.equal((await restartWith(port, "stale-token", { cookie: session.previousCookie, csrf: session.csrf })).status, 403);
      // The new cookie is the acting owner's session.
      assert.equal((await api(port, "/api/auth/me", { method: "GET", cookie: session.cookie })).status, 200);
      // The token needs no session at all.
      assert.equal((await restartWith(port, restartToken)).status, 202);
    });
  });

  test("a wrong or missing token never restarts, and without a token the route still needs a session", async () => {
    await withConsole("restart-token-bad", async ({ port, tempDir, password, session }) => {
      const disabled = await secure(port, session, "disable", { currentPassword: password });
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
      const refused = await secure(port, session, "disable", { currentPassword: "not-the-password" });
      assert.equal(refused.status, 400);
      assert.equal("restartToken" in (await refused.json()), false);
      assert.equal((await meOf(port, session)).consoleRestartPending, null);
    });
  });

  test("enable and forget hand back a token, mark the restart pending, and the token restarts once", async () => {
    await withConsole("restart-token-enable-forget", async ({ port, tempDir, password, session }) => {
      const disabled = await secure(port, session, "disable", { currentPassword: password });
      assert.equal(disabled.status, 200);
      const enabled = await secure(port, session, "enable", {});
      assert.equal(enabled.status, 200);
      const enableToken = (await enabled.json()).restartToken;
      assert.match(enableToken, /^[0-9a-f]{64}$/);
      assert.match((await meOf(port, session)).consoleRestartPending.reason, /enabled/i);
      // Rotation: a later save replaces the earlier token.
      const forgotten = await secure(port, session, "forget", { currentPassword: password });
      const forgetBody = await forgotten.json();
      assert.equal(forgotten.status, 200, JSON.stringify(forgetBody));
      assert.match(forgetBody.restartToken, /^[0-9a-f]{64}$/);
      assert.notEqual(forgetBody.restartToken, enableToken);
      assert.match((await meOf(port, session)).consoleRestartPending.reason, /removed/i);
      assert.equal((await restartWith(port, enableToken)).status, 403, "the replaced token is dead");
      assert.equal((await restartWith(port, forgetBody.restartToken)).status, 202);
      // The success row names who was issued the token, never the token itself.
      const ok = audit(tempDir).filter((row) => row.action === "setup.discord-restart" && row.detail.ok === true);
      assert.equal(ok.length, 1);
      assert.equal(ok[0].detail.via, "restart-token");
      assert.equal(ok[0].detail.issuedTo.tier, "owner");
      assert.equal(JSON.stringify(ok[0]).includes(forgetBody.restartToken), false);
    }, { fileSecret: true });
  });

  test("a spent or expired token falls through to a still-signed-in owner's session instead of a 403", async () => {
    await withConsole("restart-token-fallthrough", async ({ port, password, session }) => {
      const { restartToken } = await (await secure(port, session, "disable", { currentPassword: password })).json();
      assert.equal((await restartWith(port, restartToken)).status, 202);
      // The banner always sends the token it stored. Spent (the same path as expired): no session -> 403.
      assert.equal((await restartWith(port, restartToken)).status, 403);
      // With the owner's session it is the session that decides.
      const viaSession = await restartWith(port, restartToken, session);
      assert.equal(viaSession.status, 202);
      assert.equal((await viaSession.json()).ok, true);
      // A session without a CSRF token is still refused by the session path.
      const noCsrf = await fetch(`http://127.0.0.1:${port}/api/setup/discord-restart`, { method: "POST", headers: { "content-type": "application/json", "x-console-restart-token": restartToken, cookie: `asc_session=${session.cookie}` }, body: "{}" });
      assert.equal(noCsrf.status, 403);
    });
  });

  test("wrong tokens are rate limited per address and the failure audit is written once, not per attempt", async () => {
    await withConsole("restart-token-flood", async ({ port, tempDir }) => {
      const statuses = [];
      for (let i = 0; i < 14; i += 1) statuses.push((await restartWith(port, `bad-${i}`)).status);
      assert.deepEqual(statuses.slice(0, 10), Array(10).fill(403));
      assert.deepEqual(statuses.slice(10), Array(4).fill(429));
      const rows = audit(tempDir).filter((row) => row.action === "setup.discord-restart");
      assert.ok(rows.length <= 2, `one invalid row and one throttled row at most, got ${rows.length}`);
      assert.ok(rows.some((row) => row.detail.throttled === true));
    });
  });

  test("a second restart request while one is in flight does not start another helper", async () => {
    await withConsole("restart-in-flight", async ({ port, session }) => {
      const first = await api(port, "/api/setup/discord-restart", { cookie: session.cookie, csrf: session.csrf, body: {} });
      assert.equal(first.status, 202);
      assert.match((await first.json()).message, /Rebuilding the Console/);
      const second = await api(port, "/api/setup/discord-restart", { cookie: session.cookie, csrf: session.csrf, body: {} });
      assert.equal(second.status, 202);
      assert.match((await second.json()).message, /already in progress/);
    });
  });

  test("a console that cannot start the helper says so (409) instead of reporting a restart that never happens", async () => {
    await withConsole("restart-unavailable", async ({ port, session }) => {
      const refused = await api(port, "/api/setup/discord-restart", { cookie: session.cookie, csrf: session.csrf, body: {} });
      assert.equal(refused.status, 409);
      assert.match((await refused.json()).error, /dune console restart/);
    }, { mock: false });
  });

  test("a valid token is not spent when the restart was already running: it can be used again", async () => {
    await withConsole("restart-token-inflight", async ({ port, password, session }) => {
      const { restartToken } = await (await secure(port, session, "disable", { currentPassword: password })).json();
      // A session restart takes the in-flight guard.
      assert.equal((await api(port, "/api/setup/discord-restart", { cookie: session.cookie, csrf: session.csrf, body: {} })).status, 202);
      for (let i = 0; i < 2; i += 1) {
        const again = await restartWith(port, restartToken);
        assert.equal(again.status, 202, `attempt ${i + 1}`);
        assert.match((await again.json()).message, /already in progress/);
      }
    });
  });

  test("a valid token is not spent when the console cannot restart itself (409): it still answers 409, not 403", async () => {
    await withConsole("restart-token-unavailable", async ({ port, password, session }) => {
      const { restartToken } = await (await secure(port, session, "disable", { currentPassword: password })).json();
      for (let i = 0; i < 2; i += 1) {
        const refused = await restartWith(port, restartToken);
        assert.equal(refused.status, 409, `attempt ${i + 1}`);
        assert.match((await refused.json()).error, /dune console restart/);
      }
    }, { mock: false });
  });

  test("wrong tokens from an address never block a valid token or a signed-in owner from that address", async () => {
    await withConsole("restart-token-shared-address", async ({ port, password, session }) => {
      const { restartToken } = await (await secure(port, session, "disable", { currentPassword: password })).json();
      const statuses = [];
      for (let i = 0; i < 12; i += 1) statuses.push((await restartWith(port, `bad-${i}`)).status);
      assert.equal(statuses.at(-1), 429, "the address is limited for callers with no usable proof");
      // The holder of the real token, on the same address, still gets through.
      assert.equal((await restartWith(port, restartToken)).status, 202);
      // A signed-in owner whose banner sends a stale token is decided by the session, not the limiter.
      const viaSession = await restartWith(port, "stale-token", session);
      assert.equal(viaSession.status, 202);
    });
  });

  test("the restart token is issued only to an actor who may also call the restart route", () => {
    const source = readSource(new URL("../src/server.js", import.meta.url), "utf8");
    // Every issuing route passes its session, and the issuer checks settings:write (the restart route's own action).
    for (const reason of ["Discord sign in was disabled", "Discord sign in was enabled", "The Discord connection was removed"]) {
      assert.ok(source.includes(`markConsoleRestartPending("${reason}", session)`), reason);
    }
    const start = source.indexOf("function markConsoleRestartPending");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    assert.match(body, /evaluate\(actorSession, "settings:write"\)/);
    assert.match(body, /revoke\(\)/);
  });
});

// A real (non-mock) restart spawns `docker run -d ...` for the helper. A stand-in `docker` that exits with a chosen
// code lets the test see what the console does when the helper cannot start (1) and when it has started (0).
function fakeDockerEnv(exitCode) {
  const dir = mkdtempSync(join(tmpdir(), "fake-docker-"));
  const script = join(dir, "docker");
  writeFileSync(script, `#!/bin/sh\nexit ${exitCode}\n`);
  chmodSync(script, 0o755);
  return { dir, env: { PATH: `${dir}:${process.env.PATH}`, DUNE_COMPOSE_PROJECT_NAME: "fake-project" } };
}
const settle = () => new Promise((r) => setTimeout(r, 2500)); // the helper starts 750 ms after the answer

describe("The restart token is spent only when the helper has started (#1786)", { concurrency: 1 }, () => {
  test("a helper that cannot start frees the guard and leaves the token valid for another try", async () => {
    const fake = fakeDockerEnv(1);
    try {
      await withConsole("restart-token-helper-fails", async ({ port, password, session }) => {
        const { restartToken } = await (await secure(port, session, "disable", { currentPassword: password })).json();
        const first = await restartWith(port, restartToken);
        assert.equal(first.status, 202);
        assert.match((await first.json()).message, /Rebuilding the Console/);
        await settle();
        const again = await restartWith(port, restartToken);
        assert.equal(again.status, 202, "the token still works after the helper failed to start");
        assert.match((await again.json()).message, /Rebuilding the Console/, "and the guard was freed, so a new helper is asked for");
      }, { mock: false, extraEnv: fake.env });
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });

  test("a helper that started spends the token: it cannot be used again", async () => {
    const fake = fakeDockerEnv(0);
    try {
      await withConsole("restart-token-helper-starts", async ({ port, password, session }) => {
        const { restartToken } = await (await secure(port, session, "disable", { currentPassword: password })).json();
        assert.equal((await restartWith(port, restartToken)).status, 202);
        await settle();
        assert.equal((await restartWith(port, restartToken)).status, 403, "spent once the helper was started");
      }, { mock: false, extraEnv: fake.env });
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });
});
