// Real HTTP integration coverage for the 5 base-container mutation routes
// added alongside the raw-resource catalog work (issue #347): give-item,
// give-items, fill-item, bulk-delete-items, delete-all-items.
//
// Resolves issue #353 (found during PR #349's own Layer 3 audit, QA hat,
// HIGH severity per the original finding): baseContainerMutationRoutes.test.js
// is entirely "structural" -- it reads server.js as source text and asserts
// regex patterns exist in each route handler's function body, but never
// actually invokes any of the 5 handlers with a real request/response. That
// test file's own header comment explains why (server.js is an entrypoint --
// importing it starts a listener), following operationsPermissionMatrix.
// test.js's precedent. This file takes the OTHER precedent already
// established in this repo instead -- bridgeActionDispatch.test.js's
// approach of spawning the real src/server.js as a child process and hitting
// it over real HTTP -- because that is the only way to prove the actual
// dispatch -> route handler -> duneDb wiring for these 5 endpoints, not just
// that certain string tokens exist somewhere in each function body.
//
// Real PostgreSQL (via withIsolatedDatabase, same as baseContainerItemDelete.
// integration.test.js) rather than a mock: the guarantees that matter here --
// that the HTTP layer's own guards (phrase confirmation, map-safety,
// pending-delete/backed-up checks, batch-size validation) actually run in
// the real dispatch chain, in the real order, before ever reaching duneDb --
// are exactly the kind a string-matched structural test cannot prove, and a
// unit test of duneDb.js's functions directly (db.test.js) never exercises
// the HTTP/route layer at all.

import test from "node:test";
import { startTestConsole } from "../test-support/consoleHttp.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createApiKeyStore } from "../src/apiKeys.js";
import { listQueuedBaseDeletes, queueBaseDelete, queueVehicleDelete } from "../src/duneDb.js";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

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
function makeRepoRoot() {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-base-container-http-"));
  mkdirSync(join(repoRoot, "runtime"), { recursive: true });
  mkdirSync(join(repoRoot, "console/web/dist"), { recursive: true });
  symlinkSync(resolve(REPO_ROOT, "runtime/data"), join(repoRoot, "runtime/data"));
  writeFileSync(join(repoRoot, "VERSION"), "test\n");
  return repoRoot;
}

function startServer(repoRoot, database, withAuth = false) {
  return startTestConsole({
    DUNE_DOCKER_DIR: repoRoot,
    ADMIN_AUTH_DISABLED: withAuth ? "0" : "1",
    ...(withAuth ? { ADMIN_PASSWORD: randomBytes(24).toString("base64url") } : {}),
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

async function withServer(t, fn, { keyScopes } = {}) {
  return withIsolatedDatabase(t, {
    namePrefix: "dune_base_container_http",
    unavailableLabel: "the base container mutation routes HTTP integration test"
  }, async (pool, database) => {
    await pool.query(SCHEMA);
    await pool.query(SEED);

    const repoRoot = makeRepoRoot();
    let bearer;
    if (keyScopes) {
      mkdirSync(join(repoRoot, "runtime/secrets"), { recursive: true });
      const store = createApiKeyStore({ file: join(repoRoot, "runtime/secrets/api-keys.json") });
      bearer = (await store.create({ name: "Storage fixture", scopes: keyScopes })).secret;
    }
    const { ready, stop, getOutput } = startServer(repoRoot, database, Boolean(keyScopes));
    try {
      const base = await ready;
      await fn({ pool, getOutput, repoRoot, call: (method, path, body) => call(base, method, path, body, bearer) });
    } finally {
      await stop();
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });
}

async function call(base, method, path, body, bearer) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let json;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, body: json };
}

async function itemsIn(pool, inventoryId) {
  const result = await pool.query(
    "select id, template_id, stack_size, position_index from dune.items where inventory_id = $1 order by position_index",
    [inventoryId]);
  return result.rows;
}

test("real HTTP: case variants reach fillable catalog checks and persist the canonical item ID", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const prefix = `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}`;
    for (const [route, confirmation, quantity] of [
      ["give-item", "GIVE ITEM TO STORAGE", 11],
      ["give-items", "GIVE ITEMS TO STORAGE", 12],
      ["fill-item", "FILL ITEM TO STORAGE", 13]
    ]) {
      const item = { itemId: "sCrApMeTaL", quantity };
      const { status, body } = await call("POST", `${prefix}/${route}`, {
        confirmation, ...(route === "give-items" ? { items: [item] } : item)
      });
      assert.equal(status, 200, JSON.stringify(body));
      const rows = await itemsIn(pool, CHEST * 10);
      assert.ok(rows.some(row => row.template_id === "ScrapMetal" && Number(row.stack_size) === quantity));
    }
  });
});

