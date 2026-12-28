import assert from "node:assert/strict";
import test from "node:test";
import { arrivalAugments, captureArrivalProfile } from "../src/services/arrivalProfile.js";
import { withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const current = "9007199254740993";
const archived = "9007199254740992";

test("arrival inventory retains unusual rolls for review without exposing private fields", () => {
  assert.equal(arrivalAugments({}), null);
  const data = {
    AppliedAugments: [{ Name: "Insulation" }, "Repair"],
    AppliedAugmentQualities: [4, 1],
    AppliedAugmentRollData: [{ StatRolls: [1.5, "invalid"] }, { StatRolls: [0] }]
  };
  assert.deepEqual(arrivalAugments({ FAugmentedItemStats: [null, data] }), [
    { name: "Insulation", grade: 4, rolls: [1.5, null], review: true },
    { name: "Repair", grade: 1, rolls: [0], review: false }
  ]);
  const truncated = new Set();
  data.AppliedAugmentRollData[1].StatRolls = Array(25).fill(1);
  assert.equal(arrivalAugments({ FAugmentedItemStats: [null, data] }, truncated)[1].rolls.length, 24);
  assert.deepEqual([...truncated], ["inventory"]);
});

test("arrival profiles use only the active state and its own pawn, balances and progression", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "arrival_profile" }, async (pool) => {
    await pool.query(`
      create schema dune;
      create table dune.player_state (id bigint primary key, account_id bigint, character_state text,
        character_name text, player_controller_id bigint, player_pawn_id bigint);
      insert into dune.player_state values
        (${archived}, 1, 'Deleted', 'Retired', 2, 3),
        (${current}, 1, 'Active', 'Pilot', 4, 5),
        (42, 6, 'Active', 'Incomplete', 10, 11);
      create table dune.actors (id bigint primary key, properties jsonb);
      insert into dune.actors values (3, '{}'), (5, '{"TechKnowledgePlayerComponent":{"m_TechKnowledge":{"m_TechKnowledgeData":[
        {"ItemKey":"RCP_AssaultRifleRecipe","UnlockedState":"Purchased"},
        {"ItemKey":"Hidden","UnlockedState":"NotPurchased"}]}}}');
      create table dune.player_virtual_currency_balances (player_controller_id bigint, currency_id text, balance bigint);
      insert into dune.player_virtual_currency_balances values (4,'Solaris',9007199254740997),(2,'Solaris',11),(4,'HouseCredit',42);
      create table dune.actor_fgl_entities (actor_id bigint, entity_id bigint, slot_name text);
      create table dune.fgl_entities (entity_id bigint, components jsonb);
      insert into dune.actor_fgl_entities values (5,15,'DuneCharacter'),(3,13,'DuneCharacter');
      create table dune.inventories (id bigint, actor_id bigint, inventory_type int);
      insert into dune.inventories values (90,5,0),(91,5,1),(92,5,15),(93,5,30),(94,5,14),(95,3,0);
      create table dune.items (id bigint generated always as identity, inventory_id bigint,
        template_id text, stack_size bigint, stats jsonb);
      insert into dune.items (inventory_id,template_id,stack_size,stats) values
        (90,'SolarisCoin',9007199254740995,null), (90,'SolarisCoin',2,null),
        (91,'Helmet',1,'{"private":"not exported","FAugmentedItemStats":[null,{"AppliedAugments":["Seal"],
          "AppliedAugmentQualities":[3],"AppliedAugmentRollData":[{"StatRolls":[1.25]}]}]}'),
        (92,'Knife',1,null), (93,'Plan',4,null), (94,'Emote',1,null), (95,'SolarisCoin',9999,null);
    `);
    await pool.query("insert into dune.fgl_entities values (15,$1)", [{
      FLevelComponent: [null, { TotalXPEarned: 440, ModuleData: {
        '(TagName="Skills.Custom.Marker")': { SkillPointsSpent: 2 },
        '(TagName="Skills.Custom.Empty")': { SkillPointsSpent: 0 }
      } }]
    }]);
    const tx = await pool.connect();
    try {
      await tx.query("begin read only");
      assert.equal(await captureArrivalProfile(tx, archived), null);
      assert.equal(await captureArrivalProfile(tx, "42"), null);
      const profile = await captureArrivalProfile(tx, current);
      assert.equal(profile.name, "Pilot");
      assert.equal(profile.level, 3);
      assert.equal(profile.xp, "440");
      assert.deepEqual(profile.wallet, [
        { currency: "House Credit", balance: "42" }, { currency: "Solari Credit", balance: "9007199254740997" }
      ]);
      assert.equal(profile.coins, "9007199254740997");
      assert.deepEqual(profile.inventory.map((it) => [it.template, it.equipped]), [
        ["Helmet", true], ["Knife", true], ["Plan", false], ["SolarisCoin", false], ["SolarisCoin", false]
      ]);
      assert.deepEqual(profile.inventory[0].augments, [{ name: "Seal", grade: 3, rolls: [1.25], review: false }]);
      assert.deepEqual(profile.skills, ["Marker · 2 SP"]);
      assert.deepEqual(profile.research, ["Karpov 38"]);
      assert.deepEqual(profile.truncated, []);
      assert.doesNotMatch(JSON.stringify(profile), /Retired|not exported|account_id|player_controller_id|player_pawn_id/);
    } finally {
      await tx.query("rollback");
      tx.release();
    }
    // A placeholder may exist before the game has connected its progress
    // and backpack. An empty linked inventory is a distinct observation.
    await pool.query("insert into dune.actors values (11, '{}')");
    assert.equal(await captureArrivalProfile(pool, "42"), null);
    await pool.query(`insert into dune.actor_fgl_entities values (11,18,'DuneCharacter');
      insert into dune.fgl_entities values (18,'{"FLevelComponent":[null,{"TotalXPEarned":9007199254740995}]}')`);
    const partial = await captureArrivalProfile(pool, "42");
    assert.equal(partial.xp, "9007199254740995");
    assert.equal(partial.inventory, null);
    assert.equal(partial.coins, null);
    await pool.query("insert into dune.inventories values (96,11,0)");
    const empty = await captureArrivalProfile(pool, "42");
    assert.deepEqual(empty.inventory, []);
    assert.equal(empty.coins, "0");
    await pool.query(`insert into dune.items (inventory_id,template_id,stack_size)
        select 90,'Scrap',1 from generate_series(1,510)`);
    const limited = await captureArrivalProfile(pool, current);
    assert.equal(limited.inventory.length, 500);
    assert.deepEqual(limited.truncated, ["inventory"]);
    assert.equal(limited.coins, null);
  });
});

