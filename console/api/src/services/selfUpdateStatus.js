import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync, openSync, closeSync, readSync, fstatSync, constants } from "node:fs";
import { join } from "node:path";
import { downloadFailureMessage } from "./downloadFailure.js";

const RUN_ID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
const STATES = new Set(["running", "succeeded", "failed"]);
const HELPER_START_TIMEOUT_MS = 2 * 60 * 1000;

export function initializeSelfUpdateStatus(repoRoot, runId, now = Date.now()) {
  const cleanRunId = validateRunId(runId);
  const directory = join(repoRoot, "runtime", "generated", "self-update-status");
  const statusPath = join(directory, `${cleanRunId}.env`);
  const temporaryPath = `${statusPath}.tmp.${process.pid}`;
  const timestamp = new Date(now).toISOString();
  mkdirSync(directory, { recursive: true });
  writeFileSync(temporaryPath, [
    `run_id=${cleanRunId}`,
    "state=running",
    "stage=launching",
    "percent=1",
    "message=Starting the update helper.",
    `started_at=${timestamp}`,
    `updated_at=${timestamp}`,
    "finished_at="
  ].join("\n") + "\n", { mode: 0o600 });
  chmodSync(temporaryPath, 0o600);
  renameSync(temporaryPath, statusPath);
  return statusPath;
}

