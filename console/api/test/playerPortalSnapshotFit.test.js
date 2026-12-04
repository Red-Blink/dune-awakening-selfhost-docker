import test from "node:test";
import assert from "node:assert/strict";
import {
  fitPlayerPortalSnapshot,
  PLAYER_PORTAL_SNAPSHOT_MAX_BYTES
} from "../src/services/playerPortalSnapshotFit.js";
import { deepFreeze, makeProdShapedSnapshot, makeSnapshot, sizeOf } from "../test-support/portalSnapshots.js";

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

test("shedding follows the fixed order: storage first, then the missing lists, then completed journeys", () => {
  const snapshot = makeProdShapedSnapshot();
  const steps = fitPlayerPortalSnapshot(snapshot, 450_000).shed.map((step) => step.step);
  assert.deepEqual(steps, [
    "storage.items",
    "unlocks.missingResearch",
    "unlocks.missingSchematics",
    "journeys.completed"
  ]);
});

test("when storage alone is enough nothing else is touched", () => {
  const snapshot = makeProdShapedSnapshot();
  const target = sizeOf(snapshot) - 20_000;
  const result = fitPlayerPortalSnapshot(snapshot, target);
  assert.equal(result.fits, true);
  assert.deepEqual(result.shed.map((step) => step.step), ["storage.items"]);
  assert.deepEqual(result.snapshot.data.unlocks, snapshot.data.unlocks, "the unflagged lists stay whole while storage can give");
  assert.deepEqual(result.snapshot.data.journeys, snapshot.data.journeys);
});

test("rows are cut from the end and the largest count that fits is kept, checked against a linear scan", () => {
  const snapshot = makeProdShapedSnapshot();
  const rowsOf = (copy) => copy.data.storage.items;
  const withKept = (n) => {
    const copy = structuredClone(snapshot);
    copy.data.storage.items = snapshot.data.storage.items.slice(0, n);
    copy.data.storage.truncated = true;
    copy.data.storage.omittedItemRows = snapshot.data.storage.totalItemRows - n;
    return copy;
  };
  for (const cut of [5_000, 20_000, 120_000, 200_000]) {
    const target = sizeOf(snapshot) - cut;
    let expected = 0;
    for (let n = snapshot.data.storage.items.length - 1; n >= 50; n -= 1) {
      if (sizeOf(withKept(n)) <= target) { expected = n; break; }
    }
    const result = fitPlayerPortalSnapshot(snapshot, target);
    const kept = rowsOf(result.snapshot);
    assert.equal(kept.length, expected, `cut ${cut}`);
    assert.deepEqual(kept, snapshot.data.storage.items.slice(0, kept.length), "prefix of the original rows");
    assert.equal(result.bytes, sizeOf(withKept(kept.length)), "byte count matches an independent serialization");
    assert.ok(sizeOf(withKept(kept.length + 1)) > target, "one more row would exceed the limit");
  }
});

