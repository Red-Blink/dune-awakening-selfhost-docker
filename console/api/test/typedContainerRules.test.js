import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildTypedContainerRules,
  containerAcceptsItem,
  normalizeContainerType,
  typedContainerAcceptedIds,
  listedTemplateId
} from "../src/duneDb/typedContainerRules.js";

const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));
const data = readJson("../../../runtime/data/typed-container-rules.json");

// The allowed-item table as the game's DT_ItemTableContainerItems gives it (the
// same six rows in game 1.6.0 and both patches). This copy is the guard: the
// data file must match it exactly, so a drift in either one fails here. An
// earlier copy of the table listed the Ore container's 15 ids only and dropped
// its tag.
const GAME_TABLE = {
  SchematicContainer_Placeable: { ids: [], tags: ["Items.Schematics"] },
  OreContainer_Placeable: {
    ids: ["Stone", "Basalt", "ErythriteCrystal", "T6ResourceB", "T6RefinedResourceB", "Silicone", "CobaltBar", "AluminiumBar", "CopperBar", "IronBar", "SteelBar", "DuraluminumRod", "T6RefinedResourceA", "Deuterium", "ChromiumIngot"],
    tags: ["Items.RawResources.Metal"]
  },
  SandContainer_Placeable: { ids: ["SpiceSand", "SpiceResidue", "FlourSand", "MelangeSpice"], tags: [] },
  ComponentsContainer_Placeable: { ids: [], tags: ["Loot.Component", "Items.CraftedResources"] },
  MedicalContainer_Placeable: {
    ids: ["AntiRadiationPill", "HeatConsumable", "B1C4_ThermalNeutralizer", "B1C4_Unique_Consumable", "B1C4_Unique_Consumable_T2", "Halloween_Consumable"],
    tags: ["Items.Consumables.Health"]
  },
  AmmoContainer_Placeable: { ids: ["WeldingMaterial", "SurveyProbe_1"], tags: ["Items.Ammo"] }
};

test("the data file matches the game's allowed-item table", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(data.containers).map(([type, { ids, tags }]) => [type, { ids, tags }])), GAME_TABLE);
});

// Pinned so a regenerated member list that loses or gains items is a visible,
// reviewed change. Counts are catalog items carrying the tag or a child tag in
// the 1.6.0 base item tables.
const TAG_MEMBER_COUNTS = {
  "Items.Schematics": 629,
  "Loot.Component": 55,
  "Items.CraftedResources": 77,
  "Items.Consumables.Health": 4,
  "Items.Ammo": 6,
  "Items.RawResources.Metal": 14
};

// The items the game's tag Items.RawResources.Metal covers: the Mineral Vault
// takes these in addition to its 15 listed ids.
const METAL_TAG_MEMBERS = [
  "AzuriteOre", "BauxiteOre", "ChromiumMass", "ChromiumScraps", "DolomiteRock", "JasmiumCrystal", "MagnetiteOre",
  "ScrapAluminum", "ScrapDuraluminum", "ScrapIron", "ScrapMetal", "ScrapPlastanium", "ScrapSteel", "T6ResourceA"
];

test("every tag of every container is resolved, with a pinned member count", () => {
  const listedTags = [...new Set(Object.values(data.containers).flatMap((entry) => entry.tags))].sort();
  assert.deepEqual(listedTags, Object.keys(TAG_MEMBER_COUNTS).sort());
  assert.deepEqual(Object.keys(data.tagMembers).sort(), listedTags);
  for (const [tag, count] of Object.entries(TAG_MEMBER_COUNTS)) {
    assert.equal(data.tagMembers[tag].length, count, tag);
    assert.equal(new Set(data.tagMembers[tag]).size, count, `${tag} lists an id twice`);
  }
});

test("every tag member is an item of the catalog", () => {
  const catalog = new Set(readJson("../../../runtime/data/admin-items.json").map((item) => item.id));
  const missing = Object.values(data.tagMembers).flat().filter((id) => !catalog.has(id));
  assert.deepEqual(missing, []);
});

