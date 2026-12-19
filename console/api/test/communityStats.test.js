import { test } from "node:test";
import assert from "node:assert/strict";
import { createCommunityStats, summarizeDirectory } from "../src/services/communityStats.js";

const server = (name, status, playersOnline, region = "Europe") => ({ name, status, playersOnline, capacity: 40, region });

test("summarizes totals, online servers, players and regions", () => {
  const summary = summarizeDirectory([{ total: 7, updatedAt: "2026-12-03T00:00:00.000Z", servers: [
    server("A", "online", 3), server("B", "online", 9, "Oceania"), server("C", "offline", 50)
  ] }]);
  assert.equal(summary.total, 7);
  assert.equal(summary.online, 2);
  assert.equal(summary.playersOnline, 12);
  assert.deepEqual(summary.regions, { Europe: 1, Oceania: 1 });
  assert.deepEqual(summary.featured.map((row) => row.name), ["B", "A"]);
});

test("reports unavailable instead of throwing when the directory fails", async () => {
  const stats = createCommunityStats({ fetchImpl: async () => { throw new Error("offline"); } });
  assert.deepEqual(await stats.get(), { available: false });
});

test("caches a successful answer", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, json: async () => ({ total: 1, totalPages: 1, servers: [server("A", "online", 1)] }) };
  };
  const stats = createCommunityStats({ fetchImpl });
  await stats.get();
  await stats.get();
  assert.equal(calls, 1);
});

test("remembers a failure for a while instead of asking again on every load", async () => {
  let calls = 0;
  let clock = 0;
  const stats = createCommunityStats({ fetchImpl: async () => { calls++; throw new Error("offline"); }, now: () => clock });
  await stats.get();
  clock += 60 * 1000;
  await stats.get();
  assert.equal(calls, 1);
  clock += 2 * 60 * 1000;
  await stats.get();
  assert.equal(calls, 2);
});

test("reports how many servers the online and player sums cover", () => {
  const summary = summarizeDirectory([{ total: 900, servers: [server("A", "online", 1), server("B", "online", 2)] }]);
  assert.equal(summary.total, 900);
  assert.equal(summary.counted, 2);
});
