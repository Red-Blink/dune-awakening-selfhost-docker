import type { RestartQueueEntry } from "../../api/server";

export type NextRestart =
  | { kind: "queued"; seconds: number; target: string; restarting: boolean }
  | { kind: "daily"; time: string; notify: number }
  | { kind: "none" };

/** A counting restart wins over the daily schedule, because it happens first. */
export function nextRestart(schedule: string, entries: RestartQueueEntry[]): NextRestart {
  const entry = [...entries].sort((a, b) => a.remainingSeconds - b.remainingSeconds)[0];
  if (entry) return { kind: "queued", seconds: Math.max(0, entry.remainingSeconds), target: entry.target === "battlegroup" ? "Battlegroup" : entry.mapLabel || entry.target, restarting: entry.status === "restarting" };
  const read = (label: string) => schedule.match(new RegExp(`^${label}:\\s*(.+)$`, "im"))?.[1].trim() || "";
  const time = read("Restart Time").match(/\b\d{1,2}:\d{2}\b/)?.[0] || "";
  // The timer does the work: a saved schedule without an active timer never runs.
  const runs = /^true$/i.test(read("Scheduled Restart Enabled")) && /^active$/i.test(read("Systemd Timer"));
  return runs && time ? { kind: "daily", time, notify: Number(read("Notify Players Before").match(/\d+/)?.[0] || 0) } : { kind: "none" };
}

/** Newest first, by the server's own sort value. */
export function sortedBackups(rows: Record<string, unknown>[]) {
  return [...rows].sort((a, b) => Number(b.createdSort || 0) - Number(a.createdSort || 0));
}

export function formatDuration(seconds: number) {
  const part = (value: number) => String(value).padStart(2, "0");
  return `${part(Math.floor(seconds / 3600))}:${part(Math.floor(seconds % 3600 / 60))}:${part(seconds % 60)}`;
}

/** Doctor's own finding about images it would clean up, or null when it has none. */
export function dockerCleanupFinding(doctor: string) {
  const line = doctor.match(/^WARN\s+Docker has (\d+) unused image\(s\) that can be cleaned(?: \(up to ([^)]+)\))?/im);
  if (!line) return null;
  const size = line[2]?.replace(/([\d.])([A-Za-z])/, "$1 $2");
  return { title: size ? `Up to ${size} of Unused Docker Images` : `${line[1]} Unused Docker ${line[1] === "1" ? "Image" : "Images"}` };
}

const LATER_KEY = "dune-console:home-later";
/** Reminders moved to tomorrow, per browser. */
export function readLater(now = Date.now()): Record<string, number> {
  try {
    const stored = JSON.parse(window.localStorage.getItem(LATER_KEY) || "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > now));
  } catch { return {}; }
}
export function storeLater(value: Record<string, number>) {
  try { window.localStorage.setItem(LATER_KEY, JSON.stringify(value)); } catch { /* Only a convenience of this browser. */ }
}
export function tomorrow(now = new Date()) { return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime(); }

export function timeAgo(at: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (minutes < 1) return "Just Now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 2880) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}
