import { afterEach, describe, expect, it, vi } from "vitest";
import type { liveMapApi } from "../../api/liveMap";
import { builtInPreset, layerCatalog, loadPresets, savePresets, toggleLayers, toggleTypes, visibleSubtypes } from "./liveMapLayerDefaults";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("Live Map layer presets", () => {
  it("starts with built-in defaults, accepts both old keys, and drops invalid flags", () => {
    expect(loadPresets()).toEqual({ all: builtInPreset() });
    localStorage.setItem("duneLiveMapDefaultLayers", JSON.stringify({ player: true, vehicle: "yes", base: 1, hazard: true }));
    localStorage.setItem("duneLiveMapDefaultSubtypeLayers", JSON.stringify({
      hazard: { Hazard_Quicksand: false, Hazard_Radiation: "yes" }, ore: { AzuriteOre: 1 }, poi: "invalid"
    }));
    const { all } = loadPresets();
    expect(all.filters).toEqual({ ...builtInPreset().filters, hazard: true });
    expect(all.subtypes).toEqual({ hazard: { Hazard_Quicksand: false } });
    savePresets({ HaggaBasin: builtInPreset() });
    expect(loadPresets().all).toEqual(all);
  });

  it.each(["{bad json", "[]", "null", "42"])("ignores malformed preferences %s", raw => {
    for (const key of ["duneLiveMapDefaultLayers", "duneLiveMapDefaultSubtypeLayers", "duneLiveMapLayerPresets"]) localStorage.setItem(key, raw);
    expect(loadPresets()).toEqual({ all: builtInPreset() });
  });

  it("handles a damaged scope without losing other maps", () => {
    localStorage.setItem("duneLiveMapLayerPresets", JSON.stringify({
      DeepDesert: { filters: { base: false, storage: "yes" }, subtypes: { vehicle: { Tank: false, Buggy: 0 } } },
      PolarCap: { filters: { base: "no" }, subtypes: [] }
    }));
    const result = loadPresets();
    expect(result.DeepDesert.filters.base).toBe(false);
    expect(result.DeepDesert.filters.storage).toBe(false);
    expect(result.DeepDesert.subtypes).toEqual({ vehicle: { Tank: false } });
    expect(result.PolarCap).toBeUndefined();
  });

  it("preserves independently saved scopes, distinguishes reset from inheritance, and clears only the selected override", () => {
    const all = toggleLayers(builtInPreset(), ["base"], false);
    const polar = toggleLayers(all, ["storage"], true);
    savePresets({ all, PolarCap: polar });
    savePresets({ HaggaBasin: builtInPreset() });
    expect(loadPresets()).toEqual({ all, HaggaBasin: builtInPreset(), PolarCap: polar });
    savePresets({ HaggaBasin: null });
    expect(loadPresets()).toEqual({ all, PolarCap: polar });
    savePresets({ all: builtInPreset() });
    expect(loadPresets()).toEqual({ all: builtInPreset(), PolarCap: polar });
  });

  it("does not report success or partially save if storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(savePresets({ DeepDesert: builtInPreset() })).toBeNull();
    expect(loadPresets()).toEqual({ all: builtInPreset() });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(loadPresets()).toEqual({ all: builtInPreset() });
  });

  it("merges supported and discovered subtypes per map, with new types following their category", () => {
    type Result = Awaited<ReturnType<typeof liveMapApi.markers>>;
    const first = layerCatalog({ knownSubtypes: { vehicle: ["Buggy"], ore: ["GoldOre"] }, rows: [] } as unknown as Result);
    const second = layerCatalog({ rows: [{ type: "vehicle", subtype: "Tank" }] } as unknown as Result, first);
    expect(first.names.vehicle).toEqual(["Buggy"]);
    expect(second.names.vehicle).toEqual(["Buggy", "Tank"]);
    const preset = toggleLayers(builtInPreset(), ["vehicle"], false);
    const visible = visibleSubtypes(preset, second.names);
    expect(visible).toEqual({ vehicle: { Buggy: false, Tank: false }, ore: { GoldOre: false } });
    const tank = toggleTypes(preset, "vehicle", visible.vehicle, ["Tank"], true);
    expect(tank.filters.vehicle).toBe(true);
    expect(visibleSubtypes(tank, first.names).vehicle).toEqual({ Buggy: false });
    expect(visibleSubtypes(toggleLayers(tank, ["vehicle"], true), second.names).vehicle).toEqual({ Buggy: true, Tank: true });
  });

  it("keeps subgroup and player parents in sync", () => {
    const changed = toggleTypes(builtInPreset(), "vehicle", { LightOrnithopter: true, AssaultOrnithopter: true, Tank: false },
      ["AssaultOrnithopter", "LightOrnithopter"], false);
    expect(changed.filters.vehicle).toBe(false);
    expect(toggleTypes(changed, "player", { online: true, offline: true }, ["offline"], false).filters)
      .toMatchObject({ player: true, player_online: true, player_offline: false });
    expect(toggleLayers(changed, ["player"], false).filters).toMatchObject({ player: false, player_online: false, player_offline: false });
  });
});
