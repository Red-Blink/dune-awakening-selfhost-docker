import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addGuildMembers, editGuild, guildRosterOnly, removeGuildMembers, setGuildMemberRank } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { clearGuildOverview, guildOverview } from "../src/services/guildOverview.js";
import { readGuildChanges } from "../src/services/guildChanges.js";
import { createGuildMemberLimitReader } from "../src/services/guildSettings.js";

// Behaviour of the shipped guild functions themselves was checked against a real
// schema; these cover what the console decides before and around them.
function fakeDb({ roles = {}, twin = false, count = 0, functions = true } = {}) {
  const calls = [];
  const query = async (sql, values = []) => {
    calls.push({ sql, values });
    if (/information_schema\.columns|pg_attribute/.test(sql)) return { rows: ["guild_id", "guild_name", "player_id", "role_id"].map((column_name) => ({ column_name })) };
    if (/to_regprocedure/.test(sql)) return { rows: [{ exists: functions, ok: functions, present: functions }], rowCount: 1 };
    if (/to_regclass|information_schema\.tables/.test(sql)) return { rows: [{ exists: true, ok: true, present: true }], rowCount: 1 };
    if (/lower\(guild_name\) = lower/.test(sql)) return { rows: twin ? [{}] : [], rowCount: twin ? 1 : 0 };
    if (/edit_guild_name/.test(sql)) return { rows: [{ out_success: true }], rowCount: 1 };
    if (/select guild_name from dune\.guilds|select guild_id from dune\.guilds/.test(sql)) return { rows: [{ guild_name: "Old", guild_id: 1 }], rowCount: 1 };
    if (/count\(\*\)/.test(sql)) return { rows: [{ count }], rowCount: 1 };
    if (/role_id = \$2/.test(sql)) return { rows: [{ player_id: "10" }], rowCount: 1 };
    if (/role_id::int as role_id from dune\.guild_members/.test(sql)) return { rows: values[1].filter((id) => roles[id]).map((id) => ({ player_id: id, role_id: roles[id] })) };
    return { rows: [], rowCount: 0 };
  };
  const db = { query, calls, transaction: (run) => run(db), ran: (name) => calls.filter((call) => call.sql.includes(`dune.${name}(`) && /^\s*select/.test(call.sql) && call.values.length > 1) };
  return db;
}

test("a guild name that would corrupt the game's notifications is refused", async () => {
  for (const name of ['A"B', "A\\B", "A\nB"]) await assert.rejects(editGuild(fakeDb(), 1, { name }), /quotation marks/);
  await assert.rejects(editGuild(fakeDb(), 1, { name: "  " }), /Enter a guild name/);
  await assert.rejects(editGuild(fakeDb(), 1, { name: "x".repeat(65) }), /at most 64/);
  await assert.rejects(editGuild(fakeDb(), 1, {}), /Nothing to change/);
});

test("renaming goes through the shipped function and refuses a taken name", async () => {
  const db = fakeDb();
  const result = await editGuild(db, 1, { name: " New " });
  assert.equal(result.previousName, "Old");
  assert.deepEqual(db.ran("edit_guild_name")[0].values, [1, "New"]);
  assert.ok(!db.calls.some((call) => /update dune\.guilds/i.test(call.sql)));
  await assert.rejects(editGuild(fakeDb({ twin: true }), 1, { name: "Taken" }), /already uses this name/);
  await assert.rejects(editGuild(fakeDb({ functions: false }), 1, { name: "New" }), /edit_guild_name/);
});

test("ranks move through promote and demote, never touching the leader", async () => {
  const db = fakeDb({ roles: { 20: 50, 30: 1 } });
  await setGuildMemberRank(db, 1, ["20", "30"], 50);
  assert.equal(db.ran("promote_guild_member").length, 1, "an officer already has the rank");
  await assert.rejects(setGuildMemberRank(fakeDb({ roles: { 10: 100 } }), 1, ["10"], 1), /guild leader/);
  await assert.rejects(setGuildMemberRank(fakeDb(), 1, ["1", "2"], 100), /exactly one leader/);
  await assert.rejects(setGuildMemberRank(fakeDb(), 1, ["1"], 7), /Choose Member/);
});

test("a stale or leader-containing removal changes nothing", async () => {
  for (const [roles, reason] of [[{ 10: 100, 30: 1 }, /leader cannot be removed/], [{ 30: 1 }, /No longer a member/]]) {
    const db = fakeDb({ roles });
    await assert.rejects(removeGuildMembers(db, 1, ["10", "30"]), reason);
    assert.equal(db.ran("remove_guild_members").length, 0);
  }
});

test("adding more players than free slots is refused before any insert", async () => {
  const db = fakeDb({ count: 31 });
  await assert.rejects(addGuildMembers(db, 1, ["1", "2"], 1, 32), /only 1 free slot/);
  assert.equal(db.ran("add_guild_member").length, 0);
  await assert.rejects(addGuildMembers(fakeDb({ count: 32 }), 1, ["1"], 1, 32), /full/);
  await assert.rejects(addGuildMembers(fakeDb(), 1, ["1"], 100, 32), /Member or Officer/);
});

