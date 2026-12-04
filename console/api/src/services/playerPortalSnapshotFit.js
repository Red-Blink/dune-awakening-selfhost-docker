// Keeps one Player Portal snapshot under the size the hosted portal is known to
// store. The hosted service answers HTTP 200 {"ok":true,"stored":0} and keeps
// nothing for a single snapshot above roughly 750 KiB (stored at 760,075 bytes,
// discarded at 780,021 bytes, measured), so a large account never leaves
// "Preparing Your Player Data". The ceiling below is a conservative guard, not
// the hosted limit, which is unpublished.
//
// Pure and total: the input is never mutated and this function never throws.
export const PLAYER_PORTAL_SNAPSHOT_MAX_BYTES = 700 * 1024;

// Shedding order. Rows are cut from the end of a list. `floor` is the number of
// rows kept in the first pass so a list is not emptied while something else can
// still give; the final pass (floor 0) only runs when the first pass was not
// enough, so the account still uploads a usable page.
//
// Storage goes first because it is the only list that carries truncation fields
// (`truncated`, `omittedItemRows`) the portal already receives. The missing
// unlock lists and the journey lists have no such field and the hosted schema is
// closed to us, so a shortened one is not marked as shortened: they are cut only
// after storage is at its floor, and journeys last.
const STAGES = [
  { step: "storage.items", path: ["storage", "items"], floor: 50, storage: true },
  { step: "unlocks.missingResearch", path: ["unlocks", "missingResearch"], floor: 25 },
  { step: "unlocks.missingSchematics", path: ["unlocks", "missingSchematics"], floor: 25 },
  { step: "journeys.completed", path: ["journeys", "completed"], floor: 100 },
  { step: "storage.items", path: ["storage", "items"], floor: 0, storage: true },
  { step: "unlocks.missingResearch", path: ["unlocks", "missingResearch"], floor: 0 },
  { step: "unlocks.missingSchematics", path: ["unlocks", "missingSchematics"], floor: 0 },
  { step: "journeys.completed", path: ["journeys", "completed"], floor: 0 },
  { step: "journeys.current", path: ["journeys", "current"], floor: 0 }
];

const MAX_CORRECTIONS = 64;

function measure(value) {
  return Buffer.byteLength(JSON.stringify(value));
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readArray(data, path) {
  const parent = isObject(data) ? data[path[0]] : undefined;
  const list = isObject(parent) ? parent[path[1]] : undefined;
  return Array.isArray(list) ? list : null;
}

// The omitted-row count for storage: always the rows the portal was not sent.
function storageFlags(parent, rowsBefore, kept) {
  const total = parent.totalItemRows;
  return {
    truncated: true,
    omittedItemRows: typeof total === "number" && Number.isFinite(total)
      ? Math.max(0, Math.trunc(total) - kept)
      : (typeof parent.omittedItemRows === "number" && Number.isFinite(parent.omittedItemRows) ? parent.omittedItemRows : 0) + (rowsBefore - kept)
  };
}

// Returns a new snapshot where only the touched path is copied.
function withRows(snapshot, stage, count) {
  const data = snapshot.data;
  const parent = data[stage.path[0]];
  const rows = parent[stage.path[1]];
  const nextParent = { ...parent, [stage.path[1]]: rows.slice(0, count) };
  if (stage.storage) Object.assign(nextParent, storageFlags(parent, rows.length, count));
  return { ...snapshot, data: { ...data, [stage.path[0]]: nextParent } };
}

function segmentBytes(key, value) {
  return Buffer.byteLength(`"${key}":${JSON.stringify(value)}`);
}

// Size of the whole snapshot if the stage's list is cut to n rows, from the size of
// the current snapshot and per-row sizes measured once. Exact for JSON, so the
// search needs no further serialization; the result is still verified once.
function estimator(snapshot, bytes, stage, rows) {
  const prefix = new Array(rows.length + 1);
  prefix[0] = 0;
  for (let index = 0; index < rows.length; index += 1) {
    prefix[index + 1] = prefix[index] + Buffer.byteLength(JSON.stringify(rows[index]) ?? "null");
  }
  const listBytes = (n) => (n === 0 ? 2 : 2 + prefix[n] + (n - 1));
  const parent = snapshot.data[stage.path[0]];
  const flagDelta = (n) => {
    if (!stage.storage) return 0;
    const next = storageFlags(parent, rows.length, n);
    let delta = 0;
    for (const key of ["truncated", "omittedItemRows"]) {
      delta += segmentBytes(key, next[key]) - (Object.hasOwn(parent, key) && parent[key] !== undefined ? segmentBytes(key, parent[key]) : -1);
    }
    return delta;
  };
  return (n) => bytes - listBytes(rows.length) + listBytes(n) + flagDelta(n);
}

export function fitPlayerPortalSnapshot(snapshot, maxBytes = PLAYER_PORTAL_SNAPSHOT_MAX_BYTES) {
  let originalBytes = 0;
  try {
    originalBytes = measure(snapshot);
    if (originalBytes <= maxBytes) {
      return { snapshot, originalBytes, bytes: originalBytes, fits: true, shed: [] };
    }
    if (!isObject(snapshot) || snapshot.found !== true || !isObject(snapshot.data)) {
      // Nothing we know how to shrink; the caller decides what to do.
      return { snapshot, originalBytes, bytes: originalBytes, fits: false, shed: [] };
    }

    let current = snapshot;
    let bytes = originalBytes;
    const shed = [];
    for (const stage of STAGES) {
      if (bytes <= maxBytes) break;
      const rows = readArray(current.data, stage.path);
      if (!rows || rows.length <= stage.floor) continue;
      const before = rows.length;
      const sizeAt = estimator(current, bytes, stage, rows);

      // The largest kept row count that fits; the floor if even that is too big.
      let kept = stage.floor;
      if (sizeAt(stage.floor) <= maxBytes) {
        let lo = stage.floor;
        let hi = before;
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if (sizeAt(mid) <= maxBytes) lo = mid; else hi = mid;
        }
        kept = lo;
      }
      let candidate = withRows(current, stage, kept);
      let candidateBytes = measure(candidate);
      // The estimate is exact; if it were ever off, walk down until it really fits.
      for (let guard = 0; candidateBytes > maxBytes && kept > stage.floor && guard < MAX_CORRECTIONS; guard += 1) {
        kept = Math.max(stage.floor, kept - Math.max(1, Math.ceil((candidateBytes - maxBytes) / 64)));
        candidate = withRows(current, stage, kept);
        candidateBytes = measure(candidate);
      }
      current = candidate;
      bytes = candidateBytes;
      shed.push({ step: stage.step, kept, dropped: before - kept, bytesAfter: bytes });
    }
    return { snapshot: current, originalBytes, bytes, fits: bytes <= maxBytes, shed };
  } catch {
    // A shape we cannot measure cannot be uploaded either; never throw into the
    // reporter, which would stop every other player's upload.
    return { snapshot, originalBytes, bytes: originalBytes, fits: false, shed: [], error: true };
  }
}
