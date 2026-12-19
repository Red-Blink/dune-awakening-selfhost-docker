// The catalog is loaded by server.js itself, so only the real server can show
// that the Journey route receives it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pgConnectionConfig, pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { repairThirdAbilitySlot, resetJourneyNode } from "../src/duneDb.js";
import { loadJourneyTagsData } from "../src/services/journeyTags.js";

const API_ROOT = resolve(import.meta.dirname, "..");
const PLAYER = 71001;
const ALTAR = "DA_MQ_FindTheFremen.FourthTest.FourthQuestion.CompleteFourthTest";

const SCHEMA = `
  create schema dune;
  create type dune.tutorialstate as enum ('NotStarted', 'Started', 'Completed');
  create table dune.actors (id bigint primary key, class text, owner_account_id bigint);
  create table dune.player_state (
    id bigint primary key, account_id bigint, player_pawn_id bigint, player_controller_id bigint, online_status text
  );
  create table dune.journey_story_node (
    character_id bigint not null, story_node_id text not null, has_pending_reward boolean,
    complete_condition_state jsonb, reveal_condition_state jsonb, primary key (character_id, story_node_id)
  );
  create table dune.player_tags (character_id bigint not null, tag text not null, primary key (character_id, tag));
  create table dune.actor_fgl_entities (actor_id bigint, slot_name text, entity_id bigint);
  create table dune.fgl_entities (entity_id bigint primary key, components jsonb);
  insert into dune.actor_fgl_entities values (${PLAYER}, 'DuneCharacter', 20), (${PLAYER}, 'Other', 21);
  insert into dune.fgl_entities
    select n, '{"FSpiceAddictionComponent":[1,{"SystemStatus":"AddictionDisabled","SpiceVisionEnabledStatus":"Disabled","Counter":9}]}'::jsonb
    from generate_series(20,21) n;
  create table dune.tutorials (id smallint primary key, name text not null);
  create table dune.tutorial_per_player (
    player_id bigint not null, tutorial_id smallint not null, tutorial_state dune.tutorialstate not null,
    primary key (player_id, tutorial_id)
  );
  create function dune.create_or_update_tutorial_entry(bigint, smallint, dune.tutorialstate) returns void
    language sql as 'select';
  insert into dune.actors (id, class) values (${PLAYER}, 'BP_DunePlayerCharacter_C');
  insert into dune.player_state values (5, 6, ${PLAYER}, 7, 'Offline');
`;

function databaseEnv(database) {
  const cfg = pgConnectionConfig(database);
  if (cfg.connectionString) {
    const url = new URL(cfg.connectionString);
    url.pathname = `/${database}`;
    return { ADMIN_DATABASE_URL: url.toString() };
  }
  return { DUNE_DB_HOST: cfg.host, DUNE_DB_PORT: String(cfg.port), DUNE_DB_NAME: database, DUNE_DB_USER: cfg.user, DUNE_DB_PASSWORD: cfg.password };
}

