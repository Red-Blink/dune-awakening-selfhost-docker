import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCustomizationsAnswer, buildingUnlockStatus, buildingUnlockStatusOf, checkCatalogItemName, customizationGrantGroups, customizationGrantSkipStatus, customizationGrantStatus, customizationLibrarySet, customizationsListAnswer, foldItemName, grantSkipOptions, hasPlaceholderName, hasRemovedAbility, isEndedEventItem, itemImagePath, itemIsRankedSchematic, itemIsSchematic, itemRequiresDatabaseGrant, listBuildingUnlockItems, listCatalogItems, listCustomizationGrantItems, listItemRenames, loadCustomizationUnlocks, planCustomizationGrant, resolveCatalogItem, resolveContainerCatalogItem, resolveItemStackSize, resolveItemVolume } from "../src/adminCatalog.js";

const REAL_REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function fixtureRepo() {
  const root = mkdtempSync(join(tmpdir(), "web-admin-catalog-"));
  mkdirSync(join(root, "runtime/data"), { recursive: true });
  writeFileSync(join(root, "runtime/data/admin-items.json"), JSON.stringify([
    { id: "PlantFiber", name: "Plant Fiber", category: "materials", source: "Resources" },
    { id: "CupOfWater", name: "Cup of Water", category: "consumables", source: "Survival" },
    { id: "ChoamHeavyLasgunSchematic", name: "Arhun K-28 Lasgun", category: "schematics", source: "Schematics" },
    { id: "ArmorPiercingAugment", name: "Armor Piercing Augment", category: "augments", source: "Items" },
    { id: "SteelBar", name: "Steel Ingot", category: "resources", source: "Resources", group: "refined_resource", volume: 1.0, stackSize: 500 },
    { id: "T6RefinedResourceA", name: "Plastanium Ingot", category: "resources", source: "Resources", group: "refined_resource", volume: 1.0 },
    { id: "FremenComponent1", name: "EMF Generator", category: "resources", source: "Resources", group: "component", volume: 1.0 },
    { id: "AzuriteOre", name: "Copper Ore", category: "resources", source: "Resources", group: "raw_resource", volume: 0.2 },
    { id: "BasicLighting_Patent", name: "Basic Lighting", category: "buildings", source: "BuildingSets" },
    { id: "Developer_Storage_Container_Patent", name: "Developer Storage Container", category: "buildings", source: "BuildingSets" },
    { id: "B1C3_Atre_Maula_Pistol", name: "Atreides Pistol", category: "customizations", source: "Customizations" },
    { id: "B1C3_Hark_Maula_Pistol", name: "Harkonnen Pistol", category: "customizations", source: "Customizations" },
    { id: "MTX_B1C3_Smuggler_Kindjal_Variant", name: "Smuggler Kindjal", category: "customizations", source: "Customizations" },
    { id: "MTX_B1C2_DuneManCoverallsSetVariant_Top", name: "Dune Man Jacket", category: "customizations", source: "Customizations" },
    { id: "MTX_Fremen_FedaykinArmor_SetVariant", name: "Aegis of an Unwalked Path", category: "customizations", source: "Customizations", requiredDlc: "Filmic Archive", requiredSteamDlc: "4857580" },
    { id: "MTX_Atre_CaladanTrenchcoat_SetVariant", name: "Caladan Stormcoat Ensemble", category: "customizations", source: "Customizations", requiredDlc: "Filmic Archive", requiredSteamDlc: "4857580" },
    { id: "MTX_Sard_Scout_SetVariant", name: "Sardaukar Velites Corslet", category: "customizations", source: "Customizations", requiredDlc: "Filmic Archive", requiredSteamDlc: "4857580" },
    { id: "Unrelated_Swatch", name: "Unrelated Swatch", category: "customizations", source: "Customizations" }
  ]));
  return root;
}

test("catalog item list returns real item rows only", () => {
  const rows = listCatalogItems(fixtureRepo(), { q: "fiber" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "Plant Fiber");
  assert.equal(rows[0].itemId, "PlantFiber");
  assert.equal(rows[0].category, "materials");
  assert.notEqual(rows[0].name, "category");
  assert.notEqual(rows[0].name, "source");
});

test("December grants match the installed world and stay scoped to verified cosmetic tokens", (t) => {
  const root = fixtureRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "console/web"), { recursive: true });
  symlinkSync(join(REAL_REPO_ROOT, "console/web/public"), join(root, "console/web/public"), "junction");
  for (const name of ["admin-items.json", "customization-unlocks.json", "item-generic-pictures.json"]) {
    writeFileSync(join(root, "runtime/data", name), readFileSync(join(REAL_REPO_ROOT, "runtime/data", name)));
  }
  mkdirSync(join(root, "runtime/generated"));
  const tags = join(root, "runtime/generated/image-tags.env");
  for (const tag of ["unknown", "2201293-0-shipping"]) {
    writeFileSync(tags, "DUNE_WORLD_IMAGE_TAG=" + tag);
    assert.equal(listCustomizationGrantItems(root).length, 70);
    assert.equal(buildCustomizationsAnswer({}, root).rows.filter(row => row.readOnly).length, 38);
    assert.ok(!customizationGrantGroups(root).some(group => group.id === "december-2026"));
  }
  writeFileSync(tags, "DUNE_WORLD_IMAGE_TAG=2205802-0-shipping");

  const state = { library: ["MTX_PS_Swatch", "Renegade_Light_Top", "MTX_Manta_Light_Orni"] };
  const { groups, rows } = buildCustomizationsAnswer(state, root);
  const december = rows.filter((item) => item.groupId === "december-2026");
  const grants = new Set(listCustomizationGrantItems(root).map((item) => item.itemId));
  assert.equal(grants.size, 108);
  assert.equal(december.length, 38);
  assert.equal(new Set(december.map(row => row.itemId)).size, december.length);
  const ids = new Set(december.map(row => row.itemId));
  for (const id of [
    "DLC_B1C2_Renegade_Light_Set", "DLC_B1C2_ScrapGlassKnife_Variant", "DLC_B1C2_WaterCrisis_Social_outfit_Set",
    "MTX_B1C4_WaterS_Light_Orni_Variant", "MTX_Manta_Light_Orni_Variant", "MTX_Manta_Swatch",
    "MTX_PS_Swatch", "MTX_Scytale_Dirk_Variant", "MTX_Xbox_Swatch", "WaterShipperLight",
    "MTX_EF_Lasgun", "MTX_EF_Sword", "MTX_Fremen_Drillshot", "MTX_Hoyts_Sword", "MTX_Metal_Freemen_Dual_Daggers",
    "DLC_B1C2_EF_Swatch", "DLC_B1C2_MovieProps_Swatch", "MTX_Community16_Swatch", "DLC_B1C2_Harkonnen_Pilot_Helmet"
  ]) assert.ok(ids.has(id), id);
  assert.equal(december.filter(row => row.collection === "Atreides Officer").length, 4);
  assert.equal(december.filter(row => row.collection === "Desert Mechanic").length, 5);
  assert.ok(december.every(row => row.image !== "/images/items/image-unavailable.png"));
  const variants = buildCustomizationsAnswer({ library: ["MTX_Fremen_Drillshot"] }, root).rows
    .filter(row => row.name === "Dervish Karpov");
  assert.deepEqual(Object.fromEntries(variants.map(row => [row.itemId, row.status])), {
    MTX_Fremen_Drillshot: "Unlocked", MTX_Fremen_Rifle_Variant: "Available"
  });
  for (const itemId of ["MTX_EF_Lasgun", "MTX_Fremen_Drillshot", "MTX_Manta_Swatch", "DLC_B1C2_EF_Light_Armor_Set"]) {
    assert.throws(() => resolveContainerCatalogItem(root, { itemId }), /No item found/);
  }
  assert.equal(december.find((item) => item.name === "Manta Scout Ornithopter").status, "Unlocked");
  assert.equal(december.find((item) => item.name === "Manta Universal Swatch").status, "Available");
  assert.equal(december.find((item) => item.name === "Final Courtesy").status, "Available");
  assert.equal(loadCustomizationUnlocks(root).size, 425);
  assert.equal(groups.find(group => group.id === "december-2026").count, 38);
  assert.ok(december.every(item => grants.has(item.itemId) && !item.readOnly && !item.directUnlock));
  assert.deepEqual(customizationGrantGroups(root), groups);
  assert.equal(december.find(item => item.itemId === "MTX_PS_Swatch").status, "Unlocked");
  assert.equal(december.find(item => item.itemId === "DLC_B1C2_Renegade_Light_Set").status, "Available");
  const ordinary = new Set(listCatalogItems(root, { limit: 10000 }).map(row => row.itemId));
  assert.equal(december.filter(item => ordinary.has(item.itemId)).length, 22);
  const plan = planCustomizationGrant(december, { library: [] }, { groupId: "december-2026" }, root);
  assert.equal(plan.steps.filter(step => step.action === "deliver").length, 38);
  const library = december.flatMap(item => plan.state.unlocks.get(item.itemId.toLowerCase()));
  assert.equal(new Set(library).size, 81);
  const owned = planCustomizationGrant(december, { library }, { groupId: "all" }, root);
  assert.ok(owned.steps.every(step => step.action === "skip" && step.result.status === "Unlocked"));

  writeFileSync(join(root, "runtime/data/customization-unlocks.json"), "{}");
  assert.equal(listCustomizationGrantItems(root).length, 70);
});

test("customization grants use the four curated sets and report pending tokens", () => {
  const root = fixtureRepo();
  const items = listCustomizationGrantItems(root);
  assert.equal(items.length, 7);
  assert.deepEqual(customizationGrantGroups(root), [
    { id: "halloween-2026", name: "Halloween 2026", count: 0 },
    { id: "atreides", name: "Atreides", count: 1 },
    { id: "harkonnen", name: "Harkonnen", count: 1 },
    { id: "smuggler", name: "Smuggler", count: 1 },
    { id: "dune-man", name: "Dune Man", count: 1 },
    { id: "filmic-archive", name: "Filmic Archive", count: 3 }
  ]);
  assert.equal(customizationGrantStatus("B1C3_Atre_Maula_Pistol", { pending: ["B1C3_Atre_Maula_Pistol"] }), "Pending");
  assert.equal(customizationGrantStatus("B1C3_Atre_Maula_Pistol", { pending: [] }), "Available");
});

test("a cosmetic is Unlocked only when the library holds every id it unlocks, and an unknown item never is", () => {
  const unlocks = new Map([["a_set_variant", ["a_helmet", "a_top"]], ["empty_item", []]]);
  const status = (itemId, ids, extra = {}) => customizationGrantStatus(itemId, { library: ids ? new Set(ids) : null, unlocks, ...extra });
  assert.equal(status("A_Set_Variant", ["a_helmet", "a_top", "other"]), "Unlocked");
  assert.equal(status("A_Set_Variant", ["a_helmet"]), "Available");  // one of two ids is not enough
  assert.equal(status("A_Set_Variant", [], { pending: ["A_Set_Variant"] }), "Pending");
  assert.equal(status("A_Set_Variant", null), "Available");  // no library: cannot tell, never Unlocked
  assert.equal(status("Unknown_Item", ["a_helmet", "a_top"]), "Available");
  assert.equal(status("Empty_Item", ["a_helmet"]), "Available");  // an item that unlocks nothing is not Unlocked by an unrelated library
  assert.equal(customizationGrantStatus("A_Set_Variant", { pending: [] }), "Available");  // callers that pass no library are unchanged
});

test("the shipped mapping file holds ids only and lists every listed cosmetic set it can", () => {
  const unlocks = loadCustomizationUnlocks(REAL_REPO_ROOT);
  assert.ok(unlocks.size > 400);
  for (const [item, ids] of unlocks) {
    assert.match(item, /^[a-z0-9_.-]{1,200}$/);
    assert.ok(ids.length > 0 && ids.every((id) => /^[a-z0-9_. -]{1,200}$/.test(id)), item);  // one real id has a space (Watershippers Global)
  }
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(loadCustomizationUnlocks(resolve(REAL_REPO_ROOT, "no-such-folder")).size, 0);  // a missing file means nothing is shown as unlocked
  } finally {
    console.warn = originalWarn;
  }
  const listed = listCustomizationGrantItems(REAL_REPO_ROOT).filter((item) => !item.directUnlock);
  const known = listed.filter((item) => unlocks.has(item.itemId.toLowerCase()));
  assert.equal(known.length, listed.length, `${known.length} of ${listed.length} listed cosmetics are in the mapping`);
});

test("Unlocked beats Pending, the library match ignores case, and a non-Set library never throws", () => {
  const unlocks = new Map([["a_set_variant", ["a_helmet"]]]);
  const library = customizationLibrarySet(["A_Helmet", "", null]);
  assert.deepEqual([...library], ["a_helmet"]);
  assert.equal(customizationGrantStatus("A_Set_Variant", { pending: ["A_Set_Variant"], library, unlocks }), "Unlocked");
  assert.equal(customizationGrantStatus("A_Set_Variant", { pending: [], library: ["a_helmet"], unlocks }), "Available");  // an array is not a library
  assert.equal(customizationGrantStatus("A_Set_Variant", { pending: [], library, unlocks: { get: () => ["a_helmet"] } }), "Available");
  assert.equal(customizationLibrarySet(null), null);
  assert.equal(customizationLibrarySet(undefined), null);
  assert.equal(customizationLibrarySet("a_helmet"), null);
  assert.equal(customizationLibrarySet([]).size, 0);
});

test("the mapping loader survives a missing, malformed or odd file and picks up a rewrite", () => {
  const root = mkdtempSync(join(tmpdir(), "unlocks-"));
  const file = join(root, "runtime/data/customization-unlocks.json");
  const logged = [];
  const originalWarn = console.warn;
  console.warn = (...args) => logged.push(args.join(" "));
  try {
    mkdirSync(join(root, "runtime/data"), { recursive: true });
    assert.equal(loadCustomizationUnlocks(root).size, 0);  // missing
    assert.equal(loadCustomizationUnlocks(root).size, 0);
    assert.equal(logged.length, 1, "a missing file is reported once, not on every request");
    assert.match(logged[0], /customization-unlocks\.json is missing or cannot be read \(ENOENT\)/);
    writeFileSync(file, "{ not json");
    assert.equal(loadCustomizationUnlocks(root).size, 0);
    assert.equal(loadCustomizationUnlocks(root).size, 0);
    assert.equal(logged.length, 2, "a bad file is reported once, not on every request");
    assert.match(logged[1], /customization-unlocks\.json is unreadable \(not valid JSON\)/);
    assert.doesNotMatch(logged[1], /not json/, "no piece of the file is logged");
    writeFileSync(file, JSON.stringify(["a", "b"]));
    assert.equal(loadCustomizationUnlocks(root).size, 0);  // not an object
    writeFileSync(file, JSON.stringify({ Good_Item: ["Id_One", " ", "", null, "ID_Two"], Bad_Item: "oops", Empty_Item: [], Other: { x: 1 } }));
    const unlocks = loadCustomizationUnlocks(root);
    assert.deepEqual([...unlocks], [["good_item", ["id_one", "id_two"]]]);  // one bad entry does not empty the rest
    writeFileSync(file, JSON.stringify({ Fresh_Item: ["Fresh_Id"] }));  // a rewrite of the same size or newer is read again
    assert.deepEqual([...loadCustomizationUnlocks(root).keys()], ["fresh_item"]);
  } finally {
    console.warn = originalWarn;
    rmSync(root, { recursive: true, force: true });
  }
});

