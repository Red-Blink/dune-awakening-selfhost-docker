import test from "node:test";
import assert from "node:assert/strict";
import { listPlayers } from "../src/duneDb.js";
import { withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

test("Players keeps account FLS IDs when Funcom names disappear and finds short offline IDs", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_roster_fls" }, async (db) => {
    await db.query(`
      create schema dune;
      create table dune.actors (id bigint, owner_account_id bigint, class text, map text, partition_id int);
      create table dune.player_state (account_id bigint, player_controller_id bigint, character_name text, online_status text);
      create table dune.encrypted_accounts (id bigint primary key, "user" text, encrypted_funcom_id bytea);
      create function dune.decrypt_user_data(bytea) returns text language sql strict as
        $$ select convert_from($1, 'UTF8') $$;
      create view dune.accounts as
        select id, "user", dune.decrypt_user_data(encrypted_funcom_id) as funcom_id from dune.encrypted_accounts;
      insert into dune.encrypted_accounts values
        (1, 'ABCDEF0123456789', 'First#1234'), (2, '  00aBcDef123456  ', null),
        (3, 'bad-value', null), (4, '12345', null);
      insert into dune.actors select id + 100, id, 'PlayerCharacter', 'HaggaBasin', 1 from dune.encrypted_accounts;
      insert into dune.player_state select id, id + 200, 'Player ' || id, 'Offline' from dune.encrypted_accounts;
    `);

    const [first, short] = (await listPlayers(db)).rows;
    assert.equal(short.fls_id, "", "internal lookups keep their stricter identity requirements");
    assert.equal(first.funcom_id, "First#1234");
    await db.query("update dune.encrypted_accounts set encrypted_funcom_id = null where id = 1");
    const { rows } = await listPlayers(db, { status: "offline", includeShortFlsIds: true });
    assert.equal(rows[0].funcom_id, "");
    assert.equal(rows[0].fls_id, "ABCDEF0123456789");
    assert.equal(rows[0].action_player_id, rows[0].fls_id);
    assert.equal(rows[1].fls_id, "00aBcDef123456");
    assert.equal(rows[1].action_player_id, "2");
    assert.equal(rows[2].fls_id, "");
    assert.equal(rows[3].fls_id, "");

    const match = await listPlayers(db, { q: "00ABCDEF123456", sortColumn: "fls_id", includeShortFlsIds: true });
    assert.equal(match.totalCount, 1);
    assert.equal(match.totalPlayers, 4);
    assert.equal(match.rows[0].character_name, "Player 2");
  });
});

test("Players can read the account user without a Funcom decryption function", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_roster_no_decrypt" }, async (db) => {
    await db.query(`
      create schema dune;
      create table dune.actors (id bigint, owner_account_id bigint, class text, map text, partition_id int);
      create table dune.player_state (account_id bigint, player_controller_id bigint, character_name text);
      create table dune.accounts (id bigint, "user" text, funcom_id text);
      create table dune.encrypted_accounts (id bigint, "user" text, encrypted_funcom_id bytea);
      insert into dune.actors values (101, 1, 'PlayerCharacter', 'HaggaBasin', 1);
      insert into dune.player_state values (1, 201, 'Player');
      insert into dune.accounts values (1, '', null);
      insert into dune.encrypted_accounts values (1, 'ABCDEF12', null), (2, 'FFFFFFFFFFFFFFFF', null);
    `);
    const roster = () => listPlayers(db, { includeShortFlsIds: true });
    const { rows } = await roster();
    assert.equal(rows[0].fls_id, "ABCDEF12");
    assert.equal(rows[0].action_player_id, "1");
    await db.query("drop table dune.encrypted_accounts");
    assert.equal((await roster()).rows[0].fls_id, "");
    await db.query(`update dune.accounts set "user" = 'abcdef0123456'`);
    assert.equal((await roster()).rows[0].fls_id, "abcdef0123456");
  });
});
