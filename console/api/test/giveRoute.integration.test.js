// POST /api/give against a real server and real PostgreSQL.
//
// The unified route reads the mode and target from the body and runs the matching old route's handler, so what is proven
// here is the wiring: the same writes, phrases and refusals as the old routes; the narrowed authorization. The capacity
// numbers themselves are pinned in capacityDecision.test.js and the give-core integration tests.

import test from "node:test";
import { startTestConsole } from "../test-support/consoleHttp.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { DEFAULT_POLICIES } from "../src/policy.js";

const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(API_ROOT, "../..");

const CLAIM_ACTOR = 40001;
const BUILDING_ACTOR = 40002;
const ENTITY_ID = 40003;
const CHEST = 40004; // storagecontainer_placeable, on the allowlist
const REFINERY = 40005; // smallorerefinery_placeable, "refining" group -- read-only

const SCHEMA = `
  create schema dune;

  create table dune.actors (id bigint primary key, map text, partition_id bigint, owner_account_id bigint);
  create table dune.world_partition (partition_id bigint primary key, map text, dimension_index integer default 0, server_id text);
  create table dune.buildings (id bigint primary key references dune.actors(id) on delete cascade);
  create table dune.building_instances (
    building_id bigint not null references dune.actors(id) on delete cascade,
    instance_id integer not null,
    owner_entity_id bigint
  );
  create table dune.actor_fgl_entities (
    entity_id bigint,
    actor_id bigint references dune.actors(id) on delete cascade,
    slot_name text not null default '',
    constraint actor_fgl_entities_entity_id_key unique (entity_id),
    constraint actor_fgl_no_slot_duplication unique (actor_id, slot_name)
  );
  create table dune.placeables (
    id bigint primary key references dune.actors(id) on delete cascade,
    owner_entity_id bigint,
    building_type text,
    is_hologram boolean not null default false
  );
  create table dune.permission_actor (
    actor_id bigint primary key references dune.actors(id) on delete cascade,
    actor_name text
  );
  create table dune.inventories (
    id bigint primary key,
    actor_id bigint references dune.actors(id) on delete cascade,
    max_item_count integer,
    max_item_volume real
  );
  create sequence dune.items_id_seq;
  create table dune.items (
    id bigint primary key default nextval('dune.items_id_seq'),
    inventory_id bigint references dune.inventories(id) on delete cascade,
    stack_size bigint not null,
    position_index bigint not null,
    template_id text not null,
    stats jsonb not null default '{}'::jsonb,
    quality_level bigint not null default 0,
    volume_override real,
    constraint items_position_index_check check (position_index >= 0),
    constraint items_stack_size_check check (stack_size > 0)
  );

  create function dune._add_item_delete_log(in_item_id bigint, in_inventory_id bigint, in_template_id text)
  returns void language plpgsql as $$ begin return; end $$;

  create function dune.delete_item(in_id bigint) returns void
  language sql as $$
    delete from dune.items i
    using dune.inventories inv
    where i.inventory_id = inv.id
      and i.id = in_id
    returning dune._add_item_delete_log(i.id, inv.id, i.template_id);
  $$;
`;

const SEED = `
  insert into dune.actors (id, map, partition_id) values (${CLAIM_ACTOR}, 'HaggaBasin', 3);
  insert into dune.actor_fgl_entities (entity_id, actor_id) values (${ENTITY_ID}, ${CLAIM_ACTOR});
  insert into dune.permission_actor (actor_id, actor_name) values (${CLAIM_ACTOR}, 'Test Base ${CLAIM_ACTOR}');

  insert into dune.actors (id, map, partition_id) values (${BUILDING_ACTOR}, 'HaggaBasin', 3);
  insert into dune.buildings (id) values (${BUILDING_ACTOR});
  insert into dune.building_instances (building_id, instance_id, owner_entity_id) values (${BUILDING_ACTOR}, 0, ${ENTITY_ID});

  insert into dune.actors (id, map, partition_id) values (${CHEST}, 'HaggaBasin', 3);
  insert into dune.placeables (id, owner_entity_id, building_type) values (${CHEST}, ${ENTITY_ID}, 'storagecontainer_placeable');
  insert into dune.inventories (id, actor_id, max_item_count, max_item_volume) values (${CHEST} * 10, ${CHEST}, 45, 500);
  insert into dune.items (inventory_id, template_id, stack_size, position_index) values
    (${CHEST} * 10, 'ScrapMetal', 500, 0),
    (${CHEST} * 10, 'MagnetiteOre', 200, 1);

  insert into dune.actors (id, map, partition_id) values (${REFINERY}, 'HaggaBasin', 3);
  insert into dune.placeables (id, owner_entity_id, building_type) values (${REFINERY}, ${ENTITY_ID}, 'smallorerefinery_placeable');
  insert into dune.inventories (id, actor_id, max_item_count) values (${REFINERY} * 10, ${REFINERY}, 5);
  insert into dune.items (inventory_id, template_id, stack_size, position_index) values
    (${REFINERY} * 10, 'MagnetiteOre', 50, 0);

  -- server_id is left unassigned here; this no longer affects delete-route
  -- behavior at all (baseContainerDeleteSafety's map-liveness check was
  -- removed 2026-08-19 -- delete no longer requires a stopped map, see its
  -- own comment in server.js), but the row is still inserted for realism
  -- and in case a future test needs a real world_partition row present.
  insert into dune.world_partition (partition_id, map, server_id) values (3, 'Survival_1', null);
`;

