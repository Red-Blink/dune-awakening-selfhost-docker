// Map categories and friendly names for server-side messages (webhooks).
// The names mirror console/web/src/features/maps/mapNames.ts; keep them in step.

export const MAP_CATEGORIES = ["landsraad", "dungeon", "story", "deepDesert", "polarSink", "socialHub", "overland", "event", "other"];

export const MAP_CATEGORY_LABELS = Object.freeze({
  landsraad: "Landsraad",
  dungeon: "Dungeon",
  story: "Story",
  deepDesert: "Deep Desert",
  polarSink: "Polar Sink",
  socialHub: "Social Hub",
  overland: "Overland",
  event: "Event",
  other: "Other"
});

// The two overmap Landsraad activities (runtime/scripts/landsraad-instance-cleanup.sh).
const LANDSRAAD_MAPS = new Set(["cb_overland_s_07", "cb_overland_s_08"]);

export function mapCategory(map) {
  const id = String(map || "").trim().toLowerCase();
  if (LANDSRAAD_MAPS.has(id)) return "landsraad";
  if (id.startsWith("deepdesert")) return "deepDesert";
  if (id === "polarcap_1") return "polarSink";
  if (id.startsWith("sh_")) return "socialHub";
  if (id.includes("halloween") || id.includes("_event_")) return "event";
  if (id.startsWith("cb_dungeon_") || id.startsWith("cb_ecolab_") || id.includes("dungeon")) return "dungeon";
  // SietchTabr is the game map name; its service id (Standalone_Story_SietchTabr) already matches "story".
  if (id.includes("story") || id === "sietchtabr") return "story";
  if (id.startsWith("cb_overland_") || id === "overmap" || id === "overland") return "overland";
  return "other";
}

export const FRIENDLY_NAMES = Object.freeze({
  survival_1: "Hagga Basin",
  overmap: "Overland",
  sh_arrakeen: "Arrakeen",
  sh_harkovillage: "Harko Village",
  deepdesert_1: "Deep Desert",
  polarcap_1: "Polar Sink",
  cb_dungeon_thefacility: "The Facility",
  facilitydungeon: "The Facility",
  cb_ecolab_bronze_green_089: "Radiation Lab",
  cb_ecolab_bronze_green_152: "Electricity Lab",
  cb_ecolab_bronze_green_024: "Darkness",
  cb_ecolab_bronze_green_195: "Poison Lab",
  cb_ecolab_bronze_green_136: "Fire Lab",
  cb_dungeon_thepit: "The Old Quarry",
  cb_dungeon_hephaestus: "Wreck of Hephaestus",
  cb_dungeon_oldcarthag: "Ruins of Old Carthag",
  cb_halloween_event_shipwreck_01: "Wreck of the Hieronymus",
  cb_overland_m_01: "Wreck of the Tyche",
  cb_overland_s_04: "Blushing Cavern",
  cb_overland_s_06: "Smugglers Run",
  cb_overland_s_07: "Ruins of Tsimpo",
  cb_overland_s_08: "Wind Pass",
  cb_story_banditfortress01: "The Broodworks",
  cb_story_destroyedzanovar: "Arrakeen Spaceport & Zanovar",
  cb_story_orbitalmonitor: "Sardaukar Orbital Monitor",
  cb_arrakis_story_paranoid_prayerroom: "Place of Contemplation",
  cb_arrakis_story_glutton_diningroom: "The Glutton's Dining Room",
  cb_arrakis_generic_sietch_room: "Sietch Talab",
  story_artofkanly: "New Carthag",
  story_heighlinerdungeon: "Fallen Light",
  cb_story_hephaestus: "Wreck of Hephaestus",
  cb_story_waterfatmanor: "The Water Fat",
  cb_story_ecolab_carthag: "Old Carthag",
  story_procesverbal: "Proces Verbal Private Room",
  dlc_story_lostharvest_ecolaba: "Lost Harvest Ecolab A",
  dlc_story_lostharvest_ecolabb: "Lost Harvest Ecolab B",
  dlc_story_lostharvest_forgottenlab: "Lost Harvest Forgotten Lab",
  story_faction_outpost_atre: "Arsunt Garrison (Atreides)",
  story_faction_outpost_hark: "Arsunt Garrison (Harkonnen)",
  sietchtabr: "Sietch Tabr",
  standalone_story_sietchtabr: "Sietch Tabr"
});

export function friendlyMapName(map) {
  const raw = String(map || "").trim();
  const key = raw.toLowerCase();
  // Own-property check: a map id such as "constructor" must not resolve to an inherited function.
  return (Object.hasOwn(FRIENDLY_NAMES, key) ? FRIENDLY_NAMES[key] : "") || raw || "Unknown map";
}
