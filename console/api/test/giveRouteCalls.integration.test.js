// The old give, fill, add and delete routes, against a real server and real PostgreSQL: each answers as before, with the RFC 9745
// Deprecation notice and a Link to POST /api/give added, and each call is counted in a small file. The notice and the count come
// only after a call has passed authentication, the policy check and the key's scope; POST /api/give itself and the read routes
// beside the old ones carry no notice and are not counted.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createApiKeyStore } from "../src/apiKeys.js";
import { startTestConsole } from "../test-support/consoleHttp.js";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { SCHEMA, SEED, CHEST, BUILDING_ACTOR } from "../test-support/baseContainerFixture.js";
import { GIVE_ROUTE_DEPRECATION_DATE, OLD_GIVE_ROUTES } from "../src/giveRouteCalls.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const PLAYER = "71001"; // backpack 9001, offline
const PLAYER_BACKPACK = 9001;
const VEHICLE = 9500;
const COMPONENT_HOLD = 95001; // the lowest inventory id of the vehicle: a component hold, not the cargo hold
const COMPONENT_HOLD_2 = 95002;
const CARGO_HOLD = 95009;
const CHEST_INV = CHEST * 10;

const EXTRA_SCHEMA = `
  alter table dune.actors add column class text;
  alter table dune.inventories add column inventory_type integer;
  alter table dune.inventories add column max_item_volume real;
  alter table dune.items add column volume_override real;
  create table dune.accounts(id bigint primary key, "user" text, funcom_id text);
  create table dune.player_state(id bigint, player_pawn_id bigint, account_id bigint, player_controller_id bigint,
    online_status text, character_name text);
  create table dune.vehicles (id bigint primary key references dune.actors(id) on delete cascade);

  insert into dune.actors (id, class, owner_account_id, map, partition_id) values (${PLAYER}, 'BP_DunePlayerCharacter_C', 71002, 'HaggaBasin', 1);
  insert into dune.accounts values (71002, '000000000000AA01', 'Offline#1');
  insert into dune.player_state values (5, ${PLAYER}, 71002, 7, 'Offline', 'Offline One');
  insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (${PLAYER_BACKPACK}, ${PLAYER}, 0, 40);

  insert into dune.actors (id, map, partition_id, class) values (${VEHICLE}, 'HaggaBasin', 3, 'BP_Buggy_C');
  insert into dune.vehicles (id) values (${VEHICLE});
  insert into dune.permission_actor (actor_id, actor_name) values (${VEHICLE}, 'Sandy Buggy'), (${CHEST}, 'Ore Locker');
  insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values
    (${COMPONENT_HOLD}, ${VEHICLE}, null, null),
    (${COMPONENT_HOLD_2}, ${VEHICLE}, null, null),
    (${CARGO_HOLD}, ${VEHICLE}, 0, 20);
  update dune.inventories set inventory_type = 0 where actor_id = ${CHEST};
`;

function pgEnv(database) {
  const cfg = pgConnectionConfig(database);
  if (cfg.connectionString) {
    const url = new URL(cfg.connectionString);
    url.pathname = `/${database}`;
    return { ADMIN_DATABASE_URL: url.toString() };
  }
  return { DUNE_DB_HOST: cfg.host, DUNE_DB_PORT: String(cfg.port), DUNE_DB_NAME: database, DUNE_DB_USER: cfg.user, DUNE_DB_PASSWORD: cfg.password };
}

function makeRepoRoot(policies) {
  const root = mkdtempSync(join(tmpdir(), "dune-give-route-calls-"));
  mkdirSync(join(root, "runtime/generated"), { recursive: true });
  mkdirSync(join(root, "console/web/dist"), { recursive: true });
  symlinkSync(resolve(REPO_ROOT, "runtime/data"), join(root, "runtime/data"));
  writeFileSync(join(root, "VERSION"), "test\n");
  if (policies) writeFileSync(join(root, "runtime/generated/iam-policies.json"), JSON.stringify(policies));
  return root;
}