test("real HTTP: give-item inserts a real row through the full dispatch chain", async (t) => {
  await withServer(t, async ({ pool, getOutput, call }) => {
    const { status, body } = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-item`, {
      confirmation: "GIVE ITEM TO STORAGE",
      itemId: "AzuriteOre",
      quantity: 20
    });
    assert.equal(status, 200, `unexpected status ${status}. Server output:\n${getOutput()}`);
    assert.equal(body?.supported, true);
    assert.equal(body?.result?.ok, true);

    const rows = await itemsIn(pool, CHEST * 10);
    assert.ok(rows.some((row) => row.template_id === "AzuriteOre" && Number(row.stack_size) === 20),
      "the real row must exist in the real database, not just in the HTTP response");
  });
});

// Position-index collision mitigation (2026-08-19, see
// docs/incidents/INC-2026-08-19-GIVE-FILL-POSITION-INDEX-COLLISION.md),
// proven against real Postgres, not a fake db: CHEST's real
// max_item_count is 45 (SEED above) with existing rows at position_index
// 0 and 1 -- a real nextHighPositionIndex call must land the new row at
// 44 (the highest unused slot below 45), not 2 (the old lowest-next-free
// behavior).
test("real HTTP: give-item lands the new row at the highest unused slot, not the lowest-next-free one", async (t) => {
  await withServer(t, async ({ pool, getOutput, call }) => {
    const { status, body } = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-item`, {
      confirmation: "GIVE ITEM TO STORAGE",
      itemId: "AzuriteOre",
      quantity: 5
    });
    assert.equal(status, 200, `unexpected status ${status}. Server output:\n${getOutput()}`);
    assert.equal(body?.result?.ok, true);

    const rows = await itemsIn(pool, CHEST * 10);
    const inserted = rows.find((row) => row.template_id === "AzuriteOre");
    assert.ok(inserted, "the real row must exist");
    assert.equal(Number(inserted.position_index), 44, "must land at the highest unused slot (max_item_count 45, slots 0/1 taken), not the lowest-next-free slot 2");
  });
});

// Give-item takes any catalog item (the old restriction to raw/refined resources and
// components is gone; a typed container's own list is the only product restriction). An id no catalog row
// carries is still refused before anything is written.
test("real HTTP: ordinary give-item accepts clothing and rejects unknown IDs", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const clothing = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-item`, {
      confirmation: "GIVE ITEM TO STORAGE",
      itemId: "Combat_Light_Unique_BeneGeserit_Top",
      quantity: 1
    });
    assert.equal(clothing.status, 200, JSON.stringify(clothing.body));
    assert.equal(clothing.body.result.given, 1);
    assert.equal((await itemsIn(pool, CHEST * 10)).some((row) => row.template_id === "Combat_Light_Unique_BeneGeserit_Top"), true);
    const before = (await itemsIn(pool, CHEST * 10)).length;
    const { status, body } = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-item`, {
      confirmation: "GIVE ITEM TO STORAGE",
      itemId: "NotInTheCatalog_Invented",
      quantity: 1
    });
    assert.equal(status, 400);
    assert.match(body?.error || "", /No item found for: NotInTheCatalog_Invented/);
    assert.equal((await itemsIn(pool, CHEST * 10)).length, before, "nothing must be inserted for a rejected id");
  });
});

