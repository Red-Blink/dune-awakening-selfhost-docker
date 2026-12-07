import { describe, expect, it } from "vitest";
import type { UserSettingField } from "../../api/maps";
import { settingSliderRange, sliderFraction, sliderPosition, sliderValueText } from "./settingSlider";

function field(overrides: Partial<UserSettingField>): UserSettingField {
  return { scope: "serverCustom", id: "x", section: null, key: null, default: "1.0", type: "number", clientFile: "", category: "", description: "", ...overrides };
}

describe("setting slider ranges", () => {
  it("uses the schema's own limits when it has both", () => {
    expect(settingSliderRange(field({ minimum: 0.1, maximum: 10 }), "2")).toMatchObject({ min: 0.1, max: 10, step: 0.02, source: "allowed" });
    expect(settingSliderRange(field({ type: "integer", minimum: 0, maximum: 23, default: "5" }), "5")).toMatchObject({ min: 0, max: 23, step: 1, source: "allowed" });
    expect(settingSliderRange(field({ minimum: 0, maximum: 5 }), "1")?.max).toBe(5);
  });

  it("uses documented ranges for settings without schema limits", () => {
    expect(settingSliderRange(field({ id: "drop_amount_on_defeat", default: "0.4" }), "0.4")).toMatchObject({ min: 0, max: 1, source: "documented" });
    expect(settingSliderRange(field({ id: "patrol_ship_spawn_time", default: "18.0" }), "18")).toMatchObject({ min: 0, max: 24, source: "documented" });
    expect(settingSliderRange(field({ id: "free_rotate_max", default: "90" }), "90")).toMatchObject({ min: 0, max: 360, step: 1, source: "documented" });
  });

  it("uses Funcom's recommended range above a minimum-only limit", () => {
    expect(settingSliderRange(field({ id: "building_piece_limit_multiplier", minimum: 0.1, recommendedMinimum: 0.1, recommendedMaximum: 10 }), "1")).toMatchObject({ min: 0.1, max: 10, source: "recommended" });
  });

  it("spans ten times the default when nothing is known, and grows with a larger typed value", () => {
    expect(settingSliderRange(field({ default: "1.0" }), "1")).toMatchObject({ min: 0, max: 10, source: "typical" });
    expect(settingSliderRange(field({ type: "integer", default: "40" }), "40")).toMatchObject({ min: 0, max: 500, step: 5, source: "typical" });
    expect(settingSliderRange(field({ default: "16.0", minimum: 0.2 }), "16")).toMatchObject({ min: 0.2, max: 200 });
    expect(settingSliderRange(field({ default: "1.0" }), "5000")?.max).toBe(5000);
    expect(settingSliderRange(field({ default: "" , allowEmpty: true }), "")).toMatchObject({ min: 0, max: 10 });
  });

  it("gives no slider to switches, option lists or text", () => {
    expect(settingSliderRange(field({ type: "boolean", default: "True" }), "True")).toBeNull();
    expect(settingSliderRange(field({ type: "text", options: ["NoPVP", "Limited"] }), "Limited")).toBeNull();
    expect(settingSliderRange(field({ type: "text", default: "(Name=\"NullSec\")" }), "")).toBeNull();
  });

  it("places and reads values without float noise", () => {
    const range = settingSliderRange(field({ minimum: 0, maximum: 1 }), "0.3")!;
    expect(sliderPosition(range, "")).toBe(0);
    expect(sliderPosition(range, "4")).toBe(1);
    expect(sliderValueText(range, 0.1 + 0.2)).toBe("0.3");
    expect(sliderValueText(settingSliderRange(field({ type: "integer", minimum: 0, maximum: 23 }), "5")!, 7)).toBe("7");
  });

  it("gives seeds no slider, and reaches negative values elsewhere", () => {
    expect(settingSliderRange(field({ id: "forced_coriolis_world_seed", key: "m_ForcedCoriolisWorldSeed", type: "integer", default: "-1" }), "-1")).toBeNull();
    expect(settingSliderRange(field({ id: "coriolis_cycle_start_seed_index", type: "integer", default: "0" }), "0")).toBeNull();
    const offset = settingSliderRange(field({ id: "height_offset", default: "-5" }), "-5")!;
    expect(offset.min).toBe(-5);
    expect(sliderPosition(offset, "-5")).toBe(-5);
  });

  it("steps from a round origin and never stores a value below the minimum", () => {
    const range = settingSliderRange(field({ type: "integer", minimum: 1, maximum: 1000 }), "10")!;
    expect(range).toMatchObject({ min: 1, step: 5, origin: 0 });
    expect(sliderValueText(range, 0)).toBe("1");
    expect(sliderValueText(range, 25)).toBe("25");
  });

  it("ends the track on a step past the maximum, so the last position stores the maximum", () => {
    const range = settingSliderRange(field({ type: "integer", minimum: 1, maximum: 9999 }), "100")!;
    expect(range).toMatchObject({ min: 1, max: 9999, step: 50, origin: 0, end: 10000 });
    expect(sliderValueText(range, range.end)).toBe("9999");
    expect(sliderValueText(range, 9950)).toBe("9950");
    expect(sliderFraction(range, "9999")).toBeLessThanOrEqual(1);
    // A maximum already on a step keeps the track ending there.
    expect(settingSliderRange(field({ minimum: 0, maximum: 10 }), "1")?.end).toBe(10);
    expect(settingSliderRange(field({ type: "integer", minimum: 1, maximum: 1000 }), "10")?.end).toBe(1000);
  });

  it("shows a calendar year on a narrow window inside its 1-9999 allowed range", () => {
    expect(settingSliderRange(field({ id: "coriolis_cycle_start_year", type: "integer", minimum: 1, maximum: 9999, default: "2024" }), "2026")).toMatchObject({ min: 2020, max: 2040, step: 1, source: "window" });
    expect(settingSliderRange(field({ id: "coriolis_cycle_start_year", type: "integer", minimum: 1, maximum: 9999, default: "2024" }), "2100")?.max).toBe(5000);
  });

  it("grows advisory ranges to the current value instead of pinning the handle at the end", () => {
    const pieces = field({ id: "building_piece_limit_multiplier", minimum: 0.1, recommendedMinimum: 0.1, recommendedMaximum: 10 });
    expect(settingSliderRange(pieces, "5000")).toMatchObject({ min: 0.1, max: 5000, source: "recommended" });
    expect(settingSliderRange(field({ id: "drop_amount_on_defeat", default: "0.4" }), "1.5")?.max).toBe(2);
    // The schema's own limits never grow.
    expect(settingSliderRange(field({ minimum: 0, maximum: 10 }), "50")?.max).toBe(10);
  });

  it("measures the fill from the track's start, so it ends under the handle", () => {
    const allowed = settingSliderRange(field({ minimum: 0, maximum: 10 }), "1")!;
    expect(sliderFraction(allowed, "0")).toBe(0);
    expect(sliderFraction(allowed, "2.5")).toBe(0.25);
    expect(sliderFraction(allowed, "10")).toBe(1);
    expect(sliderFraction(allowed, "50")).toBe(1);
    // Origin below the minimum: position 1 of a 0-1000 track.
    const shifted = settingSliderRange(field({ type: "integer", minimum: 1, maximum: 1000 }), "500")!;
    expect(sliderFraction(shifted, "500")).toBe(0.5);
  });
});
