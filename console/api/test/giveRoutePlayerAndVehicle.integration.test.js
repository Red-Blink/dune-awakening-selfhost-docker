// POST /api/give with a player target and a typed Storage target, against a real server and real PostgreSQL.
//
// What is proven here is the wiring around the old routes' own writes: which delivery path a player give takes, that the answer
// says so, that nothing is written on a refusal, the scope the route needs, and that a vehicle with component holds receives its item in the cargo hold. The capacity numbers
// themselves are pinned elsewhere (capacityDecision.test.js, giveCorePlayerPreflight, giveItemsSet.test.js).
// The server runs a stub `dune` command that records every grant it is asked for, so a live delivery is observable.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startTestConsole } from "../test-support/consoleHttp.js";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { SCHEMA, SEED, CHEST, ENTITY_ID } from "../test-support/baseContainerFixture.js";
import { DEFAULT_POLICIES } from "../src/policy.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const OFFLINE = "71001"; // backpack 9001
const ONLINE = "71011"; // backpack 9011
const VEHICLE = 9500;
const COMPONENT_HOLDS = [95001, 95002];
const CARGO_HOLD = 95009;
const LOOSE_CHEST = CHEST * 10;

const EXTRA_SCHEMA = `
  alter table dune.actors add column class text;
  alter table dune.inventories add column inventory_type integer;
  alter table dune.inventories add column max_item_volume real;
  alter table dune.items add column volume_override real;
  create table dune.accounts(id bigint primary key, "user" text, funcom_id text);
  create table dune.player_state(id bigint, player_pawn_id bigint, account_id bigint, player_controller_id bigint,
    online_status text, character_name text);
  create table dune.vehicles (id bigint primary key references dune.actors(id) on delete cascade);

  insert into dune.actors (id, class, owner_account_id, map, partition_id) values
    (${OFFLINE}, 'BP_DunePlayerCharacter_C', 71002, 'HaggaBasin', 1),
    (${ONLINE}, 'BP_DunePlayerCharacter_C', 71012, 'HaggaBasin', 1);
  insert into dune.accounts values (71002, '000000000000AA01', 'Offline#1'), (71012, '000000000000AA11', 'Online#1');
  insert into dune.player_state values (5, ${OFFLINE}, 71002, 7, 'Offline', 'Offline One'), (6, ${ONLINE}, 71012, 8, 'Online', 'Online One');
  insert into dune.inventories (id, actor_id, inventory_type, max_item_count, max_item_volume) values
    (9001, ${OFFLINE}, 0, 40, 100000), (9011, ${ONLINE}, 0, 40, 100000);

  insert into dune.actors (id, map, partition_id, class) values (${VEHICLE}, 'HaggaBasin', 3, 'BP_Buggy_C');
  insert into dune.vehicles (id) values (${VEHICLE});
  insert into dune.permission_actor (actor_id, actor_name) values (${VEHICLE}, 'Sandy Buggy'), (${CHEST}, 'Ore Locker');
  insert into dune.inventories (id, actor_id, inventory_type, max_item_count, max_item_volume) values
    (${COMPONENT_HOLDS[0]}, ${VEHICLE}, null, null, null),
    (${COMPONENT_HOLDS[1]}, ${VEHICLE}, null, null, null),
    (${CARGO_HOLD}, ${VEHICLE}, 0, 20, 2000);
  update dune.inventories set inventory_type = 0 where actor_id = ${CHEST};

  insert into dune.actors (id, map, partition_id) values (${LOOSE_CHEST}, 'HaggaBasin', 3);
  insert into dune.placeables (id, owner_entity_id, building_type) values (${LOOSE_CHEST}, ${ENTITY_ID}, 'storagecontainer_placeable');
  insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (${LOOSE_CHEST * 10 + 1}, ${LOOSE_CHEST}, 0, 30);
  insert into dune.permission_actor (actor_id, actor_name) values (${LOOSE_CHEST}, 'Dump Box');
`;

