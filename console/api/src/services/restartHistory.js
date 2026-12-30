import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readJournalRows, readJournalRowsSince } from "./jsonlJournal.js";

const MAX_ROWS = 5000; // Shared with runtime/scripts/restart-history.sh.
const DEFAULT_REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const execFileAsync = promisify(execFile);

const RESTART_TRIGGERS = {
  Console: "Manual (Console)",
  Scheduled: "Automatic (scheduled restart)",
  Automatic: "Automatic (recovery)",
  "Game Update": "Game update",
  Runtime: "Runtime (CLI or script)"
};

export function restartTrigger(source) {
  return RESTART_TRIGGERS[source] || source || "Unknown";
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  return minutes ? `${minutes}m ${total % 60}s` : `${total}s`;
}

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
  appendRestartHistory(config.restartHistoryFile, row, config.repoRoot);
  return row;
}

// Tells webhooks that a battlegroup restart is running (restart-progress.sh).
// Best effort: the restart itself must never depend on it.
export async function beginTaskRestart(config, task, payload = {}) {
  const descriptor = restartDescriptor(task.operation, payload);
  if (descriptor?.scope !== "battlegroup" || !config?.restartHistoryFile) return;
  try {
    await execFileAsync(...historyCommand(config.restartHistoryFile, config.repoRoot,
      ["begin", "stopping", "Console", descriptor.reason, task.startedAt], "restart-progress.sh"));
  } catch (error) {
    console.warn(`Restart progress could not be saved: ${error?.message || "Unexpected error."}`);
  }
}

function historyCommand(file, repoRoot, args, name = "restart-history.sh") {
  const script = resolve(repoRoot || DEFAULT_REPO, "runtime/scripts", name);
  return ["bash", [existsSync(script) ? script : resolve(DEFAULT_REPO, "runtime/scripts", name), ...args], {
    env: { ...process.env, DUNE_RESTART_HISTORY_FILE: resolve(file) }, timeout: 7000
  }];
}

export function appendRestartHistory(file, row, repoRoot) {
  try {
    execFileSync(...historyCommand(file, repoRoot, ["append", JSON.stringify(normalizeRow(row))]));
  } catch (error) {
    throw new Error(error.stderr?.toString().trim() || "Could not update the restart history file.");
  }
}

export async function clearRestartHistory(config) {
  try {
    await execFileAsync(...historyCommand(config.restartHistoryFile, config.repoRoot, ["clear"]));
  } catch (error) {
    throw new Error(error.stderr?.toString().trim() || "Could not clear the restart history file.");
  }
}

export function readRestartHistory(config, { limit = 100, page = 1, scope = "all" } = {}) {
  const allRows = readRestartRows(config.restartHistoryFile).slice(-MAX_ROWS).reverse();
  const filtered = scope === "all" ? allRows : allRows.filter((row) => row.scope === scope);
  const pageSize = Math.max(1, Math.min(MAX_ROWS, Math.trunc(Number(limit)) || 100));
  const currentPage = Math.min(Math.max(1, Math.trunc(Number(page)) || 1), Math.max(1, Math.ceil(filtered.length / pageSize)));
  return {
    rows: filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    total: filtered.length,
    page: currentPage,
    pageSize,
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

export function readRestartRows(file) {
  return readJournalRows(file, normalizeRow);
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
