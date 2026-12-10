import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadRefiningRecipes, validateRefiningRecipes } from "../src/refiningRecipes.js";
import { listCatalogItems } from "../src/adminCatalog.js";
import { ROUTE_ACTIONS } from "../src/actions.js";
import { fileURLToPath } from "node:url";

const REAL_REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const KNOWN = new Map([["AzuriteOre", {}], ["CopperBar", {}], ["BauxiteOre", {}], ["AluminiumBar", {}]]);

function recipe(row = "CopperRecipe") {
  return { row, stations: ["LargeOreRefinery"], craftingTimeSec: 3, waterIn: 0, waterOut: 0, ingredients: [{ item: "AzuriteOre", amount: 2 }], outcome: [{ item: "CopperBar", amount: 1 }] };
}

function good() {
  return { source: "game build test", recipes: [recipe()] };
}

function installRoot({ catalogIds = ["AzuriteOre", "CopperBar", "BauxiteOre", "AluminiumBar"], refining } = {}) {
  const root = mkdtempSync(join(tmpdir(), "refining-root-"));
  mkdirSync(join(root, "runtime/data"), { recursive: true });
  writeFileSync(join(root, "runtime/data/admin-items.json"), JSON.stringify(catalogIds.map((id) => ({ id, name: id, category: "resources", source: "Resources" }))));
  if (refining !== undefined) writeFileSync(join(root, "runtime/data/refining-recipes.json"), JSON.stringify(refining));
  return root;
}

test("a Console without the refining file answers null, not an error", () => {
  assert.equal(loadRefiningRecipes(installRoot()), null);
});

test("the loader returns the recipes sorted by row, with the export's own field names, and caches until the files change", () => {
  const file = { source: "game build test", recipes: [recipe("ZetaRecipe"), recipe("AlphaRecipe"), recipe("MidRecipe")] };
  file.recipes[1].waterIn = 150;
  file.recipes[2].waterOut = 25;
  const root = installRoot({ refining: file });
  const answer = loadRefiningRecipes(root);
  assert.deepEqual(Object.keys(answer), ["source", "recipes"]);
  assert.deepEqual(answer.recipes.map((row) => row.row), ["AlphaRecipe", "MidRecipe", "ZetaRecipe"]);
  assert.deepEqual(Object.keys(answer.recipes[0]), ["row", "stations", "craftingTimeSec", "waterIn", "waterOut", "ingredients", "outcome"]);
  assert.equal(answer.recipes[0].waterIn, 150);
  assert.equal(answer.recipes[1].waterOut, 25);
  assert.equal(loadRefiningRecipes(root), answer, "the same object until a file changes");
});

test("an item the catalog does not have is refused, and a catalog that loses an item re-checks the data", () => {
  const root = installRoot({ refining: good() });
  assert.ok(loadRefiningRecipes(root));
  writeFileSync(join(root, "runtime/data/admin-items.json"), JSON.stringify([{ id: "AzuriteOre", name: "x", category: "resources", source: "Resources" }]));
  assert.throws(() => loadRefiningRecipes(root), /CopperBar is not an item in the catalog/);
});

test("a rejected file is judged once, until the file or the catalog changes", () => {
  const bad = { source: "x", recipes: [] };
  const root = installRoot({ refining: bad });
  let first;
  assert.throws(() => loadRefiningRecipes(root), (error) => { first = error; return true; });
  assert.throws(() => loadRefiningRecipes(root), (error) => error === first, "the same rejection, not a new parse");
  writeFileSync(join(root, "runtime/data/refining-recipes.json"), JSON.stringify({ source: "fixed", recipes: [recipe()] }));
  assert.equal(loadRefiningRecipes(root).source, "fixed", "a changed file is read again");
});

test("a file that fails its checks is refused whole", () => {
  const root = installRoot({ refining: { source: "x", recipes: [] } });
  assert.throws(() => loadRefiningRecipes(root), /recipes must be a non-empty list/);
});

