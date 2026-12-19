import test from "node:test";
import assert from "node:assert/strict";
import { get } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTestConsole } from "../test-support/consoleHttp.js";

test("real Console upgrade preserves login and activates restrictions only after a safe authenticated review", { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "dune-console-access-"));
  const { ready, stop } = startTestConsole({
    NODE_ENV: "test", DUNE_DOCKER_DIR: root,
    ADMIN_MOCK_MODE: "1", ADMIN_PASSWORD: "Dummy-Console-Password-123",
    ADMIN_AUTH_DISABLED: "0", ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "127.0.0.1",
    ADMIN_SECURE_COOKIES: "0"
  });
  try {
    const base = await ready;
    function otherClientStatus() {
      return new Promise((resolveStatus, reject) => {
        get(`${base}/api/health`, { localAddress: "127.0.0.2" }, (res) => {
          res.resume(); res.on("end", () => resolveStatus(res.statusCode));
        }).on("error", reject);
      });
    }
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
    assert.equal(await otherClientStatus(), 200); // old effective access preserved
    assert.equal((await fetch(`${base}/api/auth/state`).then((r) => r.json())).config.consoleAccessReviewRequired, undefined);
    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "Dummy-Console-Password-123" })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";", 1)[0];
    const state = await fetch(`${base}/api/auth/state`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(state.config.consoleAccessReviewRequired, true);
    const settings = await fetch(`${base}/api/settings`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(settings.consoleAccess.canConfirm, true);
    const endpoint = `${base}/api/settings/console-access/confirm`;
    const body = { confirmed: true, fingerprint: settings.consoleAccess.fingerprint };
    assert.equal((await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status, 401);
    const confirmed = await fetch(endpoint, { method: "POST",
      headers: { cookie, "content-type": "application/json", "x-csrf-token": state.csrfToken }, body: JSON.stringify(body) });
    assert.equal(confirmed.status, 200);
    assert.equal((await confirmed.json()).pending, false);
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
    assert.equal(await otherClientStatus(), 403);
  } finally {
    await stop();
    await rm(root, { recursive: true, force: true });
  }
});
