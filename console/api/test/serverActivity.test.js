import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { actionForRoute } from "../src/actions.js";
import { createApiKeyStore } from "../src/apiKeys.js";
import { scopeAllowsAction, scopeCatalog } from "../src/apiKeyScopes.js";
import { startTestConsole } from "../test-support/consoleHttp.js";
import { createCombatHistory } from "../src/services/combatHistory.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import {
  activityAccount, activityCheatFlagsView, activityEconomyView, activitySessionView, activityTransferReceipt, activityTransfersView, baseTransferCoins,
  canOpenServerActivity, captureTransferProfile, cheatFlagFilters, ensureServerActivity, observeActivitySessions, observeActivityTransfers,
  observeActivityWallets, recordActivityWalletAdjustment, recordTransferActivity, saveWalletAlert, validWalletAlert
} from "../src/services/serverActivity.js";

test("Server Activity restricts access to administrators and validates filters without losing ID precision", () => {
  assert.equal(canOpenServerActivity({ tier: "owner" }), true);
  assert.equal(canOpenServerActivity({ tier: "admin" }), true);
  assert.equal(canOpenServerActivity({ tier: "operator" }), false);
  assert.equal(canOpenServerActivity(null), false);
  assert.equal(actionForRoute("/api/server-activity", "GET"), "admin:activity:read");
  assert.equal(actionForRoute("/api/server-activity/alerts", "POST"), "admin:activity:configure");
  const adminScopes = scopeCatalog().find((entry) => entry.namespace === "admin");
  for (const action of ["admin:activity:read", "admin:activity:configure"]) {
    assert.equal(scopeAllowsAction("admin", "write", action), false);
    assert.equal(scopeAllowsAction("admin", [action], action), false);
    assert.ok(![...adminScopes.readActions, ...adminScopes.writeActions].includes(action));
  }
  assert.equal(activityAccount("9223372036854775807"), "9223372036854775807");
  assert.equal(activityAccount("9223372036854775808"), null);
  assert.equal(validWalletAlert("0"), "0");
  for (const value of [null, 23, "-5", "1.7", "1e9", "1000000000001"]) assert.equal(validWalletAlert(value), null);
  assert.equal(baseTransferCoins({ text: JSON.stringify({ entries: [
    { kind: "itm", data: { template_id: "SolarisCoin", stack_size: "9007199254740993" } },
    { kind: "itm", data: { template_id: "IronOre", stack_size: 50 } },
    { kind: "itm", data: { template_id: "SolarisCoin", stack_size: 7 } }
  ] }) }), "9007199254741000");
  assert.equal(baseTransferCoins({ text: "invalid" }), null);
});

