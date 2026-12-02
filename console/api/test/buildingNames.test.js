import test from "node:test";
import assert from "node:assert/strict";
import { resolveBuildingDisplayName } from "../src/duneDb.js";

// The fallback would turn FastRefinery into "Fast Refinery"; the patent in the
// item catalog (and the in-game build menu) calls it "Rapid Refinery".
test("1.6.0 placeables resolve to their in-game names, under both asset spellings", () => {
  const expected = {
    IceRefinery_Placeable: "Ice Refinery",
    C4IceRefinery_Placeable: "Ice Refinery",
    FastRefinery_Placeable: "Rapid Refinery",
    C4FastRefinery_Placeable: "Rapid Refinery",
    PolarFabricator_Placeable: "Polar Fabricator",
    C4PolarFabricator_Placeable: "Polar Fabricator",
    IsotopeGenerator_Placeable: "Isotope Generator",
    C4IsotopeGenerator_Placeable: "Isotope Generator",
    SuperCooler_Placeable: "Industrial Cooling System",
    C4SuperCooler_Placeable: "Industrial Cooling System",
    WaterTower_Placeable: "Water Tower",
    B1C4_WaterTower_Placeable: "Water Tower"
  };
  for (const [type, name] of Object.entries(expected)) assert.equal(resolveBuildingDisplayName(type), name, type);
});