test("real HTTP: ordinary storage grants gear alongside materials and respects the remaining slots on capacity fill", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const path = `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}`;
    const id = "Combat_Light_Unique_BeneGeserit_Top";
    await pool.query("update dune.inventories set max_item_count=6 where id=$1", [CHEST * 10]);
    const batch = await call("POST", path + "/give-items", {
      confirmation: "GIVE ITEMS TO STORAGE",
      items: [{ itemId: "SteelBar", quantity: 3 }, { itemId: id.toLowerCase(), quantity: 2 }]
    });
    assert.equal(batch.status, 200, JSON.stringify(batch.body));
    const fill = await call("POST", path + "/fill-item", {
      confirmation: "FILL ITEM TO STORAGE", itemId: id, quantity: 0
    });
    assert.equal(fill.status, 200, JSON.stringify(fill.body));
    assert.equal(fill.body.result.given, 1);
    const rows = await itemsIn(pool, CHEST * 10);
    assert.equal(rows.length, 6);
    assert.ok(rows.some(row => row.template_id === "SteelBar" && Number(row.stack_size) === 3));
    assert.deepEqual(rows.filter(row => row.template_id === id).map(row => Number(row.stack_size)), [1, 1, 1]);
  });
});

test("real HTTP: give-items rejects a batch containing an id the catalog does not carry, inserting nothing", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const { status, body } = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-items`, {
      confirmation: "GIVE ITEMS TO STORAGE",
      items: [
        { itemId: "AzuriteOre", quantity: 10 },
        { itemId: "NotInTheCatalog_Invented", quantity: 1 }
      ]
    });
    assert.equal(status, 400);
    assert.match(body?.error || "", /No item found for: NotInTheCatalog_Invented/);
    assert.equal((await itemsIn(pool, CHEST * 10)).length, 2,
      "the whole batch must insert nothing when any item in it is rejected -- items are resolved before any insert runs");
  });
});

test("real HTTP: give-item requires the exact confirmation phrase", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const { status, body } = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-item`, {
      confirmation: "wrong phrase",
      itemId: "AzuriteOre",
      quantity: 20
    });
    assert.equal(status, 400);
    assert.match(body?.error || "", /Confirmation phrase required/);
    assert.equal((await itemsIn(pool, CHEST * 10)).length, 2, "nothing must be inserted without the real phrase");
  });
});

test("real HTTP: give-item refuses to reach a refining-group container", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const { status, body } = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${REFINERY}/give-item`, {
      confirmation: "GIVE ITEM TO STORAGE",
      itemId: "AzuriteOre",
      quantity: 20
    });
    assert.equal(status, 400);
    // CORRECTED 2026-08-19 (code-review follow-up, issue #347): this group
    // check used to run in baseContainerOwnedStorageId (server.js), which
    // shared one generic "given or filled into" wording across Give and
    // Fill. It now runs inside resolveOwnedStorageContainer (duneDb.js),
    // shared with Delete too, so the wording is action-specific ("given
    // to" / "filled into" / "deleted from") via its actionLabel parameter.
    assert.match(body?.error || "", /can only be given to Storage containers/);
    assert.equal((await itemsIn(pool, REFINERY * 10)).length, 1, "the refinery's real inventory must be untouched");
  });
});

test("real HTTP: give-items batches several real inserts in one call", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const { status, body } = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-items`, {
      confirmation: "GIVE ITEMS TO STORAGE",
      items: [{ itemId: "AzuriteOre", quantity: 10 }, { itemId: "PlantFiber", quantity: 5 }]
    });
    assert.equal(status, 200);
    assert.equal(body?.result?.ok, true);

    const rows = await itemsIn(pool, CHEST * 10);
    assert.ok(rows.some((row) => row.template_id === "AzuriteOre" && Number(row.stack_size) === 10));
    assert.ok(rows.some((row) => row.template_id === "PlantFiber" && Number(row.stack_size) === 5));
  });
});