test("Server Activity uses real PostgreSQL observations, retains transfer receipts and reports verifiable changes", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "server_activity" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    await db.query(`
      create schema dune;
      create type dune.virtualwallettype as enum ('Solaris', 'HouseCredit');
      create function dune.adjust_player_virtual_currency_balance(bigint,dune.virtualwallettype,bigint)
        returns void language sql as 'select';
      create table dune.player_state (account_id bigint, player_controller_id bigint, player_pawn_id bigint,
        character_name text, transfer_count integer, last_login_time timestamptz);
      insert into dune.player_state values (5, 10, 11, 'Chani', 2, now());
      create table dune.accounts (id bigint, "user" text);
      insert into dune.accounts values (5, 'FLS-CHANI');
      create table dune.player_virtual_currency_balances (player_controller_id bigint, currency_id dune.virtualwallettype, balance bigint);
      insert into dune.player_virtual_currency_balances values (10, 'Solaris', 1500), (10, 'HouseCredit', 25);
      create table dune.actor_fgl_entities (actor_id bigint, entity_id bigint, slot_name text);
      create table dune.fgl_entities (entity_id bigint, components jsonb);
      insert into dune.actor_fgl_entities values (11, 12, 'DuneCharacter'), (13, 14, 'DuneCharacter');
      insert into dune.fgl_entities values
        (12, '{"FLevelComponent":[null,{"TotalXPEarned":5000}]}'), (14, '{"FLevelComponent":[null,{"TotalXPEarned":200}]}');
      create table dune.console_player_playtime (account_id bigint, last_observed_at timestamptz, session_started_at timestamptz);
      insert into dune.console_player_playtime values (5, now() - interval '12 seconds', now() - interval '12 seconds');
      create table dune.console_character_transfer_ledger (kind text, transferred_at timestamptz, details jsonb, target_ref text, fls text);
      insert into dune.console_character_transfer_ledger values ('run', now(), '{"mode":"character"}', '11', 'FLS-CHANI');
      create table dune.inventories (id bigint, actor_id bigint);
      insert into dune.inventories values (30, 11);
      create table dune.items (id bigint, inventory_id bigint, template_id text, stack_size bigint, stats jsonb);
      insert into dune.items values
        (40, 30, 'SolarisCoin', 700, null),
        (41, 30, 'Gear', 1, '{"FAugmentedItemStats":[null,{"AppliedAugments":["Augment"],"AppliedAugmentQualities":[3],"AppliedAugmentRollData":[{"StatRolls":[0.25,"bad data"]}]}]}');
    `);

    await Promise.all([ensureServerActivity(db), ensureServerActivity(db)]);
    await observeActivitySessions(db);
    await db.query("update dune.console_player_playtime set last_observed_at = last_observed_at + interval '10 seconds'");
    await observeActivitySessions(db);
    await observeActivitySessions(db);
    let sessions = await activitySessionView(db, "0", "chani");
    assert.equal(sessions.days[0].peak_online, 1);
    assert.equal(sessions.sessions[0].active_seconds, 10);
    assert.equal(sessions.sessions[0].name, "Chani");
    assert.deepEqual(sessions.players, [{ id: "5", name: "Chani" }]);
    await db.query("update dune.console_activity_session set last_seen_at = now() - interval '2 minutes'");
    await db.query("update dune.console_player_playtime set last_observed_at = now()");
    await observeActivitySessions(db);
    sessions = await activitySessionView(db, "0", "");
    assert.equal(sessions.sessions.length, 1);
    assert.equal(sessions.sessions[0].active_seconds, 10);
    await db.query("update dune.console_activity_session set last_seen_at = now() - interval '6 minutes'");
    await db.query("update dune.console_player_playtime set session_started_at = null");
    await observeActivitySessions(db);
    sessions = await activitySessionView(db, "0", "");
    assert.ok(sessions.sessions[0].ended_at);
    assert.equal(sessions.days[0].average_seconds, 10);

    const profile = await captureTransferProfile(db, { controllerId: 10, pawnId: 11 });
    assert.deepEqual(profile.wallet, [{ currency: "Solaris", balance: "1500" }, { currency: "HouseCredit", balance: "25" }]);
    assert.equal(profile.coins, "700");
    assert.deepEqual(profile.gear[0].augments[0], { name: "Augment", grade: 3, rolls: [0.25, null], review: true });
    await observeActivityWallets(db);
    await db.query(`update dune.console_activity_wallet set sampled_at = sampled_at - interval '1 hour', observed_at = observed_at - interval '1 hour'`);
    await db.query(`update dune.player_virtual_currency_balances set balance = 3200 where currency_id = 'Solaris';
      update dune.fgl_entities set components = '{"FLevelComponent":[null,{"TotalXPEarned":7500}]}' where entity_id = 12`);
    await recordActivityWalletAdjustment(db, { ok: true, player: { accountId: 5 }, currencyId: 0, amount: 600 });
    await db.transaction((tx) => recordTransferActivity(tx, 'test', [{ character: "Chani", accountId: "5", source: profile }], []));
    await observeActivityWallets(db);
    await observeActivityWallets(db);
    await saveWalletAlert(db, "1000");
    const economy = await activityEconomyView(db, "0", "");
    assert.deepEqual(economy.samples.map((row) => row.credits), ["1500", "3200"]);
    assert.deepEqual(economy.alerts.map((row) => [row.account_id, row.name, row.delta, row.recordedTransfer, row.admin_adjustment]),
      [["0", null, "1700", true, "600"], ["5", "Chani", "1700", true, "600"]]);
    await saveWalletAlert(db, "0");
    assert.deepEqual((await activityEconomyView(db, "5", "")).alerts, []);
    sessions = await activitySessionView(db, "5", "");
    assert.equal(sessions.progression[0].xp_change, "2500");
    assert.equal(sessions.progression[0].credits_change, "1700");
    assert.ok(sessions.progression[0].level > 0);
    await db.query(`update dune.console_activity_wallet set sampled_at = sampled_at - interval '2 hours', observed_at = observed_at - interval '2 hours';
      update dune.player_state set player_pawn_id = 13;`);
    await observeActivityWallets(db);
    sessions = await activitySessionView(db, "5", "");
    assert.equal(sessions.progression[0].xp_change, null);
    assert.equal(sessions.progression[0].credits_change, null);

    await db.query(`insert into dune.console_activity_transfer (game_build, players, bases)
      select 'page', '[]'::jsonb, '[]'::jsonb from generate_series(1, 26)`);
    const transfer = await activityTransfersView(db, null);
    assert.equal(transfer.entries.length, 25);
    assert.equal(transfer.ledger[0].name, "Chani");
    assert.deepEqual(transfer.gameCounts, [{ name: "Chani", count: 2 }]);
    const prior = await activityTransfersView(db, transfer.next);
    assert.equal(prior.entries.length, 2);
    assert.equal(prior.entries[1].player_count, 1);
    const receipt = await activityTransferReceipt(db, prior.entries[1].id, 0);
    assert.equal(receipt.players[0].source.coins, "700");
    assert.equal(receipt.next, null);
    assert.equal(await activityTransferReceipt(db, "999", 0), null);
    assert.equal(prior.next, null);
  });
});

