import { basesWaterFill, listBases, listQueuedBaseDeletes, listQueuedGeneratorRefills, listQueuedWaterRefills } from "../duneDb.js";
import { readAutoRefillState } from "./autoRefill.js";
import { readAutoRefillWaterState } from "./autoRefillWater.js";

// How full every base is, so the page can put what runs out first on top.
// Fuel and water levels move slowly; one reading serves all viewers for a while.
const CACHE_MS = 60_000;
const PAGE_SIZE = 200;
const MAX_BASES = 5000;
export const LOW_PERCENT = 40;

const percent = (stored, capacity) => capacity > 0 ? Math.min(100, Math.max(0, Math.round(stored / capacity * 1000) / 10)) : null;

// Fuel in all power devices against what they can hold. Windtraps and cooling
// systems are not power, and a type without a known capacity cannot be measured.
export function powerPercent(row) {
  if (!row.generatorDataAvailable) return null;
  const devices = (row.generators || []).filter((device) => !["windtrap", "largeWindtrap", "coolingSystem"].includes(device.type) && device.fuelCapacity > 0);
  return percent(devices.reduce((sum, device) => sum + device.fuelCells, 0), devices.reduce((sum, device) => sum + device.fuelCapacity, 0));
}

function supply(row, water) {
  const power = powerPercent(row);
  // Nothing queued in any generator is 0 hours; no generators at all is unknown.
  const hours = !row.generatorDataAvailable || !row.generatorCount ? null : row.generatorAllUnstocked ? 0 : Math.floor(row.generatorRuntimeSeconds / 3600);
  return { baseId: Number(row.base_id), name: row.name, ownerName: row.owner_name, power, hours, water: water ? percent(water.stored, water.capacity) : null };
}

// Shortest reserve first; bases without generators follow by their water.
export function compareSupplies(a, b) {
  return (a.hours ?? Infinity) - (b.hours ?? Infinity) || (a.power ?? 101) - (b.power ?? 101) || (a.water ?? 101) - (b.water ?? 101) || a.baseId - b.baseId;
}

export function createBaseSupplies({ getDb, repoRoot, now = () => Date.now(), list = listBases, waterFill = basesWaterFill }) {
  let cached = null;
  let running = null;

  async function read() {
    const db = getDb();
    const rows = [];
    for (let page = 0; rows.length < MAX_BASES; page += 1) {
      const result = await list(db, { page, pageSize: PAGE_SIZE, sortColumn: "base_id" });
      if (!result.capabilities?.bases) return { supported: false, reason: result.reason || "Bases are unsupported by the detected database schema.", bases: [] };
      rows.push(...result.rows);
      if (result.rows.length < PAGE_SIZE) break;
    }
    // Without water data the page still shows power.
    const water = await waterFill(db, rows.map((row) => row.base_id)).catch(() => new Map());
    return { supported: true, bases: rows.map((row) => supply(row, water.get(String(row.base_id)))).sort(compareSupplies) };
  }

  async function supplies({ fresh = false } = {}) {
    if (!fresh && cached && now() - cached.at < CACHE_MS) return cached.value;
    // A read that is already running may have begun before the refill the caller wants to see.
    if (running && !fresh) return running;
    const mine = read().then((value) => { if (running === mine) cached = { at: now(), value }; return value; }).finally(() => { if (running === mine) running = null; });
    running = mine;
    return mine;
  }

  function lowNow(entry, queued) {
    const id = entry.baseId;
    return !queued.deletes.has(id) && ((entry.power !== null && entry.power < LOW_PERCENT && !queued.fuel.has(id)) || (entry.water !== null && entry.water < LOW_PERCENT && !queued.water.has(id)));
  }

  // The base list, ordered by supply and optionally narrowed to the bases that
  // need a refill or have no automatic one. Everything else is listBases itself.
  async function page(params) {
    const { need = "", ...options } = params;
    if (options.sortColumn !== "supply" && !need) return list(getDb(), options);
    const { bases } = await supplies();
    let ids = bases;
    if (need === "low") {
      const set = (entries) => new Set(entries.filter((entry) => !entry.vehicleId).map((entry) => Number(entry.baseId)));
      const queued = { fuel: set(listQueuedGeneratorRefills(repoRoot)), water: set(listQueuedWaterRefills(repoRoot)), deletes: set(listQueuedBaseDeletes(repoRoot)) };
      ids = bases.filter((entry) => lowNow(entry, queued));
    } else if (need === "manual") {
      const fuel = readAutoRefillState(repoRoot).bases, water = readAutoRefillWaterState(repoRoot).bases;
      ids = bases.filter((entry) => !fuel[entry.baseId] && !water[entry.baseId]);
    }
    return list(getDb(), { ...options, rankedIds: ids.map((entry) => entry.baseId), onlyRanked: need === "low" || need === "manual" });
  }

  return { supplies, page };
}