test("real HTTP: batch volume includes existing stacks and all preceding items", async t => {
  await withServer(t, async ({ pool, call }) => {
    const before = await itemsIn(pool, CHEST * 10);
    // 500 capacity - 135 seeded - 50 steel - 30 components = 285 remaining.
    const give = quantity => call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-items`, {
      confirmation: "GIVE ITEMS TO STORAGE",
      items: [{ itemId: "SteelBar", quantity: 100 }, { itemId: "FremenComponent1", quantity: 300 },
        { itemId: "T6RefinedResourceA", quantity }]
    });
    const refusal = await give(400);
    assert.equal(refusal.status, 400);
    assert.match(refusal.body.error, /Nothing was given.*Item 3.*volume.*285 of 400/i);
    assert.deepEqual(await itemsIn(pool, CHEST * 10), before);
    const success = await give(285);
    assert.equal(success.status, 200);
    assert.deepEqual(success.body.result.results.map(r => [r.given, r.clamped]), [[100, false], [300, false], [285, false]]);
    const after = await itemsIn(pool, CHEST * 10);
    assert.equal(after.length, before.length + 3);
    for (const [id, qty] of [["SteelBar", 100], ["FremenComponent1", 300], ["T6RefinedResourceA", 285]]) {
      assert.ok(after.some(r => r.template_id === id && Number(r.stack_size) === qty));
    }
  });
});

// Issue #352's own fix (batch-size validation runs BEFORE any per-item
// catalog resolution) is asserted textually in baseContainerMutationRoutes.
// test.js already; this proves the OUTCOME through the real HTTP path --
// an oversized batch is rejected with the real 400, and genuinely inserts
// nothing, rather than the structural test's proof that a check merely
// exists somewhere in the function body.
test("real HTTP: give-items rejects a batch above the real 50-item cap without inserting anything", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const items = Array.from({ length: 51 }, () => ({ itemId: "AzuriteOre", quantity: 1 }));
    const { status, body } = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-items`, {
      confirmation: "GIVE ITEMS TO STORAGE",
      items
    });
    assert.equal(status, 400);
    assert.match(body?.error || "", /1-50 items/);
    assert.equal((await itemsIn(pool, CHEST * 10)).length, 2, "an oversized batch must insert nothing");
  });
});

test("real HTTP: ordinary fill-item accepts resources and clothing and rejects unknown IDs", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const fillable = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/fill-item`, {
      confirmation: "FILL ITEM TO STORAGE",
      itemId: "AzuriteOre",
      quantity: 10
    });
    assert.equal(fillable.status, 200, JSON.stringify(fillable.body));
    assert.equal(fillable.body?.result?.ok, true);

    const clothing = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/fill-item`, {
      confirmation: "FILL ITEM TO STORAGE",
      itemId: "Combat_Light_Unique_BeneGeserit_Top",
      quantity: 1
    });
    assert.equal(clothing.status, 200, JSON.stringify(clothing.body));
    assert.equal(clothing.body.result.given, 1);
    const unknown = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/fill-item`, {
      confirmation: "FILL ITEM TO STORAGE",
      itemId: "NotInTheCatalog_Invented",
      quantity: 1
    });
    assert.equal(unknown.status, 400);
    assert.match(unknown.body?.error || "", /No item found for: NotInTheCatalog_Invented/);

    const rows = await itemsIn(pool, CHEST * 10);
    assert.ok(rows.some((row) => row.template_id === "AzuriteOre"));
    assert.equal(rows.some((row) => row.template_id === "Combat_Light_Unique_BeneGeserit_Top"), true);
    assert.equal(rows.some((row) => row.template_id === "NotInTheCatalog_Invented"), false);
  });
});

test("real HTTP: bulk-delete-items removes only the requested rows that actually exist", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const before = await itemsIn(pool, CHEST * 10);
    const scrapId = before.find((row) => row.template_id === "ScrapMetal").id;

    const { status, body } = await call("DELETE", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/items`, {
      confirmation: "DELETE ITEMS",
      itemIds: [scrapId, "999999999"]
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body?.result?.removed?.length, 1, "the nonexistent id must be skipped, not errored");
    assert.match(body?.result?.message || "", /1 of 2 requested item\(s\)/);

    const after = await itemsIn(pool, CHEST * 10);
    assert.equal(after.length, 1);
    assert.equal(after[0].template_id, "MagnetiteOre");
  });
});