test("Halloween cosmetics are direct unlocks and never appear as inventory templates", () => {
  const event = listCustomizationGrantItems(REAL_REPO_ROOT).filter((item) => item.groupId === "halloween-2026");
  assert.deepEqual(event.map((item) => item.itemId).sort(), [
    "Halloween2026_PlagueDoctorMask_Hood", "Halloween2026_PlagueDoctorMask_NoHood",
    "Halloween2026_Radsuit_Variant", "Swatch_Halloween2026"
  ]);
  assert.ok(event.every((item) => item.directUnlock));
  const inventory = listCatalogItems(REAL_REPO_ROOT, { q: "Halloween", limit: 10000 });
  assert.ok(!inventory.some((item) => event.some((cosmetic) => cosmetic.itemId === item.itemId)));
  assert.equal(customizationGrantStatus(event[0].itemId, { owned: [event[0].itemId] }), "Unlocked");
});

test("catalog preserves DLC ownership metadata for grant warnings", () => {
  const item = resolveCatalogItem(fixtureRepo(), { itemId: "MTX_Fremen_FedaykinArmor_SetVariant" });
  assert.equal(item.requiredDlc, "Filmic Archive");
  assert.equal(item.requiredSteamDlc, "4857580");
  assert.equal(item.entitlementControlled, true);
});

test("catalog identifies Lost Harvest and other entitlement-controlled MTX grants", () => {
  const root = fixtureRepo();
  const duneMan = resolveCatalogItem(root, { itemId: "MTX_B1C2_DuneManCoverallsSetVariant_Top" });
  assert.equal(duneMan.requiredDlc, "Lost Harvest");
  assert.equal(duneMan.requiredSteamDlc, "3596900");
  assert.equal(duneMan.entitlementControlled, true);

  const ordinary = resolveCatalogItem(root, { itemId: "BasicLighting_Patent" });
  assert.equal(ordinary.entitlementControlled, undefined);
});

test("real catalog uses the corrected Dune Man Set 2 patent ID", () => {
  const unlocks = listBuildingUnlockItems(REAL_REPO_ROOT);
  const duneManSets = unlocks.filter((item) => ["MTX_Neut_DesertMechanicSet_Patent", "MTX_Neut_DesertMechanicSet02_Patent"].includes(item.itemId));
  assert.equal(duneManSets.length, 2);
  for (const item of duneManSets) {
    assert.equal(item.requiredDlc, "Lost Harvest");
    assert.equal(item.requiredSteamDlc, "3596900");
    assert.equal(item.entitlementControlled, true);
  }
  assert.equal(unlocks.some((item) => item.itemId === "MTX_Neut_DesertMechanicSet_02_Patent"), false);
  assert.equal(unlocks.find((item) => item.itemId === "MTX_Atre_BreakfastRoomSet_Patent")?.entitlementControlled, true);
});

// The game spells this set two ways: DT_BuildableUnlockableSetsData (the unlock data)
// has MTX_Neut_DesertMechanicSet02_Patent, and the item tables (DT_BaseItems_BuildingSets
// and CDT_BaseItems, build 1.6.0.0) have MTX_Neut_DesertMechanicSet_02_Patent, the only
// one that is an item. The catalog row keeps the unlock key as its id (the unlock list,
// the ownership status and the research lock use it) and carries the item id as grantId.
const DESERT_MECHANIC_SET_02_UNLOCK_ID = "MTX_Neut_DesertMechanicSet02_Patent";
const DESERT_MECHANIC_SET_02_ITEM = "MTX_Neut_DesertMechanicSet_02_Patent";

test("Desert Mechanic Set 02 is given by the item id the game has, whichever spelling is sent", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const rows = items.filter((item) => item.id === DESERT_MECHANIC_SET_02_UNLOCK_ID || item.grantId === DESERT_MECHANIC_SET_02_ITEM);
  assert.equal(rows.length, 1, "one catalog row, not two");
  assert.equal(rows[0].grantId, DESERT_MECHANIC_SET_02_ITEM);
  assert.equal(items.some((item) => item.id === DESERT_MECHANIC_SET_02_ITEM), false, "the item spelling is an alias, not a second row");

  const lookups = [
    { itemId: DESERT_MECHANIC_SET_02_UNLOCK_ID },
    { itemId: DESERT_MECHANIC_SET_02_ITEM },
    { itemName: "Desert Mechanic Set 02" }
  ];
  for (const query of lookups) {
    const resolved = resolveCatalogItem(REAL_REPO_ROOT, query);
    assert.equal(resolved.itemId, DESERT_MECHANIC_SET_02_ITEM, JSON.stringify(query));
    assert.equal(resolved.id, DESERT_MECHANIC_SET_02_ITEM);
    assert.equal(resolved.catalogId, DESERT_MECHANIC_SET_02_UNLOCK_ID);
    assert.equal(resolved.name, "Desert Mechanic Set 02");
    assert.equal(resolved.category, "buildings");
    assert.equal(resolved.requiredDlc, "Lost Harvest");
    assert.equal(resolved.image, `/images/items/${DESERT_MECHANIC_SET_02_UNLOCK_ID}.png`, "the picture is filed under the catalog id");
  }
  // A row without a grantId is given by its own id and carries no catalogId.
  const plain = resolveCatalogItem(REAL_REPO_ROOT, { itemId: "MTX_Neut_DesertMechanicSet_Patent" });
  assert.equal(plain.itemId, "MTX_Neut_DesertMechanicSet_Patent");
  assert.equal(plain.catalogId, undefined);
  assert.equal(plain.grantId, undefined);
});

test("the building unlock list keeps the unlock data key, and the unlock status sees a pending token under either spelling", () => {
  const unlocks = listBuildingUnlockItems(REAL_REPO_ROOT);
  const row = unlocks.find((item) => item.itemId === DESERT_MECHANIC_SET_02_UNLOCK_ID);
  assert.ok(row, "listed under the unlock data key");
  assert.equal(row.grantId, DESERT_MECHANIC_SET_02_ITEM);
  assert.equal(row.catalogId, undefined);
  assert.equal(unlocks.some((item) => item.itemId === DESERT_MECHANIC_SET_02_ITEM), false);

  // The player's inventory holds the delivered token under the item id; the learned-set list holds the unlock key.
  assert.equal(buildingUnlockStatusOf(row, { pending: [DESERT_MECHANIC_SET_02_ITEM] }), "Pending");
  assert.equal(buildingUnlockStatusOf(row, { owned: ["MTX_Neut_DesertMechanicSet02"] }), "Owned");
  assert.equal(buildingUnlockStatusOf(row, { owned: [], pending: [] }), "Available");
  // The same row as resolveCatalogItem returns it for a grant gives the same answers.
  const resolved = resolveCatalogItem(REAL_REPO_ROOT, { itemId: DESERT_MECHANIC_SET_02_UNLOCK_ID });
  assert.equal(buildingUnlockStatusOf(resolved, { pending: [DESERT_MECHANIC_SET_02_ITEM] }), "Pending");
  assert.equal(buildingUnlockStatusOf(resolved, { owned: [DESERT_MECHANIC_SET_02_UNLOCK_ID] }), "Owned");
  // Without the grantId the pending token under the item id is not recognised: this is what the alias fixes.
  assert.equal(buildingUnlockStatus(DESERT_MECHANIC_SET_02_UNLOCK_ID, { pending: [DESERT_MECHANIC_SET_02_ITEM] }), "Available");
  // A row with no grantId behaves as before.
  assert.equal(buildingUnlockStatusOf({ itemId: "BasicLighting_Patent" }, { owned: ["BasicLighting"] }), "Owned");
});

test("a grantId never takes over another row's own id", () => {
  const root = fixtureRepo();
  const file = join(root, "runtime/data/admin-items.json");
  const rows = JSON.parse(readFileSync(file, "utf8"));
  rows.push({ id: "Widget_Typo", name: "Widget", category: "buildings", source: "BuildingSets", grantId: "Widget_Real" });
  rows.push({ id: "Widget_Real", name: "Other Widget", category: "placeables", source: "Items" });
  rows.push({ id: "Gadget_Typo", name: "Gadget", category: "placeables", source: "Items", grantId: "Bad Id" });
  rows.push({ id: "Bolt_Typo", name: "Bolt", category: "resources", source: "Resources", group: "component", volume: 2.5, stackSize: 50, grantId: "Bolt_Real" });
  writeFileSync(file, JSON.stringify(rows));
  // Volume, stack size and the fill check follow the id the item is given by.
  assert.equal(resolveItemVolume(root, "Bolt_Real"), 2.5);
  assert.equal(resolveItemStackSize(root, "Bolt_Real"), 50);
  assert.equal(resolveContainerCatalogItem(root, { itemName: "Bolt" }).itemId, "Bolt_Real");
  // The row whose own id is "Widget_Real" wins the lookup, and "Widget" is still given by its grantId.
  assert.equal(resolveCatalogItem(root, { itemId: "Widget_Real" }).name, "Other Widget");
  assert.equal(resolveCatalogItem(root, { itemId: "Widget_Real" }).catalogId, undefined);
  assert.equal(resolveCatalogItem(root, { itemName: "Widget" }).itemId, "Widget_Real");
  assert.equal(resolveCatalogItem(root, { itemName: "Widget" }).catalogId, "Widget_Typo");
  // A grantId that is not a valid id is refused rather than sent to the game.
  assert.throws(() => resolveCatalogItem(root, { itemName: "Gadget" }), /Invalid resolved item id/);
});

test("the command line resolver gives Desert Mechanic Set 02 by the item id the game has, like the console", (t) => {
  const python = spawnSync("python3", ["-c", "import sys; print(sys.version_info[0])"], { encoding: "utf8" });
  if (python.status !== 0) {
    t.skip("python3 is not available");
    return;
  }
  const script = readFileSync(join(REAL_REPO_ROOT, "runtime/scripts/admin-tools.sh"), "utf8");
  const start = script.indexOf("resolve_item() {");
  const open = script.indexOf("<<'PY'\n", start);
  const close = script.indexOf("\nPY\n", open);
  assert.ok(start > 0 && open > start && close > open, "could not find the resolve_item python block");
  const dir = mkdtempSync(join(tmpdir(), "resolve-item-grant-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "resolve_item.py"), script.slice(open + "<<'PY'\n".length, close + 1));
  writeFileSync(join(dir, "queries.json"), JSON.stringify([
    ["id", DESERT_MECHANIC_SET_02_UNLOCK_ID], ["id", DESERT_MECHANIC_SET_02_ITEM], ["name", "Desert Mechanic Set 02"],
    ["id", "MTX_Neut_DesertMechanicSet_Patent"], ["id", "No_Such_Id"]
  ]));
  writeFileSync(join(dir, "harness.py"), [
    "import contextlib, io, json, sys",
    "script, items, queries = sys.argv[1:4]",
    "code_text = open(script, encoding='utf-8').read()",
    "result = []",
    "for mode, value in json.load(open(queries, encoding='utf-8')):",
    "    sys.argv = ['-', items, mode, value]",
    "    out = io.StringIO()",
    "    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):",
    "        try:",
    "            exec(compile(code_text, 'resolve_item', 'exec'), {'__name__': '__main__'})",
    "        except SystemExit:",
    "            pass",
    "    result.append(json.loads(out.getvalue()))",
    "print(json.dumps(result))"
  ].join("\n"));
  const run = spawnSync("python3", ["-I", join(dir, "harness.py"), join(dir, "resolve_item.py"), join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), join(dir, "queries.json")], {
    encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" }
  });
  assert.equal(run.status, 0, run.stderr);
  const shell = JSON.parse(run.stdout).map((row) => row.id);
  assert.deepEqual(shell, [
    DESERT_MECHANIC_SET_02_ITEM, DESERT_MECHANIC_SET_02_ITEM, DESERT_MECHANIC_SET_02_ITEM,
    "MTX_Neut_DesertMechanicSet_Patent", "No_Such_Id"
  ]);
  const api = [
    resolveCatalogItem(REAL_REPO_ROOT, { itemId: DESERT_MECHANIC_SET_02_UNLOCK_ID }).itemId,
    resolveCatalogItem(REAL_REPO_ROOT, { itemId: DESERT_MECHANIC_SET_02_ITEM }).itemId,
    resolveCatalogItem(REAL_REPO_ROOT, { itemName: "Desert Mechanic Set 02" }).itemId,
    resolveCatalogItem(REAL_REPO_ROOT, { itemId: "MTX_Neut_DesertMechanicSet_Patent" }).itemId,
    resolveCatalogItem(REAL_REPO_ROOT, { itemId: "No_Such_Id" }).itemId
  ];
  assert.deepEqual(shell, api);
});

test("real catalog exposes only verified Filmic Archive grant tokens through their correct flows", () => {
  const unlocks = listBuildingUnlockItems(REAL_REPO_ROOT);
  assert.deepEqual(
    unlocks.filter((item) => item.requiredSteamDlc === "4857580").map((item) => item.itemId).sort(),
    ["MTX_SardaukarFightingDummy_Patent", "MTX_SardaukarDecorationSet_Patent", "MTX_Sardaukar_BuildingSet_Patent"].sort()
  );

  const customizations = listCustomizationGrantItems(REAL_REPO_ROOT);
  assert.deepEqual(
    customizations.filter((item) => item.groupId === "filmic-archive").map((item) => item.itemId).sort(),
    ["MTX_Atre_CaladanTrenchcoat_SetVariant", "MTX_Fremen_FedaykinArmor_SetVariant", "MTX_Sard_Scout_SetVariant"].sort()
  );

  for (const itemId of ["Emote_Sardaukar_Kneel", "Emote_Sardaukar_BloodWipe"]) {
    const item = resolveCatalogItem(REAL_REPO_ROOT, { itemId });
    assert.equal(item.category, "emotes");
    assert.equal(item.source, "Emotes");
    assert.equal(item.requiredSteamDlc, "4857580");
  }

  for (const entitlementOnlyId of ["Atreides_Light_Set_Torso", "Harkonnen_Heavy_Set_Torso", "Sardaukar_Broadsword", "Sardaukar_Disruptor"]) {
    assert.equal(JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8")).some((item) => item.id === entitlementOnlyId), false);
  }
});

test("mission placeables are searchable and resolve to their native building patent for grants", () => {
  const rewards = [
    ["Suspensor Light of the Tyrant Worm", "MTX_MaasKharet_Glowglobe_Patent"],
    ["Ruddy Glowglobe of Slaughter", "MTX_TheGluttonRedLight_Glowglobe_Patent"],
    ["Poisoned Citadel Solido", "MTX_WaterFatManorProjection_Patent"],
    ["Rug of the Desert Flyers", "MTX_ArakeenAlleyway_Carpet_Patent"],
    ["Ascendant Throne of the Reverend Mother", "MTX_RevMotherFloatingChair_Patent"],
    ["Mounted Minotaur Mask", "MTX_MinotaurMaskWall_Patent"],
    ["Twin Blades of the Arena", "MTX_DualBladesDeco_Patent"],
    ["Zanovar Arboretum Tree Solido", "MTX_DestroyedZanovar_Hologram_Patent"],
    ["Glossu Rabban Solido", "MTX_BeastRabbanProjection_Patent"],
    ["Duke Leto Atreides Solido", "MTX_DukeLetoProjection_Patent"],
    ["Recovered Portrait from Old Carthag", "MTX_PhaedraPortrait_Patent"],
    ["Maw of the Worm Wall Relief", "MTX_WormMouthWall_Patent"],
  ];
  const unlocks = listBuildingUnlockItems(REAL_REPO_ROOT);
  const inventoryIds = new Set(listCatalogItems(REAL_REPO_ROOT, { limit: 10000 }).map((row) => row.itemId));
  for (const [name, itemId] of rewards) {
    const matches = unlocks.filter((row) => row.name === name);
    assert.deepEqual(matches.map((row) => row.itemId), [itemId]);
    assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId }).source, "BuildingSets");
    assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: name }).itemId, itemId);
    assert.equal(matches[0].experimental, false);
    assert.equal(inventoryIds.has(itemId), false);
  }
});

