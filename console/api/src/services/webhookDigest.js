// Decides which Discord message a map start or stop belongs to. Maps that start
// shortly after each other share one message, and a stop updates the message
// that announced the start.
import { randomUUID } from "node:crypto";

// A message takes new maps for this long; later ones get a new message, which
// notifies and is not buried further up in the channel.
const OPEN_MS = 10 * 60_000;
// Discord allows 40 components per message; six maps with pictures use 35.
const MAX_MAPS = 6;
// How long a running map's message is remembered for its stop.
const KEEP_MS = 24 * 60 * 60_000;
const MAX_DIGESTS = 20;

// A map in a message. Without startedAt, only its stop was seen.
export function digestEntry(row) {
  const stopped = row.action === "stopped";
  return {
    map: row.map, partitionId: row.partitionId, source: row.source,
    startedAt: stopped ? "" : row.at, stoppedAt: stopped ? row.at : "", reason: stopped ? row.reason : ""
  };
}

const isRunning = (entry) => !entry.stoppedAt;
const sameMap = (entry, row) => entry.map.toLowerCase() === row.map.toLowerCase() && entry.partitionId === row.partitionId;

// The digest a journal row belongs to, or null for a new message.
function digestFor(digests, row, now) {
  const stop = row.action === "stopped";
  if (stop) {
    const announced = digests.findLast((digest) => digest.maps.some((entry) => isRunning(entry) && sameMap(entry, row)));
    if (announced) return announced;
  }
  const last = digests.at(-1);
  if (!last || now - last.openedAt >= OPEN_MS || last.maps.length >= MAX_MAPS) return null;
  // Stops of maps nobody announced collect in a message of their own.
  return (stop ? last.maps.every((entry) => !entry.startedAt) : last.maps.some(isRunning)) ? last : null;
}

function add(digest, row) {
  const stop = row.action === "stopped";
  const index = stop ? digest.maps.findLastIndex((entry) => isRunning(entry) && sameMap(entry, row)) : -1;
  const maps = index < 0 ? [...digest.maps, digestEntry(row)]
    : digest.maps.map((entry, at) => at === index ? { ...entry, stoppedAt: row.at, reason: row.reason } : entry);
  return { ...digest, maps, updatedAt: row.at };
}

// The message for the first row and how many of the following rows go into the
// same one, so a burst of starts is a single request.
export function planDigest(digests, rows, now) {
  const target = digestFor(digests, rows[0], now)
    || { id: randomUUID(), messageId: "", openedAt: now, maps: [] };
  let digest = add(target, rows[0]);
  let count = 1;
  while (count < rows.length && digestFor(storeDigest(digests, digest, now), rows[count], now)?.id === digest.id) {
    digest = add(digest, rows[count]);
    count += 1;
  }
  return { digest, count };
}

// Digests worth keeping after `digest` was sent: still open or with a running map.
export function storeDigest(digests, digest, now) {
  const next = digests.some((entry) => entry.id === digest.id)
    ? digests.map((entry) => entry.id === digest.id ? digest : entry)
    : [...digests, digest];
  return next.filter((entry) => now - entry.openedAt < OPEN_MS || (now - entry.openedAt < KEEP_MS && entry.maps.some(isRunning))).slice(-MAX_DIGESTS);
}
