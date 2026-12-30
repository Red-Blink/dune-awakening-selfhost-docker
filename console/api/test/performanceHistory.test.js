import assert from "node:assert/strict";
import test from "node:test";
import { createPerformanceHistory } from "../src/services/performanceHistory.js";

test("records readings in order, skips the priming one and stays bounded", () => {
  let clock = Date.parse("2026-12-26T00:00:00Z"), cpu = null;
  const history = createPerformanceHistory({ sample: () => ({ cpuPercent: cpu, memoryUsedBytes: 5 }), now: () => clock, limit: 3 });
  history.tick();
  assert.deepEqual(history.snapshot().samples, []);
  for (cpu = 1; cpu <= 5; cpu += 1) { clock += 300000; history.tick(); }
  assert.deepEqual(history.snapshot().samples.map((entry) => entry.cpuPercent), [3, 4, 5]);
  assert.equal(history.snapshot().samples.at(-1).at, "2026-12-26T00:25:00.000Z");
  assert.equal(typeof history.snapshot().utcOffsetMinutes, "number");
});

test("a host that cannot be measured keeps an empty history", () => {
  const history = createPerformanceHistory({ sample: () => { throw new Error("no /proc"); } });
  history.tick();
  assert.deepEqual(history.snapshot().samples, []);
});
