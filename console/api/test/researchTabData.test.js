import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { craftingRecipeCatalogRows } from "../src/duneDb/presentation.js";
import { researchStackGroups, researchStackMembers, researchTabCategory, researchTabKeys } from "../src/duneDb/researchWaterDisciplineTab.js";

// Pins the 64 keys of the Water Discipline tab against the recipe and building ids in the repository's own data
// (runtime/data/admin-items.json) wherever that data has them, and against the game's own recipe table and tech tree
// (fixtures/researchTabGameData.json, read from the game 1.6.0 files) for every key, so a typo in a key shows up here.
const items = JSON.parse(readFileSync(new URL("../../../runtime/data/admin-items.json", import.meta.url), "utf8"));
const itemById = new Map(items.map((item) => [item.id, item]));
const catalogRecipeIds = new Set(craftingRecipeCatalogRows(items).map((row) => row.recipeId));
const game = JSON.parse(readFileSync(new URL("./fixtures/researchTabGameData.json", import.meta.url), "utf8"));
const gameRecipeRows = new Set(game.craftingRecipeRows);
const gameTechTreeRecipeIds = new Set(JSON.parse(readFileSync(
  new URL("../src/duneDb/researchRecipeNodes.json", import.meta.url), "utf8"
)).recipeIds);
const gameTechTreeBuildings = new Set(game.techTreeBuildings);

// The tech-tree building node of a building patent key: BLD_<name>_Patent is the node DA_BLD_<name>_Placeable, and the node
// of a Polar Cap building carries the chapter prefix C4 or B1C4_ in front of the name.
function buildingNodeCandidates(key) {
  const name = key.slice(4).replace(/_Patent$/, "");
  return [`DA_BLD_${name}_Placeable`, `DA_BLD_C4${name}_Placeable`, `DA_BLD_B1C4_${name}_Placeable`];
}

// The keys of the table that the game's data does not know, each with what is missing. A recipe key (RCP_<id>) needs the row <id>
// in the game's recipe table and a recipe node of the tech tree with that id; a group key (DA_GRP_...) needs the group node; a
// building key needs the building node.
function keysMissingFromGameData(keys) {
  const missing = [];
  for (const key of keys) {
    if (key.startsWith("RCP_")) {
      const id = key.slice(4);
      if (!gameRecipeRows.has(id)) missing.push(`${key}: no row ${id} in DT_ItemsCraftingRecipes`);
      if (!gameTechTreeRecipeIds.has(id)) missing.push(`${key}: no tech-tree recipe node with recipe id ${id}`);
    } else if (key.startsWith("DA_GRP_")) {
      if (!Object.hasOwn(game.techTreeGroups, key)) missing.push(`${key}: no tech-tree group node ${key}`);
    } else if (key.startsWith("BLD_")) {
      if (!buildingNodeCandidates(key).some((node) => gameTechTreeBuildings.has(node))) missing.push(`${key}: no tech-tree building node for ${key}`);
    } else {
      missing.push(`${key}: not a recipe, group or building key`);
    }
  }
  return missing;
}

// The recipe keys whose recipe id is in the repository's recipe catalog (it is built from the schematic items).
const RECIPE_KEYS_IN_REPO_DATA = [
  "RCP_B1C4_Unique_Consumable_Recipe",
  "RCP_B1C4_Unique_Consumable_T2_Recipe",
  "RCP_BuggyBoost_7_Recipe",
  "RCP_BuggyHullFront_Insulated_6_Recipe",
  "RCP_BuggyInventory_7_Recipe",
  "RCP_BuggyMining_Polarcap_6_Recipe",
  "RCP_BuggyWaterStorage_1_Recipe",
  "RCP_OrnithopterLightHullFront_Insulated_6_Recipe",
  "RCP_OrnithopterLightWaterStorage_1_Recipe",
  "RCP_OrnithopterMediumHullFront_Insulated_6_Recipe",
  "RCP_OrnithopterMediumWaterStorage_1_Recipe",
  "RCP_OrnithopterTransportHullFront_Insulated_6_Recipe",
  "RCP_SandbikeBoost_7_Recipe",
  "RCP_SandbikeHull_Insulated_6_Recipe",
  "RCP_SandbikeInventory_7_Recipe",
  "RCP_SandbikeScanner_7_Recipe",
  "RCP_TreadwheelHull_Insulated_6_Recipe"
];