test("the change list returns this guild's successful changes, newest first", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guild-changes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "audit.jsonl");
  const row = (timestamp, action, detail) => JSON.stringify({ timestamp, action, path: "/x", detail });
  writeFileSync(file, [
    row("1", "guilds.set-rank", { guildId: "1", supported: true, result: { playerIds: ["20"], roleId: 50 } }),
    row("2", "guilds.edit", { guildId: "12", supported: true, result: {} }),
    row("3", "guilds.edit", { guildId: "1", supported: false, error: "no" }),
    JSON.stringify({ action: "guilds.edit" }),
    JSON.stringify({ action: 3, result: { action: "guilds.edit" } }),
    "{broken \"action\":\"guilds.",
    row("4", "guilds.remove-member", { guildId: "1", playerId: "30", supported: true, result: {} })
  ].join("\n") + "\n");
  const { rows } = await readGuildChanges(file, "1");
  assert.deepEqual(rows.map((entry) => [entry.at, entry.action, entry.playerIds]), [["4", "remove-member", ["30"]], ["1", "set-rank", ["20"]]]);
  assert.deepEqual((await readGuildChanges(file, "1", { tailBytes: 150 })).rows.map((entry) => entry.at), ["4"]);
  assert.deepEqual(await readGuildChanges(join(dir, "missing"), "1"), { rows: [] });
});

test("the displayed member limit is cached and an unreadable one is null", async () => {
  let reads = 0, time = 0;
  const read = createGuildMemberLimitReader(async () => { reads += 1; if (reads > 1) throw new Error("down"); return 40; }, { ttlMs: 10, now: () => time });
  assert.equal(await read(), 40);
  assert.equal(await read(), 40);
  time = 11;
  assert.equal(await read(), null);
  assert.equal(reads, 2);
});

test("without players:read the directory names guild members and nothing about their whereabouts", () => {
  const player = { playerId: "10", actorId: "7", name: "Chani", online: true, lastSeen: "2026-12-28", map: "Survival_1", level: 60, contribution: 900, guildId: "1", roleId: 1 };
  const view = guildRosterOnly({ guilds: [{ id: "1" }], players: [player, { ...player, playerId: "11", guildId: "" }], invites: [{ id: "3" }] });
  assert.deepEqual(view.players, [{ playerId: "10", actorId: "", name: "Chani", online: false, lastSeen: "", map: "", level: 0, contribution: 0, guildId: "1", roleId: 1 }]);
  assert.deepEqual(view.invites, []);
  assert.deepEqual(view.guilds, [{ id: "1" }]);
  assert.deepEqual(guildRosterOnly({ capabilities: { guilds: false } }), { capabilities: { guilds: false } });
});

test("guild writes reject coercion before they can target an unintended character", async () => {
  const db = fakeDb({ roles: { 1: 1 } });
  for (const id of [true, false, [1], "1.0", "1e0", Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(removeGuildMembers(db, 1, [id]), /Invalid player id/);
  }
  await assert.rejects(setGuildMemberRank(db, 1, ["1"], [50]), /Invalid guild rank/);
  await assert.rejects(addGuildMembers(db, 1, "1", 1), /Choose between/);
  for (const value of [true, 5, {}, [], null]) {
    await assert.rejects(editGuild(db, 1, { description: value }), /must be a string/);
  }
  assert.equal(db.ran("remove_guild_members").length, 0);
  assert.equal(db.ran("promote_guild_member").length, 0);
});

test("guild overview invalidation refreshes just the changed database", async () => {
  const db = fakeDb(), other = fakeDb();
  const load = (database) => guildOverview(database, "/nonexistent/audit.log", 100);
  await Promise.all([load(db), load(other)]);
  const before = db.calls.length;
  clearGuildOverview(db);
  await Promise.all([load(db), load(other)]);
  assert.equal(db.calls.length, before * 2);
  assert.equal(other.calls.length, before);
});

test("PostgreSQL commits reviewed guild changes together and rolls back a partial write", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "guild_changes", unavailableLabel: "guild changes" }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.guilds (guild_id bigint primary key, guild_name text unique, guild_description text check(guild_description <> 'invalid'));
      create table dune.guild_members (guild_id bigint references dune.guilds, player_id bigint primary key, role_id smallint);
      insert into dune.guilds values (1, 'Dawn', 'original');
      insert into dune.guild_members values (1, 10, 100), (1, 11, 1), (1, 12, 1);
      create function dune.guilds_get_exclusive_operation_lock() returns void language sql as
        $$select pg_advisory_xact_lock(99)$$;
      create function dune.edit_guild_name(bigint,text,bigint) returns table(out_success boolean) language sql as
        $$update dune.guilds set guild_name=$2 where guild_id=$1 returning true$$;
      create function dune.edit_guild_description(bigint,text,bigint) returns void language sql as
        $$update dune.guilds set guild_description=$2 where guild_id=$1$$;
      create function dune.promote_guild_member(bigint,bigint,smallint) returns void language sql as
        $$update dune.guild_members set role_id=$3 where guild_id=$1 and player_id=$2$$;
      create function dune.demote_guild_member(bigint,bigint,smallint) returns void language sql as
        $$update dune.guild_members set role_id=$3 where guild_id=$1 and player_id=$2$$;
    `);
    const db = pgTransactionalDb(pool);
    const readName = async () => (await pool.query("select guild_name from dune.guilds")).rows[0].guild_name;
    await assert.rejects(editGuild(db, 1, { name: "Dusk", description: "invalid" }), /check constraint/i);
    assert.equal(await readName(), "Dawn");
    await editGuild(db, 1, { name: "Dusk", description: "updated" });
    assert.equal(await readName(), "Dusk");
    const ranks = async () => (await pool.query("select role_id from dune.guild_members order by player_id")).rows.map((row) => row.role_id);
    await assert.rejects(setGuildMemberRank(db, 1, ["11", "10"], 50), /guild leader/);
    assert.deepEqual(await ranks(), [100, 1, 1]);
    const result = await setGuildMemberRank(db, 1, ["11", "12", "11"], 50);
    assert.deepEqual(result.playerIds, ["11", "12"]);
    assert.deepEqual(await ranks(), [100, 50, 50]);
  });
});
