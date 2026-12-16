import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { installedWorldBuild, supportsBloodAndIce } from "./services/installedGameBuild.js";
import { listedTemplateId } from "./duneDb/typedContainerRules.js";

const adminItemsCache = new Map();
const catalogSpellings = new WeakMap();

// Index each catalog snapshot once. Exact IDs win, and custom IDs keep their spelling.
export function canonicalCatalogItemId(byId, id) {
  if (byId.has(id)) return id;
  let spellings = catalogSpellings.get(byId);
  if (!spellings) {
    spellings = new Map();
    for (const key of byId.keys()) {
      const folded = key.toLowerCase();
      if (!spellings.has(folded)) spellings.set(folded, key);
    }
    catalogSpellings.set(byId, spellings);
  }
  return spellings.get(id.toLowerCase()) ?? id;
}

function loadAdminItemsCatalog(repoRoot) {
  const file = resolve(repoRoot, "runtime/data/admin-items.json");
  let stat;
  try {
    stat = statSync(file, { bigint: true });
  } catch {
    const items = JSON.parse(readFileSync(file, "utf8"));
    const byId = new Map(items.map((item) => [String(item?.id || ""), item]));
    addGrantIdLookups(byId, items);
    return { items, byId };
  }
  const stamp = `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
  const cached = adminItemsCache.get(file);
  if (cached && cached.stamp === stamp) return cached;
  const items = JSON.parse(readFileSync(file, "utf8"));
  const byId = new Map();
  for (const item of items) {
    const id = String(item?.id || "");
    if (id && !byId.has(id)) byId.set(id, item);
  }
  addGrantIdLookups(byId, items);
  const entry = { stamp, items, byId };
  if (adminItemsCache.size > 16) adminItemsCache.clear();
  adminItemsCache.set(file, entry);
  return entry;
}

// A catalog row may carry `grantId`: the id the game's item tables use for the item,
// when that differs from the row's `id`. The row's `id` is the key of the game's
// building-unlock data (which spells "MTX_Neut_DesertMechanicSet02_Patent" without
// the underscore the item table has), so the unlock list, the ownership status and
// the research lock keep using it, while everything that hands the item to a player
// (give, fill, care packages, the command line) sends the grantId. A lookup by
// either spelling finds the same row. An id that is also some row's own id is never
// taken over by an alias.
function addGrantIdLookups(byId, items) {
  for (const item of items) {
    const grantId = String(item?.grantId || "");
    if (grantId && !byId.has(grantId)) byId.set(grantId, item);
  }
}

// These are actor customization IDs, not inventory token templates (#270).
const DIRECT_CUSTOMIZATION_IDS = new Set([
  "Halloween2026_Radsuit_Variant", "Halloween2026_PlagueDoctorMask_Hood",
  "Halloween2026_PlagueDoctorMask_NoHood", "Swatch_Halloween2026"
]);
export function isDirectCustomizationUnlock(item = {}) {
  return DIRECT_CUSTOMIZATION_IDS.has(String(item.itemId || item.id || ""));
}

const CUSTOMIZATION_GROUPS = Object.freeze([
  { id: "halloween-2026", name: "Halloween 2026", matches: (itemId) => DIRECT_CUSTOMIZATION_IDS.has(itemId) },
  { id: "atreides", name: "Atreides", matches: (itemId) => /^B1C3_Atre/i.test(itemId) },
  { id: "harkonnen", name: "Harkonnen", matches: (itemId) => /^B1C3_Hark/i.test(itemId) },
  { id: "smuggler", name: "Smuggler", matches: (itemId) => /^(?:MTX_)?B1C3_Smug/i.test(itemId) },
  { id: "dune-man", name: "Dune Man", matches: (itemId) => /^MTX_B1C2_DuneMan/i.test(itemId) },
  { id: "filmic-archive", name: "Filmic Archive", matches: (itemId) => /^(?:MTX_Fremen_FedaykinArmor_SetVariant|MTX_Atre_CaladanTrenchcoat_SetVariant|MTX_Sard_Scout_SetVariant)$/i.test(itemId) }
]);

const KNOWN_DLC_REQUIREMENTS = Object.freeze([
  {
    name: "Lost Harvest",
    steamAppId: "3596900",
    matches: (itemId) => /^(?:MTX_B1C2_DuneMan|MTX_Neut_DesertMechanic)/i.test(itemId)
  }
]);

// Names are compared ignoring case and ignoring which apostrophe is used. The game
// writes many names with a typographic apostrophe (the right single quotation mark
// in "Smuggler's Stillsuit Boots") while a keyboard types a straight one, so both
// must find the same row. runtime/scripts/admin-tools.sh (resolve_item) folds the
// same five characters: U+2018, U+2019, U+201B, U+02BC and U+2032.
const APOSTROPHE_LIKE = /[‘’‛ʼ′]/g;

export function foldItemName(value) {
  return String(value ?? "").replace(APOSTROPHE_LIKE, "'").toLowerCase();
}

// A display name can match more than one catalog row. This rule decides which
// row wins, and runtime/scripts/admin-tools.sh (resolve_item, used by
// "dune admin grant-item") applies the same four steps, so the console and the
// command line agree:
//   1. Rows with the same id are one item (the catalog lists a few ids under
//      two categories); the first row wins, like an id lookup.
//   2. Of several different ids, the one that is exactly the text typed wins.
//   3. Otherwise the only row that is not a schematic wins.
//   4. Otherwise the name is ambiguous and the caller must pick by id.
// Old names are not aliased: a name that no catalog row carries resolves only
// if it is an exact id.
function nameMatchIds(rows) {
  return [...new Set(rows.map((item) => String(item.id || "")))];
}

function pickNameMatch(rows, typed) {
  const firstById = new Map();
  for (const item of rows) {
    const id = String(item.id || "");
    if (!firstById.has(id)) firstById.set(id, item);
  }
  const unique = [...firstById.values()];
  if (unique.length === 1) return unique[0];
  const sameId = unique.filter((item) => String(item.id || "") === typed);
  if (sameId.length === 1) return sameId[0];
  const nonSchematics = unique.filter((item) => String(item.category || "").toLowerCase() !== "schematics");
  if (nonSchematics.length === 1) return nonSchematics[0];
  return null;
}

export function resolveCatalogItem(repoRoot, { itemName = "", itemId = "" } = {}, { container = false } = {}) {
  const value = String(itemId || itemName || "").trim();
  if (!value || value.length > 240 || /[\r\n]/.test(value)) throw new Error("Item name or id is required");

  const { items, byId } = loadAdminItemsCatalog(repoRoot);
  const mode = itemId ? "id" : "name";
  if (mode === "id") {
    const exact = byId.get(container ? canonicalCatalogItemId(byId, value) : value);
    return normalizeItem(exact || { id: value, name: value, category: "manual", source: "manual" }, repoRoot, { forGrant: true });
  }

  const folded = foldItemName(value);
  const exactNames = items.filter((item) => foldItemName(item.name) === folded && !isEndedEventItem(item, repoRoot));
  if (exactNames.length > 0) {
    const winner = pickNameMatch(exactNames, value);
    if (winner) return normalizeItem(winner, repoRoot, { forGrant: true });
    throw new Error(`Ambiguous item name: ${value}. Select the item by its exact catalog ID: ${nameMatchIds(exactNames).join(", ")}.`);
  }

  const exactId = byId.get(value);
  if (exactId) return normalizeItem(exactId, repoRoot, { forGrant: true });
  throw new Error(`No item found for: ${value}`);
}

// runtime/data/item-renames.json lists the names the game changed in the 1.6.0
// release. It never makes an old name resolve (names are not aliased); it only
// lets a failed or changed lookup say what the old name belonged to.
export function listItemRenames(repoRoot) {
  try {
    const parsed = JSON.parse(readFileSync(resolve(repoRoot, "runtime/data/item-renames.json"), "utf8"));
    return (Array.isArray(parsed?.renames) ? parsed.renames : [])
      .filter((row) => row && row.id && row.oldName && row.newName)
      .map((row) => ({ id: String(row.id), oldName: String(row.oldName), newName: String(row.newName) }));
  } catch {
    return [];
  }
}

function renamedFromText(renames) {
  return renames.map((row) => `"${row.newName}" (${row.id})`).join(", ");
}

// Checks one name typed into a saved item (a Care Package entry that holds a name
// and no id) against the catalog as it is now. Returns:
//   { ok: true }                          the name resolves to the item it always meant
//   { ok: true, warning }                 it resolves, but to a different item than the
//                                         one the name belonged to before a rename
//   { ok: false, error }                  it does not resolve (renamed, gone, or ambiguous);
//                                         the error names the new name where a rename is known
export function checkCatalogItemName(repoRoot, itemName) {
  const typed = String(itemName || "").trim();
  const folded = foldItemName(typed);
  const renames = listItemRenames(repoRoot).filter((row) => foldItemName(row.oldName) === folded);
  let resolved = null;
  let failure = "";
  try {
    resolved = resolveCatalogItem(repoRoot, { itemName: typed });
  } catch (error) {
    failure = error?.message || "Item lookup failed";
  }
  if (resolved) {
    if (renames.length && !renames.some((row) => row.id === resolved.itemId)) {
      return {
        ok: true,
        warning: `"${typed}" was the old name of ${renamedFromText(renames)} before the game renamed it; the name now resolves to ${resolved.name} (${resolved.itemId}), a different item. Select the item by its id if that is not the one intended.`
      };
    }
    return { ok: true };
  }
  if (renames.length) {
    return {
      ok: false,
      error: `"${typed}" was renamed by the game and no longer resolves. It is now ${renamedFromText(renames)}. Select the item again or save its id.`
    };
  }
  return { ok: false, error: failure };
}

// Resolve the candidate before opening a transaction. Only the locked
// destination can determine whether a non-resource item is eligible.
export function resolveContainerCatalogItem(repoRoot, query = {}) {
  const resolved = resolveCatalogItem(repoRoot, query, { container: true });
  const { byId } = loadAdminItemsCatalog(repoRoot);
  // The catalog lookup by id ignores case (an engine template id's case is not stable), so a case variant of a
  // catalogued id is that item and carries the catalog's spelling, volume and stack size.
  if (resolved.source === "manual" && !listedTemplateId(resolved.itemId)) throw new Error(`No item found for: ${resolved.itemId}`);
  // The picker hides these (listCatalogItems), and the server refuses them too: patent tokens that are progression
  // unlocks, actor customization ids that are not inventory templates, and ended-event items.
  const row = byId.get(resolved.catalogId || resolved.itemId);
  if (row && ((isBuildingUnlockItem(row) && !isSharedCatalogBuildingItem(row)) || isDirectCustomizationUnlock(row) || isEndedEventItem(row, repoRoot))) {
    throw new Error(`${resolved.name || resolved.itemId} is not an item that can be given to a container.`);
  }
  return resolved;
}

export function resolveItemVolume(repoRoot, templateId) {
  const { byId } = loadAdminItemsCatalog(repoRoot);
  const match = byId.get(String(templateId || ""));
  return Number(match?.volume) || 0;
}

// Per-item max stack size the game engine itself enforces. Curated
// incrementally in admin-items.json exactly like `volume`: 0 means "no
// catalogued stack data", which downstream give/fill treats as "insert a
// single row", the pre-existing behavior. Every curated value needs a
// stated, verified source (see duneDb's matching comment and
// docs/console/base-inventory.md's curation note) -- a wrong value silently
// mis-splits or over-clamps every grant of that item.
export function resolveItemStackSize(repoRoot, templateId) {
  const { byId } = loadAdminItemsCatalog(repoRoot);
  const match = byId.get(String(templateId || ""));
  return isValidStackSize(match?.stackSize) ? match.stackSize : 0;
}

// Only a real positive-integer number counts as curated stack data --
// strings, booleans, floats, and negatives are rejected outright rather
// than coerced (true would otherwise coerce to a max stack of 1 and shred
// every give of that item into 1-unit rows). duneDb's adminItemMetadata
// applies the identical rule; keep the two in sync.
function isValidStackSize(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

// The catalog's item ids (a Map keyed by id, including grant ids). READ-ONLY: this is the cache's own map, so a caller
// must never set or delete on it. The same object comes back until admin-items.json changes, so a caller can tell a
// changed catalog by identity.
export function catalogItemIds(repoRoot) {
  return loadAdminItemsCatalog(repoRoot).byId;
}

function isValidTier(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6;
}

export function listCatalogItems(repoRoot, { q = "", limit = 500 } = {}) {
  const { items } = loadAdminItemsCatalog(repoRoot);
  const term = String(q || "").trim().toLowerCase();
  const max = Math.max(1, Math.min(Number(limit) || 500, 10000));
  return items
    // Patent tokens are progression unlocks, not ordinary inventory items.
    // They have their own player-aware browser so a grant can show whether the
    // game has consumed the token, still has it pending, or already owns it.
    // Developer Storage Container is the exception: admins also use its token
    // as a grantable utility item in Give Items and Care Packages.
    .filter((item) => !isBuildingUnlockItem(item) || isSharedCatalogBuildingItem(item))
    .filter((item) => !isDirectCustomizationUnlock(item))
    .filter((item) => !isEndedEventItem(item, repoRoot))
    .filter((item) => {
      if (!term) return true;
      return String(item.id || "").toLowerCase().includes(term) ||
        String(item.name || "").toLowerCase().includes(term) ||
        String(item.category || "").toLowerCase().includes(term);
    })
    // Array.prototype.sort is stable, so named items keep catalog order.
    .sort((a, b) => Number(hasPlaceholderName(a)) - Number(hasPlaceholderName(b)))
    .slice(0, max)
    .map((item) => normalizeItem(item, repoRoot));
}

function isSharedCatalogBuildingItem(item = {}) {
  return String(item.id || "") === "Developer_Storage_Container_Patent";
}

export function isBuildingUnlockItem(item = {}) {
  return String(item.category || "").toLowerCase() === "buildings" &&
    String(item.source || "").toLowerCase() === "buildingsets";
}

// DT_BaseItems_BuildingSets in 1.6.05.0 lists these two placeholders,
// without verified building-set unlocks. Keep them outside the grant catalog.
const BUILD_16050 = 2205802;
const UNFINISHED_PATENTS = [
  ["MTX_Movie_Props_Patent", "XX_Movie_Props NAME"],
  ["MTX_Painting_Pack_1_Patent", "XX_Painting Pack 1 Patent NAME"]
];

export function listBuildingUnlockItems(repoRoot) {
  const { items } = loadAdminItemsCatalog(repoRoot);
  const previews = installedWorldBuild(repoRoot) >= BUILD_16050
    ? UNFINISHED_PATENTS.filter(([id]) => !items.some(item => item.id === id)).map(([id, name]) => ({
      ...normalizeItem({ id, name, category: "buildings", source: "BuildingSets" }, repoRoot),
      group: "Experimental", experimental: true, readOnly: true
    }))
    : [];
  return items
    .filter(isBuildingUnlockItem)
    .map((item) => ({
      ...normalizeItem(item, repoRoot),
      group: buildingUnlockGroup(item),
      experimental: buildingUnlockIsExperimental(item)
    }))
    .concat(previews)
    .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.itemId.localeCompare(b.itemId));
}

export function isCustomizationGrantItem(item = {}) {
  return String(item.category || "").toLowerCase() === "customizations" &&
    String(item.source || "").toLowerCase() === "customizations";
}

function standardCustomizationItems(repoRoot) {
  const { items } = loadAdminItemsCatalog(repoRoot);
  return CUSTOMIZATION_GROUPS.flatMap((group) => items
    .filter(isCustomizationGrantItem)
    .filter((item) => group.matches(String(item.id || "")))
    .map((item) => ({ ...normalizeItem(item, repoRoot), groupId: group.id, group: group.name })))
    .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.itemId.localeCompare(b.itemId));
}

export function listCustomizationGrantItems(repoRoot) {
  return customizationCatalog(repoRoot).rows.filter((item) => !item.readOnly);
}

export function customizationGrantGroups(repoRoot) {
  return customizationCatalog(repoRoot).groups.filter((group) => !group.readOnly);
}

// runtime/data/customization-unlocks.json maps each cosmetic item (a token that unlocks cosmetics) to the customization ids it unlocks,
// from the game's own item table (see docs/console/customization-unlocks.md). A character's unlocked ids are in its
// CustomizationLibraryActorComponent. The file holds ids only; a missing or unreadable file means no item can be shown as unlocked.
const customizationUnlocksCache = new Map();
// The last read error reported per file, so a read that keeps failing is logged once, not on every request.
const customizationUnlocksReadErrors = new Map();

// readFile is only replaced by tests.
export function loadCustomizationUnlocks(repoRoot, { readFile = readFileSync } = {}) {
  const file = resolve(repoRoot, "runtime/data/customization-unlocks.json");
  let stamp;
  try {
    const stat = statSync(file, { bigint: true });
    stamp = `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
  } catch (error) {
    // A missing file is cached as its own state, so it is reported once and not on every request; it is read again when it appears.
    stamp = `missing:${error?.code || "unknown"}`;
    customizationUnlocksReadErrors.delete(file);  // a later read error is a new event and is logged again
    const cachedMissing = customizationUnlocksCache.get(file);
    if (cachedMissing && cachedMissing.stamp === stamp) return cachedMissing.unlocks;
    const unlocks = new Map();
    console.warn(`customization-unlocks.json is missing or cannot be read (${error?.code || "unknown error"}); no cosmetic will be shown as Unlocked.`);
    customizationUnlocksCache.set(file, { stamp, unlocks });
    return unlocks;
  }
  const cached = customizationUnlocksCache.get(file);
  if (cached && cached.stamp === stamp) return cached.unlocks;
  const unlocks = new Map();
  let failure = "";
  let text;
  try {
    text = readFile(file, "utf8");
  } catch (error) {
    // A read can fail for a moment (EBUSY, EMFILE, EACCES) while the file is fine, so this is not cached: the next request reads again.
    // It is logged once per kind of error, and only the error code is logged.
    const code = String(error?.code || error?.name || "unknown");
    if (customizationUnlocksReadErrors.get(file) !== code) {
      customizationUnlocksReadErrors.set(file, code);
      console.warn(`customization-unlocks.json is unreadable (read error (${code})); no cosmetic will be shown as Unlocked until it can be read.`);
    }
    return unlocks;
  }
  customizationUnlocksReadErrors.delete(file);
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      failure = "expected an object of item ids";
    } else {
      for (const [itemId, ids] of Object.entries(parsed)) {
        if (!Array.isArray(ids)) continue;  // one bad entry must not empty the whole mapping
        const clean = ids.map((id) => String(id ?? "").trim().toLowerCase()).filter(Boolean);
        if (clean.length) unlocks.set(itemId.toLowerCase(), clean);
      }
    }
  } catch (error) {
    // Only the kind of error is logged, never a piece of the file.
    failure = error instanceof SyntaxError ? "not valid JSON" : `unexpected error (${error?.name || "unknown"})`;
  }
  // A bad file (not JSON, wrong shape) is cached under its stamp: say so once per file version, and keep serving
  // "nothing is shown as unlocked" until the file is fixed.
  if (failure) console.warn(`customization-unlocks.json is unreadable (${failure}); no cosmetic will be shown as Unlocked.`);
  customizationUnlocksCache.set(file, { stamp, unlocks });
  return unlocks;
}

