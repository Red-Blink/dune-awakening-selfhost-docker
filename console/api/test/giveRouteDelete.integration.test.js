// POST /api/give with mode "delete" against a real server and real PostgreSQL.
//
// The route reads the mode, target and selection, then runs the matching existing delete route's handler, so what is proven here is
// the wiring: each of the seven existing delete routes (a base container's three, a vehicle's three, a player's one) reached
// through the new route deletes the same rows with the same answer shape and the same audit entry; the phrase, the pending-delete
// check and the one-transaction rule still hold; a vehicle delete uses the cargo hold only; and the authorization narrows and
// never widens.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createApiKeyStore } from "../src/apiKeys.js";
import { startTestConsole } from "../test-support/consoleHttp.js";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { SCHEMA, SEED, CHEST, REFINERY, BUILDING_ACTOR } from "../test-support/baseContainerFixture.js";
import { DEFAULT_POLICIES } from "../src/policy.js";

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
  const root = mkdtempSync(join(tmpdir(), "dune-give-delete-http-"));
  mkdirSync(join(root, "runtime/generated"), { recursive: true });
  mkdirSync(join(root, "console/web/dist"), { recursive: true });
  symlinkSync(resolve(REPO_ROOT, "runtime/data"), join(root, "runtime/data"));
  writeFileSync(join(root, "VERSION"), "test\n");
  if (policies) writeFileSync(join(root, "runtime/generated/iam-policies.json"), JSON.stringify(policies));
  return root;
}