test("native arrivals register without a Console import and stay with the original character after deletion", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "native_arrivals" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    await db.query(`
      create schema dune;
      create function dune.decrypt_user_data(bytea) returns text language sql as
        'select convert_from($1, $$UTF8$$)';
      create table dune.encrypted_player_state (id bigint primary key, account_id bigint,
        encrypted_character_name bytea, character_state text, transfer_count integer);
      create view dune.player_state as select id, account_id,
        dune.decrypt_user_data(encrypted_character_name) as character_name, transfer_count
        from dune.encrypted_player_state where character_state = 'Active';
      insert into dune.encrypted_player_state values
        (10, 1, 'First', 'Active', 3), (11, 2, 'Local', 'Active', 0),
        (12, 3, 'Previous', 'Deleted', 1), (13, 3, 'Replacement', 'Active', 0)`);
    await ensureServerActivity(db);
    await Promise.all([observeActivityTransfers(db), observeActivityTransfers(db)]);
    const baseline = await activityTransfersView(db, null);
    assert.deepEqual(baseline.entries, []);
    assert.deepEqual(baseline.ledger, []);
    assert.deepEqual(baseline.gameCounts, [
      { name: "Previous", count: 1, detected_at: null, deleted: true, current_name: "Replacement" },
      { name: "First", count: 3, detected_at: null, deleted: false, current_name: null }
    ]);
    await db.query("insert into dune.encrypted_player_state values (14, 4, 'Visitor', 'Active', 1)");
    await observeActivityTransfers(db);
    const arrivals = await activityTransfersView(db, null);
    assert.equal(arrivals.gameCounts[0].name, "Visitor");
    assert.ok(arrivals.gameCounts[0].detected_at instanceof Date);
    assert.deepEqual(await activityTransfersView(db, null), arrivals);
    await db.query(`update dune.encrypted_player_state set character_state = 'Deleted' where id = 14;
      insert into dune.encrypted_player_state values (15, 4, 'Next', 'Active', 0);
      update dune.encrypted_player_state set transfer_count = 4 where id = 10`);
    const updated = await activityTransfersView(db, null);
    assert.equal(updated.gameCounts.length, 3);
    assert.deepEqual(updated.gameCounts.find((row) => row.name === "Visitor"),
      { ...arrivals.gameCounts[0], deleted: true, current_name: "Next" });
    const changed = updated.gameCounts.find((row) => row.name === "First");
    assert.ok(changed.detected_at instanceof Date);
    assert.equal(changed.count, 4);
    assert.deepEqual(updated.entries, []);
    assert.equal((await db.query("select count(*)::int as n from dune.console_activity_game_transfer")).rows[0].n, 3);
  });
});