// The character's unlocked customization ids as a lower-case Set, or null when the character has no library (or the value is
// not a list), so "none unlocked" and "cannot tell" stay different.
export function customizationLibrarySet(library) {
  return Array.isArray(library) ? new Set(library.map((id) => String(id ?? "").toLowerCase()).filter(Boolean)) : null;
}

// "Unlocked" when the character's customization library holds every customization id the item unlocks (the item need not be in an
// inventory). That is "unlocked in this character", not an account entitlement. An item the table does not know is never shown as
// unlocked. library: the character's unlocked customization ids, or null when it has no library; unlocks: loadCustomizationUnlocks().
// For display Unlocked beats Pending; customizationGrantSkipStatus does not use that order, so a waiting token is never queued twice.
export function customizationGrantStatus(itemId, { pending = [], owned = [], library = null, unlocks = null } = {}) {
  if (isDirectCustomizationUnlock({ itemId }) && owned.includes(itemId)) return "Unlocked";
  if (library instanceof Set && unlocks instanceof Map) {
    const ids = unlocks.get(String(itemId || "").toLowerCase());
    if (ids && ids.length && ids.every((id) => library.has(id))) return "Unlocked";
  }
  return customizationTokenPending(itemId, pending) ? "Pending" : "Available";
}

function customizationTokenPending(itemId, pending) {
  const key = String(itemId || "").toLowerCase();
  return (pending || []).some((value) => String(value).toLowerCase() === key);
}

