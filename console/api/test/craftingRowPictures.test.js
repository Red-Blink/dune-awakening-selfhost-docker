import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { craftingRecipeCatalogRows } from "../src/duneDb/presentation.js";

// The Crafting list shows the picture of the catalog item each row lists, so every row carries that item's id. The picture files
// are public/images/items/<id>.png; names are compared exactly (the console is served from a case-sensitive file system).
const items = JSON.parse(readFileSync(new URL("../../../runtime/data/admin-items.json", import.meta.url), "utf8"));
const pictureFiles = new Set(readdirSync(new URL("../../web/public/images/items/", import.meta.url)));
const rows = craftingRecipeCatalogRows(items);
const itemIds = new Set(items.map((item) => item.id));

test("every Crafting row names the catalog item it lists", () => {
  assert.ok(rows.length > 900);
  for (const row of rows) {
    assert.ok(row.itemId, row.recipeId);
    assert.ok(itemIds.has(row.itemId), `${row.recipeId} -> ${row.itemId}`);
  }
  // A building patent row is its own item: the recipe id is the item id.
  for (const row of rows.filter((candidate) => candidate.source === "Building Patents")) assert.equal(row.itemId, row.recipeId);
});

test("most Crafting rows have a picture file, and the rest are left to the placeholder", () => {
  const withPicture = rows.filter((row) => pictureFiles.has(`${row.itemId}.png`));
  assert.ok(withPicture.length / rows.length > 0.9, `${withPicture.length} of ${rows.length}`);
  assert.ok(pictureFiles.has("image-unavailable.png"));
});