test("Building Sets with \"&\" in their ids load and resolve by id and name", () => {
  const rewards = [
    ["Duke Leto's Desk & Chair", "MTX_Leto_Chair_&_Desk_pack_Patent"],
    ["Reception Hall Light & Carpet Pack", "MTX_Reception_Light_&_Carpet_pack_Patent"],
    ["Wall Reliefs & Artwork Pack", "MTX_Wall_Reliefs_&_Artwork_pack_Patent"],
  ];
  const unlocks = listBuildingUnlockItems(REAL_REPO_ROOT);
  for (const [name, itemId] of rewards) {
    assert.deepEqual(unlocks.filter((row) => row.itemId === itemId).map((row) => row.name), [name]);
    assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId }).source, "BuildingSets");
    assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: name }).itemId, itemId);
  }
  // Served unencoded: the static handler does not percent-decode paths. (The carpet pack has no art.)
  for (const itemId of ["MTX_Leto_Chair_&_Desk_pack_Patent", "MTX_Wall_Reliefs_&_Artwork_pack_Patent"]) {
    assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId }).image, `/images/items/${itemId}.png`);
  }
});

test("Call to Adventure appears once in Building Sets and resolves by name and patent ID", () => {
  const name = "Mural: Call to Adventure";
  const itemId = "MTX_Neut_MuralPainting_03_Patent";
  const matches = listBuildingUnlockItems(REAL_REPO_ROOT).filter((row) => row.name === name);
  assert.deepEqual(matches.map((row) => row.itemId), [itemId]);
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: name }).itemId, itemId);
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId }).name, name);
  assert.equal(matches[0].entitlementControlled, true);
});

test("real catalog exposes the verified Ixian Icon patent through building unlocks", () => {
  // The exact token is present in build 2160922's CDT_BaseItems. The item
  // listing names it Ixian Icon and links it to A Sign from Above:
  // https://dune.gaming.tools/items/mtx_ixiantotem_patent
  const id = "MTX_IxianTotem_Patent";
  const matches = listBuildingUnlockItems(REAL_REPO_ROOT).filter((item) => item.itemId === id);
  assert.equal(matches.length, 1);
  const item = matches[0];
  assert.equal(item.name, "Ixian Icon");
  assert.equal(item.category, "buildings");
  assert.equal(item.source, "BuildingSets");
  assert.equal(item.group, "Special & Promotional");
  assert.equal(item.experimental, false);
  assert.equal(item.entitlementControlled, true); // Preserve the existing MTX handling.
  assert.equal(item.requiredDlc, undefined);
  assert.equal(item.requiredSteamDlc, undefined);
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: "Ixian Icon" }).itemId, id);
  assert.equal(listCatalogItems(REAL_REPO_ROOT, { q: "Ixian Icon" }).some((row) => row.itemId === id), false);
  assert.equal(buildingUnlockStatus(id, { owned: ["MTX_IxianTotem"] }), "Owned");
  assert.equal(buildingUnlockStatus(id, { pending: [id] }), "Pending");
});

test("real catalog exposes all seven native Halloween event building unlocks", () => {
  // Verified against build 2162777 CDT_BaseItems/DT_ItemTableBuildables
  // and ST_Localization_Buildings. Keep the native VacumBodies spelling.
  const expected = {
    MTX_HalloweenEvent_Crucifixion_Patent: "Decussate Cross",
    MTX_HalloweenEvent_Fleshtube_Patent: "Flesh Sculpting Displays",
    MTX_HalloweenEvent_LightPole_Patent: "Jury-Rigged Light Stand",
    MTX_HalloweenEvent_RadiationCrate_Patent: "Sealed Radiation Containment Chest",
    MTX_HalloweenEvent_RottingCorpse_Patent: "Cadaverous Decorations",
    MTX_HalloweenEvent_Skeleton_Patent: "Osseous Decorations",
    MTX_HalloweenEvent_VacumBodies_Patent: "Vacuum-Sealed Body Display"
  };
  const raw = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const unlocks = listBuildingUnlockItems(REAL_REPO_ROOT);
  for (const [id, name] of Object.entries(expected)) {
    assert.equal(raw.filter((item) => item.id === id).length, 1, id);
    const item = unlocks.find((row) => row.itemId === id);
    assert.ok(item, id);
    assert.equal(item.name, name);
    assert.equal(item.category, "buildings");
    assert.equal(item.source, "BuildingSets");
    assert.equal(item.group, "Special & Promotional");
    assert.equal(item.experimental, false);
    assert.equal(item.entitlementControlled, true);
    assert.equal(item.requiredDlc, undefined);
    assert.equal(item.requiredSteamDlc, undefined);
    assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: name }).itemId, id);
    assert.equal(listCatalogItems(REAL_REPO_ROOT, { q: id }).length, 0);
    assert.equal(buildingUnlockStatus(id, { owned: [id.replace(/_Patent$/, "")] }), "Owned");
    assert.equal(buildingUnlockStatus(id, { pending: [id] }), "Pending");
  }
});

test("building patent tokens are isolated while Developer Storage remains available to shared item selectors", () => {
  const root = fixtureRepo();
  assert.equal(listCatalogItems(root, { q: "lighting" }).length, 0);
  const sharedDeveloperStorage = listCatalogItems(root, { q: "developer storage" });
  assert.equal(sharedDeveloperStorage.length, 1);
  assert.equal(sharedDeveloperStorage[0].itemId, "Developer_Storage_Container_Patent");

  const unlocks = listBuildingUnlockItems(root);
  assert.equal(unlocks.length, 2);
  assert.equal(unlocks.find((row) => row.itemId === "BasicLighting_Patent")?.group, "Furniture & Decorations");
  assert.equal(unlocks.find((row) => row.itemId === "Developer_Storage_Container_Patent")?.experimental, true);
  assert.equal(buildingUnlockStatus("BasicLighting_Patent", { owned: ["BasicLighting"], pending: [] }), "Owned");
  assert.equal(buildingUnlockStatus("BasicLighting_Patent", { owned: [], pending: ["BasicLighting_Patent"] }), "Pending");
  assert.equal(buildingUnlockStatus("BasicLighting_Patent", { owned: [], pending: [] }), "Available");
  assert.equal(buildingUnlockStatus("BasicLighting_Patent", { owned: [], pending: [], supported: false }), "Unknown");
});

test("catalog resolver rejects duplicate display names instead of silently selecting one", () => {
  const root = fixtureRepo();
  const file = join(root, "runtime/data/admin-items.json");
  const rows = JSON.parse(readFileSync(file, "utf8"));
  rows.push({ id: "PlantFiber_Copy", name: "Plant Fiber", category: "materials", source: "Resources" });
  writeFileSync(file, JSON.stringify(rows));
  assert.throws(() => resolveCatalogItem(root, { itemName: "Plant Fiber" }), /Ambiguous item name: Plant Fiber.*PlantFiber, PlantFiber_Copy/);
  assert.equal(resolveCatalogItem(root, { itemId: "PlantFiber_Copy" }).itemId, "PlantFiber_Copy");
});

test("catalog resolver rejects metadata as item names", () => {
  const root = fixtureRepo();
  assert.equal(resolveCatalogItem(root, { itemName: "Plant Fiber" }).itemId, "PlantFiber");
  assert.throws(() => resolveCatalogItem(root, { itemName: "category" }), /No item found/);
  assert.throws(() => resolveCatalogItem(root, { itemName: "source" }), /No item found/);
});

test("catalog marks schematics and augments for database grants", () => {
  const root = fixtureRepo();
  assert.equal(itemRequiresDatabaseGrant(resolveCatalogItem(root, { itemName: "Arhun K-28 Lasgun" })), true);
  assert.equal(itemRequiresDatabaseGrant(resolveCatalogItem(root, { itemName: "Armor Piercing Augment" })), true);
  assert.equal(itemRequiresDatabaseGrant(resolveCatalogItem(root, { itemName: "Plant Fiber" })), false);
  assert.equal(itemRequiresDatabaseGrant(resolveCatalogItem(root, { itemId: "SchematicPattern_Sword" })), true);
  assert.equal(itemIsSchematic(resolveCatalogItem(root, { itemName: "Arhun K-28 Lasgun" })), true);
  assert.equal(itemIsSchematic(resolveCatalogItem(root, { itemName: "Armor Piercing Augment" })), false);
});

// Every normalized item stats its icon, and listCatalogItems normalizes up to
// 10,000 of them per request. Memoisation is only observable by moving the
// filesystem underneath the second lookup: it has to answer from the cache
// rather than notice a file that appeared in between.
test("item image lookups are resolved once per repo root", () => {
  const root = fixtureRepo();
  const images = join(root, "console/web/public/images/items");
  mkdirSync(images, { recursive: true });

  assert.equal(resolveCatalogItem(root, { itemId: "PlantFiber" }).image, "/images/items/image-unavailable.png");
  writeFileSync(join(images, "PlantFiber.png"), "");
  assert.equal(resolveCatalogItem(root, { itemId: "PlantFiber" }).image, "/images/items/image-unavailable.png");

  // Keyed by repo root, not global: another root resolves the same id fresh.
  const other = fixtureRepo();
  const otherImages = join(other, "console/web/public/images/items");
  mkdirSync(otherImages, { recursive: true });
  writeFileSync(join(otherImages, "PlantFiber.png"), "");
  assert.equal(resolveCatalogItem(other, { itemId: "PlantFiber" }).image, "/images/items/PlantFiber.png");
});

// The id becomes both a filesystem path and an <img src>. normalizeItem's id
// regex admits "." and "/", and baseInventory passes a raw template_id with no
// validation, so this is the only thing standing between a crafted id and a
// path outside the public directory.
test("item image ids cannot escape the images directory", () => {
  const root = fixtureRepo();
  mkdirSync(join(root, "console/web/public/images/items"), { recursive: true });
  // images/items sits five levels below the repo root, so this is the depth a
  // crafted id needs to land back on it. The file has to genuinely exist or the
  // assertion passes for the wrong reason -- an unreadable path and a rejected
  // one both come back unavailable.
  writeFileSync(join(root, "secret.png"), "");

  const unavailable = "/images/items/image-unavailable.png";
  for (const id of ["../../../../../secret", "..\\..\\..\\..\\..\\secret", "images/items/../../secret", "..", ".", "", "a/b"]) {
    const resolved = itemImagePath(root, id);
    assert.equal(resolved, unavailable, `id ${JSON.stringify(id)} must not resolve`);
    // Belt and braces: whatever comes back is also a URL, so it must never
    // carry path structure even if it did point at something real.
    assert.ok(!resolved.includes(".."), `id ${JSON.stringify(id)} leaked traversal into the URL`);
  }

  // The ordinary path is untouched.
  writeFileSync(join(root, "console/web/public/images/items/PlantFiber.png"), "");
  assert.equal(itemImagePath(root, "PlantFiber"), "/images/items/PlantFiber.png");
});

// An item without a picture of its own falls back to the game's shared texture
// for its kind (runtime/data/item-generic-pictures.json), and only then to the
// unavailable image. The map holds texture names, never paths.
test("items without their own picture fall back to the shared game texture", () => {
  const root = fixtureRepo();
  const items = join(root, "console/web/public/images/items");
  mkdirSync(join(items, "generic"), { recursive: true });
  writeFileSync(join(root, "runtime/data/item-generic-pictures.json"), JSON.stringify({
    items: {
      B1C3_Atre_Maula_Pistol: "T_UI_IconTmogItemVariant_D",
      B1C3_Hark_Maula_Pistol: "T_UI_IconTmogItemVariant_D",
      MTX_B1C3_Smuggler_Kindjal_Variant: "T_UI_IconTmogItemSwatches_D",
      // Mapped, but the texture file is not shipped: unavailable, not a dead link.
      Unrelated_Swatch: "T_UI_IconNotShipped_D",
      // Texture names are plain names: anything with structure is ignored.
      PlantFiber: "../../../secret",
      CupOfWater: "generic/T_UI_IconTmogItemVariant_D",
      SteelBar: 42
    }
  }));
  writeFileSync(join(items, "generic/T_UI_IconTmogItemVariant_D.png"), "");
  writeFileSync(join(items, "generic/T_UI_IconTmogItemSwatches_D.png"), "");
  writeFileSync(join(items, "B1C3_Hark_Maula_Pistol.png"), "");
  writeFileSync(join(root, "secret.png"), "");

  const unavailable = "/images/items/image-unavailable.png";
  assert.equal(itemImagePath(root, "B1C3_Atre_Maula_Pistol"), "/images/items/generic/T_UI_IconTmogItemVariant_D.png");
  assert.equal(itemImagePath(root, "MTX_B1C3_Smuggler_Kindjal_Variant"), "/images/items/generic/T_UI_IconTmogItemSwatches_D.png");
  // The item's own picture always wins over the shared one.
  assert.equal(itemImagePath(root, "B1C3_Hark_Maula_Pistol"), "/images/items/B1C3_Hark_Maula_Pistol.png");
  assert.equal(itemImagePath(root, "Unrelated_Swatch"), unavailable);
  for (const id of ["PlantFiber", "CupOfWater", "SteelBar", "NotInTheMap"]) assert.equal(itemImagePath(root, id), unavailable, id);
  // The same answer reaches the catalog rows every screen is built from.
  assert.equal(resolveCatalogItem(root, { itemId: "B1C3_Atre_Maula_Pistol" }).image, "/images/items/generic/T_UI_IconTmogItemVariant_D.png");
  assert.equal(listCustomizationGrantItems(root).find((row) => row.itemId === "B1C3_Atre_Maula_Pistol")?.image, "/images/items/generic/T_UI_IconTmogItemVariant_D.png");
});