// The status a grant should skip an item with, or null when it should be delivered. A cosmetic with a token already waiting
// (Pending) is always skipped, group or single, even when its ids are also in the library, so a duplicate token is never queued.
// An Unlocked one (the library holds every id) is skipped in a group grant only: a grant of one named item delivers it anyway,
// because the library can hold an id the account has no entitlement for.
export function customizationGrantSkipStatus(itemId, state, { single = false } = {}) {
  if (customizationTokenPending(itemId, state?.pending)) return "Pending";
  return !single && customizationGrantStatus(itemId, state) === "Unlocked" ? "Unlocked" : null;
}

// The options the grant route passes to customizationGrantSkipStatus: a request that names one item by itemId is a single grant.
export function grantSkipOptions(body) {
  return { single: Boolean(body?.itemId) };
}

// Exact token IDs verified against DT_ItemTableCustomizations in world build
// 2205802. Some have no general inventory entry. Keep those scoped to this set.
const DECEMBER_CUSTOMIZATIONS = [
  ["DLC_B1C2_Renegade_Light_Set", "Renegade"],
  ["DLC_B1C2_WaterCrisis_Social_outfit_Set", "Water Crisis"],
  ["DLC_B1C2_ScrapGlassKnife_Variant", "December 2026"],
  ["WaterShipperLight", "Water Shipper"],
  ["MTX_B1C4_WaterS_Light_Orni_Variant", "Water Shipper"],
  ["MTX_PS_Swatch", "PlayStation"],
  ["MTX_Xbox_Swatch", "Xbox"],
  // Reuse the general catalog names where available.
  ["DLC_B1C2_Atreides_Stillsuit_Set", "Atreides"],
  ["DLC_B1C2_Harkonnen_Stillsuit_Set", "Harkonnen"],
  ["DLC_B1C2_DunePart3_Stillsuit1_Set", "Dune: Part Three"],
  ["DLC_B2C2_DunePart3_Stillsuit2_Set", "Dune: Part Three"],
  ["DLC_B3C3_DunePart3_Stillsuit3_Set", "Dune: Part Three"],
  ["MTX_AtreFormalSetVariant_Bottom", "Atreides Officer"],
  ["MTX_AtreFormalSetVariant_Footwear", "Atreides Officer"],
  ["MTX_AtreFormalSetVariant_Gloves", "Atreides Officer"],
  ["MTX_AtreFormalSetVariant_Top", "Atreides Officer"],
  ["MTX_DesertMechanicSetVariant_Bottom", "Desert Mechanic"],
  ["MTX_DesertMechanicSetVariant_Top", "Desert Mechanic"],
  ["MTX_DesertMechanicSetVariant_Gloves", "Desert Mechanic"],
  ["MTX_DesertMechanicSetVariant_Headwear", "Desert Mechanic"],
  ["MTX_DesertMechanicSetVariant_Footwear", "Desert Mechanic"],
  ["MTX_Community16_Swatch", "Community"],
  // Native names from the December item table. The two Karpov entries
  // share a display name, but unlock different customization IDs.
  ["DLC_B1C2_EF_Light_Armor_Set", "Defiant", "Defiant Light Armor"],
  ["DLC_B1C2_EF_Heavy_Armor_Set", "Defiant", "Defiant Heavy Armor"],
  ["DLC_B1C2_Fremen_Light_Armor_Set", "Dervish", "Dervish Raiment"],
  ["DLC_B1C2_Movie_Fremen_Heavy_Set", "Dervish", "Dervish Warplate"],
  ["DLC_B1C2_EF_Swatch", "Defiant", "Defiant Universal Swatch"],
  ["DLC_B1C2_MovieProps_Swatch", "Residence", "Residence Universal Swatch"],
  ["DLC_B1C2_Harkonnen_Pilot_Helmet", "Harkonnen", "Interceptor Helmet"],
  ["MTX_Fremen_Drillshot", "Dervish", "Dervish Karpov"],
  ["MTX_Fremen_Rifle_Variant", "Dervish", "Dervish Karpov"],
  ["MTX_Metal_Freemen_Dual_Daggers", "Dervish", "Dervish Twin Blades"],
  ["MTX_EF_Lasgun", "Defiant", "LS47 Defiant Lasgun"],
  ["MTX_Hoyts_Sword", "December 2026", "Divided Loyalty"],
  ["MTX_EF_Sword", "Defiant", "Defiant Service Sword"],
  // New in 1.6.05.0. Keep these out of the general item delivery catalog.
  ["MTX_Manta_Light_Orni_Variant", "Manta", "Manta Scout Ornithopter"],
  ["MTX_Manta_Swatch", "Manta", "Manta Universal Swatch"],
  ["MTX_Scytale_Dirk_Variant", "December 2026", "Final Courtesy"]
];

