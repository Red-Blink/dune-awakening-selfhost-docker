import test from "node:test";
import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTestConsole } from "../test-support/consoleHttp.js";

test("HTTP login accepts an existing scrypt password file", { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "dune-auth-hash-"));
  const secretDir = join(root, "runtime/secrets");
  await mkdir(secretDir, { recursive: true });
  const password = "Dummy-Console-Password-123";
  const salt = "0123456789abcdef0123456789abcdef";
  const key = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  await writeFile(join(secretDir, "admin-web-password.txt"), `scrypt$${salt}$${key.toString("hex")}\n`, { mode: 0o600 });

  const { ready, stop } = startTestConsole({
    NODE_ENV: "test",
    DUNE_DOCKER_DIR: root,
    ADMIN_MOCK_MODE: "1",
    ADMIN_PASSWORD: "",
    ADMIN_AUTH_DISABLED: "0",
    ADMIN_ALLOWED_IPS: "",
    ADMIN_SECURE_COOKIES: "0"
  });

  try {
    const base = await ready;

    const rejected = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "wrong" })
    });
    assert.equal(rejected.status, 401);

    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0] || "";
    assert.match(cookie, /^asc_session=/);

    const state = await fetch(`${base}/api/auth/state`, { headers: { cookie } });
    assert.equal(state.status, 200);
    assert.equal((await state.json()).authenticated, true);
    const guest = await fetch(base + "/api/auth/state");
    // A signed-out caller sees the app identity and whether Discord sign-in is
    // offered (the login page needs it) -- nothing else.
    assert.deepEqual(Object.keys((await guest.json()).config).sort(), ["appName", "buildId", "discordOAuthConfigured", "discordOAuthDisabled", "discordSetupPendingRestart", "version"]);
    const signIn = async (value) => {
      const response = await fetch(base + "/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: value })
      });
      assert.equal(response.status, 200);
      const { csrfToken } = await response.json();
      return { "content-type": "application/json", cookie: response.headers.get("set-cookie").split(";")[0], "x-csrf-token": csrfToken };
    };
    const send = (path, headers, body) => fetch(base + "/api/settings/" + path, {
      method: "POST", headers, body: JSON.stringify(body)
    });
    const browser = await signIn(password);
    const key = await send("api-keys", browser, { name: "Integration", scopes: { maps: "read" } });
    assert.equal(key.status, 200);
    const updated = password + "A";
    assert.equal((await send("admin-password", browser, { currentPassword: password, newPassword: updated })).status, 200);
    for (const headers of [{ cookie }, browser]) {
      const old = await fetch(base + "/api/auth/state", { headers });
      assert.equal((await old.json()).authenticated, false);
    }
    const next = await signIn(updated);
    async function countKeys(headers) {
      const list = await fetch(base + "/api/settings/api-keys", { headers });
      return (await list.json()).keys.length;
    }
    assert.equal(await countKeys(next), 1);
    assert.equal((await send("admin-password", next, { currentPassword: updated, newPassword: password, revokeAllKeys: true })).status, 200);
    assert.equal(await countKeys(await signIn(password)), 0);
  } finally {
    await stop();
    await rm(root, { recursive: true, force: true });
  }
});
