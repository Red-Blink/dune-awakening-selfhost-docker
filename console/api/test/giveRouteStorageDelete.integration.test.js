// POST /api/give with mode "delete" and a Storage target (an actor id), against a real server and real PostgreSQL.
//
// The route reads what the actor is (a chest at a base, or a vehicle) and then runs the existing base container or vehicle delete
// handler for it, so what is proven here is the resolution (a chest that is not tied to exactly one base, a refinery, a loose
// actor and a mismatch of what the caller expects are all refused with nothing deleted) and that the handlers' own guards are
// still the ones that decide: the phrase, the pending-delete check, the one-transaction rule, the cargo hold only, the Storage
// group, and the specific action the resolved target needs.


import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createApiKeyStore } from "../src/apiKeys.js";
import { startTestConsole } from "../test-support/consoleHttp.js";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { SCHEMA, SEED, CHEST, REFINERY, BUILDING_ACTOR, ORPHAN_PLACEABLE, ENTITY_ID, GENERATOR, OTHER_CHEST } from "../test-support/baseContainerFixture.js";
import { DEFAULT_POLICIES } from "../src/policy.js";
import * as duneDb from "../src/duneDb.js";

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
  const root = mkdtempSync(join(tmpdir(), "dune-give-storage-delete-"));
  mkdirSync(join(root, "runtime/generated"), { recursive: true });
  mkdirSync(join(root, "console/web/dist"), { recursive: true });
  symlinkSync(resolve(REPO_ROOT, "runtime/data"), join(root, "runtime/data"));
  writeFileSync(join(root, "VERSION"), "test\n");
  if (policies) writeFileSync(join(root, "runtime/generated/iam-policies.json"), JSON.stringify(policies));
  return root;
}

async function withServer(t, run, { policies, keys } = {}) {
  return withIsolatedDatabase(t, { namePrefix: "dune_give_storage_delete", unavailableLabel: "the Storage target delete HTTP integration test" }, async (pool, database) => {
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

const STORAGE_VEHICLE = { type: "storage", actorId: VEHICLE };
const del = (target, selection, confirmation) => ({ mode: "delete", target, selection, confirmation });
const OTHER_BASE = 8300; // a second base that reaches the same chest through the same claim

test("real HTTP: a Storage target that is a chest deletes one (with a count), several and all as the base container target does", async (t) => {
  await withServer(t, async ({ pool, call, audits }) => {
    const [a, b, c, d] = await seedRows(pool, CHEST_INV, ["Stone", "Stone", "Stone", "Stone"], 10);
    const [x, y] = await seedRows(pool, CHEST_INV, ["Stone", "Stone"], 10);
    const one = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: a, count: 4 }, "DELETE ITEM"));
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.equal(one.body.supported, true);
    assert.equal(one.body.backupCreated, false);
    assert.equal(await stackOf(pool, a), 6, "a count takes part of the stack");
    const several = await call("POST", "/api/give", del(STORAGE_CHEST, { itemIds: [b, c] }, "DELETE ITEMS"));
    assert.equal(several.status, 200, JSON.stringify(several.body));
    const left = await idsIn(pool, CHEST_INV);
    assert.ok(![b, c].some((id) => left.includes(id)));
    assert.ok([a, d, x, y].every((id) => left.includes(id)));
    const all = await call("POST", "/api/give", del({ type: "storage", storageId: CHEST }, { all: true }, "DELETE ALL ITEMS"));
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(await idsIn(pool, CHEST_INV), []);
    // The audit entries are the existing base container routes' own.
    assert.equal(audits("bases.container-item-delete").length, 1);
    assert.equal(audits("bases.container-items-delete").length, 1);
    assert.equal(audits("bases.container-all-items-delete").length, 1);
    assert.equal(audits("storage.remove-items").length, 0, "no new route and no new audit action");
    // Another base's chest was never part of it.
    assert.deepEqual((await pool.query(`select template_id from dune.items where inventory_id = ${OTHER_CHEST * 10}`)).rows, [{ template_id: "Spice" }]);
  });
});

