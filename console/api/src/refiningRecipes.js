import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { catalogItemIds } from "./adminCatalog.js";

// Read-only refining data: the file runtime/data/refining-recipes.json, served by
// GET /api/admin/items/refining. It holds the game's refining recipes, one row per recipe whose station
// is a refinery, with the game export's field names. It ships in runtime/data with the release, so a local edit is
// replaced on update, and it is never read from a database. It is checked on every load: a bad edit fails
// loudly instead of serving a half-valid answer, and an ingredient or outcome whose id the catalog file does
// not know is refused. The check uses the catalog file's
// lookup, which also knows grant-id aliases and rows the catalog list route hides (building patents, ended
// events), so an accepted id is not always a row of GET /api/admin/items/catalog.
//
// A Console without the file answers "not installed" (loadRefiningRecipes returns null), which is
// not an error: an install that does not have the file yet answers 404.

const ID = /^[A-Za-z0-9_-]{1,240}$/;
// Names that mean something to an object are never a row or a station, whatever else the data holds.
const RESERVED = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty"]);
// The name of the game build the data came from: letters, digits, spaces and a few separators.
const SOURCE = /^[A-Za-z0-9 _.,:()+/-]{1,200}$/;
// An item id is checked against the catalog file as well, so it may use the same characters the catalog does
// (a few catalog ids carry "." or "&"); rows and stations keep the stricter name set.
const ITEM_ID = /^[A-Za-z0-9_./:&-]{1,240}$/;
// Counts and times far beyond anything the game has are refused rather than served.
const MAX_COUNT = 1_000_000_000;
const MAX_SECONDS = 1_000_000;
// The shipped file is about 14 KB; anything near this size is not that file.
const MAX_FILE_BYTES = 1_000_000n;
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
  return typeof value === "string" && ID.test(value) && !RESERVED.has(value);
}

function isItemId(value) {
  return typeof value === "string" && ITEM_ID.test(value);
}

// A whole number from min to MAX_COUNT; negative zero is not a count.
function isCount(value, min) {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= MAX_COUNT && !Object.is(value, -0);
}

function isSeconds(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_SECONDS && !Object.is(value, -0);
}

// The answer is shared by every request until the file changes, so it is frozen.
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

// allowEmpty is for an outcome with no item: a recipe that only returns water (waterOut above 0).
function itemList(value, where, known, allowEmpty = false) {
  if (!Array.isArray(value) || (!value.length && !allowEmpty)) fail(`${where} must be a non-empty list`);
  const items = value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail(`${where}[${index}] must be an object`);
    if (!isItemId(entry.item)) fail(`${where}[${index}].item is invalid`);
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
  if (typeof file.source !== "string" || !file.source.trim() || !SOURCE.test(file.source)) fail("source must be a short name of the game build");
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
    if (!isSeconds(row.craftingTimeSec)) fail(`${where}.craftingTimeSec must be a number of 0 or more`);
    if (!isCount(row.waterIn, 0)) fail(`${where}.waterIn must be a whole number of 0 or more`);
    if (!isCount(row.waterOut, 0)) fail(`${where}.waterOut must be a whole number of 0 or more`);
    return {
      row: row.row,
      stations: [...row.stations],
      craftingTimeSec: row.craftingTimeSec,
      waterIn: row.waterIn,
      waterOut: row.waterOut,
      ingredients: itemList(row.ingredients, `${where}.ingredients`, knownIds),
      outcome: itemList(row.outcome, `${where}.outcome`, knownIds, row.waterOut > 0)
    };
  });
  recipes.sort((a, b) => (a.row < b.row ? -1 : a.row > b.row ? 1 : 0));
  return { source: file.source, recipes };
}

// One descriptor, one bounded read: the text, or null when the file is larger than the limit.
function readBounded(file) {
  const fd = openSync(file, "r");
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${FILE}: not a regular file`);
    const limit = Number(MAX_FILE_BYTES);
    const buffer = Buffer.allocUnsafe(limit + 1);
    let used = 0;
    while (used <= limit) {
      const count = readSync(fd, buffer, used, limit + 1 - used, null);
      if (!count) break;
      used += count;
    }
    return used > limit ? null : buffer.toString("utf8", 0, used);
  } finally {
    closeSync(fd);
  }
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
  // Only a regular file is read: a FIFO or a device could block the one thread that serves every request.
  if (!stat.isFile()) {
    const error = new Error(`${FILE}: not a regular file`);
    remember(file, { stamp, catalog, error });
    throw error;
  }
  if (stat.size > MAX_FILE_BYTES) {
    const error = new Error(`${FILE}: the file is too large`);
    remember(file, { stamp, catalog, error });
    throw error;
  }
  // A read failure (too many open files, a busy disk) is the machine's, not the file's, so it is not remembered:
  // the next request tries again. Only a file that was read and found wrong is remembered.
  let text;
  try {
    text = readBounded(file);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  if (text === null) {
    // The file grew past the limit between the check and the read.
    const error = new Error(`${FILE}: the file is too large`);
    remember(file, { stamp, catalog, error });
    throw error;
  }
  try {
    const answer = deepFreeze(validateRefiningRecipes(JSON.parse(text), catalog));
    remember(file, { stamp, catalog, answer });
    return answer;
  } catch (error) {
    remember(file, { stamp, catalog, error });
    throw error;
  }
}
