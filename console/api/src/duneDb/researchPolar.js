// Research entries of the Polar tab of the Research screen (game 1.6.0.0, Polar Cap).
//
// The game's tech-tree data does not name the tab a node belongs to, so this table is the rule that reproduces the
// tab's 40 cards (Water Discipline 2, Combat 2, Construction 11, Exploration 2, Vehicles 23; a group node is one
// card and its member recipes are the stack on it). Keys are the ItemKey values a character stores in
// TechKnowledgePlayerComponent: RCP_<recipe id>, BLD_<building>_Patent, or a group's asset name (DA_GRP_...).
// The cards that the tech-tree data could not settle (the Insulated Stillsuit group, the two Exploration consumables) were
// checked against the hover cards in the game.
const POLAR_RESEARCH = {
  "Water Discipline": [
    "BLD_WaterTower_Patent",
    "DA_GRP_ExplorationSuit_Choam_06",
    "RCP_ExplorationSuit_Choam_06_Boots_Recipe",
    "RCP_ExplorationSuit_Choam_06_Gloves_Recipe",
    "RCP_ExplorationSuit_Choam_06_Mask_Recipe",
    "RCP_ExplorationSuit_Choam_06_Top_Recipe"
  ],
  "Combat": [
    "DA_GRP_Insulated_Combat_Choam_Heavy06",
    "DA_GRP_Insulated_Combat_Choam_Light06",
    "RCP_Insulated_Combat_Choam_Heavy06_Bottom_Recipe",
    "RCP_Insulated_Combat_Choam_Heavy06_Gloves_Recipe",
    "RCP_Insulated_Combat_Choam_Heavy06_Helmet_Recipe",
    "RCP_Insulated_Combat_Choam_Heavy06_Shoes_Recipe",
    "RCP_Insulated_Combat_Choam_Heavy06_Top_Recipe",
    "RCP_Insulated_Combat_Choam_Light06_Boots_Recipe",
    "RCP_Insulated_Combat_Choam_Light06_Bottom_Recipe",
    "RCP_Insulated_Combat_Choam_Light06_Gloves_Recipe",
    "RCP_Insulated_Combat_Choam_Light06_Helmet_Recipe",
    "RCP_Insulated_Combat_Choam_Light06_Top_Recipe"
  ],
  "Construction": [
    "BLD_AmmoContainer_Patent",
    "BLD_ComponentsContainer_Patent",
    "BLD_FastRefinery_Patent",
    "BLD_IceRefinery_Patent",
    "BLD_IsotopeGenerator_Patent",
    "BLD_MedicalContainer_Patent",
    "BLD_OreContainer_Patent",
    "BLD_PolarFabricator_Patent",
    "BLD_SandContainer_Patent",
    "BLD_SchematicContainer_Patent",
    "BLD_SuperCooler_Patent"
  ],
  "Exploration": [
    "RCP_B1C4_Unique_Consumable_Recipe",
    "RCP_B1C4_Unique_Consumable_T2_Recipe"
  ],
  "Vehicles": [
    "DA_GRP_ChromiumBuggy",
    "DA_GRP_ChromiumSandbike",
    "RCP_BuggyBoost_7_Recipe",
    "RCP_BuggyChassis_7_Recipe",
    "RCP_BuggyEngine_7_Recipe",
    "RCP_BuggyGenerator_PolarCap_6_Recipe",
    "RCP_BuggyHullBackExtra_7_Recipe",
    "RCP_BuggyHullBack_7_Recipe",
    "RCP_BuggyHullFront_7_Recipe",
    "RCP_BuggyHullFront_Insulated_6_Recipe",
    "RCP_BuggyInventory_7_Recipe",
    "RCP_BuggyLocomotion_7_Recipe",
    "RCP_BuggyMining_Polarcap_6_Recipe",
    "RCP_BuggyWaterStorage_1_Recipe",
    "RCP_OrnithopterLightGenerator_PolarCap_6_Recipe",
    "RCP_OrnithopterLightHullFront_Insulated_6_Recipe",
    "RCP_OrnithopterLightWaterStorage_1_Recipe",
    "RCP_OrnithopterMediumGenerator_PolarCap_6_Recipe",
    "RCP_OrnithopterMediumHullFront_Insulated_6_Recipe",
    "RCP_OrnithopterMediumWaterStorage_1_Recipe",
    "RCP_OrnithopterTransportGenerator_PolarCap_6_Recipe",
    "RCP_OrnithopterTransportHullFront_Insulated_6_Recipe",
    "RCP_SandbikeBoost_7_Recipe",
    "RCP_SandbikeChassis_7_Recipe",
    "RCP_SandbikeEngine_7_Recipe",
    "RCP_SandbikeGenerator_PolarCap_6_Recipe",
    "RCP_SandbikeHull_7_Recipe",
    "RCP_SandbikeHull_Insulated_6_Recipe",
    "RCP_SandbikeInventory_7_Recipe",
    "RCP_SandbikeLocomotion_7_Recipe",
    "RCP_SandbikeScanner_7_Recipe",
    "RCP_TreadwheelGenerator_PolarCap_6_Recipe",
    "RCP_TreadwheelHull_Insulated_6_Recipe"
  ]
};

export const POLAR_RESEARCH_CATEGORIES = Object.keys(POLAR_RESEARCH);

const POLAR_RESEARCH_BY_KEY = new Map(
  Object.entries(POLAR_RESEARCH).flatMap(([category, keys]) => keys.map((key) => [key, category]))
);

export function polarResearchCategory(itemKey) {
  return POLAR_RESEARCH_BY_KEY.get(String(itemKey || "")) || "";
}

export function polarResearchKeys() {
  return [...POLAR_RESEARCH_BY_KEY.keys()];
}