test("real HTTP: delete-all-items clears every real row in the container", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const { status, body } = await call("DELETE", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/all-items`, {
      confirmation: "DELETE ALL ITEMS"
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body?.result?.removed?.length, 2);

    assert.equal((await itemsIn(pool, CHEST * 10)).length, 0);
    // The refinery's own inventory, reached through a different container,
    // must be completely unaffected by a delete-all on the chest.
    assert.equal((await itemsIn(pool, REFINERY * 10)).length, 1);
  });
});

test("real HTTP: bulk-delete-items and delete-all-items refuse a refining-group container", async (t) => {
  await withServer(t, async ({ pool, call }) => {
    const items = await call("DELETE", `/api/bases/${BUILDING_ACTOR}/containers/${REFINERY}/items`, {
      confirmation: "DELETE ITEMS",
      itemIds: [(await itemsIn(pool, REFINERY * 10))[0].id]
    });
    assert.equal(items.status, 400);
    assert.match(items.body?.error || "", /only be deleted from Storage containers/);

    const all = await call("DELETE", `/api/bases/${BUILDING_ACTOR}/containers/${REFINERY}/all-items`, {
      confirmation: "DELETE ALL ITEMS"
    });
    assert.equal(all.status, 400);
    assert.match(all.body?.error || "", /only be deleted from Storage containers/);

    assert.equal((await itemsIn(pool, REFINERY * 10)).length, 1, "the refinery's real inventory must survive both attempts");
  });
});

test("real HTTP: an invalid base or container id 400s before any route-specific logic runs", async (t) => {
  await withServer(t, async ({ call }) => {
    const { status, body } = await call("POST", "/api/bases/not-a-number/containers/1/give-item", {
      confirmation: "GIVE ITEM TO STORAGE",
      itemId: "AzuriteOre",
      quantity: 1
    });
    assert.equal(status, 400);
    assert.match(body?.error || "", /Invalid base or container ID/);
  });
});

test("resource grades are ignored in storage, base, fill, batch and Add, with no writes for invalid grades", async t => {
  await withServer(t, async ({ pool, call }) => {
    const prefix = `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/`;
    for (const [route, confirmation] of [
      ["storage", "GIVE ITEM TO STORAGE"], ["give-item", "GIVE ITEM TO STORAGE"],
      ["give-items", "GIVE ITEMS TO STORAGE"], ["fill-item", "FILL ITEM TO STORAGE"],
      ["items", "ADD ITEM TO CONTAINER"]
    ]) {
      const path = route === "storage" ? `/api/storage/${CHEST}/give-item` : prefix + route;
      const grant = quality => {
        const item = { itemId: "ScrapMetal", quantity: 1, quality };
        return call("POST", path, { confirmation, ...(route === "give-items" ? { items: [item] } : item) });
      };
      await pool.query("delete from dune.items where inventory_id=$1", [CHEST * 10]);
      for (const grade of [6, -1]) assert.equal((await grant(grade)).status, 400, route);
      assert.deepEqual(await itemsIn(pool, CHEST * 10), []);
      const { status, body } = await grant(5);
      assert.equal(status, 200, route);
      assert.equal((route === "give-items" ? body.result.results[0] : body.result).gradeIgnored, 5, route);
      const rows = await pool.query("select quality_level::int as grade from dune.items where inventory_id=$1", [CHEST * 10]);
      assert.deepEqual(rows.rows, [{ grade: 0 }], route);
    }
  });
});

test("batch refusal #490 keeps existing rows, then a corrected retry delivers exactly once", async t => {
  await withServer(t, async ({pool, call}) => {
    const inv = CHEST * 10;
    await pool.query("update dune.inventories set max_item_count=4, max_item_volume=0 where id=$1", [inv]);
    const before = await itemsIn(pool, inv);
    const grant = quantity => call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-items`, {
      confirmation: "GIVE ITEMS TO STORAGE", items: [
        { itemId: "PlantFiber", quantity: 5 }, { itemId: "sCrApMeTaL", quantity }
      ]
    });
    const refusal = await grant(501);
    const unchanged = await itemsIn(pool, inv);
    assert.deepEqual(unchanged, before, "a rejected split stack cannot leave the first item or part of the second");
    assert.equal(refusal.status, 400);
    assert.match(refusal.body.error, /Nothing was given.*Salvaged Metal.*slot/i);
    const success = await grant(500);
    assert.equal(success.status, 200);
    assert.deepEqual(success.body.result.results.map(r => [r.templateId, r.requested, r.given, r.clamped, r.attempted]),
      [["PlantFiber", 5, 5, false, true], ["ScrapMetal", 500, 500, false, true]]);
    assert.equal("skippedNotAccepted" in success.body.result, false);
    assert.deepEqual((await itemsIn(pool, inv)).map(r => [r.template_id, Number(r.stack_size)]),
      [...before.map(r => [r.template_id, Number(r.stack_size)]), ["ScrapMetal", 500], ["PlantFiber", 5]]);
  });
});