test("the shared-picture fallback does not weaken the item id rules", () => {
  const root = fixtureRepo();
  const items = join(root, "console/web/public/images/items");
  mkdirSync(join(items, "generic"), { recursive: true });
  const traversal = ["../../../../../secret", "..\\..\\..\\..\\..\\secret", "images/items/../../secret", "..", ".", "", "a/b"];
  const map = { items: Object.fromEntries(traversal.map((id) => [id, "T_UI_IconTmogItemVariant_D"])) };
  writeFileSync(join(root, "runtime/data/item-generic-pictures.json"), JSON.stringify(map));
  writeFileSync(join(items, "generic/T_UI_IconTmogItemVariant_D.png"), "");
  writeFileSync(join(root, "secret.png"), "");
  for (const id of traversal) {
    assert.equal(itemImagePath(root, id), "/images/items/image-unavailable.png", `id ${JSON.stringify(id)} must not resolve`);
  }
  // A missing, empty or malformed map is no fallback, not an error.
  for (const body of [null, "", "not json", "[]", '{"items":null}', '{"items":["x"]}']) {
    const bare = fixtureRepo();
    mkdirSync(join(bare, "console/web/public/images/items/generic"), { recursive: true });
    writeFileSync(join(bare, "console/web/public/images/items/generic/T_UI_IconTmogItemVariant_D.png"), "");
    if (body !== null) writeFileSync(join(bare, "runtime/data/item-generic-pictures.json"), body);
    assert.equal(itemImagePath(bare, "B1C3_Atre_Maula_Pistol"), "/images/items/image-unavailable.png", String(body));
  }
});

// Items the game ships no usable icon for. Each id is listed with the reason,
// and an id leaves the list the day it gets a picture: the test below fails on
// an id that is listed but already resolves, so the list cannot go stale.
const NO_PICTURE_ITEMS = {
  "Building set: the game's only icon is the shared water cistern texture, shown for 196 unrelated items": [
    "MTX_Neut_Miniature_FremenTroops_Patent", "MTX_LandingPadSet_Patent", "MTX_Atre_Movie_Window_Patent",
    "MTX_Atreides_Outpost_Bookshelf_Patent", "MTX_Atreides_Outpost_FloorLight_Movie_Patent",
    "MTX_Atreides_Outpost_DoorFrame_Patent", "Developer_Storage_Container_Patent", "MTX_MaasKharet_Glowglobe_Patent",
    "MTX_TheGluttonRedLight_Glowglobe_Patent", "MTX_WaterFatManorProjection_Patent", "MTX_ArakeenAlleyway_Carpet_Patent",
    "MTX_RevMotherFloatingChair_Patent", "MTX_MinotaurMaskWall_Patent", "MTX_DualBladesDeco_Patent",
    "MTX_DestroyedZanovar_Hologram_Patent", "MTX_BeastRabbanProjection_Patent", "MTX_DukeLetoProjection_Patent",
    "MTX_PhaedraPortrait_Patent", "MTX_WormMouthWall_Patent", "Console_Placeable_Playstation_Patent",
    "Console_Placeable_Xbox_Patent", "MTX_Dancer_Projections_pack_Patent", "MTX_Leto_Ceiling_Light_Patent",
    "MTX_Observer_Building_Set_Extension_Patent", "MTX_Roof_Spire_Pack_1_Patent", "MTX_Roof_Spire_Pack_2_Patent",
    "MTX_WaterCrisis_Pauls_Throne_Patent", "MTX_Reception_Light_&_Carpet_pack_Patent"
  ],
  "The game row names no icon texture": [
    "T1_UtilityClothing_LeakyStillsuit_Schematic", "T6SchematicFragmentQL2_Schematic", "T6SchematicFragmentQL3_Schematic",
    "T6SchematicFragmentQL4_Schematic", "T6SchematicFragmentQL5_Schematic", "SardaukarBlade", "Sardaukar_Dagger_CR",
    "Ghola_NPC_Knife_01", "Ghola_NPC_Knife_02", "Ghola_NPC_Knife_03", "LasFlare"
  ],
  "The game's only icon is its work-in-progress badge (T_UI_WIPBadge_D)": ["Emote_Curtsy", "Emote_SocialChat"],
  "The game's only icon is its generic placeholder (T_UI_PlaceholderIcon_D)": ["ChromiumBuggy_Schematic", "ChromiumSandbike_Schematics"]
};

test("every catalog item shows a picture or is on the explicit no-picture list", () => {
  const catalog = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const publicDir = join(REAL_REPO_ROOT, "console/web/public");
  const noPicture = new Map(Object.entries(NO_PICTURE_ITEMS).flatMap(([reason, ids]) => ids.map((id) => [id, reason])));
  const ids = new Set(catalog.map((item) => String(item.id)));
  const unavailable = "/images/items/image-unavailable.png";

  const missing = [];
  const staleListed = [];
  for (const id of ids) {
    const image = itemImagePath(REAL_REPO_ROOT, id);
    if (image === unavailable) {
      if (!noPicture.has(id)) missing.push(id);
      continue;
    }
    assert.ok(existsSync(join(publicDir, image)), `${id} resolves to ${image}, which is not in console/web/public`);
    if (noPicture.has(id)) staleListed.push(id);
  }
  assert.deepEqual(missing, [], "catalog items with no picture and no reason on the no-picture list");
  assert.deepEqual(staleListed, [], "items on the no-picture list that now have a picture: remove them from the list");
  for (const id of noPicture.keys()) assert.ok(ids.has(id), `${id} is on the no-picture list but not in the catalog`);
});

test("the shared-picture map only names catalog items and shipped game textures", () => {
  const map = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/item-generic-pictures.json"), "utf8"));
  const ids = new Set(JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8")).map((item) => String(item.id)));
  const generic = join(REAL_REPO_ROOT, "console/web/public/images/items/generic");
  const items = join(REAL_REPO_ROOT, "console/web/public/images/items");
  for (const texture of new Set(Object.values(map.items))) {
    assert.match(texture, /^[A-Za-z0-9_]+$/);
    assert.ok(existsSync(join(generic, `${texture}.png`)), `${texture}.png is not shipped`);
  }
  for (const id of Object.keys(map.items)) {
    assert.ok(ids.has(id), `${id} is in the shared-picture map but not in the catalog`);
    // A map entry for an item that has its own picture does nothing: keep the file honest.
    assert.ok(!existsSync(join(items, `${id}.png`)), `${id} has its own picture, remove it from the shared-picture map`);
  }
});

test("ranked physical schematics are distinguished from Grade 0 live grants", () => {
  const root = fixtureRepo();
  const schematic = resolveCatalogItem(root, { itemName: "Arhun K-28 Lasgun" });
  const normalItem = resolveCatalogItem(root, { itemName: "Plant Fiber" });
  assert.equal(itemIsRankedSchematic(schematic, 0), false);
  assert.equal(itemIsRankedSchematic(schematic, 5), true);
  assert.equal(itemIsRankedSchematic(normalItem, 5), false);
});

test("resolveContainerCatalogItem accepts refined resources", () => {
  const root = fixtureRepo();
  const item = resolveContainerCatalogItem(root, { itemId: "SteelBar" });
  assert.equal(item.group, "refined_resource");
  assert.equal(item.volume, 1.0);
});

test("resolveContainerCatalogItem accepts components", () => {
  const root = fixtureRepo();
  const item = resolveContainerCatalogItem(root, { itemId: "FremenComponent1" });
  assert.equal(item.group, "component");
});

test("resolveContainerCatalogItem accepts raw resources", () => {
  const root = fixtureRepo();
  const item = resolveContainerCatalogItem(root, { itemId: "AzuriteOre" });
  assert.equal(item.group, "raw_resource");
  assert.equal(item.volume, 0.2);
});

test("resolveContainerCatalogItem accepts an item outside the old three groups", () => {
  const root = fixtureRepo();
  // CupOfWater carries no `group` in the fixture: the old fill restriction refused it, a container give takes any catalog item.
  assert.equal(resolveContainerCatalogItem(root, { itemId: "CupOfWater" }).itemId, "CupOfWater");
});

test("resolveContainerCatalogItem continues with the catalog's own spelling for a case variant of a catalogued id", () => {
  const root = fixtureRepo();
  const item = resolveContainerCatalogItem(root, { itemId: "steelbar" });
  assert.equal(item.itemId, "SteelBar");
  assert.equal(item.volume, 1.0, "volume and stack size follow the catalogued item, not a manual id");
});

test("resolveContainerCatalogItem refuses the items the picker hides (customization ids, ended events)", () => {
  const root = fixtureRepo();
  const file = join(root, "runtime/data/admin-items.json");
  const rows = JSON.parse(readFileSync(file, "utf8"));
  rows.push({ id: "Swatch_Halloween2026", name: "Halloween Swatch", category: "customization", source: "Items" });
  writeFileSync(file, JSON.stringify(rows));
  assert.throws(() => resolveContainerCatalogItem(root, { itemId: "Swatch_Halloween2026" }), /is not an item that can be given to a container/);
});

test("resolveContainerCatalogItem rejects an id the catalog does not carry", () => {
  const root = fixtureRepo();
  assert.throws(
    () => resolveContainerCatalogItem(root, { itemId: "NonExistentItem" }),
    /No item found for: NonExistentItem/
  );
});

test("resolveContainerCatalogItem accepts an id no catalog row carries only when a typed container's own list names it", () => {
  const root = fixtureRepo();
  // B1C4_Unique_Consumable is on the Medical Storage Bin's list but not in the item catalog.
  assert.equal(resolveContainerCatalogItem(root, { itemId: "B1C4_Unique_Consumable" }).itemId, "B1C4_Unique_Consumable");
});

// An item with no volume (or volume 0) is limited by slots and stack size only: the old volume-presence
// requirement is gone, so the resolver returns it instead of refusing.
test("resolveContainerCatalogItem accepts an item with no catalogued volume and one with volume 0", () => {
  const root = fixtureRepo();
  const file = join(root, "runtime/data/admin-items.json");
  const rows = JSON.parse(readFileSync(file, "utf8"));
  rows.push({ id: "NoVolumeComponent", name: "No Volume Component", category: "resources", source: "Resources", group: "component" });
  rows.push({ id: "ZeroVolumeComponent", name: "Zero Volume Component", category: "resources", source: "Resources", group: "component", volume: 0 });
  writeFileSync(file, JSON.stringify(rows));
  assert.equal(resolveContainerCatalogItem(root, { itemId: "NoVolumeComponent" }).itemId, "NoVolumeComponent");
  assert.equal(resolveContainerCatalogItem(root, { itemId: "ZeroVolumeComponent" }).volume, 0);
});

test("resolveItemVolume returns volume for catalogued items", () => {
  const root = fixtureRepo();
  assert.equal(resolveItemVolume(root, "SteelBar"), 1.0);
  assert.equal(resolveItemVolume(root, "PlantFiber"), 0);
});

test("resolveItemVolume returns 0 for unknown templates", () => {
  const root = fixtureRepo();
  assert.equal(resolveItemVolume(root, "NonExistent"), 0);
});

test("resolveItemStackSize returns the catalogued per-item max stack size", () => {
  const root = fixtureRepo();
  assert.equal(resolveItemStackSize(root, "SteelBar"), 500);
  assert.equal(resolveItemStackSize(root, "PlantFiber"), 0);
  assert.equal(resolveItemStackSize(root, "NonExistent"), 0);
});

// L2 audit (Security hat): only a real positive-integer number counts as
// curated stack data -- a string "500", a boolean, a float, or a negative
// value must be rejected outright rather than silently coerced (true would
// otherwise coerce to a max stack of 1 and shred every give into 1-unit
// rows).
test("resolveItemStackSize rejects non-integer-number stackSize values instead of coercing them", () => {
  const root = mkdtempSync(join(tmpdir(), "web-admin-catalog-strict-"));
  mkdirSync(join(root, "runtime/data"), { recursive: true });
  writeFileSync(join(root, "runtime/data/admin-items.json"), JSON.stringify([
    { id: "StringStack", name: "String Stack", category: "resources", source: "Resources", stackSize: "500" },
    { id: "BoolStack", name: "Bool Stack", category: "resources", source: "Resources", stackSize: true },
    { id: "FloatStack", name: "Float Stack", category: "resources", source: "Resources", stackSize: 0.5 },
    { id: "NegativeStack", name: "Negative Stack", category: "resources", source: "Resources", stackSize: -5 }
  ]));
  assert.equal(resolveItemStackSize(root, "StringStack"), 0);
  assert.equal(resolveItemStackSize(root, "BoolStack"), 0);
  assert.equal(resolveItemStackSize(root, "FloatStack"), 0);
  assert.equal(resolveItemStackSize(root, "NegativeStack"), 0);
  assert.equal(resolveCatalogItem(root, { itemId: "StringStack" }).stackSize, undefined);
  assert.equal(resolveCatalogItem(root, { itemId: "BoolStack" }).stackSize, undefined);
});

test("resolveCatalogItem passes stackSize through for catalogued items", () => {
  const root = fixtureRepo();
  assert.equal(resolveCatalogItem(root, { itemId: "SteelBar" }).stackSize, 500);
  assert.equal(resolveCatalogItem(root, { itemId: "PlantFiber" }).stackSize, undefined);
});

// Seeded-value provenance, externally re-verified 2026-08-20 against
// dune.gaming.tools's own item data feed (cdn-hosted.gaming.tools/dune/data,
// the maxStackSize field, not just the rendered page) after an operator
// challenge: MelangeSpice 500 and both lubricants 100 were already correct.
// Oil and SpicedFuelCell were WRONG at 499 -- GENERATOR_TYPES' refill
// "stackSize" is a refill-policy value (possibly a deliberate margin below
// the true cap), not the engine's real per-item limit; the external source
// confirms the true limit for both is 500, matching addonSeedJob.js's
// pre-existing value (see issue #432, which tracked this exact
// contradiction before it was externally resolved).
test("real catalog carries the verified stack sizes for the seeded items", () => {
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "MelangeSpice"), 500);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "Oil"), 500);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "SpicedFuelCell"), 500);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "WindTurbineLubricant1"), 100);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "WindTurbineLubricant2"), 100);
});

// T2MuaddibComponent ("Muad'Dib Corpse" -- Muad'Dib is Fremen for kangaroo
// mouse) was 1 while the item could not be checked against the external source
// (issue #441). The game's own item table (DT_BaseItems,
// StackAndDurability.MaxStackSize) says 500, so the catalog follows the game.
test("real catalog carries the game's stack size for T2MuaddibComponent", () => {
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "T2MuaddibComponent"), 500);
});

// Bulk curation (2026-08-20, issue #431): all 91 remaining externally
// resolvable raw_resource/refined_resource/component items, seeded from
// dune.gaming.tools's maxStackSize field the same way the original five
// were. One spot-check per outlier bucket the correlation analysis found
// (base-inventory.md's curation note), plus one ordinary 500-default item
// per group -- not all 91, to keep this test a drift sentinel rather than a
// second copy of the data file.
test("bulk-curated catalog carries the verified stack size for a representative item per bucket", () => {
  // 500 default, one per group
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "AzuriteOre"), 500); // raw_resource
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "SteelBar"), 500); // refined_resource
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "FremenComponent1"), 500); // component
  // Outliers
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "Mouse_Corpse"), 1);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "Corpse"), 1);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "FuelCanister"), 1);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "WindTrapFilter1"), 5);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "FlourSand"), 1000);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "SpiceResidue"), 1000);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "SpiceSand"), 2500);
});

