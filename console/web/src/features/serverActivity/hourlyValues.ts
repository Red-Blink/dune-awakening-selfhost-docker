import type { Sample, SessionsView } from "./ActivityDetails";

export const HOUR = 3_600_000;
// The API returns at most this many sessions; older ones are then missing.
const SESSION_LIMIT = 100;
export type HourSlot = { from: number; to: number };

/** The last 24 clock hours; the current one ends now. */
export function lastHours(now: number): HourSlot[] {
  const start = Math.floor(now / HOUR) * HOUR;
  return Array.from({ length: 24 }, (_, index) => { const from = start - (23 - index) * HOUR; return { from, to: Math.min(from + HOUR, now) }; });
}

/** Players online at the end of each hour, from the recorded sessions. Null where the record does not reach. */
export function onlinePerHour(slots: HourSlot[], sessions: SessionsView["sessions"]): (number | null)[] {
  if (!sessions.length) return slots.map(() => null);
  const reach = sessions.length >= SESSION_LIMIT ? Math.min(...sessions.map((row) => Date.parse(row.started_at))) : -Infinity;
  return slots.map(({ to }) => to < reach ? null : new Set(sessions.filter((row) => Date.parse(row.started_at) <= to && (row.active || Date.parse(row.ended_at || row.last_seen_at) > to)).map((row) => row.account_id)).size);
}

/** The last wallet sample of each hour. An hour without a sample stays empty. */
export function solariPerHour(slots: HourSlot[], samples: Sample[]): (number | null)[] {
  return slots.map(({ from, to }) => { const row = [...samples].reverse().find((sample) => { const at = Date.parse(sample.sampled_at); return at >= from && at <= to; }); return row ? Number(row.credits) : null; });
}

export function scale(values: (number | null)[], fromZero: boolean) {
  const known = values.filter((value): value is number => value !== null);
  const low = Math.min(...known), high = Math.max(...known);
  if (!known.length) return { min: 0, max: 1 };
  if (fromZero) return { min: 0, max: Math.max(4, high) * 1.25 };
  const room = (high - low || high || 1) * 0.4;
  return { min: Math.max(0, low - room), max: high + room / 2 };
}