// Sets up a throwaway repo root the spawned server can use for config/
// secrets, while symlinking the real runtime/data (admin-items.json) and
// VERSION from this actual checkout -- resolveCatalogItem/resolveItemVolume
// read runtime/data/admin-items.json directly by path, and copying/faking a
// ~2600-item catalog would risk drifting from the real one this route
// actually ships against.
function makeRepoRoot(policies) {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-give-route-http-"));
  mkdirSync(join(repoRoot, "runtime"), { recursive: true });
  mkdirSync(join(repoRoot, "console/web/dist"), { recursive: true });
  symlinkSync(resolve(REPO_ROOT, "runtime/data"), join(repoRoot, "runtime/data"));
  writeFileSync(join(repoRoot, "VERSION"), "test\n");
  if (policies) {
    mkdirSync(join(repoRoot, "runtime/generated"), { recursive: true });
    writeFileSync(join(repoRoot, "runtime/generated/iam-policies.json"), JSON.stringify(policies));
  }
  return repoRoot;
}

function startServer(repoRoot, database) {
  return startTestConsole({
    DUNE_DOCKER_DIR: repoRoot,
    ADMIN_AUTH_DISABLED: "1",
    ADMIN_STATIC_DIR: join(repoRoot, "console/web/dist"),
    ...pgEnv(database)
  });
}

// pgConnectionConfig() already resolves ADMIN_DATABASE_URL / DUNE_DB_* /
// PG* env vars the same way db.js's discoverDbConfig() does -- reusing it
// here (rather than re-deriving connection env vars a second, possibly
// drifting way) is what guarantees the spawned server connects to the exact
// same isolated database withIsolatedDatabase() created, not the real
// shared "dune" database this repo's own scripts point at by default.
function pgEnv(database) {
  const cfg = pgConnectionConfig(database);
  if (cfg.connectionString) {
    const url = new URL(cfg.connectionString);
    url.pathname = `/${database}`;
    return { ADMIN_DATABASE_URL: url.toString() };
  }
  return {
    DUNE_DB_HOST: cfg.host,
    DUNE_DB_PORT: String(cfg.port),
    DUNE_DB_NAME: database,
    DUNE_DB_USER: cfg.user,
    DUNE_DB_PASSWORD: cfg.password
  };
}