// The other recipe keys have no schematic item in the repository's data (they are new in game 1.6.0 and the catalog has no row
// for them), so the repository's catalog cannot check them. The game data fixture does: every one of the 47 recipe keys, these
// 30 included, is tested below against the game's recipe table and tech tree. The list is pinned so that a key added to the
// table has to be put in one of the two lists.
const RECIPE_KEYS_NOT_IN_REPO_DATA = [
  "RCP_BuggyChassis_7_Recipe",
  "RCP_BuggyEngine_7_Recipe",
  "RCP_BuggyGenerator_PolarCap_6_Recipe",
  "RCP_BuggyHullBackExtra_7_Recipe",
  "RCP_BuggyHullBack_7_Recipe",
  "RCP_BuggyHullFront_7_Recipe",
  "RCP_BuggyLocomotion_7_Recipe",
  "RCP_ExplorationSuit_Choam_06_Boots_Recipe",
  "RCP_ExplorationSuit_Choam_06_Gloves_Recipe",
  "RCP_ExplorationSuit_Choam_06_Mask_Recipe",
  "RCP_ExplorationSuit_Choam_06_Top_Recipe",
  "RCP_Insulated_Combat_Choam_Heavy06_Bottom_Recipe",
  "RCP_Insulated_Combat_Choam_Heavy06_Gloves_Recipe",
  "RCP_Insulated_Combat_Choam_Heavy06_Helmet_Recipe",
  "RCP_Insulated_Combat_Choam_Heavy06_Shoes_Recipe",
  "RCP_Insulated_Combat_Choam_Heavy06_Top_Recipe",
  "RCP_Insulated_Combat_Choam_Light06_Boots_Recipe",
  "RCP_Insulated_Combat_Choam_Light06_Bottom_Recipe",
  "RCP_Insulated_Combat_Choam_Light06_Gloves_Recipe",
  "RCP_Insulated_Combat_Choam_Light06_Helmet_Recipe",
  "RCP_Insulated_Combat_Choam_Light06_Top_Recipe",
  "RCP_OrnithopterLightGenerator_PolarCap_6_Recipe",
  "RCP_OrnithopterMediumGenerator_PolarCap_6_Recipe",
  "RCP_OrnithopterTransportGenerator_PolarCap_6_Recipe",
  "RCP_SandbikeChassis_7_Recipe",
  "RCP_SandbikeEngine_7_Recipe",
  "RCP_SandbikeGenerator_PolarCap_6_Recipe",
  "RCP_SandbikeHull_7_Recipe",
  "RCP_SandbikeLocomotion_7_Recipe",
  "RCP_TreadwheelGenerator_PolarCap_6_Recipe"
];

test("the table has 64 keys: 47 recipes, 12 building patents and 5 groups", () => {
  const keys = researchTabKeys();
  assert.equal(keys.length, 64);
  assert.equal(keys.filter((key) => key.startsWith("RCP_")).length, 47);
  assert.equal(keys.filter((key) => key.startsWith("BLD_")).length, 12);
  assert.equal(keys.filter((key) => key.startsWith("DA_GRP_")).length, 5);
  assert.equal(RECIPE_KEYS_IN_REPO_DATA.length + RECIPE_KEYS_NOT_IN_REPO_DATA.length, 47);
});

test("every building key is a building patent that the repository's item data lists as a building", () => {
  for (const key of researchTabKeys().filter((entry) => entry.startsWith("BLD_"))) {
    const id = key.slice(4);
    assert.match(id, /_Patent$/, key);
    assert.equal(String(itemById.get(id)?.category || "").toLowerCase(), "buildings", `${key}: no building ${id} in admin-items.json`);
  }
});

test("every recipe key is exactly the recipe id of the repository's recipe catalog, or is one of the 30 it cannot check", () => {
  const recipeKeys = researchTabKeys().filter((key) => key.startsWith("RCP_"));
  const inRepo = recipeKeys.filter((key) => catalogRecipeIds.has(key.slice(4)));
  assert.deepEqual([...inRepo].sort(), [...RECIPE_KEYS_IN_REPO_DATA].sort());
  assert.deepEqual(recipeKeys.filter((key) => !catalogRecipeIds.has(key.slice(4))).sort(), [...RECIPE_KEYS_NOT_IN_REPO_DATA].sort());
  for (const key of recipeKeys) assert.match(key, /^RCP_[A-Za-z0-9_]+_Recipe$/, key);
});

test("the game data fixture is the real tables, not an empty or a cut-down list", () => {
  assert.ok(game.craftingRecipeRows.length >= 1500, "recipe table rows");
  assert.ok(gameRecipeRows.has("AmmoRecipe"));
  assert.ok(gameTechTreeRecipeIds.size >= 1000, "tech-tree recipe ids");
  assert.ok(Object.keys(game.techTreeGroups).length >= 50, "tech-tree groups");
  assert.ok(game.techTreeBuildings.length >= 50, "tech-tree buildings");
});