test("an empty baseline tracks the first arrival and exposes characters beyond the old 100-row cutoff", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "native_pages" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    await db.query("create schema dune; create table dune.player_state (id bigint, character_name text, transfer_count integer)");
    assert.deepEqual((await activityTransfersView(db, null)).gameCounts, []);
    await db.query(`insert into dune.player_state select n, 'Player ' || n, 1 from generate_series(1, 103) n`);
    const names = new Set();
    for (let page = 0; page < 5; page++) {
      const batch = await activityTransfersView(db, null, page);
      assert.equal(batch.hasMoreGameCounts, page < 4);
      for (const row of batch.gameCounts) {
        assert.ok(row.detected_at instanceof Date);
        names.add(row.name);
      }
    }
    assert.equal(names.size, 103);
  });
});

test("wallet alerts show matching Exchange value and identify only genuinely single-player server changes", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "wallet_exchange_activity" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    await db.query(`
      create schema dune;
      create table dune.player_state (account_id bigint, character_name text);
      insert into dune.player_state values (5, 'Chani'), (7, 'Stilgar'), (9, 'Irulan');
      create table dune.actors (id bigint primary key, owner_account_id bigint);
      insert into dune.actors values (50, 5), (70, 7), (90, 9), (99, null);`);
    await ensureServerActivity(db);
    await db.query(`
      insert into dune.console_activity_wallet (sampled_at, observed_at, account_id, credits)
      select bucket, bucket + interval '3 minutes 0.123456 seconds', account_id, credits
      from (values
        ('2026-12-12 04:00Z'::timestamptz, 0, 30000000), ('2026-12-12 04:00Z', 5, 10000000),
        ('2026-12-12 04:00Z', 7, 10000000), ('2026-12-12 04:00Z', 9, 10000000),
        ('2026-12-12 05:00Z', 0, 36818200), ('2026-12-12 05:00Z', 5, 16818200),
        ('2026-12-12 05:00Z', 7, 10000000), ('2026-12-12 05:00Z', 9, 10000000),
        ('2026-12-12 06:00Z', 0, 43636400), ('2026-12-12 06:00Z', 5, 23636400),
        ('2026-12-12 06:00Z', 7, 10000001), ('2026-12-12 06:00Z', 9, 9999999)
      ) as samples(bucket, account_id, credits);`);
    const withoutMarket = await activityEconomyView(db, "0", "");
    assert.equal(withoutMarket.alerts.length, 4);
    assert.ok(withoutMarket.alerts.every((alert) => alert.exchange === null));

    await db.query(`
      create schema console_market_history;
      create table console_market_history.transactions (
        captured_at timestamptz, owner_id bigint, source_owner_id bigint, original_owner_id bigint,
        stack_size bigint, unit_price bigint
      );
      insert into console_market_history.transactions
      select '2026-12-12 04:48:03Z', 50, null, 50, 1, 450000 from generate_series(1, 15);
      insert into console_market_history.transactions values
        ('2026-12-12 04:03:00.123455Z', 50, null, null, 1, 123),
        ('2026-12-12 05:03:00.123456Z', 50, null, null, 1, 456),
        ('2026-12-12 04:48:03Z', 70, null, null, 1, 1000),
        ('2026-12-12 04:48:03Z', 50, 99, null, 1, 10000000);`);

    const economy = await activityEconomyView(db, "0", "", { exchangeBlacklist: ["99"] });
    const [secondServer, secondPlayer, firstServer, firstPlayer] = economy.alerts;
    assert.equal(firstServer.soleAccountId, "5");
    assert.equal(secondServer.soleAccountId, null, "offsetting account changes must keep the server alert separate");
    assert.equal(firstPlayer.delta, "6818200", "gross order value never reduces the alert");
    assert.deepEqual(firstPlayer.exchange, { events: 15, value: "6750000" });
    assert.deepEqual(firstServer.exchange, { events: 16, value: "6751000" });
    assert.deepEqual(secondPlayer.exchange, { events: 1, value: "456" });
    assert.ok((await activityEconomyView(db, "5", "", { exchangeBlacklist: null })).alerts.every((row) => row.exchange === null));
  });
});

