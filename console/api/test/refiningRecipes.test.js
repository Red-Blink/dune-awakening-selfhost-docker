import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after, mock } from "node:test";
import { loadRefiningRecipes, validateRefiningRecipes } from "../src/refiningRecipes.js";
import { listCatalogItems, resolveCatalogItem } from "../src/adminCatalog.js";
import { ROUTE_ACTIONS, actionForRoute } from "../src/actions.js";

// Every temp folder a test makes is removed when the file is done.
const roots = [];
function tempRoot(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}
after(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

const REPO_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const KNOWN = new Map([["AzuriteOre", {}], ["CopperBar", {}], ["BauxiteOre", {}], ["AluminiumBar", {}]]);

function recipe(row = "CopperRecipe") {
  return { row, stations: ["LargeOreRefinery"], craftingTimeSec: 3, waterIn: 0, waterOut: 0, ingredients: [{ item: "AzuriteOre", amount: 2 }], outcome: [{ item: "CopperBar", amount: 1 }] };
}

function good() {
  return { source: "game build test", recipes: [recipe()] };
}

function installRoot({ catalogIds = ["AzuriteOre", "CopperBar", "BauxiteOre", "AluminiumBar"], refining } = {}) {
  const root = tempRoot("refining-root-");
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
    ["no source", (f) => { delete f.source; }, /source must be a short name of the game build/],
    ["blank source", (f) => { f.source = "  "; }, /source must be a short name of the game build/],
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
    ["string amount", (f) => { f.recipes[0].outcome[0].amount = "1"; }, /amount must be a whole number/],
    ["absurd amount", (f) => { f.recipes[0].outcome[0].amount = 1e21; }, /amount must be a whole number/],
    ["absurd waterIn", (f) => { f.recipes[0].waterIn = 1e21; }, /waterIn/],
    ["absurd crafting time", (f) => { f.recipes[0].craftingTimeSec = 1e21; }, /craftingTimeSec/],
    ["negative zero time", (f) => { f.recipes[0].craftingTimeSec = -0; }, /craftingTimeSec/],
    ["negative zero waterOut", (f) => { f.recipes[0].waterOut = -0; }, /waterOut/]
  ];
  for (const [label, edit, pattern] of cases) {
    const file = label === "not an object" ? edit() : mutate(edit);
    assert.throws(() => validateRefiningRecipes(file, KNOWN), pattern, label);
  }
});