async function withServer(t, run, { policies, keys } = {}) {
  return withIsolatedDatabase(t, { namePrefix: "dune_give_delete_http", unavailableLabel: "the delete mode HTTP integration test" }, async (pool, database) => {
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
const del = (target, selection, confirmation) => ({ mode: "delete", target, selection, confirmation });


test("real HTTP: a base container delete (one with a count, several, all) removes what the existing route removes, with its answer and audit entry", async (t) => {
  await withServer(t, async ({ pool, call, audits }) => {
    const [oldOne, newOne] = await seedRows(pool, CHEST_INV, ["Stone", "Stone"]);
    const oneOld = await call("DELETE", `${BASE_PATH}/items/${oldOne}`, { confirmation: "DELETE ITEM", count: 4 });
    const oneNew = await call("POST", "/api/give", del(BASE_TARGET, { itemId: newOne, count: 4 }, "DELETE ITEM"));
    assert.equal(oneOld.status, 200, JSON.stringify(oneOld.body));
    assert.equal(oneNew.status, 200, JSON.stringify(oneNew.body));
    assert.equal(oneNew.body.supported, true);
    assert.deepEqual(Object.keys(oneNew.body.result).sort(), Object.keys(oneOld.body.result).sort());
    assert.equal(await stackOf(pool, oldOne), 6);
    assert.equal(await stackOf(pool, newOne), 6, "a partial delete takes the same count through the unified route");

    const [a, b, c, d] = await seedRows(pool, CHEST_INV, ["Stone", "Stone", "Stone", "Stone"]);
    const manyOld = await call("DELETE", `${BASE_PATH}/items`, { confirmation: "DELETE ITEMS", itemIds: [a, b] });
    const manyNew = await call("POST", "/api/give", del(BASE_TARGET, { itemIds: [c, d] }, "DELETE ITEMS"));
    assert.equal(manyOld.status, 200, JSON.stringify(manyOld.body));
    assert.equal(manyNew.status, 200, JSON.stringify(manyNew.body));
    assert.deepEqual(Object.keys(manyNew.body.result).sort(), Object.keys(manyOld.body.result).sort());
    const left = await idsIn(pool, CHEST_INV);
    for (const id of [a, b, c, d]) assert.equal(left.includes(id), false, `item ${id} is gone`);
    assert.ok(left.includes(oldOne) && left.includes(newOne), "the rows not named are still there");

    const all = await call("POST", "/api/give", del(BASE_TARGET, { all: true }, "DELETE ALL ITEMS"));
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(await idsIn(pool, CHEST_INV), []);
    assert.equal((await idsIn(pool, REFINERY * 10)).length, 0, "the refinery had no rows and none appeared");
    // One audit entry per call, under the old route's own name, with the old route's own detail keys.
    assert.equal(audits("bases.container-item-delete").length, 2);
    assert.equal(audits("bases.container-items-delete").length, 2);
    assert.equal(audits("bases.container-all-items-delete").length, 1);
    const [first, second] = audits("bases.container-item-delete");
    assert.deepEqual(Object.keys(second.detail).sort(), Object.keys(first.detail).sort());
  });
});


test("real HTTP: a vehicle delete (one with a count, several, all) uses the cargo hold only and leaves the component holds alone", async (t) => {
  await withServer(t, async ({ pool, call, audits }) => {
    const component = await seedRows(pool, COMPONENT_HOLD, ["Stone", "Stone"]);
    const [oldOne, newOne] = await seedRows(pool, CARGO_HOLD, ["Stone", "Stone"]);
    const oneOld = await call("DELETE", `${VEHICLE_PATH}/items/${oldOne}`, { confirmation: "DELETE ITEM", count: 3 });
    const oneNew = await call("POST", "/api/give", del(VEHICLE_TARGET, { itemId: newOne, count: 3 }, "DELETE ITEM"));
    assert.equal(oneOld.status, 200, JSON.stringify(oneOld.body));
    assert.equal(oneNew.status, 200, JSON.stringify(oneNew.body));
    assert.deepEqual(Object.keys(oneNew.body.result).sort(), Object.keys(oneOld.body.result).sort());
    assert.equal(await stackOf(pool, newOne), 7);

    // An item of a component hold is not in the cargo hold: refused, and nothing is deleted.
    const wrongHold = await call("POST", "/api/give", del(VEHICLE_TARGET, { itemId: component[0] }, "DELETE ITEM"));
    assert.equal(wrongHold.status, 400);
    assert.match(wrongHold.body.error, /not found in this vehicle's cargo hold/);
    assert.deepEqual(await idsIn(pool, COMPONENT_HOLD), component);

    const [a] = await seedRows(pool, CARGO_HOLD, ["Stone", "Stone"]);
    const manyNew = await call("POST", "/api/give", del(VEHICLE_TARGET, { itemIds: [a, component[1]] }, "DELETE ITEMS"));
    assert.equal(manyNew.status, 200, JSON.stringify(manyNew.body));
    assert.equal(manyNew.body.result.removed.length, 1, "only the cargo hold's own row was removed");
    assert.deepEqual(await idsIn(pool, COMPONENT_HOLD), component, "a component hold's row named in the list stays");
    const allNew = await call("POST", "/api/give", del(VEHICLE_TARGET, { all: true }, "DELETE ALL ITEMS"));
    assert.equal(allNew.status, 200, JSON.stringify(allNew.body));
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), []);
    assert.deepEqual(await idsIn(pool, COMPONENT_HOLD), component);
    assert.equal(audits("vehicles.storage-item-delete").length, 3, "two single deletes through the routes and the refused one");
    assert.equal(audits("vehicles.storage-items-delete").length, 1);
    assert.equal(audits("vehicles.storage-all-items-delete").length, 1);
  });
});


test("real HTTP: a player delete removes one item of the player's own inventory, as the existing route does, and no one else's", async (t) => {
  await withServer(t, async ({ pool, call, audits }) => {
    const [oldItem, newItem, other] = [...await seedRows(pool, PLAYER_BACKPACK, ["Stone", "Stone"]), ...await seedRows(pool, CHEST_INV, ["Stone"])];
    const oldAnswer = await call("DELETE", `/api/players/${PLAYER}/inventory/${oldItem}`, { confirmation: "DELETE ITEM" });
    const newAnswer = await call("POST", "/api/give", del(PLAYER_TARGET, { itemId: newItem }, "DELETE ITEM"));
    assert.equal(oldAnswer.status, 200, JSON.stringify(oldAnswer.body));
    assert.equal(newAnswer.status, 200, JSON.stringify(newAnswer.body));
    assert.deepEqual(Object.keys(newAnswer.body.result).sort(), Object.keys(oldAnswer.body.result).sort());
    assert.deepEqual(await idsIn(pool, PLAYER_BACKPACK), []);
    const notTheirs = await call("POST", "/api/give", del(PLAYER_TARGET, { itemId: other }, "DELETE ITEM"));
    assert.equal(notTheirs.status, 400);
    assert.match(notTheirs.body.error, /not found in the selected player's directly-owned inventory/);
    assert.ok((await idsIn(pool, CHEST_INV)).includes(other), "an item of a chest is not deletable through a player");
    const unknown = await call("POST", "/api/give", del({ type: "player", playerId: "99999999" }, { itemId: other }, "DELETE ITEM"));
    assert.equal(unknown.status, 400);
    assert.equal(audits("players.inventory-delete").length, 4);
  });
});


test("real HTTP: a wrong or missing phrase deletes nothing on any target, and a bad request deletes nothing either", async (t) => {
  await withServer(t, async ({ pool, call, audits }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    const [cargoItem] = await seedRows(pool, CARGO_HOLD, ["Stone"]);
    const [packItem] = await seedRows(pool, PLAYER_BACKPACK, ["Stone"]);
    const before = await totalRows(pool);
    const wrong = [
      [BASE_TARGET, { itemId: chestItem }, "DELETE ITEMS", /Confirmation phrase required: DELETE ITEM$/],
      [BASE_TARGET, { itemIds: [chestItem] }, "DELETE ITEM", /Confirmation phrase required: DELETE ITEMS$/],
      [BASE_TARGET, { all: true }, "DELETE ITEMS", /Confirmation phrase required: DELETE ALL ITEMS$/],
      [VEHICLE_TARGET, { itemId: cargoItem }, undefined, /Confirmation phrase required: DELETE ITEM$/],
      [VEHICLE_TARGET, { all: true }, "delete all items", /Confirmation phrase required: DELETE ALL ITEMS$/],
      [PLAYER_TARGET, { itemId: packItem }, "DELETE ITEMS", /Confirmation phrase required: DELETE ITEM$/]
    ];
    for (const [target, selection, phrase, message] of wrong) {
      const answer = await call("POST", "/api/give", del(target, selection, phrase));
      assert.equal(answer.status, 400, JSON.stringify([target, selection]));
      assert.match(answer.body.error, message);
    }
    const malformed = [
      { mode: "delete", target: BASE_TARGET, selection: { all: true }, items: [{ itemId: "Stone", quantity: 1 }], confirmation: "DELETE ALL ITEMS" },
      { mode: "delete", target: BASE_TARGET, confirmation: "DELETE ALL ITEMS" },
      { mode: "delete", target: PLAYER_TARGET, selection: { all: true }, confirmation: "DELETE ITEM" },
      { mode: "give", target: BASE_TARGET, selection: { all: true }, items: [{ itemId: "Stone", quantity: 1 }], confirmation: "GIVE ITEMS TO STORAGE" },
      // A Storage target is not a delete target in this version: refused, with nothing run and nothing written.
      del(STORAGE_CHEST, { itemIds: [chestItem] }, "REMOVE ITEMS FROM STORAGE"),
      del(STORAGE_CHEST, { itemId: chestItem }, "DELETE ITEM"),
      // The existing delete routes have no dry run, so none is offered; a flag asking for one is refused, not ignored.
      { ...del(BASE_TARGET, { all: true }, "DELETE ALL ITEMS"), dryRun: true },
      { ...del(VEHICLE_TARGET, { itemId: cargoItem }, "DELETE ITEM"), dry_run: true },
      { ...del(PLAYER_TARGET, { itemId: packItem }, "DELETE ITEM"), preview: true }
    ];
    for (const body of malformed) {
      const answer = await call("POST", "/api/give", body);
      assert.equal(answer.status, 400, JSON.stringify(body));
      assert.equal(answer.body.supported, false, "a delete refusal at the parser answers { supported: false, error, reason }");
      assert.equal(typeof answer.body.reason, "string");
    }
    assert.equal(await totalRows(pool), before);
    // A refusal at the parser writes no audit row at all, for any of the seven delete routes this route reaches.
    for (const action of ["bases.container-item-delete", "bases.container-items-delete", "bases.container-all-items-delete", "vehicles.storage-item-delete", "vehicles.storage-items-delete", "vehicles.storage-all-items-delete", "players.inventory-delete"]) {
      assert.equal(audits(action).length, 0, `${action}: no audit row for a request the parser refused`);
    }
  });
});

test("real HTTP: a base with a delete queued, and a vehicle with a delete queued, refuse the delete as the existing routes do", async (t) => {
  await withServer(t, async ({ pool, call, root }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    const [cargoItem] = await seedRows(pool, CARGO_HOLD, ["Stone"]);
    writeFileSync(join(root, "runtime/generated/pending-base-deletes.json"), JSON.stringify([{ baseId: BUILDING_ACTOR, map: "HaggaBasin", partitionId: 3, queuedAt: "2026-12-17T00:00:00Z" }]));
    writeFileSync(join(root, "runtime/generated/pending-vehicle-deletes.json"), JSON.stringify([{ vehicleId: VEHICLE, map: "HaggaBasin", partitionId: 3, queuedAt: "2026-12-17T00:00:00Z" }]));
    const base = await call("POST", "/api/give", del(BASE_TARGET, { itemId: chestItem }, "DELETE ITEM"));
    assert.equal(base.status, 409);
    assert.match(base.body.error, /pending delete queued/);
    assert.equal((await call("POST", "/api/give", del(BASE_TARGET, { all: true }, "DELETE ALL ITEMS"))).status, 409);
    const vehicle = await call("POST", "/api/give", del(VEHICLE_TARGET, { itemId: cargoItem }, "DELETE ITEM"));
    assert.equal(vehicle.status, 409);
    assert.match(vehicle.body.error, /pending delete queued/);
    assert.equal((await call("POST", "/api/give", del(VEHICLE_TARGET, { itemIds: [cargoItem] }, "DELETE ITEMS"))).status, 409);
    assert.ok((await idsIn(pool, CHEST_INV)).includes(chestItem));
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), [cargoItem]);
  });
});

// Failure injection: the game's delete function fails for one row in the middle of a list. Every bulk delete is one transaction, so
// the rows before it come back. The test proves that through the route for each target that deletes several rows.
test("real HTTP: a failure partway through a bulk delete leaves every row in place, for a base container and a vehicle", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const chest = await seedRows(pool, CHEST_INV, ["Stone", "Stone", "Stone"]);
    const cargo = await seedRows(pool, CARGO_HOLD, ["Stone", "Stone", "Stone"]);
    const poisoned = new Set([chest[1], cargo[1]]);
    await pool.query(`
      create or replace function dune.delete_item(in_id bigint) returns void language plpgsql as $$
      begin
        if in_id in (${[...poisoned].join(", ")}) then raise exception 'injected failure'; end if;
        delete from dune.items where id = in_id;
      end $$;`);
    const before = await totalRows(pool);
    const attempts = [
      del(BASE_TARGET, { itemIds: chest }, "DELETE ITEMS"),
      del(BASE_TARGET, { all: true }, "DELETE ALL ITEMS"),
      del(VEHICLE_TARGET, { itemIds: cargo }, "DELETE ITEMS"),
      del(VEHICLE_TARGET, { all: true }, "DELETE ALL ITEMS")
    ];
    for (const body of attempts) {
      const answer = await call("POST", "/api/give", body);
      assert.ok(answer.status >= 400, `${JSON.stringify(body.target)} ${body.selection && Object.keys(body.selection)}: ${answer.status}`);
      assert.equal(await totalRows(pool), before, "a failed delete is rolled back as a whole");
    }
    assert.deepEqual((await idsIn(pool, CHEST_INV)).filter((id) => chest.includes(id)), chest);
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), cargo);
  });
});

