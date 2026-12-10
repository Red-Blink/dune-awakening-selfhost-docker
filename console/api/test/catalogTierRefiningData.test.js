import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Data-only checks on the two shipped files: the item catalog (with the
// optional whole-number `tier`) and the refining recipes for game build
// 1.6.0.1. Plain file reads, no application code.
const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));
const catalog = readJson("../../../runtime/data/admin-items.json");
const refining = readJson("../../../runtime/data/refining-recipes.json");

test("catalog keeps its 3021 rows and 1952 of them carry a tier", () => {
  assert.equal(catalog.length, 3021);
  assert.equal(new Set(catalog.map((row) => row.id)).size, 3021, "ids are unique");
  assert.equal(catalog.filter((row) => "tier" in row).length, 1952);
});

test("every tier is a whole number from 0 to 6, placed after stackSize", () => {
  for (const row of catalog) {
    if (!("tier" in row)) continue;
    assert.ok(Number.isInteger(row.tier) && row.tier >= 0 && row.tier <= 6, `${row.id}: tier ${row.tier}`);
    const keys = Object.keys(row);
    assert.equal(keys[keys.indexOf("tier") - 1], "stackSize", `${row.id}: tier follows stackSize`);
  }
});

test("refining file names build 1.6.0.1 and holds 59 recipes sorted by row", () => {
  assert.deepEqual(Object.keys(refining), ["source", "recipes"]);
  assert.equal(refining.source, "1.6.0.1");
  assert.equal(refining.recipes.length, 59);
  const rows = refining.recipes.map((recipe) => recipe.row);
  assert.equal(new Set(rows).size, 59, "recipe rows are unique");
  assert.deepEqual(rows, [...rows].sort());
});

test("every ingredient and outcome id of every recipe is in the shipped catalog", () => {
  const known = new Set(catalog.map((row) => row.id));
  for (const recipe of refining.recipes) {
    assert.ok(recipe.ingredients.length > 0 && recipe.outcome.length > 0, `${recipe.row}: has ingredients and an outcome`);
    for (const entry of [...recipe.ingredients, ...recipe.outcome]) {
      assert.ok(known.has(entry.item), `${recipe.row}: ${entry.item} is not in the catalog`);
      assert.ok(Number.isInteger(entry.amount) && entry.amount > 0, `${recipe.row}: ${entry.item} amount`);
    }
  }
});