async function withServer(t, run, { policies, keys, afterStop } = {}) {
  return withIsolatedDatabase(t, { namePrefix: "dune_give_route_calls", unavailableLabel: "the old give route notice and counter HTTP integration test" }, async (pool, database) => {
    await pool.query(SCHEMA);
    await pool.query(SEED);
    await pool.query(EXTRA_SCHEMA);
    const root = makeRepoRoot(policies);
    // With `keys` (name -> scopes) the Console runs with authentication on and the calls can carry a key as a bearer token.
    const secrets = {};
    if (keys) {
      mkdirSync(join(root, "runtime/secrets"), { recursive: true });
      const store = createApiKeyStore({ file: join(root, "runtime/secrets/api-keys.json") });
      for (const [name, scopes] of Object.entries(keys)) secrets[name] = (await store.create({ name, scopes })).secret;
    }
    const authEnv = keys ? { ADMIN_AUTH_DISABLED: "0", ADMIN_PASSWORD: "Fixture-Give-Delete-Password-123", ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "", ADMIN_SECURE_COOKIES: "0" } : { ADMIN_AUTH_DISABLED: "1" };
    const service = startTestConsole({ DUNE_DOCKER_DIR: root, ...authEnv, ADMIN_STATIC_DIR: join(root, "console/web/dist"), ...pgEnv(database) });
    try {
      const base = await service.ready;
      const call = async (method, path, body, keyName) => {
        const headers = { "content-type": "application/json", ...(keyName ? { authorization: `Bearer ${secrets[keyName]}` } : {}) };
        const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        let data = null;
        try { data = await response.json(); } catch { /* no body */ }
        return { status: response.status, body: data, headers: response.headers };
      };
      const audits = (action) => {
        const file = join(root, "runtime/generated/web-admin-audit.jsonl");
        if (!existsSync(file)) return [];
        return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.action === action);
      };
      await run({ pool, call, root, audits, getOutput: service.getOutput });
    } finally {
      await service.stop();
      if (afterStop) await afterStop(root);
      rmSync(root, { recursive: true, force: true });
    }
  });
}

// Adds one stack per template to an inventory and returns the new item ids, in order.
async function seedRows(pool, inventoryId, templates, stack = 10) {
  const ids = [];
  for (const template of templates) {
    const next = Number((await pool.query("select coalesce(max(position_index) + 1, 0) as n from dune.items where inventory_id = $1", [inventoryId])).rows[0].n);
    const row = await pool.query(
      "insert into dune.items (inventory_id, template_id, stack_size, position_index, stats) values ($1, $2, $3, $4, '{}'::jsonb) returning id::text as id",
      [inventoryId, template, stack, next]);
    ids.push(row.rows[0].id);
  }
  return ids;
}
// Ordered by the number (the alias is text, and "10" sorts before "9").
const idsIn = async (pool, inventoryId) => (await pool.query("select id::text as id from dune.items where inventory_id = $1 order by dune.items.id", [inventoryId])).rows.map((row) => row.id);
const stackOf = async (pool, itemId) => Number((await pool.query("select stack_size from dune.items where id = $1", [itemId])).rows[0]?.stack_size ?? 0);
const totalRows = async (pool) => Number((await pool.query("select count(*) as n from dune.items")).rows[0].n);

const BASE_TARGET = { type: "baseContainer", baseId: BUILDING_ACTOR, containerId: CHEST };
const VEHICLE_TARGET = { type: "vehicle", vehicleId: VEHICLE };
const STORAGE_CHEST = { type: "storage", actorId: CHEST };
const PLAYER_TARGET = { type: "player", playerId: PLAYER };
const BASE_PATH = `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}`;
const VEHICLE_PATH = `/api/vehicles/${VEHICLE}/storage`;
const COUNT_FILE = "runtime/generated/give-route-calls.json";

