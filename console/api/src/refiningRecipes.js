import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { catalogItemIds } from "./adminCatalog.js";

// Read-only refining data: the shipped file runtime/data/refining-recipes.json, served by
// GET /api/admin/items/refining. The file is produced from the game's own recipe export, one row
// per recipe whose station is a refinery, with the export's field names. It is data that ships
// with the release, never read from a database, and it is checked on every load: a bad edit fails
// loudly instead of serving a half-valid answer, and an ingredient or outcome whose id the catalog file does
// not know is refused even though the producer already drops such recipes. The check uses the catalog file's
// lookup, which also knows grant-id aliases and rows the catalog list route hides (building patents, ended
// events), so an accepted id is not always a row of GET /api/admin/items/catalog.
//
// A Console without the file answers "not installed" (loadRefiningRecipes returns null), which is
// not an error: the file arrives from the game-data release, separately from this code.

const ID = /^[A-Za-z0-9_-]{1,240}$/;
const FILE = "runtime/data/refining-recipes.json";
const cache = new Map();

// A rejected file is remembered under the same stamp and catalog identity, so a bad file is parsed and
// validated once, not on every request.
function remember(file, entry) {
  if (cache.size > 16) cache.clear();
  cache.set(file, entry);
}

function noDuplicates(values, where) {
  if (new Set(values).size !== values.length) fail(`${where} has a duplicate`);
}

function fail(message) {
  throw new Error(`${FILE}: ${message}`);
}

function isId(value) {
  return typeof value === "string" && ID.test(value);
}

function isCount(value, min) {
  return typeof value === "number" && Number.isInteger(value) && value >= min;
}

function itemList(value, where, known) {
  if (!Array.isArray(value) || !value.length) fail(`${where} must be a non-empty list`);
  const items = value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail(`${where}[${index}] must be an object`);
    if (!isId(entry.item)) fail(`${where}[${index}].item is invalid`);
    if (!known.has(entry.item)) fail(`${where}[${index}].item ${entry.item} is not an item in the catalog`);
    if (!isCount(entry.amount, 1)) fail(`${where}[${index}].amount must be a whole number of at least 1`);
    return { item: entry.item, amount: entry.amount };
  });
  noDuplicates(items.map((entry) => entry.item), where);
  return items;
}

// knownIds is the set of item ids the catalog has. Returns the answer: { source, recipes } with the
// recipes sorted by row, in byte order, so two copies of the same data always answer the same way.
export function validateRefiningRecipes(file, knownIds) {
  if (!file || typeof file !== "object" || Array.isArray(file)) fail("must be an object");
  if (typeof file.source !== "string" || !file.source.trim() || file.source.length > 200) fail("source must be a short non-empty string");
  if (!Array.isArray(file.recipes) || !file.recipes.length) fail("recipes must be a non-empty list");
  const seen = new Set();
  const recipes = file.recipes.map((row, index) => {
    const where = `recipes[${index}]`;
    if (!row || typeof row !== "object" || Array.isArray(row)) fail(`${where} must be an object`);
    if (!isId(row.row)) fail(`${where}.row is invalid`);
    if (seen.has(row.row)) fail(`${where}.row ${row.row} is a duplicate`);
    seen.add(row.row);
    if (!Array.isArray(row.stations) || !row.stations.length || row.stations.some((station) => !isId(station))) fail(`${where}.stations must be a non-empty list of station names`);
    noDuplicates(row.stations, `${where}.stations`);
    if (typeof row.craftingTimeSec !== "number" || !Number.isFinite(row.craftingTimeSec) || row.craftingTimeSec < 0) fail(`${where}.craftingTimeSec must be a number of 0 or more`);
    if (!isCount(row.waterIn, 0)) fail(`${where}.waterIn must be a whole number of 0 or more`);
    if (!isCount(row.waterOut, 0)) fail(`${where}.waterOut must be a whole number of 0 or more`);
    return {
      row: row.row,
      stations: [...row.stations],
      craftingTimeSec: row.craftingTimeSec,
      waterIn: row.waterIn,
      waterOut: row.waterOut,
      ingredients: itemList(row.ingredients, `${where}.ingredients`, knownIds),
      outcome: itemList(row.outcome, `${where}.outcome`, knownIds)
    };
  });
  recipes.sort((a, b) => (a.row < b.row ? -1 : a.row > b.row ? 1 : 0));
  return { source: file.source, recipes };
}

// null when the file is not there; an Error when it is there and wrong.
export function loadRefiningRecipes(repoRoot) {
  const file = resolve(repoRoot, FILE);
  let stat;
  try {
    stat = statSync(file, { bigint: true });
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const catalog = catalogItemIds(repoRoot);
  const stamp = `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
  const cached = cache.get(file);
  // The catalog object is replaced when admin-items.json changes, so a new catalog re-checks the ids.
  if (cached && cached.stamp === stamp && cached.catalog === catalog && cached.answer) return cached.answer;
  if (cached && cached.stamp === stamp && cached.catalog === catalog) throw cached.error;
  try {
    const answer = validateRefiningRecipes(JSON.parse(readFileSync(file, "utf8")), catalog);
    remember(file, { stamp, catalog, answer });
    return answer;
  } catch (error) {
    remember(file, { stamp, catalog, error });
    throw error;
  }
}