test("every one of the 64 keys is known to the game's recipe table and tech tree, the 30 recipe keys the repository's catalog lacks included", () => {
  assert.deepEqual(keysMissingFromGameData(researchTabKeys()), []);
  for (const key of RECIPE_KEYS_NOT_IN_REPO_DATA) assert.deepEqual(keysMissingFromGameData([key]), [], key);
});

test("the check catches a key the game does not have: a typo, a wrong case, a recipe that is only a row, a missing group or building", () => {
  assert.deepEqual(keysMissingFromGameData(["RCP_BuggyChasis_7_Recipe"]), [
    "RCP_BuggyChasis_7_Recipe: no row BuggyChasis_7_Recipe in DT_ItemsCraftingRecipes",
    "RCP_BuggyChasis_7_Recipe: no tech-tree recipe node with recipe id BuggyChasis_7_Recipe"
  ]);
  assert.equal(keysMissingFromGameData(["RCP_BuggyMining_PolarCap_6_Recipe"]).length, 2);
  assert.equal(keysMissingFromGameData(["RCP_Insulated_Combat_Choam_Heavy06_Boots_Recipe"]).length, 2);
  assert.equal(keysMissingFromGameData(["DA_GRP_ChromiumBuggies"]).length, 1);
  assert.equal(keysMissingFromGameData(["BLD_WaterTowers_Patent"]).length, 1);
  assert.equal(keysMissingFromGameData(["Whatever"]).length, 1);
  // A recipe that is a row of the recipe table but that no tech-tree node unlocks is not a research key.
  const rowWithoutNode = game.craftingRecipeRows.find((row) => !gameTechTreeRecipeIds.has(row));
  assert.ok(rowWithoutNode, "the recipe table has rows no tech-tree node unlocks");
  assert.deepEqual(keysMissingFromGameData([`RCP_${rowWithoutNode}`]), [`RCP_${rowWithoutNode}: no tech-tree recipe node with recipe id ${rowWithoutNode}`]);
});

test("every group's stack pieces are exactly the recipes that the game's group node lists", () => {
  for (const group of researchStackGroups()) {
    const fromGame = game.techTreeGroups[group].map((id) => `RCP_${id}`).sort();
    assert.deepEqual([...researchStackMembers(group)].sort(), fromGame, group);
  }
});

// What the game data cannot show: which tab a node is drawn on and under which section. The tech-tree assets do not name the
// tab (see researchWaterDisciplineTab.js), so the section of each key (researchTabCategory) and the tab's 40 cards were
// settled against the hover cards in the game, by hand, and are not checked here. The tests above only prove that every key
// names something the game has.

// The game spells the polar cap two ways: PolarCap (generators) and Polarcap (the buggy mining tool, with a lower-case c). Both
// spellings are in the 1.6.0 recipe table and the repository's own catalog has BuggyMining_Polarcap_6_Recipe, so the key is
// spelled as the game spells it. This pins it, so nobody "fixes" the spelling and breaks the key.
test("RCP_BuggyMining_Polarcap_6_Recipe keeps the game's lower-case spelling, which the repository's own catalog also has", () => {
  assert.ok(catalogRecipeIds.has("BuggyMining_Polarcap_6_Recipe"));
  assert.equal(catalogRecipeIds.has("BuggyMining_PolarCap_6_Recipe"), false);
  assert.deepEqual(researchTabKeys().filter((key) => /Polarcap/.test(key)), ["RCP_BuggyMining_Polarcap_6_Recipe"]);
  assert.equal(researchTabKeys().filter((key) => /PolarCap/.test(key)).length, 6);
});

test("every group's pieces are keys of the table in the same section as the group, and no piece is in two groups", () => {
  const seen = new Set();
  for (const group of researchStackGroups()) {
    const members = researchStackMembers(group);
    assert.ok(members.length >= 4, group);
    for (const member of members) {
      assert.ok(researchTabKeys().includes(member), `${member} is not a key of the table`);
      assert.equal(researchTabCategory(member), researchTabCategory(group), `${member} sits in another section than ${group}`);
      assert.equal(seen.has(member), false, `${member} is a piece of two groups`);
      seen.add(member);
    }
  }
  assert.equal(seen.size, 24);
  assert.deepEqual(researchStackMembers("RCP_BuggyChassis_7_Recipe"), []);
  assert.deepEqual(researchStackMembers("__proto__"), []);
});
