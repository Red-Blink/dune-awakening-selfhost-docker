import type { RestartHistoryRow } from "../../api/server";

export type RecordedSession = { account_id: string; started_at: string; last_seen_at: string; ended_at: string | null; active: boolean };
export type TimelinePoint = { at: number; value: number };

export const HOUR = 60 * 60 * 1000;
// The horizon shows this much of the past, and room for what is scheduled next.
export const BACK_HOURS = 20;
export const AHEAD_HOURS = 8;
export const TIMELINE_STEP = 10 * 60 * 1000;

/**
 * Players online over the shown time, counted from the sessions the console recorded.
 * It starts at the first recorded session, because an earlier zero could just as well mean "not recorded yet".
 */
export function playersOverTime(sessions: RecordedSession[], now: number): TimelinePoint[] {
  const spans = sessions.map((row) => ({ from: Date.parse(row.started_at), to: row.active ? now : Date.parse(row.ended_at || row.last_seen_at) }))
    .filter((span) => Number.isFinite(span.from) && Number.isFinite(span.to) && span.to >= span.from);
  if (!spans.length) return [];
  const start = Math.max(now - BACK_HOURS * HOUR, Math.min(...spans.map((span) => span.from)));
  const points: TimelinePoint[] = [];
  for (let at = start; at < now; at += TIMELINE_STEP) points.push({ at, value: spans.filter((span) => span.from <= at && span.to > at).length });
  points.push({ at: now, value: spans.filter((span) => span.from <= now && span.to >= now).length });
  return points;
}

/** The reading at a time, or null where nothing was recorded near it. */
export function valueAt(points: TimelinePoint[], at: number, reach = 20 * 60 * 1000) {
  let best: TimelinePoint | null = null;
  for (const point of points) if (!best || Math.abs(point.at - at) < Math.abs(best.at - at)) best = point;
  return best && Math.abs(best.at - at) <= reach ? best.value : null;
}

/** Recorded Battlegroup and map restarts that fall into the shown time. */
export function restartsWithin(rows: RestartHistoryRow[], from: number, to: number) {
  return rows.map((row) => ({ row, at: Date.parse(row.finishedAt) }))
    .filter(({ row, at }) => row.scope !== "service" && Number.isFinite(at) && at >= from && at <= to);
}

/** Next time the server's clock shows HH:MM. offset is the server's distance to UTC in minutes. */
export function nextDailyAt(time: string, offset: number, now: number) {
  const match = time.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const local = new Date(now + offset * 60000);
  const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), Number(match[1]), Number(match[2])) - offset * 60000;
  return today > now ? today : today + 24 * HOUR;
}

/** The backup timer runs daily at its time, and again one interval after its last run. */
export function nextBackupAt(auto: { enabled?: unknown; backupTime?: unknown; intervalHours?: unknown }, lastAutomatic: number, offset: number, now: number) {
  if (auto.enabled !== true) return null;
  const daily = nextDailyAt(String(auto.backupTime || ""), offset, now);
  const interval = Number(auto.intervalHours);
  const repeat = lastAutomatic > 0 && interval > 0 && interval !== 24 ? lastAutomatic + interval * HOUR : 0;
  return repeat > now && (daily === null || repeat < daily) ? repeat : daily;
}
