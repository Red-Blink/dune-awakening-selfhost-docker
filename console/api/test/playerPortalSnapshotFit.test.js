import test from "node:test";
import assert from "node:assert/strict";
import {
  fitPlayerPortalSnapshot,
  PLAYER_PORTAL_SNAPSHOT_MAX_BYTES
} from "../src/services/playerPortalSnapshotFit.js";
import { deepFreeze, makeProdShapedSnapshot, makeSnapshot, sizeOf } from "./fixtures/portalSnapshots.js";

const LIMIT = PLAYER_PORTAL_SNAPSHOT_MAX_BYTES;

test("the ceiling is 700 KiB, below the 760,075 bytes the hosted portal is known to store", () => {
  assert.equal(LIMIT, 716800);
  assert.ok(LIMIT < 760075);
});

test("a snapshot at or under the ceiling comes back as the very same object", () => {
  const snapshot = makeSnapshot();
  const bytes = sizeOf(snapshot);
  const underDefault = fitPlayerPortalSnapshot(snapshot);
  assert.equal(underDefault.snapshot, snapshot);
  assert.deepEqual(underDefault.shed, []);
  assert.equal(underDefault.fits, true);
  const exactly = fitPlayerPortalSnapshot(snapshot, bytes);
  assert.equal(exactly.snapshot, snapshot, "exactly at the limit is not shed");
  assert.equal(exactly.bytes, bytes);
  const oneOver = fitPlayerPortalSnapshot(snapshot, bytes - 1);
  assert.notEqual(oneOver.snapshot, snapshot, "one byte over the limit is shed");
  assert.ok(oneOver.shed.length >= 1);
  assert.ok(oneOver.bytes <= bytes - 1);
});

test("the prod-shaped fixture is about the size of the real discarded snapshot and fits after shedding", () => {
  const snapshot = makeProdShapedSnapshot();
  const original = sizeOf(snapshot);
  assert.ok(original > 900_000 && original < 940_000, `fixture size ${original}`);
  const result = fitPlayerPortalSnapshot(snapshot);
  assert.equal(result.fits, true);
  assert.equal(result.originalBytes, original);
  assert.equal(result.bytes, sizeOf(result.snapshot), "reported size is the real serialized size");
  assert.ok(result.bytes <= LIMIT);
  assert.ok(result.bytes > LIMIT - 4096, "only as much as needed is shed");
});

test("shedding follows the fixed order: missing lists, then storage, then completed journeys", () => {
  const snapshot = makeProdShapedSnapshot();
  const steps = fitPlayerPortalSnapshot(snapshot, 450_000).shed.map((step) => step.step);
  assert.deepEqual(steps, [
    "unlocks.missingResearch",
    "unlocks.missingSchematics",
    "storage.items",
    "journeys.completed"
  ]);
});

test("when the missing lists are enough nothing else is touched, and they keep a floor of rows", () => {
  const snapshot = makeProdShapedSnapshot();
  const target = sizeOf(snapshot) - 20_000;
  const result = fitPlayerPortalSnapshot(snapshot, target);
  assert.equal(result.fits, true);
  assert.deepEqual(result.shed.map((step) => step.step), ["unlocks.missingResearch"]);
  assert.ok(result.snapshot.data.unlocks.missingResearch.length >= 25);
  assert.deepEqual(result.snapshot.data.unlocks.missingSchematics, snapshot.data.unlocks.missingSchematics);
  assert.deepEqual(result.snapshot.data.storage, snapshot.data.storage);
  assert.deepEqual(result.snapshot.data.journeys, snapshot.data.journeys);
});

test("rows are cut from the end and the largest count that fits is kept", () => {
  const snapshot = makeProdShapedSnapshot();
  const target = sizeOf(snapshot) - 20_000;
  const result = fitPlayerPortalSnapshot(snapshot, target);
  const kept = result.snapshot.data.unlocks.missingResearch;
  assert.deepEqual(kept, snapshot.data.unlocks.missingResearch.slice(0, kept.length), "prefix of the original rows");
  // One more row would not fit.
  const oneMore = structuredClone(result.snapshot);
  oneMore.data.unlocks.missingResearch = snapshot.data.unlocks.missingResearch.slice(0, kept.length + 1);
  assert.ok(sizeOf(oneMore) > target, "keeping one more row would exceed the limit");
  assert.ok(result.bytes <= target);
});

