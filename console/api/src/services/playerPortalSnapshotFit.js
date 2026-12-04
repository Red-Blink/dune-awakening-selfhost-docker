// Keeps one Player Portal snapshot under the size the hosted portal is known to
// store. The hosted service answers HTTP 200 {"stored":0} and keeps nothing for
// a single snapshot above roughly 750 KiB (stored at 760,075 bytes, discarded at
// 780,021 bytes, measured), so a large account never leaves "Preparing Your
// Player Data". The ceiling below is a conservative guard, not the hosted limit.
//
// Pure and total: the input is never mutated and this function never throws.
export const PLAYER_PORTAL_SNAPSHOT_MAX_BYTES = 700 * 1024;

// Shedding order. Rows are cut from the end of a list. `floor` is the number of
// rows kept in the first pass so a list is never emptied while something else can
// still give; the second pass (floor 0) only runs when the first pass was not
// enough, so the account still uploads a usable page. Storage is cut first among
// the large lists because it is the only one that carries truncation fields
// (`truncated`, `omittedItemRows`) the portal already receives; journeys and the
// missing-unlock lists have none and the hosted schema is closed to us.
const STAGES = [
  { step: "unlocks.missingResearch", path: ["unlocks", "missingResearch"], floor: 25 },
  { step: "unlocks.missingSchematics", path: ["unlocks", "missingSchematics"], floor: 25 },
  { step: "storage.items", path: ["storage", "items"], floor: 50, storage: true },
  { step: "journeys.completed", path: ["journeys", "completed"], floor: 100 },
  { step: "unlocks.missingResearch", path: ["unlocks", "missingResearch"], floor: 0 },
  { step: "unlocks.missingSchematics", path: ["unlocks", "missingSchematics"], floor: 0 },
  { step: "storage.items", path: ["storage", "items"], floor: 0, storage: true },
  { step: "journeys.completed", path: ["journeys", "completed"], floor: 0 },
  { step: "journeys.current", path: ["journeys", "current"], floor: 0 }
];

const MAX_MEASUREMENTS = 400;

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

// Returns a new snapshot where only the touched path is copied.
function withRows(snapshot, stage, count) {
  const data = snapshot.data;
  const parent = data[stage.path[0]];
  const rows = parent[stage.path[1]];
  const nextParent = { ...parent, [stage.path[1]]: rows.slice(0, count) };
  if (stage.storage) {
    const total = Number(parent.totalItemRows);
    nextParent.truncated = true;
    nextParent.omittedItemRows = Number.isFinite(total)
      ? Math.max(0, Math.trunc(total) - count)
      : (Number(parent.omittedItemRows) || 0) + (rows.length - count);
  }
  return { ...snapshot, data: { ...data, [stage.path[0]]: nextParent } };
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
    let measurements = 0;
    const shed = [];
    for (const stage of STAGES) {
      if (bytes <= maxBytes) break;
      const rows = readArray(current.data, stage.path);
      if (!rows || rows.length <= stage.floor) continue;
      const before = rows.length;

      // Everything above the floor goes if even the floor does not fit.
      let best = stage.floor;
      let candidate = withRows(current, stage, stage.floor);
      let candidateBytes = measure(candidate);
      measurements += 1;
      if (candidateBytes <= maxBytes) {
        // Largest kept row count that fits (rows before `lo` fit, `hi` does not).
        let lo = stage.floor;
        let hi = before;
        let bestSnapshot = candidate;
        let bestBytes = candidateBytes;
        while (hi - lo > 1 && measurements < MAX_MEASUREMENTS) {
          const mid = Math.floor((lo + hi) / 2);
          const trial = withRows(current, stage, mid);
          const trialBytes = measure(trial);
          measurements += 1;
          if (trialBytes <= maxBytes) {
            lo = mid;
            bestSnapshot = trial;
            bestBytes = trialBytes;
          } else {
            hi = mid;
          }
        }
        best = lo;
        candidate = bestSnapshot;
        candidateBytes = bestBytes;
      }
      current = candidate;
      bytes = candidateBytes;
      shed.push({ step: stage.step, kept: best, dropped: before - best, bytesAfter: bytes });
    }
    return { snapshot: current, originalBytes, bytes, fits: bytes <= maxBytes, shed };
  } catch {
    // A shape we cannot measure cannot be uploaded either; never throw into the
    // reporter, which would stop every other player's upload.
    return { snapshot, originalBytes, bytes: originalBytes, fits: false, shed: [], error: true };
  }
}
