// A pending link request of one Discord user must not stop another user, or the
// character's own user, from linking the same character. Runs against a real
// PostgreSQL because the rule lives in an index.
import assert from "node:assert/strict";
import test from "node:test";
import { consumePendingLink, createPendingLink, migrateDiscordAdapterSchema } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const FUTURE = () => new Date(Date.now() + 5 * 60 * 1000).toISOString();

test("real PostgreSQL: two users can hold a pending link for the same character, and each verifies only their own", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_pending_links" }, async (pool) => {
    await pool.query("create schema if not exists dune");
    const db = pgTransactionalDb(pool);
    await migrateDiscordAdapterSchema(db);

    assert.equal(await createPendingLink(db, "attacker", "42", "Chani", "ACP-AAAAAA", FUTURE()), true);
    // Before the fix this second request hit a unique index on the character and failed.
    assert.equal(await createPendingLink(db, "owner-of-chani", "42", "Chani", "ACP-BBBBBB", FUTURE()), true);
    assert.equal((await pool.query("select count(*)::int as n from dune.discord_pending_links where player_controller_id = '42'")).rows[0].n, 2);

    assert.equal(await consumePendingLink(db, "attacker", "ACP-BBBBBB"), null, "a code is bound to the user it was made for");
    const own = await consumePendingLink(db, "owner-of-chani", "ACP-BBBBBB");
    assert.equal(own.player_controller_id, "42");
    assert.ok(await consumePendingLink(db, "attacker", "ACP-AAAAAA"));
  });
});

test("real PostgreSQL: the migration removes the old per-character unique index and can run again", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_pending_links_mig" }, async (pool) => {
    await pool.query("create schema if not exists dune");
    const db = pgTransactionalDb(pool);
    await migrateDiscordAdapterSchema(db);
    // What an earlier build left behind.
    await pool.query("create unique index discord_pending_links_player_controller_id_uidx on dune.discord_pending_links (player_controller_id)");
    await assert.rejects(
      () => pool.query(`insert into dune.discord_pending_links (code, discord_user_id, player_controller_id, character_name, expires_at)
        values ('a', 'u1', '7', 'X', now() + interval '5 minutes'), ('b', 'u2', '7', 'X', now() + interval '5 minutes')`),
      /duplicate key/
    );

    await migrateDiscordAdapterSchema(db);
    await migrateDiscordAdapterSchema(db);
    const indexes = (await pool.query("select indexname from pg_indexes where tablename = 'discord_pending_links'")).rows.map((row) => row.indexname);
    assert.ok(!indexes.includes("discord_pending_links_player_controller_id_uidx"), indexes.join(","));
    // One pending request per user stays enforced.
    assert.ok(indexes.includes("discord_pending_links_discord_user_id_uidx"), indexes.join(","));
    await pool.query(`insert into dune.discord_pending_links (code, discord_user_id, player_controller_id, character_name, expires_at)
      values ('a', 'u1', '7', 'X', now() + interval '5 minutes'), ('b', 'u2', '7', 'X', now() + interval '5 minutes')`);
    await assert.rejects(
      () => pool.query(`insert into dune.discord_pending_links (code, discord_user_id, player_controller_id, character_name, expires_at)
        values ('c', 'u1', '8', 'Y', now() + interval '5 minutes')`),
      /duplicate key/
    );
  });
});
