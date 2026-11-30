import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  api, cookieFrom, codeFor, enroll, getFreePort, login, nextTotpCode,
  secondFactorPath, startConsole, stopProcess, waitForHealth,
} from "../test-support/consoleHarness.js";

async function withConsole(t, run) {
  const tempDir = mkdtempSync(join(tmpdir(), "recovery-interrupted-"));
  let running;
  const boot = async () => {
    await stopProcess(running?.child);
    const port = await getFreePort();
    running = startConsole(port, tempDir, { CONSOLE_TOTP_ENABLED: "1" });
    await waitForHealth(port, 20000, running.logs);
    return port;
  };
  t.after(async () => {
    await stopProcess(running?.child);
    rmSync(tempDir, { recursive: true, force: true });
  });
  await run({ tempDir, boot });
}

test("signing out of a re-setup: the same password and recovery code open a new one that completes", async (t) => {
  await withConsole(t, async ({ tempDir, boot }) => {
    const port = await boot();
    const { password, enrollmentCodes } = await enroll(port, tempDir, { assert });
    const first = await login(port, { password, recoveryCode: enrollmentCodes[0] });
    assert.equal(first.body.resetupRequired, true);
    assert.equal((await api(port, "/api/auth/logout", { cookie: first.cookie, csrf: first.csrf })).status, 200);

    const again = await login(port, { password, recoveryCode: enrollmentCodes[0] });
    assert.equal(again.status, 200);
    assert.equal(again.body.resetupRequired, true);
    const setup = await (await api(port, "/api/auth/2fa/setup", { cookie: again.cookie, csrf: again.csrf })).json();
    const confirm = await api(port, "/api/auth/2fa/confirm", { cookie: again.cookie, csrf: again.csrf, body: { code: codeFor(setup.secret) } });
    assert.equal(confirm.status, 200);
    assert.equal((await confirm.json()).reconfigured, true);
    assert.equal((await login(port, { password, recoveryCode: enrollmentCodes[0] })).status, 401);
  });
});

test("restarting a recovery ends the earlier re-setup session and does not outlast the window", async (t) => {
  await withConsole(t, async ({ tempDir, boot }) => {
    const port = await boot();
    const { password, enrollmentCodes } = await enroll(port, tempDir, { assert });
    const first = await login(port, { password, recoveryCode: enrollmentCodes[0] });
    const file = secondFactorPath(tempDir);
    const state = JSON.parse(readFileSync(file, "utf8"));
    state.recovery.expiresAt = Date.now() + 60_000;
    writeFileSync(file, JSON.stringify(state), { mode: 0o600 });

    const res = await api(port, "/api/auth/login", { body: { password, recoveryCode: enrollmentCodes[0] } });
    assert.equal(res.status, 200);
    const maxAge = Number(/max-age=(\d+)/i.exec(res.headers.getSetCookie().find((v) => v.startsWith("asc_session=")))[1]);
    assert.ok(maxAge > 0 && maxAge <= 60, `Max-Age ${maxAge} stays inside the pending window`);
    assert.equal((await api(port, "/api/auth/2fa/setup", { cookie: first.cookie, csrf: first.csrf })).status, 403);
    const csrf = (await res.json()).csrfToken;
    assert.equal((await api(port, "/api/auth/2fa/setup", { cookie: cookieFrom(res), csrf })).status, 200);
  });
});

test("a console restart during re-setup: after the window the current authenticator code works", async (t) => {
  await withConsole(t, async ({ tempDir, boot }) => {
    let port = await boot();
    const { password, secret, enrollmentCodes, step } = await enroll(port, tempDir, { assert });
    assert.equal((await login(port, { password, recoveryCode: enrollmentCodes[0] })).status, 200);

    port = await boot();
    const during = await login(port, { password, totpCode: codeFor(secret, 1) });
    assert.equal(during.status, 401);
    assert.equal(during.body.recoveryAvailable, true);
    assert.match(during.body.error, /same recovery code/);

    // Move the stored expiry into the past instead of waiting ten minutes.
    const file = secondFactorPath(tempDir);
    const state = JSON.parse(readFileSync(file, "utf8"));
    state.recovery.expiresAt = Date.now() - 1;
    writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
    port = await boot();
    const after = await login(port, { password, totpCode: (await nextTotpCode(secret, step)).code });
    assert.equal(after.body.authenticated, true);
  });
});

test("regenerate, disable and password change during a pending recovery say how it ends", async (t) => {
  await withConsole(t, async ({ tempDir, boot }) => {
    const port = await boot();
    const { password, secret, enrollmentCodes, step } = await enroll(port, tempDir, { assert });
    const next = await nextTotpCode(secret, step);
    const owner = await login(port, { password, totpCode: next.code });
    assert.equal(owner.body.authenticated, true);
    assert.equal((await login(port, { password, recoveryCode: enrollmentCodes[0] })).status, 200);

    for (const path of ["/api/auth/2fa/recovery-codes/regenerate", "/api/auth/2fa/disable", "/api/settings/admin-password"]) {
      const res = await api(port, path, {
        cookie: owner.cookie, csrf: owner.csrf,
        body: { currentPassword: password, newPassword: "Another-Long-Passphrase-1!", totpCode: codeFor(secret, 1) },
      });
      const { error } = await res.json();
      assert.equal(res.status, 400, `${path}: ${error}`);
      assert.match(error, /sign(ing)? in with your password and the same recovery code/i, path);
      assert.match(error, /works again in \d+ minutes?/i, path);
    }
  });
});