test("batch refusal #490 checks the whole set before the first insert even if a later item is disallowed", async t => {
  await withServer(t, async ({pool, call}) => {
    await pool.query("update dune.placeables set building_type='C4OreContainer_Placeable' where id=$1", [CHEST]);
    const before = await itemsIn(pool, CHEST * 10);
    const {status, body} = await call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-items`, {
      confirmation: "GIVE ITEMS TO STORAGE",
      items: [{itemId: "ScrapMetal", quantity: 2}, {itemId: "PlantFiber", quantity: 1}]
    });
    assert.deepEqual(await itemsIn(pool, CHEST * 10), before);
    assert.equal(status, 400);
    assert.match(body.error, /Nothing was given.*(Plant Fiber|PlantFiber).*allowed/i);
  });
});


test("real HTTP: the existing Storage-only role gives to vehicle cargo and respects a queued delete", async (t) => {
  await withServer(t, async ({ pool, call, repoRoot }) => {
    const vehicle = 41001;
    const component = 41010;
    const cargo = 41011;
    await pool.query("alter table dune.inventories add column inventory_type integer");
    await pool.query("create table dune.vehicles (id bigint primary key references dune.actors(id))");
    await pool.query("insert into dune.actors (id, map, partition_id) values ($1, 'Survival_1', 3)", [vehicle]);
    await pool.query("insert into dune.vehicles values ($1)", [vehicle]);
    await pool.query("insert into dune.inventories (id, actor_id, inventory_type, max_item_count, max_item_volume) values ($1, $3, null, null, null), ($2, $3, 0, 20, 2000)", [component, cargo, vehicle]);

    const give = () => call("POST", `/api/storage/${vehicle}/give-item`, {
      confirmation: "GIVE ITEM TO STORAGE", itemName: "AzuriteOre", quantity: 1
    });
    const granted = await give();
    assert.equal(granted.status, 200);
    assert.equal(String(granted.body.result.storage.id), String(cargo));
    assert.equal((await itemsIn(pool, cargo)).length, 1);
    assert.equal((await itemsIn(pool, component)).length, 0);

    queueVehicleDelete(repoRoot, { vehicleId: vehicle });
    const refused = await give();
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /pending delete queued/);
    assert.equal((await itemsIn(pool, cargo)).length, 1);
    assert.equal((await itemsIn(pool, component)).length, 0);
  }, { keyScopes: { storage: ["storage:mutate"] } });
});

// Review of PR 512, finding 1 and finding 2. Real Console, real PostgreSQL, a base with a delete queued.
//
// A test trigger parks the write on an advisory lock the test holds: a row trigger parks it inside the transaction (while
// its insert waits), a deferred constraint trigger parks it at COMMIT, after every check the write makes has passed.
const PARK_KEY = 7512;

async function parkWrites(pool, { atCommit }) {
  await pool.query(`
    create function dune.park_write() returns trigger language plpgsql as $$
    begin
      perform pg_advisory_xact_lock(${PARK_KEY});
      return new;
    end $$;
    ${atCommit
      ? "create constraint trigger park_write after insert on dune.items deferrable initially deferred for each row execute function dune.park_write();"
      : "create trigger park_write before insert on dune.items for each row execute function dune.park_write();"}
  `);
  const holder = await pool.connect();
  await holder.query("select pg_advisory_lock($1)", [PARK_KEY]);
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      try { await holder.query("select pg_advisory_unlock($1)", [PARK_KEY]); } finally { holder.release(); }
    },
    async parked(timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const { rows } = await pool.query(`
          select 1 from pg_locks where locktype = 'advisory' and not granted and objid = $1 limit 1`, [PARK_KEY]);
        if (rows.length) return true;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return false;
    }
  };
}

const withinMs = (promise, ms) => Promise.race([promise.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), ms))]);

const QUEUED_WHILE_WRITING = [
  ["give-item", "GIVE ITEM TO STORAGE", { itemId: "AzuriteOre", quantity: 5 }],
  ["give-items", "GIVE ITEMS TO STORAGE", { items: [{ itemId: "AzuriteOre", quantity: 5 }, { itemId: "PlantFiber", quantity: 5 }] }],
  ["fill-item", "FILL ITEM TO STORAGE", { itemId: "AzuriteOre", quantity: 5 }],
  ["items", "ADD ITEM TO CONTAINER", { itemId: "AzuriteOre", quantity: 5 }]
];

for (const [route, confirmation, payload] of QUEUED_WHILE_WRITING) {
  test(`real HTTP: ${route} answers 409, not 400, and inserts nothing when a delete is queued while it writes`, async (t) => {
    await withServer(t, async ({ pool, call, repoRoot }) => {
      const parking = await parkWrites(pool, { atCommit: false });
      try {
        const before = (await itemsIn(pool, CHEST * 10)).length;
        const pending = call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/${route}`, { confirmation, ...payload });
        assert.equal(await parking.parked(), true, "the write is parked inside its transaction");
        queueBaseDelete(repoRoot, { baseId: BUILDING_ACTOR });
        await parking.release();
        const { status, body } = await pending;
        assert.equal(status, 409, JSON.stringify(body));
        assert.match(body.error, /pending delete queued/);
        assert.equal((await itemsIn(pool, CHEST * 10)).length, before, "the transaction rolled back");
      } finally {
        await parking.release();
      }
    });
  });
}