// Authorization. A delete needs three things from a principal: the route's own action (bases:unified-give, the way in for every
// mode), the delete action (bases:unified-delete) and the specific action the pair needs. Each can only narrow what the one before
// it let in, a Deny of any of them refuses, and nothing about the existing routes changes.
const policyOf = (statements) => {
  const policies = structuredClone(DEFAULT_POLICIES);
  // settings:write stays: a policy whose owner cannot write settings is discarded for the defaults (policy.js loadPolicies).
  policies.owner.statements = [{ Effect: "Allow", Action: ["settings:write", "bases:read", "storage:read", "vehicles:read", "players:read"] }, ...statements];
  return policies;
};
const WAY_IN = ["bases:unified-give", "bases:unified-delete"];
const DELETE_ACTIONS = ["bases:delete-item", "bases:bulk-delete-items", "vehicles:delete-item", "vehicles:bulk-delete-items", "players:delete-item"];
const GIVE_BODY = { mode: "give", target: BASE_TARGET, confirmation: "GIVE ITEMS TO STORAGE", items: [{ itemId: "AzuriteOre", quantity: 4 }] };

test("real HTTP: a policy with the two route actions and some specific delete actions deletes for the pairs it grants and nothing else", async (t) => {
  const policies = policyOf([{ Effect: "Allow", Action: [...WAY_IN, "bases:delete-item"] }]);
  await withServer(t, async ({ pool, call }) => {
    const [chestItem, chestItem2] = await seedRows(pool, CHEST_INV, ["Stone", "Stone"]);
    const [cargoItem] = await seedRows(pool, CARGO_HOLD, ["Stone"]);
    const base = await call("POST", "/api/give", del(BASE_TARGET, { itemId: chestItem }, "DELETE ITEM"));
    assert.equal(base.status, 200, JSON.stringify(base.body));
    assert.equal((await call("POST", "/api/give", del(BASE_TARGET, { all: true }, "DELETE ALL ITEMS"))).status, 403, "bases:bulk-delete-items is not granted");
    assert.equal((await call("POST", "/api/give", del(BASE_TARGET, { itemIds: [chestItem2] }, "DELETE ITEMS"))).status, 403);
    assert.equal((await call("POST", "/api/give", del(VEHICLE_TARGET, { itemId: cargoItem }, "DELETE ITEM"))).status, 403, "vehicles:delete-item is not granted");
    assert.equal((await call("POST", "/api/give", del(PLAYER_TARGET, { itemId: 1 }, "DELETE ITEM"))).status, 403);
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), [cargoItem], "a refused pair deletes nothing");
    assert.ok((await idsIn(pool, CHEST_INV)).includes(chestItem2));
    assert.equal((await call("POST", "/api/give", GIVE_BODY)).status, 403, "delete actions do not grant a give");
    assert.equal((await call("DELETE", `${BASE_PATH}/all-items`, { confirmation: "DELETE ALL ITEMS" })).status, 403, "the existing route needs what it always did");
  }, { policies });
});