test("a recipe may have no item outcome only when it returns water", () => {
  const waterOnly = good();
  Object.assign(waterOnly.recipes[0], { waterOut: 25, outcome: [] });
  assert.deepEqual(validateRefiningRecipes(waterOnly, KNOWN).recipes[0].outcome, []);
  const noOutput = good();
  noOutput.recipes[0].outcome = [];
  assert.throws(() => validateRefiningRecipes(noOutput, KNOWN), /outcome must be a non-empty list/, "no item and no water is refused");
  const noIngredients = good();
  Object.assign(noIngredients.recipes[0], { waterOut: 25, outcome: [], ingredients: [] });
  assert.throws(() => validateRefiningRecipes(noIngredients, KNOWN), /ingredients must be a non-empty list/, "ingredients are always required");
  const notAList = good();
  Object.assign(notAList.recipes[0], { waterOut: 25, outcome: "none" });
  assert.throws(() => validateRefiningRecipes(notAList, KNOWN), /outcome must be a non-empty list/, "an empty outcome is a list, not a string");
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

test("the router itself resolves GET to the items read scope and every other verb to no action, so the gate refuses it", () => {
  assert.equal(actionForRoute("/api/admin/items/refining", "GET"), "admin:items:read");
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) assert.equal(actionForRoute("/api/admin/items/refining", method), null, method);
  for (const path of ["/api/admin/items/refining/", "/api/admin/items/Refining", "/api/admin/items/refining%2F"]) assert.equal(actionForRoute(path, "GET"), null, path);
});

test("catalog rows carry a tier only when it is a whole number from 0 to 6", () => {
  const root = tempRoot("catalog-tier-");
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

test("an item id the catalog knows only as a grant-id alias, or only as a row the list hides, is accepted", () => {
  const root = installRoot({ refining: { source: "x", recipes: [{ ...recipe(), ingredients: [{ item: "GrantAliasSpelling", amount: 1 }], outcome: [{ item: "Hidden_Set_Patent", amount: 1 }] }] } });
  writeFileSync(join(root, "runtime/data/admin-items.json"), JSON.stringify([
    { id: "RowSpelling", grantId: "GrantAliasSpelling", name: "Alias", category: "resources", source: "Resources" },
    { id: "Hidden_Set_Patent", name: "Hidden", category: "buildings", source: "BuildingSets" }
  ]));
  assert.equal(listCatalogItems(root, { limit: 100 }).some((row) => row.id === "Hidden_Set_Patent"), false, "the list route hides this row");
  assert.equal(loadRefiningRecipes(root).recipes.length, 1);
});

test("an item id with a dot or an ampersand is accepted when the catalog has it, and still refused when it does not", () => {
  const known = new Map([["MTX_Leto_Flag_w._Flagpole_Patent", {}], ["MTX_Leto_Chair_&_Desk_pack_Patent", {}], ["CopperBar", {}]]);
  const file = { source: "x", recipes: [{ ...recipe(), ingredients: [{ item: "MTX_Leto_Flag_w._Flagpole_Patent", amount: 1 }], outcome: [{ item: "MTX_Leto_Chair_&_Desk_pack_Patent", amount: 1 }] }] };
  assert.equal(validateRefiningRecipes(file, known).recipes.length, 1);
  assert.throws(() => validateRefiningRecipes(file, new Map([["CopperBar", {}]])), /is not an item in the catalog/);
});

test("a file rejected for an unknown item is read again when the catalog gains that item", () => {
  const root = installRoot({ catalogIds: ["AzuriteOre"], refining: good() });
  assert.throws(() => loadRefiningRecipes(root), /CopperBar is not an item in the catalog/);
  writeFileSync(join(root, "runtime/data/admin-items.json"), JSON.stringify(["AzuriteOre", "CopperBar"].map((id) => ({ id, name: id, category: "resources", source: "Resources" }))));
  assert.equal(loadRefiningRecipes(root).recipes.length, 1);
});

test("with the refining file present, a missing or unreadable catalog file is an error, not an empty answer", () => {
  const missing = installRoot({ refining: good() });
  rmSync(join(missing, "runtime/data/admin-items.json"));
  assert.throws(() => loadRefiningRecipes(missing), { code: "ENOENT" });
  const broken = installRoot({ refining: good() });
  writeFileSync(join(broken, "runtime/data/admin-items.json"), "{ not json");
  assert.throws(() => loadRefiningRecipes(broken), { name: "SyntaxError" });
});

test("the answer is shared between requests, so it cannot be changed", () => {
  const answer = loadRefiningRecipes(installRoot({ refining: good() }));
  assert.equal(Object.isFrozen(answer), true);
  assert.equal(Object.isFrozen(answer.recipes[0].ingredients[0]), true);
  assert.throws(() => { "use strict"; answer.recipes[0].waterIn = 5; }, TypeError);
});

test("a tier also reaches the row that give and fill use, by catalog id and by grant id", () => {
  const root = tempRoot("catalog-tier-grant-");
  mkdirSync(join(root, "runtime/data"), { recursive: true });
  writeFileSync(join(root, "runtime/data/admin-items.json"), JSON.stringify([
    { id: "TieredRow", grantId: "TieredGrant", name: "Tiered", category: "resources", source: "Resources", volume: 1, tier: 4 },
    { id: "PlainRow", name: "Plain", category: "resources", source: "Resources", volume: 1 }
  ]));
  assert.equal(resolveCatalogItem(root, { itemId: "TieredRow" }).tier, 4);
  assert.equal(resolveCatalogItem(root, { itemId: "TieredGrant" }).tier, 4);
  assert.equal("tier" in resolveCatalogItem(root, { itemId: "PlainRow" }), false);
});

test("a file far larger than the real one is refused without being read, and judged once", () => {
  const root = installRoot({ refining: good() });
  writeFileSync(join(root, "runtime/data/refining-recipes.json"), JSON.stringify(good()) + " ".repeat(1_100_000));
  let first;
  assert.throws(() => loadRefiningRecipes(root), (error) => { first = error; return /too large/.test(error.message); });
  assert.throws(() => loadRefiningRecipes(root), (error) => error === first);
});

test("the size limit is exact: a file of exactly 1000000 bytes is read, one byte more is refused unread", () => {
  const root = installRoot({ refining: good() });
  const text = JSON.stringify(good());
  const file = join(root, "runtime/data/refining-recipes.json");
  writeFileSync(file, text + " ".repeat(1_000_000 - text.length));
  assert.equal(loadRefiningRecipes(root).recipes.length, 1);
  writeFileSync(file, text + " ".repeat(1_000_001 - text.length));
  assert.throws(() => loadRefiningRecipes(root), /too large/);
});

test("a read failure belongs to the machine, not the file: it is not remembered, and the next call tries again", (context) => {
  const root = installRoot({ refining: good() });
  const failing = mock.method(fs, "openSync", () => { throw Object.assign(new Error("too many open files"), { code: "EMFILE" }); });
  syncBuiltinESMExports();
  try {
    let first;
    assert.throws(() => loadRefiningRecipes(root), (error) => { first = error; return error.code === "EMFILE"; });
    assert.throws(() => loadRefiningRecipes(root), (error) => error.code === "EMFILE" && error !== first, "a second, new error, not the remembered one");
  } finally {
    failing.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(loadRefiningRecipes(root).recipes.length, 1, "once the machine can read again the file is served");
});

test("a folder, a pipe or any other file that is not a regular file is refused without being read, and judged once", () => {
  const root = installRoot({ refining: good() });
  const file = join(root, "runtime/data/refining-recipes.json");
  rmSync(file);
  mkdirSync(file);
  let first;
  assert.throws(() => loadRefiningRecipes(root), (error) => { first = error; return /not a regular file/.test(error.message); });
  assert.throws(() => loadRefiningRecipes(root), (error) => error === first);
});

test("a good answer is dropped when the file changes or is removed", () => {
  const root = installRoot({ refining: good() });
  const file = join(root, "runtime/data/refining-recipes.json");
  const first = loadRefiningRecipes(root);
  writeFileSync(file, JSON.stringify({ source: "game build test two", recipes: [recipe("OneRecipe"), recipe("TwoRecipe")] }));
  const second = loadRefiningRecipes(root);
  assert.notEqual(second, first);
  assert.equal(second.recipes.length, 2, "a file of a different length is read again");
  writeFileSync(file, "{ not json");
  assert.throws(() => loadRefiningRecipes(root), { name: "SyntaxError" });
  rmSync(file);
  assert.equal(loadRefiningRecipes(root), null, "a removed file is no refining data, not the last good answer");
});

test("recipe rows sort in byte order, and a fractional crafting time is kept as it is", () => {
  const file = { source: "game build test", recipes: [recipe("AluminiumBar_FastRefinery_Recipe"), recipe("AluminiumBarRecipe")] };
  file.recipes[0].craftingTimeSec = 7.5;
  const answer = validateRefiningRecipes(file, KNOWN);
  assert.deepEqual(answer.recipes.map((row) => row.row), ["AluminiumBarRecipe", "AluminiumBar_FastRefinery_Recipe"]);
  assert.equal(answer.recipes[1].craftingTimeSec, 7.5);
});

test("names that mean something to an object are never a row or a station", () => {
  for (const name of ["__proto__", "constructor", "prototype", "toString"]) {
    const asRow = good();
    asRow.recipes[0].row = name;
    assert.throws(() => validateRefiningRecipes(asRow, KNOWN), /row is invalid/, name);
    const asStation = good();
    asStation.recipes[0].stations = [name];
    assert.throws(() => validateRefiningRecipes(asStation, KNOWN), /stations must be/, name);
  }
});

test("the build name and the ids have exact limits and a character set", () => {
  const named = (source) => ({ ...good(), source });
  assert.equal(validateRefiningRecipes(named("a".repeat(200)), KNOWN).source.length, 200);
  assert.throws(() => validateRefiningRecipes(named("a".repeat(201)), KNOWN), /source must be/);
  assert.equal(validateRefiningRecipes(named("game build 1.6.0.1 (test)"), KNOWN).source, "game build 1.6.0.1 (test)");
  for (const bad of ["line one\nline two", "<script>", "tab\there", "a\u0000b", "   "]) assert.throws(() => validateRefiningRecipes(named(bad), KNOWN), /source must be/, JSON.stringify(bad));
  const withRow = (row) => { const file = good(); file.recipes[0].row = row; return file; };
  assert.equal(validateRefiningRecipes(withRow("R".repeat(240)), KNOWN).recipes[0].row.length, 240);
  assert.throws(() => validateRefiningRecipes(withRow("R".repeat(241)), KNOWN), /row is invalid/);
  const longItem = "I".repeat(240);
  const known = new Map([...KNOWN, [longItem, {}], ["I".repeat(241), {}]]);
  const withItem = (item) => { const file = good(); file.recipes[0].ingredients = [{ item, amount: 1 }]; return file; };
  assert.equal(validateRefiningRecipes(withItem(longItem), known).recipes[0].ingredients[0].item.length, 240);
  assert.throws(() => validateRefiningRecipes(withItem("I".repeat(241)), known), /item is invalid/);
});

// The data file of the shipped release, when this checkout has one. Without it (this change on its own,
// before the data arrives) the test is skipped, so either merge order passes.
const SHIPPED = join(REPO_ROOT, "runtime/data/refining-recipes.json");
test("the shipped refining file, when present, loads against the shipped catalog", { skip: !existsSync(SHIPPED) && "no refining data file in this checkout" }, () => {
  const answer = loadRefiningRecipes(REPO_ROOT);
  assert.ok(answer && answer.recipes.length > 0);
  const rows = answer.recipes.map((row) => row.row);
  assert.deepEqual(rows, [...rows].sort(), "sorted in byte order");
  assert.equal(new Set(rows).size, rows.length, "no repeated row");
  for (const row of answer.recipes) {
    assert.ok(Number.isFinite(row.craftingTimeSec) && row.craftingTimeSec >= 0, row.row);
    assert.ok(row.ingredients.length > 0 && (row.outcome.length > 0 || row.waterOut > 0), row.row);
  }
});
