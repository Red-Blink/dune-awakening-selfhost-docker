import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TOTP_ATTEMPT_LIMIT } from "../src/auth/secondFactorStore.js";
import {
  api, codeFor, enroll, getFreePort, login, nextTotpCode,
  secondFactorPath, startConsole, stopProcess, waitForHealth,
} from "../test-support/consoleHarness.js";

async function withConsole(t, run) {
  const tempDir = mkdtempSync(join(tmpdir(), "code-limit-"));
  const port = await getFreePort();
  const running = startConsole(port, tempDir, { CONSOLE_TOTP_ENABLED: "1" });
  t.after(async () => {
    await stopProcess(running.child);
    rmSync(tempDir, { recursive: true, force: true });
  });
  await waitForHealth(port, 20000, running.logs);
  await run({ port, tempDir });
}

function wrongCode(secret) {
  const near = new Set([-2, -1, 0, 1, 2].map((step) => codeFor(secret, step)));
  return ["000000", "000001", "000002", "000003", "000004", "000005"].find((code) => !near.has(code));
}

const totpState = (tempDir) => JSON.parse(readFileSync(secondFactorPath(tempDir), "utf8")).totp;

test("sign-in stops checking authenticator codes after the account's limit, and a recovery code still works", async (t) => {
  await withConsole(t, async ({ port, tempDir }) => {
    const { password, secret, enrollmentCodes, step } = await enroll(port, tempDir, { assert });
    for (let i = 0; i < TOTP_ATTEMPT_LIMIT; i++) {
      assert.equal((await login(port, { password, totpCode: wrongCode(secret) })).status, 401);
    }

    const res = await api(port, "/api/auth/login", { body: { password, totpCode: (await nextTotpCode(secret, step)).code } });
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get("retry-after")) > 0);
    const body = await res.json();
    assert.match(body.error, /too many incorrect authenticator codes/i);
    assert.equal(body.recoveryAvailable, true);

    const recovery = await login(port, { password, recoveryCode: enrollmentCodes[0] });
    assert.equal(recovery.body.resetupRequired, true);
  });
});

test("attempts without the password are not counted against the account", async (t) => {
  await withConsole(t, async ({ port, tempDir }) => {
    const { password, secret, step } = await enroll(port, tempDir, { assert });
    for (let i = 0; i < TOTP_ATTEMPT_LIMIT + 1; i++) {
      assert.equal((await login(port, { password: "not-the-password", totpCode: wrongCode(secret) })).status, 401);
    }

    assert.equal(totpState(tempDir).failedAttempts, undefined);
    const owner = await login(port, { password, totpCode: (await nextTotpCode(secret, step)).code });
    assert.equal(owner.body.authenticated, true);
  });
});

test("a settings action reports the code limit", async (t) => {
  await withConsole(t, async ({ port, tempDir }) => {
    const { password, secret, step } = await enroll(port, tempDir, { assert });
    const next = await nextTotpCode(secret, step);
    const owner = await login(port, { password, totpCode: next.code });
    const file = secondFactorPath(tempDir);
    const state = JSON.parse(readFileSync(file, "utf8"));
    Object.assign(state.totp, { failedAttempts: TOTP_ATTEMPT_LIMIT, lockedUntil: Date.now() + 60_000 });
    writeFileSync(file, JSON.stringify(state), { mode: 0o600 });

    const res = await api(port, "/api/auth/2fa/disable", {
      cookie: owner.cookie, csrf: owner.csrf, body: { currentPassword: password, totpCode: codeFor(secret, 1) },
    });
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get("retry-after")) > 0);
    assert.match((await res.json()).error, /too many incorrect authenticator codes/i);
  });
});