test("real HTTP: the route's own action alone, or the delete action alone, grants no delete; a policy without them is refused", async (t) => {
  const cases = [
    ["the delete action without the way in", policyOf([{ Effect: "Allow", Action: ["bases:unified-delete", ...DELETE_ACTIONS] }])],
    ["the way in without the delete action", policyOf([{ Effect: "Allow", Action: ["bases:unified-give", ...DELETE_ACTIONS] }])],
    ["both route actions without any specific delete action", policyOf([{ Effect: "Allow", Action: WAY_IN }])],
    ["no delete action at all", policyOf([])]
  ];
  for (const [name, policies] of cases) {
    await withServer(t, async ({ pool, call }) => {
      const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
      assert.equal((await call("POST", "/api/give", del(BASE_TARGET, { itemId: chestItem }, "DELETE ITEM"))).status, 403, name);
      assert.ok((await idsIn(pool, CHEST_INV)).includes(chestItem), `${name}: nothing was deleted`);
    }, { policies });
  }
});

test("real HTTP: an explicit Deny of bases:unified-delete refuses a delete, not a give, and not the existing route", async (t) => {
  const policies = policyOf([
    { Effect: "Allow", Action: [...WAY_IN, ...DELETE_ACTIONS, "bases:give-item"] },
    { Effect: "Deny", Action: ["bases:unified-delete"] }
  ]);
  await withServer(t, async ({ pool, call }) => {
    const [chestItem, chestItem2] = await seedRows(pool, CHEST_INV, ["Stone", "Stone"]);
    const [cargoItem] = await seedRows(pool, CARGO_HOLD, ["Stone"]);
    const [playerItem] = await seedRows(pool, PLAYER_BACKPACK, ["Stone"]);
    for (const [target, itemId] of [[BASE_TARGET, chestItem], [VEHICLE_TARGET, cargoItem], [PLAYER_TARGET, playerItem]]) {
      assert.equal((await call("POST", "/api/give", del(target, { itemId }, "DELETE ITEM"))).status, 403, `${target.type} delete is refused`);
    }
    assert.ok((await idsIn(pool, CHEST_INV)).includes(chestItem));
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), [cargoItem]);
    assert.deepEqual(await idsIn(pool, PLAYER_BACKPACK), [playerItem]);
    const give = await call("POST", "/api/give", GIVE_BODY);
    assert.equal(give.status, 200, `a give is not covered by that Deny: ${JSON.stringify(give.body)}`);
    const old = await call("DELETE", `${BASE_PATH}/items/${chestItem2}`, { confirmation: "DELETE ITEM" });
    assert.equal(old.status, 200, "the existing route is not covered by that Deny");
  }, { policies });
});

