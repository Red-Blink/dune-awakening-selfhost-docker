// The Water Discipline tab of the Research screen (game 1.6.0.0, Polar Cap).
//
// The game's Research screen has a tab named Water Discipline (one icon between Vehicles and Augments) with the sections
// Water Discipline, Combat, Construction, Exploration and Vehicles. The game's tech-tree data does not name the tab a node
// belongs to, so this table is the rule that reproduces the tab's 40 cards (Water Discipline 2, Combat 2, Construction 11,
// Exploration 2, Vehicles 23; a group node is one card and its member recipes are the stack on it). Keys are the ItemKey
// values a character stores in TechKnowledgePlayerComponent: RCP_<recipe id>, BLD_<building>_Patent, or a group's asset name
// (DA_GRP_...). The cards that the tech-tree data could not settle (the Insulated Stillsuit group, the two Exploration
// consumables) were checked against the hover cards in the game.
//
// The category of a key and the page's display data come from here. The stack members below also decide which pieces the
// group unlock (unlockResearchGroup) writes; each piece is still bought through its own key and the game-lock rule.
const TAB_ENTRIES_BY_CATEGORY = {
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

// The tab is named like the game's tab. The console's main category of the same name (Water Discipline) is a different thing;
// the tab's entries keep their own category (the section they are drawn under) and are not counted under the main buttons.
export const RESEARCH_TAB_NAME = "Water Discipline";

// The sections of the tab, in the game's order.
export const RESEARCH_TAB_SECTIONS = Object.keys(TAB_ENTRIES_BY_CATEGORY);

// What the research listing sends so the page needs no copy of it: the tab's name and its sections in the game's order.
export function researchTabInfo() {
  return { name: RESEARCH_TAB_NAME, sections: [...RESEARCH_TAB_SECTIONS] };
}

const CATEGORY_BY_KEY = new Map(
  Object.entries(TAB_ENTRIES_BY_CATEGORY).flatMap(([category, keys]) => keys.map((key) => [key, category]))
);

// The stacks of the tab: a group node is one card of the game's tab and its member recipes are the stack on it, so the page
// draws the group and not its members. The members are the recipes the group node lists (m_GroupNodes in the pak).
const STACK_MEMBERS = {
  DA_GRP_ChromiumBuggy: ["RCP_BuggyChassis_7_Recipe", "RCP_BuggyEngine_7_Recipe", "RCP_BuggyHullBack_7_Recipe", "RCP_BuggyHullBackExtra_7_Recipe", "RCP_BuggyHullFront_7_Recipe", "RCP_BuggyLocomotion_7_Recipe"],
  DA_GRP_ChromiumSandbike: ["RCP_SandbikeChassis_7_Recipe", "RCP_SandbikeEngine_7_Recipe", "RCP_SandbikeHull_7_Recipe", "RCP_SandbikeLocomotion_7_Recipe"],
  DA_GRP_ExplorationSuit_Choam_06: ["RCP_ExplorationSuit_Choam_06_Top_Recipe", "RCP_ExplorationSuit_Choam_06_Boots_Recipe", "RCP_ExplorationSuit_Choam_06_Gloves_Recipe", "RCP_ExplorationSuit_Choam_06_Mask_Recipe"],
  DA_GRP_Insulated_Combat_Choam_Heavy06: ["RCP_Insulated_Combat_Choam_Heavy06_Top_Recipe", "RCP_Insulated_Combat_Choam_Heavy06_Shoes_Recipe", "RCP_Insulated_Combat_Choam_Heavy06_Bottom_Recipe", "RCP_Insulated_Combat_Choam_Heavy06_Gloves_Recipe", "RCP_Insulated_Combat_Choam_Heavy06_Helmet_Recipe"],
  DA_GRP_Insulated_Combat_Choam_Light06: ["RCP_Insulated_Combat_Choam_Light06_Top_Recipe", "RCP_Insulated_Combat_Choam_Light06_Boots_Recipe", "RCP_Insulated_Combat_Choam_Light06_Bottom_Recipe", "RCP_Insulated_Combat_Choam_Light06_Gloves_Recipe", "RCP_Insulated_Combat_Choam_Light06_Helmet_Recipe"]
};

const GROUP_BY_MEMBER = new Map(
  Object.entries(STACK_MEMBERS).flatMap(([group, members]) => members.map((member) => [member, group]))
);

// The section (category) of an entry of the tab, or "" for an entry that is not on the tab.
export function researchTabCategory(itemKey) {
  return CATEGORY_BY_KEY.get(String(itemKey || "")) || "";
}

export function researchTabKeys() {
  return [...CATEGORY_BY_KEY.keys()];
}

// The group node whose stack an entry belongs to, or "" when the entry is a card of its own.
export function researchStackOf(itemKey) {
  return GROUP_BY_MEMBER.get(String(itemKey || "")) || "";
}

export function researchStackGroups() {
  return Object.keys(STACK_MEMBERS);
}

// The member keys of a group card of the tab, in the table order; [] for a key that is not one of its groups.
export function researchStackMembers(group) {
  return Object.hasOwn(STACK_MEMBERS, group) ? [...STACK_MEMBERS[group]] : [];
}