// GET and POST use the same server-selected list. An older or unverified
// installation can still browse December without queuing unsupported tokens.
function customizationCatalog(repoRoot, unlocks = loadCustomizationUnlocks(repoRoot)) {
  const rows = standardCustomizationItems(repoRoot);
  const groups = CUSTOMIZATION_GROUPS.map(({ id, name }) => ({
    id, name, count: rows.filter((item) => item.groupId === id).length
  }));
  const { byId } = loadAdminItemsCatalog(repoRoot);
  const readOnly = !(installedWorldBuild(repoRoot) >= BUILD_16050 &&
    DECEMBER_CUSTOMIZATIONS.every(([id]) => unlocks.has(id.toLowerCase())));
  const group = { id: "december-2026", name: "December 2026", readOnly };
  const december = DECEMBER_CUSTOMIZATIONS.flatMap(([id, collection, name]) => {
    const item = byId.get(id);
    if (item && (!isCustomizationGrantItem(item) || item.id !== id || item.grantId)) return [];
    if (!item && !(name && unlocks.has(id.toLowerCase()))) return [];
    const token = item || { id, name, category: "customizations", source: "Customizations", volume: 0, stackSize: 1 };
    const row = normalizeItem(token, repoRoot);
    if (!item && row.image === "/images/items/image-unavailable.png") {
      row.image = id.endsWith("_Swatch")
        ? "/images/items/generic/T_UI_IconTmogItemSwatches_D.png"
        : "/images/items/generic/T_UI_IconTmogItemVariant_D.png";
    }
    if (id.startsWith("DLC_")) row.entitlementControlled = true;
    return [{ ...row, groupId: group.id, group: group.name, readOnly, collection }];
  }).sort((a, b) => a.name.localeCompare(b.name) || a.itemId.localeCompare(b.itemId));
  if (december.length) groups.push({ ...group, count: december.length });
  return { groups, rows: rows.concat(december) };
}