test("real HTTP: a Storage target that is a vehicle deletes from the cargo hold only, as the vehicle target does", async (t) => {
  await withServer(t, async ({ pool, call, audits }) => {
    const [cargoA, cargoB] = await seedRows(pool, CARGO_HOLD, ["Stone", "Stone"]);
    const [component] = await seedRows(pool, COMPONENT_HOLD, ["Stone"]);
    const one = await call("POST", "/api/give", del(STORAGE_VEHICLE, { itemId: cargoA }, "DELETE ITEM"));
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), [cargoB]);
    const notCargo = await call("POST", "/api/give", del(STORAGE_VEHICLE, { itemId: component }, "DELETE ITEM"));
    assert.ok(notCargo.status >= 400, "an item of a component hold is not in the cargo hold");
    assert.deepEqual(await idsIn(pool, COMPONENT_HOLD), [component]);
    const all = await call("POST", "/api/give", del(STORAGE_VEHICLE, { all: true }, "DELETE ALL ITEMS"));
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), []);
    assert.deepEqual(await idsIn(pool, COMPONENT_HOLD), [component], "the component hold is never touched");
    assert.equal(audits("vehicles.storage-item-delete").length, 2, "the delete, and the refused one for the component hold's item");
    assert.equal(audits("vehicles.storage-all-items-delete").length, 1);
  });
});

test("real HTTP: an actor that is not a Storage chest at exactly one base is refused with nothing deleted", async (t) => {
  await withServer(t, async ({ pool, call, audits }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    const [refineryItem] = await seedRows(pool, REFINERY * 10, ["Stone"]);
    const [generatorItem] = await seedRows(pool, GENERATOR * 10, ["Stone"]);
    const [orphanItem] = await seedRows(pool, ORPHAN_PLACEABLE * 10, ["Stone"]);
    const before = await totalRows(pool);
    const refusals = [
      ["a refinery (not in the Storage group)", REFINERY, refineryItem],
      ["a generator", GENERATOR, generatorItem],
      ["a chest that belongs to no base", ORPHAN_PLACEABLE, orphanItem],
      ["an actor that is neither a chest nor a vehicle (a character)", Number(PLAYER), 1],
      ["an actor that does not exist", 987654, 1]
    ];
    for (const [label, actorId, itemId] of refusals) {
      for (const [selection, phrase] of [[{ itemId }, "DELETE ITEM"], [{ all: true }, "DELETE ALL ITEMS"]]) {
        const answer = await call("POST", "/api/give", del({ type: "storage", actorId }, selection, phrase));
        assert.equal(answer.status, 400, `${label}: ${JSON.stringify(answer.body)}`);
        assert.equal(answer.body.supported, false, label);
        assert.equal(typeof answer.body.reason, "string");
      }
    }
    assert.equal(await totalRows(pool), before, "nothing was deleted");
    // A chest that two bases reach through the same claim is ambiguous: fail closed, with the rows still there.
    await pool.query(`
      insert into dune.actors (id, map, partition_id) values (${OTHER_BASE}, 'HaggaBasin', 3);
      insert into dune.buildings (id) values (${OTHER_BASE});
      insert into dune.building_instances (building_id, instance_id, owner_entity_id) values (${OTHER_BASE}, 0, ${ENTITY_ID});`);
    const ambiguous = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestItem }, "DELETE ITEM"));
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.body));
    assert.match(ambiguous.body.error, /more than one base|exactly one base/i);
    assert.equal(await totalRows(pool), before);
    for (const action of ["bases.container-item-delete", "bases.container-all-items-delete", "vehicles.storage-item-delete"]) {
      assert.equal(audits(action).length, 0, `${action}: no handler ran`);
    }
  });
});

test("real HTTP: expect and expectName are checked before anything is deleted", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    const [cargoItem] = await seedRows(pool, CARGO_HOLD, ["Stone"]);
    const mismatches = [
      [{ type: "storage", actorId: CHEST, expect: "vehicle" }, { itemId: chestItem }, "DELETE ITEM", /is a placeable, not a vehicle/],
      [{ type: "storage", actorId: CHEST, expectName: "Somebody Else" }, { itemId: chestItem }, "DELETE ITEM", /is named "Ore Locker", not "Somebody Else"/],
      [{ type: "storage", actorId: VEHICLE, expect: "placeable" }, { itemId: cargoItem }, "DELETE ITEM", /is a vehicle, not a placeable/],
      [{ type: "storage", actorId: VEHICLE, expectName: "Ore Locker" }, { all: true }, "DELETE ALL ITEMS", /is named "Sandy Buggy"/]
    ];
    for (const [target, selection, phrase, message] of mismatches) {
      const answer = await call("POST", "/api/give", del(target, selection, phrase));
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.match(answer.body.error, message);
    }
    assert.deepEqual((await idsIn(pool, CHEST_INV)).includes(chestItem), true);
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), [cargoItem]);
    const right = await call("POST", "/api/give", del({ type: "storage", actorId: CHEST, expect: "placeable", expectName: "  ore   LOCKER " }, { itemId: chestItem }, "DELETE ITEM"));
    assert.equal(right.status, 200, JSON.stringify(right.body));
  });
});

