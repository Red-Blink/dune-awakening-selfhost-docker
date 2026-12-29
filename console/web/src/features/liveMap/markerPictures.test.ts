import { describe, expect, it } from "vitest";
import css from "../../styles.css?raw";
import { liveMapData } from "../../../preview/data/liveMap";

// Every marker type the Console's live map can draw (what dune.markers can hold for its categories,
// matched by POI_CATEGORY_PATTERNS in api/src/duneDb.js, plus the Polar Sink file markers) must either
// show a picture or be listed in NO_PICTURE with the reason. A picture is a literal url() rule in
// styles.css whose file exists in public/images/maps; nothing else requests those files.
// The list is the game's FullscreenMapMarkers table as of game update 1.6.0 (101 types), so a type the
// game adds later has to be added here, with its picture or its reason, when the table is next read.
const MARKER_TYPES: Record<string, string[]> = {
  poi: ["EcoLab", "Cave", "Shipwreck", "TradingPost", "Sietch", "Vendor", "SurvivalVendor", "SpiceVendor", "VehicleVendor", "ResourceVendor", "WeaponsVendor", "StructureVendor", "LandsraadVendor", "BarkeepVendor", "AtreidesVendor", "HarkonnenVendor", "CHOAMExchange", "ImperialConsulate", "TaxiService", "Bank", "DuncansDojo", "AtreidesLandsraadVendor", "HarkonnenLandsraadVendor", "Dungeon", "PolarCave", "ExplorationPointOfInterest", "HeatSource"],
  flora: ["BrittleBush", "PrimroseField", "SaguaroSeed"],
  ore: ["RhyoliteOre", "RhyolitePickup", "GraniteOre", "GranitePickup", "BasaltOre", "BasaltPickup", "AzuriteOre", "AzuritePickup", "MagnetiteOre", "MagnetitePickup", "BauxiteOre", "BauxitePickup", "DolomiteRock", "DolomitePickup", "JasmiumOre", "JasmiumPickup", "ErythriteOre", "ErythritePickup", "Lore", "StravidiumOre", "StravidiumPickup", "TitaniumOre", "TitaniumPickup", "IrradiatedParts", "SalvagedPlastic", "GlacialIce"],
  scrap: ["FuelCellWreckage", "FuelCellPart", "ScrapMetalWreckage", "ScrapMetalPart", "ScrapElectronicsWreckage", "ScrapElectronicsPart"],
  enemy: ["EnemyOutpost", "EnemyCamp", "EnemyLaborOutpost"],
  fortress: ["AtreidesFortress", "HarkonnenFortress"],
  hazard: ["Hazard_Quicksand", "Hazard_Drumsand", "Hazard_Radiation", "Hazard_Fire", "Hazard_Poison"],
  trainer: ["TrainerSwordmaster", "TrainerTrooper", "TrainerMentat", "TrainerBeneGesserit", "TrainerPlanetologist"],
  house_representative: ["HouseRepresentativeAlexin", "HouseRepresentativeArgosaz", "HouseRepresentativeDyvetz", "HouseRepresentativeEcaz", "HouseRepresentativeHagal", "HouseRepresentativeHurata", "HouseRepresentativeImota", "HouseRepresentativeKenola", "HouseRepresentativeLindaren", "HouseRepresentativeMaros", "HouseRepresentativeMikarrol", "HouseRepresentativeMoritani", "HouseRepresentativeMutelli", "HouseRepresentativeNovebruns", "HouseRepresentativeOrdos", "HouseRepresentativeRichese", "HouseRepresentativeSor", "HouseRepresentativeSpinette", "HouseRepresentativeTaligari", "HouseRepresentativeThorvald", "HouseRepresentativeTseida", "HouseRepresentativeVarota", "HouseRepresentativeVernius", "HouseRepresentativeWallach", "HouseRepresentativeWayku", "HouseRepresentativeWydras"]
};

// Marker types that stay a plain colour dot on purpose: type -> reason. Empty today: every type has a game texture.
const NO_PICTURE: Record<string, string> = {};