// One sample call for each of the sixteen old routes (method, path), keyed as the table keys them. A wrong phrase answers every
// one of them with JSON and writes nothing.
const SAMPLE_CALLS = {
  "POST /api/bases/:baseId/containers/:containerId/give-item": ["POST", `${BASE_PATH}/give-item`],
  "POST /api/bases/:baseId/containers/:containerId/give-items": ["POST", `${BASE_PATH}/give-items`],
  "POST /api/bases/:baseId/containers/:containerId/fill-item": ["POST", `${BASE_PATH}/fill-item`],
  "POST /api/bases/:baseId/containers/:containerId/items": ["POST", `${BASE_PATH}/items`],
  "POST /api/storage/:storageId/give-item": ["POST", `/api/storage/${CHEST}/give-item`],
  "POST /api/storage/:storageId/fill-item": ["POST", `/api/storage/${CHEST}/fill-item`],
  "POST /api/players/:playerId/give-item": ["POST", `/api/players/${PLAYER}/give-item`],
  "POST /api/players/:playerId/give-item-id": ["POST", `/api/players/${PLAYER}/give-item-id`],
  "POST /api/players/:playerId/give-items": ["POST", `/api/players/${PLAYER}/give-items`],
  "DELETE /api/bases/:baseId/containers/:containerId/items/:itemId": ["DELETE", `${BASE_PATH}/items/1`],
  "DELETE /api/bases/:baseId/containers/:containerId/items": ["DELETE", `${BASE_PATH}/items`],
  "DELETE /api/bases/:baseId/containers/:containerId/all-items": ["DELETE", `${BASE_PATH}/all-items`],
  "DELETE /api/vehicles/:vehicleId/storage/items/:itemId": ["DELETE", `${VEHICLE_PATH}/items/1`],
  "DELETE /api/vehicles/:vehicleId/storage/items": ["DELETE", `${VEHICLE_PATH}/items`],
  "DELETE /api/vehicles/:vehicleId/storage/all-items": ["DELETE", `${VEHICLE_PATH}/all-items`],
  "DELETE /api/players/:playerId/inventory/:itemId": ["DELETE", `/api/players/${PLAYER}/inventory/1`]
};
const WRONG = { confirmation: "not the phrase", itemId: "Stone", quantity: 1, itemIds: [1] };

test("the route table and this test's sample calls list the same sixteen routes, so a new old route cannot skip the notice", () => {
  assert.equal(OLD_GIVE_ROUTES.length, 16);
  assert.deepEqual(Object.keys(SAMPLE_CALLS).sort(), OLD_GIVE_ROUTES.map((route) => route.key).sort());
});

test("real HTTP: every old route carries the notice (header only, the answer's body is unchanged), is counted, and is logged once", async (t) => {
  await withServer(t, async ({ call, getOutput }) => {
    for (const route of OLD_GIVE_ROUTES) {
      const [method, path] = SAMPLE_CALLS[route.key];
      for (let round = 0; round < 2; round++) {
        const answer = await call(method, path, WRONG);
        assert.equal(answer.headers.get("deprecation"), `@${Math.floor(Date.parse(GIVE_ROUTE_DEPRECATION_DATE) / 1000)}`, `${route.key}: ${answer.status}`);
        assert.equal(answer.headers.get("link"), '</api/give>; rel="successor-version"', route.key);
        assert.equal(answer.headers.get("sunset"), null);
        assert.equal(answer.body?.deprecated, undefined, `${route.key}: the answer's body has no added key`);
      }
    }
    const status = await call("GET", "/api/give/route-calls");
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.deprecatedSince, GIVE_ROUTE_DEPRECATION_DATE);
    assert.equal(status.body.successor, "/api/give");
    assert.deepEqual(Object.keys(status.body).sort(), ["deprecatedSince", "lastWriteError", "persisted", "routes", "successor"]);
    for (const route of OLD_GIVE_ROUTES) {
      assert.equal(status.body.routes[route.key]?.calls, 2, `${route.key} counted twice`);
      assert.deepEqual(Object.keys(status.body.routes[route.key]).sort(), ["calls", "firstCallAt", "lastCallAt"]);
    }
    const output = getOutput();
    for (const route of OLD_GIVE_ROUTES) {
      // "called: <key> (": a key that is the start of a longer key (items and items/:itemId) is not counted twice.
      assert.equal(output.split(`called: ${route.key} (`).length - 1, 1, `${route.key}: one log line per run, not one per call`);
    }
    assert.doesNotMatch(output, /not the phrase|itemIds/, "a log line never carries a body");
  });
});