test("a few known members sit under the right tags", () => {
  assert.ok(data.tagMembers["Items.Ammo"].includes("HeavyAmmo"), "Items.Ammo.Heavy counts as Items.Ammo");
  assert.ok(data.tagMembers["Items.Ammo"].includes("WeldingMaterial"));
  assert.ok(data.tagMembers["Items.Consumables.Health"].includes("HealthPack_Channeled"));
  assert.ok(!data.tagMembers["Items.Ammo"].includes("Stone"));
});

test("the data file holds ids and tags only", () => {
  assert.deepEqual(Object.keys(data).sort(), ["containers", "description", "tagMembers"]);
  for (const ids of Object.values(data.tagMembers)) for (const id of ids) assert.match(id, /^[A-Za-z0-9_]+$/);
  for (const [type, entry] of Object.entries(data.containers)) {
    assert.deepEqual(Object.keys(entry).sort(), ["ids", "tags"], type);
  }
});

test("every listed item id is a catalog item, except the one the catalog does not carry yet", () => {
  const catalog = new Set(readJson("../../../runtime/data/admin-items.json").map((item) => item.id));
  const missing = Object.values(data.containers).flatMap((entry) => entry.ids).filter((id) => !catalog.has(id));
  assert.deepEqual(missing, ["B1C4_Unique_Consumable"]);
});

test("the Mineral Vault accepts its fifteen ids and the fourteen metal-tag items, and refuses everything else", () => {
  for (const id of GAME_TABLE.OreContainer_Placeable.ids) assert.equal(containerAcceptsItem("OreContainer_Placeable", id).accepted, true, id);
  for (const id of METAL_TAG_MEMBERS) {
    const verdict = containerAcceptsItem("OreContainer_Placeable", id);
    assert.equal(verdict.accepted, true, id);
    assert.equal(verdict.failOpen, undefined, `${id} is a real tag match, not a fail-open`);
  }
  for (const id of ["SpiceSand", "MelangeSpice", "WaterBottle_1", "SpiceResidue"]) assert.equal(containerAcceptsItem("OreContainer_Placeable", id).accepted, false, id);
});

test("the metal tag lists exactly the fourteen game members, all catalog resources", () => {
  assert.deepEqual([...data.tagMembers["Items.RawResources.Metal"]].sort(), [...METAL_TAG_MEMBERS].sort());
  const catalog = new Map(readJson("../../../runtime/data/admin-items.json").map((item) => [item.id, item]));
  for (const id of METAL_TAG_MEMBERS) assert.equal(catalog.get(id)?.category, "resources", id);
});

test("the Sand Silo accepts its four items and refuses everything else", () => {
  for (const id of GAME_TABLE.SandContainer_Placeable.ids) assert.equal(containerAcceptsItem("SandContainer_Placeable", id).accepted, true, id);
  for (const id of ["Stone", "CopperBar", "WaterBottle_1"]) assert.equal(containerAcceptsItem("SandContainer_Placeable", id).accepted, false, id);
});

test("matching ignores case and the C4 spelling of the building type", () => {
  assert.equal(normalizeContainerType("C4OreContainer_Placeable"), "orecontainer_placeable");
  assert.equal(normalizeContainerType("OreContainer_Placeable"), "orecontainer_placeable");
  assert.equal(containerAcceptsItem("C4OreContainer_Placeable", "spicesand").accepted, false);
  assert.equal(containerAcceptsItem("ORECONTAINER_PLACEABLE", "stone").accepted, true);
});

test("the four tagged containers refuse a catalog item outside their ids and tag members", () => {
  for (const type of ["SchematicContainer_Placeable", "ComponentsContainer_Placeable", "MedicalContainer_Placeable", "AmmoContainer_Placeable"]) {
    assert.equal(containerAcceptsItem(type, "Stone").accepted, false, type);
  }
});

test("the tagged containers accept their tag members and listed ids as real matches", () => {
  const cases = [
    ["SchematicContainer_Placeable", data.tagMembers["Items.Schematics"][0]],
    ["ComponentsContainer_Placeable", data.tagMembers["Loot.Component"][0]],
    ["ComponentsContainer_Placeable", data.tagMembers["Items.CraftedResources"][0]],
    ["MedicalContainer_Placeable", "HealthPack_Channeled"],
    ["MedicalContainer_Placeable", "AntiRadiationPill"],
    ["AmmoContainer_Placeable", "HeavyAmmo"],
    ["AmmoContainer_Placeable", "SurveyProbe_1"]
  ];
  for (const [type, id] of cases) {
    const verdict = containerAcceptsItem(type, id);
    assert.equal(verdict.accepted, true, `${type} ${id}`);
    assert.equal(verdict.failOpen, undefined, `${type} ${id} is a real match, not a fail-open`);
  }
});