test("real HTTP: an explicit Deny of bases:unified-give turns the whole route off, delete included, and not the existing routes", async (t) => {
  const policies = policyOf([
    { Effect: "Allow", Action: [...WAY_IN, ...DELETE_ACTIONS, "bases:give-item"] },
    { Effect: "Deny", Action: ["bases:unified-give"] }
  ]);
  await withServer(t, async ({ pool, call }) => {
    const [chestItem, chestItem2] = await seedRows(pool, CHEST_INV, ["Stone", "Stone"]);
    const rowsBefore = await idsIn(pool, CHEST_INV);
    assert.equal((await call("POST", "/api/give", del(BASE_TARGET, { itemId: chestItem }, "DELETE ITEM"))).status, 403);
    assert.equal((await call("POST", "/api/give", GIVE_BODY)).status, 403);
    assert.deepEqual(await idsIn(pool, CHEST_INV), rowsBefore, "neither the delete nor the give wrote anything");
    assert.ok(rowsBefore.includes(chestItem) && rowsBefore.includes(chestItem2));
    const old = await call("DELETE", `${BASE_PATH}/items/${chestItem}`, { confirmation: "DELETE ITEM" });
    assert.equal(old.status, 200, "the existing route is not covered by that Deny");
  }, { policies });
});

test("real HTTP: a wildcard Deny of bases:* turns the route off for a give and a delete, even for a role that holds the specific actions", async (t) => {
  const policies = policyOf([
    { Effect: "Allow", Action: [...WAY_IN, ...DELETE_ACTIONS, "bases:give-item"] },
    { Effect: "Deny", Action: ["bases:*"] }
  ]);
  await withServer(t, async ({ pool, call }) => {
    const [playerItem] = await seedRows(pool, PLAYER_BACKPACK, ["Stone"]);
    const before = await totalRows(pool);
    assert.equal((await call("POST", "/api/give", GIVE_BODY)).status, 403);
    assert.equal((await call("POST", "/api/give", del(BASE_TARGET, { all: true }, "DELETE ALL ITEMS"))).status, 403);
    // players:delete-item is not matched by bases:*, but the route's own action is, so the route is off for every target.
    assert.equal((await call("POST", "/api/give", del(PLAYER_TARGET, { itemId: playerItem }, "DELETE ITEM"))).status, 403);
    assert.equal(await totalRows(pool), before, "nothing was written or deleted");
  }, { policies });
});

