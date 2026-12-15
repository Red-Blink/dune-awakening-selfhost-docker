import test from "node:test";
import assert from "node:assert/strict";
import { playerInventory, repairGear, updateInventoryItem, updateTableRow } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

// Fork issue #1646 (part of #1615): edit follows the give rule. A give stores a grade only where an item
// takes one (0 to 5) and a durability only where the game's item table gives the item one; the inventory
// edit must not be a way round that ("edit my granite to grade 5"). One rule, the same functions as the
// give: itemTakesGrade, the grade range, the durability table. An UNCHANGED old value may stay, so a row
// stored before the rule can still be edited (its stack size) and cleared (grade 0); nothing already
// stored is rewritten.
// Real PostgreSQL, the same player fixture as the player give parity test.
const PLAYER_ACTOR = 123;
const BACKPACK = 9001;
const FULL = '{"FItemStackAndDurabilityStats":[[],{"MaxDurability":100,"DecayedMaxDurability":100,"CurrentDurability":100}]}';
const NONE = '{"FItemStackAndDurabilityStats":[[],{"DecayedMaxDurability":0}]}';

function withDatabase(t, run) {
  return withIsolatedDatabase(t, {
    namePrefix: "dune_inventory_edit_rule",
    unavailableLabel: "the inventory edit rule integration test"
  }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.actors(id bigint primary key, class text, owner_account_id bigint, properties jsonb);
      create table dune.player_state(id bigint, player_pawn_id bigint, account_id bigint, player_controller_id bigint, online_status text, character_name text);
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
      insert into dune.player_state values (5, ${PLAYER_ACTOR}, 44, 55, 'Offline', 'Tester');
      insert into dune.inventories (id, actor_id, inventory_type, max_item_count) values (${BACKPACK}, ${PLAYER_ACTOR}, 0, 40);
    `);
    return run(pool);
  });
}

let slot = 0;
async function addItem(pool, templateId, { grade = 0, stack = 10, stats = NONE } = {}) {
  const { rows } = await pool.query(
    "insert into dune.items (inventory_id, template_id, stack_size, quality_level, position_index, stats) values ($1, $2, $3, $4, $5, $6::jsonb) returning id::int as id",
    [BACKPACK, templateId, stack, grade, slot += 1, stats]);
  return rows[0].id;
}
const row = async (pool, id) => (await pool.query("select template_id as template, quality_level::int as grade, stack_size::int as stack, stats from dune.items where id = $1", [id])).rows[0];
const currentDurability = (r) => r.stats.FItemStackAndDurabilityStats[1].CurrentDurability;
const rowIdOf = (id) => JSON.stringify({ pk: { id } });

// The two routes that can write a grade on an existing item: the inventory edit and the generic row update.
const ROUTES = [
  ["the inventory edit", (db, id, values) => updateInventoryItem(db, PLAYER_ACTOR, id, values)],
  ["the generic row update", (db, id, values) => updateTableRow(db, "dune", "items", rowIdOf(id), values)]
];

for (const [path, edit] of ROUTES) {
  test(`real PostgreSQL: ${path}: a resource cannot be edited to grade 5 (nothing is written)`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      const id = await addItem(pool, "ScrapMetal");
      await assert.rejects(() => edit(db, id, { quality_level: 5 }), /takes no grade/i);
      await assert.rejects(() => edit(db, id, { quality_level: "3" }), /takes no grade/i);
      assert.equal((await row(pool, id)).grade, 0);
    });
  });

  test(`real PostgreSQL: ${path}: a sword can be edited to grade 3, and a grade above 5 is refused`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      const id = await addItem(pool, "AtreLMG1", { stats: FULL });
      await edit(db, id, { quality_level: 3 });
      assert.equal((await row(pool, id)).grade, 3);
      for (const grade of [6, 1000000, -1]) await assert.rejects(() => edit(db, id, { quality_level: grade }), /grade/i);
      assert.equal((await row(pool, id)).grade, 3);
    });
  });

  test(`real PostgreSQL: ${path}: an old granite already at grade 5 can change its stack size, keep its grade, or be cleared to 0`, async (t) => {
    await withDatabase(t, async (pool) => {
      const db = pgTransactionalDb(pool);
      const id = await addItem(pool, "ScrapMetal", { grade: 5 });
      await edit(db, id, { stack_size: 9 });
      assert.deepEqual({ ...await row(pool, id), stats: undefined }, { template: "ScrapMetal", grade: 5, stack: 9, stats: undefined });
      await edit(db, id, { stack_size: 8, quality_level: 5 });
      assert.deepEqual({ ...await row(pool, id), stats: undefined }, { template: "ScrapMetal", grade: 5, stack: 8, stats: undefined });
      await edit(db, id, { quality_level: 0 });
      assert.equal((await row(pool, id)).grade, 0);
      await assert.rejects(() => edit(db, id, { quality_level: 5 }), /takes no grade/i);
    });
  });
}

test("real PostgreSQL: the inventory edit refuses a current durability on an item the table gives none, but keeps an unchanged old value", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    // An old row from before #1634: a resource stored with 100/100 durability.
    const id = await addItem(pool, "ScrapMetal", { stats: FULL });
    await assert.rejects(() => updateInventoryItem(db, PLAYER_ACTOR, id, { current_durability: 50 }), /no durability/i);
    assert.equal(currentDurability(await row(pool, id)), 100);
    await updateInventoryItem(db, PLAYER_ACTOR, id, { current_durability: 100, stack_size: 7 });
    assert.equal((await row(pool, id)).stack, 7);
  });
});

test("real PostgreSQL: the inventory edit lets a durable item's current durability change within its stored maximum", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "AtreLMG1", { stats: FULL });
    await updateInventoryItem(db, PLAYER_ACTOR, id, { current_durability: 60 });
    assert.equal(currentDurability(await row(pool, id)), 60);
    await assert.rejects(() => updateInventoryItem(db, PLAYER_ACTOR, id, { current_durability: 150 }), /durability/i);
    assert.equal(currentDurability(await row(pool, id)), 60);
  });
});

test("real PostgreSQL: the player inventory rows say whether an item takes a grade and a durability (the edit cell reads it)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await addItem(pool, "ScrapMetal");
    await addItem(pool, "AtreLMG1", { stats: FULL });
    const { rows } = await playerInventory(db, PLAYER_ACTOR);
    const by = Object.fromEntries(rows.map((r) => [r.template_id, [r.takes_grade, r.takes_durability]]));
    assert.deepEqual(by, { ScrapMetal: [false, false], AtreLMG1: [true, true] });
  });
});

test("real PostgreSQL: the inventory edit does not judge an item id the shipped catalog does not know (a newer game build)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "FutureBuildItem_Xyz", { stats: FULL });
    await updateInventoryItem(db, PLAYER_ACTOR, id, { quality_level: 3, current_durability: 60 });
    const after = await row(pool, id);
    assert.equal(after.grade, 3);
    assert.equal(currentDurability(after), 60);
  });
});

// ---- Independent review of #1654 (V3: each finding is a failing test first, on the real database) ----
const record = (extra) => ({ FItemStackAndDurabilityStats: [[], extra] });
const FULL_OBJ = record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 100 });
const NONE_OBJ = record({ DecayedMaxDurability: 0 });
const refusal = (pattern) => (error) => {
  assert.match(error.message, pattern);
  assert.equal(error.statusCode, 400, "a rule refusal is a client error (HTTP 400), like the inventory route");
  return true;
};

// H1: template_id is editable on the generic route, so the grade the row ENDS with is judged against the template it ENDS with.
test("real PostgreSQL: the generic row update cannot turn a graded sword into a resource that keeps its grade (H1)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "AtreLMG1", { grade: 5, stats: FULL });
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: "ScrapMetal" }), refusal(/takes no grade/i));
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: "ScrapMetal", quality_level: 5 }), refusal(/takes no grade/i));
    const after = await row(pool, id);
    assert.deepEqual([after.template, after.grade], ["AtreLMG1", 5], "nothing written");
    // The same request with the grade cleared and no durability is a legitimate re-typing of the row.
    await updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: "ScrapMetal", quality_level: 0, stats: NONE_OBJ });
    const done = await row(pool, id);
    assert.deepEqual([done.template, done.grade], ["ScrapMetal", 0]);
  });
});

test("real PostgreSQL: the generic row update keeps an old row editable when its template does not change (H1)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "ScrapMetal", { grade: 5 });
    await updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: "ScrapMetal", quality_level: 5, stack_size: 4 });
    const after = await row(pool, id);
    assert.deepEqual([after.grade, after.stack], [5, 4]);
  });
});

// H2: stats is editable on the generic route; durability follows the same table rule as the inventory route.
test("real PostgreSQL: the generic row update refuses durability on a resource and on a raised maximum (H2)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const resource = await addItem(pool, "ScrapMetal");
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(resource), { stats: record({ MaxDurability: 9999, DecayedMaxDurability: 9999, CurrentDurability: 9999 }) }), refusal(/no durability/i));
    assert.deepEqual((await row(pool, resource)).stats, JSON.parse(NONE));
    const sword = await addItem(pool, "AtreLMG1", { stats: FULL });
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(sword), { stats: record({ MaxDurability: 9999, DecayedMaxDurability: 9999, CurrentDurability: 9999 }) }), refusal(/durability/i));
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(sword), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 150 }) }), refusal(/durability/i));
    await updateTableRow(db, "dune", "items", rowIdOf(sword), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 60 }) });
    assert.equal(currentDurability(await row(pool, sword)), 60);
  });
});

test("real PostgreSQL: the generic row update keeps old durability values that are not changed, and lets them be cleared (H2)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "ScrapMetal", { stats: FULL });
    await updateTableRow(db, "dune", "items", rowIdOf(id), { stack_size: 6 });
    await updateTableRow(db, "dune", "items", rowIdOf(id), { stack_size: 5, stats: FULL_OBJ });
    assert.equal((await row(pool, id)).stack, 5);
    await updateTableRow(db, "dune", "items", rowIdOf(id), { stats: NONE_OBJ });
    assert.deepEqual((await row(pool, id)).stats, JSON.parse(NONE));
  });
});

test("real PostgreSQL: an id the shipped catalog does not know is not judged on the generic route (H2)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "FutureBuildItem_Xyz", { stats: FULL });
    await updateTableRow(db, "dune", "items", rowIdOf(id), { quality_level: 4, stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 70 }) });
    const after = await row(pool, id);
    assert.equal(after.grade, 4);
    assert.equal(currentDurability(after), 70);
  });
});

// M1: "not judged" is null, so the web keeps full controls for items the API does not judge.
test("real PostgreSQL: the player inventory flags are null for an id the shipped catalog does not know (M1)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    await addItem(pool, "FutureBuildItem_Xyz");
    await addItem(pool, "ScrapMetal");
    const { rows } = await playerInventory(db, PLAYER_ACTOR);
    const by = Object.fromEntries(rows.map((r) => [r.template_id, [r.takes_grade, r.takes_durability]]));
    assert.deepEqual(by, { FutureBuildItem_Xyz: [null, null], ScrapMetal: [false, false] });
  });
});

// M3: the generic route's refusals are HTTP 400, like the inventory route's.
test("real PostgreSQL: refusals on both routes carry statusCode 400 (M3)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "ScrapMetal");
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { quality_level: 5 }), refusal(/takes no grade/i));
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { quality_level: 9 }), refusal(/grade/i));
    await assert.rejects(() => updateInventoryItem(db, PLAYER_ACTOR, id, { quality_level: 5 }), refusal(/takes no grade/i));
  });
});

// M4: the check reads the row with FOR UPDATE in the same transaction as the write.
test("real PostgreSQL: the generic row update locks the row in the same transaction as the write (M4)", async (t) => {
  await withDatabase(t, async (pool) => {
    const base = pgTransactionalDb(pool);
    const calls = [];
    let transactions = 0;
    const recorded = {
      query: (text, values) => { calls.push(String(text).replace(/\s+/g, " ").trim()); return base.query(text, values); },
      transaction: (fn) => { transactions += 1; return base.transaction((tx) => fn({ query: (text, values) => { calls.push(String(text).replace(/\s+/g, " ").trim()); return tx.query(text, values); } })); }
    };
    const id = await addItem(pool, "AtreLMG1", { stats: FULL });
    calls.length = 0;
    await updateTableRow(recorded, "dune", "items", rowIdOf(id), { quality_level: 2 });
    assert.equal(transactions, 1, "the check and the write share one transaction");
    const lock = calls.findIndex((text) => /for update/i.test(text) && /template_id/.test(text));
    const write = calls.findIndex((text) => /^update "dune"\."items" set/i.test(text));
    assert.ok(lock >= 0 && write > lock, "the row is locked and read before it is written: " + JSON.stringify(calls));
  });
});

// L1: an unchanged durability on an item that has none writes nothing into its stats.
test("real PostgreSQL: the inventory edit does not add CurrentDurability 0 to a no-durability item when the value is unchanged (L1)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "ScrapMetal");
    await updateInventoryItem(db, PLAYER_ACTOR, id, { current_durability: 0, stack_size: 7 });
    const after = await row(pool, id);
    assert.equal(after.stack, 7);
    assert.deepEqual(after.stats, JSON.parse(NONE), "stats untouched");
  });
});

// A mixed request is all or nothing.
test("real PostgreSQL: a refused request leaves the other fields in it unchanged (mixed request)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "ScrapMetal", { stack: 10 });
    await assert.rejects(() => updateInventoryItem(db, PLAYER_ACTOR, id, { stack_size: 3, quality_level: 5 }), /takes no grade/i);
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { stack_size: 3, quality_level: 5 }), /takes no grade/i);
    const after = await row(pool, id);
    assert.deepEqual([after.stack, after.grade], [10, 0]);
  });
});

// L2: repair gear does not put durability on an item the table gives none.
test("real PostgreSQL: repair gear leaves old resource rows alone and still repairs a worn sword (L2)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const resource = await addItem(pool, "ScrapMetal", { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 40 }) });
    const plain = await addItem(pool, "ScrapMetal");
    const sword = await addItem(pool, "AtreLMG1", { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 40 }) });
    const before = { resource: (await row(pool, resource)).stats, plain: (await row(pool, plain)).stats };
    const result = await repairGear(db, PLAYER_ACTOR);
    assert.equal(result.repaired, 1);
    assert.deepEqual((await row(pool, resource)).stats, before.resource);
    assert.deepEqual((await row(pool, plain)).stats, before.plain);
    assert.equal(currentDurability(await row(pool, sword)), 100);
  });
});

// ---- Second independent review of #1654 (V3: failing real-database tests first) ----
const durabilityOf = async (pool, id) => (await row(pool, id)).stats.FItemStackAndDurabilityStats[1];

// Hole A: DecayedMaxDurability is judged even when MaxDurability is set.
test("real PostgreSQL: the generic row update does not let the decayed maximum be raised (review 1A)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "AtreLMG1", { stats: record({ MaxDurability: 100, DecayedMaxDurability: 80, CurrentDurability: 80 }) });
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 9999, CurrentDurability: 100 }) }), refusal(/durability/i));
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 90, CurrentDurability: 80 }) }), refusal(/durability/i));
    assert.equal((await durabilityOf(pool, id)).DecayedMaxDurability, 80, "nothing written");
    // Unchanged and lowered values stay allowed.
    await updateTableRow(db, "dune", "items", rowIdOf(id), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 60, CurrentDurability: 50 }) });
    assert.equal((await durabilityOf(pool, id)).DecayedMaxDurability, 60);
  });
});

// Hole B: the 100 floor is only for a row that holds no stored maximum.
test("real PostgreSQL: a stored maximum below 100 cannot be raised to 100, a row with none can (review 1B)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const low = await addItem(pool, "AtreLMG1", { stats: record({ MaxDurability: 50, DecayedMaxDurability: 50, CurrentDurability: 50 }) });
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(low), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 100 }) }), refusal(/durability/i));
    await assert.rejects(() => updateInventoryItem(db, PLAYER_ACTOR, low, { current_durability: 100 }), /durability/i);
    await updateTableRow(db, "dune", "items", rowIdOf(low), { stats: record({ MaxDurability: 40, DecayedMaxDurability: 40, CurrentDurability: 30 }) });
    assert.equal((await durabilityOf(pool, low)).MaxDurability, 40);
    const none = await addItem(pool, "AtreLMG1", { stats: NONE_OBJ });
    await updateTableRow(db, "dune", "items", rowIdOf(none), { stats: FULL_OBJ });
    assert.equal((await durabilityOf(pool, none)).MaxDurability, 100);
  });
});

// Item 2: DecayedDurability is a durability key the repo itself writes and reads (repair gear), so it counts.
test("real PostgreSQL: DecayedDurability counts as durability on a no-durability item and is capped on a durable one (review 2)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const resource = await addItem(pool, "ScrapMetal");
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(resource), { stats: record({ DecayedMaxDurability: 0, DecayedDurability: 50 }) }), refusal(/no durability/i));
    const sword = await addItem(pool, "AtreLMG1", { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 100, DecayedDurability: 100 }) });
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(sword), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 100, DecayedDurability: 5000 }) }), refusal(/durability/i));
    await updateTableRow(db, "dune", "items", rowIdOf(sword), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 70, DecayedDurability: 70 }) });
    assert.equal((await durabilityOf(pool, sword)).DecayedDurability, 70);
  });
});

// Item 3: an empty template_id is refused, not written.
test("real PostgreSQL: the generic row update refuses an empty or null template_id (review 3)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "ScrapMetal");
    for (const bad of ["", "   ", null]) {
      await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: bad }), refusal(/template/i));
    }
    assert.equal((await row(pool, id)).template, "ScrapMetal");
  });
});

// Item 4: a junk grade is a 400 on both routes, never reaching the database.
test("real PostgreSQL: a junk grade is HTTP 400 on both routes, even next to an unchanged value (review 4)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const sword = await addItem(pool, "AtreLMG1", { grade: 0, stats: FULL });
    const resource = await addItem(pool, "ScrapMetal");
    for (const id of [sword, resource]) {
      for (const bad of ["", null, true, [5], [0], "abc", 2.5, {}]) {
        await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { quality_level: bad }), refusal(/grade/i), "generic route: " + JSON.stringify(bad));
        await assert.rejects(() => updateInventoryItem(db, PLAYER_ACTOR, id, { quality_level: bad }), refusal(/grade/i), "inventory route: " + JSON.stringify(bad));
      }
    }
    // A plain number or numeric string is still fine.
    await updateInventoryItem(db, PLAYER_ACTOR, sword, { quality_level: "2" });
    assert.equal((await row(pool, sword)).grade, 2);
  });
});

// ---- Round-2 review of #1654 (V3: failing real-database tests first) ----
// Template laundering: a template change never takes its caps from the old row's stats.
test("real PostgreSQL: re-typing a row through an unjudged id cannot launder a raised durability back onto a judged item (round 2, 1)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "AtreLMG1", { stats: FULL });
    // Step 1: the new id is unknown to the catalog, so its stats are not judged (as before).
    await updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: "FutureBuildItem_Xyz", stats: record({ MaxDurability: 9999, DecayedMaxDurability: 9999, CurrentDurability: 9999 }) });
    // Step 2: going back to a judged id must not accept the 9999 record just because it is what the row holds.
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: "AtreLMG1" }), refusal(/durability/i));
    assert.equal((await row(pool, id)).template, "FutureBuildItem_Xyz", "nothing written");
    // The same step with a legitimate record works, and a crafted maximum is not carried across a template change either.
    await updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: "AtreLMG1", stats: FULL_OBJ });
    assert.equal((await row(pool, id)).template, "AtreLMG1");
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: "FutureBuildItem_Xyz" }).then(() => updateTableRow(db, "dune", "items", rowIdOf(id), { template_id: "AtreLMG1", stats: record({ MaxDurability: 150, DecayedMaxDurability: 150, CurrentDurability: 150 }) })), refusal(/durability/i));
  });
});

// The four durability values must be numbers.
test("real PostgreSQL: durability values in stats must be numbers, and a string is not an unchanged number (round 2, 2)", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const sword = await addItem(pool, "AtreLMG1", { stats: FULL });
    const resource = await addItem(pool, "ScrapMetal");
    for (const bad of [true, "60", "100", [60], null, {}]) {
      await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(sword), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: bad }) }), refusal(/number/i), "durable item: " + JSON.stringify(bad));
    }
    for (const bad of [true, "0", [0]]) {
      await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(resource), { stats: record({ DecayedMaxDurability: 0, CurrentDurability: bad }) }), refusal(/number|durability/i), "no-durability item: " + JSON.stringify(bad));
    }
    assert.equal(currentDurability(await row(pool, sword)), 100, "nothing written");
    await updateTableRow(db, "dune", "items", rowIdOf(sword), { stats: record({ MaxDurability: 100, DecayedMaxDurability: 100, CurrentDurability: 60 }) });
    assert.equal(currentDurability(await row(pool, sword)), 60);
  });
});

test("a different spelling of a catalog resource still cannot take a grade or durability", async (t) => {
  await withDatabase(t, async (pool) => {
    const db = pgTransactionalDb(pool);
    const id = await addItem(pool, "scrapmetal");
    await assert.rejects(() => updateInventoryItem(db, PLAYER_ACTOR, id, { quality_level: 5 }), refusal(/takes no grade/i));
    await assert.rejects(() => updateTableRow(db, "dune", "items", rowIdOf(id), { stats: FULL_OBJ }), refusal(/no durability/i));
    assert.equal((await row(pool, id)).grade, 0);
  });
});
