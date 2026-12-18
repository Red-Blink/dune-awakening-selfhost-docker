// What the live backpack capacity check covers, over real HTTP and real PostgreSQL, with the real Console process.
//
// The check belongs to the two live paths that had none: the add-on's admin.items.grant and the Care Package (the Care Package
// is covered in giveCareAddonCapacity.integration.test.js). It must NOT reach the other callers of the live give: an add-on
// reward delivery and the operator unlock routes are exactly as they were, so a full backpack does not refuse them.
// The game command is a stub script that records every call, so "sent" and "never sent" are observable.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startTestConsole } from "../test-support/consoleHttp.js";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const PLAYER_ACTOR = 123;
const BACKPACK = 9001;
const ADDON = "capacity-scope-addon";
const PERMISSIONS = ["admin:grant-items", "rewards:grant"];

async function withConsole(t, run) {
  await withIsolatedDatabase(t, { namePrefix: "dune_capacity_scope", unavailableLabel: "the capacity scope route test" }, async (pool, database) => {
    await pool.query(`
      create schema dune;
      create table dune.actors(id bigint primary key, class text, owner_account_id bigint, properties jsonb, map text, partition_id bigint);
      create table dune.player_state(id bigint, player_pawn_id bigint, account_id bigint, player_controller_id bigint, online_status text, character_name text, last_login_time timestamp);
      create table dune.inventories (id bigint primary key, actor_id bigint not null, inventory_type integer not null default 0,
        max_item_count integer not null, max_item_volume real not null default 0);
      create table dune.items (id bigint generated always as identity primary key, inventory_id bigint not null references dune.inventories(id) on delete cascade,
        template_id text not null, stack_size bigint not null check (stack_size > 0), quality_level bigint not null default 0,
        position_index bigint not null check (position_index >= 0), stats jsonb not null, volume_override real);
      create table dune.accounts(id bigint primary key, funcom_id text, "user" text);
      insert into dune.accounts values (44, 'funcom-scope-test', 'abcdef0123456789abcdef0123456789');
      create table dune.building_progression (character_id bigint, learned_building_sets text[], new_buildable_pieces text[]);
      insert into dune.actors values (${PLAYER_ACTOR}, 'PlayerCharacter', 44, '{}'::jsonb, 'HaggaBasin', 31);
      insert into dune.player_state values (5, ${PLAYER_ACTOR}, 44, 55, 'Online', 'Scope Tester', now());
      insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (${BACKPACK}, ${PLAYER_ACTOR}, 0, 3);
      insert into dune.items (inventory_id, template_id, stack_size, position_index, stats)
        select ${BACKPACK}, 'ScrapMetal', 1, g, '{}'::jsonb from generate_series(0, 2) g;
    `);
    const cfg = pgConnectionConfig(database);
    const env = { DUNE_DB_HOST: cfg.host, DUNE_DB_PORT: cfg.port, DUNE_DB_NAME: database, DUNE_DB_USER: cfg.user, DUNE_DB_PASSWORD: cfg.password };
    if (cfg.connectionString) {
      const url = new URL(cfg.connectionString);
      url.pathname = "/" + database;
      env.ADMIN_DATABASE_URL = url.toString();
    }
    const root = mkdtempSync(join(tmpdir(), "dune-capacity-scope-"));
    mkdirSync(join(root, "runtime/scripts"), { recursive: true });
    mkdirSync(join(root, "console/web/dist"), { recursive: true });
    mkdirSync(join(root, `runtime/addons/installed/${ADDON}/web`), { recursive: true });
    symlinkSync(resolve(import.meta.dirname, "../../../runtime/data"), join(root, "runtime/data"));
    writeFileSync(join(root, "VERSION"), "test\n");
    writeFileSync(join(root, `runtime/addons/installed/${ADDON}/addon.json`), JSON.stringify({
      schemaVersion: 1, id: ADDON, name: "Capacity scope", version: "1.0.0", type: "ui", entry: { path: "web/index.html" }, permissions: PERMISSIONS
    }));
    writeFileSync(join(root, "runtime/addons/state.json"), JSON.stringify({ [ADDON]: { enabled: true, approvedPermissions: PERMISSIONS } }));
    writeFileSync(join(root, "runtime/scripts/dune"), `#!/bin/sh\necho "$*" >> "${root}/calls.log"\necho "grant item command published"\nexit 0\n`, { mode: 0o700 });
    const service = startTestConsole({ ...env, DUNE_DOCKER_DIR: root, ADMIN_AUTH_DISABLED: "1", ADMIN_STATIC_DIR: join(root, "console/web/dist") });
    try {
      const base = await service.ready;
      const post = async (path, body) => {
        const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        return { status: response.status, data: await response.json() };
      };
      const bridge = (body) => post(`/api/addons/installed/${ADDON}/bridge`, body);
      const sent = () => (existsSync(join(root, "calls.log")) ? readFileSync(join(root, "calls.log"), "utf8").trim().split("\n").filter(Boolean) : []);
      await run({ pool, post, bridge, sent, root });
    } finally {
      await service.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

const rowCount = async (pool) => (await pool.query("select count(*)::int as n from dune.items")).rows[0].n;

test("the add-on item grant API refuses a full backpack: nothing is sent and the same requestId can be retried", async (t) => {
  await withConsole(t, async ({ pool, bridge, sent }) => {
    const body = { action: "admin.items.grant", requestId: "scope-1", playerId: String(PLAYER_ACTOR), itemId: "Stone", quantity: 1 };
    const refused = await bridge(body);
    assert.notEqual(refused.status, 200, JSON.stringify(refused.data));
    assert.match(JSON.stringify(refused.data), /Not enough free backpack slots for Stone: it needs 1 slot and 0 are free \(3 of 3 used\)/);
    assert.deepEqual(sent(), []);
    assert.equal(await rowCount(pool), 3);
    await pool.query("update dune.inventories set max_item_count = 10");
    const retried = await bridge(body);
    assert.equal(retried.status, 200, JSON.stringify(retried.data));
    assert.equal(sent().length, 1);
  });
});

test("an add-on REWARD delivery is not refused by a full backpack: it is sent exactly as before", async (t) => {
  await withConsole(t, async ({ bridge, sent }) => {
    const queued = await bridge({ action: "rewards.deliver", requestId: "scope-reward-1", type: "item", playerId: String(PLAYER_ACTOR), itemId: "Stone", amount: 1 });
    assert.equal(queued.status, 200, JSON.stringify(queued.data));
    let status = "";
    for (let i = 0; i < 100 && status !== "delivered" && status !== "failed"; i++) {
      await delay(50);
      status = (await bridge({ action: "rewards.status", requestId: "scope-reward-1" })).data?.result?.status || "";
    }
    assert.equal(status, "delivered", "a reward is delivered, not recorded failed, when the backpack is full");
    assert.equal(sent().length, 1);
  });
});

test("the operator building unlock route is not refused by a full backpack: the unlock item is sent exactly as before", async (t) => {
  await withConsole(t, async ({ post, sent }) => {
    const unlocked = await post(`/api/players/${PLAYER_ACTOR}/building-unlocks/grant`, { confirmation: "GRANT BUILDING UNLOCK", itemId: "HarkonnenSet" });
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.data));
    assert.equal(unlocked.data.ok, true);
    assert.equal(sent().length, 1);
  });
});
