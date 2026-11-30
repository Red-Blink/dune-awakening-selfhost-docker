// A player may read only their own character on the /api/players/<id> routes,
// where <id> is a character actor id. Actor id, account id and FLS id all
// differ here, and one character's account id equals another's actor id.
import test from "node:test";
import assert from "node:assert/strict";

import { GENERIC_ERROR_MESSAGE } from "../src/errorDisclosure.js";
import { startDiscordConsole } from "../test-support/discordConsole.js";
import { databaseUrl, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const SCHEMA = `
  create schema dune;
  create table dune.actors (id bigint primary key, class text, map text, partition_id bigint, owner_account_id bigint);
  create table dune.player_state (
    id bigint, account_id bigint, player_controller_id bigint, player_pawn_id bigint,
    character_name text, online_status text default 'Offline'
  );
  create table dune.accounts (id bigint primary key, "user" text, funcom_id text, platform_id text, platform_name text);
  create table dune.discord_player_links (discord_user_id text primary key, player_controller_id text unique);
  create table dune.guilds (guild_id bigint primary key, guild_name text);
  create table dune.guild_members (guild_id bigint, player_id bigint);
`;

const USER = "222222222222222201";
const DUNCAN = { pawn: 21, controller: 11, account: 100, fls: "ABCDEF0123456789" };
// No FLS id, and an account id that is also Gurney's actor id.
const THUFIR = { pawn: 31, controller: 13, account: 22, fls: "" };
const GURNEY = { pawn: 22, controller: 12, account: 200, fls: "FEDCBA9876543210" };

async function seed(pool) {
  await pool.query(SCHEMA);
  for (const [name, player] of [["Duncan", DUNCAN], ["Thufir", THUFIR], ["Gurney", GURNEY]]) {
    await pool.query("insert into dune.actors values ($1, 'BP_PlayerCharacter_C', 'Hagga', 1, $2)", [player.pawn, player.account]);
    await pool.query("insert into dune.player_state values ($1, $2, $3, $4, $5)", [player.pawn, player.account, player.controller, player.pawn, name]);
    await pool.query("insert into dune.accounts values ($1, $2, $3, '', '')", [player.account, player.fls, `${name}#0001`]);
  }
}

test("a player reads their own character and no other, by actor id", { timeout: 120000 }, async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "player_own_record", unavailableLabel: "the own-record test" }, async (pool, database) => {
    await seed(pool);
    const consoleUnderTest = await startDiscordConsole({ env: { ADMIN_DATABASE_URL: databaseUrl(database) } });
    try {
      for (const own of [DUNCAN, THUFIR]) {
        await pool.query("delete from dune.discord_player_links");
        await pool.query("insert into dune.discord_player_links values ($1, $2)", [USER, String(own.controller)]);
        const session = await consoleUnderTest.signIn();
        for (const suffix of ["", "/currency"]) {
          const mine = await consoleUnderTest.get(`/api/players/${own.pawn}${suffix}`, session);
          assert.equal(mine.status, 200, `own actor id ${own.pawn}${suffix}: ${await mine.text()}`);
          for (const id of [GURNEY.pawn, own.account, own.fls].filter(Boolean)) {
            const response = await consoleUnderTest.get(`/api/players/${id}${suffix}`, session);
            assert.equal(response.status, 403, `${own.pawn} must not read /api/players/${id}${suffix}: ${await response.text()}`);
          }
        }
      }
    } finally {
      await consoleUnderTest.stop();
    }
  });
});

test("a player's list totals count only their own player and guild", { timeout: 120000 }, async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "player_own_totals", unavailableLabel: "the own-totals test" }, async (pool, database) => {
    await seed(pool);
    await pool.query("insert into dune.guilds values (1, 'Atreides'), (2, 'Harkonnen'), (3, 'Corrino')");
    await pool.query("insert into dune.guild_members values (1, $1), (2, $2)", [DUNCAN.controller, GURNEY.controller]);
    await pool.query("insert into dune.discord_player_links values ($1, $2)", [USER, String(DUNCAN.controller)]);
    const consoleUnderTest = await startDiscordConsole({ env: { ADMIN_DATABASE_URL: databaseUrl(database) } });
    try {
      const session = await consoleUnderTest.signIn();
      const read = async (path) => (await consoleUnderTest.get(path, session)).json();
      const players = await read("/api/players");
      assert.equal(players.rows.length, 1, JSON.stringify(players));
      assert.equal(players.totalPlayers, 1);
      const guilds = await read("/api/guilds");
      assert.deepEqual(guilds.rows.map((row) => row.guild_name), ["Atreides"], JSON.stringify(guilds));
      assert.equal(guilds.totalGuilds, 1);
      // Other tiers keep the server-wide totals.
      consoleUnderTest.discord.tier = "moderator";
      const moderator = await consoleUnderTest.signIn();
      assert.equal((await (await consoleUnderTest.get("/api/players", moderator)).json()).totalPlayers, 3);
      assert.equal((await (await consoleUnderTest.get("/api/guilds", moderator)).json()).totalGuilds, 3);
    } finally {
      await consoleUnderTest.stop();
    }
  });
});

test("tiers below admin get generic text for a database error", { timeout: 120000 }, async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "player_db_error", unavailableLabel: "the error-text test" }, async (pool, database) => {
    await seed(pool);
    // A player's own-record lookup now fails, and so does any player list.
    await pool.query("drop table dune.discord_player_links");
    await pool.query("drop table dune.accounts");
    await pool.query("create view dune.accounts as select (1/0)::bigint as id, ''::text as \"user\", ''::text as funcom_id, ''::text as platform_id, ''::text as platform_name");
    const consoleUnderTest = await startDiscordConsole({ env: { ADMIN_DATABASE_URL: databaseUrl(database) } });
    try {
      for (const [tier, path] of [["player", "/api/players"], ["player", `/api/players/${DUNCAN.pawn}`], ["moderator", "/api/players"]]) {
        consoleUnderTest.discord.tier = tier;
        const response = await consoleUnderTest.get(path, await consoleUnderTest.signIn());
        const text = await response.text();
        assert.equal(response.status, 500, `${tier} ${path}: ${text}`);
        assert.equal(JSON.parse(text).error, GENERIC_ERROR_MESSAGE, `${tier} ${path}: ${text}`);
        assert.doesNotMatch(text, /discord_player_links|division by zero/);
      }
      assert.match(consoleUnderTest.logs(), /discord_player_links/);
      consoleUnderTest.discord.tier = "admin";
      const admin = await consoleUnderTest.get("/api/players", await consoleUnderTest.signIn());
      assert.match(await admin.text(), /division by zero/);
    } finally {
      await consoleUnderTest.stop();
    }
  });
});