test("real HTTP: the handlers' own guards still decide: the phrase, a delete queued, a list over 200, and the Storage group", async (t) => {
  await withServer(t, async ({ pool, call, root }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    const [cargoItem] = await seedRows(pool, CARGO_HOLD, ["Stone"]);
    // The phrase is the resolved handler's own, not a phrase of the Storage target.
    for (const phrase of [undefined, "REMOVE ITEMS FROM STORAGE", "delete item", "DELETE ITEMS"]) {
      const answer = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestItem }, phrase));
      assert.equal(answer.status, 400);
      assert.match(answer.body.error, /Confirmation phrase required: DELETE ITEM$/);
    }
    const tooMany = await call("POST", "/api/give", del(STORAGE_CHEST, { itemIds: Array.from({ length: 201 }, (_, i) => i + 1) }, "DELETE ITEMS"));
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.body.error, /1-200/);
    writeFileSync(join(root, "runtime/generated/pending-base-deletes.json"), JSON.stringify([{ baseId: BUILDING_ACTOR, map: "HaggaBasin", partitionId: 3, queuedAt: "2026-12-17T00:00:00Z" }]));
    writeFileSync(join(root, "runtime/generated/pending-vehicle-deletes.json"), JSON.stringify([{ vehicleId: VEHICLE, map: "HaggaBasin", partitionId: 3, queuedAt: "2026-12-17T00:00:00Z" }]));
    const chest = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestItem }, "DELETE ITEM"));
    assert.equal(chest.status, 409);
    assert.match(chest.body.error, /pending delete queued/);
    const vehicle = await call("POST", "/api/give", del(STORAGE_VEHICLE, { itemId: cargoItem }, "DELETE ITEM"));
    assert.equal(vehicle.status, 409);
    assert.equal((await idsIn(pool, CHEST_INV)).includes(chestItem), true);
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), [cargoItem]);
  });
});

test("real HTTP: a failure partway through a bulk delete through a Storage target leaves every row in place", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const chest = await seedRows(pool, CHEST_INV, ["Stone", "Stone", "Stone"]);
    const cargo = await seedRows(pool, CARGO_HOLD, ["Stone", "Stone", "Stone"]);
    await pool.query(`
      create or replace function dune.delete_item(in_id bigint) returns void language plpgsql as $$
      begin
        if in_id in (${chest[1]}, ${cargo[1]}) then raise exception 'injected failure'; end if;
        delete from dune.items where id = in_id;
      end $$;`);
    const before = await totalRows(pool);
    for (const body of [
      del(STORAGE_CHEST, { itemIds: chest }, "DELETE ITEMS"),
      del(STORAGE_CHEST, { all: true }, "DELETE ALL ITEMS"),
      del(STORAGE_VEHICLE, { itemIds: cargo }, "DELETE ITEMS"),
      del(STORAGE_VEHICLE, { all: true }, "DELETE ALL ITEMS")
    ]) {
      const answer = await call("POST", "/api/give", body);
      assert.ok(answer.status >= 400, JSON.stringify(answer.body));
      assert.equal(await totalRows(pool), before, "a failed delete is rolled back as a whole");
    }
  });
});

// Authorization: a Storage target needs the route's own action, the delete action and the specific action of what it RESOLVES to
// (the same ones the base container or vehicle target needs), so it can delete nothing that target could not.
const policyOf = (statements) => {
  const policies = structuredClone(DEFAULT_POLICIES);
  policies.owner.statements = [{ Effect: "Allow", Action: ["settings:write", "bases:read", "storage:read", "vehicles:read", "players:read"] }, ...statements];
  return policies;
};
const WAY_IN = ["bases:unified-give", "bases:unified-delete"];

