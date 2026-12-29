import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actionForRoute } from "../src/actions.js";
import { guildOverview } from "../src/services/guildOverview.js";
import { playerRosterDetails, requestedActorIds } from "../src/services/playerRosterDetails.js";
import { ensureExchangeHistory, exchangeHistoryInternals, exchangePriceTrends } from "../src/services/exchangeHistory.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

// Answers table and function probes with `tables`, everything else through `answer`.
function fakeDb(answer, { tables = () => true, functions = () => true } = {}) {
  const calls = [];
  const query = async (sql, values = []) => {
    calls.push({ sql, values });
    if (/to_regprocedure/.test(sql)) { const ok = functions(String(values[0])); return { rows: [{ exists: ok, ok, present: ok }], rowCount: 1 }; }
    if (/to_regclass|information_schema\.tables/.test(sql)) { const ok = tables(values.join(".")); return { rows: [{ exists: ok, ok, present: ok, orders: ok, fulfilled: ok }], rowCount: 1 }; }
    return { rows: answer(sql, values) || [], rowCount: 0 };
  };
  return { query, calls, transaction: (run) => run({ query }) };
}

test("the new reads need the permission of their area", () => {
  assert.equal(actionForRoute("/api/players/roster-details", "GET"), "players:read");
  assert.equal(actionForRoute("/api/guilds/overview", "GET"), "guilds:read");
  assert.equal(actionForRoute("/api/exchange/price-trends", "GET"), "exchange:read");
});

test("roster details take only valid ids and keep big balances exact", async () => {
  const db = fakeDb((sql) => /from dune\.player_state ps/.test(sql) ? [{ id: "101", xp: "0", guild: null, solari: "9007199254740993" }, { id: "102", xp: null, guild: "Dawn", solari: null }] : []);
  const result = await playerRosterDetails(db, "101, 102,101,x;drop,-4");
  assert.deepEqual(result.players["101"], { level: result.players["101"].level, guild: "", solari: "9007199254740993" });
  assert.equal(typeof result.players["101"].level, "number");
  assert.deepEqual(result.players["102"], { level: null, guild: "Dawn", solari: "0" });
  assert.deepEqual(db.calls.at(-1).values, [["101", "102"]]);
  assert.deepEqual(await playerRosterDetails(db, "nope"), { players: {} });
});

test("roster details stay readable without wallet and guild tables", async () => {
  const db = fakeDb((sql) => /from dune\.player_state ps/.test(sql) ? [{ id: "1", xp: null, guild: null, solari: null }] : [], { tables: (name) => /player_state/.test(name) });
  assert.deepEqual(await playerRosterDetails(db, "1"), { players: { 1: { level: null, guild: "", solari: null } } });
  assert.doesNotMatch(db.calls.at(-1).sql, /guild_members|currency_balances|fgl_entities/);
});