export function buildCustomizationsAnswer(state, repoRoot) {
  const library = customizationLibrarySet(state?.library);
  const unlocks = loadCustomizationUnlocks(repoRoot);
  const { rows, groups } = customizationCatalog(repoRoot, unlocks);
  return {
    capabilities: state?.capabilities,
    libraryAvailable: library !== null,
    libraryCount: library ? library.size : 0,
    groups,
    rows: rows.map((item) => {
      const status = customizationGrantStatus(item.itemId, { ...state, library, unlocks });
      if (!item.readOnly || status !== "Available") return { ...item, status };
      const known = library && unlocks.get(item.itemId.toLowerCase())?.length;
      return { ...item, status: known ? "Not Unlocked" : "Unknown" };
    })
  };
}

// The answer of GET /api/players/{playerId}/customizations: readState() reads playerCustomizationGrantState() for the player.
export async function customizationsListAnswer(readState, repoRoot) {
  return buildCustomizationsAnswer(await readState(), repoRoot);
}

// What POST /api/players/{playerId}/customizations/grant does with each selected item, decided before anything is delivered.
// grantState is playerCustomizationGrantState() for the target character, or null when the target has no actor (then no token is
// pending and no library is known). body is the request body: a request that names an itemId is a single grant.
// Returns { state, steps }, one step per item, in order:
//   { item, action: "unlock" }               an event cosmetic, unlocked directly in the database
//   { item, action: "skip", result }         a waiting token (Pending) or, in a group grant, an Unlocked item; result is the skipped row
//   { item, action: "deliver" }              a token to deliver
export function planCustomizationGrant(selected, grantState, body, repoRoot) {
  const base = grantState || { capabilities: { customizationPending: false }, pending: [] };
  // A group grant does not queue another token for an item whose ids the character's library already holds ("Unlocked").
  const state = { ...base, library: customizationLibrarySet(base.library), unlocks: loadCustomizationUnlocks(repoRoot) };
  const options = grantSkipOptions(body);
  const steps = selected.map((item) => {
    if (isDirectCustomizationUnlock(item)) return { item, action: "unlock" };
    const status = customizationGrantSkipStatus(item.itemId, state, options);
    if (!status) return { item, action: "deliver" };
    return { item, action: "skip", result: { itemId: item.itemId, name: item.name, groupId: item.groupId, ok: true, status, skipped: true } };
  });
  return { state, steps };
}