test("the shed record states exactly what was kept and dropped", () => {
  const snapshot = makeProdShapedSnapshot();
  const result = fitPlayerPortalSnapshot(snapshot, 600_000);
  const lengths = {
    "unlocks.missingResearch": result.snapshot.data.unlocks.missingResearch.length,
    "unlocks.missingSchematics": result.snapshot.data.unlocks.missingSchematics.length,
    "storage.items": result.snapshot.data.storage.items.length
  };
  const originals = {
    "unlocks.missingResearch": snapshot.data.unlocks.missingResearch.length,
    "unlocks.missingSchematics": snapshot.data.unlocks.missingSchematics.length,
    "storage.items": snapshot.data.storage.items.length
  };
  assert.ok(result.shed.length >= 3);
  for (const step of result.shed.filter((entry) => lengths[entry.step] !== undefined)) {
    assert.equal(step.kept, lengths[step.step], step.step);
    assert.equal(step.dropped, originals[step.step] - lengths[step.step], step.step);
  }
  assert.equal(result.shed.at(-1).bytesAfter, result.bytes);
});

test("storage rows use the portal's existing truncation fields and keep containers and totals", () => {
  const snapshot = makeProdShapedSnapshot();
  const result = fitPlayerPortalSnapshot(snapshot, 600_000);
  assert.equal(result.fits, true);
  const before = snapshot.data.storage;
  const after = result.snapshot.data.storage;
  assert.ok(after.items.length < before.items.length);
  assert.ok(after.items.length >= 50);
  assert.deepEqual(after.items, before.items.slice(0, after.items.length));
  assert.equal(after.truncated, true);
  assert.equal(after.omittedItemRows, before.totalItemRows - after.items.length);
  assert.equal(after.totalItemRows, before.totalItemRows);
  assert.equal(after.totalContainers, before.totalContainers);
  assert.equal(after.totalQuantity, before.totalQuantity);
  assert.deepEqual(after.containers, before.containers);
});

test("omitted storage rows are recomputed from the totals even when the data was already truncated", () => {
  const snapshot = makeSnapshot({ storageRows: 1500, storageTotal: 5000, journeysCompleted: 400 });
  snapshot.data.storage.truncated = true;
  snapshot.data.storage.omittedItemRows = 3500;
  const result = fitPlayerPortalSnapshot(snapshot, sizeOf(snapshot) - 50_000);
  const storage = result.snapshot.data.storage;
  assert.equal(storage.omittedItemRows, 5000 - storage.items.length);
});

test("without a total the omitted count is the previous count plus the dropped rows", () => {
  const snapshot = makeSnapshot({ storageRows: 800, journeysCompleted: 0, missingResearch: 0, missingSchematics: 0 });
  delete snapshot.data.storage.totalItemRows;
  snapshot.data.storage.omittedItemRows = 7;
  const result = fitPlayerPortalSnapshot(snapshot, sizeOf(snapshot) - 30_000);
  const storage = result.snapshot.data.storage;
  assert.equal(storage.omittedItemRows, 7 + (800 - storage.items.length));
  assert.equal(storage.truncated, true);
});

test("completed journeys are cut only after the missing lists and storage are at their floors; remaining is never cut", () => {
  const snapshot = makeSnapshot({ journeysCompleted: 3000, storageRows: 200, missingResearch: 200, missingSchematics: 200 });
  const result = fitPlayerPortalSnapshot(snapshot, 250_000);
  assert.equal(result.fits, true);
  const steps = result.shed.map((step) => step.step);
  assert.deepEqual(steps, ["unlocks.missingResearch", "unlocks.missingSchematics", "storage.items", "journeys.completed"]);
  assert.equal(result.snapshot.data.unlocks.missingResearch.length, 25);
  assert.equal(result.snapshot.data.unlocks.missingSchematics.length, 25);
  assert.equal(result.snapshot.data.storage.items.length, 50);
  assert.ok(result.snapshot.data.journeys.completed.length >= 100);
  assert.deepEqual(result.snapshot.data.journeys.remaining, snapshot.data.journeys.remaining);
  assert.deepEqual(result.snapshot.data.journeys.current, snapshot.data.journeys.current);
});

test("the final stage lowers every floor to zero so an account still uploads a usable page", () => {
  const snapshot = makeSnapshot({ journeysCompleted: 300, journeysCurrent: 200, storageRows: 200, missingResearch: 200, missingSchematics: 200, vehicles: 20, vehicleBytes: 500 });
  const withoutLists = { ...snapshot, data: { ...snapshot.data, unlocks: { ...snapshot.data.unlocks, missingResearch: [], missingSchematics: [] }, storage: { ...snapshot.data.storage, items: [] }, journeys: { ...snapshot.data.journeys, completed: [], current: [] } } };
  const floorBytes = sizeOf(withoutLists);
  const result = fitPlayerPortalSnapshot(snapshot, floorBytes + 10);
  assert.equal(result.fits, true);
  assert.ok(result.bytes <= floorBytes + 10);
  assert.equal(result.snapshot.data.storage.items.length, 0);
  assert.equal(result.snapshot.data.journeys.completed.length, 0);
  assert.ok(result.shed.some((step) => step.step === "journeys.current"));
  assert.deepEqual(result.snapshot.data.vehicles, snapshot.data.vehicles, "other sections are never touched");
  assert.deepEqual(result.snapshot.data.wallet, snapshot.data.wallet);
});