test("the validator accepts a good file and refuses each way it can be wrong", () => {
  assert.equal(validateRefiningRecipes(good(), KNOWN).recipes.length, 1);
  const mutate = (edit) => { const file = good(); edit(file); return file; };
  const cases = [
    ["not an object", () => [], /must be an object/],
    ["no source", (f) => { delete f.source; }, /source must be a short non-empty string/],
    ["blank source", (f) => { f.source = "  "; }, /source must be a short non-empty string/],
    ["no recipes", (f) => { f.recipes = []; }, /recipes must be a non-empty list/],
    ["recipe not an object", (f) => { f.recipes = [3]; }, /must be an object/],
    ["bad row id", (f) => { f.recipes[0].row = "a b"; }, /row is invalid/],
    ["duplicate row", (f) => { f.recipes.push(recipe()); }, /is a duplicate/],
    ["no stations", (f) => { f.recipes[0].stations = []; }, /stations must be a non-empty list/],
    ["bad station", (f) => { f.recipes[0].stations = [""]; }, /stations must be a non-empty list/],
    ["negative time", (f) => { f.recipes[0].craftingTimeSec = -1; }, /craftingTimeSec/],
    ["string time", (f) => { f.recipes[0].craftingTimeSec = "3"; }, /craftingTimeSec/],
    ["infinite time", (f) => { f.recipes[0].craftingTimeSec = Infinity; }, /craftingTimeSec/],
    ["fractional waterIn", (f) => { f.recipes[0].waterIn = 1.5; }, /waterIn/],
    ["negative waterIn", (f) => { f.recipes[0].waterIn = -1; }, /waterIn/],
    ["missing waterOut", (f) => { delete f.recipes[0].waterOut; }, /waterOut/],
    ["fractional waterOut", (f) => { f.recipes[0].waterOut = 0.5; }, /waterOut/],
    ["no ingredients", (f) => { f.recipes[0].ingredients = []; }, /ingredients must be a non-empty list/],
    ["no outcome", (f) => { f.recipes[0].outcome = []; }, /outcome must be a non-empty list/],
    ["ingredients not a list", (f) => { f.recipes[0].ingredients = { AzuriteOre: 2 }; }, /ingredients must be a non-empty list/],
    ["entry not an object", (f) => { f.recipes[0].outcome = ["CopperBar"]; }, /must be an object/],
    ["path-like row", (f) => { f.recipes[0].row = "../x"; }, /row is invalid/],
    ["ampersand in station", (f) => { f.recipes[0].stations = ["a&b"]; }, /stations must be a non-empty list/],
    ["duplicate station", (f) => { f.recipes[0].stations = ["LargeOreRefinery", "LargeOreRefinery"]; }, /stations has a duplicate/],
    ["duplicate ingredient", (f) => { f.recipes[0].ingredients.push({ item: "AzuriteOre", amount: 3 }); }, /ingredients has a duplicate/],
    ["duplicate outcome", (f) => { f.recipes[0].outcome.push({ item: "CopperBar", amount: 1 }); }, /outcome has a duplicate/],
    ["bad item id", (f) => { f.recipes[0].ingredients[0].item = "Azurite Ore"; }, /item is invalid/],
    ["unknown item", (f) => { f.recipes[0].ingredients[0].item = "jasmiumCrystal"; }, /is not an item in the catalog/],
    ["None as an item", (f) => { f.recipes[0].outcome[0].item = "None"; }, /is not an item in the catalog/],
    ["fractional amount", (f) => { f.recipes[0].ingredients[0].amount = 1.5; }, /amount must be a whole number/],
    ["zero amount", (f) => { f.recipes[0].outcome[0].amount = 0; }, /amount must be a whole number/],
    ["string amount", (f) => { f.recipes[0].outcome[0].amount = "1"; }, /amount must be a whole number/]
  ];
  for (const [label, edit, pattern] of cases) {
    const file = label === "not an object" ? edit() : mutate(edit);
    assert.throws(() => validateRefiningRecipes(file, KNOWN), pattern, label);
  }
});

test("extra fields on a recipe are not passed through", () => {
  const file = good();
  file.recipes[0].perQuality = [1, 2, 3];
  assert.equal("perQuality" in validateRefiningRecipes(file, KNOWN).recipes[0], false);
});

test("the route is authorized for GET only, under the items read scope", () => {
  assert.equal(ROUTE_ACTIONS["GET /api/admin/items/refining"], "admin:items:read");
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(ROUTE_ACTIONS[`${method} /api/admin/items/refining`], undefined, method);
});

test("catalog rows carry a tier only when it is a whole number from 0 to 6", () => {
  const root = mkdtempSync(join(tmpdir(), "catalog-tier-"));
  mkdirSync(join(root, "runtime/data"), { recursive: true });
  const row = (id, tier) => ({ id, name: id, category: "resources", source: "Resources", volume: 1, ...(tier === undefined ? {} : { tier }) });
  writeFileSync(join(root, "runtime/data/admin-items.json"), JSON.stringify([
    row("Tier0", 0), row("Tier3", 3), row("Tier6", 6), row("NoTier"),
    row("Tier7", 7), row("TierNegative", -1), row("TierFraction", 2.5), row("TierString", "3"), row("TierNull", null), row("TierTrue", true)
  ]));
  const byId = new Map(listCatalogItems(root, { limit: 100 }).map((r) => [r.id, r]));
  assert.equal(byId.get("Tier0").tier, 0);
  assert.equal(byId.get("Tier3").tier, 3);
  assert.equal(byId.get("Tier6").tier, 6);
  for (const id of ["NoTier", "Tier7", "TierNegative", "TierFraction", "TierString", "TierNull", "TierTrue"]) {
    assert.equal("tier" in byId.get(id), false, `${id} must have no tier key`);
  }
  assert.equal(byId.get("Tier3").volume, 1, "volume still passes through");
});

test("the shipped refining file loads against the shipped catalog: 59 recipes, build 1.6.0.1, tier on 1952 of 3021 catalog rows", () => {
  const answer = loadRefiningRecipes(REAL_REPO_ROOT);
  assert.ok(answer, "runtime/data/refining-recipes.json is missing");
  assert.equal(answer.source, "1.6.0.1");
  assert.equal(answer.recipes.length, 59);
  assert.equal(new Set(answer.recipes.map((row) => row.row)).size, 59);
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  assert.equal(items.length, 3021);
  assert.equal(items.filter((item) => item.tier !== undefined).length, 1952);
  for (const item of items) if (item.tier !== undefined) assert.ok(Number.isInteger(item.tier) && item.tier >= 0 && item.tier <= 6, item.id);
});