async function withServer(t, fn, { policies } = {}) {
  return withIsolatedDatabase(t, {
    namePrefix: "dune_give_route_http",
    unavailableLabel: "the unified give route HTTP integration test"
  }, async (pool, database) => {
    await pool.query(SCHEMA);
    await pool.query(SEED);

    const repoRoot = makeRepoRoot(policies);
    const { ready, stop, getOutput } = startServer(repoRoot, database);
    try {
      const base = await ready;
      await fn({ pool, getOutput, repoRoot, call: call.bind(null, base) });
    } finally {
      await stop();
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });
}


async function call(base, method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let json;
  try { json = await response.json(); } catch { json = null; }
  return { status: response.status, body: json, headers: response.headers };
}

const itemsIn = async (pool, inventoryId) => (await pool.query(
  "select id, template_id, stack_size, position_index from dune.items where inventory_id = $1 order by position_index, id", [inventoryId])).rows;
const INV = CHEST * 10;
const BASE_TARGET = { type: "baseContainer", baseId: BUILDING_ACTOR, containerId: CHEST };
const STORAGE_TARGET = { type: "storage", storageId: String(CHEST) };
const PREFIX = `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}`;

test("real HTTP: give with a list, fill and add each write through the unified route", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const give = await call("POST", "/api/give", {
      mode: "give", target: BASE_TARGET, confirmation: "GIVE ITEMS TO STORAGE",
      items: [{ itemId: "AzuriteOre", quantity: 20 }, { itemId: "PlantFiber", quantity: 5 }]
    });
    assert.equal(give.status, 200, JSON.stringify(give.body));
    assert.equal(give.body.supported, true);
    assert.equal(give.body.result.results.length, 2);
    let rows = await itemsIn(pool, INV);
    assert.ok(rows.some((row) => row.template_id === "AzuriteOre" && Number(row.stack_size) === 20));
    assert.ok(rows.some((row) => row.template_id === "PlantFiber" && Number(row.stack_size) === 5));

    const fill = await call("POST", "/api/give", { mode: "fill", target: BASE_TARGET, confirmation: "FILL ITEM TO STORAGE", items: [{ itemId: "ScrapMetal", quantity: 13 }] });
    assert.equal(fill.status, 200, JSON.stringify(fill.body));
    assert.ok((await itemsIn(pool, INV)).some((row) => row.template_id === "ScrapMetal" && Number(row.stack_size) === 13));

    const add = await call("POST", "/api/give", { mode: "add", target: BASE_TARGET, confirmation: "ADD ITEM TO CONTAINER", items: [{ itemId: "BauxiteOre", quantity: 7 }] });
    assert.equal(add.status, 200, JSON.stringify(add.body));
    rows = await itemsIn(pool, INV);
    assert.ok(rows.some((row) => row.template_id === "BauxiteOre" && Number(row.stack_size) === 7));
  });
});

test("real HTTP: a Storage target takes give and fill, and the result has the old route's shape", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const oldGive = await call("POST", `/api/storage/${CHEST}/give-item`, { confirmation: "GIVE ITEM TO STORAGE", itemId: "AzuriteOre", quantity: 4 });
    const newGive = await call("POST", "/api/give", { mode: "give", target: STORAGE_TARGET, confirmation: "GIVE ITEM TO STORAGE", items: [{ itemId: "AzuriteOre", quantity: 4 }] });
    assert.equal(oldGive.status, 200, JSON.stringify(oldGive.body));
    assert.equal(newGive.status, 200, JSON.stringify(newGive.body));
    assert.deepEqual(Object.keys(newGive.body.result).sort(), Object.keys(oldGive.body.result).sort());
    const oldFill = await call("POST", `/api/storage/${CHEST}/fill-item`, { confirmation: "FILL ITEM TO STORAGE", itemId: "ScrapMetal", quantity: 3 });
    const newFill = await call("POST", "/api/give", { mode: "fill", target: STORAGE_TARGET, confirmation: "FILL ITEM TO STORAGE", items: [{ itemId: "ScrapMetal", quantity: 3 }] });
    assert.equal(oldFill.status, 200, JSON.stringify(oldFill.body));
    assert.equal(newFill.status, 200, JSON.stringify(newFill.body));
    assert.deepEqual(Object.keys(newFill.body.result).sort(), Object.keys(oldFill.body.result).sort());
    assert.equal((await itemsIn(pool, INV)).filter((row) => row.template_id === "AzuriteOre").length, 2);
  });
});

