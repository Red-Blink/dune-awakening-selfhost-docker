import test from "node:test";
import assert from "node:assert/strict";
import { createSessionRevalidator } from "../src/integrations/discord/sessionRevalidator.js";

function rig({ identity = async () => ({ userId: "u1" }), tier = async () => ({ tier: "admin", source: "roles" }), intervalMs = 30000, setTimer, log } = {}) {
  let clock = 1_000_000;
  const sessions = new Map([["s1", { id: "s1", userId: "u1", tier: "admin", scope: null }]]);
  const events = [];
  const auth = {
    listSessions: () => [...sessions.values()],
    invalidateSession: (id) => sessions.delete(id),
    setSessionTier: (id, t) => { const s = sessions.get(id); if (!s || s.tier === t) return false; s.tier = t; return true; }
  };
  const r = { fetchIdentity: identity, resolveTier: tier };
  const rev = createSessionRevalidator({
    auth, fetchIdentity: (t) => r.fetchIdentity(t), resolveTier: (i) => r.resolveTier(i), intervalMs,
    ...(setTimer ? { setTimer } : {}),
    ...(log ? { log } : {}),
    now: () => clock, audit: (e, d) => events.push([e, d.reason || d.to])
  });
  rev.remember("s1", "tok");
  return { rev, sessions, events, r, advance: (ms) => { clock += ms; } };
}

test("an unchanged session survives sweeps", async () => {
  const { rev, sessions } = rig();
  await rev.sweep(); await rev.sweep();
  assert.ok(sessions.has("s1"));
});

test("a removed role (no tier) revokes on the second consecutive sweep, not the first", async () => {
  const { rev, sessions, r, events } = rig();
  r.resolveTier = async () => ({ tier: "", source: "roles", reason: "not_authorized" });
  await rev.sweep();
  assert.ok(sessions.has("s1"), "one denial can be a Discord blip");
  await rev.sweep();
  assert.ok(!sessions.has("s1"));
  assert.deepEqual(events.at(-1), ["auth.session.revoked", "not_authorized"]);
});

test("a single blip followed by recovery resets the strike", async () => {
  const { rev, sessions, r } = rig();
  r.resolveTier = async () => ({ tier: "", reason: "x" });
  await rev.sweep();
  r.resolveTier = async () => ({ tier: "admin" });
  await rev.sweep();
  r.resolveTier = async () => ({ tier: "", reason: "x" });
  await rev.sweep();
  assert.ok(sessions.has("s1"));
});

test("a demotion applies immediately", async () => {
  const { rev, sessions, r } = rig();
  r.resolveTier = async () => ({ tier: "player" });
  await rev.sweep();
  assert.equal(sessions.get("s1").tier, "player");
});

test("a rejected Discord token (401/403/404) revokes on the second sweep (a Discord-side IP ban must not sign everyone out on one blip)", async () => {
  for (const code of [401, 403, 404]) {
    const { rev, sessions, r } = rig();
    r.fetchIdentity = async () => { throw Object.assign(new Error("x"), { upstreamStatus: code }); };
    await rev.sweep();
    assert.ok(sessions.has("s1"), `${code} first strike`);
    await rev.sweep();
    assert.ok(!sessions.has("s1"), String(code));
  }
});

test("Discord down keeps the session within the grace window, then revokes", async () => {
  const { rev, sessions, r, advance } = rig();
  r.fetchIdentity = async () => { throw Object.assign(new Error("net"), { upstreamStatus: 503 }); };
  await rev.sweep();
  assert.ok(sessions.has("s1"));
  advance(4 * 60 * 1000); await rev.sweep();
  assert.ok(sessions.has("s1"));
  advance(2 * 60 * 1000); await rev.sweep();
  assert.ok(!sessions.has("s1"), "an outage must not let a removed user ride it out forever");
});

test("handoff 'unreachable' is transient; an explicit handoff deny is not", async () => {
  const a = rig();
  a.r.resolveTier = async () => ({ tier: "", source: "handoff", reason: "unreachable" });
  await a.rev.sweep(); await a.rev.sweep(); await a.rev.sweep();
  assert.ok(a.sessions.has("s1"));
  const b = rig();
  b.r.resolveTier = async () => ({ tier: "", source: "handoff", reason: "denied" });
  await b.rev.sweep(); await b.rev.sweep();
  assert.ok(!b.sessions.has("s1"));
});

test("a session with no token held (e.g. persisted across a restart) is revoked: fail closed", async () => {
  const { rev, sessions } = rig();
  rev._tokens.clear();
  await rev.sweep();
  assert.ok(!sessions.has("s1"));
});

test("password/enrollment sessions (no userId or a scope) are never touched", async () => {
  const { rev, sessions } = rig();
  sessions.set("pw", { id: "pw", userId: "", tier: "owner", scope: null });
  sessions.set("en", { id: "en", userId: "u2", tier: "enroll", scope: "enroll" });
  await rev.sweep();
  assert.ok(sessions.has("pw") && sessions.has("en"));
});

test("tokens for ended sessions are dropped", async () => {
  const { rev, sessions } = rig();
  sessions.delete("s1");
  await rev.sweep();
  assert.equal(rev._tokens.size, 0);
});