export function readSelfUpdateStatus(repoRoot, runId, options = {}) {
  const cleanRunId = validateRunId(runId);

  const statusPath = join(repoRoot, "runtime", "generated", "self-update-status", `${cleanRunId}.env`);
  let source;
  try {
    source = readFileSync(statusPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return missingStatusResult(cleanRunId, options);
    throw error;
  }
  if (Buffer.byteLength(source, "utf8") > 16 * 1024) throw new Error("Console update status file is unexpectedly large.");

  const fields = parseStatusFields(source);
  if (fields.run_id !== cleanRunId) throw new Error("Console update status does not match the requested run.");
  if (!STATES.has(fields.state)) throw new Error("Console update status has an invalid state.");

  const result = {
    runId: cleanRunId,
    state: fields.state,
    stage: safeText(fields.stage, 64) || "unknown",
    percent: boundedPercent(fields.percent),
    message: safeText(fields.message, 500),
    startedAt: safeTimestamp(fields.started_at),
    updatedAt: safeTimestamp(fields.updated_at),
    finishedAt: safeTimestamp(fields.finished_at)
  };
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  if (result.state === "failed") {
    const log = readRunLog(repoRoot, cleanRunId);
    const limit = downloadFailureMessage(log, now);
    if (limit) result.message = limit;
    else if (!result.message || /^Console update failed\.?(?: Review runtime\/generated\/web-self-update\.log for details\.)?$/i.test(result.message)) {
      result.message = explainFailure(log);
    }
    // Share only known milestones. Raw helper output may contain private
    // paths, remote URLs, credentials, or arbitrary build output.
    const events = [];
    if (/^Fetching release tag: /m.test(log)) events.push("Started fetching the release tag.");
    if (/^Downloading stack release: /m.test(log)) events.push("Started downloading the release archive.");
    if (/^Backing up current stack files to:/m.test(log)) events.push("Started backing up the current files.");
    if (/^Removing project-managed files from the current release/m.test(log)) events.push("Started replacing the previous release files.");
    if (/^Resetting stack checkout to release tag:/m.test(log)) events.push("Started switching the Git checkout to the release tag.");
    if (/^Installed stack version: /m.test(log)) events.push("Verified the installed version.");
    if (events.length) result.events = events;
  }
  const updatedAt = Date.parse(result.updatedAt || result.startedAt || "");
  const consoleStartedAt = Number(options.consoleStartedAt);
  const helperStartedAt = Date.parse(result.startedAt || "");
  if (result.state === "running" && result.stage !== "launching" && options.helperActive === false) {
    return {
      ...result,
      state: "failed",
      stage: "interrupted",
      message: "The update stopped before it finished. Use Reinstall Console Files to try again. The update log is in runtime/generated/web-self-update.log.",
      finishedAt: new Date(now).toISOString()
    };
  }
  if (result.state === "running" && result.stage === "launching" && Number.isFinite(consoleStartedAt) && Number.isFinite(helperStartedAt) && consoleStartedAt > helperStartedAt + 1000) {
    return {
      ...result,
      state: "succeeded",
      stage: "complete",
      percent: 100,
      message: "The updated Console is running. The previous helper did not finish its progress record.",
      updatedAt: new Date(consoleStartedAt).toISOString(),
      finishedAt: new Date(consoleStartedAt).toISOString(),
      recovered: true
    };
  }
  if (result.state === "running" && result.stage === "launching" && Number.isFinite(updatedAt) && now - updatedAt >= HELPER_START_TIMEOUT_MS) {
    return {
      ...result,
      state: "failed",
      stage: "launching",
      message: "The update helper did not begin within two minutes. Review runtime/generated/web-self-update.log for details.",
      finishedAt: new Date(now).toISOString()
    };
  }
  return result;
}

function explainFailure(log) {
  if (/No space left on device|ENOSPC|disk quota exceeded/i.test(log)) {
    return "The server ran out of storage space or reached a disk quota. Check free space on the installation and Docker drives before retrying.";
  }
  if (/read-only file system|EROFS/i.test(log)) {
    return "The filesystem is read-only. Check the affected drive and its mount before retrying.";
  }
  if (/install folder is not writable|Blocked project file:|cannot preserve local state file .*permission denied/i.test(log)) {
    return "The updater cannot write to the installation folder. Check file ownership and write access for the installation user before retrying.";
  }
  if (/^Downloaded release tag .+, but installed VERSION is /m.test(log)) {
    return "The installed version does not match the release tag. Check for a corrected release before retrying.";
  }
  if (/could not resolve host|temporary failure in name resolution|ENOTFOUND|EAI_AGAIN/i.test(log)) {
    return "The server could not resolve a download address. Check its DNS and network connection before retrying.";
  }
  if (/Dune Docker Console build timed out/i.test(log)) {
    return "The Console build timed out. Check the server load and network connection before retrying.";
  }
  if (/cannot connect to the docker daemon|permission denied .*docker\.sock/i.test(log)) {
    return "The updater could not access Docker. Check that Docker is running and the installation user has access.";
  }
  if (/permission denied|EACCES|operation not permitted/i.test(log)) {
    return "The updater was denied access. Check the server log for the affected resource and verify its permissions.";
  }
  return "The updater did not report a specific cause. Check the server log in Update Details before retrying.";
}

function readRunLog(repoRoot, runId) {
  let fd;
  try {
    fd = openSync(join(repoRoot, "runtime", "generated", "web-self-update.log"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile()) return "";
    const { size } = file;
    const head = Buffer.alloc(Math.min(size, 4096));
    readSync(fd, head, 0, head.length, 0);
    // The shared log can belong to a newer attempt. Never relabel an old task
    // using another run's errors, and bound reads even for huge build logs.
    if (head.toString().split(/\r?\n/).find(line => line.startsWith("Console update run: ")) !== `Console update run: ${runId}`) return "";
    const tail = Buffer.alloc(Math.min(size, 64 * 1024));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    // A retry truncates the same file. Avoid mixing runs during a read.
    const after = fstatSync(fd);
    if (after.size !== size || after.mtimeMs !== file.mtimeMs) return "";
    return tail.toString().replace(/\x1b\[[0-9;]*m/g, "");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function validateRunId(runId) {
  const cleanRunId = String(runId || "").trim();
  if (!RUN_ID_PATTERN.test(cleanRunId)) throw Object.assign(new Error("Invalid console update run ID."), { code: "INVALID_RUN_ID" });
  return cleanRunId;
}

function missingStatusResult(runId, options) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const taskStartedAt = Date.parse(String(options.taskStartedAt || ""));
  const consoleStartedAt = Number(options.consoleStartedAt);
  if (Number.isFinite(taskStartedAt) && Number.isFinite(consoleStartedAt) && consoleStartedAt > taskStartedAt + 1000) {
    return {
      runId,
      state: "succeeded",
      stage: "complete",
      percent: 100,
      message: "The updated Console is running. The previous helper did not leave a progress record.",
      startedAt: new Date(taskStartedAt).toISOString(),
      updatedAt: new Date(consoleStartedAt).toISOString(),
      finishedAt: new Date(consoleStartedAt).toISOString(),
      recovered: true
    };
  }
  if (Number.isFinite(taskStartedAt) && now - taskStartedAt >= HELPER_START_TIMEOUT_MS) {
    return {
      runId,
      state: "failed",
      stage: "launching",
      percent: 1,
      message: "The update helper did not report progress within two minutes. Review runtime/generated/web-self-update.log for details.",
      startedAt: new Date(taskStartedAt).toISOString(),
      updatedAt: null,
      finishedAt: new Date(now).toISOString()
    };
  }
  return { runId, state: "pending", stage: "launching", percent: 1, message: "Waiting for the update helper to start." };
}

function parseStatusFields(source) {
  const fields = {};
  for (const line of String(source).split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (!/^[a-z_]+$/.test(key)) continue;
    fields[key] = line.slice(separator + 1).trim();
  }
  return fields;
}

function boundedPercent(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 0;
}

function safeText(value, maxLength) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLength);
}

function safeTimestamp(value) {
  const clean = safeText(value, 64);
  return clean && Number.isFinite(Date.parse(clean)) ? clean : null;
}