test("real HTTP: a Storage target needs the specific action of what it resolves to, and nothing more or less", async (t) => {
  const policies = policyOf([{ Effect: "Allow", Action: [...WAY_IN, "bases:delete-item", "vehicles:bulk-delete-items"] }]);
  await withServer(t, async ({ pool, call }) => {
    const [chestA, chestB] = await seedRows(pool, CHEST_INV, ["Stone", "Stone"]);
    const [cargoA] = await seedRows(pool, CARGO_HOLD, ["Stone"]);
    const chestRows = (await idsIn(pool, CHEST_INV)).length;
    // A chest takes the base actions: bases:delete-item is granted, bases:bulk-delete-items is not.
    assert.equal((await call("POST", "/api/give", del(STORAGE_CHEST, { itemIds: [chestA] }, "DELETE ITEMS"))).status, 403);
    assert.equal((await call("POST", "/api/give", del(STORAGE_CHEST, { all: true }, "DELETE ALL ITEMS"))).status, 403);
    // A vehicle takes the vehicle actions: vehicles:delete-item is not granted, vehicles:bulk-delete-items is.
    assert.equal((await call("POST", "/api/give", del(STORAGE_VEHICLE, { itemId: cargoA }, "DELETE ITEM"))).status, 403);
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), [cargoA]);
    assert.equal((await idsIn(pool, CHEST_INV)).length, chestRows, "nothing was deleted by a refusal");
    assert.equal((await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestA }, "DELETE ITEM"))).status, 200);
    assert.equal((await call("POST", "/api/give", del(STORAGE_VEHICLE, { all: true }, "DELETE ALL ITEMS"))).status, 200);
    assert.deepEqual(await idsIn(pool, CARGO_HOLD), []);
    const left = await idsIn(pool, CHEST_INV);
    assert.equal(left.includes(chestA), false);
    assert.equal(left.includes(chestB), true);
  }, { policies });
});

test("real HTTP: without the route's own action, the delete action or a Deny, a Storage target deletes nothing", async (t) => {
  for (const [statements, label] of [
    [[{ Effect: "Allow", Action: ["bases:unified-delete", "bases:delete-item"] }], "no route action"],
    [[{ Effect: "Allow", Action: ["bases:unified-give", "bases:delete-item"] }], "no delete action"],
    [[{ Effect: "Allow", Action: [...WAY_IN, "bases:delete-item"] }, { Effect: "Deny", Action: ["bases:unified-delete"] }], "delete action denied"],
    [[{ Effect: "Allow", Action: [...WAY_IN, "bases:delete-item"] }, { Effect: "Deny", Action: ["bases:delete-item"] }], "specific action denied"]
  ]) {
    await withServer(t, async ({ pool, call }) => {
      const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
      const answer = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestItem }, "DELETE ITEM"));
      assert.equal(answer.status, 403, label);
      assert.equal((await idsIn(pool, CHEST_INV)).includes(chestItem), true, label);
    }, { policies: policyOf(statements) });
  }
});

test("real HTTP: a principal without the specific action is refused before the actor's name or kind is read back to it", async (t) => {
  // The route's two actions and the vehicle's, but not the chest's: a chest is refused with a 403, and the 400 that names what a
  // wrong expectName found never reaches it.
  const policies = policyOf([{ Effect: "Allow", Action: [...WAY_IN, "vehicles:delete-item", "vehicles:bulk-delete-items"] }]);
  await withServer(t, async ({ pool, call }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    for (const target of [{ ...STORAGE_CHEST, expectName: "Somebody Else" }, { ...STORAGE_CHEST, expect: "vehicle" }, STORAGE_CHEST]) {
      const answer = await call("POST", "/api/give", del(target, { itemId: chestItem }, "DELETE ITEM"));
      assert.equal(answer.status, 403, JSON.stringify(answer.body));
      assert.doesNotMatch(JSON.stringify(answer.body), /Ore Locker|placeable|vehicle/i, "no name or kind in the refusal");
    }
    assert.equal((await idsIn(pool, CHEST_INV)).includes(chestItem), true);
  }, { policies });
});

test("real HTTP: an API key needs the same three scopes for a Storage target", async (t) => {
  const keys = {
    full: { bases: [...WAY_IN, "bases:delete-item", "bases:bulk-delete-items"], vehicles: ["vehicles:delete-item", "vehicles:bulk-delete-items"] },
    waysOnly: { bases: WAY_IN },
    noDeleteWay: { bases: ["bases:unified-give", "bases:delete-item"] },
    chestOnly: { bases: [...WAY_IN, "bases:delete-item"] }
  };
  await withServer(t, async ({ pool, call }) => {
    const [a, b, c] = await seedRows(pool, CHEST_INV, ["Stone", "Stone", "Stone"]);
    const body = (id) => del(STORAGE_CHEST, { itemId: id }, "DELETE ITEM");
    assert.equal((await call("POST", "/api/give", body(a), "waysOnly")).status, 403);
    assert.equal((await call("POST", "/api/give", body(a), "noDeleteWay")).status, 403);
    assert.equal((await call("POST", "/api/give", body(a), "chestOnly")).status, 200);
    assert.equal((await call("POST", "/api/give", body(b), "full")).status, 200);
    const left = await idsIn(pool, CHEST_INV);
    assert.deepEqual([a, b, c].map((id) => left.includes(id)), [false, false, true]);
  }, { keys });
});