test("an id outside the catalog is refused by all six containers unless the container's own list names it", () => {
  for (const type of Object.keys(data.containers)) {
    assert.deepEqual(containerAcceptsItem(type, "NotInTheCatalog"), { accepted: false }, type);
  }
  // The one id a list names that the catalog does not carry is still accepted by its container.
  assert.deepEqual(containerAcceptsItem("MedicalContainer_Placeable", "B1C4_Unique_Consumable"), { accepted: true });
  assert.equal(containerAcceptsItem("OreContainer_Placeable", "B1C4_Unique_Consumable").accepted, false);
});

test("typedContainerAcceptedIds lists what a container takes, with the data file's spelling, and null for any other", () => {
  const sand = typedContainerAcceptedIds("C4SandContainer_Placeable");
  assert.deepEqual([...sand].sort(), [...GAME_TABLE.SandContainer_Placeable.ids].sort());
  assert.equal(typedContainerAcceptedIds("OreContainer_Placeable").length, 29);
  assert.equal(typedContainerAcceptedIds("SchematicContainer_Placeable").length, 629);
  assert.ok(typedContainerAcceptedIds("MedicalContainer_Placeable").includes("B1C4_Unique_Consumable"));
  for (const type of ["StorageContainer_Placeable", "", null, undefined]) assert.equal(typedContainerAcceptedIds(type), null, String(type));
  const unresolved = buildTypedContainerRules({ containers: { AmmoContainer_Placeable: { ids: [], tags: ["Items.Ammo"] } }, tagMembers: {} });
  assert.deepEqual(typedContainerAcceptedIds("AmmoContainer_Placeable", unresolved), []);
});

test("listedTemplateId normalizes spelling without granting access", () => {
  assert.equal(listedTemplateId("b1c4_unique_consumable"), "B1C4_Unique_Consumable");
  assert.equal(listedTemplateId("spicesand"), "SpiceSand");
  assert.equal(listedTemplateId("NotInTheCatalog"), null);
});

test("a missing file or unresolved tag cannot turn specialized storage into ordinary storage", () => {
  const partial = buildTypedContainerRules({ containers: { AmmoContainer_Placeable: { ids: ["HeavyAmmo"], tags: ["Items.Ammo"] } } });
  for (const rules of [partial, new Map()]) {
    assert.equal(containerAcceptsItem("C4AmmoContainer_Placeable", "Stone", rules).accepted, false);
    assert.deepEqual(typedContainerAcceptedIds("C4MedicalContainer_Placeable", rules), []);
    assert.equal(containerAcceptsItem("StorageContainer_Placeable", "Stone", rules).accepted, true);
  }
  assert.deepEqual(typedContainerAcceptedIds("AmmoContainer_Placeable", partial), ["HeavyAmmo"]);
});

test("containers without a rule accept everything", () => {
  for (const type of ["StorageContainer_Placeable", "GenericContainer_Placeable", "", null, undefined]) {
    assert.equal(containerAcceptsItem(type, "SpiceSand").accepted, true, String(type));
  }
});

test("a tag with its members listed is resolved and then refuses a non-member", () => {
  const rules = buildTypedContainerRules({
    containers: { AmmoContainer_Placeable: { ids: ["WeldingMaterial"], tags: ["Items.Ammo"] } },
    tagMembers: { "Items.Ammo": ["Ammo", "HeavyAmmo"] }
  });
  assert.equal(containerAcceptsItem("AmmoContainer_Placeable", "HeavyAmmo", rules).accepted, true);
  assert.equal(containerAcceptsItem("AmmoContainer_Placeable", "WeldingMaterial", rules).accepted, true);
  assert.equal(containerAcceptsItem("AmmoContainer_Placeable", "Stone", rules).accepted, false);
});

test("an unreadable rules file blocks specialized writes", () => {
  assert.equal(containerAcceptsItem("OreContainer_Placeable", "SpiceSand", buildTypedContainerRules(null)).accepted, false);
});
