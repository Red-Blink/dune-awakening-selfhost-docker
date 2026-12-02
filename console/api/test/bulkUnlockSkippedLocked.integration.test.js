// Real HTTP: the three bulk unlock routes (research-items/unlock-all, crafting-recipes/unlock-all and
// building-unlocks/grant-all) leave out an entry the game keeps locked and name it under one field,
// `skippedLocked`, as a list of { key, name }. The routes run against a real PostgreSQL database through the real
// server, so this shows the whole path from the request to the list in the response, not only the database function.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildingUnlockStatus, listBuildingUnlockItems } from "../src/adminCatalog.js";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(API_ROOT, "../..");

const SCHEMA = `
  create schema dune;
  create table dune.accounts (id bigint primary key, funcom_id text, "user" text);
  create table dune.actors (
    id bigint primary key,
    class text not null,
    map text,
    partition_id bigint,
    owner_account_id bigint,
    properties jsonb not null default '{}'::jsonb
  );
  create table dune.player_state (
    id bigint primary key,
    character_name text,
    player_pawn_id bigint not null,
    account_id bigint,
    player_controller_id bigint not null,
    online_status text not null
  );
  create table dune.building_progression (
    character_id bigint primary key,
    learned_building_sets text[] not null default '{}',
    new_buildable_pieces text[] not null default '{}'
  );
`;

const ACTOR = 501;
const entry = (key, state) => ({ ItemKey: key, bIsNewEntry: false, UnlockedState: state });

async function addCharacter(pool, research, { learned = [] } = {}) {
  const properties = {
    TechKnowledgePlayerComponent: { m_TechKnowledgePoints: 5, m_TechKnowledge: { m_TechKnowledgeData: research } },
    CraftingRecipesLibraryActorComponent: { m_KnownItemRecipes: [] }
  };
  await pool.query("insert into dune.accounts (id, funcom_id, \"user\") values ($1, 'Tester#0001', $2)", [ACTOR + 1000, "A".repeat(16)]);
  await pool.query("insert into dune.actors (id, class, owner_account_id, properties) values ($1, '/Game/Dune/PlayerCharacter', $2, $3::jsonb)", [ACTOR, ACTOR + 1000, JSON.stringify(properties)]);
  await pool.query("insert into dune.player_state (id, character_name, player_pawn_id, account_id, player_controller_id, online_status) values ($1, 'Tester', $2, $3, $4, 'Offline')", [ACTOR + 5000, ACTOR, ACTOR + 1000, ACTOR + 2000]);
  await pool.query("insert into dune.building_progression (character_id, learned_building_sets) values ($1, $2)", [ACTOR + 5000, learned]);
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createTcpServer();
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolvePort(port)); });
    probe.on("error", reject);
  });
}

function databaseEnv(database) {
  const cfg = pgConnectionConfig(database);
  if (cfg.connectionString) {
    const url = new URL(cfg.connectionString);
    url.pathname = `/${database}`;
    return { ADMIN_DATABASE_URL: url.toString() };
  }
  return { DUNE_DB_HOST: cfg.host, DUNE_DB_PORT: String(cfg.port), DUNE_DB_NAME: database, DUNE_DB_USER: cfg.user, DUNE_DB_PASSWORD: cfg.password };
}

// The bulk research and recipe routes take a backup through the dune script first; a script that succeeds stands in for it.
function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), "dune-bulk-locked-"));
  mkdirSync(join(root, "runtime/scripts"), { recursive: true });
  mkdirSync(join(root, "console/web/dist"), { recursive: true });
  symlinkSync(resolve(REPO_ROOT, "runtime/data"), join(root, "runtime/data"));
  writeFileSync(join(root, "runtime/scripts/dune"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(root, "runtime/scripts/dune"), 0o755);
  writeFileSync(join(root, "VERSION"), "test\n");
  return root;
}

