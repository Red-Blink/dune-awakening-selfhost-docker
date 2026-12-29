import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { partitionContainerCandidates } from "./coriolisSeed.js";

// Fixed input shipped with the Console. Never accept a command, path, script,
// container name or game address from the client.
const reader = readFileSync(new URL("./liveMapShipwrecks.py", import.meta.url));
// The instance each map's server runs; the reader refuses any other process.
const instances = { HaggaBasin: "Survival_1", DeepDesert: "DeepDesert_1" };
const unavailable = { status: "unavailable", rows: [] };

function readSites(container, instance) {
  return new Promise((resolve, reject) => {
    const child = execFile("docker", ["exec", "-i", container, "python3", "-IBS", "-", instance],
      { timeout: 7000, maxBuffer: 32 * 1024 }, (error, stdout) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
      });
    child.stdin.on("error", reject);
    child.stdin.end(reader);
  });
}

function markers(snapshot, map, partitionId, bounds) {
  if (snapshot?.status === "unsupported") return { status: "unsupported", rows: [] };
  const sites = snapshot?.sites;
  if (snapshot?.status !== "ready" || !Array.isArray(sites) || sites.length > 256) return unavailable;
  const rows = [];
  const seen = new Set();
  for (const site of sites) {
    if (!Array.isArray(site) || site.length !== 4) return unavailable;
    const [key, x, y, z] = site;
    if (typeof key !== "string" || !/^[a-f0-9]{16}$/.test(key) || seen.has(key)
      || ![x, y, z].every(Number.isSafeInteger) || Math.abs(z) > 1000000
      || x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) return unavailable;
    seen.add(key);
    rows.push({
      id: `wreck-${partitionId}-${key}`, type: "shipwreck_active", name: "Crashed Ship",
      map, partition_id: partitionId, x, y, z
    });
  }
  return { status: "ready", rows };
}

// Share a bounded snapshot across viewers. Never fall back to a different
// partition or serve an older success after a failed read.
export function createShipwreckLayer(read = readSites, now = Date.now) {
  const cache = new Map();
  return async function liveMapShipwrecks(partitionId, partitions, maps) {
    if (!/^[1-9][0-9]{0,8}$/.test(partitionId)) return unavailable;
    const id = Number(partitionId);
    const partition = partitions.find(row => Object.hasOwn(instances, row.map) && row.partition_id === id);
    if (!partition || partition.alive !== true || partition.ready !== true) {
      cache.delete(id);
      return unavailable;
    }
    const cached = cache.get(id);
    if (cached && cached.expires > now()) return cached.promise;
    const { map } = partition;
    // Only the selected partition's own container: siblings hold different wrecks.
    const [container] = partitionContainerCandidates(map, id);
    if (!container) return unavailable;
    const bounds = maps[map].teleportBounds || maps[map];
    for (const [key, item] of cache) if (item.expires <= now()) cache.delete(key);
    if (cache.size >= 32) return unavailable;
    const promise = Promise.resolve().then(() => read(container, instances[map]))
      .then(snapshot => markers(snapshot, map, id, bounds)).catch(() => unavailable);
    cache.set(id, { promise, expires: now() + 15000 });
    return promise;
  };
}

export const liveMapShipwrecks = createShipwreckLayer();
