import { describe, expect, it } from "vitest";
import adminVehicles from "../../../../../runtime/data/admin-vehicles.json";
import { decreePicture, decreePictureMap, housePicture, housePictureMap, placeablePicture, placeablePictureMap, specializationPicture, specializationPictureMap, vehiclePicture, vehiclePictureMap, type GamePictureMap } from "./index";

// Keys only (the files themselves are never loaded): the path of every picture the Console ships
// for these views, relative to this file, plus the two cargo-container item pictures that the
// vehicle map reuses.
const shipped = new Set(Object.keys(import.meta.glob([
  "../../../public/images/{vehicles,placeables,landsraad,specialization}/**/*.png",
  "../../../public/images/items/*ContainerVehicle.png"
], { query: "?url" })).map((path) => path.replace("../../../public/images/", "")));

function expectEveryFileExists(map: GamePictureMap) {
  for (const [key, entry] of Object.entries(map)) {
    expect(entry.texture, key).toMatch(/\S/);
    expect(shipped.has(entry.file), `${key} -> ${entry.file}`).toBe(true);
  }
}

describe("vehicle pictures", () => {
  it("ships every mapped file", () => {
    expect(Object.keys(vehiclePictureMap).length).toBeGreaterThan(0);
    expectEveryFileExists(vehiclePictureMap);
  });

  it("resolves a type to its picture and nothing else", () => {
    expect(vehiclePicture("Sandbike")).toBe("/images/vehicles/T_UI_IconVehCHSandBikeR_D.png");
    expect(vehiclePicture(" Buggy ")).toBe("/images/vehicles/T_UI_IconVehCHBuggyR_D.png");
    expect(vehiclePicture("Hovercraft")).toBeNull();
    expect(vehiclePicture("constructor")).toBeNull();
    expect(vehiclePicture("")).toBeNull();
    expect(vehiclePicture(undefined)).toBeNull();
    expect(vehiclePicture(42)).toBeNull();
  });

  it("covers every vehicle in the spawn catalog", () => {
    // The Vehicles page shows the type the API derives from the actor class:
    // VEHICLE_TYPE_MAP in console/api/src/duneDb.js, else the class name without its path.
    const labelByMatch: [string, string][] = [
      ["lightornithopter", "Scout Ornithopter"], ["mediumornithopter", "Assault Ornithopter"],
      ["transportornithopter", "Carrier Ornithopter"], ["sandcrawler", "Sandcrawler"],
      ["sandbike", "Sandbike"], ["buggy", "Buggy"], ["tank", "Battle Tank"]
    ];
    expect(adminVehicles.length).toBe(10);
    for (const vehicle of adminVehicles) {
      const lower = vehicle.actor_class.toLowerCase();
      const mapped = labelByMatch.find(([match]) => lower.includes(match));
      const type = mapped ? mapped[1] : vehicle.actor_class.replace(/^.*\//, "").replace(/\..*$/, "");
      expect(vehiclePicture(type), `${vehicle.id} (${type})`).not.toBeNull();
    }
  });
});

describe("placeable pictures", () => {
  it("ships every mapped file", () => {
    expect(Object.keys(placeablePictureMap).length).toBeGreaterThan(0);
    expectEveryFileExists(placeablePictureMap);
  });

  it("resolves a building type, in any letter case, and nothing else", () => {
    expect(placeablePicture("spicesilo_placeable")).toBe("/images/placeables/T_UI_IconPlacEnvPropNeutCrateSpice01_D.png");
    expect(placeablePicture("SpiceSilo_Placeable")).toBe("/images/placeables/T_UI_IconPlacEnvPropNeutCrateSpice01_D.png");
    // Both spellings of a 1.6.0 building show the same picture.
    expect(placeablePicture("c4icerefinery_placeable")).toBe(placeablePicture("icerefinery_placeable"));
    expect(placeablePicture("developer_storagecontainer_placeable")).toBeNull();
    expect(placeablePicture("toString")).toBeNull();
    expect(placeablePicture(undefined)).toBeNull();
  });
});

describe("Landsraad pictures", () => {
  it("ships every mapped house and decree file", () => {
    expectEveryFileExists(housePictureMap);
    expectEveryFileExists(decreePictureMap);
  });

  it("has all 25 houses and all 15 decrees of the game tables", () => {
    expect(Object.keys(housePictureMap)).toHaveLength(25);
    expect(Object.keys(decreePictureMap)).toHaveLength(15);
    for (const key of Object.keys(housePictureMap)) expect(key).toMatch(/^DA_House[A-Za-z]+$/);
  });

  it("resolves the saved house and decree ids and nothing else", () => {
    // The game's own spelling: the Mikkarol data asset points at the Mikarrol texture.
    expect(housePicture("DA_HouseMikkarol")).toBe("/images/landsraad/houses/T_UI_IconsLandsraadFactionHouseMikarrol_D.png");
    expect(housePicture("DA_HouseAtreides")).toBeNull();
    expect(housePicture("")).toBeNull();
    expect(decreePicture("SpecialVendorActive_Armor")).toBe("/images/landsraad/decrees/T_UI_Landsraad_Decree_Special_Armor_Vendor_D.png");
    // The generic vendor row has no game table row, hence no picture.
    expect(decreePicture("SpecialVendorActive")).toBeNull();
    expect(decreePicture(null)).toBeNull();
  });
});

describe("specialization pictures", () => {
  it("ships every mapped file", () => {
    expectEveryFileExists(specializationPictureMap);
  });

  it("covers the five track types of the game's specialization enum", () => {
    // dune.specializationtracktype; the same five the API falls back to (duneDb.js).
    for (const track of ["Combat", "Crafting", "Exploration", "Gathering", "Sabotage"]) {
      expect(specializationPicture(track), track).toBe(`/images/specialization/T_UI_IconSpecialization_Path_${track}_D.png`);
    }
    expect(specializationPicture("Trooper")).toBeNull();
    expect(specializationPicture(undefined)).toBeNull();
  });
});
