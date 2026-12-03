import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildTypedContainerRules,
  containerAcceptsItem,
  normalizeContainerType
} from "../src/duneDb/typedContainerRules.js";

const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));
const data = readJson("../../../runtime/data/typed-container-rules.json");

// The allowed-item table of issue 1418, as the game's DT_ItemTableContainerItems
// gives it. This copy is the guard: the data file must match it exactly, so a
// drift in either one fails here.
const ISSUE_TABLE = {
  SchematicContainer_Placeable: { ids: [], tags: ["Items.Schematics"] },
  OreContainer_Placeable: {
    ids: ["Stone", "Basalt", "ErythriteCrystal", "T6ResourceB", "T6RefinedResourceB", "Silicone", "CobaltBar", "AluminiumBar", "CopperBar", "IronBar", "SteelBar", "DuraluminumRod", "T6RefinedResourceA", "Deuterium", "ChromiumIngot"],
    tags: []
  },
  SandContainer_Placeable: { ids: ["SpiceSand", "SpiceResidue", "FlourSand", "MelangeSpice"], tags: [] },
  ComponentsContainer_Placeable: { ids: [], tags: ["Loot.Component", "Items.CraftedResources"] },
  MedicalContainer_Placeable: {
    ids: ["AntiRadiationPill", "HeatConsumable", "B1C4_ThermalNeutralizer", "B1C4_Unique_Consumable", "B1C4_Unique_Consumable_T2", "Halloween_Consumable"],
    tags: ["Items.Consumables.Health"]
  },
  AmmoContainer_Placeable: { ids: ["WeldingMaterial", "SurveyProbe_1"], tags: ["Items.Ammo"] }
};

test("the data file matches the allowed-item table of issue 1418", () => {
  assert.deepEqual(data.containers, ISSUE_TABLE);
});

test("no tag is resolved yet, so the file says so and lists no tag members", () => {
  assert.deepEqual(data.tagMembers, {});
  assert.match(data.description, /fail open/);
});

test("the data file holds ids and tag names only", () => {
  assert.deepEqual(Object.keys(data).sort(), ["containers", "description", "tagMembers"]);
  for (const entry of Object.values(data.containers)) assert.deepEqual(Object.keys(entry).sort(), ["ids", "tags"]);
});

test("every listed item id is a catalog item, except the one the catalog does not carry yet", () => {
  const catalog = new Set(readJson("../../../runtime/data/admin-items.json").map((item) => item.id));
  const missing = Object.values(data.containers).flatMap((entry) => entry.ids).filter((id) => !catalog.has(id));
  assert.deepEqual(missing, ["B1C4_Unique_Consumable"]);
});

test("the Mineral Vault accepts its fifteen items and refuses everything else", () => {
  for (const id of ISSUE_TABLE.OreContainer_Placeable.ids) assert.equal(containerAcceptsItem("OreContainer_Placeable", id).accepted, true, id);
  for (const id of ["SpiceSand", "MelangeSpice", "ScrapMetal", "WaterBottle_1"]) assert.equal(containerAcceptsItem("OreContainer_Placeable", id).accepted, false, id);
});

test("the Sand Silo accepts its four items and refuses everything else", () => {
  for (const id of ISSUE_TABLE.SandContainer_Placeable.ids) assert.equal(containerAcceptsItem("SandContainer_Placeable", id).accepted, true, id);
  for (const id of ["Stone", "CopperBar", "WaterBottle_1"]) assert.equal(containerAcceptsItem("SandContainer_Placeable", id).accepted, false, id);
});

test("matching ignores case and the C4 spelling of the building type", () => {
  assert.equal(normalizeContainerType("C4OreContainer_Placeable"), "orecontainer_placeable");
  assert.equal(normalizeContainerType("OreContainer_Placeable"), "orecontainer_placeable");
  assert.equal(containerAcceptsItem("C4OreContainer_Placeable", "spicesand").accepted, false);
  assert.equal(containerAcceptsItem("ORECONTAINER_PLACEABLE", "stone").accepted, true);
});

test("tag-only containers fail open for an item outside their id list", () => {
  for (const type of ["SchematicContainer_Placeable", "ComponentsContainer_Placeable", "MedicalContainer_Placeable", "AmmoContainer_Placeable"]) {
    const verdict = containerAcceptsItem(type, "SomeUnlistedItem");
    assert.equal(verdict.accepted, true, type);
    assert.equal(verdict.failOpen, true, type);
  }
  const listed = containerAcceptsItem("AmmoContainer_Placeable", "WeldingMaterial");
  assert.equal(listed.accepted, true);
  assert.equal(listed.failOpen, undefined, "a listed id is a real match, not a fail-open");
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

test("an unreadable rules file leaves every container open", () => {
  assert.equal(containerAcceptsItem("OreContainer_Placeable", "SpiceSand", buildTypedContainerRules(null)).accepted, true);
});
