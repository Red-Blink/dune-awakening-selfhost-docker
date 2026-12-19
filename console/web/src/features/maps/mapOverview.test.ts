import { describe, expect, it } from "vitest";
import { countMapModes, groupMapRows, liveMemoryTotals, mapGroupKey, mapMatchesModeFilter, mapMatchesQuery, mapModeEditable, mapModeTone, mapModeValue, memoryTone } from "./mapOverview";

describe("map overview grouping", () => {
  it.each([
    ["Survival_1", "core"], ["Overmap", "core"],
    ["DeepDesert_1", "worlds"], ["PolarCap_1", "worlds"],
    ["SH_Arrakeen", "hubs"],
    ["CB_Dungeon_ThePit", "dungeons"],
    ["DLC_Story_LostHarvest_EcolabA", "dlc"],
    ["CB_Ecolab_Bronze_Green_089", "ecolab"],
    ["CB_Overland_S_06", "overland"],
    ["CB_Halloween_Event_Shipwreck_01", "events"],
    ["CB_Story_Hephaestus", "story"], ["Story_ArtOfKanly", "story"], ["CB_Arrakis_Generic_Sietch_Room", "story"]
  ])("puts %s in %s", (map, group) => {
    expect(mapGroupKey(map)).toBe(group);
  });

  it("keeps the group order and drops empty groups", () => {
    const groups = groupMapRows([{ map: "CB_Story_Hephaestus" }, { map: "Survival_1" }, { map: "SH_Arrakeen" }]);
    expect(groups.map((group) => group.key)).toEqual(["core", "hubs", "story"]);
  });
});

describe("map run modes", () => {
  it("colours core maps and Sietches like Always On", () => {
    expect(mapModeTone("Core Map")).toBe("active");
    expect(mapModeTone("Always On")).toBe("active");
    expect(mapModeTone("Sietch")).toBe("active");
    expect(mapModeTone("Dynamic")).toBe("dynamic");
    expect(mapModeTone("Overmap Active")).toBe("overmap");
    expect(mapModeTone("Disabled")).toBe("disabled");
  });

  it("maps display modes to their CLI values", () => {
    expect(mapModeValue("Core Map")).toBe("always-on");
    expect(mapModeValue("Overmap Active")).toBe("overmap-active");
    expect(mapModeValue("Disabled")).toBe("disabled");
    expect(mapModeValue("")).toBe("dynamic");
  });

  it("locks core maps and Sietches", () => {
    expect(mapModeEditable("Core Map")).toBe(false);
    expect(mapModeEditable("Sietch")).toBe(false);
    expect(mapModeEditable("Dynamic")).toBe(true);
    expect(mapModeEditable("Always On", "Survival_1")).toBe(false);
    expect(mapModeEditable("Always On", "Overmap")).toBe(false);
    expect(mapModeEditable("Always On", "SH_Arrakeen")).toBe(true);
  });

  it("filters by mode, counting core maps as Always On", () => {
    expect(mapMatchesModeFilter("Core Map", "always-on")).toBe(true);
    expect(mapMatchesModeFilter("Dynamic", "always-on")).toBe(false);
    expect(mapMatchesModeFilter("Disabled", "all")).toBe(true);
    expect(countMapModes([{ mode: "Core Map" }, { mode: "Always On" }, { mode: "Dynamic" }])).toEqual({ all: 3, "always-on": 2, dynamic: 1, "overmap-active": 0, disabled: 0 });
  });

  it("searches the map ID and its friendly name", () => {
    expect(mapMatchesQuery("CB_Dungeon_ThePit", "quarry")).toBe(true);
    expect(mapMatchesQuery("CB_Dungeon_ThePit", "thepit")).toBe(true);
    expect(mapMatchesQuery("CB_Dungeon_ThePit", "arrakeen")).toBe(false);
    expect(mapMatchesQuery("CB_Dungeon_ThePit", "  ")).toBe(true);
  });
});

describe("map memory summary", () => {
  it("sums samples and grades usage", () => {
    const sample = (used: number, limit: number) => ({ container: "c", map: "m", usedBytes: used, limitBytes: limit, percent: 0, raw: "" });
    expect(liveMemoryTotals([sample(1, 4), sample(2, 4)])).toEqual({ usedBytes: 3, limitBytes: 8, instances: 2 });
    expect(memoryTone(20)).toBe("low");
    expect(memoryTone(60)).toBe("medium");
    expect(memoryTone(90)).toBe("high");
  });
});
