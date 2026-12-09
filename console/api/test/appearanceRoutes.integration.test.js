import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { assertClean } from "../test-support/appearanceWalker.js";
import { BASE_1, BUGGY, PLACEABLE_OF_BASE_2, PLAYER_A, SCHEMA, SEED } from "../test-support/appearanceFixture.js";

// The real server over real HTTP against a real throwaway Postgres: the only
// way to show what a client actually receives (status, headers, body) and that
// verbs other than GET reach no handler. ADMIN_AUTH_DISABLED gives an
// owner-level principal, so a refusal below is the router's, not the policy's.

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

async function withConsole(t, { prepare, env = {} } = {}, run) {
  return withIsolatedDatabase(t, { namePrefix: "dune_appearance_http", unavailableLabel: "the appearance HTTP integration test" }, async (pool, database) => {
    await pool.query(SCHEMA);
    await pool.query(SEED);
    if (prepare) await prepare(pool);
    const root = mkdtempSync(join(tmpdir(), "dune-appearance-http-"));
    mkdirSync(join(root, "runtime"), { recursive: true });
    mkdirSync(join(root, "console/web/dist"), { recursive: true });
    symlinkSync(resolve(API_ROOT, "../../runtime/data"), join(root, "runtime/data"));
    writeFileSync(join(root, "VERSION"), "test\n");
    const probe = createServer();
    await new Promise((done) => probe.listen(0, "127.0.0.1", done));
    const { port } = probe.address();
    await new Promise((done) => probe.close(done));
    const child = spawn(process.execPath, ["src/server.js"], {
      cwd: API_ROOT, stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env, DUNE_DOCKER_DIR: root, ADMIN_AUTH_DISABLED: "1", ADMIN_BIND_HOST: "127.0.0.1", ADMIN_BIND_PORT: String(port),
        ADMIN_STATIC_DIR: join(root, "console/web/dist"), ADMIN_APPEARANCE_BASE_CACHE_MS: "0", ...databaseEnv(database), ...env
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
      const call = async (method, path) => {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
        const text = await response.text();
        let body = null;
        try { body = JSON.parse(text); } catch { /* not JSON */ }
        return { status: response.status, headers: response.headers, text, body };
      };
      return await run({ call, pool, database, logs: () => output });
    } finally {
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(force);
      rmSync(root, { recursive: true, force: true });
    }
  });
}

const LEAVES = [
  { entity: "players", id: PLAYER_A.pawn, label: "player" },
  { entity: "vehicles", id: BUGGY, label: "vehicle" },
  { entity: "bases", id: BASE_1, label: "base" }
];

test("real HTTP: each leaf answers 200 with the shared shape, private no-store, and a clean body", { timeout: 90000 }, async (t) => {
  await withConsole(t, {}, async ({ call, logs }) => {
    for (const leaf of LEAVES) {
      const response = await call("GET", `/api/${leaf.entity}/${leaf.id}/appearance`);
      assert.equal(response.status, 200, `${leaf.label}: ${response.text}\n${logs()}`);
      assert.equal(response.headers.get("cache-control"), "private, no-store", leaf.label);
      assert.equal(typeof response.body.capabilities, "object", leaf.label);
      assert.ok(Object.values(response.body.capabilities).every((flag) => flag === true), `${leaf.label}: every section supported on the full schema`);
      assertClean(assert, response.body, `${leaf.label} appearance`);
    }
    const player = (await call("GET", `/api/players/${PLAYER_A.pawn}/appearance`)).body;
    assert.equal(player.helmetShown, true);
    assert.equal(player.worn.length, 10);
    const vehicle = (await call("GET", `/api/vehicles/${BUGGY}/appearance`)).body;
    assert.equal(vehicle.look, "MTX_Buggy_Nomad");
    assert.deepEqual(vehicle.partDyes, [{ swatch: "VehicleDyeSand", parts: 2 }, { swatch: "VehicleDyeRed", parts: 1 }]);
    const base = (await call("GET", `/api/bases/${BASE_1}/appearance`)).body;
    assert.equal(base.dyed[0].count, 2);
  });
});

test("real HTTP: POST, PUT, PATCH and DELETE on a leaf reach no handler and change nothing", { timeout: 90000 }, async (t) => {
  await withConsole(t, {}, async ({ call, pool, logs }) => {
    const snapshot = async () => JSON.stringify([
      (await pool.query("select id, class, properties from dune.actors order by id")).rows,
      (await pool.query("select * from dune.items order by id")).rows,
      (await pool.query("select * from dune.vehicle_modules order by id")).rows
    ]);
    const before = await snapshot();
    for (const leaf of LEAVES) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const response = await call(method, `/api/${leaf.entity}/${leaf.id}/appearance`);
        assert.equal(response.status, 404, `${method} /api/${leaf.entity}/{id}/appearance answered ${response.status}: ${response.text}\n${logs()}`);
      }
    }
    assert.equal(await snapshot(), before, "a non-GET request changed data");
  });
});

