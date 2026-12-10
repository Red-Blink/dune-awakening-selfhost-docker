import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pgConnectionConfig, withIsolatedDatabase } from "./pgIntegrationDb.js";
import { SCHEMA, SEED } from "./appearanceFixture.js";

// The real server over real HTTP against a real throwaway Postgres, shared by the
// appearance route tests. By default ADMIN_AUTH_DISABLED gives an owner-level
// principal, so a refusal is the router's, not the policy's; a test that wants the
// real authentication passes env { ADMIN_AUTH_DISABLED: "0", ... } and a
// beforeStart hook that prepares the install directory (for example an API key store).

const API_ROOT = resolve(import.meta.dirname, "..");

function databaseEnv(database) {
  const cfg = pgConnectionConfig(database);
  if (cfg.connectionString) {
    const url = new URL(cfg.connectionString);
    url.pathname = `/${database}`;
    return { ADMIN_DATABASE_URL: url.toString() };
  }
  return { DUNE_DB_HOST: cfg.host, DUNE_DB_PORT: String(cfg.port), DUNE_DB_NAME: database, DUNE_DB_USER: cfg.user, DUNE_DB_PASSWORD: cfg.password };
}

export async function withConsole(t, { prepare, beforeStart, env = {} } = {}, run) {
  return withIsolatedDatabase(t, { namePrefix: "dune_appearance_http", unavailableLabel: "the appearance HTTP integration test" }, async (pool, database) => {
    await pool.query(SCHEMA);
    await pool.query(SEED);
    if (prepare) await prepare(pool);
    const root = mkdtempSync(join(tmpdir(), "dune-appearance-http-"));
    mkdirSync(join(root, "runtime"), { recursive: true });
    mkdirSync(join(root, "console/web/dist"), { recursive: true });
    symlinkSync(resolve(API_ROOT, "../../runtime/data"), join(root, "runtime/data"));
    writeFileSync(join(root, "VERSION"), "test\n");
    if (beforeStart) await beforeStart({ root, pool, database });
    const probe = createServer();
    await new Promise((done) => probe.listen(0, "127.0.0.1", done));
    const { port } = probe.address();
    await new Promise((done) => probe.close(done));
    const child = spawn(process.execPath, ["src/server.js"], {
      cwd: API_ROOT, stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env, DUNE_DOCKER_DIR: root, ADMIN_AUTH_DISABLED: "1", ADMIN_BIND_HOST: "127.0.0.1", ADMIN_BIND_PORT: String(port),
        ADMIN_STATIC_DIR: join(root, "console/web/dist"), ADMIN_APPEARANCE_BASE_CACHE_MS: "0",
        // An address allow-list or proxy in the developer's own environment must not change what the test sees on loopback.
        ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "", NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1",
        ...databaseEnv(database), ...env
      }
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const exited = once(child, "exit");
    try {
      let ready = false;
      for (let i = 0; i < 100 && !ready && child.exitCode === null; i++) {
        try { ready = (await fetch(`http://127.0.0.1:${port}/api/health`)).ok; } catch { /* not listening yet */ }
        if (!ready) await new Promise((done) => setTimeout(done, 150));
      }
      assert.equal(ready, true, output);
      const call = async (method, path, { headers = {} } = {}) => {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: method === "GET" || method === "HEAD" || method === "OPTIONS" ? undefined : "{}" });
        const text = await response.text();
        let body = null;
        try { body = JSON.parse(text); } catch { /* not JSON */ }
        return { status: response.status, headers: response.headers, text, body };
      };
      return await run({ call, pool, database, root, port, logs: () => output });
    } finally {
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(force);
      rmSync(root, { recursive: true, force: true });
    }
  });
}
