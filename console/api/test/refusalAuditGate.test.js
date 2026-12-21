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
  assert.deepEqual(gate.drain(), { total: 995, byLabel: { "auth.login:rate_limited": 995 }, identified: 0, anonymous: 995 }, "nothing is silently lost");
  assert.deepEqual(gate.drain(), { total: 0, byLabel: {}, identified: 0, anonymous: 0 }, "drained");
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

// #1821 second review: one shared cap let an attacker with many source addresses use up the whole
// budget so that refusals of signed-in people became only a count. Identified rows (a session
// principal or a known-browser bucket) have their own budget and a per-principal limit; anonymous
// rows have their own cap and a per-address limit (an IPv6 /64 counts as one address).

test("exhausting the anonymous budget does not suppress an authenticated refusal row", () => {
  const { gate } = rig();
  let anonymous = 0;
  for (let i = 0; i < 1000; i += 1) {
    if (gate.check(`refused:request.refused:no_session:2001:db8:${i.toString(16)}::1:-:`, "request.refused:no_session", { address: `2001:db8:${i.toString(16)}::1` }).write) anonymous += 1;
  }
  assert.equal(anonymous, 5, "the anonymous cap holds");
  assert.deepEqual(gate.check("refused:request.refused:forbidden:203.0.113.5:alice:", "request.refused:forbidden", { principal: "alice", address: "203.0.113.5" }), { write: true, suppressed: 0 });
  assert.equal(gate.check("refused:auth.login:rate_limited:203.0.113.5:-:device:abc", "auth.login:rate_limited", { principal: "device:abc", address: "203.0.113.5" }).write, true);
  const drained = gate.drain();
  assert.equal(drained.anonymous, 995);
  assert.equal(drained.identified, 0);
});

test("a flood of identified rows does not suppress anonymous ones, and one principal cannot use the whole identified budget", () => {
  const { gate } = rig({ maxIdentifiedRowsPerWindow: 5, maxRowsPerPrincipal: 2 });
  let written = 0;
  for (let i = 0; i < 50; i += 1) if (gate.check(`k${i}`, "request.refused:forbidden", { principal: "mallory" }).write) written += 1;
  assert.equal(written, 2, "per-principal limit");
  for (let i = 0; i < 3; i += 1) assert.equal(gate.check(`o${i}`, "request.refused:forbidden", { principal: `other${i}` }).write, true);
  assert.equal(gate.check("o-late", "request.refused:forbidden", { principal: "other9" }).write, false, "the identified budget is bounded too");
  assert.equal(gate.check("anon", "request.refused:no_session", { address: "198.51.100.1" }).write, true, "anonymous rows keep their own cap");
  const drained = gate.drain();
  assert.equal(drained.identified, 49);
  assert.equal(drained.total, 49);
});

test("anonymous rows are limited per address, and an IPv6 /64 is one address", () => {
  const { gate } = rig({ maxRowsPerWindow: 100, maxAnonymousRowsPerAddress: 3 });
  let v4 = 0;
  for (let i = 0; i < 20; i += 1) if (gate.check(`a${i}`, "x", { address: "198.51.100.7" }).write) v4 += 1;
  assert.equal(v4, 3);
  let v6 = 0;
  for (let i = 0; i < 20; i += 1) if (gate.check(`b${i}`, "x", { address: `2001:db8:1:2:${i.toString(16)}::9` }).write) v6 += 1;
  assert.equal(v6, 3, "addresses in one /64 share the per-address limit");
  assert.equal(gate.check("c", "x", { address: "198.51.100.8" }).write, true, "another address is unaffected");
  assert.equal(gate.check("d", "x", { address: "::ffff:198.51.100.7" }).write, false, "an IPv4-mapped address is the IPv4 address");
});

test("the per-address and per-principal counters reset with the window", () => {
  const { gate, advance } = rig({ maxAnonymousRowsPerAddress: 1, maxRowsPerPrincipal: 1 });
  assert.equal(gate.check("a1", "x", { address: "198.51.100.7" }).write, true);
  assert.equal(gate.check("a2", "x", { address: "198.51.100.7" }).write, false);
  assert.equal(gate.check("p1", "x", { principal: "p" }).write, true);
  assert.equal(gate.check("p2", "x", { principal: "p" }).write, false);
  advance(60001);
  assert.equal(gate.check("a3", "x", { address: "198.51.100.7" }).write, true);
  assert.equal(gate.check("p3", "x", { principal: "p" }).write, true);
});
