import test from "node:test";
import assert from "node:assert/strict";
import { listPlayers } from "../src/duneDb.js";
import { withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

test("roster badges count distinct controllers within each status, even with stale pawns", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_player_counts" }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.actors (id bigint, owner_account_id bigint, class text, map text, partition_id bigint);
      create table dune.accounts (id bigint, "user" text, funcom_id text);
      create table dune.player_state (
        account_id bigint, player_controller_id bigint, character_name text, online_status text, last_seen timestamptz
      );
      insert into dune.accounts select i, lpad(i::text,16,'0'), '' from generate_series(1,4) i;
      insert into dune.actors select i, i, 'PlayerCharacter', 'Demo', 1 from generate_series(1,4) i;
      insert into dune.player_state values
        (1, 10, 'Test Current', 'Online', now()),
        (2, 10, 'Test Stale', 'Offline', now() - interval '3 weeks'),
        (3, 11, 'Test Banned', 'Offline', null),
        (4, 12, 'Other', 'Offline', now());
    `);
    const bannedFlsIds = ["0000000000000003"];
    for (const q of ["", "Test"]) {
      for (const inactiveWeeks of [null, 1]) {
        const options = { q, inactiveWeeks, bannedFlsIds };
        const roster = await listPlayers(pool, options);
        assert.equal(roster.totalPlayers, 3);
        for (const status of ["all", "online", "offline", "banned"]) {
          const listed = await listPlayers(pool, { ...options, status });
          assert.equal(roster.statusCounts[status], listed.rows.length, status);
          assert.deepEqual(listed.statusCounts, roster.statusCounts);
        }
      }
    }
  });
});