test("missing optional sections stay unavailable, and a legacy numeric wallet remains readable", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "arrival_legacy" }, async (pool) => {
    assert.equal(await captureArrivalProfile(pool, current), null);
    await pool.query(`create schema dune;
      create table dune.player_state (id bigint, character_name text, player_pawn_id bigint, player_controller_id bigint);
      insert into dune.player_state values (${current},'Scout',7,8);
      create table dune.player_virtual_currency_balances (player_controller_id bigint, currency_id smallint, balance bigint);
      insert into dune.player_virtual_currency_balances values (8,1,12)`);
    assert.deepEqual(await captureArrivalProfile(pool, current), {
      name: "Scout", level: null, xp: null, wallet: [{ currency: "Scrip", balance: "12" }],
      inventory: null, coins: null, skills: null, research: null, truncated: []
    });
    await pool.query(`create function dune.get_solaris_id() returns smallint language sql as 'select 7::smallint';
      insert into dune.player_virtual_currency_balances values (8,7,55)`);
    const numeric = await captureArrivalProfile(pool, current);
    assert.deepEqual(numeric.wallet[1], { currency: "Solari Credit", balance: "55" });
    await assert.rejects(captureArrivalProfile(pool, "1; drop schema dune"), /Invalid character ID/);
  });
});
