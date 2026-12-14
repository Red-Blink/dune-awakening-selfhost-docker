import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectRecipeResearchRepairs,
  playerCraftingRecipes,
  playerResearchItems,
  repairRecipeResearch,
  unlockCraftingRecipe
} from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

// #434: learning a recipe through the console wrote the recipe library only. The game also keeps a research entry
// (ItemKey RCP_<recipe>, UnlockedState "Purchased") for every recipe that has a node in the tech tree; without it the
// recipe shows as unknown in the game and the schematic offers no Research Schematic. These tests run the real SQL against
// PostgreSQL: the whole-table scan for "does a node exist", the row locks and the two writes in one transaction.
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

// The health pack and vehicle module are in the bundled tech tree. The SMG
// recipe is catalogued but its key is absent from the bundled tech tree.
const WITH_NODE = "HealthPackRecipe";
const WITH_NODE_TWO = "OrnithopterLightLocomotion_Unique_Speed_4_Recipe";
const NO_NODE = "SMG_Unique_LargeMag_06_Recipe";
const entry = (key, state, isNew = false) => ({ ItemKey: key, bIsNewEntry: isNew, UnlockedState: state });
const recipe = (name, extra = {}) => ({ BaseRecipeId: { Name: name }, m_Source: "SchematicPickup", m_QualityLevel: 0, ...extra });

function properties({ research, recipes = [] }) {
  const props = { CraftingRecipesLibraryActorComponent: { m_KnownItemRecipes: recipes } };
  if (research) props.TechKnowledgePlayerComponent = { m_TechKnowledgePoints: 5, m_TechKnowledge: { m_TechKnowledgeData: research } };
  return props;
}

async function addCharacter(pool, id, { research = [], recipes = [], online = "Offline", withResearchComponent = true } = {}) {
  await pool.query("insert into dune.actors (id, class, owner_account_id, properties) values ($1, '/Game/Dune/PlayerCharacter', $2, $3::jsonb)",
    [id, id + 1000, JSON.stringify(properties({ research: withResearchComponent ? research : null, recipes }))]);
  await pool.query("insert into dune.player_state (id, player_pawn_id, account_id, player_controller_id, online_status) values ($1, $2, $3, $4, $5)", [id + 5000, id, id + 1000, id + 2000, online]);
  await pool.query("insert into dune.building_progression (character_id) values ($1)", [id + 5000]);
}

async function readCharacter(pool, id) {
  const { rows } = await pool.query("select properties from dune.actors where id = $1", [id]);
  const stored = rows[0].properties;
  const research = stored.TechKnowledgePlayerComponent?.m_TechKnowledge?.m_TechKnowledgeData;
  return {
    researchList: research ?? null,
    research: research ? Object.fromEntries(research.map((item) => [item.ItemKey, item.UnlockedState])) : null,
    recipes: stored.CraftingRecipesLibraryActorComponent.m_KnownItemRecipes.map((item) => item.BaseRecipeId.Name)
  };
}

// A character that holds the tech tree nodes, the way every character created by the game does.
async function addDonor(pool, id = 900) {
  await addCharacter(pool, id, {
    research: [entry(`RCP_${WITH_NODE}`, "Purchased"), entry(`RCP_${WITH_NODE_TWO}`, "NotPurchased", true)],
    recipes: [recipe(WITH_NODE)]
  });
}

const isolated = (t, prefix, run) => withIsolatedDatabase(t, { namePrefix: prefix, unavailableLabel: "the recipe research row test", createFailLabel: "the recipe research row test" }, async (pool) => {
  await pool.query(SCHEMA);
  return run(pool, pgTransactionalDb(pool));
});