const MAP_FILES = new Set(Object.keys(import.meta.glob("../../../public/images/maps/*")).map((path) => path.split("/").pop() as string));

const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
const pictureBySelector = new Map<string, string>();
for (const rule of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const file = /url\("\/images\/maps\/([^"]+)"\)/.exec(rule[2])?.[1];
  if (!file) continue;
  for (const selector of rule[1].split(",")) pictureBySelector.set(selector.trim(), file);
}

const pictureFile = (category: string, type: string): string | undefined =>
  pictureBySelector.get(`.live-map-marker.subtype-${type.toLowerCase()}`) ?? pictureBySelector.get(`.live-map-marker.marker-${category}`);

const allTypes = Object.entries(MARKER_TYPES).flatMap(([category, types]) => types.map((type) => ({ category, type })));

describe("live map marker pictures", () => {
  it("distinguishes active wrecks from fixed shipwreck POIs on the map and legend", () => {
    const file = pictureBySelector.get(".live-map-marker.marker-shipwreck_active");
    expect(file).toBe("active-shipwreck.svg");
    expect(file).not.toBe(pictureFile("poi", "Shipwreck"));
    expect(pictureBySelector.get(".live-map-legend-dot.marker-shipwreck_active")).toBe(file);
  });

  it("lists each marker type once", () => {
    expect(new Set(allTypes.map((entry) => entry.type.toLowerCase())).size).toBe(allTypes.length);
  });

  it("every url() in the stylesheet that points into images/maps names a file that exists", () => {
    expect(pictureBySelector.size).toBeGreaterThan(100);
    const missing = [...new Set(pictureBySelector.values())].filter((file) => !MAP_FILES.has(file));
    expect(missing).toEqual([]);
  });

  it("every marker type has a picture rule whose file exists, or is on the no-picture list with a reason", () => {
    const failures: string[] = [];
    for (const { category, type } of allTypes) {
      const file = pictureFile(category, type);
      if (NO_PICTURE[type]) continue;
      if (!file) failures.push(`${type}: no picture rule and not on the no-picture list`);
      else if (!MAP_FILES.has(file)) failures.push(`${type}: ${file} does not exist`);
    }
    expect(failures).toEqual([]);
  });

  it("the public preview's sample markers use only marker types the game has", () => {
    const known = new Set(allTypes.map(({ category, type }) => `${category}/${type.toLowerCase()}`));
    const samples = ["HaggaBasin", "DeepDesert", "PolarCap"].flatMap((map) => (liveMapData(
      new URL(`https://try.example/api/map/markers?map=${map}`)) as { rows: { type: string; subtype?: string }[] }).rows)
      .filter((row) => row.type in MARKER_TYPES);
    expect(samples.length).toBeGreaterThan(0);
    const madeUp = samples.map((row) => `${row.type}/${String(row.subtype).toLowerCase()}`).filter((key) => !known.has(key));
    expect([...new Set(madeUp)]).toEqual([]);
  });

  it("keeps the no-picture list honest: real types, a reason each, and no picture rule behind them", () => {
    for (const [type, reason] of Object.entries(NO_PICTURE)) {
      const entry = allTypes.find((candidate) => candidate.type === type);
      expect(entry, `${type} is not a known marker type`).toBeDefined();
      expect(reason.trim().length, `${type} needs a reason`).toBeGreaterThan(10);
      expect(pictureFile(entry!.category, type), `${type} has a picture now: remove it from the list`).toBeUndefined();
    }
  });

  it("gives the map marker and the legend dot of every type the same picture", () => {
    for (const { category, type } of allTypes) {
      if (!pictureBySelector.has(`.live-map-marker.subtype-${type.toLowerCase()}`)) continue;
      expect(pictureBySelector.get(`.live-map-legend-dot.subtype-${type.toLowerCase()}`), `${type} legend dot`).toBe(pictureFile(category, type));
    }
  });
});
