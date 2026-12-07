import type { UserSettingField } from "../../api/maps";

// Settings measured in seconds get their value spelled out in days, hours,
// minutes and seconds next to the slider, so 7200 reads as "2 h". This is
// display only: the stored value is never rounded or changed.

// Named in seconds (…Seconds, …InSec, …_seconds) or documented as seconds in
// the description. Rates such as "threat per second" are amounts, not
// durations, and are left out.
const SECONDS_NAME = /[sS]econds?(?:\b|[A-Z_])|InSecs?\b|_secs?\b/;
const SECONDS_DESCRIPTION = /\bseconds?\b/i;
const PER_SECOND = /per_?sec|PerSec|per second/i;

export function isSecondsField(field: UserSettingField) {
  if (field.type !== "integer" && field.type !== "number") return false;
  const names = [field.id, field.key || "", field.label || ""];
  if (names.some((name) => PER_SECOND.test(name))) return false;
  if (names.some((name) => SECONDS_NAME.test(name))) return true;
  // Only the description says seconds: a rate described there does not count.
  const description = field.description || "";
  return SECONDS_DESCRIPTION.test(description) && !PER_SECOND.test(description);
}

const UNITS: [number, string][] = [[86400, "d"], [3600, "h"], [60, "min"]];

// "2 d 4 h 30 min 15 s" for values of a minute or more; "" below that (the
// field already shows seconds) and for anything that is not a number. Parts
// that are zero are left out; the seconds part keeps its decimals.
export function formatSecondsDuration(value: string) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const total = Number(text);
  if (!Number.isFinite(total) || Math.abs(total) < 60) return "";
  let rest = Math.abs(total);
  const parts: string[] = [];
  for (const [size, unit] of UNITS) {
    const count = Math.floor(rest / size);
    if (count) parts.push(`${count} ${unit}`);
    rest -= count * size;
  }
  // Float leftovers from the subtraction (0.30000000000000004) are not part
  // of the value; at most 6 decimals, matching how the INI files store them.
  const seconds = Number(rest.toFixed(6));
  if (seconds) parts.push(`${seconds} s`);
  return `${total < 0 ? "−" : ""}${parts.join(" ")}`;
}