test("wallet-scoped Exchange history and arrival inspections require an interactive Server Activity session", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "wallet-interval-access-"));
  const password = randomBytes(24).toString("hex");
  const secrets = join(root, "runtime/secrets");
  mkdirSync(secrets, { recursive: true });
  const keys = createApiKeyStore({ file: join(secrets, "api-keys.json") });
  const { secret } = await keys.create({ name: "Fixture Exchange Client", scopes: { exchange: "read" } });
  const { ready, stop } = startTestConsole({
    DUNE_DOCKER_DIR: root, ADMIN_MOCK_MODE: "1", ADMIN_AUTH_DISABLED: "0", ADMIN_PASSWORD: password,
    ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: ""
  });
  t.after(async () => { await stop(); rmSync(root, { recursive: true, force: true }); });
  const base = await ready;
  const url = `${base}/api/exchange/transactions?account=5`;
  const denied = await fetch(url, { headers: { authorization: `Bearer ${secret}` } });
  assert.equal(denied.status, 403);
  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password })
  });
  const cookie = login.headers.get("set-cookie").split(";", 1)[0];
  const invalid = await fetch(url, { headers: { cookie } });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /Invalid Exchange transaction interval/);
  const arrival = `${base}/api/server-activity?view=arrival&id=`;
  assert.equal((await fetch(arrival + "1")).status, 401);
  assert.equal((await fetch(arrival + "1", { headers: { authorization: `Bearer ${secret}` } })).status, 403);
  for (const id of ["0", "1.0", "-1", "9223372036854775808"]) {
    assert.equal((await fetch(arrival + id, { headers: { cookie } })).status, 400);
  }
  const missing = await fetch(arrival + "9007199254740993", { headers: { cookie } });
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get("cache-control"), /no-store/);
});

test("Server Activity cheat flags validate their filters", () => {
  assert.deepEqual(cheatFlagFilters(null, null), { type: "", minSeverity: "" });
  assert.deepEqual(cheatFlagFilters("player_died", "review"), { type: "player_died", minSeverity: "review" });
  assert.deepEqual(cheatFlagFilters("Future_Flag-v2", "review"), { type: "Future_Flag-v2", minSeverity: "review" });
  for (const [type, severity] of [["DROP TABLE", null], ["x".repeat(65), null], [null, "critical"], [null, "toString"]]) {
    assert.equal(cheatFlagFilters(type, severity), null);
  }
});