test("the shed record states exactly what was kept and dropped", () => {
  const snapshot = makeProdShapedSnapshot();
  const result = fitPlayerPortalSnapshot(snapshot, 450_000);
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

test("completed journeys are cut only after storage and the missing lists are at their floors; remaining is never cut", () => {
  const snapshot = makeSnapshot({ journeysCompleted: 3000, storageRows: 200, missingResearch: 200, missingSchematics: 200 });
  const result = fitPlayerPortalSnapshot(snapshot, 250_000);
  assert.equal(result.fits, true);
  const steps = result.shed.map((step) => step.step);
  assert.deepEqual(steps, ["storage.items", "unlocks.missingResearch", "unlocks.missingSchematics", "journeys.completed"]);
  assert.equal(result.snapshot.data.storage.items.length, 50);
  assert.equal(result.snapshot.data.unlocks.missingResearch.length, 25);
  assert.equal(result.snapshot.data.unlocks.missingSchematics.length, 25);
  assert.ok(result.snapshot.data.journeys.completed.length >= 100);
  assert.equal(result.snapshot.data.journeys.remaining, snapshot.data.journeys.remaining);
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

test("the work done to fit stays proportional to the snapshot size", () => {
  const snapshot = makeProdShapedSnapshot();
  const original = JSON.stringify;
  let serialized = 0;
  JSON.stringify = (...args) => { const out = original(...args); serialized += out ? out.length : 0; return out; };
  try {
    fitPlayerPortalSnapshot(snapshot, 450_000);
  } finally {
    JSON.stringify = original;
  }
  assert.ok(serialized <= 12 * sizeOf(snapshot), `serialized ${serialized} characters`);
});

test("without a usable total the omitted count is the earlier count plus the dropped rows", () => {
  for (const total of [null, "", undefined, "5000", Number.NaN]) {
    const snapshot = makeSnapshot({ storageRows: 800, journeysCompleted: 0, missingResearch: 0, missingSchematics: 0 });
    snapshot.data.storage.totalItemRows = total;
    snapshot.data.storage.omittedItemRows = 7;
    const result = fitPlayerPortalSnapshot(snapshot, sizeOf(snapshot) - 30_000);
    const storage = result.snapshot.data.storage;
    assert.equal(storage.omittedItemRows, 7 + (800 - storage.items.length), String(total));
    assert.equal(storage.truncated, true);
  }
});

test("a row that serializes to nothing does not break the size arithmetic", () => {
  const snapshot = makeSnapshot({ storageRows: 400, journeysCompleted: 0, missingResearch: 0, missingSchematics: 0 });
  snapshot.data.storage.items[3] = undefined;
  snapshot.data.storage.items[9] = () => 1;
  const result = fitPlayerPortalSnapshot(snapshot, sizeOf(snapshot) - 20_000);
  assert.equal(result.fits, true);
  assert.equal(result.bytes, sizeOf(result.snapshot));
});

test("the final stage empties storage first, then the unflagged lists, journeys last", () => {
  const snapshot = makeSnapshot({ journeysCompleted: 300, journeysCurrent: 200, storageRows: 200, missingResearch: 200, missingSchematics: 200, vehicles: 20, vehicleBytes: 500 });
  const withoutLists = structuredClone(snapshot);
  withoutLists.data.unlocks.missingResearch = [];
  withoutLists.data.unlocks.missingSchematics = [];
  withoutLists.data.storage.items = [];
  withoutLists.data.journeys.completed = [];
  withoutLists.data.journeys.current = [];
  const result = fitPlayerPortalSnapshot(snapshot, sizeOf(withoutLists) + 4000);
  assert.equal(result.fits, true);
  const steps = result.shed.map((step) => step.step);
  assert.deepEqual(steps.slice(0, 4), ["storage.items", "unlocks.missingResearch", "unlocks.missingSchematics", "journeys.completed"]);
  assert.ok(steps.length > 4, "the final stage ran");
  const floorsBroken = steps.slice(4);
  assert.equal(floorsBroken[0], "storage.items");
});

test("the first pass keeps exactly the floor of 100 completed journeys when even that does not fit", () => {
  const snapshot = makeSnapshot({ journeysCompleted: 3000, storageRows: 200, missingResearch: 200, missingSchematics: 200 });
  const atFloors = structuredClone(snapshot);
  atFloors.data.storage.items = snapshot.data.storage.items.slice(0, 50);
  atFloors.data.storage.truncated = true;
  atFloors.data.storage.omittedItemRows = snapshot.data.storage.totalItemRows - 50;
  atFloors.data.unlocks.missingResearch = snapshot.data.unlocks.missingResearch.slice(0, 25);
  atFloors.data.unlocks.missingSchematics = snapshot.data.unlocks.missingSchematics.slice(0, 25);
  atFloors.data.journeys.completed = snapshot.data.journeys.completed.slice(0, 100);
  const exactly = fitPlayerPortalSnapshot(snapshot, sizeOf(atFloors));
  const completed = exactly.shed.find((step) => step.step === "journeys.completed");
  assert.equal(completed.kept, 100, "everything at its floor fits exactly");
  assert.equal(exactly.shed.length, 4);
  const oneByteShort = fitPlayerPortalSnapshot(snapshot, sizeOf(atFloors) - 1);
  const first = oneByteShort.shed.filter((step) => step.step === "journeys.completed")[0];
  assert.equal(first.kept, 100, "the first pass stops at the floor, it does not go below it");
  assert.ok(oneByteShort.shed.length > 4, "and the final stage then takes over");
});

test("the missing-list floors are exactly 25 and the storage floor exactly 50 when they do not fit", () => {
  const snapshot = makeSnapshot({ journeysCompleted: 2000, storageRows: 200, missingResearch: 200, missingSchematics: 200 });
  const result = fitPlayerPortalSnapshot(snapshot, 120_000);
  const firstPass = (step) => result.shed.filter((entry) => entry.step === step)[0];
  assert.equal(firstPass("storage.items").kept, 50);
  assert.equal(firstPass("unlocks.missingResearch").kept, 25);
  assert.equal(firstPass("unlocks.missingSchematics").kept, 25);
});

test("storage without truncation fields, or with undefined ones, is sized exactly", () => {
  for (const shape of ["absent", "undefined"]) {
    const snapshot = makeSnapshot({ storageRows: 600, journeysCompleted: 0, missingResearch: 0, missingSchematics: 0 });
    for (const key of ["truncated", "omittedItemRows"]) {
      if (shape === "absent") delete snapshot.data.storage[key]; else snapshot.data.storage[key] = undefined;
    }
    const target = sizeOf(snapshot) - 25_000;
    const result = fitPlayerPortalSnapshot(snapshot, target);
    assert.equal(result.fits, true, shape);
    assert.equal(result.bytes, sizeOf(result.snapshot), shape);
    const kept = result.snapshot.data.storage.items.length;
    const oneMore = structuredClone(result.snapshot);
    oneMore.data.storage.items = snapshot.data.storage.items.slice(0, kept + 1);
    oneMore.data.storage.omittedItemRows = snapshot.data.storage.totalItemRows - kept - 1;
    assert.ok(sizeOf(oneMore) > target, `${shape}: one more row would not fit`);
  }
});