test("real PostgreSQL: the single unlock writes the recipe and its research row, and updates an existing row in place", async (t) => {
  await isolated(t, "dune_recipe_research_single", async (pool, db) => {
    await addDonor(pool);
    // 101 has no research row at all for the recipe; 102 has a row that is not purchased and keeps its other fields.
    await addCharacter(pool, 101, { research: [entry("RCP_SomethingElse", "Purchased")] });
    await addCharacter(pool, 102, { research: [{ ItemKey: `RCP_${WITH_NODE_TWO}`, bIsNewEntry: true, UnlockedState: "NotPurchased", Extra: 7 }] });

    const first = await unlockCraftingRecipe(db, 101, { recipeId: WITH_NODE });
    assert.equal(first.alreadyUnlocked, false);
    assert.equal(first.researchWritten, true);
    const one = await readCharacter(pool, 101);
    assert.deepEqual(one.recipes, [WITH_NODE]);
    assert.equal(one.research[`RCP_${WITH_NODE}`], "Purchased");
    assert.equal(one.research.RCP_SomethingElse, "Purchased", "the other research rows are untouched");
    assert.deepEqual(one.researchList.find((item) => item.ItemKey === `RCP_${WITH_NODE}`), { ItemKey: `RCP_${WITH_NODE}`, bIsNewEntry: false, UnlockedState: "Purchased" });

    await unlockCraftingRecipe(db, 102, { recipeId: WITH_NODE_TWO });
    const two = await readCharacter(pool, 102);
    assert.deepEqual(two.researchList, [{ ItemKey: `RCP_${WITH_NODE_TWO}`, bIsNewEntry: false, UnlockedState: "Purchased", Extra: 7 }]);
    assert.deepEqual(two.recipes, [WITH_NODE_TWO]);
  });
});

test("real PostgreSQL: a recipe with no tech tree node writes the library only", async (t) => {
  await isolated(t, "dune_recipe_research_nonode", async (pool, db) => {
    await addDonor(pool);
    await addCharacter(pool, 103, { research: [entry("RCP_SomethingElse", "Purchased")] });
    const result = await unlockCraftingRecipe(db, 103, { recipeId: NO_NODE });
    assert.equal(result.alreadyUnlocked, false);
    assert.equal(result.researchWritten, false);
    const stored = await readCharacter(pool, 103);
    assert.deepEqual(stored.recipes, [NO_NODE]);
    assert.deepEqual(stored.research, { RCP_SomethingElse: "Purchased" }, "no research row is invented");
  });
});

test("real PostgreSQL: a fresh database can unlock and repair Water Cargo Container research", async (t) => {
  await isolated(t, "dune_recipe_research_fresh", async (pool, db) => {
    const recipeId = "WaterContainerVehicle_Recipe";
    const itemKey = `RCP_${recipeId}`;
    await addCharacter(pool, 101);

    const unlocked = await unlockCraftingRecipe(db, 101, { recipeId });
    assert.equal(unlocked.researchWritten, true);
    assert.deepEqual((await readCharacter(pool, 101)).researchList, [entry(itemKey, "Purchased")]);

    // Recreate the historical library-only grant with no other character
    // holding this research key.
    await pool.query(`update dune.actors set properties = jsonb_set(properties,
      '{TechKnowledgePlayerComponent,m_TechKnowledge,m_TechKnowledgeData}', '[]'::jsonb) where id = 101`);
    const preview = await inspectRecipeResearchRepairs(db, 101);
    assert.deepEqual(preview.repairs, [{ recipeId, itemKey, state: "missing" }]);
    assert.equal((await repairRecipeResearch(db, 101)).repairCount, 1);
    assert.deepEqual((await readCharacter(pool, 101)).researchList, [entry(itemKey, "Purchased")]);
  });
});

test("real PostgreSQL: a node observed in game data still works beyond the bundled list", async (t) => {
  await isolated(t, "dune_recipe_research_observed", async (pool, db) => {
    await addCharacter(pool, 101);
    await addCharacter(pool, 900, { research: [entry(`RCP_${NO_NODE}`, "NotPurchased")] });
    await unlockCraftingRecipe(db, 101, { recipeId: NO_NODE });
    assert.deepEqual((await readCharacter(pool, 101)).researchList, [entry(`RCP_${NO_NODE}`, "Purchased")]);
  });
});

test("real PostgreSQL: unlocking again does not duplicate anything, and a known recipe without its research row gets the row", async (t) => {
  await isolated(t, "dune_recipe_research_idem", async (pool, db) => {
    await addDonor(pool);
    await addCharacter(pool, 104, { research: [] });
    await unlockCraftingRecipe(db, 104, { recipeId: WITH_NODE });
    const again = await unlockCraftingRecipe(db, 104, { recipeId: WITH_NODE });
    assert.equal(again.alreadyUnlocked, true);
    assert.equal(again.researchWritten, false);
    const stored = await readCharacter(pool, 104);
    assert.deepEqual(stored.recipes, [WITH_NODE]);
    assert.equal(stored.researchList.filter((item) => item.ItemKey === `RCP_${WITH_NODE}`).length, 1);

    // A character that learned the recipe through the old console route: library only. Unlocking it again repairs the row.
    await addCharacter(pool, 105, { research: [], recipes: [recipe(WITH_NODE_TWO)] });
    const repaired = await unlockCraftingRecipe(db, 105, { recipeId: WITH_NODE_TWO });
    assert.equal(repaired.alreadyUnlocked, true);
    assert.equal(repaired.researchWritten, true);
    const fixed = await readCharacter(pool, 105);
    assert.equal(fixed.research[`RCP_${WITH_NODE_TWO}`], "Purchased");
    assert.deepEqual(fixed.recipes, [WITH_NODE_TWO], "the existing library entry is not duplicated");
  });
});