async function withRoutes(t, prefix, seed, run) {
  await withIsolatedDatabase(t, { namePrefix: prefix, unavailableLabel: "the bulk unlock HTTP integration test" }, async (pool, database) => {
    await pool.query(SCHEMA);
    await seed(pool);
    const root = makeRoot();
    const port = await getFreePort();
    const child = spawn(process.execPath, ["src/server.js"], {
      cwd: API_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, DUNE_DOCKER_DIR: root, ADMIN_AUTH_DISABLED: "1", ADMIN_BIND_HOST: "127.0.0.1", ADMIN_BIND_PORT: String(port), ADMIN_STATIC_DIR: join(root, "console/web/dist"), ...databaseEnv(database) }
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    try {
      let ready = false;
      for (let i = 0; i < 100 && !ready && child.exitCode === null; i++) {
        try { ready = (await fetch(`http://127.0.0.1:${port}/api/health`)).ok; } catch { /* not listening yet */ }
        if (!ready) await new Promise((done) => setTimeout(done, 150));
      }
      assert.equal(ready, true, output);
      const post = async (path, body) => {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const json = await response.json();
        return { status: response.status, body: json, output: () => output };
      };
      await run(post, pool);
    } finally {
      child.kill("SIGTERM");
      await new Promise((done) => { child.on("exit", done); setTimeout(() => { child.kill("SIGKILL"); done(); }, 3000).unref?.(); });
      rmSync(root, { recursive: true, force: true });
    }
  });
}

// Two grantable sets the character does not own, plus every other grantable set already owned, so the only sets left to
// deliver are the two the game keeps locked.
function lockedBuildingSets() {
  const grantable = listBuildingUnlockItems(REPO_ROOT).filter((item) => !item.experimental);
  const locked = [];
  for (const item of grantable) {
    if (locked.length === 2) break;
    const others = grantable.filter((other) => other.itemId !== item.itemId).map((other) => other.itemId);
    if (buildingUnlockStatus(item.itemId, { owned: others }) === "Available") locked.push(item);
  }
  assert.equal(locked.length, 2);
  const owned = grantable.filter((item) => !locked.includes(item)).map((item) => item.itemId);
  for (const item of locked) assert.equal(buildingUnlockStatus(item.itemId, { owned }), "Available", item.itemId);
  return { locked, owned };
}

test("real HTTP: building-unlocks/grant-all names the sets the game keeps locked under skippedLocked and delivers none of them", { timeout: 120000 }, async (t) => {
  const { locked, owned } = lockedBuildingSets();
  await withRoutes(t, "dune_bulk_grant_locked", (pool) => addCharacter(pool, locked.map((item) => entry(`BLD_${item.itemId}`, "ManuallyLocked")), { learned: owned }), async (post, pool) => {
    const response = await post(`/api/players/${ACTOR}/building-unlocks/grant-all`, { confirmation: "GRANT ALL BUILDING UNLOCKS" });
    assert.equal(response.status, 200, `${JSON.stringify(response.body)}\n${response.output()}`);
    assert.equal(response.body.ok, true);
    assert.deepEqual(response.body.skippedLocked, locked.map((item) => ({ key: item.itemId, name: item.name })));
    assert.equal(response.body.granted, 0);
    assert.equal(response.body.failed, 0);
    assert.equal("lockedSkipped" in response.body, false, "the old count field is gone");
    const named = response.body.results.filter((entryResult) => entryResult.lockedByGame);
    assert.deepEqual(named.map((entryResult) => [entryResult.itemId, entryResult.status, entryResult.ok, entryResult.skipped]), locked.map((item) => [item.itemId, "Locked", true, true]));
    const { rows } = await pool.query("select learned_building_sets from dune.building_progression where character_id = $1", [ACTOR + 5000]);
    assert.deepEqual([...rows[0].learned_building_sets].sort(), [...owned].sort(), "nothing was written to the character");
  });
});

test("real HTTP: crafting-recipes/unlock-all names the recipes the game keeps locked under skippedLocked and does not write them", { timeout: 120000 }, async (t) => {
  await withRoutes(t, "dune_bulk_recipes_locked", (pool) => addCharacter(pool, [entry("RCP_HealthPackRecipe", "ManuallyLocked")]), async (post, pool) => {
    const response = await post(`/api/players/${ACTOR}/crafting-recipes/unlock-all`, { confirmation: "UNLOCK ALL CRAFTING RECIPES" });
    assert.equal(response.status, 200, `${JSON.stringify(response.body)}\n${response.output()}`);
    const { result } = response.body;
    assert.equal(result.skippedLocked.length, 1);
    assert.equal(result.skippedLocked[0].key, "HealthPackRecipe");
    assert.equal(typeof result.skippedLocked[0].name, "string");
    assert.ok(result.skippedLocked[0].name.length > 0);
    assert.equal(result.total, result.unlocked + result.alreadyUnlocked + result.skippedLocked.length);
    const { rows } = await pool.query("select properties->'CraftingRecipesLibraryActorComponent'->'m_KnownItemRecipes' as recipes from dune.actors where id = $1", [ACTOR]);
    const names = rows[0].recipes.map((recipe) => recipe.BaseRecipeId.Name);
    assert.equal(names.includes("HealthPackRecipe"), false);
    assert.equal(names.length, result.unlocked);
  });
});

test("real HTTP: research-items/unlock-all names the entries the game keeps locked under skippedLocked, apart from the unsupported ones", { timeout: 120000 }, async (t) => {
  await withRoutes(t, "dune_bulk_research_locked", (pool) => addCharacter(pool, [entry("RCP_SandbikeHull_7_Recipe", "ManuallyLocked"), entry("RCP_HealthPackRecipe", "NotPurchased")]), async (post, pool) => {
    const response = await post(`/api/players/${ACTOR}/research-items/unlock-all`, { confirmation: "UNLOCK ALL RESEARCH" });
    assert.equal(response.status, 200, `${JSON.stringify(response.body)}\n${response.output()}`);
    const { result } = response.body;
    assert.deepEqual(result.skippedLocked.map((item) => item.key), ["RCP_SandbikeHull_7_Recipe"]);
    assert.equal(typeof result.skippedLocked[0].name, "string");
    assert.ok(result.skippedLocked[0].name.length > 0);
    assert.equal(result.skippedUnsupported.includes("RCP_SandbikeHull_7_Recipe"), false, "a locked entry is not reported as unsupported");
    assert.equal(result.total, result.unlocked + result.repaired + result.alreadyUnlocked + result.groupMarkers + result.skippedUnsupported.length + result.skippedLocked.length);
    const { rows } = await pool.query("select properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData' as items from dune.actors where id = $1", [ACTOR]);
    const states = Object.fromEntries(rows[0].items.map((item) => [item.ItemKey, item.UnlockedState]));
    assert.equal(states.RCP_SandbikeHull_7_Recipe, "ManuallyLocked");
    assert.equal(states.RCP_HealthPackRecipe, "Purchased");
  });
});
