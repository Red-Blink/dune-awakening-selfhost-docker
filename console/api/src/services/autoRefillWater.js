import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { audit } from "../audit.js";
import { redact } from "../redact.js";
import { clampInt, writeJsonAtomic } from "../jsonStore.js";
import { resolveAutoRefillSetting } from "./autoRefillSettings.js";

// Opt-in per-base automatic water refills. Mirrors autoRefill.js (generator
// auto-refill) exactly, with its own enrollment file and separately configurable
// threshold/interval so the two subsystems never share state or interfere
// with each other. This owns only the enrollment list and the daily
// decision; the refill itself goes through the pending water-refill queue in
// duneDb.js, so the write still lands in a window where the base's map is
// confirmed down and is still audited by the flush.
const AUTO_REFILL_WATER_PATH = "runtime/generated/auto-refill-water-bases.json";

// Bounded well under the queue's own MAX_PENDING_REFILLS (500) so a scan that
// enqueues every enrolled base can never overflow it.
const MAX_AUTO_REFILL_WATER_BASES = 200;
const MAX_RUN_DETAIL_LENGTH = 500;

// How many completed queue cycles a base gets before auto-refill stops trying.
// Mirrors MAX_REFILL_FLUSH_ATTEMPTS: some bases cannot be fixed by a refill at
// all, and queueing a write against player property daily forever is not an
// acceptable answer to that. Reset the moment a scan finds the base healthy.
const MAX_CONSECUTIVE_QUEUES = 3;

// How far out an overdue scan is armed at boot. See the note in tick().
const OVERDUE_ARM_DELAY_MS = 5 * 60 * 1000;

// Layered like the generator twin in autoRefill.js -- see the note there.
// Distinct settings keys and env vars, so the two tune independently.
export function autoRefillWaterThresholdPercent(env = process.env, repoRoot = "") {
  return resolveAutoRefillSetting("waterThresholdPercent", { env, repoRoot });
}

export function autoRefillWaterIntervalHours(env = process.env, repoRoot = "") {
  return resolveAutoRefillSetting("waterIntervalHours", { env, repoRoot });
}

function autoRefillWaterFile(repoRoot) {
  return resolve(repoRoot || "", AUTO_REFILL_WATER_PATH);
}

// Keeps only a parseable timestamp: a hand-edited nextRunAt that does not parse
// must read as "unset" rather than as a date in the distant past or future.
function isoField(value) {
  if (typeof value !== "string") return "";
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return "";
  return new Date(parsed).toISOString();
}

function normalizeEntry(entry) {
  const source = entry && typeof entry === "object" ? entry : {};
  // Checked before Number(), which turns null and "" into 0 -- that would make a
  // base with no water storage at all persist as 0% and read as starved.
  const raw = source.lastLowestPercent;
  const percent = raw === null || raw === undefined || raw === "" ? Number.NaN : Number(raw);
  return {
    enabledAt: isoField(source.enabledAt),
    lastCheckedAt: isoField(source.lastCheckedAt),
    lastQueuedAt: isoField(source.lastQueuedAt),
    // A device can hold more than its cap if it was filled by hand, so the
    // ceiling is generous; the point is only that it stays a bounded number.
    lastLowestPercent: Number.isFinite(percent) ? Math.min(Math.max(percent, 0), 10000) : null,
    consecutiveQueues: clampInt(source.consecutiveQueues, 0, 0, MAX_CONSECUTIVE_QUEUES),
    stalledAt: isoField(source.stalledAt)
  };
}