// `grantId` is the id a delivered unlock token carries in the player's inventory
// when it differs from the catalog id, so a token that is still pending is found.
export function buildingUnlockStatus(itemId, { owned = [], pending = [], supported = true, grantId = "" } = {}) {
  if (!supported) return "Unknown";
  const aliases = [...new Set([...buildingUnlockAliases(itemId), ...buildingUnlockAliases(grantId)])];
  const ownedIds = new Set((owned || []).map((value) => String(value).toLowerCase()));
  const pendingIds = new Set((pending || []).map((value) => String(value).toLowerCase()));
  if (aliases.some((value) => ownedIds.has(value.toLowerCase()))) return "Owned";
  if (aliases.some((value) => pendingIds.has(value.toLowerCase()))) return "Pending";
  return "Available";
}

// Status of one Building Sets item, whether it comes from listBuildingUnlockItems
// (itemId is the catalog id) or from resolveCatalogItem (itemId is the grant id and
// catalogId the catalog id).
export function buildingUnlockStatusOf(item, state = {}) {
  if (item.readOnly) return "Unknown";
  return buildingUnlockStatus(item.catalogId || item.itemId, { ...state, grantId: item.grantId || "" });
}

function buildingUnlockAliases(itemId) {
  const id = String(itemId || "").trim();
  if (!id) return [];
  if (/_Patent$/i.test(id)) return [id, id.replace(/_Patent$/i, "")];
  return [id, `${id}_Patent`];
}

function buildingUnlockIsExperimental(item) {
  const value = `${item.id || ""} ${item.name || ""}`;
  return /(?:^|[_\s])(Developer|Polar|Test|Placeholder|Debug)(?:$|[_\s])/i.test(value) ||
    /^(?:IceRefinery|WaterTower)_Patent$/i.test(String(item.id || "")) ||
    hasPlaceholderName(item) ||
    String(item.id || "") === String(item.name || "");
}