test("real HTTP: a request that is not valid is refused with 400 and writes nothing", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const before = await itemsIn(pool, INV);
    const item = { itemId: "AzuriteOre", quantity: 5 };
    const cases = [
      [{ mode: "give", target: BASE_TARGET, confirmation: "wrong phrase", items: [item] }, /Confirmation phrase required: GIVE ITEMS TO STORAGE/],
      [{ mode: "give", target: BASE_TARGET, items: [item] }, /Confirmation phrase required/],
      [{ mode: "steal", target: BASE_TARGET, items: [item] }, /mode must be give, fill or add/],
      [{ mode: "fill", target: { type: "player", playerId: 5 }, items: [item] }, /player target takes give/],
      [{ mode: "give", target: { ...BASE_TARGET, containerId: "x" }, items: [item] }, /containerId/],
      [{ mode: "fill", target: BASE_TARGET, confirmation: "FILL ITEM TO STORAGE", items: [item, item] }, /exactly one item/],
      [{ mode: "give", target: STORAGE_TARGET, confirmation: "GIVE ITEM TO STORAGE", items: [item, item] }, /one item per call/],
      [{ mode: "give", target: BASE_TARGET, confirmation: "GIVE ITEMS TO STORAGE", items: Array.from({ length: 51 }, () => item) }, /1-50 items/],
      [{ mode: "give", target: BASE_TARGET, confirmation: "GIVE ITEMS TO STORAGE", items: [item, { itemId: "NotInTheCatalog_Invented", quantity: 1 }] }, /No item found for: NotInTheCatalog_Invented/]
    ];
    for (const [body, message] of cases) {
      const answer = await call("POST", "/api/give", body);
      assert.equal(answer.status, 400, JSON.stringify(body));
      assert.match(answer.body?.error || "", message);
    }
    assert.deepEqual(await itemsIn(pool, INV), before);
  });
});

test("real HTTP: a give that does not fit refuses the whole list, and a fill into a full container is refused with the existing route's slot message", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    await pool.query("update dune.inventories set max_item_count = 3, max_item_volume = 0 where id = $1", [INV]); // 2 rows used, 1 free
    const before = await itemsIn(pool, INV);
    const batch = await call("POST", "/api/give", {
      mode: "give", target: BASE_TARGET, confirmation: "GIVE ITEMS TO STORAGE",
      items: [{ itemId: "AzuriteOre", quantity: 5 }, { itemId: "PlantFiber", quantity: 5 }]
    });
    assert.equal(batch.status, 400);
    assert.match(batch.body.error, /Nothing was given/);
    assert.deepEqual(await itemsIn(pool, INV), before, "the first item of a refused list is not left behind");
    await pool.query("update dune.inventories set max_item_count = 2 where id = $1", [INV]);
    const full = await call("POST", "/api/give", { mode: "fill", target: BASE_TARGET, confirmation: "FILL ITEM TO STORAGE", items: [{ itemId: "ScrapMetal", quantity: 5 }] });
    assert.equal(full.status, 400);
    assert.match(full.body.error, /^Storage is full by item slot count/);
    assert.deepEqual(await itemsIn(pool, INV), before);
  });
});

test("real HTTP: two unified gives at once into a container with one free slot: exactly one lands", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    await pool.query("update dune.inventories set max_item_count = 3, max_item_volume = 0 where id = $1", [INV]);
    const fill = (itemId) => call("POST", "/api/give", { mode: "fill", target: BASE_TARGET, confirmation: "FILL ITEM TO STORAGE", items: [{ itemId, quantity: 5 }] });
    const answers = await Promise.all([fill("AzuriteOre"), fill("PlantFiber"), fill("BauxiteOre"), fill("MagnetiteOre")]);
    const statuses = answers.map((answer) => answer.status).sort();
    assert.deepEqual(statuses, [200, 400, 400, 400], JSON.stringify(answers.map((answer) => answer.body)));
    assert.equal((await itemsIn(pool, INV)).length, 3, "never more rows than the container has slots");
  });
});

// A policy that grants the route and one of the old actions only: the route is gated on its own action, then on the action
// its mode and target need, so a mode the policy does not grant is refused and nothing is written.
test("real HTTP: the route asks for the action the mode needs, so a narrow policy is not widened", async (t) => {
  const policies = structuredClone(DEFAULT_POLICIES);
  // settings:write stays: a policy whose owner cannot write settings is discarded for the defaults (policy.js loadPolicies).
  policies.owner.statements = [{ Effect: "Allow", Action: ["settings:write", "bases:unified-give", "bases:give-item", "bases:read", "storage:read"] }];
  await withServer(t, async ({ pool, call }) => {
    const fill = await call("POST", "/api/give", { mode: "fill", target: BASE_TARGET, confirmation: "FILL ITEM TO STORAGE", items: [{ itemId: "ScrapMetal", quantity: 4 }] });
    assert.equal(fill.status, 403);
    const add = await call("POST", "/api/give", { mode: "add", target: BASE_TARGET, confirmation: "ADD ITEM TO CONTAINER", items: [{ itemId: "BauxiteOre", quantity: 4 }] });
    assert.equal(add.status, 403);
    const storage = await call("POST", "/api/give", { mode: "give", target: STORAGE_TARGET, confirmation: "GIVE ITEM TO STORAGE", items: [{ itemId: "AzuriteOre", quantity: 4 }] });
    assert.equal(storage.status, 403);
    assert.equal((await itemsIn(pool, INV)).length, 2, "a refused mode writes nothing");
    const give = await call("POST", "/api/give", { mode: "give", target: BASE_TARGET, confirmation: "GIVE ITEMS TO STORAGE", items: [{ itemId: "AzuriteOre", quantity: 4 }] });
    assert.equal(give.status, 200, JSON.stringify(give.body));
    const old = await call("POST", `${PREFIX}/fill-item`, { confirmation: "FILL ITEM TO STORAGE", itemId: "ScrapMetal", quantity: 4 });
    assert.equal(old.status, 403, "the old route needs the same action it always did");
  }, { policies });
});

