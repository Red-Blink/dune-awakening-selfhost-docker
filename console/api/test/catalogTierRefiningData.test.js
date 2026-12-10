import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Guards the two shipped data files, with plain file reads and no application
// code: the item catalog (runtime/data/admin-items.json, whose rows may carry
// an optional whole-number `tier` from 0 to 6) and the refining recipes
// (runtime/data/refining-recipes.json).
//
// These are invariants, not exact counts. The row counts, the number of rows
// that carry a tier and the number of recipes change with every data refresh,
// so none of them is pinned here. What must hold after any refresh: ids are
// unique, `tier` stays a whole number from 0 to 6 (never null), the tier values
// are not lost wholesale, and every recipe only names item ids that the catalog
// shipped next to it contains.
const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));
const catalog = readJson("../../../runtime/data/admin-items.json");
const refining = readJson("../../../runtime/data/refining-recipes.json");
const catalogIds = new Set(catalog.map((row) => row.id));

// Plain code-unit comparison: the same order as a byte-order sort for these ASCII row names.
const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

test("catalog ids are unique", () => {
  assert.ok(Array.isArray(catalog) && catalog.length > 0, "catalog is a non-empty array");
  for (const row of catalog) {
    assert.equal(typeof row.id, "string", "every row has a string id");
    assert.ok(row.id.length > 0, "ids are not empty");
  }
  assert.equal(catalogIds.size, catalog.length, "ids are unique");
});

test("every tier present is a whole number from 0 to 6 and never null", () => {
  for (const row of catalog) {
    if (!("tier" in row)) continue;
    assert.ok(row.tier !== null, `${row.id}: tier is null`);
    assert.ok(Number.isInteger(row.tier) && row.tier >= 0 && row.tier <= 6, `${row.id}: tier ${row.tier}`);
  }
});

test("tiers are not lost wholesale: a floor of tiered rows and two sample rows", () => {
  const tiered = catalog.filter((row) => "tier" in row).length;
  assert.ok(tiered >= 1500, `only ${tiered} catalog rows carry a tier`);
  const tierOf = (id) => catalog.find((row) => row.id === id)?.tier;
  assert.equal(tierOf("AluminiumBar"), 4, "AluminiumBar tier");
  assert.equal(tierOf("CopperBar"), 1, "CopperBar tier");
});

test("refining file has exactly the keys source and recipes, and a non-empty source", () => {
  assert.deepEqual(Object.keys(refining).sort(), ["recipes", "source"]);
  assert.equal(typeof refining.source, "string");
  assert.ok(refining.source.length > 0, "source is not empty");
  assert.ok(Array.isArray(refining.recipes) && refining.recipes.length > 0, "recipes is a non-empty array");
});

test("refining rows are unique and sorted in byte order", () => {
  const rows = refining.recipes.map((recipe) => recipe.row);
  for (const row of rows) assert.ok(typeof row === "string" && row.length > 0, "every recipe has a row name");
  assert.equal(new Set(rows).size, rows.length, "recipe rows are unique");
  assert.deepEqual(rows, [...rows].sort(byteOrder));
});

test("every ingredient and outcome item id is in the catalog and every amount is a whole number of at least 1", () => {
  for (const recipe of refining.recipes) {
    assert.ok(recipe.ingredients.length > 0, `${recipe.row}: has ingredients`);
    // A recipe that only returns water (the ice refinery's water recipe) has no item output: its outcome
    // is empty and its waterOut is above 0. Any other recipe needs at least one outcome item.
    assert.ok(recipe.outcome.length > 0 || recipe.waterOut > 0, `${recipe.row}: has an outcome (or returns water)`);
    for (const entry of [...recipe.ingredients, ...recipe.outcome]) {
      assert.ok(catalogIds.has(entry.item), `${recipe.row}: ${entry.item} is not in the catalog`);
      assert.ok(Number.isInteger(entry.amount) && entry.amount >= 1, `${recipe.row}: ${entry.item} amount ${entry.amount}`);
    }
  }
});
