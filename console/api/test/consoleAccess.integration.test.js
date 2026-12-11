import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { get } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

test("real Console upgrade preserves login and activates restrictions only after a safe authenticated review", { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "dune-console-access-"));
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: resolve(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "test", DUNE_DOCKER_DIR: root,
      ADMIN_MOCK_MODE: "1", ADMIN_PASSWORD: "Dummy-Console-Password-123",
      ADMIN_AUTH_DISABLED: "0", ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "127.0.0.1",
      ADMIN_BIND_HOST: "127.0.0.1", ADMIN_BIND_PORT: "0", ADMIN_SECURE_COOKIES: "0" }
  });
  const exited = once(child, "exit");
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  let base;
  async function otherClientStatus() {
    return await new Promise((resolveStatus, reject) => {
      get(`${base}/api/health`, { localAddress: "127.0.0.2" }, (res) => {
        res.resume(); res.on("end", () => resolveStatus(res.statusCode));
      }).on("error", reject);
    });
  }
  try {
    // Read the address from this child so the test never probes another listener.
    for (let i = 0; i < 100; i++) {
      base = stdout.match(/API listening on (http:\/\/127\.0\.0\.1:\d+)\s/)?.[1];
      if (base || child.exitCode !== null || child.signalCode !== null) break;
      await delay(100);
    }
    assert.ok(base, `Console did not report a listening address.\n${stdout}${stderr}`);
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
    assert.equal(await otherClientStatus(), 200); // old effective access preserved
    assert.equal((await fetch(`${base}/api/auth/state`).then((r) => r.json())).config.consoleAccessReviewRequired, true);
    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "Dummy-Console-Password-123" })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";", 1)[0];
    const state = await fetch(`${base}/api/auth/state`, { headers: { cookie } }).then((r) => r.json());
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
    child.kill("SIGTERM"); await exited; await rm(root, { recursive: true, force: true });
  }
});
