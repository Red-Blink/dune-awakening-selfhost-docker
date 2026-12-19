import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { actionForRoute } from "../src/actions.js";
import { createDockerCleanupSchedule } from "../src/services/dockerCleanupSchedule.js";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function fixture(t, overrides = {}) {
  const generatedDir = mkdtempSync(join(tmpdir(), "dune-docker-cleanup-"));
  t.after(() => rmSync(generatedDir, { recursive: true, force: true }));
  let now = Date.parse("2026-01-01T09:00:00Z");
  const calls = [];
  const options = {
    cleanup: async () => { calls.push(now); return { code: 0 }; },
    busy: () => false,
    now: () => now,
    ...overrides
  };
  const newConsole = () => createDockerCleanupSchedule({ generatedDir }, options);
  return { schedule: newConsole(), newConsole, advance: (ms) => { now += ms; }, calls };
}

test("automatic cleanup is off by default and schedules the first run a week after opt-in", async (t) => {
  const { schedule, newConsole, advance, calls } = fixture(t);
  assert.equal(schedule.publicState().enabled, false);
  await schedule.tick();
  const enabled = schedule.setEnabled(true);
  assert.equal(enabled.nextRunAt, "2026-01-08T09:00:00.000Z");
  advance(WEEK_MS - 1);
  await newConsole().tick();
  assert.equal(calls.length, 0);
  advance(1);
  await newConsole().tick();
  assert.equal(schedule.publicState().lastStatus, "succeeded");
  assert.equal(schedule.publicState().nextRunAt, "2026-01-15T09:00:00.000Z");
  await newConsole().tick();
  assert.equal(calls.length, 1);
  assert.equal(schedule.setEnabled(false).nextRunAt, null);
  advance(WEEK_MS);
  await newConsole().tick();
  assert.equal(calls.length, 1);
});

test("cleanup waits for running tasks and retries later if a lifecycle lock is busy", async (t) => {
  let blockedByTask = true;
  let calls = 0;
  const { schedule, advance } = fixture(t, {
    cleanup: async () => ({ code: ++calls === 1 ? 75 : 0 }),
    busy: () => blockedByTask
  });
  const due = schedule.setEnabled(true).nextRunAt;
  advance(WEEK_MS);
  await schedule.tick();
  assert.equal(calls, 0);
  assert.equal(schedule.publicState().nextRunAt, due);
  blockedByTask = false;
  await schedule.tick();
  assert.equal(schedule.publicState().lastStatus, null);
  await schedule.tick();
  assert.equal(calls, 1);
  advance(30 * 60 * 1000);
  await schedule.tick();
  assert.equal(calls, 2);
  assert.equal(schedule.publicState().lastStatus, "succeeded");
});

test("a running cleanup cannot overlap or re-enable a disabled schedule", async (t) => {
  let calls = 0;
  let finish;
  const { schedule, newConsole, advance } = fixture(t, {
    cleanup: () => { calls++; return new Promise((resolve) => { finish = resolve; }); }
  });
  schedule.setEnabled(true);
  advance(WEEK_MS);
  const run = schedule.tick();
  assert.equal(schedule.publicState().running, true);
  await schedule.tick();
  await newConsole().tick();
  assert.equal(calls, 1);
  schedule.setEnabled(false);
  finish({ code: 1 });
  await run;
  assert.deepEqual(schedule.publicState(), {
    enabled: false, nextRunAt: null, lastRunAt: "2026-01-08T09:00:00.000Z", lastStatus: "failed", running: false
  });
});

test("reading cleanup status and enabling host cleanup use the existing server permissions", () => {
  assert.equal(actionForRoute("/api/server/storage/cleanup-schedule", "GET"), "server:read");
  assert.equal(actionForRoute("/api/server/storage/cleanup-schedule", "POST"), "server:storage-cleanup");
});
