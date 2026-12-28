import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startArrivalMonitor } from "../src/services/arrivalMonitor.js";
import { arrivalInspection } from "../src/services/arrivalSnapshots.js";
import { activityTransfersView, observeActivityTransfers } from "../src/services/serverActivity.js";
import { pgConnectionConfig, pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const schema = `
  create schema dune;
  create function dune.decrypt_user_data(bytea) returns text language sql as $$select convert_from($1,'UTF8')$$;
  create table dune.encrypted_player_state(id bigint primary key, account_id bigint,
    character_state text, encrypted_character_name bytea, transfer_count integer,
    player_pawn_id bigint, player_controller_id bigint);
  create view dune.player_state as select id, account_id, character_state,
    dune.decrypt_user_data(encrypted_character_name) as character_name, transfer_count,
    player_pawn_id, player_controller_id from dune.encrypted_player_state where character_state='Active';
  create table dune.inventories(id bigint primary key, actor_id bigint, inventory_type integer);
  create table dune.items(id bigint primary key, inventory_id bigint, template_id text, stack_size bigint, stats jsonb);
  insert into dune.encrypted_player_state values (11,1,'Active','Earlier',2,7,8)`;

async function recorded(db) {
  return (await db.query(`select id::text, character_id::text, detected_at, captured_at, retry_at, profile
    from dune.console_activity_arrival order by id`)).rows;
}

async function waitForCapture(db) {
  for (let i = 0; i < 150; i++) {
    const [row] = await recorded(db);
    if (row?.profile) return row;
    await delay(20);
  }
  assert.fail("No arrival captured within the test timeout");
}

test("native notification captures committed imports with their items and skips rollbacks, even without a page open", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "arrival_notify" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    await db.query(schema);
    await db.query(`create type dune.import_state as enum ('Pending','Complete');
      create table dune.character_transfer_imports (id integer primary key, transfer_state dune.import_state)`);
    const { rows: [{ database }] } = await db.query("select current_database() as database");
    const errors = [];
    const monitor = startArrivalMonitor(() => db, {
      connection: () => pgConnectionConfig(database), pollMs: 60_000, onError: (e) => errors.push(e.code)
    });
    try {
      await monitor.ready;
      assert.deepEqual(await recorded(db), []);
      await assert.rejects(db.transaction(async (tx) => {
        await tx.query("update dune.encrypted_player_state set transfer_count=3 where id=11");
        await tx.query("insert into dune.character_transfer_imports values (1,'Complete')");
        throw new Error("cancelled");
      }), /cancelled/);
      await db.query("insert into dune.character_transfer_imports values (2,'Pending')");
      const beforeCommit = await db.transaction(async (tx) => {
        await tx.query(`insert into dune.encrypted_player_state values (9007199254740993,2,'Active','Visitor',3,9,10);
          update dune.encrypted_player_state set transfer_count=4 where id=9007199254740993`);
        assert.deepEqual(await recorded(db), []);
        await tx.query(`insert into dune.inventories values (21,9,0);
          insert into dune.items values (22,21,'SolarisCoin',1234,null);
          update dune.character_transfer_imports set transfer_state='Complete' where id=2`);
        return (await tx.query("select clock_timestamp() as mark")).rows[0].mark;
      });
      const row = await waitForCapture(db);
      assert.ok(row.detected_at >= beforeCommit);
      t.diagnostic(`Simulated import end to profile read: ${row.captured_at - beforeCommit} ms`);
      assert.equal(row.character_id, "9007199254740993");
      assert.equal(row.profile.coins, "1234");
      assert.ok(row.captured_at >= row.detected_at);
      assert.equal(row.retry_at, null);
      await db.query("update dune.items set stack_size=23");
      await Promise.all([observeActivityTransfers(db), observeActivityTransfers(db)]);
      assert.deepEqual(await recorded(db), [row]);
      const first = await arrivalInspection(db, row.id);
      assert.equal(first.count, 4);
      assert.equal(first.current.coins, "23");
      assert.deepEqual(first.arrival, row.profile);
      assert.equal("character_id" in first, false);
      assert.equal(first.previous_id, null);
      const { gameCounts } = await activityTransfersView(db, null);
      assert.equal(gameCounts[0].arrival_id, row.id);
      assert.equal(gameCounts[0].arrival_status, "captured");
      assert.equal(gameCounts[1].arrival_id, undefined);
      assert.deepEqual(errors, []);
    } finally {
      await monitor.stop();
    }
  });
});