test("real HTTP: a delete of the base waits for a write that has passed its last check, so the write cannot commit into a queued delete", async (t) => {
  await withServer(t, async ({ pool, call, repoRoot }) => {
    const parking = await parkWrites(pool, { atCommit: true });
    try {
      const write = call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-items`, {
        confirmation: "GIVE ITEMS TO STORAGE", items: [{ itemId: "AzuriteOre", quantity: 5 }, { itemId: "PlantFiber", quantity: 5 }]
      });
      assert.equal(await parking.parked(), true, "the write is parked at COMMIT, after its queue check passed");
      const del = call("DELETE", `/api/bases/${BUILDING_ACTOR}`, { confirmation: "DELETE BASE" });
      assert.equal(await withinMs(del, 750), false, "the delete does not answer, and so does not queue, while that write is still uncommitted");
      assert.deepEqual(listQueuedBaseDeletes(repoRoot), [], "nothing is queued yet");
      await parking.release();
      const written = await write;
      assert.equal(written.status, 200, JSON.stringify(written.body));
      assert.equal((await itemsIn(pool, CHEST * 10)).filter((row) => ["AzuriteOre", "PlantFiber"].includes(row.template_id)).length, 2);
      const deleted = await del;
      // The delete went on after the write: it is not the 30 second refusal, and a delete that fails in this test host
      // (no backup tool) leaves nothing queued and the base in place.
      assert.doesNotMatch(String(deleted.body?.error || ""), /still in progress/);
      assert.deepEqual(listQueuedBaseDeletes(repoRoot), [], "the failed or finished delete left no queue entry");
      assert.equal(Number((await pool.query("select count(*) as n from dune.actors where id = $1", [BUILDING_ACTOR])).rows[0].n), 1, "the base is still there");
    } finally {
      await parking.release();
    }
  });
});

// V2 review of the fix head, M2: the Storage tab's Give into a chest at a base is a base container write too. (The Storage
// tab has no Fill route; fillItemToStorage shares the same tracking and is not reachable over HTTP.)
test("real HTTP: a delete of the base waits for a Storage-tab give-item into a chest at that base that is parked at COMMIT", async (t) => {
  await withServer(t, async ({ pool, call, repoRoot }) => {
    const parking = await parkWrites(pool, { atCommit: true });
    try {
      const write = call("POST", `/api/storage/${CHEST}/give-item`, { confirmation: "GIVE ITEM TO STORAGE", itemName: "AzuriteOre", quantity: 5 });
      const early = await Promise.race([write, parking.parked().then(() => null)]);
      assert.equal(early, null, `the write answered before it reached COMMIT: ${JSON.stringify(early)}`);
      const del = call("DELETE", `/api/bases/${BUILDING_ACTOR}`, { confirmation: "DELETE BASE" });
      assert.equal(await withinMs(del, 750), false, "the delete does not answer, and so does not queue, while that write is still uncommitted");
      assert.deepEqual(listQueuedBaseDeletes(repoRoot), [], "nothing is queued yet");
      await parking.release();
      const written = await write;
      assert.equal(written.status, 200, JSON.stringify(written.body));
      assert.equal((await itemsIn(pool, CHEST * 10)).some((row) => row.template_id === "AzuriteOre"), true);
      const deleted = await del;
      assert.doesNotMatch(String(deleted.body?.error || ""), /still in progress/);
      assert.deepEqual(listQueuedBaseDeletes(repoRoot), [], "the failed or finished delete left no queue entry");
      assert.equal(Number((await pool.query("select count(*) as n from dune.actors where id = $1", [BUILDING_ACTOR])).rows[0].n), 1, "the base is still there");
    } finally {
      await parking.release();
    }
  });
});

// V2 review, L2: the delete acts on a base state checked after the wait, not before it.
test("real HTTP: a base picked up into a backup while the delete waits for a write is not deleted", async (t) => {
  await withServer(t, async ({ pool, call, repoRoot }) => {
    await pool.query("create table dune.base_backup_linked_actors (actor_id bigint primary key)");
    const parking = await parkWrites(pool, { atCommit: true });
    try {
      const write = call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-item`, {
        confirmation: "GIVE ITEM TO STORAGE", itemId: "AzuriteOre", quantity: 5
      });
      assert.equal(await parking.parked(), true);
      const del = call("DELETE", `/api/bases/${BUILDING_ACTOR}`, { confirmation: "DELETE BASE" });
      assert.equal(await withinMs(del, 300), false, "the delete is waiting");
      await pool.query("delete from dune.permission_actor where actor_id = $1", [CLAIM_ACTOR]);
      await pool.query("insert into dune.base_backup_linked_actors values ($1)", [CLAIM_ACTOR]);
      await parking.release();
      assert.equal((await write).status, 200);
      const refused = await del;
      assert.equal(refused.status, 409, JSON.stringify(refused.body));
      assert.equal(refused.body.supported, false, "answered by the delete's own re-check, not by the check before the route");
      assert.match(refused.body.error, /picked up into a backup/);
      assert.deepEqual(listQueuedBaseDeletes(repoRoot), []);
      assert.equal(Number((await pool.query("select count(*) as n from dune.actors where id = $1", [BUILDING_ACTOR])).rows[0].n), 1);
    } finally {
      await parking.release();
    }
  });
});

