import assert from "node:assert/strict";
import test from "node:test";
import { actionForRoute } from "../src/actions.js";
import { scopeAllowsAction, scopeCatalog } from "../src/apiKeyScopes.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import {
  activityAccount, activityEconomyView, activitySessionView, activityTransferReceipt, activityTransfersView, baseTransferCoins,
  canOpenServerActivity, captureTransferProfile, ensureServerActivity, observeActivitySessions,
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