function normalizeState(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const rawBases = source.bases && typeof source.bases === "object" && !Array.isArray(source.bases)
    ? source.bases
    : {};
  const bases = {};
  let overCap = 0;
  for (const [key, value] of Object.entries(rawBases)) {
    const baseId = Math.floor(Number(key));
    if (!Number.isInteger(baseId) || baseId < 1) continue;
    // `continue` rather than `break` so the count below is the real overage.
    if (Object.keys(bases).length >= MAX_AUTO_REFILL_WATER_BASES) {
      overCap += 1;
      continue;
    }
    bases[String(baseId)] = normalizeEntry(value);
  }
  // Every write path re-normalizes, so a silent truncation here would erase the
  // dropped bases permanently on the next save. Say so, as the pending refill
  // queue does when it discards state it cannot use.
  if (overCap) {
    console.warn(`Auto-refill water enrollment lists more than ${MAX_AUTO_REFILL_WATER_BASES} bases; ignoring ${overCap} beyond the cap.`);
  }
  const cargo = {};
  for (const [key, value] of Object.entries(source.cargo || {})) {
    const vehicleId = Number(key);
    const baseId = Number(value?.baseId);
    if (!Number.isSafeInteger(vehicleId) || vehicleId < 1 || !Number.isSafeInteger(baseId) || baseId < 1) continue;
    if (Object.keys(cargo).length >= MAX_AUTO_REFILL_WATER_BASES) break;
    cargo[String(vehicleId)] = { ...normalizeEntry(value), baseId };
  }
  return {
    schemaVersion: 1,
    nextRunAt: isoField(source.nextRunAt),
    lastRunAt: isoField(source.lastRunAt),
    lastRunStatus: String(source.lastRunStatus ?? "").slice(0, 40),
    lastRunDetail: String(source.lastRunDetail ?? "").slice(0, MAX_RUN_DETAIL_LENGTH),
    bases,
    ...(Object.keys(cargo).length ? { cargo } : {})
  };
}

function waterEnrollment(state) {
  return {
    ...state.bases,
    ...Object.fromEntries(Object.entries(state.cargo || {}).map(([id, entry]) => [`vehicle:${id}`, entry]))
  };
}

