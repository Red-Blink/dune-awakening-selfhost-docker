import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const exec = promisify(execFile);
const scripts = fileURLToPath(new URL("../../../runtime/scripts/", import.meta.url));

// The CLI's SQL is real. The fake broker simulates a write at publish time and
// records how often the command was sent. All connections target the test DB.
test("live grant verification observes only the recipient's original backpack", async t => {
  await withIsolatedDatabase(t, { namePrefix: "dune_backpack_grant" }, async (pool, database) => {
    const root = await mkdtemp(join(tmpdir(), "backpack-grant-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    for (const dir of ["bin", "runtime/scripts", "runtime/secrets", "runtime/data"]) await mkdir(join(root, dir), { recursive: true });
    await cp(join(scripts, "admin-tools.sh"), join(root, "runtime/scripts/admin-tools.sh"));
    await writeFile(join(root, "runtime/scripts/command-auth-token.sh"), "command_auth_token() { echo fixture; }\n");
    await writeFile(join(root, "runtime/secrets/funcom-token.txt"), "fixture\n");
    const components = [
      ["OrnithopterLightChassis_6", 1], ["OrnithopterLightHullFront_6", 1],
      ["OrnithopterLightEngine_6", 1], ["OrnithopterLightGenerator_6", 1],
      ["OrnithopterLightHullBack_6", 1], ["OrnithopterLightLocomotion_6", 4],
      ["OrnithopterLightBoost_6", 1], ["OrnithopterLightInventory_4", 1],
      ["FuelCanister_Large", 5], ["RepairTool5", 1]
    ];
    const catalog = ["Stone", ...components.map(([id]) => id)]
      .map(id => ({ id, name: id, category: "materials", source: "Items" }));
    await writeFile(join(root, "runtime/data/admin-items.json"), JSON.stringify(catalog));
    await writeFile(join(root, "bin/sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    await writeFile(join(root, "bin/docker"), [
      "#!/usr/bin/env bash", "set -eu",
      'if [[ "$1" == ps ]]; then echo dune-postgres; exit; fi',
      '[[ "$1" == exec ]] && shift',
      'if [[ "$1" == -i ]]; then shift; fi',
      'if [[ "$1" == dune-rmq-game && "$2" == rabbitmqctl ]]; then',
      '  if [[ "$3" == status ]]; then exit; fi',
      '  [[ "$3" == eval ]]',
      '  echo published >> publishes',
      '  psql -Xq -v ON_ERROR_STOP=1 -v publish_number="$(wc -l < publishes)" -f broker.sql >/dev/null',
      '  echo publish=ok; exit',
      'fi',
      '[[ "$1" == dune-postgres && "$2" == psql ]] && shift 2 || exit 2',
      'args=(); while (($#)); do case "$1" in -U|-d) shift 2;; *) args+=("$1"); shift;; esac; done',
      'exec psql "${args[@]}"'
    ].join("\n") + "\n", { mode: 0o700 });
    const cfg = pgConnectionConfig(database);
    const env = { ...process.env, PATH: join(root, "bin") + delimiter + process.env.PATH, DUNE_ADMIN_DRY_RUN: "0" };
    if (cfg.connectionString) env.PGDATABASE = cfg.connectionString;
    else Object.assign(env, { PGHOST: cfg.host, PGPORT: String(cfg.port), PGUSER: cfg.user, PGPASSWORD: cfg.password, PGDATABASE: database });
    await pool.query(`
      create schema dune;
      create table dune.accounts(id bigint, "user" text, funcom_id text);
      create table dune.encrypted_accounts(id bigint, "user" text, encrypted_funcom_id bytea);
      create table dune.player_state(account_id bigint, player_pawn_id bigint, online_status text, server_id text, previous_server_partition_id bigint);
      create table dune.farm_state(server_id text, map text);
      create table dune.world_partition(partition_id bigint, map text);
      create table dune.actors(id bigint, owner_account_id bigint);
      create table dune.inventories(id bigint, actor_id bigint, inventory_type int);
      create table dune.items(inventory_id bigint, template_id text, stack_size bigint);
      insert into dune.accounts values(1,'Recipient','Alias'), (2,'Neighbour','Neighbour');
      insert into dune.actors values(11,1),(12,1),(13,1),(21,2);
      insert into dune.player_state values(1,13,'Offline',null,null),(1,11,'Online',null,null),(2,21,'Online',null,null);
      insert into dune.inventories values(101,11,0),(102,11,1),(103,12,0),(104,13,0),(105,21,0);
    `);
    async function send(sql) {
      await writeFile(join(root, "broker.sql"), sql);
      await writeFile(join(root, "publishes"), "");
      const result = await exec("bash", ["runtime/scripts/admin-tools.sh", "grant-item-id", "Recipient", "Stone", "3"], { cwd: root, env });
      assert.equal(await readFile(join(root, "publishes"), "utf8"), "published\n");
      return result.stdout + result.stderr;
    }
    for (const bag of [102,103,104,105]) {
      const result = await send("insert into dune.items values (" + bag + ", 'Stone', 3)");
      assert.match(result, /inventory stack did not increase/);
      assert.doesNotMatch(result, /Verified full/);
    }
    assert.match(await send("insert into dune.items values (101,'Stone',1),(103,'Stone',2)"), /requested 3, verified 1/);
    assert.match(await send("insert into dune.items values (101,'Stone',3)"), /Verified full inventory grant: Stone x3 \(1 -> 4\)/);
    const replaced = await send("update dune.inventories set id=999 where id=101;insert into dune.items values (999,'Stone',99)");
    assert.match(replaced, /could not be verified/);
    assert.doesNotMatch(replaced, /Verified full/);
    await pool.query("create table template_delivery(step int, item text, quantity int)");
    for (const [i, [id, quantity]] of components.entries()) {
      await pool.query("insert into template_delivery values ($1,$2,$3)", [i + 1, id, quantity]);
    }
    async function sendTemplate(target) {
      await writeFile(join(root, "broker.sql"),
        "insert into dune.items select 999,item,quantity from template_delivery where step=:publish_number;");
      await writeFile(join(root, "publishes"), "");
      const args = ["runtime/scripts/admin-tools.sh", "grant-template", target, "scout-ornithopter-mk6"];
      const result = await exec("bash", args, { cwd: root, env }).catch(error => {
        if (typeof error.code === "number") return error;
        throw error;
      });
      assert.equal(await readFile(join(root, "publishes"), "utf8"), "published\n".repeat(components.length));
      return result;
    }
    const complete = await sendTemplate("Alias");
    assert.equal(complete.code ?? 0, 0, complete.stderr);
    for (const [id, quantity] of components) {
      assert.ok(complete.stdout.includes("Verified: " + id + " (0 -> " + quantity + ")."), complete.stdout);
    }
    await pool.query("insert into dune.inventories values (998,11,0)");
    const ambiguous = await sendTemplate("Recipient");
    assert.equal(ambiguous.code, 1);
    assert.match(ambiguous.stderr, /unavailable backpack counts: 10/);
    assert.doesNotMatch(ambiguous.stdout, /Verified:/);
    const broadcast = await sendTemplate("*");
    assert.equal(broadcast.code ?? 0, 0, broadcast.stderr);
    assert.match(broadcast.stdout, /Broadcast.*published/i);
    assert.doesNotMatch(broadcast.stdout, /Verified:/);
  });
});