test("real PostgreSQL: a character without a TechKnowledge component gets the library only, and the call does not fail", async (t) => {
  await isolated(t, "dune_recipe_research_schema", async (pool, db) => {
    await addDonor(pool);
    await addCharacter(pool, 106, { withResearchComponent: false });
    const result = await unlockCraftingRecipe(db, 106, { recipeId: WITH_NODE });
    assert.equal(result.alreadyUnlocked, false);
    assert.equal(result.researchWritten, false);
    const stored = await readCharacter(pool, 106);
    assert.deepEqual(stored.recipes, [WITH_NODE]);
    assert.equal(stored.research, null, "no component is created");
  });
});

test("real PostgreSQL: a research entry the game keeps locked still refuses the unlock and writes nothing", async (t) => {
  await isolated(t, "dune_recipe_research_locked", async (pool, db) => {
    await addDonor(pool);
    await addCharacter(pool, 107, { research: [entry(`RCP_${WITH_NODE}`, "ManuallyLocked")] });
    await assert.rejects(() => unlockCraftingRecipe(db, 107, { recipeId: WITH_NODE }), { code: "research_locked_by_game" });
    const stored = await readCharacter(pool, 107);
    assert.deepEqual(stored.recipes, []);
    assert.equal(stored.research[`RCP_${WITH_NODE}`], "ManuallyLocked");
  });
});

test("real PostgreSQL: the recipe and its research row are written in one transaction", async (t) => {
  await isolated(t, "dune_recipe_research_atomic", async (pool, db) => {
    await addDonor(pool);
    await addCharacter(pool, 108, { research: [] });
    await pool.query(`
      create function dune.refuse_research_row() returns trigger language plpgsql as $$
      begin
        if NEW.id = 108 and jsonb_path_exists(NEW.properties, '$.TechKnowledgePlayerComponent.m_TechKnowledge.m_TechKnowledgeData[*] ? (@.UnlockedState == "Purchased")') then
          raise exception 'research list refused';
        end if;
        return NEW;
      end $$;
      create trigger refuse_research before update on dune.actors for each row execute function dune.refuse_research_row();`);
    await assert.rejects(() => unlockCraftingRecipe(db, 108, { recipeId: WITH_NODE }), /research list refused/);
    const stored = await readCharacter(pool, 108);
    assert.deepEqual(stored.recipes, [], "the library write rolled back with the research write");
    assert.deepEqual(stored.researchList, []);
  });
});

test("real PostgreSQL: after an unlock the research tab and the crafting tab agree (round trip)", async (t) => {
  await isolated(t, "dune_recipe_research_round", async (pool, db) => {
    await addDonor(pool);
    await addCharacter(pool, 111, { research: [] });
    await unlockCraftingRecipe(db, 111, { recipeId: WITH_NODE_TWO });
    const research = await playerResearchItems(db, 111);
    const row = research.rows.find((item) => item.itemKey === `RCP_${WITH_NODE_TWO}`);
    assert.equal(row.unlockedState, "Purchased");
    assert.equal(row.researchPurchased, true);
    assert.equal(row.unlockMaterialized, true);
    assert.equal(row.needsRecipeRepair, false);
    assert.equal(row.unlocked, true);
    const crafting = await playerCraftingRecipes(db, 111);
    assert.equal(crafting.rows.find((item) => item.recipeId === WITH_NODE_TWO).unlocked, true);
  });
});

