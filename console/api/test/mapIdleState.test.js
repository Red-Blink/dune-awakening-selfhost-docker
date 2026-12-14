import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { actionForRoute } from "../src/actions.js";
import { buildDuneArgs } from "../src/runner.js";
import { readMapIdleState, validMapIdleDelay } from "../src/services/mapIdleState.js";
import { taskOperations } from "../src/tasks.js";

test("reads valid overrides and only the newest, current deadline per partition", (t) => {
  const root = mkdtempSync(join(tmpdir(), "dune-map-idle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "maps.json"), JSON.stringify({
    version: 3,
    maps: {
      DeepDesert_1: { mode: "dynamic", idle_seconds: 60 },
      PolarCap_1: { mode: "always-on", idle_seconds: 3600 },
      Legacy: { mode: "dynamic" },
      WrongType: { idle_seconds: "60" },
      WrongRange: { idle_seconds: 29 }
    }
  }));
  writeFileSync(join(root, "idle.tsv"), [
    "DeepDesert_1|legacy\t950",
    "DeepDesert_1|prior\t950\t29\t1025\t980",
    "DeepDesert_1|current\t960\t29\t1020\t997",
    "PolarCap_1|extra\t980\t70\t1200\t995",
    "PolarCap_1|stale\t940\t71\t1200\t970",
    "DeepDesert_1|expired\t940\t30\t1000\t998",
    "DeepDesert_1|old\t940\t30\t1020\t990",
    "DeepDesert_1|future\t999\t31\t1090\t1001",
    "DeepDesert_1|bad-id\t999\t0\t1090\t998"
  ].join("\n"));

  assert.deepEqual(readMapIdleState(root, {
    defaultValue: "120", policyPath: "maps.json", countdownPath: "idle.tsv", now: 1_000_000
  }), {
    defaultSeconds: 120,
    overrides: { DeepDesert_1: 60, PolarCap_1: 3600 },
    now: 1000,
    countdowns: [
      { map: "DeepDesert_1", partitionId: "29", deadline: 1020, observedAt: 997 },
      { map: "PolarCap_1", partitionId: "70", deadline: 1200, observedAt: 995 }
    ]
  });
  assert.deepEqual(readMapIdleState(root, { now: 1_000_000 }), {
    defaultSeconds: 300, overrides: {}, countdowns: [], now: 1000
  });
});

test("map delay saves stay on the map settings path without a restart", () => {
  for (const value of [null, 30, 3600]) assert.equal(validMapIdleDelay(value), true);
  for (const value of [29, 3601, 30.5, "60", true, undefined]) assert.equal(validMapIdleDelay(value), false);
  assert.equal(actionForRoute("/api/maps/idle", "GET"), "maps:read");
  assert.deepEqual(taskOperations("mapsApplySettings", { idleSeconds: 60 }), ["mapsSetIdleDelay"]);
  assert.deepEqual(taskOperations("mapsApplySettings", { modeChanged: true, idleSeconds: null }), ["mapsSetMode", "mapsSetIdleDelay"]);
  assert.deepEqual(buildDuneArgs("mapsSetIdleDelay", { map: "DeepDesert_1", idleSeconds: null }), ["maps", "set-idle-delay", "DeepDesert_1", "default"]);
  assert.deepEqual(buildDuneArgs("mapsSetIdleDelay", { map: "DeepDesert_1", idleSeconds: 60 }), ["maps", "set-idle-delay", "DeepDesert_1", "60"]);
});
