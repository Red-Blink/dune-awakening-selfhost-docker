// Removals: Discord servers this console has left, or tried to connect, that the
// hosted bot service may still hold. hostedUnregister.js asks the service to remove
// them; this module is their file.
//
// The file holds the control keys the requests are signed with, so it is under
// runtime/secrets with mode 0600. A key in it is never accepted for anything here and
// never leaves this console. The adapter token is not in it: it is deleted or replaced
// at once, which already ends the service's access.
//
//   kind "connection"  a server that was connected
//   kind "attempt"     a connection attempt that ended unconfirmed, while the service may
//                      have completed it. Not shown until it is known that it did
//
//   state "pending"     not confirmed: no usable answer yet
//         "failed"      not confirmed: the service refused; `reason` says why
//         "removed"     the service confirmed it; `bot` says whether the bot left
//         "local_only"  the owner chose not to ask, or to stop asking
//         "expired"     not confirmed within REMOVAL_RETRY_WINDOW_MS
//         "not_asked"   there was no control key to ask with
// Only the first two keep keys and are tried again.
//
// Every function reads and writes the file without waiting in between, so callers
// cannot interleave.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { newIdempotencyKey, parseControlKey } from "./hostedControlClient.js";

// How long an unconfirmed removal is tried again. After that the keys are deleted and
// the page says to remove the bot by hand. Documented in docs/end-to-end.md: change
// both together.
export const REMOVAL_RETRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
// An invite can be confirmed for 20 minutes after the sign-in; a request without an
// answer arrives much sooner.
export const ATTEMPT_WINDOW_MS = 60 * 60 * 1000;
export const FIRST_RETRY_MS = 60 * 1000;

const FILE = "runtime/secrets/discord-hosted-bot-removals.json";
const FILE_VERSION = 1;
const MAX_FINISHED = 3;
const MAX_OPEN = 20;

export const isOpen = ({ state }) => state === "pending" || state === "failed";

function isEntry(entry) {
  return typeof entry?.id === "string" && typeof entry.state === "string" && Array.isArray(entry.keys) && Array.isArray(entry.fingerprints)
    && entry.keys.every(({ key } = {}) => parseControlKey(key)) && [entry.createdAt, entry.until, entry.nextAt, entry.tries].every(Number.isFinite);
}

export function readRemovals(config) {
  try {
    const saved = JSON.parse(readFileSync(resolve(config.repoRoot, FILE), "utf8"));
    if (saved?.version === FILE_VERSION && Array.isArray(saved.entries)) return saved.entries.filter(isEntry);
    console.warn(`[discord] WARNING: ${FILE} could not be read (invalid content).`);
  } catch (error) {
    if (error.code !== "ENOENT") console.warn(`[discord] WARNING: ${FILE} could not be read (${error.code || "invalid content"}).`);
  }
  return [];
}

// Throws when it cannot be written; the old file then stays.
function writeRemovals(config, entries) {
  const path = resolve(config.repoRoot, FILE);
  const kept = [...entries.filter(isOpen).slice(-MAX_OPEN), ...entries.filter((entry) => !isOpen(entry)).slice(-MAX_FINISHED)];
  if (!kept.length) return rmSync(path, { force: true });
  mkdirSync(dirname(path), { recursive: true });
  const staged = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(staged, `${JSON.stringify({ version: FILE_VERSION, entries: kept })}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(staged, 0o600);
    renameSync(staged, path);
  } finally {
    rmSync(staged, { force: true });
  }
  return undefined;
}

// `now` is 0 when the caller has no clock: hostedUnregister.js then starts the time.
export function newRemoval({ kind = "connection", trigger, guildId = "", guildName = "", confirmationId, keys, state = "pending", reason, local, now = 0 }) {
  return {
    id: randomBytes(9).toString("base64url"), kind, trigger, guildId, guildName, ...(confirmationId ? { confirmationId } : {}),
    keys: state === "pending" ? keys.map(({ key, consoleUrl }) => ({ key, consoleUrl })) : [], fingerprints: keys.map(({ fingerprint }) => fingerprint),
    idempotencyKey: newIdempotencyKey(), createdAt: now, until: now + (guildId ? REMOVAL_RETRY_WINDOW_MS : ATTEMPT_WINDOW_MS), nextAt: now + FIRST_RETRY_MS,
    tries: 0, state, ...(reason ? { reason } : {}), ...(local ? { local } : {})
  };
}

// Adds a removal. One of the same server that is still open is replaced, and its keys
// are tried too.
export function addRemoval(config, removal) {
  const entries = readRemovals(config);
  const same = removal.guildId ? entries.filter(({ guildId }) => guildId === removal.guildId) : [];
  const known = new Set(removal.fingerprints);
  const earlier = isOpen(removal) ? same.filter(isOpen) : [];
  const added = {
    ...removal,
    // A server that was connected stays one to tell the owner about.
    ...(earlier.some(({ kind }) => kind === "connection") ? { kind: "connection", guildName: removal.guildName || earlier[0].guildName } : {}),
    keys: [...removal.keys, ...earlier.flatMap(({ keys }) => keys).filter(({ key }) => !removal.keys.some((mine) => mine.key === key))].slice(0, 6),
    fingerprints: [...known, ...same.flatMap(({ fingerprints }) => fingerprints).filter((value) => !known.has(value))]
  };
  writeRemovals(config, [...entries.filter((entry) => !same.includes(entry)), added]);
  return added;
}

// Changes one removal, or deletes it (`change` null). Returns it, or null when it is no
// longer on file: the server was connected again, or the owner stopped it.
export function updateRemoval(config, id, change) {
  const entries = readRemovals(config);
  const found = entries.find((entry) => entry.id === id);
  if (!found) return null;
  const next = change === null ? null : { ...found, ...change };
  if (next && !isOpen(next)) next.keys = [];
  try {
    writeRemovals(config, entries.flatMap((entry) => (entry === found ? (next ? [next] : []) : [entry])));
  } catch (error) {
    // The old state stays on file, so at worst the same request is made again.
    console.warn(`[discord] WARNING: ${FILE} could not be written (${error.code || "write failed"}).`);
  }
  return next || found;
}

// The server is connected again: the service holds a new registration, which an old
// removal must not end. Messages about finished removals go too.
export function dropRemovalsOf(config, guildId) {
  const entries = readRemovals(config);
  const kept = entries.filter((entry) => entry.guildId !== guildId && isOpen(entry));
  if (kept.length === entries.length) return;
  try {
    writeRemovals(config, kept);
  } catch (error) {
    // Its keys no longer work at the service, so a retry changes nothing there.
    console.warn(`[discord] WARNING: ${FILE} could not be written (${error.code || "write failed"}).`);
  }
}

// What the page may see: no key, no id of the server. unfinished: this console has not
// made its own change yet, so the bot may still have access.
export function removalView({ id, guildName, trigger, state, reason, bot, local, createdAt, lastTryAt, nextAt, until }) {
  const time = (value) => new Date(value).toISOString();
  return {
    id, guildName, trigger, state, ...(reason ? { reason } : {}), ...(bot ? { bot } : {}), ...(local ? { unfinished: true } : {}), requestedAt: time(createdAt),
    ...(lastTryAt ? { lastTryAt: time(lastTryAt) } : {}), ...(isOpen({ state }) ? { nextTryAt: time(nextAt), until: time(until) } : {})
  };
}

export const removalViews = (config) => readRemovals(config).filter(({ kind }) => kind === "connection").map(removalView);