test("real HTTP: the Journey route lists the bundled quest and contract catalog", { timeout: 60000 }, async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_journey_http", unavailableLabel: "the Journey catalog HTTP integration test" }, async (pool, database) => {
    await pool.query(SCHEMA);
    const root = mkdtempSync(join(tmpdir(), "dune-journey-http-"));
    mkdirSync(join(root, "runtime/scripts"), { recursive: true });
    writeFileSync(join(root, "runtime/scripts/dune"), `#!/bin/sh
test "$*" = "db backup" && test "$DB_BACKUP_ORIGIN" = restore-safety || exit 1
echo backup >> backups
`, { mode: 0o700 });
    mkdirSync(join(root, "console/web/dist"), { recursive: true });
    symlinkSync(resolve(API_ROOT, "../../runtime/data"), join(root, "runtime/data"));
    writeFileSync(join(root, "VERSION"), "test\n");
    const probe = createServer();
    await new Promise((done) => probe.listen(0, "127.0.0.1", done));
    const { port } = probe.address();
    await new Promise((done) => probe.close(done));
    const child = spawn(process.execPath, ["src/server.js"], {
      cwd: API_ROOT, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, DUNE_DOCKER_DIR: root, ADMIN_AUTH_DISABLED: "1", ADMIN_BIND_HOST: "127.0.0.1",
        ADMIN_BIND_PORT: String(port), ADMIN_STATIC_DIR: join(root, "console/web/dist"), ...databaseEnv(database) }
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
      const response = await fetch(`http://127.0.0.1:${port}/api/players/${PLAYER}/journey`);
      const body = await response.json();
      assert.equal(response.status, 200, `${JSON.stringify(body)}\n${output}`);
      const story = new Map(body.rows.story.map((row) => [row.id, row]));
      assert.equal(story.get("DA_SQ_WaterWars")?.name, "Blood and Ice");
      assert.equal(story.get("DA_SQ_WaterWars.PreludeToWaterWars")?.name, "Whispers of Thirst");
      const contract = body.rows.contract.find((row) => row.id === "DA_CT_PolarCap_Funnel_ElaraWaterWars");
      assert.equal(contract?.readOnly, false);
      const repair = (confirmation = "REPAIR THIRD ABILITY SLOT") =>
        fetch(`http://127.0.0.1:${port}/api/players/${PLAYER}/repair-third-ability-slot`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirmation })
        });
      assert.equal((await repair("wrong")).status, 400);
      assert.match((await (await repair()).json()).error, /final step/);
      await pool.query("insert into dune.journey_story_node values (5,$1,false,'true','true')", [ALTAR]);
      const state = () => pool.query("select components from dune.fgl_entities order by entity_id").then(r => r.rows);
      const expected = await state();
      expected[0].components.FSpiceAddictionComponent[1].SystemStatus = "FullyEnabled";
      const first = await (await repair()).json();
      assert.equal(first.backupCreated, true, first.error);
      assert.equal(first.result.repairCount, 1);
      assert.deepEqual(await state(), expected);
      const again = await (await repair()).json();
      assert.equal(again.result.repairCount, 0);
      assert.equal(again.backupCreated, false);
      assert.equal(readFileSync(join(root, "backups"), "utf8"), "backup\n");
      assert.deepEqual((await pool.query("select story_node_id, complete_condition_state from dune.journey_story_node")).rows,
        [{ story_node_id: ALTAR, complete_condition_state: true }]);
    } finally {
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(force);
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("trainer resets preserve existing and shared skills and count only removed flags", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_trainer", unavailableLabel: "trainer reset" }, async (pool) => {
    await pool.query(SCHEMA);
    const db = pgTransactionalDb(pool);
    const catalog = loadJourneyTagsData(resolve(API_ROOT, "../.."));
    const trainer = "DA_CT_Trainer_Trooper2_03";
    const shared = "DA_CT_Trainer_Swordmaster2_06";
    const alternate = shared + "_dummy";
    assert.deepEqual(catalog.contract_skill_grants[shared], catalog.contract_skill_grants[alternate]);
    const modules = Object.fromEntries([trainer, shared].map(id => [
      `(TagName="${catalog.contract_skill_grants[id][0]}")`, { SkillPointsSpent: 1 }
    ]));
    const components = { FLevelComponent: [1, { ModuleData: modules }] };
    await pool.query("update dune.fgl_entities set components=$1 where entity_id=20", [components]);
    const reset = async (nodeId, expectedCount) => {
      const result = await resetJourneyNode(db, PLAYER, { nodeId }, catalog);
      assert.deepEqual((await pool.query("select components from dune.fgl_entities where entity_id=20")).rows[0].components, components);
      assert.equal(result.tagsRemoved, expectedCount);
      assert.equal(result.skillsRemoved, 0);
    };
    await reset(trainer, 0);
    for (const id of [trainer, shared, alternate]) {
      await pool.query("insert into dune.player_tags values (5,$1)", [catalog.contract_tags[id][0]]);
    }
    await reset(trainer, 1);
    await reset(trainer, 0);
    await reset(shared, 1);
    assert.deepEqual((await pool.query("select tag from dune.player_tags")).rows, [{ tag: catalog.contract_tags[alternate][0] }]);
  });
});

test("third ability repair refuses an unverified character, failed backup or changed state", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_trial", unavailableLabel: "third ability repair" }, async (pool) => {
    await pool.query(SCHEMA);
    const db = pgTransactionalDb(pool);
    const repair = (backup = () => assert.fail("ineligible player must not trigger a backup")) =>
      repairThirdAbilitySlot(db, PLAYER, backup);
    await pool.query("insert into dune.journey_story_node values (5,'DA_MQ_FindTheFremen.FourthTest',false,'true','true')");
    await assert.rejects(repair(), /final step/);
    await pool.query("insert into dune.journey_story_node values (5,$1,false,'true','true')", [ALTAR]);
    const components = (await pool.query("select components from dune.fgl_entities where entity_id=20")).rows[0].components;
    for (const value of [{}, { FSpiceAddictionComponent: [1, { SystemStatus: "Unknown" }] }]) {
      await pool.query("update dune.fgl_entities set components=$1 where entity_id=20", [value]);
      await assert.rejects(repair(), /verify/);
    }
    await pool.query("update dune.fgl_entities set components=$1 where entity_id=20", [components]);
    await assert.rejects(repair(async () => { throw new Error("Backup failed"); }), /Backup failed/);
    await assert.rejects(repair(() => pool.query("update dune.player_state set online_status='LoggingOut'")), /offline/);
    await assert.rejects(repair(), /offline/);
    await pool.query("update dune.player_state set online_status='Offline'");
    await assert.rejects(repair(() => pool.query("update dune.journey_story_node set complete_condition_state='{}'")), /final step/);
    assert.deepEqual((await pool.query("select components from dune.fgl_entities where entity_id=20")).rows[0].components, components);
  });
});
