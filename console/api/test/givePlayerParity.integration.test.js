import test from "node:test";
import assert from "node:assert/strict";
import { giveItemToPlayer, giveItemToStorage } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

// Characterisation tests: the player path next to the Storage path.
// Real PostgreSQL. The player's backpack is an inventory like a container's, so
// the Storage give (raw actor id) and the player give can be pointed at the same
// one. For the same item and grade the stored rows are the same, apart from the
// differences listed below, which this file pins on purpose: nobody has decided
// them yet, and a later change to them has to change these tests.
//
// KNOWN DIFFERENCE 1 (today): the Storage give writes volume_override from the volume in the request (NULL when the
// request carries none, even for an item that has a catalog volume), the player give does not write the column at all.
// KNOWN DIFFERENCE 2 (today): the default grade is 0 on the Storage give and 1 on the
// player give; the tests below pass the grade explicitly.
// KNOWN DIFFERENCE 3 (found by the first run of this file): for a resource the player give writes the durability
// stats 100/100 and an empty FCustomizationStats; the Storage give writes the same empty FCustomizationStats and an
// empty durability pair (for clothing and weapons it also writes 100/100; not covered here).
// KNOWN DIFFERENCE 4 (today): the Storage give accepts a grade above 5 (its limit is 1000000), the player give
// refuses it.
// Each pin may legitimately change: a change to one of these values is allowed, and the test is then updated with it.
const PLAYER_ACTOR = 123;
const BACKPACK = 9001;