const STUB = `#!/bin/sh
echo "$*" >> calls.log
if test -f fail-grants; then echo "the game refused" >&2; exit 1; fi
echo "grant item command published"
if test -f unverified-grants; then echo "backpack delivery could not be verified" >&2; fi
exit 0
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

function makeRepoRoot({ policies }) {
  const root = mkdtempSync(join(tmpdir(), "dune-give-targets-http-"));
  mkdirSync(join(root, "runtime/scripts"), { recursive: true });
  mkdirSync(join(root, "runtime/generated"), { recursive: true });
  mkdirSync(join(root, "console/web/dist"), { recursive: true });
  symlinkSync(resolve(REPO_ROOT, "runtime/data"), join(root, "runtime/data"));
  writeFileSync(join(root, "VERSION"), "test\n");
  writeFileSync(join(root, "runtime/scripts/dune"), STUB, { mode: 0o700 });
  if (policies) writeFileSync(join(root, "runtime/generated/iam-policies.json"), JSON.stringify(policies));
  return root;
}

async function withServer(t, run, { policies } = {}) {
  return withIsolatedDatabase(t, { namePrefix: "dune_give_targets_http", unavailableLabel: "the give route player and vehicle HTTP test" }, async (pool, database) => {
    await pool.query(SCHEMA);
    await pool.query(SEED);
    await pool.query(EXTRA_SCHEMA);
    const root = makeRepoRoot({ policies });
    const service = startTestConsole({ DUNE_DOCKER_DIR: root, ADMIN_AUTH_DISABLED: "1", ADMIN_STATIC_DIR: join(root, "console/web/dist"), ...pgEnv(database) });
    try {
      const base = await service.ready;
      const call = async (method, path, body) => {
        const response = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        let data = null;
        try { data = await response.json(); } catch { /* no body */ }
        return { status: response.status, body: data, headers: response.headers };
      };
      const grants = () => (existsSync(join(root, "calls.log")) ? readFileSync(join(root, "calls.log"), "utf8").split("\n").filter((line) => /^admin grant-item/.test(line)) : []);
      await run({ pool, call, root, grants, baseline: await allRows(pool) });
    } finally {
      await service.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

const rowsIn = async (pool, inventoryId) => (await pool.query("select template_id, stack_size::int as n, quality_level::int as grade from dune.items where inventory_id = $1 order by id", [inventoryId])).rows;
const allRows = async (pool) => Number((await pool.query("select count(*) as n from dune.items")).rows[0].n);
const give = (playerId, items) => ({ mode: "give", target: { type: "player", playerId }, items });
const SCRAP = { itemId: "ScrapMetal", quantity: 2 };
const STONE = { itemId: "Stone", quantity: 3 };
const SWORD = { itemId: "UniqueSword_05", quantity: 1, quality: 3 };

test("real HTTP: a list for an offline player takes the database path, says so, and writes one row per item", async (t) => {
  await withServer(t, async ({ pool, call, grants, baseline }) => {
    const answer = await call("POST", "/api/give", give(OFFLINE, [SCRAP, STONE]));
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.delivery, "database");
    assert.equal(answer.body.ok, true);
    assert.deepEqual((await rowsIn(pool, 9001)).map((row) => [row.template_id, row.n]), [["ScrapMetal", 2], ["Stone", 3]]);
    assert.deepEqual(grants(), [], "no live command was sent");
  });
});

test("real HTTP: a list for an online player takes the live path, says so, and sends one command per item", async (t) => {
  await withServer(t, async ({ pool, call, grants, baseline }) => {
    const answer = await call("POST", "/api/give", give(ONLINE, [SCRAP, STONE]));
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.delivery, "live");
    assert.equal(answer.body.results.length, 2);
    assert.equal(grants().length, 2);
    assert.equal(await allRows(pool), baseline, "a live grant writes no row from the console");
  });
});

test("real HTTP: a list that mixes a graded item with a plain one for an online player reports mixed delivery", async (t) => {
  await withServer(t, async ({ pool, call, grants, baseline }) => {
    const answer = await call("POST", "/api/give", give(ONLINE, [SCRAP, SWORD]));
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.delivery, "mixed");
    assert.deepEqual(answer.body.results.map((result) => result.delivery), ["live", "database"]);
    assert.equal(grants().length, 1);
    assert.equal((await rowsIn(pool, 9011)).length, 1);
  });
});

test("real HTTP: one plain item is queued as a game command, whatever the player's online state, and the answer says queued", async (t) => {
  await withServer(t, async ({ pool, call, grants, baseline }) => {
    for (const player of [OFFLINE, ONLINE]) {
      const answer = await call("POST", "/api/give", give(player, [SCRAP]));
      assert.equal(answer.status, 202, JSON.stringify(answer.body));
      assert.equal(answer.body.delivery, "queued");
      assert.ok(answer.body.task?.id, "the answer carries the task");
    }
    for (let i = 0; i < 100 && grants().length < 2; i++) await delay(50);
    assert.equal(grants().length, 2);
    assert.match(grants()[0], /grant-item-id/);
    assert.equal(await allRows(pool), baseline);
  });
});

test("real HTTP: one item by name takes the by-name command", async (t) => {
  await withServer(t, async ({ call, grants }) => {
    const answer = await call("POST", "/api/give", give(OFFLINE, [{ itemName: "Salvaged Metal", quantity: 2 }]));
    assert.equal(answer.status, 202, JSON.stringify(answer.body));
    for (let i = 0; i < 100 && grants().length < 1; i++) await delay(50);
    assert.match(grants()[0] || "", /admin grant-item (?!-id)/);
  });
});

test("real HTTP: one graded item takes the database path and says so, with the relog warning", async (t) => {
  await withServer(t, async ({ pool, call, grants, baseline }) => {
    const answer = await call("POST", "/api/give", give(ONLINE, [SWORD]));
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.delivery, "database");
    assert.match(answer.body.warning || "", /relog/i);
    assert.deepEqual(await rowsIn(pool, 9011), [{ template_id: "UniqueSword_05", n: 1, grade: 3 }]);
    assert.deepEqual(grants(), []);
  });
});

test("real HTTP: fill and add are refused for a player, and nothing is written or sent", async (t) => {
  await withServer(t, async ({ pool, call, grants, baseline }) => {
    for (const mode of ["fill", "add"]) {
      const answer = await call("POST", "/api/give", { mode, target: { type: "player", playerId: OFFLINE }, items: [SCRAP], confirmation: "FILL ITEM TO STORAGE" });
      assert.equal(answer.status, 400);
      assert.match(answer.body.error, /player.*give/i);
    }
    assert.equal(await allRows(pool), baseline);
    assert.deepEqual(grants(), []);
  });
});

test("real HTTP: an unknown player is refused with 404-style text and nothing is written", async (t) => {
  await withServer(t, async ({ pool, call, grants, baseline }) => {
    const answer = await call("POST", "/api/give", give("99999999", [SCRAP, STONE]));
    assert.equal(answer.status, 404);
    assert.match(JSON.stringify(answer.body), /not found/i);
    assert.equal(await allRows(pool), baseline);
    assert.deepEqual(grants(), []);
  });
});

test("real HTTP: a list with one bad item refuses the whole set and writes nothing", async (t) => {
  await withServer(t, async ({ pool, call, grants, baseline }) => {
    const answer = await call("POST", "/api/give", give(OFFLINE, [SCRAP, { itemId: "not a valid id!!", quantity: 1 }]));
    assert.equal(answer.status, 400);
    assert.match(JSON.stringify(answer.body), /Nothing was granted|item id|invalid/i);
    assert.equal(await allRows(pool), baseline);
    assert.deepEqual(grants(), []);
  });
});

test("real HTTP: a backpack too small for the whole list refuses it before any row is written (offline) or any command sent (single)", async (t) => {
  await withServer(t, async ({ pool, call, grants, baseline }) => {
    await pool.query("update dune.inventories set max_item_count = 1 where id in (9001, 9011)");
    const list = await call("POST", "/api/give", give(OFFLINE, [SCRAP, STONE]));
    assert.equal(list.status, 400, JSON.stringify(list.body));
    assert.match(list.body.error, /slot/i);
    await pool.query("insert into dune.items (inventory_id, template_id, stack_size, position_index, stats) values (9011, 'Spice', 1, 0, '{}'::jsonb)");
    const single = await call("POST", "/api/give", give(ONLINE, [SCRAP]));
    assert.equal(single.status, 400, JSON.stringify(single.body));
    assert.equal(await allRows(pool), baseline + 1, "only the seeded row");
    assert.deepEqual(grants(), []);
  });
});

test("real HTTP: when the game refuses a live command the answer is a 207 with the failure, never a silent success", async (t) => {
  await withServer(t, async ({ root, call }) => {
    writeFileSync(join(root, "fail-grants"), "");
    const answer = await call("POST", "/api/give", give(ONLINE, [SCRAP, STONE]));
    assert.equal(answer.status, 207, JSON.stringify(answer.body));
    assert.equal(answer.body.ok, false);
    assert.equal(answer.body.delivery, "live");
    assert.ok(answer.body.results.every((result) => result.ok === false));
  });
});

test("real HTTP: a live command that was published but whose delivery could not be verified is a 207 that says published and warns not to retry", async (t) => {
  await withServer(t, async ({ root, call, grants }) => {
    writeFileSync(join(root, "unverified-grants"), "");
    const answer = await call("POST", "/api/give", give(ONLINE, [SCRAP, STONE]));
    assert.equal(answer.status, 207, JSON.stringify(answer.body));
    assert.equal(answer.body.ok, false);
    assert.equal(answer.body.delivery, "live");
    assert.equal(grants().length, 2, "one command per item was sent");
    for (const result of answer.body.results) {
      assert.equal(result.ok, false, "not confirmed as delivered");
      assert.equal(result.published, true, "but the command was published, so the item may arrive");
      assert.match(String(result.warning), /could not be verified/i);
      assert.match(String(result.warning), /before retrying/i);
    }
  });
});

test("real HTTP: a player give needs the player give action as well as the route's own", async (t) => {
  const only = (...actions) => {
    const policies = structuredClone(DEFAULT_POLICIES);
    policies.owner.statements = [{ Effect: "Allow", Action: ["settings:write", "players:read", "server:read", ...actions] }];
    return { policies };
  };
  await withServer(t, async ({ pool, call, baseline }) => {
    const answer = await call("POST", "/api/give", give(OFFLINE, [SCRAP, STONE]));
    assert.equal(answer.status, 403);
    assert.equal(await allRows(pool), baseline);
  }, only("bases:unified-give", "bases:give-item", "storage:mutate"));
  await withServer(t, async ({ pool, call, baseline }) => {
    const answer = await call("POST", "/api/give", give(OFFLINE, [SCRAP, STONE]));
    assert.equal(answer.status, 403);
    assert.equal(await allRows(pool), baseline);
  }, only("bases:unified-give", "bases:give-item", "storage:mutate", "bases:fill-item", "bases:add-item"));
  // The player give action alone does not open the route; the old route keeps working for that policy.
  await withServer(t, async ({ pool, call, baseline }) => {
    const answer = await call("POST", "/api/give", give(OFFLINE, [SCRAP, STONE]));
    assert.equal(answer.status, 403);
    assert.equal(await allRows(pool), baseline);
    const old = await call("POST", `/api/players/${OFFLINE}/give-items`, { items: [SCRAP, STONE] });
    assert.equal(old.status, 200, "the old route needs the action it always did");
  }, only("players:give-item"));
  await withServer(t, async ({ pool, call, baseline }) => {
    const answer = await call("POST", "/api/give", give(OFFLINE, [SCRAP, STONE]));
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal((await rowsIn(pool, 9001)).length, 2);
  }, only("bases:unified-give", "players:give-item"));
});

test("real HTTP: a unified player give leaves the same audit entry the old route does", async (t) => {
  await withServer(t, async ({ call, root }) => {
    await call("POST", "/api/give", give(OFFLINE, [SCRAP, STONE]));
    const audit = readFileSync(join(root, "runtime/generated/web-admin-audit.jsonl"), "utf8");
    assert.match(audit, /players\.give-items/);
  });
});

test("real HTTP: a unified player give with a history scope records the admin history like the old list route", async (t) => {
  await withServer(t, async ({ call, root }) => {
    const answer = await call("POST", "/api/give", { ...give(OFFLINE, [SCRAP]), historyScope: "admin-tools", historyFriendly: "Hydrate All" });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.delivery, "database");
    assert.equal(answer.body.results.length, 1, "a list of one: the answer has the list route's shape");
    const history = readFileSync(join(root, "runtime/generated/admin-command-history.tsv"), "utf8");
    assert.match(history, /web-hydrate-all\t.*\tHydrate All\tplayers\.give-items\tpublished/);
  });
});

test("real HTTP: asList gives one plain item to an online player through the list route: sent live at once, list-shaped answer", async (t) => {
  await withServer(t, async ({ call, grants }) => {
    const answer = await call("POST", "/api/give", { ...give(ONLINE, [SCRAP]), asList: true });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.ok, true);
    assert.equal(answer.body.delivery, "live");
    assert.equal(answer.body.results.length, 1);
    assert.equal(answer.body.task, undefined, "not queued as a task: that is the single route");
    assert.equal(grants().length, 1);
  });
});

test("real HTTP: a refused unified player give with a history scope records the failure in the admin history", async (t) => {
  await withServer(t, async ({ call, root }) => {
    const answer = await call("POST", "/api/give", { ...give(OFFLINE, [SCRAP, { itemId: "not a valid id!!", quantity: 1 }]), historyScope: "admin-tools", historyFriendly: "Hydrate All" });
    assert.notEqual(answer.status, 200);
    const history = readFileSync(join(root, "runtime/generated/admin-command-history.tsv"), "utf8");
    assert.match(history, /Hydrate All\tplayers\.give-items\tfailed/);
  });
});

// A vehicle, through the Storage target.
const STORAGE = (actorId, extra = {}) => ({ type: "storage", actorId, ...extra });
const STORAGE_GIVE = { itemId: "ScrapMetal", quantity: 5 };

test("real HTTP: a vehicle given by actorId receives the item in its cargo hold and the answer names the vehicle", async (t) => {
  await withServer(t, async ({ pool, call, baseline }) => {
    const answer = await call("POST", "/api/give", { mode: "give", target: STORAGE(VEHICLE, { expect: "vehicle" }), items: [STORAGE_GIVE], confirmation: "GIVE ITEM TO STORAGE" });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(answer.body.result.target, { actorId: String(VEHICLE), kind: "vehicle", name: "Sandy Buggy", class: "BP_Buggy_C" });
    assert.equal((await rowsIn(pool, CARGO_HOLD)).length, 1);
    for (const hold of COMPONENT_HOLDS) assert.equal((await rowsIn(pool, hold)).length, 0);
  });
});

test("real HTTP: a Storage fill of a vehicle with a delete queued is refused with 409 on both routes and writes nothing", async (t) => {
  await withServer(t, async ({ pool, call, root, baseline }) => {
    writeFileSync(join(root, "runtime/generated/pending-vehicle-deletes.json"),
      JSON.stringify([{ vehicleId: VEHICLE, map: "HaggaBasin", partitionId: 3, queuedAt: "2026-12-17T00:00:00Z" }]));
    const unified = await call("POST", "/api/give", { mode: "fill", target: STORAGE(VEHICLE, { expect: "vehicle" }), items: [STORAGE_GIVE], confirmation: "FILL ITEM TO STORAGE" });
    assert.equal(unified.status, 409, JSON.stringify(unified.body));
    assert.match(unified.body.error, /pending delete queued/);
    const direct = await call("POST", `/api/storage/${VEHICLE}/fill-item`, { ...STORAGE_GIVE, confirmation: "FILL ITEM TO STORAGE" });
    assert.equal(direct.status, 409, JSON.stringify(direct.body));
    assert.equal(await allRows(pool), baseline);
    const chest = await call("POST", "/api/give", { mode: "fill", target: STORAGE(CHEST), items: [STORAGE_GIVE], confirmation: "FILL ITEM TO STORAGE" });
    assert.notEqual(chest.status, 409, "a delete queued for one vehicle does not stop a fill into a chest");
  });
});

test("real HTTP: expect and expectName refuse a mismatch with nothing written; storageId stays an alias", async (t) => {
  await withServer(t, async ({ pool, call, baseline }) => {
    const send = (target, mode = "give") => call("POST", "/api/give", { mode, target, items: [STORAGE_GIVE], confirmation: mode === "give" ? "GIVE ITEM TO STORAGE" : "FILL ITEM TO STORAGE" });
    for (const mode of ["give", "fill"]) {
      const wrongKind = await send(STORAGE(CHEST, { expect: "vehicle" }), mode);
      assert.equal(wrongKind.status, 400, JSON.stringify(wrongKind.body));
      assert.match(wrongKind.body.error, /not a vehicle/i);
      const wrongName = await send(STORAGE(LOOSE_CHEST, { expectName: "Ore Locker" }), mode);
      assert.equal(wrongName.status, 400, JSON.stringify(wrongName.body));
    }
    assert.equal(await allRows(pool), baseline);
    const alias = await send({ type: "storage", storageId: String(CHEST) });
    assert.equal(alias.status, 200, JSON.stringify(alias.body));
    assert.equal(alias.body.result.target.name, "Ore Locker");
    const conflict = await send({ type: "storage", actorId: CHEST, storageId: String(VEHICLE) });
    assert.equal(conflict.status, 400);
    assert.equal(await allRows(pool), baseline + 1, "only the alias give wrote a row");
  });
});

test("real HTTP: the refusals of the old Storage routes are kept (a refinery-class id, a bare inventory id of no actor)", async (t) => {
  await withServer(t, async ({ pool, call, baseline }) => {
    const confirmation = "GIVE ITEM TO STORAGE";
    const noActor = await call("POST", "/api/give", { mode: "give", target: STORAGE(95009), items: [STORAGE_GIVE], confirmation });
    assert.equal(noActor.status, 400, "95009 is an inventory id, not an actor");
    assert.match(noActor.body.error, /Storage container|not found/i);
    const wrongPhrase = await call("POST", "/api/give", { mode: "give", target: STORAGE(VEHICLE), items: [STORAGE_GIVE], confirmation: "nope" });
    assert.equal(wrongPhrase.status, 400);
    assert.equal(await allRows(pool), baseline);
  });
});