function buildingUnlockGroup(item) {
  const id = String(item.id || "");
  if (buildingUnlockIsExperimental(item)) return "Experimental";
  if (/^MTX_/i.test(id)) return "Special & Promotional";
  if (/^(?:Atre_|Hark_|Choam_)/i.test(id) || /(?:Atreides|Harkonnen|Choam|Smug|Fremen|House|Faction).*Set/i.test(id)) return "Faction & House Sets";
  if (/(?:Fabricator|Refinery|Station|Container|Extraction|Cistern|Windtrap|Windturbine|Generator|Recycler|Pentashield|Silo|Deathstill|Compactor|Workbench|Printer)/i.test(id)) return "Crafting & Utilities";
  if (/(?:Furniture|Bedroom|Dining|Office|Lighting|Table|Chair|Statue|Decor|Mural|Banner|Carpet|Glowglobe|Trophy)/i.test(id)) return "Furniture & Decorations";
  return "Structures & Building Sets";
}

export function itemRequiresDatabaseGrant(item = {}) {
  const id = String(item.itemId || item.id || "").trim();
  const category = String(item.category || "").toLowerCase();
  const source = String(item.source || "").toLowerCase();
  return category === "schematics" ||
    source === "schematics" ||
    category.includes("augment") ||
    source.includes("augment") ||
    /^schematic(pattern|_)/i.test(id) ||
    /_schematic$/i.test(id) ||
    /schematic$/i.test(id);
}

export function itemIsSchematic(item = {}) {
  const id = String(item.itemId || item.id || "").trim();
  const category = String(item.category || "").toLowerCase();
  const source = String(item.source || "").toLowerCase();
  return category === "schematics" ||
    source === "schematics" ||
    /^schematic(pattern|_)/i.test(id) ||
    /_schematic$/i.test(id) ||
    /schematic$/i.test(id);
}

export function itemIsRankedSchematic(item = {}, grade = 0) {
  const value = Number(grade);
  return itemIsSchematic(item) && Number.isInteger(value) && value > 0 && value <= 5;
}

// Funcom ships some rows with an unfinished name. They stay in the catalog so an
// admin can still grant them by id, but they are flagged and sorted after the
// named items so a search shows the real ones first. One rule, also used to put
// building sets under "Experimental". A name is unfinished when it is:
//   - a PH_, XX_, NA_ or NOTUSED_ prefix (cut or placeholder text), or BUILDING_SET_,
//   - an untranslated string key such as CONTRACT_CONTRACTRAMIATONEMENTDETONATOR_NAME,
//   - the text EMPTY_TEXT,
//   - the row's own id with no spaces, when that id has an underscore, ends in a
//     digit or runs several words together (RocketLauncher_1, SmugDmrParaNPC).
// A single-word name that happens to equal its id ("Dew", "Literjon") is a real name.
const UNFINISHED_NAME_PREFIX = /^(?:PH_|XX_|NA_|NOTUSED_|BUILDING_SET_)/i;
const UNTRANSLATED_NAME_KEY = /^[A-Z][A-Z0-9_]*_NAME$/;

export function hasPlaceholderName(item = {}) {
  const name = String(item.name || "").trim();
  if (!name) return false;
  if (UNFINISHED_NAME_PREFIX.test(name) || UNTRANSLATED_NAME_KEY.test(name) || name === "EMPTY_TEXT") return true;
  return name === String(item.id || "") && !/\s/.test(name) && (/_/.test(name) || /\d$/.test(name) || /[a-z][A-Z]/.test(name));
}

// The 1.6.05.0 server ships GA_Emote_Chestpump and references it in
// DT_ItemTableEmotes again. Only earlier Blood and Ice builds lost it.
export function hasRemovedAbility(item = {}, repoRoot = "") {
  if (!repoRoot || (item.itemId || item.id) !== "Emote_Chestpump") return false;
  const build = installedWorldBuild(repoRoot);
  return build >= 2194562 && build < BUILD_16050;
}

// Blood Marks were the currency of the ended Scourge event. Blood and Ice
// (1.6.0) deletes every existing stack (DA-29127) and hides the currency in the
// wallet, so a new grant could never be spent or even seen. The row stays in
// the catalog for older builds and for a grant by exact id, but a Blood and Ice
// install no longer offers it in search or finds it by name.
const BLOOD_AND_ICE_ENDED_EVENT_ITEMS = new Set(["HalloweenCoin"]);

export function isEndedEventItem(item = {}, repoRoot = "") {
  const id = String(item.itemId || item.id || "").trim();
  return BLOOD_AND_ICE_ENDED_EVENT_ITEMS.has(id) && Boolean(repoRoot) && supportsBloodAndIce(repoRoot);
}