test("real PostgreSQL: the repair preview names what is missing and writes nothing; the repair writes only the research rows", async (t) => {
  await isolated(t, "dune_recipe_research_repair", async (pool, db) => {
    await addDonor(pool);
    // Known recipes: one with no research row, one with a not purchased row, one already fine, one with no node, one the game keeps locked.
    await addCharacter(pool, 112, {
      research: [entry(`RCP_${WITH_NODE_TWO}`, "NotPurchased", true), entry("RCP_Locked_Recipe", "ManuallyLocked")],
      recipes: [recipe(WITH_NODE), recipe(WITH_NODE_TWO, { m_QualityLevel: 3, m_NumberOfRecipeUses: 4 }), recipe(NO_NODE)]
    });
    const beforeRow = JSON.stringify(await readCharacter(pool, 112));

    const preview = await inspectRecipeResearchRepairs(db, 112);
    assert.equal(preview.repairCount, 2);
    assert.deepEqual(preview.repairs.map((item) => item.recipeId).sort(), [WITH_NODE, WITH_NODE_TWO].sort());
    assert.deepEqual(preview.repairs.find((item) => item.recipeId === WITH_NODE).state, "missing");
    assert.deepEqual(preview.repairs.find((item) => item.recipeId === WITH_NODE_TWO).state, "NotPurchased");
    assert.equal(JSON.stringify(await readCharacter(pool, 112)), beforeRow, "the preview writes nothing");

    const result = await repairRecipeResearch(db, 112);
    assert.equal(result.repairCount, 2);
    const stored = await readCharacter(pool, 112);
    assert.equal(stored.research[`RCP_${WITH_NODE}`], "Purchased");
    assert.equal(stored.research[`RCP_${WITH_NODE_TWO}`], "Purchased");
    assert.equal(`RCP_${NO_NODE}` in stored.research, false);
    assert.equal(stored.research.RCP_Locked_Recipe, "ManuallyLocked");
    const library = (await pool.query("select properties->'CraftingRecipesLibraryActorComponent'->'m_KnownItemRecipes' as recipes from dune.actors where id = 112")).rows[0].recipes;
    assert.deepEqual(library.find((item) => item.BaseRecipeId.Name === WITH_NODE_TWO), recipe(WITH_NODE_TWO, { m_QualityLevel: 3, m_NumberOfRecipeUses: 4 }), "the library is not touched");
    assert.equal(library.length, 3);

    const again = await repairRecipeResearch(db, 112);
    assert.equal(again.repairCount, 0);
    assert.equal((await inspectRecipeResearchRepairs(db, 112)).repairCount, 0);
  });
});

test("real PostgreSQL: the repair skips a known recipe whose node the game keeps locked, and refuses an online character", async (t) => {
  await isolated(t, "dune_recipe_research_repair_guard", async (pool, db) => {
    await addDonor(pool);
    await addCharacter(pool, 113, { research: [entry(`RCP_${WITH_NODE}`, "ManuallyLocked")], recipes: [recipe(WITH_NODE), recipe(WITH_NODE_TWO)] });
    const result = await repairRecipeResearch(db, 113);
    assert.equal(result.repairCount, 1);
    assert.deepEqual(result.skippedLocked, [WITH_NODE]);
    const stored = await readCharacter(pool, 113);
    assert.equal(stored.research[`RCP_${WITH_NODE}`], "ManuallyLocked");
    assert.equal(stored.research[`RCP_${WITH_NODE_TWO}`], "Purchased");

    await addCharacter(pool, 114, { research: [], recipes: [recipe(WITH_NODE_TWO)], online: "Online" });
    await assert.rejects(() => repairRecipeResearch(db, 114), /offline/i);
    // The route asks the preview to refuse an online character too, before it spends a backup; the plain preview still reads.
    await assert.rejects(() => inspectRecipeResearchRepairs(db, 114, { forWrite: true }), /offline/i);
    assert.equal((await inspectRecipeResearchRepairs(db, 114)).repairCount, 1);
    assert.deepEqual((await readCharacter(pool, 114)).researchList, []);
  });
});

test("real PostgreSQL: the repair of a character without a TechKnowledge component finds nothing to do", async (t) => {
  await isolated(t, "dune_recipe_research_repair_schema", async (pool, db) => {
    await addDonor(pool);
    await addCharacter(pool, 115, { withResearchComponent: false, recipes: [recipe(WITH_NODE)] });
    const preview = await inspectRecipeResearchRepairs(db, 115);
    assert.equal(preview.repairCount, 0);
    const result = await repairRecipeResearch(db, 115);
    assert.equal(result.repairCount, 0);
    assert.equal((await readCharacter(pool, 115)).research, null);
  });
});
