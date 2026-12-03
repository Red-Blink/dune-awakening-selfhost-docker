import assert from "node:assert/strict";
import test from "node:test";
import { RESEARCH_TAB_NAME, RESEARCH_TAB_SECTIONS, researchStackGroups, researchTabKeys } from "../src/duneDb/researchWaterDisciplineTab.js";
import {
  factionDisplayName,
  factionIdByName,
  factionProgressionRankLimit,
  factionProgressionRepairPlan,
  factionReputationEstimatedRank,
  factionTierBumps,
  craftingRecipeCatalogRows,
  compareJourneyCatalogOrder,
  journeyDepth,
  journeyCompletionNodeIds,
  journeyDisplayName,
  journeyParentId,
  recipeCategory,
  recipeDisplayName,
  repairTarget,
  researchCategory,
  researchDisplayName,
  researchProductGroup,
  researchRecipeId,
  researchStackOf,
  researchTab,
  researchTabEntries,
  researchType,
  schematicRecipeId,
  specializationXpToLevel,
  tagsForJourneyNodeSubtree,
  tutorialStatus,
  validateMapName,
  validateRecipeId,
  validateResearchKey,
  validateTemplateId,
  xpToLevel
} from "../src/duneDb/presentation.js";

test("xpToLevel maps cumulative XP thresholds", () => {
  assert.equal(xpToLevel(0), 0);
  assert.equal(xpToLevel(39), 0);
  assert.equal(xpToLevel(40), 1);
  assert.equal(xpToLevel(344440), 200);
});

test("specializationXpToLevel maps cumulative XP and partial progress", () => {
  assert.equal(specializationXpToLevel(0), 0);
  assert.equal(specializationXpToLevel(100), 1);
  assert.equal(specializationXpToLevel(1599), 12);
  assert.ok(Math.abs(specializationXpToLevel(1625) - 12.146067415730338) < 1e-12);
  assert.equal(specializationXpToLevel(44182), 100);
  assert.equal(specializationXpToLevel(999999), 100);
});

test("display helpers normalize game identifiers", () => {
  assert.equal(factionDisplayName({ faction_name: "Atreides", faction_id: 1 }), "Atreides");
  assert.equal(factionDisplayName({ faction_name: "", faction_id: 9 }), "Faction 9");
  assert.equal(journeyDisplayName("DA_ChapterOne.Step2"), "Step 2");
  assert.equal(journeyDisplayName("DA_MQ_NPEAutocompleted", {
    DA_MQ_NPEAutocompleted: "The Fall of the Proteus"
  }), "The Fall of the Proteus");
  assert.equal(recipeDisplayName("Buggy_TreadWheel_Recipe"), "Buggy Tread Wheel");
  assert.equal(recipeDisplayName("AssaultRifleRecipe"), "Karpov 38");
  assert.equal(researchDisplayName("RCP_SandbikeEnginePatent"), "Sandbike Engine");
  assert.equal(researchDisplayName("RCP_AssaultRifleRecipe"), "Karpov 38");
});

test("journey tree helpers resolve parents, depth, and subtree tags", () => {
  const ids = ["Root", "Root.Branch", "Root.Branch.Leaf"];
  assert.equal(journeyParentId("Root.Branch.Leaf", ids), "Root.Branch");
  assert.equal(journeyDepth("Root.Branch.Leaf", ids), 2);
  assert.deepEqual(tagsForJourneyNodeSubtree("Root", {
    journey_node_tags: {
      Root: ["Tag.A"],
      "Root.Branch": ["Tag.B"],
      Other: ["Tag.C"]
    }
  }), ["Tag.A", "Tag.B"]);
  assert.deepEqual(journeyCompletionNodeIds("Root.Branch.Leaf", {
    journey_node_tags: {
      "Root.Branch.Leaf.Child": ["Tag.C"],
      Other: ["Tag.D"]
    }
  }), ["Root.Branch", "Root.Branch.Leaf", "Root.Branch.Leaf.Child"]);
});

test("journey catalog ordering follows explicit sibling sequences", () => {
  const parent = "DA_SQ_VermiliusGap.Relocate.RelocateOutsideHBS";
  const drive = `${parent}.Drive north to the Vermilius Gap`;
  const research = `${parent}.ResearchAdvTotem`;
  const construct = `${parent}.ConstructAdvTotem`;
  const destroy = `${parent}.DestroyYourBase`;
  const data = { journey_children: { [parent]: [drive, research, construct, destroy] } };
  assert.deepEqual(
    [construct, destroy, drive, research].sort((a, b) => compareJourneyCatalogOrder(a, b, data)),
    [drive, research, construct, destroy]
  );
});

