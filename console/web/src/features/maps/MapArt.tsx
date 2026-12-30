import { useFloatingFrame } from "../../skins/frame";
import { WorldArt } from "./WorldArt";
import arrakeen from "./art/arrakeen.webp";
import carthag from "./art/carthag.webp";
import cavern from "./art/cavern.webp";
import canyon from "./art/canyon.webp";
import deepDesert from "./art/deep-desert.webp";
import ecolab from "./art/ecolab.webp";
import facility from "./art/facility.webp";
import haggaBasin from "./art/hagga-basin.webp";
import harkoVillage from "./art/harko-village.webp";
import hephaestus from "./art/hephaestus.webp";
import interior from "./art/interior.webp";
import orbital from "./art/orbital.webp";
import outpost from "./art/outpost.webp";
import overland from "./art/overland.webp";
import polarSink from "./art/polar-sink.webp";
import quarry from "./art/quarry.webp";
import shipwreck from "./art/shipwreck.webp";
import sietch from "./art/sietch.webp";
import testingStation from "./art/testing-station.webp";
import zanovar from "./art/zanovar.webp";

// Original landscape illustrations. Variant encounters at the same kind of site
// share a view, e.g. the entrance to the Imperial Testing Stations.
const ART: Readonly<Record<string, string>> = {
  survival_1: haggaBasin,
  haggabasin: haggaBasin,
  deepdesert_1: deepDesert,
  deepdesert: deepDesert,
  overmap: overland,
  overland,
  sh_arrakeen: arrakeen,
  arrakeen,
  sh_harkovillage: harkoVillage,
  harkovillage: harkoVillage,
  polarcap_1: polarSink,
  polarcap: polarSink,
  polarsink: polarSink,

  cb_dungeon_thefacility: facility,
  facilitydungeon: facility,
  cb_dungeon_thepit: quarry,
  cb_dungeon_hephaestus: hephaestus,
  cb_dungeon_oldcarthag: carthag,
  cb_halloween_event_shipwreck_01: shipwreck,
  halloween2026shipwreck: shipwreck,
  cb_ecolab_bronze_green_024: testingStation,
  cb_ecolab_bronze_green_089: testingStation,
  cb_ecolab_bronze_green_136: testingStation,
  cb_ecolab_bronze_green_152: testingStation,
  cb_ecolab_bronze_green_195: testingStation,
  cb_overland_m_01: shipwreck,
  cb_overland_s_04: cavern,
  cb_overland_s_06: canyon,
  cb_overland_s_07: carthag,
  cb_overland_s_08: canyon,

  cb_story_banditfortress01: outpost,
  cb_story_destroyedzanovar: zanovar,
  cb_story_orbitalmonitor: orbital,
  cb_arrakis_story_paranoid_prayerroom: interior,
  cb_arrakis_story_glutton_diningroom: interior,
  cb_arrakis_generic_sietch_room: sietch,
  story_artofkanly: harkoVillage,
  story_heighlinerdungeon: orbital,
  cb_story_hephaestus: hephaestus,
  cb_story_waterfatmanor: interior,
  cb_story_ecolab_carthag: carthag,
  story_procesverbal: interior,
  dlc_story_lostharvest_ecolaba: ecolab,
  dlc_story_lostharvest_ecolabb: ecolab,
  dlc_story_lostharvest_forgottenlab: ecolab,
  story_faction_outpost_atre: outpost,
  story_faction_outpost_hark: outpost,
  sietchtabr: sietch,
  standalone_story_sietchtabr: sietch
};

export function hasMapArt(mapId: string) {
  return Object.hasOwn(ART, mapId.trim().toLowerCase());
}

export function MapArt({ mapId }: { mapId: string }) {
  const floating = useFloatingFrame();
  if (floating) return <WorldArt mapId={mapId} />;
  if (!hasMapArt(mapId)) return null;
  return <span className="sp-maps-art">
    <img src={ART[mapId.trim().toLowerCase()]} alt="" loading="lazy" decoding="async" />
  </span>;
}
