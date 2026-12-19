// Map chat is routed by the game's region name, which differs from the server
// map name stored in dune.world_partition.
const REGION_ALIASES = { Survival_1: "HaggaBasin", Overmap: "Overland", DeepDesert_1: "DeepDesert", SH_Arrakeen: "Arrakeen", SH_HarkoVillage: "HarkoVillage" };

export function mapChatRegionForServerMap(map) {
  const value = String(map || "").trim();
  return REGION_ALIASES[value] || value.replace(/^SH_/, "").replace(/^CB_Story_/, "").replace(/^CB_Dungeon_/, "").replace(/^DLC_Story_/, "");
}