test("a snapshot that cannot be made to fit reports fits false and still returns everything it shed", () => {
  const snapshot = makeSnapshot({ vehicles: 900, vehicleBytes: 1000, storageRows: 100, journeysCompleted: 100 });
  const result = fitPlayerPortalSnapshot(snapshot);
  assert.equal(result.fits, false);
  assert.ok(result.bytes > LIMIT);
  assert.equal(result.snapshot.data.storage.items.length, 0);
  assert.equal(result.snapshot.data.vehicles.length, 900, "vehicles are never shed");
});

test("the input is never mutated", () => {
  const snapshot = deepFreeze(makeProdShapedSnapshot());
  const before = JSON.stringify(snapshot);
  const result = fitPlayerPortalSnapshot(snapshot, 400_000);
  assert.equal(result.fits, true);
  assert.equal(JSON.stringify(snapshot), before);
});

test("sections that are not shed are carried over unchanged", () => {
  const snapshot = makeProdShapedSnapshot();
  const result = fitPlayerPortalSnapshot(snapshot, 450_000);
  for (const key of ["overview", "wallet", "specializations", "vehicles", "bases", "guild", "landsraad", "serverInfo", "carePackages", "exchangeOverview"]) {
    assert.deepEqual(result.snapshot.data[key], snapshot.data[key], key);
  }
  for (const key of ["skills", "research", "schematics", "blueprints"]) {
    assert.deepEqual(result.snapshot.data.unlocks[key], snapshot.data.unlocks[key], key);
  }
  assert.equal(result.snapshot.accountHash, snapshot.accountHash);
  assert.deepEqual(Object.keys(result.snapshot.data), Object.keys(snapshot.data), "no field is added or removed");
});

test("size is counted in UTF-8 bytes, not characters", () => {
  const snapshot = makeSnapshot({ journeysCompleted: 0, storageRows: 0, missingResearch: 300, missingSchematics: 0 });
  snapshot.data.unlocks.missingResearch = snapshot.data.unlocks.missingResearch.map((row) => ({ ...row, note: "é€😀".repeat(30) }));
  const bytes = sizeOf(snapshot);
  assert.ok(bytes > JSON.stringify(snapshot).length, "fixture really has multibyte characters");
  const result = fitPlayerPortalSnapshot(snapshot, bytes - 500);
  assert.equal(result.bytes, sizeOf(result.snapshot));
  assert.ok(result.bytes <= bytes - 500);
});

test("snapshots that are not found, empty or oddly shaped are handled without throwing", () => {
  const notFound = { accountHash: "a".repeat(64), found: false };
  assert.equal(fitPlayerPortalSnapshot(notFound).snapshot, notFound);
  assert.equal(fitPlayerPortalSnapshot(null).fits, true);
  const missingSections = { accountHash: "a".repeat(64), found: true, data: { overview: { characterName: "x" } } };
  assert.equal(fitPlayerPortalSnapshot(missingSections, 10).fits, false, "nothing to shed: reported, not thrown");
  const fallbackStorage = { found: true, data: { storage: { containers: [], items: [], available: false }, vehicles: [{ pad: "x".repeat(2000) }] } };
  const fallback = fitPlayerPortalSnapshot(fallbackStorage, 500);
  assert.equal(fallback.fits, false);
  assert.deepEqual(fallback.snapshot.data.storage, { containers: [], items: [], available: false }, "no truncation fields are invented for a storage block with no rows");
  const circular = { found: true, data: {} };
  circular.data.self = circular;
  const broken = fitPlayerPortalSnapshot(circular);
  assert.equal(broken.fits, false);
  assert.equal(broken.error, true);
  assert.equal(fitPlayerPortalSnapshot(undefined).fits, false);
});

test("the result is deterministic", () => {
  const first = fitPlayerPortalSnapshot(makeProdShapedSnapshot());
  const second = fitPlayerPortalSnapshot(makeProdShapedSnapshot());
  assert.deepEqual(first, second);
});

test("the number of size measurements stays small for a large snapshot", () => {
  const snapshot = makeProdShapedSnapshot();
  const original = JSON.stringify;
  let calls = 0;
  JSON.stringify = (...args) => { calls += 1; return original(...args); };
  try {
    fitPlayerPortalSnapshot(snapshot);
  } finally {
    JSON.stringify = original;
  }
  assert.ok(calls <= 60, `${calls} serializations`);
});
