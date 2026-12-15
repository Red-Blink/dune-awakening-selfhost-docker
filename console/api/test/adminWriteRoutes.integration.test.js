import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startTestConsole } from "../test-support/consoleHttp.js";
import { pgConnectionConfig, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

async function withConsole(t, run, schema = "") {
  await withIsolatedDatabase(t, { namePrefix: "dune_admin_write", unavailableLabel: "admin write routes" }, async (pool, database) => {
    if (schema) await pool.query(schema);
    const cfg = pgConnectionConfig(database);
    const env = { DUNE_DB_HOST: cfg.host, DUNE_DB_PORT: cfg.port, DUNE_DB_NAME: database,
      DUNE_DB_USER: cfg.user, DUNE_DB_PASSWORD: cfg.password };
    if (cfg.connectionString) {
      const url = new URL(cfg.connectionString);
      url.pathname = "/" + database;
      env.ADMIN_DATABASE_URL = url.toString();
    }
    const root = mkdtempSync(join(tmpdir(), "dune-admin-write-"));
    const generated = join(root, "runtime/generated");
    mkdirSync(join(root, "runtime/scripts"), { recursive: true });
    mkdirSync(join(root, "console/web/dist"), { recursive: true });
    symlinkSync(resolve(import.meta.dirname, "../../../runtime/data"), join(root, "runtime/data"));
    writeFileSync(join(root, "VERSION"), "test\n");
    writeFileSync(join(root, "runtime/scripts/dune"), `#!/bin/sh
case "$*" in
  "db backup")
    test "$DB_BACKUP_ORIGIN" = destructive-sql || exit 1
    echo backup >> backups
    test ! -f fail-backup || exit 1
    if test -f hold-backup; then
      touch backup-started
      for i in $(seq 1 100); do
        test -f hold-backup || exit 0
        sleep 0.05
      done
      exit 1
    fi
    ;;
  "admin award-xp "*) echo "$3" >> recipients ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
    const service = startTestConsole({ ...env, DUNE_DOCKER_DIR: root, ADMIN_AUTH_DISABLED: "1",
      ADMIN_STATIC_DIR: join(root, "console/web/dist") });
    try {
      const base = await service.ready;
      async function request(path, body) {
        const response = await fetch(base + path, body ? {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
        } : {});
        return { status: response.status, data: await response.json() };
      }
      await run({ pool, root, generated, request });
    } finally {
      await service.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("an identical SQL write is refused even while the first backup is in progress", async t => {
  await withConsole(t, async ({ root, request, pool }) => {
    await pool.query("create table test_events (n int)");
    const submit = () => request("/api/database/query", { query: "insert into test_events values (1)" });
    writeFileSync(join(root, "hold-backup"), "");
    const first = submit();
    try {
      for (let i = 0; i < 150 && !existsSync(join(root, "backup-started")); i++) await delay(20);
      assert.ok(existsSync(join(root, "backup-started")));
      assert.equal((await submit()).status, 409);
      assert.equal(readFileSync(join(root, "backups"), "utf8"), "backup\n");
      assert.equal((await pool.query("select * from test_events")).rowCount, 0);
    } finally {
      rmSync(join(root, "hold-backup"));
      await first;
    }
    assert.equal((await first).status, 200);
    assert.equal((await pool.query("select * from test_events")).rowCount, 1);
  });
});

test("SQL writes exclude overlapping writes, allow reads, and release on success and failure", async t => {
  await withConsole(t, async ({ pool, root, generated, request }) => {
    await pool.query("create table test_counter (n integer); insert into test_counter values (0); create table other_write (n integer)");
    const sql = query => request("/api/database/query", { query });
    const update = "update test_counter set n = n + 1";
    const countBackups = () => readFileSync(join(root, "backups"), "utf8").trim().split("\n").length;
    const lock = await pool.connect();
    let first;
    try {
      await lock.query("begin");
      await lock.query("lock table test_counter in share mode");
      first = sql(update);
      // Wait for actual SQL execution, past the pre-write backup.
      for (let i = 0; i < 150; i++) {
        const waiter = await pool.query("select 1 from pg_locks where relation = 'test_counter'::regclass and not granted");
        if (waiter.rowCount) break;
        if (i === 149) assert.fail("the first write never reached PostgreSQL");
        await delay(20);
      }
      assert.equal((await sql("select n from test_counter")).status, 200);
      const second = await sql("insert into other_write values (100)");
      assert.equal(second.status, 409);
      assert.match(second.data.error, /another write.*running/i);
      assert.equal(countBackups(), 1);
      assert.equal((await pool.query("select n from other_write")).rowCount, 0);
      assert.match(readFileSync(join(generated, "web-admin-audit.jsonl"), "utf8"), /write_in_progress/);
    } finally {
      await lock.query("rollback");
      lock.release();
      await first;
    }
    assert.equal((await first).status, 200);
    assert.equal((await pool.query("select n from test_counter")).rows[0].n, 1);
    assert.equal((await sql(update)).status, 200);
    assert.ok((await sql("update test_counter set n = 1 / 0")).status >= 400);
    assert.equal((await sql(update)).status, 200);
    writeFileSync(join(root, "fail-backup"), "");
    assert.ok((await sql(update)).status >= 400);
    rmSync(join(root, "fail-backup"));
    assert.equal((await sql(update)).status, 200);
    assert.deepEqual((await pool.query("select n from test_counter")).rows, [{ n: 4 }]);
  });
});

const PLAYER_SCHEMA = `
  create schema dune;
  create table dune.actors(id bigint primary key, class text, owner_account_id bigint, map text, partition_id int);
  create table dune.accounts(id bigint primary key, "user" text, funcom_id text);
  create table dune.player_state(id bigint, player_pawn_id bigint, account_id bigint, player_controller_id bigint,
    online_status text, character_name text);
  insert into dune.actors values (71001, 'BP_DunePlayerCharacter_C', 71002, 'HaggaBasin', 1);
  insert into dune.accounts values (71002, '000000000000AA01', 'Example#123');
  insert into dune.player_state values (5, 71001, 71002, 7, 'Online', 'Example');
`;

test("manual Care Package resolves the player before a claim, delivery or history entry", async t => {
  await withConsole(t, async ({ root, generated, request }) => {
    const saved = await request("/api/care-package/config", {
      confirmation: "SAVE CARE PACKAGE", enabled: true, activeKitId: "starter", autoGrantKitId: "starter",
      kits: [{ id: "starter", name: "Starter", xp: 10, items: [] }],
      autoGrantRules: [{ id: "first-online", enabled: true, kitId: "starter", grantWhen: "first_online" }]
    });
    assert.equal(saved.status, 200);
    const grant = id => request("/api/care-package/grant/" + encodeURIComponent(id), {
      confirmation: "GRANT CARE PACKAGE", actorId: 77, accountId: 88, fls_id: "other",
      characterName: "Wrong", recipientFuncomId: "Wrong#1", online_status: "Offline"
    });
    const claims = join(generated, "care-package-first-online-claims.json");
    const readClaims = () => existsSync(claims) ? readFileSync(claims, "utf8") : "";
    const before = readClaims();
    for (const id of ["-x", ".name", "/name", "*", "a".repeat(129)]) {
      assert.equal((await grant(id)).status, 400, id);
    }
    assert.equal((await grant("Unknown#123")).status, 404);
    assert.equal((await request("/api/care-package/history")).data.rows.length, 0);
    assert.equal(existsSync(join(root, "recipients")), false);
    assert.equal(readClaims(), before);
    const result = await grant("eXample#123");
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(String(result.data.actor_id), "71001");
    assert.equal(String(result.data.account_id), "71002");
    assert.equal(result.data.character_name, "Example");
    assert.equal(result.data.fls_id, "000000000000AA01");
    assert.equal(result.data.funcom_id, "Example#123");
    assert.equal(result.data.online_status, "Online");
    assert.equal(readFileSync(join(root, "recipients"), "utf8").trim(), result.data.action_player_id);
  }, PLAYER_SCHEMA);
});

test("conflicting body IDs cannot redirect an item from the roster player's backpack", async t => {
  await withConsole(t, async ({ pool, request }) => {
    const saved = await request("/api/care-package/config", {
      confirmation: "SAVE CARE PACKAGE", activeKitId: "gear",
      kits: [{ id: "gear", name: "Gear", items: [{ itemId: "T6_Augment_Acuracy1", quantity: 1 }] }]
    });
    assert.equal(saved.status, 200);
    const grant = id => request("/api/care-package/grant/" + encodeURIComponent(id), {
      confirmation: "GRANT CARE PACKAGE", actorId: 77, actor_id: 77, accountId: 78
    });
    assert.equal((await grant("MissingPlayer")).status, 404);
    for (const id of ["71001", "71002", "000000000000aa01", "example#123"]) {
      const result = await grant(id);
      assert.equal(result.status, 200, JSON.stringify(result.data));
      assert.equal(String(result.data.actor_id), "71001");
    }
    const items = await pool.query("select inventory_id::int, sum(stack_size)::int as quantity from dune.items group by inventory_id");
    assert.deepEqual(items.rows, [{ inventory_id: 9001, quantity: 4 }]);
    await pool.query("update dune.accounts set funcom_id='Example#123' where id=78");
    assert.equal((await grant("example#123")).status, 409);
    assert.equal((await request("/api/care-package/history")).data.rows.length, 4);
  }, PLAYER_SCHEMA + `
    insert into dune.actors values (77, 'BP_DunePlayerCharacter_C', 78, 'HaggaBasin', 1);
    insert into dune.accounts values (78, '000000000000AA02', 'Other#123');
    insert into dune.player_state values (6, 77, 78, 8, 'Online', 'Other');
    create table dune.inventories (id bigint primary key, actor_id bigint, inventory_type int, max_item_count int, max_item_volume real);
    insert into dune.inventories values (9001, 71001, 0, 40, 0), (9002, 77, 0, 40, 0);
    create table dune.items (id bigint generated always as identity primary key, inventory_id bigint, template_id text,
      stack_size bigint, quality_level bigint, position_index bigint, stats jsonb, volume_override real);
  `);
});