test("1.6.0.1 catalog metadata keeps referenced items and the curated grant ids", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const rows = new Map(items.map((item) => [item.id, item]));
  const augment = rows.get("T6_Augment_Acuracy1");
  assert.equal(augment.volume, 0.5);
  assert.equal(augment.stackSize, 1);
  assert.equal(rows.get("PCContractLuvennesBody").name, "Luvenne's body");
  assert.ok(rows.has("B1C6_Unique_LMG1"), "the augment compatibility table still references this weapon");
  assert.ok(rows.has("SandbikeScanner_Unique_LongRange_02_Schematic"), "the Market Bot still references this schematic");
  assert.equal(rows.get("MTX_Neut_DesertMechanicSet02_Patent").grantId, "MTX_Neut_DesertMechanicSet_02_Patent");
  assert.equal(rows.has("Insulated_Combat_Choam_Heavy06_Schematic"), false, "unfinished items stay out of the catalog");
});

// Coverage sentinel: every raw_resource/refined_resource/component item
// must carry a curated stackSize. Catches a future catalog edit silently
// dropping a curated value, or a new item added to these groups without
// stackSize curation being remembered. (The two items that 404ed against
// the external source, T4ShieldWallComponent and
// ExperimentalWindTurbineComponent, were resolved from the game's own item
// tables -- see the next test -- so no exception remains.)
test("every fillable-group item has a curated stackSize", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const missing = items
    .filter((item) => ["raw_resource", "refined_resource", "component"].includes(item.group))
    .filter((item) => !(Number.isInteger(item.stackSize) && item.stackSize > 0))
    .map((item) => item.id);
  assert.deepEqual(missing, []);
});

// Stackable items without a curated stackSize: a give or fill of one of them
// used to insert a single row holding the whole quantity, past what the game
// allows. The limits are the game's own, the largest stack in its item tables
// (DT_BaseItems_*, StackAndDurability.MaxStackSize). Of the 134 values the
// catalog already carried, 133 equal the table; the one difference is
// T2MuaddibComponent (see above). Spot-check one item per distinct limit.
test("stackable items that had no stackSize carry the game's own limit", () => {
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "SolarisCoin"), 50000);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "EventRaiderToken"), 50000);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "AtreidesReputation"), 10000);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "HeavyAmmo"), 1000);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "Ammo"), 1000);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "Dew"), 1000);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "WeldingMaterial"), 500);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "T4ShieldWallComponent"), 500);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "RocketAmmo"), 250);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "SpiceAddictionConsumable_01"), 200);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "HealthPack_Channeled"), 20);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "MissionariaProtectivaDoc3"), 10);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "LandsraadMiningLaser"), 6);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "SaphoJuice"), 5);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "JourneyElaccaShipment"), 3);
  // game 1.6.0 items, and three healkits the first pass missed
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "Polarcap_ColdProtection_Consumable_T2"), 20);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "HealthPack_Channeled_2"), 20);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "HealthPack_Channeled_3"), 20);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "HealthPack_Channeled_4"), 20);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "Halloween_Consumable"), 20);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "HalloweenCoin"), 50000);
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "SurveyProbe_1"), 10);
  // matches the game's table (500), see the dedicated test above
  assert.equal(resolveItemStackSize(REAL_REPO_ROOT, "T2MuaddibComponent"), 500);
});

// Volume placeholder correction (issue #440, 2026-08-20): every
// refined_resource/component item's `volume` was stuck at exactly 1.0, a
// value that was never actually measured (raw_resource items, individually
// measured from the start, all independently agreed with the same external
// source used here -- 19/19 exact matches including fractional values like
// 0.08 and 0.4, which is the corroboration that made trusting this source
// for volume, not just stackSize, reasonable). Spot-check one item per
// distinct corrected value.
test("real catalog carries corrected volumes for previously-placeholder refined/component items", () => {
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "SteelBar"), 0.5);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "CopperBar"), 0.25);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "IronBar"), 0.4);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "AluminiumBar"), 0.7);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "DuraluminumRod"), 0.9);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "T6RefinedResourceB"), 0.6);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "FremenComponent1"), 0.1);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "SpicedFuelCell"), 0.2);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "Plastone"), 0.2);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "FuelCanister"), 2);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "FuelCanister_Medium"), 3.3333333);
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "FuelCanister_Large"), 5);
  // T6RefinedResourceA (Plastanium Ingot) is the one item genuinely at 1.0
  // -- confirmed correct, not a placeholder (see #430's original spot check).
  assert.equal(resolveItemVolume(REAL_REPO_ROOT, "T6RefinedResourceA"), 1.0);
});

// The three components that never got external volume data (they 404'd against
// the external source, see #441) still carried the 1.0 placeholder. The game's
// own item table (StaticData.ItemSize) gives all three 0.1, like the other
// components. Pinned so reverting the data change fails here, not in game.
test("the three components that kept the 1.0 placeholder carry the game's 0.1 volume", () => {
  for (const id of ["T2MuaddibComponent", "T4ShieldWallComponent", "ExperimentalWindTurbineComponent"]) {
    assert.equal(resolveItemVolume(REAL_REPO_ROOT, id), 0.1, id);
    assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId: id }).volume, 0.1, id);
    assert.equal(resolveContainerCatalogItem(REAL_REPO_ROOT, { itemId: id }).volume, 0.1, id);
  }
});

// Coverage sentinel: no raw_resource/refined_resource/component item may
// carry the old 1.0 placeholder except the one confirmed-genuine exception.
// Catches a future catalog edit reintroducing the never-measured default.
test("no fillable-group item still carries the 1.0 volume placeholder, except the confirmed-genuine one", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  // T6RefinedResourceA is genuinely 1.0 (confirmed, not a placeholder).
  const excluded = new Set(["T6RefinedResourceA"]);
  const stillPlaceholder = items
    .filter((item) => ["raw_resource", "refined_resource", "component"].includes(item.group))
    .filter((item) => !excluded.has(item.id))
    .filter((item) => Number(item.volume) === 1.0)
    .map((item) => item.id);
  assert.deepEqual(stillPlaceholder, []);
});

// Every catalog row whose name the matcher calls unfinished. Pinned as a list so
// a change to the matcher shows exactly which rows moved. Emote_SillySalute
// (name "XX_Silly Salute") is left out: the game retired it and it leaves the
// catalog separately.
const UNFINISHED_NAME_IDS = [
  "MTX_Atreides_MovieGlowglobe_Patent", "MTX_Atre_BreakfastRoomSet_Patent", "Combat_Heavy_B1C4_Unique_Top1",
  "Combat_Light_B1C4_Unique_Top1", "Combat_Light_B1C4_Unique_Helmet1", "ContractItem",
  "ContractRewardItem", "ContractSeronVarlinGinazWrit", "JourneyElaccaShipmentInfoMap",
  "LandsraadPoisonResearchData4", "LandsraadDarknessMedicalEquipment2",
  "LandsraadEnvironmentalControlStimBlueprint", "LandsraadTriangulator", "Polarcap_Legendary_Light",
  "SmugglersReputation", "HoltzmanShieldActiveDrainNPC", "QualityLevelTest_Schematic",
  "Contract_LandsraadPowerGenerator_Schematic", "T6SchematicFragmentQL2_Schematic", "T6SchematicFragmentQL3_Schematic",
  "T6SchematicFragmentQL4_Schematic", "T6SchematicFragmentQL5_Schematic", "Contract_LandsraadPhaseDancersSolidoDissembler_Schematic",
  "BoostAbility", "BoostOneShotAbility", "MOrnithopterLasgunAbility",
  "MOrnithopterRocketsAbility", "OrnithopterDashAbility", "OrnithopterHarnessAbility",
  "OrnithopterLasgunAbility", "OrnithopterRocketsAbility", "OrnithopterScannerDirectionalAbility",
  "OrnithopterScannerOmniAbility", "OrnithopterTransportBoostAbility", "OrnithopterVultureAbility",
  "SandbikeScannerDirectionalAbility", "SeekerDashAbility", "ThrusterAbility",
  "VehicleHarvestingAbility", "Rifle_Long_T3_NPC", "HarkAr1",
  "AtreSmg1", "ChoamFlameThrower_T4", "Rifle_Long_T4_Explosive_NPC",
  "Hark_AR_T4_Poison", "HandHeldTorch_Story_TheBloodline_NPC", "RocketLauncher_1",
  "Sandflies_Flamethrower_NPC", "Fireballer_NPC", "AtreLMGRadiationNPC",
  "Scattergun_Prototype_RadiationNPC", "UniqueAr_Burst_RadiationNPC", "HarkHeavyPistolNPC",
  "SmugDmrParaNPC", "ScattergunEliteNPC", "SmugShotEliteNPC",
  "HarkArEliteNPC", "B1C4_NPCweapon_Cryo_Karpov", "B1C4_NPCweapon_Cryo_Spitdart",
  "B1C4_NPCweapon_Cryo_MaulaPistol", "B1C4_NPCweapon_Cryo_HeavyPistol", "B1C4_NPCweapon_Cryo_SMG",
  "B1C4_NPCweapon_Cryo_LMG", "B1C4_NPCweapon_Cryo_Shotgun", "B1C4_NPCweapon_Cryo_Scattergun",
  "ContractRamiAtonementDetonator", "ContractRamiAtonementExplosives", "ContractRamiAtonementWSComms",
  "B1C6_Unique_Kindjal1_Schematic", "B1C6_Unique_LMG1_Schematic", "B1C6_Unique_Sword1_Schematic",
  "B1C6_Unique_Kindjal1", "B1C6_Unique_LMG1", "B1C6_Unique_Sword1"
];

test("hasPlaceholderName tells unfinished names from real ones, on a fixed list", () => {
  const unfinished = [
    ["Combat_Heavy_B1C4_Unique_Top1", "XX_Cut"],
    ["LandsraadEnvironmentalControlStimBlueprint", "PH_Stim Blueprint"],
    ["QualityLevelTest_Schematic", "NA_Quality Test Schematic"],
    ["Contract_X", "CONTRACT_CONTRACTRAMIATONEMENTDETONATOR_NAME"],
    ["MTX_Atre_BreakfastRoomSet_Patent", "EMPTY_TEXT"],
    ["HarkAr1", "NOTUSED_BR"],
    ["AtreSmg1", "NOTUSED_SMG"],
    ["X_Set", "BUILDING_SET_FOO"],
    ["RocketLauncher_1", "RocketLauncher_1"],
    ["Contract_LandsraadPowerGenerator_Schematic", "Contract_LandsraadPowerGenerator_Schematic"],
    ["MTX_Atreides_MovieGlowglobe_Patent", "MTX_Atreides_MovieGlowglobe_Patent"],
    ["LandsraadPoisonResearchData4", "LandsraadPoisonResearchData4"],
    ["SmugDmrParaNPC", "SmugDmrParaNPC"]
  ];
  for (const [id, name] of unfinished) assert.equal(hasPlaceholderName({ id, name }), true, name);
  const real = [
    ["Dew", "Dew"],
    ["Literjon", "Literjon"],
    ["Stilltent", "Stilltent"],
    ["Thumper", "Thumper"],
    ["Kindjal", "Kindjal"],
    ["Plastone", "Plastone"],
    ["ExplorationSuit_Choam_06_Boots", "Insulated Stillsuit Boots"],
    ["Phase_Blade", "Phase Blade"],
    ["Napalm_Pack", "Napalm Pack"],
    // a name that merely looks like an id is only unfinished when it IS the row's id
    ["Other_Id", "RocketLauncher_1"],
    ["Plant_Fiber", "Plant Fiber"]
  ];
  for (const [id, name] of real) assert.equal(hasPlaceholderName({ id, name }), false, name);
  assert.equal(hasPlaceholderName({}), false);
  assert.equal(hasPlaceholderName({ id: "X", name: "" }), false);
});

test("the real catalog flags exactly the pinned rows, and lists them after the named items", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const flagged = items.filter(hasPlaceholderName).map((item) => item.id).filter((id) => id !== "Emote_SillySalute");
  assert.deepEqual(flagged, UNFINISHED_NAME_IDS);

  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId: "LandsraadEnvironmentalControlStimBlueprint" }).placeholderName, true);
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId: "RocketLauncher_1" }).placeholderName, true);
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId: "Dew" }).placeholderName, undefined);
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId: "Literjon" }).placeholderName, undefined);

  const rows = listCatalogItems(REAL_REPO_ROOT, { limit: 10000 });
  const firstFlagged = rows.findIndex((row) => row.placeholderName);
  assert.ok(firstFlagged > 0);
  assert.ok(rows.slice(firstFlagged).every((row) => row.placeholderName), "a named item is listed after a placeholder one");
  // Building-set patents have their own browser and are not in this list.
  const listedFlagged = rows.filter((row) => row.placeholderName).map((row) => row.itemId).filter((id) => id !== "Emote_SillySalute");
  const buildingPatents = new Set(items.filter((item) => item.category === "buildings" && item.source === "BuildingSets").map((item) => item.id));
  assert.deepEqual(listedFlagged, UNFINISHED_NAME_IDS.filter((id) => !buildingPatents.has(id)));
});

test("building sets with an unfinished name are filed under Experimental by the same rule", () => {
  const root = fixtureRepo();
  const file = join(root, "runtime/data/admin-items.json");
  const rows = JSON.parse(readFileSync(file, "utf8"));
  for (const [id, name] of [["Fixture_Empty_Patent", "EMPTY_TEXT"], ["Fixture_Unused_Patent", "NOTUSED_SET"], ["Fixture_Cut_Patent", "XX_Cut Set"], ["Fixture_Key_Patent", "BUILDING_SET_FOO_NAME"], ["Fixture_Named_Patent", "Garden Set"]]) {
    rows.push({ id, name, category: "buildings", source: "BuildingSets" });
  }
  writeFileSync(file, JSON.stringify(rows));
  const byId = new Map(listBuildingUnlockItems(root).map((row) => [row.itemId, row]));
  for (const id of ["Fixture_Empty_Patent", "Fixture_Unused_Patent", "Fixture_Cut_Patent", "Fixture_Key_Patent"]) {
    assert.equal(byId.get(id).experimental, true, id);
    assert.equal(byId.get(id).group, "Experimental", id);
  }
  assert.equal(byId.get("Fixture_Named_Patent").experimental, false);
});

