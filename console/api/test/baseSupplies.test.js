import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { actionForRoute } from "../src/actions.js";
import { basesWaterFill, listBases } from "../src/duneDb.js";
import { setBaseAutoRefill } from "../src/services/autoRefill.js";
import { createBaseSupplies, powerPercent } from "../src/services/baseSupplies.js";

const base = (id, overrides = {}) => ({
  base_id: String(id), name: `Base ${id}`, owner_name: "Chani", generatorDataAvailable: true, generatorCount: 1, generatorAllUnstocked: false,
  generatorRuntimeSeconds: 36_000, generators: [{ type: "fuel", fuelCells: 80, fuelCapacity: 100 }], ...overrides
});
const ROWS = [
  base(1),
  base(2, { generatorRuntimeSeconds: 7200, generators: [{ type: "fuel", fuelCells: 10, fuelCapacity: 100 }, { type: "windtrap", fuelCells: 5, fuelCapacity: 5 }] }),
  base(3, { generatorAllUnstocked: true, generatorRuntimeSeconds: 0, generators: [{ type: "fuel", fuelCells: 0, fuelCapacity: 100 }] }),
  base(4, { generatorCount: 0, generators: [] })
];

function withSupplies(run, { rows = ROWS } = {}) {
  const repoRoot = mkdtempSync(join(tmpdir(), "base-supplies-"));
  const calls = [];
  let time = 0;
  const service = createBaseSupplies({
    getDb: () => ({}), repoRoot, now: () => time,
    list: async (db, options) => { calls.push(options); return { capabilities: { bases: true }, rows: options.rankedIds ? [] : rows.slice(options.page * options.pageSize, (options.page + 1) * options.pageSize) }; },
    waterFill: async () => new Map([["1", { stored: 500, capacity: 1000 }], ["4", { stored: 100, capacity: 1000 }]])
  });
  return run({ service, calls, repoRoot, wait: (ms) => { time += ms; } }).finally(() => rmSync(repoRoot, { recursive: true, force: true }));
}

test("supplies put the shortest reserve first and keep unknown apart from empty", () => withSupplies(async ({ service }) => {
  const { bases } = await service.supplies();
  assert.deepEqual(bases, [
    { baseId: 3, name: "Base 3", ownerName: "Chani", power: 0, hours: 0, water: null },
    { baseId: 2, name: "Base 2", ownerName: "Chani", power: 10, hours: 2, water: null },
    { baseId: 1, name: "Base 1", ownerName: "Chani", power: 80, hours: 10, water: 50 },
    { baseId: 4, name: "Base 4", ownerName: "Chani", power: null, hours: null, water: 10 }
  ]);
  assert.equal(powerPercent(base(9, { generatorDataAvailable: false })), null);
}));

test("one reading serves a minute and concurrent viewers", () => withSupplies(async ({ service, calls, wait }) => {
  await Promise.all([service.supplies(), service.supplies()]);
  await service.supplies();
  assert.equal(calls.length, 1);
  await service.supplies({ fresh: true });
  assert.equal(calls.length, 2);
  wait(60_000);
  await service.supplies();
  assert.equal(calls.length, 3);
}));

test("the list is ranked by supply, narrowed on request, and otherwise untouched", () => withSupplies(async ({ service, calls, repoRoot }) => {
  await service.page({ q: "x", sortColumn: "name" });
  assert.deepEqual(calls.pop(), { q: "x", sortColumn: "name" });
  await service.page({ sortColumn: "supply" });
  assert.deepEqual(calls.pop(), { sortColumn: "supply", rankedIds: [3, 2, 1, 4], onlyRanked: false });
  await service.page({ sortColumn: "supply", need: "low" });
  assert.deepEqual(calls.pop().rankedIds, [3, 2, 4]);
  setBaseAutoRefill(repoRoot, 2, true);
  await service.page({ sortColumn: "name", need: "manual" });
  assert.deepEqual(calls.pop(), { sortColumn: "name", rankedIds: [3, 1, 4], onlyRanked: true });
}));

test("listBases orders by the given ranking and can keep only ranked bases", async () => {
  const calls = [];
  const db = { query: async (text, values = []) => { calls.push({ text, values }); return { rows: text.includes("to_regclass") ? [{ exists: true }] : [] }; } };
  await listBases(db, { q: "Sietch", sortColumn: "supply", rankedIds: [3, 2], onlyRanked: true, includeGenerators: false });
  const paged = calls.find((call) => call.text.includes("with matched as"));
  assert.match(paged.text, /having \(.* ilike \$1.*\) and min\(b\.id\) = any\(\$2::bigint\[\]\)/s);
  assert.match(paged.text, /order by array_position\(\$2::bigint\[\], id\) asc nulls last, id asc/);
  assert.deepEqual(paged.values, ["%Sietch%", [3, 2], 50, 0]);
});

test("water fill counts refillable holders only, in one bounded read", async () => {
  const calls = [];
  const db = { query: async (text, values = []) => {
    calls.push({ text, values });
    if (text.includes("to_regclass")) return { rows: [{ exists: true }] };
    if (text.includes("information_schema.columns")) return { rows: ["id", "owner_entity_id", "building_type", "is_hologram"].map((column_name) => ({ column_name })) };
    return { rows: [{ base_id: "7", capacity: 5000, stored: 1250 }] };
  } };
  assert.deepEqual([...await basesWaterFill(db, ["7"])], [["7", { stored: 1250, capacity: 5000 }]]);
  const read = calls.at(-1);
  assert.deepEqual(read.values[0], ["7"]);
  assert.equal(read.values[1].length, read.values[2].length);
  assert.ok(!read.values[1].some((type) => type.includes("icerefinery")));
  assert.equal((await basesWaterFill(db, [])).size, 0);
});

test("supplies need the read permission for bases", () => {
  assert.equal(actionForRoute("/api/bases/supplies", "GET"), "bases:read");
});

test("a fresh reading never joins one that began before the refill, and the old one is not kept", async () => {
  const pending = [];
  const service = createBaseSupplies({ getDb: () => ({}), repoRoot: "/nonexistent", now: () => 0, waterFill: async () => new Map(),
    list: () => new Promise((resolve) => pending.push((fuelCells) => resolve({ capabilities: { bases: true }, rows: [base(1, { generators: [{ type: "fuel", fuelCells, fuelCapacity: 100 }] })] }))) });
  const old = service.supplies(), fresh = service.supplies({ fresh: true });
  assert.equal(pending.length, 2);
  pending[1](100);
  assert.equal((await fresh).bases[0].power, 100);
  pending[0](10);
  assert.equal((await old).bases[0].power, 10);
  assert.equal((await service.supplies()).bases[0].power, 100);
});
