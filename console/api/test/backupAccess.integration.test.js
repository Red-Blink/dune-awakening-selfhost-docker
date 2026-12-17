import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startTestConsole } from "../test-support/consoleHttp.js";

test("backup routes enforce the caller and confirmation before touching files or starting tasks", { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "dune-archive-access-"));
  const directory = join(root, "runtime/backups/db");
  const password = randomBytes(24).toString("hex");
  let app;
  try {
    await mkdir(directory, { recursive: true });
    await mkdir(join(root, "runtime/scripts"), { recursive: true });
    await writeFile(join(root, "runtime/scripts/dune"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    app = startTestConsole({
      NODE_ENV: "test", DUNE_DOCKER_DIR: root, ADMIN_MOCK_MODE: "1",
      ADMIN_PASSWORD: password, ADMIN_AUTH_DISABLED: "0", ADMIN_SECURE_COOKIES: "0", ADMIN_ALLOWED_IPS: ""
    });
    const url = (await app.ready) + "/api";
    const post = (path, headers, body) => fetch(url + path, {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const login = await post("/auth/login", {}, { password });
    assert.equal(login.status, 200);
    const owner = {
      cookie: login.headers.get("set-cookie").split(";")[0],
      "x-csrf-token": (await login.json()).csrfToken
    };
    async function key(name, backups) {
      const response = await post("/settings/api-keys", owner, { name, scopes: { backups } });
      assert.equal(response.status, 200);
      const { secret } = await response.json();
      return { authorization: "Bearer " + secret };
    }
    const read = await key("Listing", "read");
    const write = await key("Scheduler", "write");
    const download = await key("Archive", ["backups:download-database"]);
    const custom = await key("Custom", ["backups:read", "backups:import", "backups:restore", "backups:import-system", "backups:restore-system"]);
    const archive = "/backups/system/dune-system-20260907-004052-6506-28750.tar.gz.enc/restore";
    const upload = headers => {
      const form = new FormData();
      form.append("backup", new Blob(["fixture"]), "fixture.backup");
      form.append("metadata", new Blob(["origin: manual\n"]), "fixture.backup.yaml");
      return fetch(url + "/backups/import-external", { method: "POST", headers, body: form });
    };
    for (const headers of [read, write, custom, download]) {
      assert.equal((await upload(headers)).status, 403);
      assert.equal((await post("/backups/system/import", headers, {})).status, 403);
      assert.equal((await post("/backups/restore", headers, { backup: "fixture.backup", confirmRestore: true })).status, 403);
      assert.equal((await post(archive, headers, { apply: false })).status, 403);
      assert.equal((await post(archive, headers, { apply: true })).status, 403);
    }
    assert.deepEqual(await readdir(directory), []);
    const imported = await upload(owner);
    assert.equal(imported.status, 200);
    const { backup } = await imported.json();
    const path = url + "/backups/" + encodeURIComponent(backup) + "/download";
    for (const headers of [read, write, custom]) {
      assert.equal((await fetch(path, { headers })).status, 403);
    }
    for (const headers of [owner, download]) {
      const response = await fetch(path, { headers });
      assert.equal(response.status, 200);
      assert.ok((await response.arrayBuffer()).byteLength > 0);
    }
    for (const confirmRestore of [undefined, false, "true", 1]) {
      assert.equal((await post("/backups/restore", owner, { backup, confirmRestore })).status, 400);
    }
    assert.equal((await post("/backups/restore", owner, { backup, confirmRestore: true })).status, 202);
  } finally {
    await app?.stop();
    await rm(root, { recursive: true, force: true });
  }
});
