import test from "node:test";
import assert from "node:assert/strict";
import { playerResearchItems, unlockCraftingRecipe, unlockResearchGroup, unlockResearchItem } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

// Real PostgreSQL: the research lock rule and the group unlock run their SQL (jsonb scans, row locks, one transaction) against
// the tables they use in the game database.
const SCHEMA = `
  create schema dune;
  create table dune.actors (
    id bigint primary key,
    class text not null,
    owner_account_id bigint,
    properties jsonb not null default '{}'::jsonb
  );
  create table dune.player_state (
    id bigint primary key,
    player_pawn_id bigint not null,
    account_id bigint,
    player_controller_id bigint not null,
    online_status text not null
  );
  create table dune.building_progression (
    character_id bigint primary key,
    learned_building_sets text[] not null default '{}',
    new_buildable_pieces text[] not null default '{}'
  );
`;

const GROUP = "DA_GRP_ExplorationSuit_Choam_06";
const PIECES = ["Top", "Boots", "Gloves", "Mask"].map((piece) => `RCP_ExplorationSuit_Choam_06_${piece}_Recipe`);
const entry = (key, state) => ({ ItemKey: key, bIsNewEntry: false, UnlockedState: state });
const properties = (research, recipes = []) => ({
  TechKnowledgePlayerComponent: { m_TechKnowledgePoints: 5, m_TechKnowledge: { m_TechKnowledgeData: research } },
  CraftingRecipesLibraryActorComponent: { m_KnownItemRecipes: recipes }
});

async function addCharacter(pool, id, research, { recipes = [], online = "Offline" } = {}) {
  await pool.query("insert into dune.actors (id, class, owner_account_id, properties) values ($1, '/Game/Dune/PlayerCharacter', $2, $3::jsonb)", [id, id + 1000, JSON.stringify(properties(research, recipes))]);
  await pool.query("insert into dune.player_state (id, player_pawn_id, account_id, player_controller_id, online_status) values ($1, $2, $3, $4, $5)", [id + 5000, id, id + 1000, id + 2000, online]);
  await pool.query("insert into dune.building_progression (character_id) values ($1)", [id + 5000]);
}

async function readCharacter(pool, id) {
  const { rows } = await pool.query("select properties from dune.actors where id = $1", [id]);
  const stored = rows[0].properties;
  return {
    research: Object.fromEntries(stored.TechKnowledgePlayerComponent.m_TechKnowledge.m_TechKnowledgeData.map((item) => [item.ItemKey, item.UnlockedState])),
    recipes: stored.CraftingRecipesLibraryActorComponent.m_KnownItemRecipes.map((recipe) => recipe.BaseRecipeId.Name)
  };
}

const isolated = (t, prefix, run) => withIsolatedDatabase(t, { namePrefix: prefix, unavailableLabel: "the research game-lock integration test", createFailLabel: "the research game-lock integration test" }, async (pool) => {
  await pool.query(SCHEMA);
  return run(pool, pgTransactionalDb(pool));
});

test("real PostgreSQL: a group unlock writes every piece and the group entry in one transaction", async (t) => {
  await isolated(t, "dune_research_group", async (pool, db) => {
    await addCharacter(pool, 101, [entry(GROUP, "NotPurchased"), ...PIECES.map((key) => entry(key, "NotPurchased"))]);
    const result = await unlockResearchGroup(db, 101, { groupKey: GROUP });
    assert.equal(result.changed, true);
    assert.equal(result.unlocked.length, 4);
    assert.equal(result.groupMarked, true);
    const stored = await readCharacter(pool, 101);
    assert.deepEqual(stored.research, Object.fromEntries([GROUP, ...PIECES].map((key) => [key, "Purchased"])));
    assert.deepEqual(stored.recipes.sort(), PIECES.map((key) => key.slice(4)).sort());
    // Running it again changes nothing.
    const again = await unlockResearchGroup(db, 101, { groupKey: GROUP });
    assert.equal(again.changed, false);
    assert.equal(again.alreadyUnlocked.length, 4);
  });
});