test("real HTTP: malformed ids are 400, unknown ids and ids of another kind are 404 and indistinguishable", { timeout: 90000 }, async (t) => {
  await withConsole(t, {}, async ({ call }) => {
    for (const leaf of LEAVES) {
      for (const bad of ["abc", "0", "1.5", "%20", "1e3"]) {
        const response = await call("GET", `/api/${leaf.entity}/${bad}/appearance`);
        assert.equal(response.status, 400, `${leaf.label} ${bad}`);
        assert.equal(response.headers.get("cache-control"), "private, no-store");
      }
      const unknown = await call("GET", `/api/${leaf.entity}/424242/appearance`);
      assert.equal(unknown.status, 404, leaf.label);
      assert.equal(unknown.headers.get("cache-control"), "private, no-store");
      // Every other kind of id answers byte for byte like the unknown id.
      for (const other of LEAVES.filter((candidate) => candidate !== leaf)) {
        const crossKind = await call("GET", `/api/${leaf.entity}/${other.id}/appearance`);
        assert.equal(crossKind.status, 404, `${other.label} id sent to the ${leaf.label} leaf`);
        assert.equal(crossKind.text, unknown.text, `${other.label} id on the ${leaf.label} leaf is distinguishable from an unknown id`);
      }
      const piece = await call("GET", `/api/${leaf.entity}/${PLACEABLE_OF_BASE_2}/appearance`);
      assert.equal(piece.status, 404, `a placeable id on the ${leaf.label} leaf`);
      assert.equal(piece.text, unknown.text);
    }
  });
});

test("real HTTP: a database that does not answer in time is 503 with retry-after, then recovers", { timeout: 90000 }, async (t) => {
  await withConsole(t, { env: { ADMIN_APPEARANCE_STATEMENT_TIMEOUT_MS: "200" } }, async ({ call, database, logs }) => {
    const blocker = new pg.Client(pgConnectionConfig(database));
    await blocker.connect();
    try {
      await blocker.query("begin");
      await blocker.query("lock table dune.vehicles in access exclusive mode");
      const started = Date.now();
      const slow = await call("GET", `/api/vehicles/${BUGGY}/appearance`);
      assert.equal(slow.status, 503, `${slow.text}\n${logs()}`);
      assert.ok(slow.headers.get("retry-after"), "a 503 carries retry-after");
      assert.equal(slow.headers.get("cache-control"), "private, no-store");
      assert.ok(Date.now() - started < 5000, "the read gave up quickly instead of holding the connection");
      assert.ok(!/lock|vehicles|dune\./i.test(slow.text), `the 503 body leaks database text: ${slow.text}`);
    } finally {
      await blocker.query("rollback").catch(() => {});
      await blocker.end().catch(() => {});
    }
    const after = await call("GET", `/api/vehicles/${BUGGY}/appearance`);
    assert.equal(after.status, 200, "the Console recovered once the lock was gone");
  });
});

test("real HTTP: a query failure is a 500 with a fixed message, never 'unsupported' and never database text", { timeout: 90000 }, async (t) => {
  await withConsole(t, { prepare: (pool) => pool.query("alter table dune.items alter column stats type text using stats::text") }, async ({ call }) => {
    const response = await call("GET", `/api/players/${PLAYER_A.pawn}/appearance`);
    assert.equal(response.status, 500, response.text);
    assert.deepEqual(response.body, { error: "The appearance data could not be read." });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.ok(!/jsonb|stats|dune\.|operator|column/i.test(response.text), response.text);
  });
});

test("real HTTP: the existing plural customizations route is unchanged next to the new leaf", { timeout: 90000 }, async (t) => {
  await withConsole(t, {}, async ({ call, logs }) => {
    const plural = await call("GET", `/api/players/${PLAYER_A.pawn}/customizations`);
    assert.equal(plural.status, 200, `${plural.text}\n${logs()}`);
    assert.ok(Array.isArray(plural.body.rows), "the grant catalog still answers");
    assert.equal(plural.body.helmetShown, undefined, "the plural route did not gain appearance fields");
    assert.equal(plural.headers.get("cache-control") === "private, no-store", false, "the plural route's headers did not change");
  });
});
