import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readJournalRows, readJournalRowsSince } from "./jsonlJournal.js";

const MAX_ROWS = 500;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export function restartDescriptor(operation, payload = {}) {
  if (operation === "restartAll" || payload.restartMode === "stack") {
    return { scope: "battlegroup", target: "Battlegroup", map: "", partitionId: "", reason: restartReason(operation) };
  }
  if (operation === "sietchesRestart") {
    return { scope: "map", target: payload.restartLabel || payload.mapLabel || `Sietch Partition ${payload.partitionId}`, map: "Survival_1", partitionId: String(payload.partitionId || ""), reason: "Sietch restart" };
  }
  if (operation === "mapsRespawn" && String(payload.target || "").trim().toLowerCase() === "polarcap_1") {
    return { scope: "map", target: "All Polar Sink Worlds", map: "PolarCap_1", partitionId: "", reason: restartReason(operation) };
  }
  if (operation === "mapsRespawn" || payload.restartMode === "respawn") {
    return { scope: "map", target: payload.restartLabel || payload.map || `Partition ${payload.target}`, map: String(payload.map || ""), partitionId: String(payload.partitionId || payload.target || ""), reason: restartReason(operation) };
  }
  if (operation === "restartService" || payload.restartMode === "service") {
    const service = String(payload.service || "Service");
    const mapService = ["survival", "survival-1", "overmap"].includes(service.toLowerCase());
    const map = ["survival", "survival-1"].includes(service.toLowerCase()) ? "Survival_1" : service.toLowerCase() === "overmap" ? "Overmap" : "";
    return { scope: mapService ? "map" : "service", target: payload.restartLabel || friendlyTarget(service), map, partitionId: String(payload.partitionId || ""), reason: restartReason(operation) };
  }
  return null;
}

export function recordTaskRestart(config, task, payload = {}) {
  const descriptor = restartDescriptor(task.operation, payload);
  if (!descriptor || !task.finishedAt || !config?.restartHistoryFile) return null;
  const row = {
    id: task.id,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
    durationSeconds: Math.max(0, Math.round((Date.parse(task.finishedAt) - Date.parse(task.startedAt)) / 1000)),
    ...descriptor,
    source: "Console",
    result: task.status === "succeeded" ? "Succeeded" : "Failed"
  };
  appendRestartHistory(config.restartHistoryFile, row);
  return row;
}

export function appendRestartHistory(file, row) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(normalizeRow(row))}\n`, { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch {}
  if (statSync(file).size <= MAX_FILE_BYTES) return;
  // strict: a failed read must abort the rewrite, never replace the history with nothing.
  const rows = readRows(file, { strict: true }).slice(-MAX_ROWS);
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, rows.map((entry) => JSON.stringify(entry)).join("\n") + (rows.length ? "\n" : ""), { mode: 0o600 });
  renameSync(temp, file);
}

export function readRestartHistory(config, { limit = 100 } = {}) {
  const allRows = readRows(config.restartHistoryFile).slice(-MAX_ROWS).reverse();
  const rows = allRows.slice(0, Math.max(1, Math.min(MAX_ROWS, Number(limit) || 100)));
  return {
    rows,
    lastBattlegroupRestart: allRows.find((row) => row.scope === "battlegroup" && row.result === "Succeeded") || null
  };
}

function restartRowKey(row) {
  return `${row.id}|${row.finishedAt}`;
}

// Incremental reader for webhooks; see readJournalRowsSince (jsonlJournal.js).
export function readRestartRowsSince(file, cursor = {}, { maxRows = 20 } = {}) {
  return readJournalRowsSince(file, cursor, { normalize: normalizeRow, keyOf: restartRowKey, timeOf: (row) => row.finishedAt, maxRows });
}

// strict: a failed read throws instead of reading as empty. The history page
// wants the lenient default (an unreadable file, e.g. left root-owned by a
// root-run console, must not turn GET /api/server/restart-history into a 500);
// the rotation rewrite must not replace the history with nothing.
function readRows(file, { strict = false } = {}) {
  return readJournalRows(file, normalizeRow, { strict });
}

function normalizeRow(row = {}) {
  return {
    id: safe(row.id, 100),
    startedAt: safe(row.startedAt, 40),
    finishedAt: safe(row.finishedAt, 40),
    durationSeconds: Math.max(0, Math.min(86400, Number(row.durationSeconds) || 0)),
    scope: ["battlegroup", "map", "service"].includes(row.scope) ? row.scope : "service",
    target: safe(row.target, 160) || "Unknown",
    map: safe(row.map, 100),
    partitionId: safe(row.partitionId, 30),
    source: safe(row.source, 80) || "Unknown",
    reason: safe(row.reason, 160) || "Restart",
    result: row.result === "Succeeded" ? "Succeeded" : "Failed"
  };
}

function safe(value, max) {
  return String(value || "").replace(/[\r\n\t]/g, " ").slice(0, max);
}

function restartReason(operation) {
  if (/Settings|Apply/.test(operation)) return "Settings applied with restart";
  return operation === "restartAll" ? "Battlegroup restart" : "Manual restart";
}

function friendlyTarget(value) {
  return String(value || "Service").replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
