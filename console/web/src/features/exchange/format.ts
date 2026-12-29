export function formatCount(value: number) {
  return Number(value || 0).toLocaleString();
}

export function formatCompact(value: number) {
  return value < 10_000 ? formatCount(Math.round(value)) : new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

// PostgreSQL bigint and numeric totals arrive as text and must not be rounded.
export function formatWhole(value: string) {
  try { return BigInt(value || "0").toLocaleString(); } catch { return "0"; }
}

export function gradeLabel(quality: number) {
  return quality > 0 ? `Grade ${quality}` : "Standard";
}

export function runFailed(status: string) {
  return /error|fail/i.test(status);
}

function duration(milliseconds: number) {
  const minutes = Math.max(1, Math.round(milliseconds / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${Math.floor(minutes / 1440)} d`;
}

export function timeUntil(iso: string, now: number) {
  const left = Date.parse(iso) - now;
  return Number.isFinite(left) ? left <= 0 ? "Due now" : `In ${duration(left)}` : "Not scheduled";
}

export function timeSince(iso: string, now: number) {
  const passed = now - Date.parse(iso);
  return Number.isFinite(passed) ? passed < 60_000 ? "just now" : `${duration(passed)} ago` : "never";
}

// Mirrors roundPrice in console/api/src/addonSeedJob.js, for prices that are
// still being edited. Saved prices come from the API.
export function roundInGamePrice(value: number) {
  const number = Math.max(1, value || 1);
  const step = number >= 1_000_000 ? 10_000 : number >= 100_000 ? 1_000 : number >= 10_000 ? 100 : number >= 1_000 ? 10 : 1;
  return Math.max(1, Math.round(number / step) * step);
}

// Player-chosen text may be interpreted as a formula by spreadsheet apps.
// Quote formula-like cells and escape both common CSV delimiters and quotes.
export function csvCell(value: unknown) {
  const text = String(value ?? "");
  const formula = /^[\p{Cc}\p{Cf}]|^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(text);
  const safe = formula ? `'${text}` : text;
  return formula || /[",;\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