// Game 1.6.0 retired these two: EventChoamCargo is disabled in the item table
// and Emote_SillySalute is deprecated.
test("items the game has retired are not in the catalog", () => {
  const ids = new Set(JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8")).map((item) => item.id));
  assert.equal(ids.has("EventChoamCargo"), false);
  assert.equal(ids.has("Emote_SillySalute"), false);
});

// Name lookup rule, shared by the console API and "dune admin grant-item"
// (runtime/scripts/admin-tools.sh): rows with one id are one item, then the row
// whose id is the text typed, then the only row that is not a schematic,
// otherwise the name is ambiguous.
test("name lookup prefers the row whose id is the text typed, then the only non-schematic row", () => {
  const root = fixtureRepo();
  const file = join(root, "runtime/data/admin-items.json");
  const rows = JSON.parse(readFileSync(file, "utf8"));
  rows.push({ id: "Spice", name: "Spice", category: "resources", source: "Resources" });
  rows.push({ id: "SpiceBlend", name: "Spice", category: "resources", source: "Resources" });
  rows.push({ id: "SpiceDust", name: "Spice", category: "resources", source: "Resources" });
  rows.push({ id: "SpiceDust_Schematic", name: "Spice Dust", category: "schematics", source: "Schematics" });
  rows.push({ id: "SpiceDust_Copy", name: "Spice Dust", category: "resources", source: "Resources" });
  rows.push({ id: "SpiceDust_Other", name: "Spice Dust", category: "resources", source: "Resources" });
  rows.push({ id: "PlantFiber_Schematic", name: "Plant Fiber", category: "schematics", source: "Schematics" });
  // The same id listed under two categories is one item, not a clash.
  rows.push({ id: "Twice", name: "Listed Twice", category: "placeables", source: "Items" });
  rows.push({ id: "Twice", name: "Listed Twice", category: "weapons", source: "Items" });
  writeFileSync(file, JSON.stringify(rows));
  assert.equal(resolveCatalogItem(root, { itemName: "Spice" }).itemId, "Spice");
  assert.throws(() => resolveCatalogItem(root, { itemName: "spice" }), /Ambiguous item name: spice.*Spice, SpiceBlend, SpiceDust/);
  // Only one non-schematic row: it wins over its schematic.
  assert.equal(resolveCatalogItem(root, { itemName: "Plant Fiber" }).itemId, "PlantFiber");
  // Two non-schematic rows plus a schematic: still ambiguous.
  assert.throws(() => resolveCatalogItem(root, { itemName: "Spice Dust" }), /Ambiguous item name/);
  assert.equal(resolveCatalogItem(root, { itemName: "Listed Twice" }).itemId, "Twice");
  // Grants by id are never affected.
  assert.equal(resolveCatalogItem(root, { itemId: "PlantFiber_Schematic" }).itemId, "PlantFiber_Schematic");
});

test("name lookup on the real catalog: item beats schematic, one id is one item, two items stay ambiguous", () => {
  const byName = (itemName) => resolveCatalogItem(REAL_REPO_ROOT, { itemName }).itemId;
  // An item and its schematic share a name: the item wins.
  assert.equal(byName("Precision Barrel Adjuster"), "T6_Augment_Acuracy1");
  assert.equal(byName("Energy Resistant Weave"), "T6_Augment_Armor10");
  // One id listed under two categories, with and without a schematic.
  assert.equal(byName("Respawn Beacon"), "RespawnBeacon");
  assert.equal(byName("Thumper"), "Thumper");
  assert.equal(byName("Clapper Mk4"), "UniqueThumper");
  // Two different items carry the name: the caller picks by id, and the error lists them.
  assert.throws(() => byName("Helm Spires"), /Ambiguous item name: Helm Spires.*MTX_B1C3_RoofToppers_01_Placeables_Patent, MTX_Roof_Spire_Pack_1_Patent/);
  assert.throws(() => byName("Atreides Flagpole"), /Ambiguous item name: Atreides Flagpole.*MTX_Atre_Flagpole_Patent, MTX_Leto_Flag_w\._Flagpole_Patent/);
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId: "MTX_Roof_Spire_Pack_1_Patent" }).itemId, "MTX_Roof_Spire_Pack_1_Patent");
  // Names are not aliased: a text that is neither a name nor an id finds nothing.
  assert.throws(() => byName("No Such Item Name"), /No item found/);
});

test("the command line resolver (admin-tools.sh) and the console agree on every name that more than one row carries", (t) => {
  const python = spawnSync("python3", ["-c", "import sys; print(sys.version_info[0])"], { encoding: "utf8" });
  if (python.status !== 0) {
    t.skip("python3 is not available");
    return;
  }
  const script = readFileSync(join(REAL_REPO_ROOT, "runtime/scripts/admin-tools.sh"), "utf8");
  const start = script.indexOf("resolve_item() {");
  const open = script.indexOf("<<'PY'\n", start);
  const close = script.indexOf("\nPY\n", open);
  assert.ok(start > 0 && open > start && close > open, "could not find the resolve_item python block");
  const source = script.slice(open + "<<'PY'\n".length, close + 1);

  const itemsFile = join(REAL_REPO_ROOT, "runtime/data/admin-items.json");
  const items = JSON.parse(readFileSync(itemsFile, "utf8"));
  // Every name that more than one row carries (the only names a tie-break can affect),
  // plus every 40th single-row name and two names that are not names.
  const rowsByName = new Map();
  for (const item of items) rowsByName.set(item.name.toLowerCase(), [...(rowsByName.get(item.name.toLowerCase()) || []), item]);
  const typed = [];
  let single = 0;
  for (const rows of rowsByName.values()) {
    if (rows.length > 1 || single++ % 40 === 0) typed.push(rows[0].name);
  }
  typed.push("No Such Item Name", "T6_Augment_Acuracy1");
  // Every name with an apostrophe, typed again with the other kind of apostrophe
  // (the game writes U+2019, a keyboard types a straight one). Both resolvers must
  // find the same row for both spellings.
  const flipped = new Map();
  for (const item of items) {
    const swapped = item.name.includes("’") ? item.name.replaceAll("’", "'") : item.name.includes("'") ? item.name.replaceAll("'", "’") : "";
    if (swapped && swapped !== item.name && !rowsByName.has(swapped.toLowerCase())) flipped.set(swapped, item.name);
  }
  assert.ok(flipped.size >= 150, `expected the catalog to carry many names with an apostrophe, found ${flipped.size}`);
  typed.push(...flipped.keys(), ...flipped.values());

  const dir = mkdtempSync(join(tmpdir(), "resolve-item-"));
  writeFileSync(join(dir, "resolve_item.py"), source);
  writeFileSync(join(dir, "names.json"), JSON.stringify(typed));
  writeFileSync(join(dir, "harness.py"), [
    "import contextlib, io, json, sys",
    "sys.stdout.reconfigure(encoding='utf-8')",
    "script, items, names_file = sys.argv[1:4]",
    "code_text = open(script, encoding='utf-8').read()",
    "result = {}",
    "for name in json.load(open(names_file, encoding='utf-8')):",
    "    sys.argv = ['-', items, 'name', name]",
    "    out, err, status = io.StringIO(), io.StringIO(), 0",
    "    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):",
    "        try:",
    "            exec(compile(code_text, 'resolve_item', 'exec'), {'__name__': '__main__'})",
    "        except SystemExit as stop:",
    "            status = stop.code or 0",
    "    result[name] = {'status': status, 'out': out.getvalue(), 'err': err.getvalue()}",
    "print(json.dumps(result))"
  ].join("\n"));
  const run = spawnSync("python3", ["-I", join(dir, "harness.py"), join(dir, "resolve_item.py"), itemsFile, join(dir, "names.json")], {
    encoding: "utf8", maxBuffer: 256 * 1024 * 1024, env: { ...process.env, PYTHONUTF8: "1" }
  });
  assert.equal(run.status, 0, run.stderr);
  const cli = JSON.parse(run.stdout);

  let ambiguous = 0;
  const apiResult = new Map();
  const shellResult = new Map();
  for (const name of typed) {
    let api;
    try {
      api = resolveCatalogItem(REAL_REPO_ROOT, { itemName: name }).itemId;
    } catch (error) {
      api = /Ambiguous item name/.test(error.message) ? "AMBIGUOUS" : "NOT_FOUND";
    }
    apiResult.set(name, api);
    const row = cli[name];
    let shell;
    if (row.status === 0) shell = JSON.parse(row.out).id;
    else if (row.status === 2) shell = "AMBIGUOUS";
    else shell = "NOT_FOUND";
    if (api === "AMBIGUOUS") {
      ambiguous += 1;
      // The command line lists the candidate ids, as the console error does.
      assert.match(row.err, /id: /, name);
    }
    shellResult.set(name, shell);
    assert.equal(shell, api, `"${name}": command line says ${shell}, console says ${api}`);
  }
  assert.ok(ambiguous >= 2, "expected the names carried by two different items to stay ambiguous");
  // The other apostrophe finds exactly what the catalog's own spelling finds, in both resolvers.
  for (const [swapped, original] of flipped) {
    assert.notEqual(apiResult.get(original), "NOT_FOUND", original);
    assert.equal(apiResult.get(swapped), apiResult.get(original), `console: "${swapped}" vs "${original}"`);
    assert.equal(shellResult.get(swapped), shellResult.get(original), `command line: "${swapped}" vs "${original}"`);
  }
});

// The 1.6.0 release build renamed these catalog rows (public-test name on the
// left of the commit, release name below). Pinned so that a catalog rebase or
// regeneration cannot quietly bring the old names back.
const RELEASE_NAMES = new Map([
  ["Emote_Crouch", "Stilgar Crouch"],
  ["T6_Augment_Lmg1", "Vulcan GAU-92 Expander"],
  ["T6_Augment_Lmg4", "Vulcan GAU-92 Focuser"],
  ["T6_Augment_Lmg5", "Vulcan GAU-92 Disruptive Coating"],
  ["T6_Augment_Lmg6", "Vulcan GAU-92 Sprayer"],
  ["T6_Augment_Ch5_LMG1", "Vulcan GAU-92 Accelerator"],
  ["T6_Augment_Ch5_Spitdart1", "JABAL Spitdart Focuser"],
  ["MTX_Neut_JailSet_Patent", "Jail Building Kit"],
  ["MTX_Choam_TwitchReward_Stairs_Corner_Inverted_Patent", "Observer Stairs Inwards Corner"],
  ["MTX_Choam_TwitchReward_Hatch_Door_Patent", "Observer Hatch"],
  ["MTX_Choam_TwitchReward_Railing_01_Patent", "Observer Railing"],
  ["MTX_Choam_TwitchReward_Window_Round_Patent", "Observer Rounded Window"],
  ["MTX_Choam_TwitchReward_Railing_Corner_Round_Patent", "Observer Rounded Railing"],
  ["MTX_Choam_TwitchReward_Roof_Corner_Inverted_Patent", "Observer Angled Roof Inwards Corner"],
  ["MTX_Choam_TwitchReward_Roof_Corner_Round_Patent", "Observer Rounded Tall Roof Corner"],
  ["MTX_Choam_TwitchReward_Roof_Half_Patent", "Observer Angled Roof"],
  ["MTX_Atre_Flagship_Relief_Placeable_Patent", "Atreides Flagship Wall Relief"],
  ["ExplorationSuit_Choam_06_Boots", "Insulated Stillsuit Boots"],
  ["ExplorationSuit_Choam_06_Gloves", "Insulated Stillsuit Gloves"],
  ["ExplorationSuit_Choam_06_Mask", "Insulated Stillsuit Mask"],
  ["ExplorationSuit_Choam_06_Top", "Insulated Stillsuit Garment"],
  ["ExplorationSuit_Choam_06_Unique_Boots", "Hannivar\u2019s Insulated Stillsuit Boots"],
  ["ExplorationSuit_Choam_06_Unique_Gloves", "Hannivar\u2019s Insulated Stillsuit Gloves"],
  ["ExplorationSuit_Choam_06_Unique_Mask", "Hannivar\u2019s Insulated Stillsuit Mask"],
  ["ExplorationSuit_Choam_06_Unique_Top", "Hannivar\u2019s Insulated Stillsuit Garment"],
  ["MTX_G-suit_Ornithopter_Swatch", "'Thopter Pilot Swatch"],
  ["MTX_Atre_CaladanTrenchcoat_SetVariant_Top", "Caladan Stormcoat"],
  ["MTX_Atre_CaladanTrenchcoat_SetVariant_Gloves", "Caladan Storm Gloves"],
  ["MTX_Thorvald_LMG_Variant", "Thorvald Vulcan GAU-92"],
  ["MTX_Richese_MaulaPistol_Variant", "Richese Elite"],
  ["MTX_WaterFat_Ornithopter_01_Swatch", "Resplendent Seraph Ornithopter Swatch"],
  ["MTX_Kirab_LMG_Variant", "Kirab Vulcan GAU-92 Variant"],
  ["MTX_Sard_Scout_SetVariant", "Sardaukar Velites Corslet"],
  ["B1C3_GSuit", "'Thopter Pilot Set"],
  ["ThePit_Cosmetic_Armor_Light", "Castra's Armor"],
  ["Emote_SlaveWarning", "Breaking Shackles"],
  ["UniqueThumper_02", "Wormsong Echo"],
  ["UniqueThumper_03", "Song of Shai-Hulud"],
  ["T6DiamodineBladeParts", "Diamondine blade parts"],
  ["T6_Augment_Lmg1_Schematic", "Vulcan GAU-92 Expander"],
  ["T6_Augment_Lmg4_Schematic", "Vulcan GAU-92 Focuser"],
  ["T6_Augment_Lmg5_Schematic", "Vulcan GAU-92 Disruptive Coating"],
  ["T6_Augment_Lmg6_Schematic", "Vulcan GAU-92 Sprayer"],
  ["T6_Augment_Ch5_LMG1_Schematic", "Vulcan GAU-92 Accelerator"],
  ["T6_Augment_Ch5_Spitdart1_Schematic", "JABAL Spitdart Focuser"],
  ["BuggyGenerator_7", "Chromium Buggy PSU"],
  ["MTX_Fremen_FedaykinArmor_SetVariant", "Aegis of an Unwalked Path"],
  ["MTX_Atre_CaladanTrenchcoat_SetVariant", "Caladan Stormcoat Ensemble"],
  ["Halloween2026_PlagueDoctorMask_Hood", "Contagion Cowl"],
  ["Halloween2026_PlagueDoctorMask_NoHood", "Contagion Visor"],
  ["Swatch_Halloween2026", "Hot Zone"]
]);

test("the catalog carries the release names for the renamed items", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  assert.equal(RELEASE_NAMES.size, 51);
  for (const [id, name] of RELEASE_NAMES) {
    const rows = items.filter((item) => item.id === id);
    assert.ok(rows.length >= 1, `${id} is missing from the catalog`);
    // A few ids are listed under two categories; every row must agree.
    for (const row of rows) assert.equal(row.name, name, `${id} (${row.category})`);
  }
});

test("bundled augment and market data show the release names of the renamed items", () => {
  const augments = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/augment-compatibility.json"), "utf8")).augments;
  let augmentRows = 0;
  for (const [id, entry] of Object.entries(augments)) {
    if (!RELEASE_NAMES.has(id)) continue;
    augmentRows += 1;
    assert.equal(entry.name, RELEASE_NAMES.get(id), `augment-compatibility ${id}`);
  }
  assert.equal(augmentRows, 6);
  const plan = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/market-seed-plan.json"), "utf8"));
  let planRows = 0;
  for (const row of plan.rows) {
    if (!RELEASE_NAMES.has(row.template_id)) continue;
    planRows += 1;
    assert.equal(row.display_name, RELEASE_NAMES.get(row.template_id), `market-seed-plan ${row.template_id}`);
  }
  assert.ok(planRows >= 70, `expected the seed plan to list the renamed items, found ${planRows} rows`);
});