// V2 round 2, N4: a re-check that cannot be answered ends the delete the way the check before the route does (503), not as a
// 400 from inside the mutation. Nothing is queued or deleted.
test("real HTTP: a delete whose base cannot be re-checked after the wait answers 503 and queues nothing", async (t) => {
  await withServer(t, async ({ pool, call, repoRoot }) => {
    await pool.query("create table dune.base_backup_linked_actors (actor_id bigint primary key)");
    const parking = await parkWrites(pool, { atCommit: true });
    try {
      const write = call("POST", `/api/bases/${BUILDING_ACTOR}/containers/${CHEST}/give-item`, {
        confirmation: "GIVE ITEM TO STORAGE", itemId: "AzuriteOre", quantity: 5
      });
      assert.equal(await parking.parked(), true);
      const del = call("DELETE", `/api/bases/${BUILDING_ACTOR}`, { confirmation: "DELETE BASE" });
      assert.equal(await withinMs(del, 300), false, "the delete is waiting");
      await pool.query("alter table dune.base_backup_linked_actors rename column actor_id to actor_gone");
      await parking.release();
      assert.equal((await write).status, 200);
      const refused = await del;
      assert.equal(refused.status, 503, JSON.stringify(refused.body));
      assert.equal(refused.body.supported, false, "answered by the delete's own re-check, not by the check before the route");
      assert.deepEqual(listQueuedBaseDeletes(repoRoot), []);
      assert.equal(Number((await pool.query("select count(*) as n from dune.actors where id = $1", [BUILDING_ACTOR])).rows[0].n), 1);
    } finally {
      await parking.release();
    }
  });
});