test("Cheat Flags attach only unique account-matched deaths and preserve archived context when native events expire", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "cheat_flag_context" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    await db.query(`
      create schema dune;
      create table dune.accounts (id bigint primary key, "user" text);
      insert into dune.accounts values (5, 'FLS-A'), (7, 'FLS-B');
      create table dune.player_state (id bigint, player_controller_id bigint, account_id bigint, character_name text, player_pawn_id bigint);
      insert into dune.player_state values (1, 101, 5, 'Chani', 201), (2, 102, 7, 'Stilgar', 202);
      create table dune.actors (id bigint primary key, class text);
      insert into dune.actors values (201, 'BP_PlayerCharacter'), (202, 'BP_PlayerCharacter');
      create table dune.cheater_tracking (
        id serial primary key, event_time timestamptz not null, fls_id text not null, cheat_type text not null
      );
      create table dune.game_events (
        actor_id bigint, universe_time timestamptz, map text, partition_id bigint, event_type integer,
        custom_data jsonb, x float8, y float8, z float8
      );
      insert into dune.cheater_tracking (event_time, fls_id, cheat_type) values
        ('2026-12-12T05:00:01Z', 'fls-a', 'player_died'),
        ('2026-12-12T05:00:01Z', 'FLS-A', 'player_undermeshed'),
        ('2026-12-12T05:10:00Z', 'FLS-A', 'died_in_no_dying_map'),
        ('2026-12-12T05:20:00Z', 'FLS-A', 'player_died'),
        ('2026-12-12T05:30:00Z', 'FLS-A', 'player_died'),
        ('2026-12-12T05:30:01Z', 'FLS-A', 'player_died'),
        ('2026-12-12T05:00:01Z', 'FLS-A', 'exchange_order_dupe'),
        ('2026-12-12T05:40:00Z', 'FLS-A', 'player_undermeshed');
      insert into dune.game_events values
        (101, '2026-12-11T05:00:00Z', 'Overmap', 22, 0, '{"m_KillerType":"NPC"}', 1, 2, 3),
        (101, '2026-12-11T05:00:01Z', 'Overmap', 22, 0, '{"m_KillerType":"NPC"}', 1, 2, 3),
        (101, '2026-12-12T04:50:00Z', 'Overmap', 22, 0, '{"m_KillerType":"NPC"}', 1, 2, 3),
        (101, '2026-12-12T04:55:00Z', 'Overmap', 22, 0, '{"m_KillerType":"Sandworm"}', 1, 2, 3),
        (101, '2026-12-12T05:00:00.65Z', 'Survival_1', 11, 0,
          '{"m_KillerType":"Player","m_KillerPlayerId":"!!act#102","m_DamageType":"Projectile"}', 11.25, -22, 33),
        (102, '2026-12-12T05:00:01Z', 'Overmap', 22, 0,
          '{"m_KillerType":"NPC"}', 1, 2, 3),
        (101, '2026-12-12T05:10:01Z', 'PolarCap_1', 33, 0,
          '{"m_KillerType":"Environment","m_DamageType":"None"}', 1, 2, 3),
        (101, '2026-12-12T05:19:59Z', 'Survival_1', 11, 0, '{"m_KillerType":"NPC"}', 1, 2, 3),
        (101, '2026-12-12T05:20:01Z', 'Survival_1', 11, 0, '{"m_KillerType":"Environment"}', 1, 2, 3),
        (101, '2026-12-12T05:30:00Z', 'Survival_1', 11, 0, '{"m_KillerType":"NPC"}', 1, 2, 3),
        (101, '2026-12-12T05:40:01Z', 'Survival_1', 11, 5, '{"m_KillerType":"NPC"}', 1, 2, 3),
        (101, '2026-12-12T05:40:03Z', 'Survival_1', 11, 0, '{"m_KillerType":"NPC"}', 1, 2, 3);`);
    const history = createCombatHistory(db);
    await history.tick();
    const getFlags = async () => new Map((await activityCheatFlagsView(db, "0", "", cheatFlagFilters(null, null), null))
      .flags.map(({ id, death }) => [id, death]));
    const flags = await getFlags();
    assert.deepEqual(flags.get("1"), {
      source: "game", time: new Date("2026-12-12T05:00:00.65Z"), map: "Survival_1", partitionId: "11",
      coordinates: { x: 11.25, y: -22, z: 33 }, cause: "Player", damage: "Projectile", killer: "Stilgar", victim: "Chani",
      playerId: "201", npcDeaths: { count: 2, partial: true }
    });
    assert.deepEqual(flags.get("2"), flags.get("1"));
    assert.equal(flags.get("3").map, "PolarCap_1");
    assert.equal(flags.get("3").damage, null);
    for (const id of ["4", "5", "6", "7", "8"]) assert.equal(flags.get(id), null);

    await db.query("delete from dune.game_events where event_type = 0 and actor_id = 101");
    const archived = (await getFlags()).get("1");
    assert.deepEqual(archived, { ...flags.get("1"), source: "combat", partitionId: null, coordinates: null, damage: null });

    await db.query(`update dune_console_combat.combat_recorder_state
      set started_at = '2026-12-11T00:00:00Z', last_capture = '2026-12-12T05:00:01Z'`);
    assert.deepEqual((await getFlags()).get("1").npcDeaths, { count: 2, partial: false });
    await db.query("insert into dune.player_state values (3, 102, 7, 'Stilgar', 201)");
    const sharedPawn = (await getFlags()).get("1");
    assert.equal(sharedPawn.playerId, undefined);
    assert.deepEqual(sharedPawn.npcDeaths, { count: 2, partial: false });

    await db.query(`insert into dune.game_events values
      (101, '2026-12-12T05:00:01Z', 'Overmap', 22, 0, '{"m_KillerType":"NPC"}', 1, 2, 3)`);
    assert.equal((await getFlags()).get("1"), null, "conflicting native and archived deaths must stay unlinked");
  });
});

