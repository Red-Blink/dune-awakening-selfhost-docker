// The catalog is loaded by server.js itself, so only the real server can show
// that the Journey route receives it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const API_ROOT = resolve(import.meta.dirname, "..");
const PLAYER = 71001;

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
    mkdirSync(join(root, "runtime"), { recursive: true });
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
    } finally {
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(force);
      rmSync(root, { recursive: true, force: true });
    }
  });
});