test("unattended polling covers servers without the native completion table", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "arrival_polling" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    await db.query(schema);
    const errors = [];
    const monitor = startArrivalMonitor(() => db, {
      connection: () => { throw new Error("unexpected listener"); },
      pollMs: 100, onError: (e) => errors.push(e.code)
    });
    try {
      await monitor.ready;
      await db.query("update dune.encrypted_player_state set transfer_count=3");
      assert.equal((await waitForCapture(db)).profile.name, "Earlier");
      assert.deepEqual(errors, []);
    } finally {
      await monitor.stop();
    }
  });
});

test("observation recovers missed signals, keeps separate arrivals and never switches characters on deletion", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "arrival_history" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    await db.query(schema);
    assert.equal(await arrivalInspection(db, "1"), null);
    await db.query(`create table dune.console_activity_game_transfer
      (character_id bigint primary key, transfer_count integer, detected_at timestamptz);
      insert into dune.console_activity_game_transfer values (11,2,now()-interval '1 day')`);
    await observeActivityTransfers(db);
    assert.deepEqual(await recorded(db), []);
    await db.query("update dune.encrypted_player_state set transfer_count=3");
    await Promise.all([observeActivityTransfers(db), observeActivityTransfers(db)]);
    const [first] = await recorded(db);
    assert.equal(first.profile.name, "Earlier");
    await db.query("update dune.encrypted_player_state set transfer_count=5");
    await observeActivityTransfers(db);
    const rows = await recorded(db);
    assert.equal(rows.length, 2, "a jump in count does not invent intermediate arrivals");
    assert.equal((await arrivalInspection(db, first.id)).next_id, rows[1].id);
    await db.query(`update dune.encrypted_player_state set character_state='Deleted';
      insert into dune.encrypted_player_state values (12,1,'Active','Replacement',0,11,12)`);
    const second = await arrivalInspection(db, rows[1].id);
    assert.equal(second.previous_id, first.id);
    assert.equal(second.current, null);
    assert.equal(second.arrival.name, "Earlier");
    await db.query("update dune.encrypted_player_state set transfer_count=6 where id=11");
    const { gameCounts: [latest] } = await activityTransfersView(db, null);
    assert.equal(latest.arrival_id, undefined);
    assert.equal(latest.previous_arrival_id, rows[1].id);
    assert.equal(latest.arrival_status, "pending");
    await db.query("update dune.console_activity_arrival set detected_at=now()-interval '91 days' where id=$1", [first.id]);
    assert.equal(await arrivalInspection(db, first.id), null);
    assert.equal((await arrivalInspection(db, rows[1].id)).previous_id, null);
    await observeActivityTransfers(db);
    assert.deepEqual((await recorded(db)).filter((row) => row.profile), [rows[1]]);
  });
});

test("incomplete characters retry briefly and never substitute a late profile", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "arrival_retry" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    await db.query(schema);
    await observeActivityTransfers(db);
    await db.query(`insert into dune.encrypted_player_state values
      (12,2,'Active','Slow',1,null,10), (13,3,'Active','Late',1,null,11)`);
    await observeActivityTransfers(db);
    assert.ok((await recorded(db)).every((row) => row.retry_at && !row.profile));
    await db.query(`update dune.console_activity_arrival set retry_at=now(),
      detected_at=case when character_id=13 then now()-interval '1 minute' else detected_at end;
      update dune.encrypted_player_state set player_pawn_id=id where id in (12,13)`);
    await observeActivityTransfers(db);
    const rows = await recorded(db);
    assert.equal(rows.find((row) => row.character_id === "12").profile.name, "Slow");
    const expired = rows.find((row) => row.character_id === "13");
    assert.equal(expired.profile, null);
    assert.equal(expired.retry_at, null);
    assert.equal(await arrivalInspection(db, expired.id), null);
    assert.equal((await activityTransfersView(db, null)).gameCounts.find((row) => row.name === "Late").arrival_status, "unavailable");
  });
});