// forGrant is set by the resolvers that pick the item a player is given. For a row
// with a grantId, id and itemId then carry the grantId (the id the game knows the
// item by) and catalogId carries the row's own id. Lists keep the row's id as itemId
// and show the grantId next to it.
function normalizeItem(item, repoRoot = "", { forGrant = false } = {}) {
  const catalogId = String(item.id || "").trim();
  if (!/^[A-Za-z0-9_./:&-]{1,240}$/.test(catalogId)) throw new Error("Invalid resolved item id");
  const grantId = String(item.grantId || "").trim();
  if (grantId && !/^[A-Za-z0-9_./:&-]{1,240}$/.test(grantId)) throw new Error("Invalid resolved item id");
  const id = forGrant && grantId ? grantId : catalogId;
  const image = itemImagePath(repoRoot, catalogId);
  const result = {
    id,
    itemId: id,
    name: String(item.name || id),
    category: String(item.category || "manual"),
    source: String(item.source || "manual"),
    image
  };
  if (grantId) result.grantId = grantId;
  if (forGrant && grantId && grantId !== catalogId) result.catalogId = catalogId;
  if (item.group) result.group = String(item.group);
  if (hasPlaceholderName(item)) result.placeholderName = true;
  if (hasRemovedAbility(item, repoRoot)) result.abilityRemoved = true;
  if (isDirectCustomizationUnlock(item)) result.directUnlock = true;
  if (item.volume !== undefined && item.volume !== null) result.volume = Number(item.volume);
  if (isValidStackSize(item.stackSize)) result.stackSize = item.stackSize;
  // The game's own tier of the item, 0 to 6. Passed through only when the catalog row carries a whole number
  // in that range; a row the game never tagged has no tier, and one is never invented.
  if (isValidTier(item.tier)) result.tier = item.tier;
  const knownRequirement = KNOWN_DLC_REQUIREMENTS.find((entry) => entry.matches(catalogId));
  const requiredDlc = item.requiredDlc || knownRequirement?.name;
  const requiredSteamDlc = item.requiredSteamDlc || knownRequirement?.steamAppId;
  if (requiredDlc) result.requiredDlc = String(requiredDlc);
  if (requiredSteamDlc) result.requiredSteamDlc = String(requiredSteamDlc);
  if (item.entitlementControlled || requiredDlc || /^MTX_/i.test(catalogId)) result.entitlementControlled = true;
  return result;
}

// repoRoot -> item id -> resolved path. The existsSync below is the entire cost
// of a catalog response: listCatalogItems normalizes up to 10,000 rows in one
// request and baseInventory resolves an icon per distinct template, and every
// request repeated the same stats on the event loop.
//
// Keyed by repoRoot because it is a caller argument, not a constant, and nested
// rather than joined into one string key so an item id can never collide with a
// path separator. Both are bounded -- one repoRoot per process in practice, and
// item ids come from the shipped catalog and the game's own template names.
const itemImagePathCache = new Map();

// Misses are cached too, so an image added to console/web/public after the
// process started is not picked up until it restarts. Note that this directory
// is NOT baked into the image -- docker-compose.web.yml bind-mounts the host
// checkout at /repo and points DUNE_DOCKER_DIR at it, so the files are live on
// disk. What makes the stale window harmless is that updating the checkout
// restarts the console container, not that the files cannot change.
// An id becomes both a filesystem path and a URL below, so it may not carry
// path structure. normalizeItem's own id regex does not cover this -- it admits
// "." and "/", so "../../secret" satisfies it -- and baseInventory passes a raw
// dune.items.template_id with no validation at all. Without this, resolve()
// normalises the traversal away and existsSync probes outside the public
// directory, while the returned string reaches an <img src>.
//
// Rejected ids resolve to the unavailable image rather than throwing, matching
// what a missing file already does. Checked before the cache so a malformed id
// cannot take a slot in it either.
function isSafeItemImageId(id) {
  const value = String(id ?? "");
  if (!value || value.length > 240) return false;
  if (/[\\/\0]/.test(value)) return false;
  return value !== "." && value !== "..";
}

export function itemImagePath(repoRoot, id) {
  if (!repoRoot || !isSafeItemImageId(id)) return "/images/items/image-unavailable.png";
  let byId = itemImagePathCache.get(repoRoot);
  if (!byId) {
    byId = new Map();
    itemImagePathCache.set(repoRoot, byId);
  }
  const cached = byId.get(id);
  if (cached !== undefined) return cached;

  const filename = `${id}.png`;
  const relativePath = `images/items/${filename}`;
  const absolutePath = resolve(repoRoot, "console/web/public", relativePath);
  const resolved = existsSync(absolutePath)
    ? `/${relativePath}`
    : genericItemImagePath(repoRoot, id) || "/images/items/image-unavailable.png";
  byId.set(id, resolved);
  return resolved;
}

// Items the game gives no icon of their own: every Customizations row on the
// shared Variant or Swatches texture, contracts and schematics on the wrapped
// package, the NPC Bruiser hammers on the hammer outline. runtime/data/
// item-generic-pictures.json maps each such id to the game's shared texture;
// the textures live in console/web/public/images/items/generic. The map holds
// ids only, never paths: the texture name is checked against a plain-name
// pattern here and the path is built from it, so nothing in the file can point
// outside that directory. A missing, unreadable or malformed file just means
// no fallback.
const GENERIC_TEXTURE_NAME = /^[A-Za-z0-9_]{1,120}$/;
const genericItemPictureCache = new Map();

function loadGenericItemPictures(repoRoot) {
  let byId = genericItemPictureCache.get(repoRoot);
  if (byId) return byId;
  byId = new Map();
  try {
    const parsed = JSON.parse(readFileSync(resolve(repoRoot, "runtime/data/item-generic-pictures.json"), "utf8"));
    const items = parsed && typeof parsed.items === "object" && parsed.items ? parsed.items : {};
    for (const [id, texture] of Object.entries(items)) {
      if (typeof texture === "string" && GENERIC_TEXTURE_NAME.test(texture)) byId.set(id, texture);
    }
  } catch {
    // No map: items without a picture of their own show the unavailable image.
  }
  genericItemPictureCache.set(repoRoot, byId);
  return byId;
}

function genericItemImagePath(repoRoot, id) {
  const texture = loadGenericItemPictures(repoRoot).get(id);
  if (!texture) return "";
  const relativePath = `images/items/generic/${texture}.png`;
  return existsSync(resolve(repoRoot, "console/web/public", relativePath)) ? `/${relativePath}` : "";
}