// What the read says is for a principal that may delete from that kind of target only. A principal that holds none of the Storage
// delete actions, or only those of the other kind, gets one 403 whatever the actor is (a chest, a vehicle, a refinery, a character,
// an id that does not exist), so the answer cannot be used to find out what an actor is. Only a principal that holds the action
// of the kind the actor resolves to sees the refusal texts.
const NON_TARGETS = [["a refinery", REFINERY], ["a generator", GENERATOR], ["a chest of no base", ORPHAN_PLACEABLE], ["a character", Number(PLAYER)], ["an id that does not exist", 987654]];

test("real HTTP: a principal with no Storage delete action gets one and the same 403 for every actor, a real chest included", async (t) => {
  const policies = policyOf([{ Effect: "Allow", Action: WAY_IN }]);
  await withServer(t, async ({ pool, call }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    const before = await totalRows(pool);
    const answers = [];
    const targets = [["a real chest", STORAGE_CHEST], ["a real vehicle", STORAGE_VEHICLE], ...NON_TARGETS.map(([label, actorId]) => [label, { type: "storage", actorId }]),
      ["a chest with a wrong expectName", { ...STORAGE_CHEST, expectName: "Somebody Else" }], ["a chest with a wrong expect", { ...STORAGE_CHEST, expect: "vehicle" }]];
    for (const [label, target] of targets) {
      for (const [selection, phrase] of [[{ itemId: chestItem }, "DELETE ITEM"], [{ all: true }, "DELETE ALL ITEMS"]]) {
        const answer = await call("POST", "/api/give", del(target, selection, phrase));
        assert.equal(answer.status, 403, `${label}: ${JSON.stringify(answer.body)}`);
        answers.push({ label, selection: phrase, status: answer.status, body: JSON.stringify(answer.body) });
      }
    }
    for (const phrase of ["DELETE ITEM", "DELETE ALL ITEMS"]) {
      const same = answers.filter((a) => a.selection === phrase);
      assert.equal(new Set(same.map((a) => a.body)).size, 1, `one body for every actor: ${JSON.stringify(same)}`);
    }
    assert.equal(await totalRows(pool), before, "nothing was deleted");
  }, { policies });
});

test("real HTTP: a principal with the action of one kind gets the same 403 for the other kind and for an actor that is no target", async (t) => {
  for (const [label, grant, refused, resolves] of [
    ["chest actions only", ["bases:delete-item"], [["a vehicle", STORAGE_VEHICLE], ...NON_TARGETS.map(([l, actorId]) => [l, { type: "storage", actorId }])], STORAGE_CHEST],
    ["vehicle actions only", ["vehicles:delete-item"], [["a chest", STORAGE_CHEST], ...NON_TARGETS.map(([l, actorId]) => [l, { type: "storage", actorId }])], STORAGE_VEHICLE]
  ]) {
    await withServer(t, async ({ pool, call }) => {
      const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
      const [cargoItem] = await seedRows(pool, CARGO_HOLD, ["Stone"]);
      const bodies = new Set();
      for (const [what, target] of refused) {
        const answer = await call("POST", "/api/give", del({ ...target, expectName: "Somebody Else" }, { itemId: target === STORAGE_VEHICLE ? cargoItem : chestItem }, "DELETE ITEM"));
        assert.equal(answer.status, 403, `${label} against ${what}: ${JSON.stringify(answer.body)}`);
        bodies.add(JSON.stringify(answer.body));
      }
      assert.equal(bodies.size, 1, `${label}: one body for every refusal: ${[...bodies].join(" | ")}`);
      // The kind it holds still works, and still gets the read's own texts.
      const mismatch = await call("POST", "/api/give", del({ ...resolves, expectName: "Somebody Else" }, { itemId: resolves === STORAGE_VEHICLE ? cargoItem : chestItem }, "DELETE ITEM"));
      assert.equal(mismatch.status, 400, JSON.stringify(mismatch.body));
      assert.match(mismatch.body.error, /not "Somebody Else"/);
      assert.equal((await idsIn(pool, resolves === STORAGE_VEHICLE ? CARGO_HOLD : CHEST_INV)).length >= 1, true, "nothing was deleted by a refusal");
    }, { policies: policyOf([{ Effect: "Allow", Action: [...WAY_IN, ...grant] }]) });
  }
});

