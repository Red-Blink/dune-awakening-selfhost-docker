import type { UserSettingField } from "../../api/maps";

// Slider ranges for numeric modifiers. A slider needs two ends, but only some
// settings have documented ones, so every range says where it comes from:
//   allowed     -- the schema's own minimum and maximum; values outside are rejected.
//   documented  -- a range the setting's meaning or its documentation gives
//                  (a share 0-1, an hour 0-24, a degree 0-360); not enforced.
//   recommended -- Funcom's recommended range; not enforced.
//   window      -- a usable part of a much wider allowed range (a calendar year).
//   typical     -- no known range: 0 (or the minimum) to ten times the default.
// Only "allowed" limits what can be saved; the number field next to the slider
// still takes any value the schema accepts.
export type SettingSliderRangeSource = "allowed" | "documented" | "recommended" | "window" | "typical";
// origin and end: where the slider's track starts and stops. Both sit on a
// multiple of the step, so a 1-9999 range steps 0, 50, 100 ... 10000 rather
// than 1, 51, 101; positions outside min-max are pulled back to them, so the
// first and last positions store min and max.
export type SettingSliderRange = { min: number; max: number; step: number; origin: number; end: number; source: SettingSliderRangeSource };

// Ranges for settings without schema limits, by field id. Shares and chances
// are 0-1, times of day 0-24, rotation 0-360 degrees; the rest are the ranges
// their descriptions or community testing name.
const DOCUMENTED_RANGES: Record<string, [number, number]> = {
  vehicle_durability_damage_multiplier: [0, 10],
  fuel_burning_multiplier: [0.1, 10],
  item_deterioration_rate: [0, 10],
  flour_sand_fields_active_percentage: [0, 1],
  resource_location_spawn_chance: [0, 1],
  resource_node_spawn_chance: [0, 1],
  pickup_total_durability_reduction: [0, 1],
  sand_buildup_placeables_sheltered_target_value: [0, 1],
  sand_buildup_placeables_unsheltered_target_value: [0, 1],
  drop_amount_on_defeat: [0, 1],
  patrol_ship_spawn_time: [0, 24],
  patrol_ship_despawn_time: [0, 24],
  free_rotate_max: [0, 360]
};

// Narrower slider windows for settings whose allowed range is far wider than
// any value an admin would pick. Typed values may still use the full range.
const SLIDER_WINDOWS: Record<string, [number, number]> = {
  coriolis_cycle_start_year: [2020, 2040]
};

const TYPICAL_SPAN = 10;

// Seeds and indexes name a value rather than measure one: a slider would only
// invite picking a different one by accident (-1 for "no forced seed" cannot
// even be shown on a 0-based track).
function isIdentifierField(field: UserSettingField) {
  return /seed/i.test(field.id) || /seed/i.test(field.key || "");
}

export function isSliderField(field: UserSettingField) {
  return (field.type === "integer" || field.type === "number") && !field.options?.length && !isIdentifierField(field);
}

function finite(value: unknown) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

// 1, 2 or 5 times a power of ten, at or above the value.
function niceCeil(value: number) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const factor of [1, 2, 5, 10]) if (value <= factor * power + 1e-9) return factor * power;
  return 10 * power;
}

// About 200 positions across the range, on a 1/2/5 step.
function sliderStep(min: number, max: number, integer: boolean) {
  const raw = (max - min) / 200;
  if (integer) return Math.max(1, Math.round(niceCeil(raw)));
  if (raw <= 0) return 0.01;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5].map((factor) => factor * power).reverse().find((candidate) => candidate <= raw) || power;
  return Number(step.toPrecision(1));
}

export function settingSliderRange(field: UserSettingField, value: string): SettingSliderRange | null {
  if (!isSliderField(field)) return null;
  const integer = field.type === "integer";
  const current = finite(value);
  const build = (min: number, max: number, source: SettingSliderRangeSource): SettingSliderRange | null => {
    if (!(max > min)) return null;
    const step = sliderStep(min, max, integer);
    const origin = Math.floor(min / step) * step;
    const end = Number((origin + Math.ceil((max - origin) / step - 1e-9) * step).toPrecision(12));
    return { min, max, step, origin, end, source };
  };
  // A range that is only advice grows to include the current value, so the
  // handle never sits at an end that is not the value. The schema's own
  // minimum still holds.
  const advisory = (min: number, max: number, source: SettingSliderRangeSource) => {
    const low = current != null && current < min ? Math.max(current, field.minimum ?? current) : min;
    const high = current != null && current > max ? niceCeil(current) : max;
    return build(low, high, source);
  };
  if (field.minimum != null && field.maximum != null) {
    const window = SLIDER_WINDOWS[field.id];
    if (window) return advisory(Math.max(window[0], field.minimum), Math.min(window[1], field.maximum), "window");
    return build(field.minimum, field.maximum, "allowed");
  }
  const documented = DOCUMENTED_RANGES[field.id];
  if (documented) return advisory(Math.max(documented[0], field.minimum ?? documented[0]), documented[1], "documented");
  if (field.recommendedMaximum != null) return advisory(field.minimum ?? field.recommendedMinimum ?? 0, field.recommendedMaximum, "recommended");
  const fallback = finite(field.default);
  // Starts below 0 when the default or the value is negative.
  const min = field.minimum ?? Math.min(0, fallback ?? 0, current ?? 0);
  const base = Math.max(Math.abs(fallback ?? 1), 1);
  // Grows with a typed value above the usual span, so the handle never sticks
  // at the end of a track that no longer shows the value.
  return build(min, niceCeil(Math.max(min + base * TYPICAL_SPAN, current ?? min)), "typical");
}

// The slider's position for a stored value: the range's start when the value
// is empty or not a number, otherwise clamped into the range.
export function sliderPosition(range: SettingSliderRange, value: string) {
  const number = finite(value);
  if (number == null) return range.min;
  return Math.min(range.max, Math.max(range.min, number));
}

// A slider position as the value to store, without float noise (0.30000000000000004).
export function sliderValueText(range: SettingSliderRange, position: number) {
  const decimals = Math.max(0, -Math.floor(Math.log10(range.step) + 1e-9));
  return String(Number(Math.min(range.max, Math.max(range.min, position)).toFixed(Math.min(decimals, 6))));
}

// How far along the track the handle sits, 0-1, measured from where the track
// starts (origin) to where it stops (end), so the drawn fill ends exactly
// under the handle.
export function sliderFraction(range: SettingSliderRange, value: string) {
  const span = range.end - range.origin;
  return span > 0 ? (sliderPosition(range, value) - range.origin) / span : 0;
}
