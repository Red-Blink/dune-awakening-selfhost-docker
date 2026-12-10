import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApiKeyStore } from "../src/apiKeys.js";
import { pgConnectionConfig } from "../test-support/pgIntegrationDb.js";
import { assertClean } from "../test-support/appearanceWalker.js";
import { withConsole } from "../test-support/appearanceConsole.js";
import { BASE_1, BUGGY, PLACEABLE_OF_BASE_2, PLAYER_A, SCHEMA, SEED } from "../test-support/appearanceFixture.js";

// The real server over real HTTP against a real throwaway Postgres: the only
// way to show what a client actually receives (status, headers, body) and that
// verbs other than GET reach no handler. ADMIN_AUTH_DISABLED gives an
// owner-level principal, so a refusal below is the router's, not the policy's.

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
      assert.equal(slow.headers.get("retry-after"), "5", "a statement timeout carries retry-after 5");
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

// ---------------------------------------------------------------------------
// Added by the independent review of the leaves.

test("real HTTP: a malformed escape, a padded id and an id with a stray character are 400 on every leaf", { timeout: 90000 }, async (t) => {
  await withConsole(t, {}, async ({ call }) => {
    for (const leaf of LEAVES) {
      for (const bad of ["%E0%A4", `%20${leaf.id}`, `${leaf.id}%0A`, `${leaf.id}%20`, `0${leaf.id}`]) {
        const response = await call("GET", `/api/${leaf.entity}/${bad}/appearance`);
        assert.equal(response.status, 400, `${leaf.label} ${bad}: ${response.text}`);
        assert.equal(typeof response.body.error, "string");
        assert.equal(response.headers.get("cache-control"), "private, no-store");
      }
    }
  });
});

test("real HTTP: HEAD and every other verb reach no handler: the router's own 404, not the leaf's", { timeout: 90000 }, async (t) => {
  await withConsole(t, {}, async ({ call }) => {
    for (const leaf of LEAVES) {
      const path = `/api/${leaf.entity}/${leaf.id}/appearance`;
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"]) {
        const response = await call(method, path);
        assert.equal(response.status, 404, `${method} ${leaf.label}`);
        // The leaf's own answers all carry private, no-store; the router's fallthrough does not.
        // So the leaf handler never ran for this verb.
        assert.notEqual(response.headers.get("cache-control"), "private, no-store", `${method} ${leaf.label} reached the leaf handler`);
        if (method !== "HEAD") assert.deepEqual(response.body, { error: "Not found" }, `${method} ${leaf.label}`);
      }
    }
  });
});

test("real HTTP: while a database restore is in progress every leaf is 503 with retry-after 10, then it recovers", { timeout: 90000 }, async (t) => {
  await withConsole(t, {}, async ({ call, root, logs }) => {
    const directory = join(root, "runtime/generated");
    mkdirSync(directory, { recursive: true });
    const flag = join(directory, "db-restore-maintenance");
    writeFileSync(flag, "");
    try {
      for (const leaf of LEAVES) {
        const response = await call("GET", `/api/${leaf.entity}/${leaf.id}/appearance`);
        assert.equal(response.status, 503, `${leaf.label}: ${response.text}\n${logs()}`);
        assert.equal(response.headers.get("retry-after"), "10", leaf.label);
        assert.equal(response.headers.get("cache-control"), "private, no-store");
        assert.deepEqual(response.body, { error: "The database is not available right now. Try again shortly." });
      }
    } finally {
      rmSync(flag, { force: true });
    }
    for (const leaf of LEAVES) {
      assert.equal((await call("GET", `/api/${leaf.entity}/${leaf.id}/appearance`)).status, 200, `${leaf.label} after the restore`);
    }
  });
});

test("real HTTP: a database restore invalidates cached base appearances", { timeout: 90000 }, async (t) => {
  await withConsole(t, {
    env: { ADMIN_APPEARANCE_BASE_CACHE_MS: "30000", DUNE_SCHEMA_CACHE_TTL_MS: "60000" }
  }, async ({ call, pool, root }) => {
    const path = `/api/bases/${BASE_1}/appearance`;
    const initial = await call("GET", path);
    assert.equal(initial.status, 200);
    assert.ok(initial.body.dyed.length > 0);

    const directory = join(root, "runtime/generated");
    mkdirSync(directory, { recursive: true });
    const flag = join(directory, "db-restore-maintenance");
    writeFileSync(flag, "");
    try {
      const restoring = await call("GET", path);
      assert.equal(restoring.status, 503);
      assert.equal(restoring.headers.get("retry-after"), "10");
      await pool.query("delete from dune.placeables");
    } finally {
      rmSync(flag, { force: true });
    }
    const restored = await call("GET", path);
    assert.equal(restored.status, 200);
    assert.deepEqual(restored.body.dyed, []);
  });
});

test("real HTTP with authentication on: no credentials 401, a key without the scope 403, a read key 200 and no other verb gets through", { timeout: 120000 }, async (t) => {
  const keys = {};
  await withConsole(t, {
    env: { ADMIN_AUTH_DISABLED: "0", ADMIN_PASSWORD: "Fixture-Appearance-Password-123", ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "", ADMIN_SECURE_COOKIES: "0" },
    beforeStart: async ({ root }) => {
      mkdirSync(join(root, "runtime/secrets"), { recursive: true });
      const store = createApiKeyStore({ file: join(root, "runtime/secrets/api-keys.json") });
      keys.read = (await store.create({ name: "read all three", scopes: { players: "read", vehicles: "read", bases: "read" } })).secret;
      keys.playersOnly = (await store.create({ name: "players only", scopes: { players: "read" } })).secret;
    }
  }, async ({ call, logs }) => {
    const as = (key) => ({ headers: { authorization: `Bearer ${key}` } });
    for (const leaf of LEAVES) {
      const path = `/api/${leaf.entity}/${leaf.id}/appearance`;
      assert.equal((await call("GET", path)).status, 401, `${leaf.label}: no credentials\n${logs()}`);
      const ok = await call("GET", path, as(keys.read));
      assert.equal(ok.status, 200, `${leaf.label}: read key\n${ok.text}\n${logs()}`);
      assertClean(assert, ok.body, `${leaf.label} with a key`);
      const narrow = await call("GET", path, as(keys.playersOnly));
      assert.equal(narrow.status, leaf.entity === "players" ? 200 : 403, `${leaf.label}: a players-only key`);
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const response = await call(method, path, as(keys.read));
        assert.ok([403, 404].includes(response.status), `${method} ${leaf.label} with a read key answered ${response.status}`);
      }
    }
  });
});
