import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { createShipwreckLayer } from "../src/services/liveMapShipwrecks.js";

const partition = { map: "HaggaBasin", partition_id: 1, alive: true, ready: true };
const maps = {
  // Hagga's picture is wider than its frame; Deep Desert has only its rect.
  HaggaBasin: { minX: -2000, maxX: 2000, minY: -2000, maxY: 2000, teleportBounds: { minX: -1000, maxX: 1000, minY: -1000, maxY: 1000 } },
  DeepDesert: { minX: -5000, maxX: 5000, minY: -5000, maxY: 5000 }
};
const site = ["12345678abcdef01", 250, -320, 25];

test("only reads running, ready partitions and never falls back to another map", async () => {
  const calls = [];
  const load = createShipwreckLayer(container => {
    calls.push(container);
    return { status: "ready", sites: [site], ignored: true };
  });
  for (const id of ["", "-1", "01", "1.0", "2", "1x", null]) {
    assert.equal((await load(id, [partition], maps)).status, "unavailable");
  }
  for (const changes of [{ alive: false }, { ready: false }, { ready: null }, { map: "PolarCap_1" }, { map: "toString" }]) {
    assert.equal((await load("1", [{ ...partition, ...changes }], maps)).status, "unavailable");
  }
  assert.deepEqual(calls, []);
  const one = await load("1", [partition], maps);
  const two = await load("60", [{ ...partition, partition_id: 60 }], maps);
  assert.deepEqual(calls, ["dune-server-survival-1", "dune-server-survival-1-60"]);
  assert.deepEqual(one, { status: "ready", rows: [{
    type: "shipwreck_active", id: "wreck-1-12345678abcdef01", name: "Crashed Ship",
    map: "HaggaBasin", partition_id: 1, x: 250, y: -320, z: 25
  }] });
  assert.equal(two.rows[0].partition_id, 60);
  assert.notEqual(two.rows[0].id, one.rows[0].id);
});

test("reads a Deep Desert partition from its own container, never a sibling", async () => {
  const calls = [];
  const far = [site[0], 4000, -4500, 5700];
  const load = createShipwreckLayer((...args) => {
    calls.push(args);
    if (calls.length === 2) throw new Error("container stopped");
    return { status: "ready", sites: [far] };
  });
  const partitions = [partition, { ...partition, map: "DeepDesert", partition_id: 8 }, { ...partition, map: "DeepDesert", partition_id: 36 }];
  assert.deepEqual((await load("8", partitions, maps)).rows, [{
    type: "shipwreck_active", id: "wreck-8-12345678abcdef01", name: "Crashed Ship",
    map: "DeepDesert", partition_id: 8, x: 4000, y: -4500, z: 5700
  }]);
  assert.deepEqual(await load("36", partitions, maps), { status: "unavailable", rows: [] });
  // The same position is outside Hagga Basin.
  assert.equal((await load("1", partitions, maps)).status, "unavailable");
  assert.deepEqual(calls, [["dune-server-deepdesert-1-8", "DeepDesert_1"],
    ["dune-server-deepdesert-1-36", "DeepDesert_1"], ["dune-server-survival-1", "Survival_1"]]);
});

test("tells the reader which map its container must be running", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "wreck-docker-"));
  const path = process.env.PATH;
  try {
    writeFileSync(join(dir, "docker"), `#!/bin/sh\necho "$@" > "${dir}/args"\ncat > "${dir}/stdin"\necho '{"status":"ready","sites":[]}'\n`);
    chmodSync(join(dir, "docker"), 0o755);
    process.env.PATH = dir + delimiter + path;
    const result = await createShipwreckLayer()("8", [{ ...partition, map: "DeepDesert", partition_id: 8 }], maps);
    assert.deepEqual(result, { status: "ready", rows: [] });
    assert.equal(readFileSync(join(dir, "args"), "utf8").trim(),
      "exec -i dune-server-deepdesert-1-8 python3 -IBS - DeepDesert_1");
    assert.equal(readFileSync(join(dir, "stdin"), "utf8"),
      readFileSync(new URL("../src/services/liveMapShipwrecks.py", import.meta.url), "utf8"));
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("coalesces viewers and drops expired positions on an empty or failed refresh", async () => {
  let calls = 0;
  let time = 0;
  const load = createShipwreckLayer(async () => {
    calls++;
    if (calls === 3) throw new Error("private diagnostic");
    return { status: "ready", sites: calls === 2 ? [] : [site] };
  }, () => time);
  const read = () => load("1", [partition], maps);
  const [first, second] = await Promise.all([read(), read()]);
  assert.equal(first.rows.length, 1);
  assert.deepEqual(first, second);
  time += 12000;
  await read();
  assert.equal(calls, 1);
  time += 4000;
  assert.deepEqual(await read(), { status: "ready", rows: [] });
  time += 16000;
  assert.deepEqual(await read(), { status: "unavailable", rows: [] });
  time += 16000;
  assert.equal((await read()).rows.length, 1);
  await load("1", [], maps);
  await read();
  assert.equal(calls, 5);
});

test("distinguishes an unsupported build and rejects malformed or out-of-map snapshots", async () => {
  const read = snapshot => createShipwreckLayer(() => snapshot)("1", [partition], maps);
  assert.deepEqual(await read({ status: "unsupported" }), { status: "unsupported", rows: [] });
  for (const sites of [null, {}, [null], [site, site], [[site[0], 1001, 0, 0]],
    [[site[0], 1, NaN, 3]], [["invalid", 1, 2, 3]], [[site[0], 1, 2, null]]]) {
    assert.deepEqual(await read({ status: "ready", sites }), { status: "unavailable", rows: [] });
  }
});
