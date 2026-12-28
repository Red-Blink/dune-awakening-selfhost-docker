import { readFileSync, rmSync, statSync } from "node:fs";
import { writeJsonAtomic } from "../jsonStore.js";

const MAX_PERSISTED_CACHE_BYTES = 64 * 1024;

export function createUpdateCheckCache(config, options = {}) {
  const collect = options.collect; // required, injected by caller
  const now = options.now || Date.now;
  const cacheMs = Math.max(0, Number(options.cacheMs ?? config.updateCheckCacheMs ?? 30 * 60 * 1000));
  const cacheFile = options.cacheFile === undefined ? config.updateCheckCacheFile : options.cacheFile;
  let cached = null;
  let inFlight = null;
  let generation = 0;
  let diskStamp;
  let failure = null;
  const errorCacheMs = Math.max(0, Number(options.errorCacheMs || 0));

  // Scheduled and CLI updates remove the on-disk result from another process.
  // A missing cache from the start is valid on a read-only installation.
  function fileStamp() {
    try {
      const stat = statSync(cacheFile, { bigint: true });
      return `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
    } catch {
      return null;
    }
  }

  function loadDiskCache() {
    if (!cacheFile) return;
    const stamp = fileStamp();
    if (stamp === diskStamp) return;
    if (diskStamp !== undefined) generation += 1;
    diskStamp = stamp;
    cached = null;
    failure = null;
    if (!stamp) return;
    try {
      if (statSync(cacheFile).size > MAX_PERSISTED_CACHE_BYTES) return;
      cached = normalizeEntry(JSON.parse(readFileSync(cacheFile, "utf8")));
    } catch {
      cached = null;
    }
  }

  function persist(entry) {
    if (!cacheFile) return;
    try {
      writeJsonAtomic(cacheFile, entry, 0o600);
      diskStamp = fileStamp();
    } catch {
      // A read-only runtime directory must not make a successful Steam check
      // fail. The current process can still reuse its in-memory result.
    }
  }

  async function read(readOptions = {}) {
    loadDiskCache();
    const currentTime = now();
    if (failure && currentTime < failure.until) throw failure.error;
    if (!readOptions.fresh && cached && currentTime - cached.sampledAtMs < cacheMs) {
      return { ...cached, fromCache: true };
    }
    if (inFlight?.generation === generation) {
      if (readOptions.repairDns && !inFlight.repairDns) {
        return inFlight.promise.catch(() => {}).then(() => read(readOptions));
      }
      return inFlight.promise.then((entry) => ({ ...entry, fromCache: false }));
    }
    const collectionGeneration = generation;
    const pending = Promise.resolve().then(() => collect({ repairDns: readOptions.repairDns === true })).then((result) => {
      if (collectionGeneration === generation) {
        loadDiskCache();
        if (collectionGeneration !== generation) return read();
      }
      const sampledAtMs = now();
      const entry = { ...result, sampledAtMs, sampledAt: new Date(sampledAtMs).toISOString() };
      if (collectionGeneration === generation) {
        failure = null;
        cached = entry;
        persist(entry);
      }
      return entry;
    }).catch((error) => {
      if (collectionGeneration === generation && errorCacheMs > 0) failure = { error, until: now() + errorCacheMs };
      throw error;
    }).finally(() => {
      if (inFlight?.promise === pending) inFlight = null;
    });
    inFlight = { generation: collectionGeneration, promise: pending, repairDns: readOptions.repairDns === true };
    return pending.then((entry) => ({ ...entry, fromCache: false }));
  }

  function peek() {
    loadDiskCache();
    const currentTime = now();
    if (cached && currentTime - cached.sampledAtMs < cacheMs) {
      return { ...cached, fromCache: true };
    }
    return null;
  }

  function invalidate() {
    generation += 1;
    cached = null;
    failure = null;
    if (cacheFile) {
      try { rmSync(cacheFile, { force: true }); } catch { /* best effort */ }
      diskStamp = fileStamp();
    }
  }
  return { read, peek, invalidate };
}

function normalizeEntry(value) {
  if (!value || typeof value !== "object") throw new Error("Invalid update-check cache");
  const code = Number(value.code);
  const sampledAtMs = Number(value.sampledAtMs);
  if (![0, 100].includes(code) || !Number.isFinite(sampledAtMs) || sampledAtMs <= 0) {
    throw new Error("Invalid update-check cache");
  }
  const stdout = typeof value.stdout === "string" ? value.stdout : "";
  const stderr = typeof value.stderr === "string" ? value.stderr : "";
  if (stdout.length + stderr.length > MAX_PERSISTED_CACHE_BYTES) throw new Error("Update-check cache is too large");
  return {
    code,
    stdout,
    stderr,
    sampledAtMs,
    sampledAt: new Date(sampledAtMs).toISOString()
  };
}