test("real HTTP: POST /api/give, the read routes beside the old routes and the status route carry no notice and are not counted", async (t) => {
  await withServer(t, async ({ call }) => {
    for (const [method, path] of [["GET", `${BASE_PATH}/items`], ["GET", `${VEHICLE_PATH}/items`], ["GET", "/api/give/route-calls"]]) {
      const answer = await call(method, path);
      assert.equal(answer.headers.get("deprecation"), null, `${method} ${path}`);
      assert.equal(answer.headers.get("link"), null, `${method} ${path}`);
    }
    const unified = await call("POST", "/api/give", { mode: "delete", target: { type: "baseContainer", baseId: BUILDING_ACTOR, containerId: CHEST }, selection: { all: true }, confirmation: "wrong" });
    assert.equal(unified.status, 400);
    assert.equal(unified.headers.get("deprecation"), null);
    assert.equal(unified.headers.get("link"), null);
    const counts = (await call("GET", "/api/give/route-calls")).body.routes;
    assert.equal(Object.values(counts).reduce((sum, entry) => sum + entry.calls, 0), 0, "nothing above was an old route");
  });
});

test("real HTTP: an old route answers exactly as before apart from the two headers (a real delete, a real refusal)", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const [a, b] = await seedRows(pool, CHEST_INV, ["Stone", "Stone"]);
    const refused = await call("DELETE", `${BASE_PATH}/items/${a}`, { confirmation: "wrong" });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /Confirmation phrase required: DELETE ITEM$/);
    assert.deepEqual(Object.keys(refused.body), ["error"], "no key is added to an answer");
    const done = await call("DELETE", `${BASE_PATH}/items/${a}`, { confirmation: "DELETE ITEM" });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.deepEqual(Object.keys(done.body).sort(), ["backupCreated", "result", "supported"]);
    assert.equal(done.headers.get("deprecation") !== null, true);
    assert.equal((await idsIn(pool, CHEST_INV)).includes(b), true);
    assert.equal((await idsIn(pool, CHEST_INV)).includes(a), false);
  });
});

test("real HTTP: a call that is not authorized is neither marked nor counted", async (t) => {
  const keys = { reader: { bases: ["bases:read"] }, writer: { bases: ["bases:delete-item"] } };
  await withServer(t, async ({ call }) => {
    const [method, path] = SAMPLE_CALLS["DELETE /api/bases/:baseId/containers/:containerId/items/:itemId"];
    const anonymous = await call(method, path, WRONG);
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.headers.get("deprecation"), null);
    const noScope = await call(method, path, WRONG, "reader");
    assert.ok([401, 403].includes(noScope.status), String(noScope.status));
    assert.equal(noScope.headers.get("deprecation"), null);
    const allowed = await call(method, path, { confirmation: "DELETE ITEM" }, "writer");
    assert.equal(allowed.headers.get("deprecation") !== null, true, `a key with the scope: ${allowed.status}`);
    const status = await call("GET", "/api/give/route-calls", undefined, "reader");
    assert.ok([401, 403].includes(status.status), "the status route needs logs:read, which this key does not hold");
  }, { keys });
});

test("real HTTP: the status route needs logs:read, which a key with only server:read does not hold", async (t) => {
  const keys = { serverReader: { server: ["server:read"] }, logReader: { logs: ["logs:read"] } };
  await withServer(t, async ({ call }) => {
    const refused = await call("GET", "/api/give/route-calls", undefined, "serverReader");
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal(refused.body.routes, undefined, "nothing of the counts reaches it");
    const allowed = await call("GET", "/api/give/route-calls", undefined, "logReader");
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(allowed.body.persisted !== undefined, true);
  }, { keys });
});

test("real HTTP: the count is in a file with mode 0600, written when the Console stops, and holds counts and times only", async (t) => {
  let written;
  await withServer(t, async ({ call }) => {
    const [method, path] = SAMPLE_CALLS["POST /api/storage/:storageId/give-item"];
    await call(method, path, WRONG);
    await call(method, path, WRONG);
  }, { afterStop: (root) => {
    const file = join(root, COUNT_FILE);
    written = existsSync(file) ? { text: readFileSync(file, "utf8"), mode: statSync(file).mode & 0o777 } : null;
  } });
  assert.ok(written, "the count file exists after the Console stopped");
  const parsed = JSON.parse(written.text);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.routes["POST /api/storage/:storageId/give-item"].calls, 2);
  assert.equal(Object.keys(parsed.routes).length, OLD_GIVE_ROUTES.length);
  if (process.platform !== "win32") assert.equal(written.mode, 0o600);
  assert.doesNotMatch(written.text, /not the phrase|Stone|quantity|127\.0\.0\.1|localhost/, "no body, item or address in the file");
});