// The same rules for an API key: the key's scopes are checked for the route's own action, the delete action and the specific action,
// one after the other, and the role's Deny still decides.
test("real HTTP with a key: a delete needs the way in, the delete action and the specific action in the key's scopes", async (t) => {
  const keys = {
    all: { bases: [...WAY_IN, "bases:delete-item", "bases:give-item"] },
    level: { bases: "write" },
    noDeleteAction: { bases: ["bases:unified-give", "bases:delete-item", "bases:give-item"] },
    noWayIn: { bases: ["bases:unified-delete", "bases:delete-item"] },
    noSpecific: { bases: WAY_IN },
    readOnly: { bases: "read" }
  };
  await withServer(t, async ({ pool, call }) => {
    const [a, b, c, d] = await seedRows(pool, CHEST_INV, ["Stone", "Stone", "Stone", "Stone"]);
    const first = await call("POST", "/api/give", del(BASE_TARGET, { itemId: a }, "DELETE ITEM"), "all");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const second = await call("POST", "/api/give", del(BASE_TARGET, { itemId: b }, "DELETE ITEM"), "level");
    assert.equal(second.status, 200, `the bases write level includes the delete action: ${JSON.stringify(second.body)}`);
    for (const keyName of ["noDeleteAction", "noWayIn", "noSpecific", "readOnly"]) {
      const refused = await call("POST", "/api/give", del(BASE_TARGET, { itemId: c }, "DELETE ITEM"), keyName);
      assert.equal(refused.status, 403, `${keyName} cannot delete`);
    }
    const left = await idsIn(pool, CHEST_INV);
    assert.ok(!left.includes(a) && !left.includes(b), "the two deletes took their rows");
    assert.ok(left.includes(c) && left.includes(d), "the refused deletes took nothing");
    // A key without the delete action still gives, and a key with it still needs its own give scope.
    const give = await call("POST", "/api/give", GIVE_BODY, "noDeleteAction");
    assert.equal(give.status, 200, JSON.stringify(give.body));
  }, { keys });
});