function withDatabase(t, run) {
  return withIsolatedDatabase(t, {
    namePrefix: "dune_give_player_parity",
    unavailableLabel: "the player give parity integration test"
  }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.actors(id bigint primary key, class text, owner_account_id bigint, properties jsonb);
      create table dune.player_state(id bigint, player_pawn_id bigint, account_id bigint, player_controller_id bigint, online_status text);
      create table dune.inventories (
        id bigint primary key,
        actor_id bigint not null,
        inventory_type integer not null default 0,
        max_item_count integer not null,
        max_item_volume real not null default 0
      );
      create table dune.items (
        id bigint generated always as identity primary key,
        inventory_id bigint not null references dune.inventories(id) on delete cascade,
        template_id text not null,
        stack_size bigint not null check (stack_size > 0),
        quality_level bigint not null default 0,
        position_index bigint not null check (position_index >= 0),
        stats jsonb not null,
        volume_override real
      );
      insert into dune.actors values (${PLAYER_ACTOR}, 'PlayerCharacter', 44, '{}'::jsonb);
      insert into dune.player_state values (5, ${PLAYER_ACTOR}, 44, 55, 'Offline');
      insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (${BACKPACK}, ${PLAYER_ACTOR}, 0, 40);
    `);
    return run(pool);
  });
}

// The stats of a row without the durability object (the one value the two paths differ on, pinned separately).
const withoutDurability = (statsText) => { const stats = JSON.parse(statsText); delete stats.FItemStackAndDurabilityStats; return stats; };

async function shape(pool, { withVolume = false, withStats = false } = {}) {
  const { rows } = await pool.query(
    `select template_id, stack_size::text as stack_size, quality_level::text as quality_level
            ${withStats ? ", stats::text as stats" : ""}
            ${withVolume ? ", volume_override::text as volume_override" : ""}
       from dune.items where inventory_id = $1
      order by template_id, stack_size, position_index`, [BACKPACK]);
  return rows;
}

const empty = (pool) => pool.query("delete from dune.items where inventory_id = $1", [BACKPACK]);

const CASES = [
  { name: "one stack", request: { templateId: "ScrapMetal", quantity: 25, quality: 3 }, rows: 1 },
  // The catalog stack size of ScrapMetal is 500, so 4000 is 8 stacks. If that catalog entry changes, `rows` fails first.
  { name: "a quantity that needs more than one stack", request: { templateId: "ScrapMetal", quantity: 4000, quality: 3 }, rows: 8 }
];

for (const { name, request, rows } of CASES) {
  test(`real PostgreSQL: player give and Storage give store the same rows for ${name}`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      await giveItemToPlayer(db, PLAYER_ACTOR, request);
      const viaPlayer = await shape(pool, { withStats: true });
      assert.equal(viaPlayer.length, rows, "the player path stored the expected number of stacks");
      await empty(pool);
      await giveItemToStorage(db, PLAYER_ACTOR, request);
      const viaStorage = await shape(pool, { withStats: true });
      // Template, stack size, quality and stats (apart from the durability object, see KNOWN DIFFERENCE 3) are the same.
      const compare = (list) => list.map((row) => ({ ...row, stats: withoutDurability(row.stats) }));
      assert.deepEqual(compare(viaStorage), compare(viaPlayer), "same item, same grade: same stored rows");
    });
  });
}

test("real PostgreSQL: KNOWN DIFFERENCE 3: the player give stores 100/100 durability stats, the Storage give stores none", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 25, quality: 3 });
    const viaPlayer = (await shape(pool, { withStats: true })).map((row) => JSON.parse(row.stats));
    await empty(pool);
    await giveItemToStorage(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 25, quality: 3 });
    const viaStorage = (await shape(pool, { withStats: true })).map((row) => JSON.parse(row.stats));
    const note = "KNOWN DIFFERENCE 3 (see the header of this file): this pins today's value; if the game's real value is settled, change it here with the code";
    assert.deepEqual(viaPlayer, [{ FCustomizationStats: [[], {}], FItemStackAndDurabilityStats: [[], { MaxDurability: 100, CurrentDurability: 100, DecayedMaxDurability: 100 }] }], note);
    assert.deepEqual(viaStorage, [{ FCustomizationStats: [[], {}], FItemStackAndDurabilityStats: [[], {}] }], note);
  });
});

test("real PostgreSQL: KNOWN DIFFERENCE 1: the Storage give writes volume_override, the player give leaves it unset", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 25, quality: 3 });
    const viaPlayer = (await shape(pool, { withVolume: true })).map((row) => row.volume_override);
    await empty(pool);
    await giveItemToStorage(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 25, quality: 3, itemVolume: 0.5 });
    const viaStorage = (await shape(pool, { withVolume: true })).map((row) => row.volume_override);
    assert.deepEqual(viaPlayer, [null], "the player give never writes volume_override");
    assert.deepEqual(viaStorage, ["0.5"], "the Storage give records the volume it was given");
  });
});

test("real PostgreSQL: KNOWN DIFFERENCE 2: the default grade is 1 for a player give and 0 for a Storage give", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 5 });
    const viaPlayer = (await shape(pool)).map((row) => row.quality_level);
    await empty(pool);
    await giveItemToStorage(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 5 });
    const viaStorage = (await shape(pool)).map((row) => row.quality_level);
    assert.deepEqual(viaPlayer, ["1"]);
    assert.deepEqual(viaStorage, ["0"]);
  });
});

for (const [label, request] of [["one stack", { templateId: "ScrapMetal", quantity: 25, quality: 3 }], ["several stacks", { templateId: "ScrapMetal", quantity: 4000, quality: 3 }]]) {
  test(`real PostgreSQL: a failure right after the first inserted row rolls the player give back completely (${label})`, async (t) => {
    await withDatabase(t, async (pool) => {
      const real = pgTransactionalDb(pool);
      let fired = false;
      const failing = {
        query: real.query,
        transaction: (fn) => real.transaction(async (tx) => fn({
          query: async (text, values) => {
            if (fired) throw new Error("injected failure after an inserted row");
            const result = await tx.query(text, values);
            if (/insert\s+into\s+dune\.items/i.test(String(text))) { fired = true; throw new Error("injected failure after an inserted row"); }
            return result;
          }
        }))
      };
      await assert.rejects(() => giveItemToPlayer(failing, PLAYER_ACTOR, request), /injected failure after an inserted row/);
      assert.equal(fired, true, "the failure was injected after an insert statement");
      assert.deepEqual(await shape(pool), [], "a failed give leaves no partial rows");
    });
  });
}

test("real PostgreSQL: KNOWN DIFFERENCE 4: the player give refuses a grade above 5, the Storage give accepts one", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await assert.rejects(() => giveItemToPlayer(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 1, quality: 6 }), /grade/i);
    await giveItemToStorage(db, PLAYER_ACTOR, { templateId: "ScrapMetal", quantity: 1, quality: 6 });
    assert.deepEqual((await shape(pool)).map((row) => row.quality_level), ["6"]);
  });
});