test("handoff outages (http_5xx, http_429, malformed_response) are transient, not role removals", async () => {
  for (const reason of ["http_502", "http_503", "http_429", "malformed_response"]) {
    const { rev, sessions, r } = rig();
    r.resolveTier = async () => ({ tier: "", source: "handoff", reason });
    await rev.sweep(); await rev.sweep(); await rev.sweep();
    assert.ok(sessions.has("s1"), reason);
  }
});

test("a failed member-role lookup (Discord outage/rate limit) is transient, then ends after the grace window", async () => {
  const { rev, sessions, r, advance } = rig();
  r.fetchIdentity = async () => ({ userId: "u1", roleIds: [], roleLookupFailed: true });
  r.resolveTier = async () => ({ tier: "", source: "roles", reason: "not_authorized" });
  await rev.sweep(); await rev.sweep(); await rev.sweep();
  assert.ok(sessions.has("s1"));
  advance(6 * 60 * 1000); await rev.sweep();
  assert.ok(!sessions.has("s1"));
});

test("start() sweeps at once, so a restored session without a token does not wait an interval", async () => {
  const { rev, sessions, events } = rig({ setTimer: () => ({ unref() {} }) });
  rev._tokens.clear(); // as after a restart: the session came back from disk, the token did not
  rev.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!sessions.has("s1"));
  assert.deepEqual(events.at(-1), ["auth.session.revoked", "no_token_held"]);
  rev.stop();
});

test("start() applies a stored-tier change at once for a session that holds a token", async () => {
  const { rev, sessions, r } = rig({ setTimer: () => ({ unref() {} }) });
  r.resolveTier = async () => ({ tier: "player" });
  rev.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sessions.get("s1").tier, "player");
  rev.stop();
});

test("no access token is kept when re-validation is off", () => {
  const { rev } = rig({ intervalMs: 0 });
  assert.equal(rev._tokens.size, 0);
  rev.remember("s2", "tok2");
  assert.equal(rev._tokens.size, 0);
});

test("forget() and forgetAll() drop held tokens", () => {
  const { rev } = rig();
  rev.remember("s2", "tok2");
  assert.equal(rev._tokens.size, 2);
  rev.forget("s1");
  assert.deepEqual([...rev._tokens.keys()], ["s2"]);
  rev.forgetAll();
  assert.equal(rev._tokens.size, 0);
});

test("a revoked session's token is deleted", async () => {
  const { rev, r } = rig();
  r.resolveTier = async () => ({ tier: "", reason: "x" });
  await rev.sweep(); await rev.sweep();
  assert.equal(rev._tokens.size, 0);
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("a failing sweep is logged by start() and by the timer tick, never an unhandled rejection", async () => {
  const lines = [];
  let fire;
  const rev = createSessionRevalidator({
    auth: { listSessions: () => { throw new Error("listing failed"); }, invalidateSession() {}, setSessionTier() {} },
    fetchIdentity: async () => ({}), resolveTier: async () => ({}), intervalMs: 1000,
    setTimer: (fn) => { fire = fn; return { unref() {} }; }, log: (line) => lines.push(line)
  });
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    rev.start();
    await tick();
    assert.equal(lines.length, 1, "start() logs its first sweep failure");
    fire();
    await tick(); await tick();
    assert.equal(lines.length, 2, "a timer tick logs too");
    assert.match(lines[1], /^\[session-revalidator\] sweep failed: listing failed$/);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    rev.stop();
  }
});

test("a session whose check throws is logged once per sweep (id prefix and message only, token blanked) and the sweep carries on", async () => {
  const lines = [];
  const sessions = new Map([
    ["abcdefghijkl", { id: "abcdefghijkl", userId: "u1", tier: "admin", scope: null }],
    ["mnopqrstuvwx", { id: "mnopqrstuvwx", userId: "u2", tier: "admin", scope: null }],
    ["good-session", { id: "good-session", userId: "u3", tier: "admin", scope: null }]
  ]);
  const checked = [];
  const rev = createSessionRevalidator({
    auth: {
      listSessions: () => [...sessions.values()],
      invalidateSession: (id) => sessions.delete(id),
      // The only call checkOne does not wrap: a demotion write that blows up.
      setSessionTier: (id) => { if (id !== "good-session") throw new Error("write failed for SECRET-TOKEN-A"); return true; }
    },
    fetchIdentity: async (token) => { checked.push(token); return { userId: "x" }; },
    resolveTier: async () => ({ tier: "player" }),
    intervalMs: 1000, log: (line) => lines.push(line), audit: () => {}
  });
  rev.remember("abcdefghijkl", "SECRET-TOKEN-A");
  rev.remember("mnopqrstuvwx", "SECRET-TOKEN-B");
  rev.remember("good-session", "SECRET-TOKEN-C");
  await rev.sweep();
  assert.deepEqual(checked, ["SECRET-TOKEN-A", "SECRET-TOKEN-B", "SECRET-TOKEN-C"], "every session was still checked");
  assert.equal(lines.length, 1, "one line per sweep, not one per failing session");
  assert.match(lines[0], /session abcdefgh\.\.\./);
  assert.match(lines[0], /2 of 3/);
  assert.match(lines[0], /write failed for \[redacted\]/);
  assert.doesNotMatch(lines[0], /SECRET-TOKEN|ijkl/);
  await rev.sweep();
  assert.equal(lines.length, 2, "the next sweep logs again, once");
});
