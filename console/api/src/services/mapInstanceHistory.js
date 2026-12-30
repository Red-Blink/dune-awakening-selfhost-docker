// Reader for runtime/generated/map-instance-history.jsonl, which
// runtime/scripts/map-instance-history.sh writes whenever spawn-server.sh or
// despawn-server.sh starts or stops a dynamic map instance.
import { readJournalRows, readJournalRowsSince } from "./jsonlJournal.js";

export const MAP_INSTANCE_ACTIONS = ["started", "stopped", "start-failed"];

function safe(value, max) {
  return String(value || "").replace(/[\r\n\t]/g, " ").slice(0, max);
}

export function normalizeMapInstanceRow(row = {}) {
  if (!MAP_INSTANCE_ACTIONS.includes(row?.action)) throw new Error("Invalid map instance action.");
  return {
    id: safe(row.id, 100),
    at: safe(row.at, 40),
    action: row.action,
    map: safe(row.map, 100) || "Unknown",
    partitionId: safe(row.partitionId, 30),
    label: safe(row.label, 160),
    source: safe(row.source, 80) || "Runtime",
    reason: safe(row.reason, 160)
  };
}

export function readMapInstanceRows(file) {
  return readJournalRows(file, normalizeMapInstanceRow);
}

export function readMapInstanceRowsSince(file, cursor = {}, { maxRows = 20 } = {}) {
  return readJournalRowsSince(file, cursor, {
    normalize: normalizeMapInstanceRow,
    keyOf: (row) => `${row.id}|${row.at}`,
    timeOf: (row) => row.at,
    maxRows
  });
}