// A corrupt or hand-edited file never blocks the console: it degrades to an
// empty enrollment, which is also the safe direction (nothing gets refilled).
export function readAutoRefillWaterState(repoRoot) {
  const file = autoRefillWaterFile(repoRoot);
  if (!existsSync(file)) return normalizeState({});
  try {
    return normalizeState(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    console.warn(`Ignoring unreadable auto-refill water enrollment file: ${redact(error?.message || "Unexpected error.")}`);
    return normalizeState({});
  }
}

// Deliberately synchronous read-modify-write, matching
// writeQueuedWaterRefills in duneDb.js: with no await between read and
// write, two requests in one console process cannot drop each other's change.
// The temp-file rename covers crash safety.
export function writeAutoRefillWaterState(repoRoot, state) {
  const file = autoRefillWaterFile(repoRoot);
  const next = normalizeState(state);
  writeJsonAtomic(file, next);
  return next;
}

export function isAutoRefillWaterEnabled(repoRoot, baseId) {
  const target = Math.floor(Number(baseId));
  if (!Number.isInteger(target) || target < 1) return false;
  return Boolean(readAutoRefillWaterState(repoRoot).bases[String(target)]);
}

// Water twin of clampAutoRefillNextRun in autoRefill.js -- see the note there
// for why this clamps toward now only and why it is safe to call on every save.
export function clampAutoRefillWaterNextRun(repoRoot, { now = () => Date.now(), env = process.env } = {}) {
  const state = readAutoRefillWaterState(repoRoot);
  if (!Object.keys(waterEnrollment(state)).length || !state.nextRunAt) return state.nextRunAt;
  const latest = now() + autoRefillWaterIntervalHours(env, repoRoot) * 3600000;
  const current = Date.parse(state.nextRunAt);
  if (Number.isFinite(current) && current <= latest) return state.nextRunAt;
  return writeAutoRefillWaterState(repoRoot, { ...state, nextRunAt: new Date(latest).toISOString() }).nextRunAt;
}

// Idempotent in both directions: a double-clicked toggle is not an error.
export function setBaseAutoRefillWater(repoRoot, baseId, enabled, { now = () => Date.now(), env = process.env } = {}) {
  const target = Number(baseId);
  if (!Number.isInteger(target) || target < 1) throw new Error("Invalid base id");
  return changeWaterEnrollment(repoRoot, "bases", target, enabled, { now, env });
}

export function setCargoAutoRefillWater(repoRoot, baseId, vehicleId, enabled, { now = () => Date.now(), env = process.env } = {}) {
  const base = Number(baseId);
  const target = Number(vehicleId);
  if (!Number.isSafeInteger(base) || base < 1 || !Number.isSafeInteger(target) || target < 1) {
    throw new Error("Invalid water cargo refill target");
  }
  return changeWaterEnrollment(repoRoot, "cargo", target, enabled, { now, env, baseId: base });
}

function changeWaterEnrollment(repoRoot, collection, target, enabled, { now, env, baseId }) {
  const state = readAutoRefillWaterState(repoRoot);
  const key = String(target);
  const entries = { ...state[collection] };
  const wasEnabled = Boolean(entries[key]);
  const wasEmpty = Object.keys(waterEnrollment(state)).length === 0;

  if (enabled) {
    if (!entries[key] || (collection === "cargo" && entries[key].baseId !== baseId)) {
      if (!entries[key] && Object.keys(entries).length >= MAX_AUTO_REFILL_WATER_BASES) {
        const label = collection === "cargo" ? "water cargo containers" : "bases";
        throw new Error(`Auto-refill water already covers ${MAX_AUTO_REFILL_WATER_BASES} ${label}. Turn it off somewhere before adding another.`);
      }
      entries[key] = normalizeEntry({ enabledAt: new Date(now()).toISOString() });
      if (collection === "cargo") entries[key].baseId = baseId;
    }
  } else {
    delete entries[key];
  }

  const updated = { ...state, [collection]: entries };
  const remaining = Object.keys(waterEnrollment(updated)).length;
  let nextRunAt = state.nextRunAt;
  if (!remaining) {
    nextRunAt = "";
  } else if (wasEmpty || !nextRunAt) {
    // Arm a full interval out, so turning auto-refill on never fires an
    // immediate surprise write into a base the operator was still looking at.
    nextRunAt = new Date(now() + autoRefillWaterIntervalHours(env, repoRoot) * 3600000).toISOString();
  }

  const next = writeAutoRefillWaterState(repoRoot, { ...updated, nextRunAt });
  return {
    ok: true,
    ...(collection === "cargo" ? { baseId, vehicleId: target } : { baseId: target }),
    enabled: Boolean(next[collection]?.[key]),
    newlyEnabled: enabled && !wasEnabled,
    total: Object.keys(entries).length
  };
}

// Shape returned by GET /api/bases/auto-refill-water.
export function autoRefillWaterPublicState(repoRoot, { env = process.env } = {}) {
  const state = readAutoRefillWaterState(repoRoot);
  return {
    thresholdPercent: autoRefillWaterThresholdPercent(env, repoRoot),
    intervalHours: autoRefillWaterIntervalHours(env, repoRoot),
    nextRunAt: state.nextRunAt,
    lastRunAt: state.lastRunAt,
    lastRunStatus: state.lastRunStatus,
    lastRunDetail: state.lastRunDetail,
    total: Object.keys(state.bases).length,
    bases: Object.entries(state.bases)
      .map(([key, entry]) => ({ baseId: Number(key), ...entry }))
      .sort((a, b) => a.baseId - b.baseId)
  };
}

export function createAutoRefillWaterScheduler(options = {}) {
  const {
    config,
    // A getter, not the pool: server.js reassigns `db` when the connection is
    // reconfigured, and a captured reference would keep using the dead pool.
    getDb,
    duneDb,
    now = () => Date.now(),
    auditImpl = audit,
    log = console,
    failureBackoffMs = 60000,
    overdueArmDelayMs = OVERDUE_ARM_DELAY_MS,
    env = process.env
  } = options;

  // Instance-scoped guards, the same role carePackageAutoRunning plays in
  // server.js and `running` plays in createAddonJobScheduler.
  let running = false;
  let runningPromise = null;
  let nextAllowedAttemptAt = 0;
  let armedForThisProcess = false;

  function intervalMs() {
    return autoRefillWaterIntervalHours(env, config.repoRoot) * 3600000;
  }

  function auditSafely(action, detail) {
    try {
      auditImpl(config, null, action, detail);
    } catch (error) {
      log.error(`Auto-refill water audit failed: ${redact(error?.message || "Unexpected error.")}`);
    }
  }

  function persistRunCompletion(completedAtMs, outcomes, removed, status, detail, { preserveNextRunAt = false } = {}) {
    // Re-read before writing so a toggle that landed while the scan was in
    // flight is not clobbered, and so a base un-enrolled mid-scan is not
    // resurrected by its own outcome.
    const current = readAutoRefillWaterState(config.repoRoot);
    const bases = { ...current.bases };
    const cargo = { ...current.cargo };
    function entryFor(key) {
      return key.startsWith("vehicle:") ? [cargo, key.slice(8)] : [bases, key];
    }
    for (const key of removed) {
      const [entries, id] = entryFor(key);
      delete entries[id];
    }
    for (const [key, outcome] of outcomes) {
      const [entries, id] = entryFor(key);
      if (!entries[id]) continue;
      entries[id] = { ...entries[id], ...outcome };
    }
    const remaining = Object.keys(bases).length + Object.keys(cargo).length;
    writeAutoRefillWaterState(config.repoRoot, {
      ...current,
      bases,
      cargo,
      lastRunAt: new Date(completedAtMs).toISOString(),
      lastRunStatus: status,
      lastRunDetail: detail,
      // Re-arm from completion, not from run start, so a slow scan cannot
      // trigger back-to-back runs. A run where every base failed (status
      // "fail") never throws out of run(), so it would otherwise wait a full
      // interval before retrying a transient outage -- use the same short
      // backoff a failure that escapes run() gets instead.
      nextRunAt: remaining
        ? (preserveNextRunAt && status !== "fail" && current.nextRunAt
          ? current.nextRunAt
          : new Date(completedAtMs + (status === "fail" ? failureBackoffMs : intervalMs())).toISOString())
        : ""
    });
  }

  async function scanTarget(key, threshold, context) {
    const { enrollment, pendingKeys, pendingDeleteBaseIds, pendingDeleteVehicleIds, outcomes, removed, failures, counters } = context;
    const isCargo = key.startsWith("vehicle:");
    const vehicleId = isCargo ? Number(key.slice(8)) : null;
    const previous = enrollment[key] || {};
    const baseId = isCargo ? previous.baseId : Number(key);
    // See autoRefill.js's scanBase: a base marked for deletion is frozen from
    // every other write, so skip it rather than queue a refill that would
    // just be rejected.
    if (pendingDeleteBaseIds.has(baseId) || pendingDeleteVehicleIds.has(vehicleId)) return;
    const db = getDb();
    const priorQueues = previous.consecutiveQueues || 0;
    try {
      // A picked-up base must never be refilled. The enrollment route refuses
      // one, but a base can be picked up after it was enrolled, and it then
      // resolves to partition 0 -- which every queue treats as write-safe, so
      // the flush would apply the refill at once. Enrollment and stall
      // tracking are left untouched so a redeployed base picks up where it
      // left off. A failed check falls to the catch below as a failure,
      // never as "not backed up".
      if (await duneDb.baseIsBackedUp(db, baseId)) {
        counters.backedUp += 1;
        return;
      }
      const cargo = isCargo ? (await duneDb.baseWaterCargo(db, baseId)).find((row) => row.vehicleId === vehicleId) : null;
      if (isCargo && !cargo) {
        removed.push(key);
        counters.dropped += 1;
        auditSafely("vehicles.auto-refill-water-unenrolled", { baseId, vehicleId, reason: "water cargo is no longer available at this base" });
        return;
      }
      const levels = isCargo ? { lowestPercent: cargo.stored / cargo.capacity * 100, deviceCount: 1 } : await duneDb.baseWaterFuelLevels(db, baseId);
      counters.checked += 1;
      const lowest = levels.lowestPercent;
      const outcome = {
        lastCheckedAt: new Date(now()).toISOString(),
        lastLowestPercent: lowest,
        consecutiveQueues: priorQueues,
        stalledAt: previous.stalledAt || ""
      };

      // null means no recognised water storage -- which baseWaterDevices
      // reports both for a base with none built and for a base that no
      // longer exists, since it returns zero rows either way. Only
      // baseMapLocation separates them, so it is asked here rather than
      // relying on a later call that a null percent means we never reach.
      if (lowest === null) {
        await duneDb.baseMapLocation(db, baseId);
        outcome.consecutiveQueues = 0;
        outcome.stalledAt = "";
        outcomes.set(key, outcome);
        return;
      }

      // Healthy again: whatever kept it low before has been resolved.
      if (lowest >= threshold) {
        outcome.consecutiveQueues = 0;
        outcome.stalledAt = "";
        outcomes.set(key, outcome);
        return;
      }

      // An entry from an earlier scan is still waiting for its map to go down.
      // Re-queueing would replace it and reset its attempts to 0, defeating the
      // flush's three-strike backstop -- and a map that simply has not restarted
      // yet is not evidence that refills are failing, so the stall counter must
      // not advance either.
      if (pendingKeys.has(key)) {
        counters.alreadyQueued += 1;
        outcomes.set(key, outcome);
        return;
      }

      // Queued this many times without the water ever coming back up.
      // Something about this base cannot be fixed by a refill (a base
      // released or misconfigured, a flush that keeps failing until it drops
      // the entry), so stop rather than queue a write against player
      // property every day forever. This only fires once the prior queue
      // entry has left pendingBaseIds -- applied or dropped by the flush --
      // so a map that simply has not restarted yet never gets marked stalled
      // before its queued refill had a chance to land.
      if (priorQueues >= MAX_CONSECUTIVE_QUEUES) {
        counters.stalled += 1;
        const stalledNow = !previous.stalledAt;
        outcome.stalledAt = previous.stalledAt || new Date(now()).toISOString();
        if (stalledNow) {
          auditSafely(isCargo ? "vehicles.auto-refill-water-stalled" : "bases.auto-refill-water-stalled", {
            baseId,
            ...(isCargo ? { vehicleId } : {}),
            lowestPercent: lowest,
            thresholdPercent: threshold,
            consecutiveQueues: priorQueues
          });
        }
        outcomes.set(key, outcome);
        return;
      }

      const target = isCargo
        ? await duneDb.vehicleWriteTarget(db, vehicleId, { observed: context.observed })
        : await duneDb.baseRefillTarget(db, baseId, { observed: context.observed });
      if (!target.queueSupported) {
        // Enrollment is gated on the queue capability, so reaching here means
        // the database changed under a running console. Refusing keeps an
        // automated write out of a possibly-live base.
        failures.push(`${baseId}: water refill queueing is unsupported on this database`);
        outcomes.set(key, outcome);
        return;
      }
      if (isCargo && readAutoRefillWaterState(config.repoRoot).cargo?.[vehicleId]?.baseId !== baseId) return;
      duneDb.queueWaterRefill(config.repoRoot, {
        baseId,
        ...(isCargo ? { vehicleId } : {}),
        map: target.map,
        partitionId: target.partitionId
      });
      outcome.lastQueuedAt = new Date(now()).toISOString();
      outcome.consecutiveQueues = priorQueues + 1;
      counters.queued += 1;
      auditSafely(isCargo ? "vehicles.auto-refill-water-queued" : "bases.auto-refill-water-queued", {
        baseId,
        ...(isCargo ? { vehicleId } : {}),
        lowestPercent: lowest,
        thresholdPercent: threshold,
        deviceCount: levels.deviceCount,
        attempt: outcome.consecutiveQueues,
        map: target.map,
        partitionId: target.partitionId
      });
      // Do not mark stalled here: this refill was only just queued, not yet
      // applied. Stalling is decided on a later scan (above) once this queue
      // entry has left pendingBaseIds and water is still low.
      outcomes.set(key, outcome);
    } catch (error) {
      const message = String(error?.message || "Unexpected error.");
      // A base that no longer exists would otherwise be retried every day
      // forever. Every other error leaves the enrollment alone.
      if (/was not found/i.test(message)) {
        removed.push(key);
        counters.dropped += 1;
        auditSafely(isCargo ? "vehicles.auto-refill-water-unenrolled" : "bases.auto-refill-water-unenrolled", {
          baseId, ...(isCargo ? { vehicleId } : {}), reason: "target no longer exists"
        });
        return;
      }
      failures.push(`${baseId}: ${message}`);
    }
  }

  async function run(baseIds, enrollment, { preserveNextRunAt = false } = {}) {
    const threshold = autoRefillWaterThresholdPercent(env, config.repoRoot);
    const context = {
      enrollment,
      // Read once per scan: which bases already have an unflushed queue entry.
      pendingKeys: new Set(duneDb.listQueuedWaterRefills(config.repoRoot).map((entry) => entry.vehicleId ? `vehicle:${entry.vehicleId}` : String(entry.baseId))),
      pendingDeleteBaseIds: new Set(duneDb.listQueuedBaseDeletes(config.repoRoot).map((entry) => entry.baseId)),
      pendingDeleteVehicleIds: new Set((duneDb.listQueuedVehicleDeletes?.(config.repoRoot) || []).map((entry) => entry.vehicleId)),
      // Observed once per scan and reused by every base's baseRefillTarget call
      // below, rather than every base re-running the same world_partition scan.
      observed: await duneDb.observeRefillPartitions(getDb()),
      outcomes: new Map(),
      removed: [],
      failures: [],
      counters: { checked: 0, queued: 0, dropped: 0, stalled: 0, alreadyQueued: 0, backedUp: 0 }
    };
    const { outcomes, removed, failures, counters } = context;

    for (const key of baseIds) {
      await scanTarget(key, threshold, context);
    }

    const status = failures.length ? (failures.length >= baseIds.length ? "fail" : "partial") : "ok";
    const detail = failures.length
      ? redact(failures.join("; ")).slice(0, MAX_RUN_DETAIL_LENGTH)
      : `Checked ${counters.checked}, queued ${counters.queued}`;
    persistRunCompletion(now(), outcomes, removed, status, detail, { preserveNextRunAt });

    auditSafely("bases.auto-refill-water-scan", {
      enrolled: baseIds.length,
      thresholdPercent: threshold,
      ...counters,
      failures: failures.length,
      status
    });
    return { status, detail, ...counters, failures: failures.length };
  }

  async function executeRun(baseIds, enrollment, { preserveNextRunAt = false } = {}) {
    running = true;
    const promise = (async () => {
      try {
        return await run(baseIds, enrollment, { preserveNextRunAt });
      } catch (error) {
        // A failed first check uses the same short retry backoff as a failed
        // scheduled check, so enabling automation during a brief database
        // outage does not leave the base unchecked for a full day.
        nextAllowedAttemptAt = now() + failureBackoffMs;
        persistRunCompletion(
          now(),
          new Map(),
          [],
          "fail",
          redact(String(error?.message || "Unexpected error.")).slice(0, MAX_RUN_DETAIL_LENGTH),
          { preserveNextRunAt }
        );
        throw error;
      }
    })();
    runningPromise = promise;
    try {
      return await promise;
    } finally {
      if (runningPromise === promise) runningPromise = null;
      running = false;
    }
  }

  async function scanNow(baseId, { vehicleId } = {}) {
    const target = Math.floor(Number(baseId));
    if (!Number.isInteger(target) || target < 1) throw new Error("Invalid base id");

    // A scheduled scan may already be using the queue. Let it finish, then
    // re-read enrollment so a newly enabled base cannot miss its first check.
    while (runningPromise) {
      try { await runningPromise; } catch {}
    }
    const state = readAutoRefillWaterState(config.repoRoot);
    const key = vehicleId === undefined ? String(target) : `vehicle:${vehicleId}`;
    const enrollment = waterEnrollment(state);
    if (!enrollment[key]) return { status: "disabled", detail: "Auto-refill is not enabled for this target.", checked: 0, queued: 0, failures: 0 };
    return executeRun([key], enrollment, { preserveNextRunAt: true });
  }

  async function tick() {
    if (running) return;
    const startedAt = now();
    if (startedAt < nextAllowedAttemptAt) return;

    const state = readAutoRefillWaterState(config.repoRoot);
    const enrollment = waterEnrollment(state);
    const baseIds = Object.keys(enrollment);
    // Idle cost is one small file read and no database query at all, so this
    // can share the 10s background tick without adding load.
    if (!baseIds.length) {
      armedForThisProcess = false;
      return;
    }

    const dueAtMs = Date.parse(state.nextRunAt || "") || 0;
    if (!armedForThisProcess) {
      armedForThisProcess = true;
      if (!dueAtMs || dueAtMs <= startedAt) {
        // Overdue at boot. Arm a few minutes out rather than a full interval:
        // createAddonJobScheduler re-arms a whole interval, which is harmless at
        // 30 minutes but at 24 hours would let a host that restarts more often
        // than daily never scan at all. A few minutes also keeps the scan off
        // the boot path, where the stack is still coming up.
        writeAutoRefillWaterState(config.repoRoot, {
          ...state,
          nextRunAt: new Date(startedAt + overdueArmDelayMs).toISOString()
        });
        return;
      }
    }
    if (!dueAtMs) {
      writeAutoRefillWaterState(config.repoRoot, {
        ...state,
        nextRunAt: new Date(startedAt + intervalMs()).toISOString()
      });
      return;
    }
    if (startedAt < dueAtMs) return;

    return executeRun(baseIds, enrollment);
  }

  return {
    tick,
    scanNow,
    publicState: () => autoRefillWaterPublicState(config.repoRoot, { env }),
    thresholdPercent: () => autoRefillWaterThresholdPercent(env, config.repoRoot),
    intervalHours: () => autoRefillWaterIntervalHours(env, config.repoRoot)
  };
}