test("Server Activity reads the game's cheat log with minimum severity, character filters and paging", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "server_activity_flags" }, async (pool) => {
    const db = pgTransactionalDb(pool);
    const none = { type: "", minSeverity: "" };
    await db.query("create schema dune");
    assert.equal((await activityCheatFlagsView(db, "0", "", none, null)).supported, false);

    await db.query(`
      create type dune.cheattype as enum ('item_dup_on_store_vbt', 'item_dup_on_restore_vbt', 'exchange_order_dupe',
        'exchange_negative_solaris', 'negative_solaris', 'item_dup_on_suicide_after_travel', 'forced_respawn',
        'died_in_no_dying_map', 'item_action_while_persistence_off', 'player_died', 'player_undermeshed');
      create table dune.cheater_tracking (id serial primary key, event_time timestamptz not null default now(),
        fls_id text not null, cheat_type dune.cheattype not null);
      insert into dune.cheater_tracking (fls_id, cheat_type) values
        ('fls-a', 'player_undermeshed'), ('FLS-A', 'item_dup_on_restore_vbt'), ('FLS-GONE', 'player_died');`);
    // Without dune.accounts the log still lists, unnamed, and a character filter matches nothing.
    let view = await activityCheatFlagsView(db, "0", "", none, null);
    assert.equal(view.total, 3);
    assert.equal(view.flags[0].name, null);
    assert.equal((await activityCheatFlagsView(db, "5", "", none, null)).total, 0);

    await db.query(`
      create table dune.accounts (id bigint primary key, "user" text not null);
      insert into dune.accounts values (5, 'FLS-A');`);
    const unnamed = await activityCheatFlagsView(db, "5", "", none, null);
    assert.equal(unnamed.total, 2);
    assert.equal(unnamed.flags[0].account_id, "5");
    assert.equal(unnamed.flags[0].name, null);

    await db.query(`
      create table dune.player_state (account_id bigint, character_name text);
      insert into dune.player_state values (5, 'Chani');`);
    view = await activityCheatFlagsView(db, "0", "", none, null);
    assert.deepEqual(view.flags.map((row) => [row.type, row.severity, row.name]), [
      ["player_died", "info", null], ["item_dup_on_restore_vbt", "high", "Chani"], ["player_undermeshed", "review", "Chani"]
    ]);
    assert.deepEqual(view.players, [{ id: "5", name: "Chani" }]);
    assert.equal(view.next, null);

    const severities = async (minSeverity, type = "") =>
      (await activityCheatFlagsView(db, "0", "", { type, minSeverity }, null)).flags.map((row) => row.type);
    assert.deepEqual(await severities("high"), ["item_dup_on_restore_vbt"]);
    assert.deepEqual(await severities("review"), ["item_dup_on_restore_vbt", "player_undermeshed"]);
    assert.deepEqual(await severities("info"), ["player_died", "item_dup_on_restore_vbt", "player_undermeshed"]);
    // A type below the minimum selects nothing rather than everything.
    assert.deepEqual(await severities("high", "player_died"), []);
    assert.deepEqual(await severities("", "player_died"), ["player_died"]);

    // The character filter matches FLS ids case-insensitively, and type counts follow it.
    view = await activityCheatFlagsView(db, "5", "", { type: "", minSeverity: "review" }, null);
    assert.equal(view.total, 2);
    assert.deepEqual(view.types.map((row) => row.type).sort(), ["item_dup_on_restore_vbt", "player_undermeshed"]);

    await db.query(`insert into dune.cheater_tracking (fls_id, cheat_type) select 'FLS-GONE', 'player_died' from generate_series(1, 50)`);
    const first = await activityCheatFlagsView(db, "0", "", none, null);
    assert.equal(first.flags.length, 50);
    assert.equal(first.total, 53);
    const older = await activityCheatFlagsView(db, "0", "", none, first.next);
    assert.deepEqual(older.flags.map((row) => row.type), ["player_died", "item_dup_on_restore_vbt", "player_undermeshed"]);
    assert.equal(older.next, null);

    await db.query("alter type dune.cheattype add value 'constructor'");
    await db.query("insert into dune.cheater_tracking (fls_id, cheat_type) values ('FLS-A', 'constructor')");
    const future = await activityCheatFlagsView(db, "5", "", cheatFlagFilters("constructor", "review"), null);
    assert.deepEqual(future.flags.map(({ type, severity }) => [type, severity]), [["constructor", "review"]]);
  });
});