test("category helpers classify common recipe and research identifiers", () => {
  assert.equal(recipeCategory("Sandbike_Frame_Recipe"), "Vehicles");
  assert.equal(recipeCategory("Stillsuit_Recipe"), "Water Discipline");
  assert.equal(researchType("RCP_Sandbike"), "Recipe");
  assert.equal(researchRecipeId("RCP_Sandbike"), "Sandbike");
  assert.equal(researchRecipeId("BLD_WaterCistern_Patent"), "WaterCistern_Patent");
  assert.equal(researchRecipeId("BLD_Windtrap"), "Windtrap_Patent");
  assert.equal(researchCategory("BLD_Turbine"), "Construction");
  assert.equal(researchProductGroup("T5_DuraluminumThing"), "Duraluminum Products");
});

test("Water Discipline tab table flags its 64 entries and keeps their categories", () => {
  const keys = researchTabKeys();
  assert.equal(keys.length, 64);
  assert.equal(new Set(keys).size, 64);
  assert.equal(RESEARCH_TAB_NAME, "Water Discipline");
  assert.deepEqual(RESEARCH_TAB_SECTIONS, ["Water Discipline", "Combat", "Construction", "Exploration", "Vehicles"]);
  // An entry of the tab keeps its own category; the tab is a separate flag and the product group is its section.
  assert.equal(researchCategory("BLD_WaterTower_Patent"), "Water Discipline");
  assert.equal(researchTab("BLD_WaterTower_Patent"), "Water Discipline");
  assert.equal(researchProductGroup("BLD_WaterTower_Patent", "Water Discipline"), "Water Discipline");
  assert.equal(researchProductGroup("BLD_IceRefinery_Patent", "Construction"), "Construction");
  assert.equal(researchCategory("DA_GRP_ChromiumSandbike"), "Vehicles");
  assert.equal(researchCategory("BLD_IceRefinery_Patent"), "Construction");
  assert.equal(researchCategory("RCP_Insulated_Combat_Choam_Heavy06_Top_Recipe"), "Combat");
  assert.equal(researchCategory("RCP_B1C4_Unique_Consumable_T2_Recipe"), "Exploration");
  // Keys outside the table keep the word rules.
  assert.equal(researchCategory("BLD_WaterCistern_Patent"), "Water Discipline");
  assert.equal(researchTab("BLD_WaterCistern_Patent"), "");
  assert.equal(researchCategory("RCP_HealthPackRecipe"), "Essentials");
  assert.equal(researchTab("RCP_HealthPackRecipe"), "");
  assert.equal(researchProductGroup("T5_DuraluminumThing", ""), "Duraluminum Products");
  // Every building key has the _Patent form that unlocks its building set.
  for (const key of keys.filter((entry) => entry.startsWith("BLD_"))) assert.match(key, /^BLD_[A-Za-z0-9]+_Patent$/);
  for (const key of keys) assert.match(key, /^(BLD_|RCP_|DA_GRP_)/);
});

test("the tab's cards are the entries that are not a member of a group: 2, 2, 11, 2 and 23", () => {
  const entries = researchTabEntries();
  assert.equal(entries.length, 64);
  const cards = {};
  for (const entry of entries) if (!entry.stackOf) cards[entry.category] = (cards[entry.category] || 0) + 1;
  assert.deepEqual(cards, { "Water Discipline": 2, Combat: 2, Construction: 11, Exploration: 2, Vehicles: 23 });
  assert.equal(Object.values(cards).reduce((total, count) => total + count, 0), 40);
  // Five groups, 24 pieces in all; the group is a card of its own and its pieces are the stack on it.
  assert.equal(researchStackGroups().length, 5);
  assert.equal(entries.filter((entry) => entry.stackOf).length, 24);
  assert.equal(researchStackOf("RCP_Insulated_Combat_Choam_Heavy06_Top_Recipe"), "DA_GRP_Insulated_Combat_Choam_Heavy06");
  for (const group of researchStackGroups()) {
    assert.equal(researchStackOf(group), "");
    assert.equal(researchType(group), "Group");
    assert.ok(researchTabKeys().includes(group));
  }
  assert.equal(researchStackOf("BLD_WaterTower_Patent"), "");
  // The display name and type are the ones the listing uses.
  const tower = entries.find((entry) => entry.itemKey === "BLD_WaterTower_Patent");
  assert.equal(tower.displayName, researchDisplayName("BLD_WaterTower_Patent"));
  assert.equal(tower.type, "Building");
});