test("real HTTP: a principal with both kinds' actions sees why an actor is no target", async (t) => {
  const policies = policyOf([{ Effect: "Allow", Action: [...WAY_IN, "bases:delete-item", "vehicles:delete-item"] }]);
  await withServer(t, async ({ call }) => {
    for (const [, actorId] of NON_TARGETS) {
      const answer = await call("POST", "/api/give", del({ type: "storage", actorId }, { itemId: 1 }, "DELETE ITEM"));
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.equal(answer.body.supported, false);
    }
  }, { policies });
});

test("real HTTP: an API key with the action of one kind gets the same 403 body for the other kind and for an actor that is no target", async (t) => {
  const keys = {
    chestKey: { bases: [...WAY_IN, "bases:delete-item"] },
    noneKey: { bases: WAY_IN }
  };
  await withServer(t, async ({ pool, call }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    for (const keyName of ["chestKey", "noneKey"]) {
      const bodies = new Set();
      const targets = keyName === "noneKey" ? [STORAGE_CHEST, STORAGE_VEHICLE] : [STORAGE_VEHICLE];
      for (const target of [...targets, ...NON_TARGETS.map(([, actorId]) => ({ type: "storage", actorId }))]) {
        const answer = await call("POST", "/api/give", del(target, { itemId: chestItem }, "DELETE ITEM"), keyName);
        assert.equal(answer.status, 403, `${keyName}: ${JSON.stringify(answer.body)}`);
        bodies.add(JSON.stringify(answer.body));
      }
      assert.equal(bodies.size, 1, `${keyName}: one body: ${[...bodies].join(" | ")}`);
    }
    assert.equal((await idsIn(pool, CHEST_INV)).includes(chestItem), true);
  }, { keys });
});

test("real HTTP: a refused read takes no rate-limit tick and writes no delete audit entry", async (t) => {
  const policies = policyOf([{ Effect: "Allow", Action: WAY_IN }]);
  await withServer(t, async ({ pool, call, audits }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    for (let i = 0; i < 40; i += 1) assert.equal((await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestItem }, "DELETE ITEM"))).status, 403);
    for (const action of ["bases.container-item-delete", "vehicles.storage-item-delete"]) assert.equal(audits(action).length, 0, action);
  }, { policies });
});

// A vehicle with no cargo hold and a hologram chest are not something to delete from, through a Storage target as through the
// others; nothing is deleted and the refusal is the read's or the handler's own.
test("real HTTP: a vehicle with no cargo hold and a hologram chest delete nothing through a Storage target", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    await pool.query(`
      insert into dune.actors (id, map, partition_id, class) values (9600, 'HaggaBasin', 3, 'BP_Buggy_C');
      insert into dune.vehicles (id) values (9600);
      insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (96001, 9600, null, null)`);
    const [holdItem] = await seedRows(pool, 96001, ["Stone"]);
    for (const selection of [[{ itemId: holdItem }, "DELETE ITEM"], [{ all: true }, "DELETE ALL ITEMS"]]) {
      const answer = await call("POST", "/api/give", del({ type: "storage", actorId: 9600 }, selection[0], selection[1]));
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.equal(answer.body.supported, false);
    }
    assert.deepEqual(await idsIn(pool, 96001), [holdItem], "the component hold was not touched");
    await pool.query("update dune.placeables set is_hologram = true where id = $1", [CHEST]);
    const hologram = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestItem }, "DELETE ITEM"));
    assert.equal(hologram.status, 400, JSON.stringify(hologram.body));
    assert.equal((await idsIn(pool, CHEST_INV)).includes(chestItem), true);
  });
});

// A failure of the read itself (the database cannot answer) is a server error with a redacted message, not a 400 that says the
// caller asked wrongly. The refusals of the read stay 400.
test("real HTTP: a database error in the read answers 500 with a redacted message, and a refusal of the read stays 400", async (t) => {
  await withServer(t, async ({ pool, call, audits }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    const refusal = await call("POST", "/api/give", del({ type: "storage", actorId: REFINERY }, { itemId: chestItem }, "DELETE ITEM"));
    assert.equal(refusal.status, 400, JSON.stringify(refusal.body));
    await pool.query("drop table dune.building_instances cascade");
    const broken = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestItem }, "DELETE ITEM"));
    assert.equal(broken.status, 500, JSON.stringify(broken.body));
    assert.equal(broken.body.supported, false);
    assert.equal(typeof broken.body.error, "string");
    assert.doesNotMatch(JSON.stringify(broken.body), /postgres(ql)?:\/\/|password/i);
    assert.equal((await idsIn(pool, CHEST_INV)).includes(chestItem), true);
    assert.equal(audits("bases.container-item-delete").length, 0, "no handler ran");
  });
});