// Public-test names that no catalog row carries any more. Typing one of these in a
// name lookup finds nothing: old names are not aliased.
const OLD_NAMES_GONE = [
  "Fremen Crouch",
  "JABAL Spitdart Ranger", "Jail Building Set", "Observer Stairs Corner Inverted",
  "Observer Hatch Door", "Observer Railing 1", "Observer Round Wall Window",
  "Observer Railing Round Corner", "Observer inverted Roof Corner", "Observer Round Roof Corner",
  "Observer Roof Half", "Atreides Flagship Wall Art", "Cold Survival Exploration Suit, Boots",
  "Cold Survival Exploration Suit, Gloves", "Cold Survival Exploration Suit, Mask", "Cold Survival Exploration Suit, Top",
  "Cold Survival Exploration Suit, Boots (Unique)", "Cold Survival Exploration Suit, Gloves (Unique)", "Cold Survival Exploration Suit, Mask (Unique)",
  "Cold Survival Exploration Suit, Top (Unique)", "Thopter Pilot Swatch", "Caladan Trenchcoat",
  "Caladan Trenchcoat GLoves", "Thorvald LMG", "Richese Maula Pistol",
  "Water Fat Scout Ornithopter Swatch", "Kirab LMG Variant", "Sardaukar Velites Armor",
  "Thopter Pilot Set", "Paragon of the Polar Sink Armor Set", "Slave Warning",
  "Diamodine blade parts", "Buggy PSU Mk7", "Aegis of an Unwalked Path Armor",
  "Plague Doctor Mask (Hood)", "Plague Doctor Mask (No Hood)", "Halloween 2026 Swatch"
];

test("the old public-test names are no longer the name of any catalog row", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const names = new Set(items.map((item) => item.name.toLowerCase()));
  assert.equal(OLD_NAMES_GONE.length, 37);
  for (const oldName of OLD_NAMES_GONE) assert.equal(names.has(oldName.toLowerCase()), false, oldName);
  for (const oldName of OLD_NAMES_GONE) assert.throws(() => resolveCatalogItem(REAL_REPO_ROOT, { itemName: oldName }), /No item found/, oldName);
});

test("names whose owner changed with the renames, and the two names that now belong to two items", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const idsNamed = (name) => [...new Set(items.filter((item) => item.name.toLowerCase() === name.toLowerCase()).map((item) => item.id))];
  // "Caladan Stormcoat" was the whole set; the set is now "... Ensemble" and the old name is the Top piece.
  assert.deepEqual(idsNamed("Caladan Stormcoat"), ["MTX_Atre_CaladanTrenchcoat_SetVariant_Top"]);
  assert.deepEqual(idsNamed("Caladan Stormcoat Ensemble"), ["MTX_Atre_CaladanTrenchcoat_SetVariant"]);
  // The schematics keep "Clapper Mk2/Mk3"; the placeables are now "Wormsong Echo" and "Song of Shai-Hulud".
  assert.deepEqual(idsNamed("Clapper Mk2"), ["UniqueThumper_02_Schematic"]);
  assert.deepEqual(idsNamed("Clapper Mk3"), ["UniqueThumper_03_Schematic"]);
  assert.deepEqual(idsNamed("Wormsong Echo"), ["UniqueThumper_02"]);
  assert.deepEqual(idsNamed("Song of Shai-Hulud"), ["UniqueThumper_03"]);
  // Two different items now carry these names; a name lookup cannot choose between them.
  assert.deepEqual(idsNamed("Castra's Armor").sort(), ["Polarcap_Legendary_Heavy", "ThePit_Cosmetic_Armor_Light"]);
  assert.deepEqual(idsNamed("Jail Building Kit").sort(), ["MTX_Jail_Building_Set_Patent", "MTX_Neut_JailSet_Patent"]);
});

test("the Insulated Carrier Ornithopter Mk6 hull is named Main Hull, as in game build 1.6.0.1", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const nameOf = (id) => items.find((item) => item.id === id)?.name;
  assert.equal(nameOf("OrnithopterTransportHullFront_Insulated_6"), "Insulated Carrier Ornithopter Main Hull Mk6");
  assert.equal(nameOf("OrnithopterTransportHullFront_Insulated_6_Schematic"), "Insulated Carrier Ornithopter Main Hull Mk6 Schematic");
  for (const file of ["runtime/data/admin-items.json", "runtime/data/market-seed-plan.json"]) {
    assert.equal(readFileSync(join(REAL_REPO_ROOT, file), "utf8").includes("Insulated Carrier Ornithopter Side Hull"), false, file);
  }
});

test("name lookup ignores which apostrophe is typed", () => {
  // The catalog spells these with U+2019; a keyboard types a straight apostrophe.
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: "Smuggler's Stillsuit Boots" }).itemId, "MTX_Stillsuit_Smuggler_Boots");
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: "Smuggler’s Stillsuit Boots" }).itemId, "MTX_Stillsuit_Smuggler_Boots");
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: "Hannivar's Insulated Stillsuit Mask" }).itemId, "ExplorationSuit_Choam_06_Unique_Mask");
  // And the other way round: this name is stored with a straight apostrophe.
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: "’Thopter Pilot Swatch" }).itemId, "MTX_G-suit_Ornithopter_Swatch");
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: "‘Thopter Pilot Swatch" }).itemId, "MTX_G-suit_Ornithopter_Swatch");
  // Two items carry this name, so it stays ambiguous whichever apostrophe is typed.
  assert.throws(() => resolveCatalogItem(REAL_REPO_ROOT, { itemName: "Castra’s Armor" }), /Ambiguous item name: Castra’s Armor/);
  // Case is still ignored, and the apostrophe change does not make other names match.
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemName: "SMUGGLER'S STILLSUIT BOOTS" }).itemId, "MTX_Stillsuit_Smuggler_Boots");
  assert.throws(() => resolveCatalogItem(REAL_REPO_ROOT, { itemName: "Smugglers Stillsuit Boots" }), /No item found/);
  assert.equal(foldItemName("A‘B’C‛DʼE′F"), "a'b'c'd'e'f");
});

test("item-renames.json lists every renamed name that stopped resolving, and matches the catalog", () => {
  const items = JSON.parse(readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const renames = listItemRenames(REAL_REPO_ROOT);
  assert.equal(renames.length, 41);
  const names = new Map();
  for (const item of items) if (!names.has(item.id)) names.set(item.id, item.name);
  for (const row of renames) {
    assert.equal(names.get(row.id), row.newName, `${row.id}: the list must carry the name the catalog has now`);
    assert.equal(RELEASE_NAMES.get(row.id), row.newName, `${row.id} is one of the pinned renames`);
    assert.notEqual(row.oldName.toLowerCase(), row.newName.toLowerCase());
  }
  // Every pinned rename is listed unless only its letter case changed (those names still resolve).
  const listed = new Set(renames.map((row) => row.id));
  const caseOnly = [...RELEASE_NAMES.keys()].filter((id) => !listed.has(id));
  assert.deepEqual(caseOnly.sort(), [
    "T6_Augment_Ch5_LMG1", "T6_Augment_Ch5_LMG1_Schematic", "T6_Augment_Lmg1", "T6_Augment_Lmg1_Schematic",
    "T6_Augment_Lmg4", "T6_Augment_Lmg4_Schematic", "T6_Augment_Lmg5", "T6_Augment_Lmg5_Schematic",
    "T6_Augment_Lmg6", "T6_Augment_Lmg6_Schematic"
  ]);
  // Every old name that no catalog row carries any more is explained by an entry.
  const oldNames = new Set(renames.map((row) => row.oldName.toLowerCase()));
  for (const oldName of OLD_NAMES_GONE) assert.equal(oldNames.has(oldName.toLowerCase()), true, `${oldName} has no entry in item-renames.json`);
});

test("checkCatalogItemName names the new item for a renamed name, and flags a name that moved to another item", () => {
  const renamed = checkCatalogItemName(REAL_REPO_ROOT, "Jail Building Set");
  assert.equal(renamed.ok, false);
  assert.match(renamed.error, /"Jail Building Set" was renamed by the game and no longer resolves\. It is now "Jail Building Kit" \(MTX_Neut_JailSet_Patent\)/);
  // Two ids share the old name "JABAL Spitdart Ranger" (the augment and its schematic); case is ignored.
  const twoIds = checkCatalogItemName(REAL_REPO_ROOT, "jabal spitdart ranger");
  assert.equal(twoIds.ok, false);
  assert.match(twoIds.error, /"JABAL Spitdart Focuser" \(T6_Augment_Ch5_Spitdart1\), "JABAL Spitdart Focuser" \(T6_Augment_Ch5_Spitdart1_Schematic\)/);
  // The schematic kept the name "Clapper Mk2": it still resolves, but not to the item the name used to mean.
  const moved = checkCatalogItemName(REAL_REPO_ROOT, "Clapper Mk2");
  assert.equal(moved.ok, true);
  assert.match(moved.warning, /"Clapper Mk2" was the old name of "Wormsong Echo" \(UniqueThumper_02\).*now resolves to Clapper Mk2 \(UniqueThumper_02_Schematic\)/);
  // "Caladan Stormcoat" was the whole set; it is now the Top piece.
  assert.match(checkCatalogItemName(REAL_REPO_ROOT, "Caladan Stormcoat").warning, /"Caladan Stormcoat Ensemble" \(MTX_Atre_CaladanTrenchcoat_SetVariant\).*MTX_Atre_CaladanTrenchcoat_SetVariant_Top/);
  // A current name, and a name nobody ever had.
  assert.deepEqual(checkCatalogItemName(REAL_REPO_ROOT, "Wormsong Echo"), { ok: true });
  assert.deepEqual(checkCatalogItemName(REAL_REPO_ROOT, "No Such Item Name"), { ok: false, error: "No item found for: No Such Item Name" });
  // A repository without the list still reports plain lookups.
  const bare = fixtureRepo();
  assert.deepEqual(listItemRenames(bare), []);
  assert.deepEqual(checkCatalogItemName(bare, "Plant Fiber"), { ok: true });
});

test("retired items are not offered by search or name lookup, and no bundled data file lists them", () => {
  assert.deepEqual(listCatalogItems(REAL_REPO_ROOT, { q: "EventChoamCargo" }), []);
  assert.deepEqual(listCatalogItems(REAL_REPO_ROOT, { q: "Emote_SillySalute" }), []);
  assert.throws(() => resolveCatalogItem(REAL_REPO_ROOT, { itemName: "CHOAM Cargo" }), /No item found/);
  assert.throws(() => resolveCatalogItem(REAL_REPO_ROOT, { itemName: "XX_Silly Salute" }), /No item found/);
  // Existing rows keep working: a grant by exact id still resolves, as a manual item.
  assert.equal(resolveCatalogItem(REAL_REPO_ROOT, { itemId: "EventChoamCargo" }).source, "manual");
  const dataDir = join(REAL_REPO_ROOT, "runtime/data");
  for (const file of readdirSync(dataDir)) {
    const text = readFileSync(join(dataDir, file), "utf8");
    assert.equal(/EventChoamCargo|Emote_SillySalute/.test(text), false, `${file} still lists a retired item`);
  }
});

test("Heartbeat of War stays grantable and reports the missing ability on Blood and Ice", (t) => {
  const root = fixtureRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "runtime/data/admin-items.json"), readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json")));
  const generated = join(root, "runtime/generated");
  mkdirSync(generated);
  const tags = join(generated, "image-tags.env");
  const selection = { itemId: "Emote_Chestpump" };

  assert.equal(resolveCatalogItem(root, selection).abilityRemoved, undefined, "unknown build");
  writeFileSync(tags, "DUNE_WORLD_IMAGE_TAG=2181988-0-shipping\n");
  assert.equal(resolveCatalogItem(root, selection).abilityRemoved, undefined, "pre-Blood and Ice build");
  assert.equal(listCatalogItems(root, { q: "Heartbeat of War" })[0].abilityRemoved, undefined);

  writeFileSync(tags, "DUNE_WORLD_IMAGE_TAG=2194562-0-shipping\n");
  assert.equal(hasRemovedAbility({ id: selection.itemId }, root), true);
  assert.equal(hasRemovedAbility({ id: "Emote_Wave" }, root), false);
  assert.equal(hasRemovedAbility({ id: "toString" }, root), false);
  assert.equal(hasRemovedAbility({}, root), false);
  const flagged = resolveCatalogItem(root, selection);
  assert.equal(flagged.abilityRemoved, true);
  assert.equal(flagged.name, "Heartbeat of War");
  assert.equal(resolveCatalogItem(root, { itemId: "Dew" }).abilityRemoved, undefined);

  const rows = listCatalogItems(root, { limit: 10000 });
  assert.deepEqual(rows.filter((row) => row.abilityRemoved).map((row) => row.id), ["Emote_Chestpump"]);
  assert.equal(listBuildingUnlockItems(root).some(row => row.readOnly), false);

  writeFileSync(tags, "DUNE_WORLD_IMAGE_TAG=2205802-0-shipping\n");
  assert.equal(resolveCatalogItem(root, selection).abilityRemoved, undefined);
  assert.equal(listCatalogItems(root, { q: "Heartbeat of War" })[0].abilityRemoved, undefined);
  const previews = listBuildingUnlockItems(root).filter(row => row.readOnly);
  assert.deepEqual(previews.map(row => row.itemId).sort(), ["MTX_Movie_Props_Patent", "MTX_Painting_Pack_1_Patent"]);
  for (const row of previews) {
    assert.ok(row.experimental && row.placeholderName);
    assert.equal(buildingUnlockStatusOf(row, { supported: true }), "Unknown");
    assert.equal(resolveCatalogItem(root, { itemId: row.itemId }).source, "manual");
    assert.throws(() => resolveContainerCatalogItem(root, { itemId: row.itemId }), /No item found/);
  }
});

test("Stilgar’s Gift has a native emote icon, a known zero volume and one unit per slot", () => {
  const gift = resolveContainerCatalogItem(REAL_REPO_ROOT, { itemId: "Emote_GiftOfWater" });
  assert.equal(gift.name, "Stilgar’s Gift");
  assert.equal(gift.image, "/images/items/Emote_GiftOfWater.png");
  assert.equal(gift.volume, 0);
  assert.equal(gift.stackSize, 1);
  assert.equal(gift.entitlementControlled, true);
  assert.match(checkCatalogItemName(REAL_REPO_ROOT, "Fremen Crouch").error, /Stilgar Crouch/);
});