// A policy saved before the route existed lists the old actions one by one. The Console's pages call the route, so such a
// policy must keep working with no change: the route's own action is one way in, any
// specific action the mode needs is the other, and the specific action is always required.
test("real HTTP: a policy with only the old actions uses the route for the modes it grants (no new action needed)", async (t) => {
  const policies = structuredClone(DEFAULT_POLICIES);
  policies.owner.statements = [{ Effect: "Allow", Action: ["settings:write", "bases:read", "storage:read", "bases:give-item", "storage:mutate"] }];
  await withServer(t, async ({ pool, call }) => {
    const give = await call("POST", "/api/give", { mode: "give", target: BASE_TARGET, confirmation: "GIVE ITEMS TO STORAGE", items: [{ itemId: "AzuriteOre", quantity: 4 }] });
    assert.equal(give.status, 200, JSON.stringify(give.body));
    assert.equal((await itemsIn(pool, INV)).length, 3);
    const storage = await call("POST", "/api/give", { mode: "give", target: STORAGE_TARGET, confirmation: "GIVE ITEM TO STORAGE", items: [{ itemId: "AzuriteOre", quantity: 4 }] });
    assert.equal(storage.status, 200, JSON.stringify(storage.body));
    const fill = await call("POST", "/api/give", { mode: "fill", target: BASE_TARGET, confirmation: "FILL ITEM TO STORAGE", items: [{ itemId: "ScrapMetal", quantity: 4 }] });
    assert.equal(fill.status, 403, "fill is a mode this policy does not grant");
    const old = await call("POST", `${PREFIX}/give-item`, { confirmation: "GIVE ITEM TO STORAGE", itemId: "AzuriteOre", quantity: 4 });
    assert.equal(old.status, 200, "the old routes still work for that policy");
  }, { policies });
});

test("real HTTP: a principal with none of the route's actions is refused, and an explicit Deny of the route's action wins", async (t) => {
  const neither = structuredClone(DEFAULT_POLICIES);
  neither.owner.statements = [{ Effect: "Allow", Action: ["settings:write", "bases:read", "storage:read"] }];
  await withServer(t, async ({ pool, call }) => {
    const answer = await call("POST", "/api/give", { mode: "give", target: BASE_TARGET, confirmation: "GIVE ITEMS TO STORAGE", items: [{ itemId: "AzuriteOre", quantity: 4 }] });
    assert.equal(answer.status, 403);
    assert.equal((await itemsIn(pool, INV)).length, 2);
  }, { policies: neither });
  const denied = structuredClone(DEFAULT_POLICIES);
  denied.owner.statements = [
    { Effect: "Allow", Action: ["settings:write", "bases:read", "storage:read", "bases:give-item"] },
    { Effect: "Deny", Action: ["bases:unified-give"] }
  ];
  await withServer(t, async ({ pool, call }) => {
    const answer = await call("POST", "/api/give", { mode: "give", target: BASE_TARGET, confirmation: "GIVE ITEMS TO STORAGE", items: [{ itemId: "AzuriteOre", quantity: 4 }] });
    assert.equal(answer.status, 403, "an operator who denied the route's action keeps it denied");
    assert.equal((await itemsIn(pool, INV)).length, 2);
    const old = await call("POST", `${PREFIX}/give-item`, { confirmation: "GIVE ITEM TO STORAGE", itemId: "AzuriteOre", quantity: 4 });
    assert.equal(old.status, 200, "the old route is not covered by that deny");
  }, { policies: denied });
});