// A principal with no Storage delete action is refused before anything is read: with the database unable to answer it still gets
// the 403, not the 500 a read would have given.
test("real HTTP: a principal with no Storage delete action is refused before the read, even when the read would fail", async (t) => {
  const policies = policyOf([{ Effect: "Allow", Action: WAY_IN }]);
  await withServer(t, async ({ pool, call }) => {
    await pool.query("drop table dune.building_instances cascade");
    for (const target of [STORAGE_CHEST, STORAGE_VEHICLE, { type: "storage", actorId: REFINERY }]) {
      const answer = await call("POST", "/api/give", del(target, { all: true }, "DELETE ALL ITEMS"));
      assert.equal(answer.status, 403, JSON.stringify(answer.body));
    }
  }, { policies });
});

// A principal that holds the action of one kind only gets the same 403 for the odd actors too: a chest two bases reach, a hologram
// chest, a vehicle with no cargo hold. Whatever the actor is, the answer is the one for an actor that is no target.
test("real HTTP: a principal with one kind gets the same 403 for a two-base chest, a hologram chest and a vehicle without a cargo hold", async (t) => {
  for (const [label, grant] of [["vehicle actions only", "vehicles:delete-item"], ["chest actions only", "bases:delete-item"]]) {
    await withServer(t, async ({ pool, call }) => {
      const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
      await pool.query(`
        insert into dune.actors (id, map, partition_id, class) values (9600, 'HaggaBasin', 3, 'BP_Buggy_C');
        insert into dune.vehicles (id) values (9600);
        insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (96001, 9600, null, null)`);
      const baseline = await call("POST", "/api/give", del({ type: "storage", actorId: 987654, expectName: "Somebody Else" }, { itemId: chestItem }, "DELETE ITEM"));
      assert.equal(baseline.status, 403, `${label}: ${JSON.stringify(baseline.body)}`);
      // The odd chests are made one at a time, so each answer is for that actor alone.
      await pool.query(`
        insert into dune.actors (id, map, partition_id) values (${OTHER_BASE}, 'HaggaBasin', 3);
        insert into dune.buildings (id) values (${OTHER_BASE});
        insert into dune.building_instances (building_id, instance_id, owner_entity_id) values (${OTHER_BASE}, 0, ${ENTITY_ID});`);
      const twoBase = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestItem }, "DELETE ITEM"));
      await pool.query("delete from dune.building_instances where building_id = $1", [OTHER_BASE]);
      await pool.query("update dune.placeables set is_hologram = true where id = $1", [CHEST]);
      const hologram = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: chestItem }, "DELETE ITEM"));
      await pool.query("update dune.placeables set is_hologram = false where id = $1", [CHEST]);
      const noHold = await call("POST", "/api/give", del({ type: "storage", actorId: 9600 }, { itemId: chestItem }, "DELETE ITEM"));
      const results = [["a hologram chest", hologram], ["a vehicle with no cargo hold", noHold], ["a chest two bases reach", twoBase]];
      for (const [what, answer] of results) {
        // The kind this principal holds may be told why; every other actor gets the one 403.
        const ownKind = (what === "a vehicle with no cargo hold" && grant === "vehicles:delete-item") || (what === "a chest two bases reach" && grant === "bases:delete-item");
        if (ownKind) assert.equal(answer.status, 400, `${label} against ${what}: ${JSON.stringify(answer.body)}`);
        else {
          assert.equal(answer.status, 403, `${label} against ${what}: ${JSON.stringify(answer.body)}`);
          assert.deepEqual(answer.body, baseline.body, `${label} against ${what}: the body of an actor that is no target`);
        }
      }
      assert.equal((await idsIn(pool, CHEST_INV)).includes(chestItem), true);
    }, { policies: policyOf([{ Effect: "Allow", Action: [...WAY_IN, grant] }]) });
  }
});