test("real HTTP with a key: a Deny of bases:unified-delete refuses the key's delete, not its give", async (t) => {
  const policies = policyOf([
    { Effect: "Allow", Action: [...WAY_IN, ...DELETE_ACTIONS, "bases:give-item"] },
    { Effect: "Deny", Action: ["bases:unified-delete"] }
  ]);
  const keys = { both: { bases: [...WAY_IN, "bases:delete-item", "bases:give-item"] } };
  await withServer(t, async ({ pool, call }) => {
    const [a] = await seedRows(pool, CHEST_INV, ["Stone"]);
    assert.equal((await call("POST", "/api/give", del(BASE_TARGET, { itemId: a }, "DELETE ITEM"), "both")).status, 403);
    assert.ok((await idsIn(pool, CHEST_INV)).includes(a));
    const give = await call("POST", "/api/give", GIVE_BODY, "both");
    assert.equal(give.status, 200, JSON.stringify(give.body));
  }, { policies, keys });
});


test("real HTTP: the request shapes of the delete pages (string ids) answer, delete and audit exactly like the existing routes", async (t) => {
  await withServer(t, async ({ pool, call, audits }) => {
    const keysOf = (response) => Object.keys(response.body?.result ?? response.body ?? {}).sort();
    const BASE = { type: "baseContainer", baseId: String(BUILDING_ACTOR), containerId: String(CHEST) };
    const VEH = { type: "vehicle", vehicleId: String(VEHICLE) };
    const PLY = { type: "player", playerId: PLAYER };
    // Each case: the inventory, the target, the selection shape, the phrase, the existing call and the audit action.
    const cases = [
      { name: "base one stack", inv: CHEST_INV, target: BASE, rows: 1, pick: (ids) => ({ itemId: ids[0] }), phrase: "DELETE ITEM", audit: "bases.container-item-delete",
        old: (ids) => call("DELETE", `${BASE_PATH}/items/${ids[0]}`, { confirmation: "DELETE ITEM" }) },
      { name: "base part of a stack", inv: CHEST_INV, target: BASE, rows: 1, count: 4, pick: (ids) => ({ itemId: ids[0], count: 4 }), phrase: "DELETE ITEM", audit: "bases.container-item-delete",
        old: (ids) => call("DELETE", `${BASE_PATH}/items/${ids[0]}`, { confirmation: "DELETE ITEM", count: 4 }) },
      { name: "base several stacks", inv: CHEST_INV, target: BASE, rows: 2, pick: (ids) => ({ itemIds: ids }), phrase: "DELETE ITEMS", audit: "bases.container-items-delete",
        old: (ids) => call("DELETE", `${BASE_PATH}/items`, { confirmation: "DELETE ITEMS", itemIds: ids }) },
      { name: "base everything", inv: CHEST_INV, target: BASE, rows: 2, all: true, pick: () => ({ all: true }), phrase: "DELETE ALL ITEMS", audit: "bases.container-all-items-delete",
        old: () => call("DELETE", `${BASE_PATH}/all-items`, { confirmation: "DELETE ALL ITEMS" }) },
      { name: "vehicle one stack", inv: CARGO_HOLD, target: VEH, rows: 1, pick: (ids) => ({ itemId: ids[0] }), phrase: "DELETE ITEM", audit: "vehicles.storage-item-delete",
        old: (ids) => call("DELETE", `${VEHICLE_PATH}/items/${ids[0]}`, { confirmation: "DELETE ITEM" }) },
      { name: "vehicle several stacks", inv: CARGO_HOLD, target: VEH, rows: 2, pick: (ids) => ({ itemIds: ids }), phrase: "DELETE ITEMS", audit: "vehicles.storage-items-delete",
        old: (ids) => call("DELETE", `${VEHICLE_PATH}/items`, { confirmation: "DELETE ITEMS", itemIds: ids }) },
      { name: "vehicle everything", inv: CARGO_HOLD, target: VEH, rows: 2, all: true, pick: () => ({ all: true }), phrase: "DELETE ALL ITEMS", audit: "vehicles.storage-all-items-delete",
        old: () => call("DELETE", `${VEHICLE_PATH}/all-items`, { confirmation: "DELETE ALL ITEMS" }) },
      { name: "player inventory item", inv: PLAYER_BACKPACK, target: PLY, rows: 1, pick: (ids) => ({ itemId: ids[0] }), phrase: "DELETE ITEM", audit: "players.inventory-delete",
        old: (ids) => call("DELETE", `/api/players/${PLAYER}/inventory/${ids[0]}`, { confirmation: "DELETE ITEM" }) }
    ];
    for (const c of cases) {
      const fresh = async () => {
        // Clear the inventory first so a delete-all removes exactly the rows made here, then one bystander that must survive a
        // one-stack or several-stacks delete (an all-delete removes it too, by definition).
        await pool.query("delete from dune.items where inventory_id = $1", [c.inv]);
        const ids = await seedRows(pool, c.inv, Array(c.rows).fill("Stone"), 10);
        const [bystander] = c.all ? [null] : await seedRows(pool, c.inv, ["Stone"], 10);
        return { ids, bystander };
      };
      const twin = await fresh();
      const oldAnswer = await c.old(twin.ids);
      const oldLeft = await idsIn(pool, c.inv);
      const mine = await fresh();
      const unified = await call("POST", "/api/give", { mode: "delete", target: c.target, selection: c.pick(mine.ids), confirmation: c.phrase });
      const left = await idsIn(pool, c.inv);
      assert.equal(oldAnswer.status, 200, `${c.name}: existing route ${JSON.stringify(oldAnswer.body)}`);
      assert.equal(unified.status, 200, `${c.name}: delete mode ${JSON.stringify(unified.body)}`);
      assert.deepEqual(keysOf(unified), keysOf(oldAnswer), `${c.name}: answer keys`);
      assert.equal(left.length, oldLeft.length, `${c.name}: the same number of rows is left as after the existing route`);
      if (c.count) {
        assert.ok(left.includes(mine.ids[0]), `${c.name}: part of a stack leaves the row`);
        assert.equal(await stackOf(pool, mine.ids[0]), 10 - c.count);
      } else {
        for (const id of mine.ids) assert.ok(!left.includes(id), `${c.name}: row ${id} is gone`);
      }
      if (mine.bystander) assert.ok(left.includes(mine.bystander), `${c.name}: the other row is still there`);
    }
    // One audit entry per call, per action name: two calls for every case that shares a name (the existing twin and the new call).
    const calls = {};
    for (const c of cases) calls[c.audit] = (calls[c.audit] || 0) + 2;
    for (const [action, count] of Object.entries(calls)) assert.equal(audits(action).length, count, `${action}: one audit entry per call`);
  });
});

// An item id above 2^53 must reach the delete as the exact id (a string), never rounded to a neighbouring row.
test("real HTTP: a base container item id above 2^53 is passed on exactly, and a neighbouring row is not deleted", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const big = "9007199254740993";
    const neighbour = "9007199254740992";
    await pool.query("insert into dune.items (id, inventory_id, template_id, stack_size, position_index, stats) values ($1, $3, 'Stone', 10, 20, '{}'::jsonb), ($2, $3, 'Stone', 10, 21, '{}'::jsonb)", [big, neighbour, CHEST_INV]);
    const answer = await call("POST", "/api/give", del(BASE_TARGET, { itemId: big }, "DELETE ITEM"));
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const left = await idsIn(pool, CHEST_INV);
    assert.ok(!left.includes(big), "the named row is gone");
    assert.ok(left.includes(neighbour), "the row next to it is untouched");
  });
});