test("real PostgreSQL: a group unlock that fails on the third piece rolls the whole group back", async (t) => {
  await isolated(t, "dune_research_rollback", async (pool, db) => {
    const research = [entry(GROUP, "NotPurchased"), ...PIECES.map((key) => entry(key, "NotPurchased"))];
    await addCharacter(pool, 102, research);
    await pool.query(`
      create function dune.refuse_third_recipe() returns trigger language plpgsql as $$
      begin
        if jsonb_array_length(NEW.properties->'CraftingRecipesLibraryActorComponent'->'m_KnownItemRecipes') >= 3 then
          raise exception 'recipe library refused the third recipe';
        end if;
        return NEW;
      end $$;
      create trigger refuse_third before update on dune.actors for each row execute function dune.refuse_third_recipe();`);
    await assert.rejects(() => unlockResearchGroup(db, 102, { groupKey: GROUP }), /refused the third recipe/);
    const stored = await readCharacter(pool, 102);
    assert.deepEqual(stored.recipes, [], "the two recipes written before the failure are gone");
    assert.deepEqual(stored.research, Object.fromEntries(research.map((item) => [item.ItemKey, "NotPurchased"])), "no entry was written");
  });
});

test("real PostgreSQL: a lock on another character's row refuses every path that gives the same unlock, and the listing says so", async (t) => {
  await isolated(t, "dune_research_lock", async (pool, db) => {
    // Character 201 holds the locked rows. Character 202 has no row for them (the game writes research rows lazily).
    await addCharacter(pool, 201, [entry("BLD_AmmoContainer_Patent", "ManuallyLocked"), entry("BLD_AmmoContainer", "NotPurchased"), entry(GROUP, "ManuallyLocked"), entry(PIECES[0], "NotPurchased"), entry("RCP_SMG_Unique_LargeMag_06_Recipe", "ManuallyLocked")]);
    await addCharacter(pool, 202, [entry(PIECES[1], "NotPurchased"), entry("RCP_SMG_Unique_LargeMag_06_Recipe", "NotPurchased")]);
    // The locked key exists in the database (character 201), so the "known" check passes and only the lock can refuse.
    await assert.rejects(() => unlockResearchItem(db, 202, { itemKey: "BLD_AmmoContainer_Patent" }), (error) => error.code === "research_locked_by_game" && /another character/.test(error.message));
    await assert.rejects(() => unlockResearchItem(db, 202, { itemKey: "BLD_AmmoContainer" }), (error) => error.code === "research_locked_by_game");
    await assert.rejects(() => unlockResearchItem(db, 202, { itemKey: PIECES[1] }), (error) => error.code === "research_locked_by_game" && /belongs to the group/.test(error.message));
    await assert.rejects(() => unlockCraftingRecipe(db, 202, { recipeId: "SMG_Unique_LargeMag_06_Recipe" }), (error) => error.code === "research_locked_by_game");
    await assert.rejects(() => unlockResearchGroup(db, 202, { groupKey: GROUP }), (error) => error.code === "research_locked_by_game");
    const stored = await readCharacter(pool, 202);
    assert.deepEqual(stored.recipes, []);
    assert.equal(stored.research[PIECES[1]], "NotPurchased");
    const listing = await playerResearchItems(db, 202);
    const byKey = new Map(listing.rows.map((row) => [row.itemKey, row]));
    assert.equal(byKey.get("BLD_AmmoContainer_Patent").locked, true);
    assert.equal(byKey.get("BLD_AmmoContainer_Patent").actionable, false);
    assert.equal(byKey.get(PIECES[1]).locked, true);
    assert.equal(byKey.get("RCP_SMG_Unique_LargeMag_06_Recipe").locked, true);
  });
});

test("real PostgreSQL: an entry nobody locks still unlocks, and an online character is refused", async (t) => {
  await isolated(t, "dune_research_plain", async (pool, db) => {
    await addCharacter(pool, 301, [entry("RCP_HealthPackRecipe", "NotPurchased")]);
    const result = await unlockResearchItem(db, 301, { itemKey: "RCP_HealthPackRecipe" });
    assert.equal(result.alreadyUnlocked, false);
    assert.deepEqual((await readCharacter(pool, 301)).recipes, ["HealthPackRecipe"]);
    await addCharacter(pool, 302, [entry(GROUP, "NotPurchased"), ...PIECES.map((key) => entry(key, "NotPurchased"))], { online: "Online" });
    await assert.rejects(() => unlockResearchGroup(db, 302, { groupKey: GROUP }), /require the player to be offline/);
  });
});
