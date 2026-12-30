// The battlegroup restart that is running right now. The runtime scripts keep
// runtime/generated/restart-progress.json up to date (restart-progress.sh) and
// remove it when the restart's result is journaled (restart-history.sh).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const RESTART_PHASES = ["stopping", "services", "maps", "finishing"];
// Longer without a new phase means the restart was killed, not that it is slow.
const STALE_MS = 2 * 60 * 60_000;

export function readRestartProgress(historyFile, now = Date.now()) {
  let row;
  try { row = JSON.parse(readFileSync(resolve(dirname(historyFile), "restart-progress.json"), "utf8")); } catch { return null; }
  if (!row || !RESTART_PHASES.includes(row.phase) || typeof row.startedAt !== "string" || !row.startedAt) return null;
  if (!(now - Date.parse(row.updatedAt) < STALE_MS)) return null;
  return {
    startedAt: row.startedAt.slice(0, 40),
    phase: row.phase,
    source: String(row.source || "").slice(0, 80),
    reason: String(row.reason || "Restart").slice(0, 160)
  };
}
