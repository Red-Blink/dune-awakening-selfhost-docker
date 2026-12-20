import test from "node:test";
import assert from "node:assert/strict";
import { createRefusalAuditGate } from "../src/refusalAuditGate.js";

// #1821 review: refusal rows an unauthenticated caller can trigger are written once per key and
// window, with an overall cap, and what was held back is counted instead of lost.

function rig(options = {}) {
  let clock = 1_000_000;
  const gate = createRefusalAuditGate({ windowMs: 60000, maxRowsPerWindow: 5, maxKeys: 50, now: () => clock, ...options });
  return { gate, advance: (ms) => { clock += ms; } };
}

test("the first event for a key is written; repeats in the window are held back and counted on the next row", () => {
  const { gate, advance } = rig();
  assert.deepEqual(gate.check("k", "auth.login:rate_limited"), { write: true, suppressed: 0 });
  for (let i = 0; i < 4; i += 1) assert.equal(gate.check("k", "auth.login:rate_limited").write, false);
  advance(60001);
  assert.deepEqual(gate.check("k", "auth.login:rate_limited"), { write: true, suppressed: 4 }, "the next row says how many were held back");
  advance(60001);
  assert.deepEqual(gate.check("k", "auth.login:rate_limited"), { write: true, suppressed: 0 });
});

test("a flood of distinct keys (many IPv6 addresses) writes at most the cap per window, and the rest are counted", () => {
  const { gate, advance } = rig();
  let written = 0;
  for (let i = 0; i < 1000; i += 1) if (gate.check(`refused:auth.login:rate_limited:2001:db8::${i}:-`, "auth.login:rate_limited").write) written += 1;
  assert.equal(written, 5, "no more than maxRowsPerWindow rows in a window");
  assert.deepEqual(gate.drain(), { total: 995, byLabel: { "auth.login:rate_limited": 995 } }, "nothing is silently lost");
  assert.deepEqual(gate.drain(), { total: 0, byLabel: {} }, "drained");
  advance(60001);
  assert.equal(gate.check("another", "request.refused:no_session").write, true, "the cap resets with the window");
});

test("the table of keys stays bounded under a flood", () => {
  const { gate, advance } = rig({ maxRowsPerWindow: 1000, maxKeys: 50 });
  for (let i = 0; i < 5000; i += 1) { gate.check(`k${i}`, "x"); if (i % 400 === 0) advance(1000); }
  assert.ok(gate.size() <= 50, `size ${gate.size()}`);
});

test("held-back events of one key do not hide a different key's first row", () => {
  const { gate } = rig();
  gate.check("a", "l");
  for (let i = 0; i < 3; i += 1) gate.check("a", "l");
  assert.equal(gate.check("b", "l").write, true);
});