test("no research tab, category or product group says Polar", () => {
  for (const entry of researchTabEntries()) {
    assert.doesNotMatch(`${researchTab(entry.itemKey)} ${researchCategory(entry.itemKey)} ${researchProductGroup(entry.itemKey, entry.category)}`, /polar/i);
  }
});

test("schematic catalog helpers map item schematics to crafting recipes", () => {
  assert.equal(schematicRecipeId("HealthPackSchematic"), "HealthPackRecipe");
  assert.equal(schematicRecipeId("Bloodsack_Unique_Durable_02_Schematic"), "Bloodsack_Unique_Durable_02_Recipe");
  assert.equal(schematicRecipeId("Schematic_UniqueBattleRifle"), "UniqueBattleRifleRecipe");
  assert.equal(schematicRecipeId("NPE_ScrapMetalKnife_Schematic"), "ScrapMetalKnifeRecipe");
  assert.deepEqual(craftingRecipeCatalogRows([
    { id: "HealthPackSchematic", name: "Healkit", category: "schematics" },
    { id: "WaterCistern_Patent", name: "Water Cistern Patent", category: "buildings" }
  ]), [
    {
      recipeId: "HealthPackRecipe",
      itemId: "HealthPackSchematic",
      displayName: "Healkit",
      category: "Essentials",
      source: "Schematics",
      qualityLevel: 0
    },
    {
      recipeId: "WaterCistern_Patent",
      itemId: "WaterCistern_Patent",
      displayName: "Water Cistern Patent",
      category: "Water Discipline",
      source: "Building Patents",
      qualityLevel: 0
    }
  ]);
});

test("validation helpers reject unsafe identifiers", () => {
  assert.equal(validateRecipeId("Crafting_Recipe-01"), "Crafting_Recipe-01");
  assert.equal(validateResearchKey("RCP_Item+01"), "RCP_Item+01");
  assert.equal(validateTemplateId("/Game/Dune/Item:01"), "/Game/Dune/Item:01");
  assert.equal(validateMapName("Survival_1:2"), "Survival_1:2");
  assert.throws(() => validateRecipeId("bad recipe"));
  assert.throws(() => validateResearchKey("bad/value"));
  assert.throws(() => validateTemplateId("bad value"));
  assert.throws(() => validateMapName("bad/value"));
});

test("faction and repair helpers keep mutation math predictable", () => {
  assert.equal(factionIdByName("Atreides"), 1);
  assert.equal(factionIdByName("Unknown"), 0);
  assert.deepEqual([...factionTierBumps(["Faction.Atreides.Tier2", "Faction.Harkonnen.Tier0"])], [["Atreides", 250]]);
  assert.equal(factionReputationEstimatedRank(0), 0);
  assert.equal(factionReputationEstimatedRank(99), 0);
  assert.equal(factionReputationEstimatedRank(100), 1);
  assert.equal(factionReputationEstimatedRank(5200), 12);
  assert.equal(factionReputationEstimatedRank(12474), 20);
  assert.equal(factionProgressionRankLimit(["Faction.Atreides.Tier0", "Faction.Atreides.Tier4"], "Atreides"), 4);
  assert.equal(factionProgressionRankLimit(["Faction.Atreides.Tier5"], "Atreides"), null);
  assert.deepEqual(factionProgressionRepairPlan(
    ["Faction.Atreides.Tier2"],
    "Atreides",
    [
      "DA_FQ_ClimbTheRanks.Rank5To20.CompleteLandsraadMission.CompleteOnboardingJourney1",
      "DA_FQ_ClimbTheRanks.Rank5To20.CraftAugmentation.CompleteOnboardingJourney2"
    ]
  ), {
    earnedTier: 5,
    currentTier: 2,
    missingTags: ["Faction.Atreides.Tier0", "Faction.Atreides.Tier1", "Faction.Atreides.Tier3", "Faction.Atreides.Tier4", "Faction.Atreides.Tier5"],
    evidenceNodeIds: [
      "DA_FQ_ClimbTheRanks.Rank5To20.CompleteLandsraadMission.CompleteOnboardingJourney1",
      "DA_FQ_ClimbTheRanks.Rank5To20.CraftAugmentation.CompleteOnboardingJourney2"
    ]
  });
  assert.equal(repairTarget({ MaxDurability: 100, CurrentDurability: 40, DecayedDurability: 10 }), 100);
  assert.equal(repairTarget({ MaxDurability: 100, CurrentDurability: 100, DecayedDurability: 100 }), 0);
  assert.equal(tutorialStatus(2), "Complete");
});
