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
    test "$DB_BACKUP_ORIGIN" = destructive-sql || test "$DB_BACKUP_ORIGIN" = restore-safety || exit 1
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
      async function request(path, body, method = "POST") {
        const response = await fetch(base + path, body ? {
          method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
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

test("wallet and database editor routes refuse online writes and allow offline Solari changes", async t => {
  await withConsole(t, async ({ pool, request }) => {
    const deduct = () => request("/api/players/71001/add-currency", {
      amount: -100, currencyId: 0, confirmation: "ADD CURRENCY"
    });
    const edit = () => request("/api/database/tables/dune/player_virtual_currency_balances/row", {
      rowId: JSON.stringify({ pk: { player_controller_id: 7, currency_id: 0 } }), values: { balance: 50 }
    }, "PATCH");
    const balance = async () => (await pool.query("select balance from dune.player_virtual_currency_balances")).rows[0].balance;
    for (const write of [deduct, edit]) {
      const refused = await write();
      assert.equal(refused.status, 409, refused.data.error);
      assert.equal(refused.data.code, "CURRENCY_REQUIRES_OFFLINE");
      assert.match(refused.data.error, /fully offline/);
      assert.equal(await balance(), "100");
    }
    await pool.query("update dune.player_state set online_status = 'Offline'");
    assert.equal((await deduct()).status, 200);
    assert.equal(await balance(), "0");
    assert.equal((await edit()).status, 200);
    assert.equal(await balance(), "50");
  }, PLAYER_SCHEMA + `
    create table dune.player_virtual_currency_balances (
      player_controller_id bigint, currency_id smallint, balance bigint, primary key (player_controller_id, currency_id)
    );
    insert into dune.player_virtual_currency_balances values (7, 0, 100);
    create function dune.get_solaris_id() returns smallint language sql as $$ select 0::smallint $$;
    create function dune.adjust_player_virtual_currency_balance(bigint, smallint, bigint)
      returns void language sql as $$
        update dune.player_virtual_currency_balances set balance = balance + $3 where player_controller_id = $1 and currency_id = $2;
      $$;
  `);
});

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

const BACKPACK_SCHEMA = PLAYER_SCHEMA + `
    update dune.player_state set online_status='Offline';
    create table dune.inventories(id bigint primary key, actor_id bigint, inventory_type int, max_item_count int, max_item_volume real);
    insert into dune.inventories values (9001,71001,0,2,100);
    create table dune.items(id bigint generated always as identity primary key, inventory_id bigint, template_id text,
      stack_size bigint, quality_level bigint, position_index bigint, stats jsonb, volume_override real);
  `;

test("Welcome Back reviews a verified failure once and resumes the exact balance after a rollback and a race", async t => {
  await withConsole(t, async ({ root, pool, request }) => {
    const { pgTransactionalDb } = await import("../test-support/pgIntegrationDb.js");
    const { detectFailures, deliverRecovery } = await import("../src/services/welcomeBack.js");
    const db = pgTransactionalDb(pool);
    const logs = join(root, "runtime/game/survival-1/Saved/Logs");
    mkdirSync(logs, { recursive: true });
    const stamp = new Date(Date.now() - 600000).toISOString().slice(0, -1)
      .replaceAll("-", ".").replace("T", "-").replaceAll(":", ".").replace(/\.(\d{3})$/, ":$1");
    const report = `[${stamp}][203][090][0]LogDuneCharacter: Error: FReturningPlayerUtils::GrantReturnRewards() Failed to grant returning-player award packs for the character sh-000000000000AA01-test belonging to the player 000000000000AA01\n`;
    const path = "/api/players/71001/welcome-back";
    writeFileSync(join(logs, "DuneSandbox_PIDX-1.log"), report.replaceAll("AA01", "AA02"));
    await detectFailures(db, root);
    assert.equal((await request(path)).data.state, "none");
    writeFileSync(join(logs, "DuneSandbox_PIDX-1.log"), report);
    await detectFailures(db, root);
    const { data } = await request(path);
    assert.equal(data.state, "review");
    assert.equal(data.options.length, 6);
    const body = { id: data.id, tier: 1, confirmation: "RECOVER WELCOME BACK", emptyConfirmed: true };
    assert.ok((await request(path, { ...body, emptyConfirmed: false })).status >= 400);
    assert.ok((await request("/api/players/71002/welcome-back", body)).status >= 400);
    assert.equal((await request(path, body)).status, 200);
    assert.ok((await request(path, body)).status >= 400);
    await pool.query("update dune.encrypted_player_state set online_status='LoggingOut'");
    assert.equal((await deliverRecovery(db, data.id)).state, "approved");
    await pool.query("update dune.encrypted_player_state set online_status='Offline'");
    await db.transaction(async owner => {
      await owner.query("select id from console_welcome_back.recoveries where id=$1 for update", [data.id]);
      assert.equal((await deliverRecovery(db, data.id)).state, "none");
    });
    assert.equal((await pool.query("select * from dune.items")).rowCount, 0);
    await pool.query("alter table dune.items add constraint fail_second check (position_index < 1)");
    await assert.rejects(deliverRecovery(db, data.id));
    assert.equal((await pool.query("select * from dune.items")).rowCount, 0);
    await pool.query("alter table dune.items drop constraint fail_second");
    await Promise.all([deliverRecovery(db, data.id), deliverRecovery(db, data.id)]);
    const partial = (await request(path)).data;
    assert.equal(partial.state, "partial");
    assert.equal((await pool.query("select * from dune.items")).rowCount, 2);
    await pool.query("delete from dune.items");
    await pool.query("update dune.inventories set max_item_count=80, max_item_volume=2500");
    await Promise.all([deliverRecovery(db, data.id), deliverRecovery(db, data.id)]);
    const final = (await request(path)).data;
    assert.equal(final.state, "complete");
    assert.equal(final.remaining, 0);
    assert.equal(Number((await pool.query("select sum(stack_size) as n from dune.items")).rows[0].n), partial.remaining);
    assert.equal((await pool.query("select * from dune.player_state where last_returning_player_event_time is null and last_returning_player_awarded_time is not null")).rowCount, 1);
  }, BACKPACK_SCHEMA + `
    alter table dune.player_state rename to encrypted_player_state;
    alter table dune.encrypted_player_state add column character_state text default 'Active',
      add column last_returning_player_event_time timestamptz default now() - interval '1 hour',
      add column last_returning_player_awarded_time timestamptz;
    create view dune.player_state as select * from dune.encrypted_player_state;
    alter table dune.actors add column properties jsonb default '{}';
    create table dune.farm_state(alive boolean, ready boolean, revision integer);
    insert into dune.farm_state values (true,true,2207598);
    update dune.inventories set max_item_volume=2500;
  `);
});

test("December cosmetic grants use real backpack tokens, skip duplicates and respect the installed build", async t => {
  await withConsole(t, async ({ pool, generated, request }) => {
    const path = "/api/players/71001/customizations";
    const grant = (selection) => request(path + "/grant", { confirmation: "GRANT CUSTOMIZATIONS", ...selection });
    const groupId = "december-2026";
    const itemId = "MTX_Manta_Swatch";
    const inventory = async () => (await pool.query("select template_id from dune.items where inventory_id=9001")).rows.map(row => row.template_id).sort();
    const tags = join(generated, "image-tags.env");
    mkdirSync(generated, { recursive: true });
    writeFileSync(tags, "DUNE_WORLD_IMAGE_TAG=2201293-0-shipping");
    assert.equal((await grant({ itemId })).status, 400);
    assert.equal((await grant({ groupId })).status, 400);
    writeFileSync(tags, "DUNE_WORLD_IMAGE_TAG=2205802-0-shipping");
    assert.equal((await grant({ itemId: "NotACosmetic", groupId })).status, 400);
    assert.deepEqual(await inventory(), []);
    const december = async () => (await request(path)).data.rows.filter(row => row.groupId === groupId);
    const items = await december();
    assert.equal(items.length, 38);
    assert.ok(items.every(row => row.status === "Available" && !row.readOnly));
    const single = await grant({ itemId });
    assert.equal(single.status, 200, JSON.stringify(single.data));
    assert.equal(single.data.delivered, 1);
    assert.equal(single.data.ownershipVerified, false);
    assert.deepEqual(await inventory(), [itemId]);
    assert.equal((await grant({ itemId })).data.skipped, 1);
    const group = await grant({ groupId });
    assert.equal(group.status, 200, JSON.stringify(group.data));
    assert.equal(group.data.delivered, 37);
    assert.equal(group.data.skipped, 1);
    assert.ok((await december()).every(row => row.status === "Pending"));
    assert.equal((await grant({ groupId })).data.skipped, 38);
    assert.deepEqual(await inventory(), items.map(item => item.itemId).sort());

    await pool.query("delete from dune.items where inventory_id=9001");
    const all = await grant({ groupId: "all" });
    assert.equal(all.status, 200, JSON.stringify(all.data.results?.filter(row => !row.ok).slice(0, 2)));
    assert.equal(all.data.delivered, 104);
    assert.equal(all.data.unlocked, 4);
    assert.equal(all.data.results.filter(row => row.groupId === groupId).length, 38);
    assert.equal(new Set(await inventory()).size, 104);
  }, BACKPACK_SCHEMA + `
    alter table dune.actors add column properties jsonb default '{"CustomizationLibraryActorComponent":{"m_UnlockedCustomizationSerializableList":{"m_UnlockedCustomizationIds":[]}}}';
    update dune.inventories set max_item_count=120;
  `);
});

test("offline Give validates the combined backpack demand before writing any row", async t => {
  await withConsole(t, async ({ pool, request }) => {
    const give = quantities => request("/api/players/71001/give-items", {
      items: quantities.map(quantity => ({ itemId: "ScrapMetal", quantity, quality: 4 }))
    });
    for (const [slots, volume, reason] of [[1, 0, /slot/i], [4, 0.25, /volume/i]]) {
      await pool.query("update dune.inventories set max_item_count=$1, max_item_volume=$2", [slots, volume]);
      const refused = await give([1, 1]);
      assert.equal(refused.status, 400);
      assert.match(refused.data.error, reason);
      assert.deepEqual((await pool.query("select * from dune.items")).rows, []);
    }
    await pool.query("update dune.inventories set max_item_volume=0.30");
    const result = await give([1, 1]);
    assert.equal(result.status, 200);
    assert.equal(result.data.results[0].gradeIgnored, 4);
    assert.deepEqual((await pool.query("select quality_level::int as grade from dune.items")).rows, [{ grade: 0 }, { grade: 0 }]);
  }, BACKPACK_SCHEMA);
});

test("repeat a 1000 granite grant after unloading the backpack, with no partial overflow", async t => {
  await withConsole(t, async ({ pool, request }) => {
    const rows = (await request("/api/admin/items/catalog?limit=10000")).data.rows;
    for (const [id, flag] of [["Stone", false], ["ScrapMetal", false], ["UniqueSword_05", true], ["T6_Augment_Melee4", true], ["ChoamHeavyLasgunSchematic", true]]) {
      assert.equal(rows.find(row => row.id === id || row.itemId === id)?.takesGrade, flag, id);
    }
    const give = () => request("/api/players/71001/give-items", { items: [{ itemId: "Stone", quantity: 1000, quality: 0 }] });
    const contents = async () => (await pool.query("select stack_size::int as qty, quality_level::int as grade from dune.items where template_id='Stone'")).rows;
    for (let i = 0; i < 5; i++) {
      assert.equal((await give()).status, 200);
      if (i === 0) assert.equal((await give()).status, 400);
      assert.deepEqual(await contents(), [{ qty: 500, grade: 0 }, { qty: 500, grade: 0 }]);
      await pool.query("delete from dune.items where inventory_id=9001");
    }
  }, BACKPACK_SCHEMA);
});

const REPAIR_PATH = "/api/players/71001/repair-items";
const SECOND_PATH = "/api/players/82/repair-items";
const OLD = { FItemStackAndDurabilityStats: [[], { CurrentDurability: 100, MaxDurability: 100, DecayedMaxDurability: 100, Extra: 7 }], FCustomizationStats: [[], { colour: "sand" }] };
const REPAIR_SCHEMA = BACKPACK_SCHEMA + `
  insert into dune.actors values (82,'BP_DunePlayerCharacter_C',83,'Hagga',1),(84,'BP_DunePlayerCharacter_C',85,'Hagga',1),(86,'Chest',87,'Hagga',1);
  insert into dune.player_state values (6,82,83,8,'Offline','Second'),(7,84,85,9,'Online','Busy');
  insert into dune.inventories values (2,82,30,40,100),(3,84,0,40,100),(4,86,0,40,100),(5,82,14,40,100);
  insert into dune.items(inventory_id,template_id,quality_level,stats,stack_size,position_index) values
    (9001,'CopperBar',3,'${JSON.stringify(OLD)}',5,4),
    (9001,'scrapmetal',1,'{"FItemStackAndDurabilityStats":[[],{"DecayedMaxDurability":0}]}',3,6),
    (2,'Combat_Light_Unique_MovingDmgReduction_Boots_06_Schematic',4,'${JSON.stringify(OLD)}',1,2),
    (3,'CopperBar',3,'${JSON.stringify(OLD)}',2,4),
    (4,'CopperBar',3,'${JSON.stringify(OLD)}',2,4),
    (5,'CopperBar',3,'${JSON.stringify(OLD)}',2,4),
    (9001,'Literjon_T6',0,'{"FItemStackAndDurabilityStats":[[],{"CurrentDurability":88.669998}]}',1,3),
    (9001,'AtreLMG1',4,'{"FItemStackAndDurabilityStats":[[],{"MaxDurability":200,"CurrentDurability":31}]}',1,7),
    (9001,'CustomMod_01',2,'${JSON.stringify(OLD)}',2,8),
    (9001,'T6_Augment_Melee4',3,'{"FItemStackAndDurabilityStats":[[],{"MaxDurability":-1.17}]}',1,9);
`;
const repairBody = (preview) => ({ confirmation: "REPAIR ITEMS", previewId: preview.previewId });
const allItems = async pool => (await pool.query("select * from dune.items order by id")).rows;

test("inventory repair binds preview and repair to one offline character", async t => {
  await withConsole(t, async ({ request, root, pool }) => {
    const before = await allItems(pool);
    const { status, data } = await request(REPAIR_PATH);
    assert.equal(status, 200);
    assert.deepEqual([data.stacks, data.grades, data.durability], [2, 2, 1]);
    assert.equal(data.items.length, 2);
    const other = (await request(SECOND_PATH)).data;
    assert.deepEqual([other.stacks, other.grades, other.durability], [1, 0, 1]);
    assert.equal((await request(SECOND_PATH, repairBody(data))).status, 400);
    assert.equal((await request(REPAIR_PATH, repairBody(other))).status, 400);
    assert.ok((await request("/api/players/84/repair-items")).status >= 400);
    assert.ok((await request("/api/players/86/repair-items")).status >= 400);
    assert.ok((await request("/api/players/inventory-repair", { confirmation: "REPAIR PLAYER INVENTORIES", previewId: data.previewId })).status >= 400);
    assert.deepEqual(await allItems(pool), before);
    assert.equal((await request(REPAIR_PATH, { previewId: data.previewId })).status, 400);
    assert.equal((await request(REPAIR_PATH, { ...repairBody(data), previewId: "stale" })).status, 400);
    assert.ok(!existsSync(join(root,"backups")));
    const result = await request(REPAIR_PATH, repairBody(data));
    assert.equal(result.status, 200);
    assert.equal(result.data.backupCreated, true);
    assert.equal(result.data.result.stacks, 2);
    before[0].quality_level = "0";
    before[1].quality_level = "0";
    before[0].stats.FItemStackAndDurabilityStats[1] = { Extra: 7 };
    assert.deepEqual(await allItems(pool), before);
    const clean = (await request(REPAIR_PATH)).data;
    assert.equal(clean.stacks, 0);
    assert.deepEqual((await request(SECOND_PATH)).data, other);
    assert.equal((await request(REPAIR_PATH, repairBody(clean))).data.backupCreated, false);
    assert.equal(readFileSync(join(root,"backups"), "utf8").trim(), "backup");
    const second = await request(SECOND_PATH, repairBody(other));
    assert.equal(second.status, 200);
    before[2].stats.FItemStackAndDurabilityStats[1] = { Extra: 7 };
    assert.deepEqual(await allItems(pool), before);
    assert.equal((await request(SECOND_PATH)).data.stacks, 0);
  }, REPAIR_SCHEMA);
});

test("inventory repair refuses failed backups, stale plans and login during backup, and rolls back failed writes", async t => {
  await withConsole(t, async ({ request, root, pool }) => {
    const before = await allItems(pool);
    const body = repairBody((await request(REPAIR_PATH)).data);
    writeFileSync(join(root, "fail-backup"), "");
    assert.equal((await request(REPAIR_PATH, body)).status, 400);
    rmSync(join(root, "fail-backup"));
    assert.deepEqual(await allItems(pool),before);
    writeFileSync(join(root,"hold-backup"),"");
    const pending = request(REPAIR_PATH, body);
    for(let n=0;n<100&&!existsSync(join(root,"backup-started"));n++) await delay(25);
    assert.ok(existsSync(join(root,"backup-started")));
    assert.equal((await request(REPAIR_PATH,body)).status,400);
    await pool.query("update dune.player_state set online_status='Online' where id=5");
    rmSync(join(root,"hold-backup"));
    assert.equal((await pending).status,400);
    assert.equal((await request(REPAIR_PATH,body)).status,400);
    assert.deepEqual(await allItems(pool),before);
    await pool.query("update dune.player_state set online_status='Offline' where id=5; alter table dune.items add constraint fail_grade check (id<>2 or quality_level>0) not valid");
    assert.equal((await request(REPAIR_PATH,body)).status,400);
    assert.deepEqual(await allItems(pool),before);
  }, REPAIR_SCHEMA);
});