// A vehicle-only key (the mirror of the chest-only key above).
test("real HTTP: an API key with only the vehicle action gets the same 403 body for a chest and for an actor that is no target", async (t) => {
  const keys = { vehicleKey: { bases: WAY_IN, vehicles: ["vehicles:delete-item"] } };
  await withServer(t, async ({ pool, call }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    const [cargoItem] = await seedRows(pool, CARGO_HOLD, ["Stone"]);
    const bodies = new Set();
    for (const target of [STORAGE_CHEST, ...NON_TARGETS.map(([, actorId]) => ({ type: "storage", actorId }))]) {
      const answer = await call("POST", "/api/give", del({ ...target, expectName: "Somebody Else" }, { itemId: chestItem }, "DELETE ITEM"), "vehicleKey");
      assert.equal(answer.status, 403, JSON.stringify(answer.body));
      bodies.add(JSON.stringify(answer.body));
    }
    assert.equal(bodies.size, 1, `one body: ${[...bodies].join(" | ")}`);
    const own = await call("POST", "/api/give", del({ ...STORAGE_VEHICLE, expectName: "Somebody Else" }, { itemId: cargoItem }, "DELETE ITEM"), "vehicleKey");
    assert.equal(own.status, 400, JSON.stringify(own.body));
    assert.match(own.body.error, /not "Somebody Else"/);
  }, { keys });
});

// "No tick" is proved by what follows: the limit is 20 changes a minute per session, so 30 refused reads that took a tick would
// make the next real delete answer 429.
test("real HTTP: refused reads leave the rate limit alone, so a real delete still goes through after many", async (t) => {
  for (const [label, grant, refusedStatus, target] of [
    ["both kinds (the read's own 400)", ["bases:delete-item", "vehicles:delete-item"], 400, { type: "storage", actorId: REFINERY }],
    ["one kind (the uniform 403)", ["bases:delete-item"], 403, STORAGE_VEHICLE]
  ]) {
    await withServer(t, async ({ pool, call, audits }) => {
      const items = await seedRows(pool, CHEST_INV, ["Stone", "Stone"]);
      for (let i = 0; i < 30; i += 1) {
        const refused = await call("POST", "/api/give", del(target, { itemId: items[0] }, "DELETE ITEM"));
        assert.equal(refused.status, refusedStatus, `${label} #${i}: ${JSON.stringify(refused.body)}`);
      }
      const done = await call("POST", "/api/give", del(STORAGE_CHEST, { itemId: items[0] }, "DELETE ITEM"));
      assert.equal(done.status, 200, `${label}: the real delete after 30 refusals: ${JSON.stringify(done.body)}`);
      assert.equal(audits("bases.container-item-delete").length, 1);
    }, { policies: policyOf([{ Effect: "Allow", Action: [...WAY_IN, ...grant] }]) });
  }
});

// A database error before the principal has passed the action check does not name the database's tables or columns: the answer is
// a generic one, and only a failure after the check keeps the redacted message.
test("real HTTP: a database error before the action check answers 500 with a message that names no table", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const [chestItem] = await seedRows(pool, CHEST_INV, ["Stone"]);
    await pool.query("drop table dune.building_instances cascade");
    for (const target of [STORAGE_CHEST, STORAGE_VEHICLE, { type: "storage", actorId: REFINERY }]) {
      const answer = await call("POST", "/api/give", del(target, { itemId: chestItem }, "DELETE ITEM"));
      assert.equal(answer.status, 500, JSON.stringify(answer.body));
      assert.doesNotMatch(JSON.stringify(answer.body), /building_instances|relation|dune\.|column|does not exist/i, "no table or column name");
      assert.match(answer.body.error, /could not be read/i);
    }
  }, { policies: policyOf([{ Effect: "Allow", Action: [...WAY_IN, "bases:delete-item", "vehicles:delete-item"] }]) });
});

// The read runs the same two queries whatever the actor is (a chest, a vehicle, neither), so how long a refusal takes does not say
// what the actor is.
test("the Storage target read runs the chest query and the vehicle query for a chest, a vehicle and an actor that is no target alike", async (t) => {
  await withServer(t, async ({ pool }) => {
    const countsFor = async (actorId) => {
      const sql = [];
      const db = { transaction: async (work) => {
        const client = await pool.connect();
        try {
          await client.query("begin");
          const done = await work({ query: (text, params) => { sql.push(String(text)); return client.query(text, params); } });
          await client.query("commit");
          return done;
        } catch (error) { await client.query("rollback"); throw error; } finally { client.release(); }
      } };
      await duneDb.resolveStorageDeleteTarget(db, actorId, {}, () => false).catch(() => null);
      return { placeable: sql.filter((text) => /from dune\.placeables p\b/.test(text) && /is_hologram/.test(text)).length, vehicle: sql.filter((text) => /from dune\.vehicles where id/.test(text)).length };
    };
    const chest = await countsFor(CHEST);
    const vehicle = await countsFor(VEHICLE);
    const none = await countsFor(987654);
    assert.deepEqual(chest, { placeable: 1, vehicle: 1 });
    assert.deepEqual(vehicle, chest);
    assert.deepEqual(none, chest);
  });
});