test("a group grant skips a pending or Unlocked cosmetic, a single grant still delivers an Unlocked one", () => {
  const unlocks = new Map([["a_set_variant", ["a_helmet", "a_top"]], ["b_set_variant", ["b_helmet"]]]);
  const state = { pending: ["B_Set_Variant"], library: customizationLibrarySet(["A_HELMET", "a_Top"]), unlocks };  // mixed case, as the database holds it
  assert.equal(customizationGrantSkipStatus("A_Set_Variant", state), "Unlocked");
  assert.equal(customizationGrantSkipStatus("A_Set_Variant", state, { single: true }), null);  // unlocked only: delivered when named on its own
  assert.equal(customizationGrantSkipStatus("B_Set_Variant", state), "Pending");
  assert.equal(customizationGrantSkipStatus("B_Set_Variant", state, { single: true }), "Pending");
  assert.equal(customizationGrantSkipStatus("C_Unknown", state), null);
  assert.equal(customizationGrantSkipStatus("A_Set_Variant", { ...state, library: null }), null);  // no library: cannot tell, deliver
  assert.equal(customizationGrantSkipStatus("A_Set_Variant", { pending: [], library: customizationLibrarySet(["a_helmet"]), unlocks }), null);  // partial set
});

test("a cosmetic with a pending token is always skipped, even when every id is already in the library", () => {
  const unlocks = new Map([["a_set_variant", ["a_helmet", "a_top"]]]);
  const both = { pending: ["a_set_variant"], library: customizationLibrarySet(["a_helmet", "a_top"]), unlocks };
  assert.equal(customizationGrantStatus("A_Set_Variant", both), "Unlocked");  // the display keeps Unlocked ahead of Pending
  assert.equal(customizationGrantSkipStatus("A_Set_Variant", both, { single: true }), "Pending");  // but no second token is queued
  assert.equal(customizationGrantSkipStatus("A_Set_Variant", both), "Pending");
  const unlockedOnly = { ...both, pending: [] };
  assert.equal(customizationGrantSkipStatus("A_Set_Variant", unlockedOnly, { single: true }), null);
  assert.equal(customizationGrantSkipStatus("A_Set_Variant", unlockedOnly), "Unlocked");
  assert.equal(customizationGrantSkipStatus("A_Set_Variant", {}), null);  // a state with nothing in it never throws
});

test("the grant route treats a request that names an itemId as a single grant", () => {
  assert.deepEqual(grantSkipOptions({ itemId: "A_Set_Variant", confirmation: "GRANT CUSTOMIZATIONS" }), { single: true });
  assert.deepEqual(grantSkipOptions({ groupId: "atreides" }), { single: false });
  assert.deepEqual(grantSkipOptions({ groupId: "all" }), { single: false });
  assert.deepEqual(grantSkipOptions({}), { single: false });
  assert.deepEqual(grantSkipOptions(undefined), { single: false });
});

// The grant route runs planCustomizationGrant before it delivers anything and does what each step says, so these tests are the
// route's grant wiring: which items are skipped, unlocked directly or delivered, with the state the route builds from the database.
function planRoot(map) {
  const root = mkdtempSync(join(tmpdir(), "plan-"));
  mkdirSync(join(root, "runtime/data"), { recursive: true });
  writeFileSync(join(root, "runtime/data/customization-unlocks.json"), JSON.stringify(map));
  return root;
}

test("the grant plan skips a waiting token in a group and a single grant, and Unlocked only in a group grant", () => {
  const root = planRoot({ A_Set_Variant: ["A_Helmet", "A_Top"], B_Set_Variant: ["B_Helmet"], C_Set_Variant: ["C_Helmet"] });
  try {
    const grantState = { capabilities: { customizationPending: true }, pending: ["b_set_variant", "C_Set_Variant"], library: ["a_helmet", "A_TOP", "C_Helmet"] };
    const pick = (itemId) => ({ itemId, name: `Name ${itemId}`, groupId: "g" });
    const selected = ["A_Set_Variant", "B_Set_Variant", "C_Set_Variant", "D_Unknown"].map(pick);
    const actionsOf = (plan) => plan.steps.map((step) => `${step.item.itemId}:${step.action}${step.result ? `:${step.result.status}` : ""}`);

    const group = planCustomizationGrant(selected, grantState, { groupId: "all" }, root);
    assert.deepEqual(actionsOf(group), ["A_Set_Variant:skip:Unlocked", "B_Set_Variant:skip:Pending", "C_Set_Variant:skip:Pending", "D_Unknown:deliver"]);  // library and unlocks are in the state: C is Unlocked and Pending, the waiting token wins
    assert.deepEqual(group.steps[0].result, { itemId: "A_Set_Variant", name: "Name A_Set_Variant", groupId: "g", ok: true, status: "Unlocked", skipped: true });
    assert.deepEqual(group.steps[1].result, { itemId: "B_Set_Variant", name: "Name B_Set_Variant", groupId: "g", ok: true, status: "Pending", skipped: true });
    assert.equal(group.state.library instanceof Set, true);
    assert.equal(group.state.unlocks instanceof Map, true);
    assert.equal(customizationGrantStatus("A_Set_Variant", group.state), "Unlocked");  // the state handed back is the one the route reports a failed unlock against

    const single = planCustomizationGrant(selected.slice(0, 1), grantState, { itemId: "A_Set_Variant" }, root);
    assert.deepEqual(actionsOf(single), ["A_Set_Variant:deliver"]);  // a single grant still delivers an Unlocked item
    const singlePending = planCustomizationGrant(selected.slice(1, 2), grantState, { itemId: "B_Set_Variant" }, root);
    assert.deepEqual(actionsOf(singlePending), ["B_Set_Variant:skip:Pending"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the grant plan unlocks event cosmetics directly and uses an empty state when the target has no actor", () => {
  const root = planRoot({ A_Set_Variant: ["A_Helmet"] });
  try {
    const event = listCustomizationGrantItems(REAL_REPO_ROOT).find((item) => item.directUnlock);
    assert.ok(event, "the catalog lists an event cosmetic");
    const token = { itemId: "A_Set_Variant", name: "A", groupId: "g" };
    const noActor = planCustomizationGrant([event, token], null, { groupId: "all" }, root);
    assert.deepEqual(noActor.steps.map((step) => step.action), ["unlock", "deliver"]);  // no pending, no library: nothing is skipped
    assert.deepEqual(noActor.state.pending, []);
    assert.equal(noActor.state.library, null);
    assert.equal(noActor.state.capabilities.customizationPending, false);
    const withLibrary = planCustomizationGrant([event, token], { pending: [], library: ["A_Helmet"] }, { groupId: "all" }, root);
    assert.deepEqual(withLibrary.steps.map((step) => step.action), ["unlock", "skip"]);  // an event cosmetic is never skipped by the token rules
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the list answer is built from the character state the route reads", async () => {
  const target = listCustomizationGrantItems(REAL_REPO_ROOT).find((item) => !item.directUnlock);
  const ids = loadCustomizationUnlocks(REAL_REPO_ROOT).get(target.itemId.toLowerCase());
  const capabilities = { customizationOwnership: false, customizationPending: true };
  let reads = 0;
  const answer = await customizationsListAnswer(async () => { reads += 1; return { capabilities, pending: [], library: ids }; }, REAL_REPO_ROOT);
  assert.equal(reads, 1);
  assert.equal(answer.libraryAvailable, true);
  assert.equal(answer.libraryCount, new Set(ids).size);
  assert.deepEqual(answer.capabilities, capabilities);
  assert.equal(answer.rows.find((row) => row.itemId === target.itemId).status, "Unlocked");
  await assert.rejects(customizationsListAnswer(async () => { throw new Error("no database"); }, REAL_REPO_ROOT), /no database/);  // the route turns this into its 400
});

test("a read error on the mapping file is not cached under an unchanged file, a malformed file is", () => {
  const root = planRoot({ Good_Item: ["Good_Id"] });
  const logged = [];
  const originalWarn = console.warn;
  console.warn = (...args) => logged.push(args.join(" "));
  const failing = (code) => () => { throw Object.assign(new Error("secret file text /private/path"), { code }); };
  try {
    assert.equal(loadCustomizationUnlocks(root, { readFile: failing("EBUSY") }).size, 0);
    assert.equal(loadCustomizationUnlocks(root, { readFile: failing("EBUSY") }).size, 0);
    assert.equal(logged.length, 1, "the same read error is reported once");
    assert.match(logged[0], /read error \(EBUSY\)/);
    assert.doesNotMatch(logged[0], /secret|private/, "only the error code is logged");
    assert.deepEqual([...loadCustomizationUnlocks(root).keys()], ["good_item"]);  // same file, same stamp: read again, not served from the cache
    assert.equal(loadCustomizationUnlocks(root, { readFile: failing("EMFILE") }).size, 1);  // a good read is cached: a later failure is not even attempted
    assert.equal(logged.length, 1);
  } finally {
    console.warn = originalWarn;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a read error is logged once per error code, and again after a good read, a missing file or a different code", () => {
  const root = planRoot({ Good_Item: ["Good_Id"] });
  const file = join(root, "runtime/data/customization-unlocks.json");
  const logged = [];
  const originalWarn = console.warn;
  console.warn = (...args) => logged.push(args.join(" "));
  const failing = (code) => () => { throw Object.assign(new Error("x"), { code }); };
  const reads = (code) => loadCustomizationUnlocks(root, { readFile: failing(code) });
  try {
    reads("EBUSY"); reads("EBUSY");
    assert.equal(logged.length, 1, "the same code on the same file is logged once");
    reads("EMFILE");
    assert.equal(logged.length, 2, "a different code is logged");
    reads("EMFILE");
    assert.equal(logged.length, 2);
    // a good read after a failure, then a failure on a changed file: reported again
    assert.equal(loadCustomizationUnlocks(root).size, 1);
    writeFileSync(file, JSON.stringify({ Other_Item: ["Other_Id"], Third_Item: ["Third_Id"] }));
    reads("EMFILE");
    assert.equal(logged.length, 3, "a failure after a recovery is logged again");
    assert.match(logged[2], /read error \(EMFILE\)/);
    // the file disappears (reported once as missing) and comes back unreadable: reported again
    rmSync(file);
    assert.equal(loadCustomizationUnlocks(root).size, 0);
    assert.equal(logged.length, 4, "a missing file is reported");
    assert.match(logged[3], /missing or cannot be read/);
    writeFileSync(file, JSON.stringify({ Fourth_Item: ["Fourth_Id"] }));
    reads("EMFILE");
    assert.equal(logged.length, 5, "the same code after a missing spell is logged again");
  } finally {
    console.warn = originalWarn;
    rmSync(root, { recursive: true, force: true });
  }
});

test("the customizations answer says whether the character has a library, how many ids it holds, and which rows are Unlocked", () => {
  const real = listCustomizationGrantItems(REAL_REPO_ROOT).filter((item) => !item.directUnlock);
  const target = real[0];
  const ids = loadCustomizationUnlocks(REAL_REPO_ROOT).get(target.itemId.toLowerCase());
  const capabilities = { customizationOwnership: false, customizationPending: true };
  const statusOf = (answer, itemId) => answer.rows.find((row) => row.itemId === itemId).status;

  const none = buildCustomizationsAnswer({ capabilities, pending: [], library: null }, REAL_REPO_ROOT);
  assert.equal(none.libraryAvailable, false);
  assert.equal(none.libraryCount, 0);
  assert.equal(none.rows.some((row) => row.status === "Unlocked"), false);

  const empty = buildCustomizationsAnswer({ capabilities, pending: [], library: [] }, REAL_REPO_ROOT);
  assert.equal(empty.libraryAvailable, true);
  assert.equal(empty.libraryCount, 0);
  assert.equal(empty.rows.some((row) => row.status === "Unlocked"), false);

  const full = buildCustomizationsAnswer({ capabilities, pending: [], library: [...ids, ids[0].toUpperCase(), ""] }, REAL_REPO_ROOT);
  assert.equal(full.libraryAvailable, true);
  assert.equal(full.libraryCount, new Set(ids).size);  // distinct, lower-cased
  assert.equal(statusOf(full, target.itemId), "Unlocked");
  assert.deepEqual(full.capabilities, capabilities);
  assert.deepEqual(full.groups.filter((group) => !group.readOnly), customizationGrantGroups(REAL_REPO_ROOT));
  assert.deepEqual(full.rows.filter((row) => !row.readOnly).map((row) => row.itemId),
    listCustomizationGrantItems(REAL_REPO_ROOT).map((row) => row.itemId));
  assert.equal(full.rows.length, full.groups.reduce((total, group) => total + group.count, 0));

  const pendingToo = buildCustomizationsAnswer({ capabilities, pending: [target.itemId], library: ids }, REAL_REPO_ROOT);
  assert.equal(statusOf(pendingToo, target.itemId), "Unlocked");
  const pendingOnly = buildCustomizationsAnswer({ capabilities, pending: [target.itemId], library: [] }, REAL_REPO_ROOT);
  assert.equal(statusOf(pendingOnly, target.itemId), "Pending");
});

test("no shipped cosmetic reads Unlocked for a character whose library is empty", () => {
  const unlocks = loadCustomizationUnlocks(REAL_REPO_ROOT);
  const empty = customizationLibrarySet([]);
  for (const item of listCustomizationGrantItems(REAL_REPO_ROOT).filter((entry) => !entry.directUnlock)) {
    assert.notEqual(customizationGrantStatus(item.itemId, { library: empty, unlocks }), "Unlocked", item.itemId);
  }
});

test("Blood Marks, the ended Scourge currency, are hidden on Blood and Ice but still grantable by id", (t) => {
  const root = fixtureRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "runtime/data/admin-items.json"), readFileSync(join(REAL_REPO_ROOT, "runtime/data/admin-items.json")));
  const generated = join(root, "runtime/generated");
  mkdirSync(generated);
  const tags = join(generated, "image-tags.env");
  const listed = () => listCatalogItems(root, { q: "Blood Marks" }).map((row) => row.id);

  assert.deepEqual(listed(), ["HalloweenCoin"], "unknown build");
  writeFileSync(tags, "DUNE_WORLD_IMAGE_TAG=2181988-0-shipping\n");
  assert.deepEqual(listed(), ["HalloweenCoin"], "pre-Blood and Ice build");
  assert.equal(resolveCatalogItem(root, { itemName: "Blood Marks" }).id, "HalloweenCoin");

  writeFileSync(tags, "DUNE_WORLD_IMAGE_TAG=2194562-0-shipping\n");
  assert.equal(isEndedEventItem({ id: "HalloweenCoin" }, root), true);
  assert.equal(isEndedEventItem({ itemId: "HalloweenCoin" }, root), true);
  assert.equal(isEndedEventItem({ id: "Halloween_Consumable" }, root), false);
  assert.equal(isEndedEventItem({ id: "toString" }, root), false);
  assert.equal(isEndedEventItem({}, root), false);
  assert.deepEqual(listed(), []);
  assert.deepEqual(listCatalogItems(root, { q: "HalloweenCoin" }), []);
  assert.throws(() => resolveCatalogItem(root, { itemName: "Blood Marks" }), /No item found/);
  assert.ok(!listCatalogItems(root, { limit: 10000 }).some((row) => row.id === "HalloweenCoin"));
  // A grant by exact id keeps working, with the curated stack size.
  assert.equal(resolveCatalogItem(root, { itemId: "HalloweenCoin" }).name, "Blood Marks");
  assert.equal(resolveItemStackSize(root, "HalloweenCoin"), 50000);
  // Only that one row goes: the neighbouring event item is still offered.
  assert.deepEqual(listCatalogItems(root, { q: "Halloween_Consumable" }).map((row) => row.id), ["Halloween_Consumable"]);
});
