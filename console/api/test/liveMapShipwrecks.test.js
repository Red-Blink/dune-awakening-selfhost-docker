import assert from "node:assert/strict";
import test from "node:test";
import { createShipwreckLayer } from "../src/services/liveMapShipwrecks.js";

const partition = { map: "HaggaBasin", partition_id: 1, alive: true, ready: true };
const bounds = { minX: -1000, maxX: 1000, minY: -1000, maxY: 1000 };
const site = ["12345678abcdef01", 250, -320, 25];

test("only reads running, ready Hagga partitions and never falls back to another map", async () => {
  const calls = [];
  const load = createShipwreckLayer(container => {
    calls.push(container);
    return { status: "ready", sites: [site], ignored: true };
  });
  for (const id of ["", "-1", "01", "1.0", "2", "1x", null]) {
    assert.equal((await load(id, [partition], bounds)).status, "unavailable");
  }
  for (const changes of [{ alive: false }, { ready: false }, { ready: null }, { map: "DeepDesert" }]) {
    assert.equal((await load("1", [{ ...partition, ...changes }], bounds)).status, "unavailable");
  }
  assert.deepEqual(calls, []);
  const one = await load("1", [partition], bounds);
  const two = await load("60", [{ ...partition, partition_id: 60 }], bounds);
  assert.deepEqual(calls, ["dune-server-survival-1", "dune-server-survival-1-60"]);
  assert.deepEqual(one, { status: "ready", rows: [{
    type: "shipwreck_active", id: "wreck-1-12345678abcdef01", name: "Crashed Ship",
    map: "HaggaBasin", partition_id: 1, x: 250, y: -320, z: 25
  }] });
  assert.equal(two.rows[0].partition_id, 60);
  assert.notEqual(two.rows[0].id, one.rows[0].id);
});

test("coalesces viewers and drops expired positions on an empty or failed refresh", async () => {
  let calls = 0;
  let time = 0;
  const load = createShipwreckLayer(async () => {
    calls++;
    if (calls === 3) throw new Error("private diagnostic");
    return { status: "ready", sites: calls === 2 ? [] : [site] };
  }, () => time);
  const read = () => load("1", [partition], bounds);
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
  await load("1", [], bounds);
  await read();
  assert.equal(calls, 5);
});

test("distinguishes an unsupported build and rejects malformed or out-of-map snapshots", async () => {
  const read = snapshot => createShipwreckLayer(() => snapshot)("1", [partition], bounds);
  assert.deepEqual(await read({ status: "unsupported" }), { status: "unsupported", rows: [] });
  for (const sites of [null, {}, [null], [site, site], [[site[0], 1001, 0, 0]],
    [[site[0], 1, NaN, 3]], [["invalid", 1, 2, 3]], [[site[0], 1, 2, null]]]) {
    assert.deepEqual(await read({ status: "ready", sites }), { status: "unavailable", rows: [] });
  }
});