test("guild overview counts different members per day and leaves unrecorded days out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-overview-"));
  const auditLog = join(dir, "audit.log");
  const line = (guildId, action, supported = true) => JSON.stringify({ timestamp: "2026-12-26T10:00:00Z", action, path: `/api/guilds/${guildId}/members`, detail: { guildId, supported, result: { playerIds: ["7"], roleId: 1 } } });
  writeFileSync(auditLog, `${line("1", "guilds.add-members")}\n${line("2", "guilds.remove-members")}\n${line("2", "guilds.disband", false)}\n`);
  const db = fakeDb((sql) => {
    if (/select guild_id::text as id from dune\.guilds/.test(sql)) return [{ id: "1" }, { id: "2" }];
    if (/count\(distinct i\.template_id\)/.test(sql)) return [{ guild_id: "1", item_types: 7 }];
    if (/min\(started_at\)/.test(sql)) return [{ first: "2026-12-24T08:00:00Z" }];
    if (/console_activity_session s/.test(sql)) return [
      { guild_id: "1", account_id: "5", from_day: 11, to_day: 12 }, { guild_id: "1", account_id: "5", from_day: 12, to_day: 12 }, { guild_id: "1", account_id: "6", from_day: 12, to_day: 13 }
    ];
    return [];
  });
  try {
    const result = await guildOverview(db, auditLog, Date.parse("2026-12-26T12:00:00Z"));
    // Recording began on the 24th: three known days, the last one is today.
    assert.deepEqual(result.guilds["1"].online, [1, 2, 1]);
    assert.deepEqual(result.guilds["2"].online, [0, 0, 0]);
    assert.equal(result.guilds["1"].itemTypes, 7);
    assert.equal(result.guilds["2"].itemTypes, 0);
    assert.deepEqual(result.changes.map(({ guildId, action }) => [guildId, action]), [["2", "remove-members"], ["1", "add-members"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("guild overview says unknown instead of zero when a source is missing", async () => {
  const db = fakeDb((sql) => /select guild_id::text as id/.test(sql) ? [{ id: "1" }] : [], { tables: (name) => /guild/.test(name) });
  const result = await guildOverview(db, "/nonexistent/audit.log", Date.now());
  assert.deepEqual(result, { guilds: { 1: { bases: null, itemTypes: null, online: null } }, days: 14, changes: [] });
});

test("real PostgreSQL answers all three reads", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_people_reads", unavailableLabel: "the people reads test" }, async (pool) => {
    await pool.query(`
      create schema dune;
      create type dune.virtualwallettype as enum ('Solaris', 'HouseCredit');
      create function dune.adjust_player_virtual_currency_balance(bigint, dune.virtualwallettype, bigint) returns void language sql as '';
      create table dune.actors (id bigint primary key, owner_account_id bigint, class text);
      create table dune.player_state (account_id bigint primary key, character_name text, player_pawn_id bigint, player_controller_id bigint);
      create table dune.guilds (guild_id bigint primary key, guild_name text);
      create table dune.guild_members (guild_id bigint, player_id bigint, role_id int);
      create table dune.player_virtual_currency_balances (player_controller_id bigint, currency_id dune.virtualwallettype, balance bigint);
      create table dune.actor_fgl_entities (actor_id bigint, entity_id bigint, slot_name text);
      create table dune.fgl_entities (entity_id bigint, components jsonb);
      create table dune.permission_actor_rank (permission_actor_id bigint, player_id bigint, rank int);
      create table dune.placeables (id bigint, owner_entity_id bigint, is_hologram boolean);
      create table dune.inventories (id bigint, actor_id bigint);
      create table dune.items (inventory_id bigint, template_id text);
      create table dune.console_activity_session (account_id bigint, started_at timestamptz, last_seen_at timestamptz);
      create table dune.dune_exchange_orders (id bigint primary key, exchange_id bigint, owner_id bigint, template_id text, item_price bigint, quality_level bigint, durability_cur real, durability_max real, is_npc_order boolean);
      create table dune.dune_exchange_fulfilled_orders (order_id bigint, completion_type integer, stack_size bigint, source_order_id bigint, original_order_id bigint);
      insert into dune.player_state values (1000, 'One', 101, 201), (2000, 'Two', 102, 202);
      insert into dune.guilds values (1, 'Dawn');
      insert into dune.guild_members values (1, 201, 100);
      insert into dune.player_virtual_currency_balances values (201, 'Solaris', 5000), (201, 'HouseCredit', 7);
      insert into dune.actor_fgl_entities values (101, 1, 'DuneCharacter'), (900, 2, 'Base');
      insert into dune.fgl_entities values (1, '{"FLevelComponent":[{},{"TotalXPEarned":0}]}');
      insert into dune.permission_actor_rank values (900, 201, 1);
      insert into dune.placeables values (50, 2, false);
      insert into dune.inventories values (60, 50);
      insert into dune.items values (60, 'A'), (60, 'A'), (60, 'B');
      insert into dune.console_activity_session values (1000, now() - interval '1 day', now())`);
    const db = pgTransactionalDb(pool);
    const { players } = await playerRosterDetails(db, "101,102");
    assert.deepEqual([players["101"].guild, players["101"].solari, players["102"].guild, players["102"].solari], ["Dawn", "5000", "", "0"]);
    assert.equal(typeof players["101"].level, "number");
    const { guilds } = await guildOverview(db, "/nonexistent/audit.log");
    assert.equal(guilds["1"].itemTypes, 2);
    assert.deepEqual(guilds["1"].online, [1, 1]);
    exchangeHistoryInternals.resetMigrationState(db);
    await ensureExchangeHistory(db, { force: true, env: {} });
    await pool.query(`insert into console_market_history.transactions (captured_at, event_kind, order_id, completion_type, stack_size, cumulative_stack_size, template_id, unit_price, quality_level) values
      (now() - interval '2 days', 'insert', 1, 1, 1, 1, 'A', 10, 0), (now() - interval '2 days', 'insert', 2, 1, 3, 3, 'A', 20, 0), (now(), 'insert', 3, 1, 1, 1, 'A', 900, 5)`);
    assert.deepEqual((await exchangePriceTrends(db)).trends, { A: [[27, 18]] });
  });
});

test("price trends group the days by item", async () => {
  const db = fakeDb((sql) => /with sales as/.test(sql) ? [{ template_id: "A", age: 29, price: 10 }, { template_id: "A", age: 0, price: 12 }, { template_id: "B", age: 3, price: 5 }] : []);
  const result = await exchangePriceTrends(db, { botOwnerIds: ["5"], blacklist: ["9"] });
  assert.deepEqual(result.trends, { A: [[0, 10], [29, 12]], B: [[26, 5]] });
  const call = db.calls.find(({ sql }) => /with sales as/.test(sql));
  assert.deepEqual(call.values.slice(0, 3), [["5"], ["9"], 720]);
});

test("the roster can be narrowed to given characters, and no parameter means everybody", () => {
  assert.equal(requestedActorIds(null), undefined);
  assert.deepEqual(requestedActorIds("12, 7,12,x,1;drop"), ["12", "7"]);
  assert.deepEqual(requestedActorIds(""), []);
  assert.equal(requestedActorIds(Array.from({ length: 300 }, (_, index) => index + 1).join(",")).length, 200);
});
