import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSessionRevalidator } from "../src/integrations/discord/sessionRevalidator.js";

function rig({ identity = async () => ({ userId: "u1" }), sessionTier = "admin", tier = async () => ({ tier: sessionTier, source: "roles" }), intervalMs = 30000, setTimer, log, staleGraceMs } = {}) {
  let clock = 1_000_000;
  const sessions = new Map([["s1", { id: "s1", userId: "u1", tier: sessionTier, scope: null }]]);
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
    ...(staleGraceMs ? { staleGraceMs } : {}),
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

test("a moderator's removed role (no tier) revokes on the second consecutive sweep, not the first", async () => {
  const { rev, sessions, r, events } = rig({ sessionTier: "moderator" });
  r.resolveTier = async () => ({ tier: "", source: "roles", reason: "not_authorized" });
  await rev.sweep();
  assert.ok(sessions.has("s1"), "one denial can be a Discord blip");
  await rev.sweep();
  assert.ok(!sessions.has("s1"));
  assert.deepEqual(events.at(-1), ["auth.session.revoked", "not_authorized"]);
});

test("a single blip followed by recovery resets the strike", async () => {
  const { rev, sessions, r } = rig({ sessionTier: "player" });
  r.resolveTier = async () => ({ tier: "", reason: "x" });
  await rev.sweep();
  r.resolveTier = async () => ({ tier: "player" });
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

test("a session whose check throws is logged once per sweep (id hash and message only, token blanked) and the sweep carries on", async () => {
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
  const hashed = createHash("sha256").update("abcdefghijkl").digest("hex").slice(0, 8);
  assert.match(lines[0], new RegExp(`session ${hashed} \\(`), "the session is named by a short hash of its id");
  assert.doesNotMatch(lines[0], /abcdefgh/, "no prefix of the id (the cookie secret) is logged");
  assert.match(lines[0], /2 of 3/);
  assert.match(lines[0], /write failed for \[redacted\]/);
  assert.doesNotMatch(lines[0], /SECRET-TOKEN|ijkl/);
  await rev.sweep();
  assert.equal(lines.length, 2, "the next sweep logs again, once");
});

// A token that straddles the 200-character cut must not leave a recognisable fragment:
// the message is redacted first and cut afterwards.
test("a token straddling character 200 of a failure message is redacted before the cut", async () => {
  const lines = [];
  const token = "TOKEN-STRADDLE-0123456789";
  const rev = createSessionRevalidator({
    auth: {
      listSessions: () => [{ id: "s1", userId: "u1", tier: "admin", scope: null }],
      invalidateSession() {},
      setSessionTier: () => { throw new Error(`${"x".repeat(190)}${token} tail`); }
    },
    fetchIdentity: async () => ({ userId: "u1" }), resolveTier: async () => ({ tier: "player" }),
    intervalMs: 1000, log: (line) => lines.push(line), audit: () => {}
  });
  rev.remember("s1", token);
  await rev.sweep();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\[redacted\]/);
  assert.doesNotMatch(lines[0], /TOKEN-/, "no part of the token survives the cut");
});

test("the token is still redacted when the failure happens after revoke() deleted it", async () => {
  const lines = [];
  const token = "TOKEN-AFTER-REVOKE-987";
  // A moderator, so the revoke comes on the second denial (an admin's comes on the first).
  const sessions = new Map([["s1", { id: "s1", userId: "u1", tier: "moderator", scope: null }]]);
  const rev = createSessionRevalidator({
    auth: {
      listSessions: () => [...sessions.values()],
      invalidateSession: (id) => sessions.delete(id),
      setSessionTier() { return true; }
    },
    fetchIdentity: async () => ({ userId: "u1" }), resolveTier: async () => ({}),
    intervalMs: 1000, log: (line) => lines.push(line),
    audit: (event) => { if (event === "auth.session.revoked") throw new Error(`audit sink failed for ${token}`); }
  });
  rev.remember("s1", token);
  await rev.sweep(); // first denial: kept
  assert.equal(lines.length, 0);
  await rev.sweep(); // second denial: revoke() deletes the token, then the audit throws
  assert.equal(lines.length, 1);
  assert.match(lines[0], /audit sink failed for \[redacted\]/);
  assert.doesNotMatch(lines[0], /TOKEN-/);
});

test("a Discord outage is logged with code, upstream status and redacted message, at most once per reason per 10 minutes", async () => {
  const lines = [];
  const { rev, sessions, r, advance } = rig({ log: (line) => lines.push(line), staleGraceMs: 60 * 60 * 1000 });
  r.fetchIdentity = async () => { throw Object.assign(new Error("connect failed with tok"), { code: "ECONNRESET", upstreamStatus: 503 }); };
  await rev.sweep();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[session-revalidator\] discord_unreachable: code=ECONNRESET upstreamStatus=503: connect failed with \[redacted\]$/);
  advance(5 * 60 * 1000); await rev.sweep();
  assert.equal(lines.length, 1, "a repeat inside the window is not logged");
  advance(5 * 60 * 1000 + 1); await rev.sweep();
  assert.equal(lines.length, 2, "logged again once the window has passed");
  assert.ok(sessions.has("s1"), "logging does not change the keep-within-grace behaviour");
});

test("a resolver error is logged (with no code when it has none) on its own 10-minute clock, and stays transient", async () => {
  const lines = [];
  const { rev, sessions, r, advance } = rig({ log: (line) => lines.push(line), staleGraceMs: 60 * 60 * 1000 });
  r.resolveTier = async () => { throw new Error("handoff blew up"); };
  await rev.sweep();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[session-revalidator\] resolver_error: code=none: handoff blew up$/);
  await rev.sweep();
  assert.equal(lines.length, 1, "rate limited");
  r.resolveTier = async () => ({ tier: "admin" });
  r.fetchIdentity = async () => { throw new Error("net"); };
  await rev.sweep();
  assert.equal(lines.length, 2, "a different reason has its own clock");
  assert.match(lines[1], /discord_unreachable: code=none: net$/);
  advance(10 * 60 * 1000 + 1);
  r.resolveTier = async () => { throw new Error("again"); };
  r.fetchIdentity = async () => ({ userId: "u1" });
  await rev.sweep();
  assert.equal(lines.length, 3);
  assert.ok(sessions.has("s1"));
});

// #1781: a removed admin must not keep acting for two sweep intervals.
for (const sessionTier of ["admin", "owner"]) {
  test(`an ${sessionTier}'s removed role revokes at the first sweep`, async () => {
    const { rev, sessions, r, events } = rig({ sessionTier });
    r.resolveTier = async () => ({ tier: "", source: "roles", reason: "not_authorized" });
    await rev.sweep();
    assert.ok(!sessions.has("s1"));
    assert.deepEqual(events.at(-1), ["auth.session.revoked", "not_authorized"]);
  });
}

test("an admin's rejected token still takes two sweeps (an IP ban or blip must not sign out every admin)", async () => {
  const { rev, sessions, r } = rig();
  r.fetchIdentity = async () => { throw Object.assign(new Error("nope"), { upstreamStatus: 401 }); };
  await rev.sweep();
  assert.ok(sessions.has("s1"));
  await rev.sweep();
  assert.ok(!sessions.has("s1"));
});

test("confirmForWrite: a tier confirmed in the last few seconds lets a write through without asking Discord", async () => {
  const { rev, r, advance } = rig();
  let calls = 0;
  r.fetchIdentity = async () => { calls += 1; return { userId: "u1" }; };
  advance(4000);
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" }), { ok: true });
  assert.equal(calls, 0);
  advance(2000);
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" }), { ok: true });
  assert.equal(calls, 1, "older than the fresh window: asks Discord");
});

test("confirmForWrite: a role removed since the last sweep refuses the write and ends the session at once, for any tier", async () => {
  for (const sessionTier of ["admin", "moderator", "player"]) {
    const { rev, sessions, r, events, advance } = rig({ sessionTier });
    advance(10000);
    r.resolveTier = async () => ({ tier: "", source: "roles", reason: "not_authorized" });
    assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: sessionTier }), { ok: false, reason: "revoked" });
    assert.ok(!sessions.has("s1"), sessionTier);
    assert.deepEqual(events.at(-1), ["auth.session.revoked", "not_authorized"]);
  }
});

test("confirmForWrite: a demotion found before the write updates the session tier and allows the request on to the policy check", async () => {
  const { rev, sessions, r, advance } = rig();
  advance(10000);
  r.resolveTier = async () => ({ tier: "moderator", source: "roles" });
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" }), { ok: true });
  assert.equal(sessions.get("s1").tier, "moderator");
});

test("confirmForWrite: Discord unreachable refuses the write but keeps the session, once the last confirmation is older than the grace window", async () => {
  const { rev, sessions, r, advance } = rig();
  advance(70000);
  r.fetchIdentity = async () => { throw new Error("ECONNRESET"); };
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" }), { ok: false, reason: "unconfirmed", cause: "discord_unreachable" });
  assert.ok(sessions.has("s1"));
});

test("confirmForWrite: a session with no token held is revoked", async () => {
  const { rev, sessions } = rig();
  rev.forget("s1");
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" }), { ok: false, reason: "revoked" });
  assert.ok(!sessions.has("s1"));
});

test("confirmForWrite: concurrent writes from one session share one Discord request", async () => {
  const { rev, r, advance } = rig();
  advance(10000);
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  r.fetchIdentity = async () => { calls += 1; await gate; return { userId: "u1" }; };
  const both = Promise.all([
    rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" }),
    rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" })
  ]);
  release();
  assert.deepEqual(await both, [{ ok: true }, { ok: true }]);
  assert.equal(calls, 1);
});

test("confirmForWrite: re-validation off lets writes through (no tokens are kept to check with)", async () => {
  const { rev } = rig({ intervalMs: 0 });
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" }), { ok: true });
});

test("confirmForWrite: an unconfirmed write is not retried against Discord for a few seconds", async () => {
  const { rev, sessions, r, advance } = rig();
  advance(70000);
  let calls = 0;
  r.fetchIdentity = async () => { calls += 1; throw new Error("ECONNRESET"); };
  assert.equal((await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" })).reason, "unconfirmed");
  assert.equal((await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" })).reason, "unconfirmed");
  assert.equal(calls, 1, "the second attempt did not ask Discord");
  advance(6000);
  await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" });
  assert.equal(calls, 2);
  assert.ok(sessions.has("s1"));
});

test("confirmForWrite: a session that ends while Discord is answering does not let the write through", async () => {
  const { rev, sessions, r, advance } = rig();
  advance(10000);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  r.fetchIdentity = async () => { await gate; return { userId: "u1" }; };
  const pending = rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" });
  rev.forget("s1"); sessions.delete("s1"); // signed out / Discord sign-in disabled meanwhile
  release();
  assert.deepEqual(await pending, { ok: false, reason: "revoked" });
});

test("handoff faults that are not an explicit denial never end a session, even strictly", async () => {
  for (const reason of ["bad_signature", "stale_handoff", "invalid_tier", "http_401", "http_404"]) {
    const { rev, sessions, r } = rig();
    r.resolveTier = async () => ({ tier: "", source: "handoff", reason });
    await rev.sweep(); await rev.sweep();
    assert.ok(sessions.has("s1"), reason);
  }
});

test("a sweep and a write that arrive together share one Discord request", async () => {
  const { rev, r, advance } = rig();
  advance(10000);
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  r.fetchIdentity = async () => { calls += 1; await gate; return { userId: "u1" }; };
  const sweeping = rev.sweep();
  const writing = rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" });
  release();
  await sweeping;
  assert.deepEqual(await writing, { ok: true });
  assert.equal(calls, 1);
});

// Risk pinned (#1781 review): a handoff that answers with a fault (a secret rotation, a clock
// skew, a bad tier, a 401 or 404) is "the bot could not answer", so a removed user is not ended
// by it. What bounds that: a change is refused while it lasts (503, fail closed), and the
// session ends once staleGraceMs has passed without a good answer.
test("a handoff fault keeps reads for at most staleGraceMs, and refuses every change meanwhile", async () => {
  for (const reason of ["bad_signature", "stale_handoff", "invalid_tier", "http_401", "http_404"]) {
    const { rev, sessions, r, advance, events } = rig({ staleGraceMs: 5 * 60 * 1000 });
    r.resolveTier = async () => ({ tier: "", source: "handoff", reason });
    advance(70000); // past the 60 s grace for a change (#1784), still inside staleGraceMs
    assert.equal((await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "admin" })).reason, "unconfirmed", `${reason}: a change is refused`);
    assert.ok(sessions.has("s1"), `${reason}: the session is kept inside the grace`);
    advance(5 * 60 * 1000);
    await rev.sweep();
    assert.ok(!sessions.has("s1"), `${reason}: the session ends once the grace has passed`);
    assert.deepEqual(events.at(-1), ["auth.session.revoked", "handoff_unreachable_grace_exceeded"], reason);
  }
});

// #1784: an Owner who has just come back from Discord (Edit Access) must not be refused because
// Discord answered the re-check with a rate limit, while a definite "no" still ends the session.
const rateLimited = (retryAfterMs) => Object.assign(new Error("Discord rejected the guilds request (HTTP 429)."), { upstreamStatus: 429, upstreamOperation: "guilds", ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });

test("confirmForWrite: a Discord 429 right after a confirmation lets an Owner's change through", async () => {
  const { rev, sessions, r, advance } = rig({ sessionTier: "owner" });
  advance(8000); // past the 5 s fresh window, so Discord is asked
  r.fetchIdentity = async () => { throw rateLimited(2000); };
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: true, graced: true });
  assert.ok(sessions.has("s1"));
});

test("confirmForWrite: a 429 is not a free pass forever: past the grace window the change is refused with its cause", async () => {
  const { rev, sessions, r, advance } = rig({ sessionTier: "owner" });
  advance(70000);
  r.fetchIdentity = async () => { throw rateLimited(2000); };
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: false, reason: "unconfirmed", cause: "discord_rate_limited" });
  assert.ok(sessions.has("s1"));
});

test("confirmForWrite: retry-after is honoured: no new Discord request until it has passed, writes in between ride the grace window", async () => {
  const { rev, r, advance } = rig({ sessionTier: "owner" });
  advance(8000);
  let calls = 0;
  r.fetchIdentity = async () => { calls += 1; throw rateLimited(20000); };
  await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" });
  advance(6000);
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: true, graced: true });
  await rev.sweep();
  assert.equal(calls, 1, "neither the write nor the sweep asked Discord again inside retry-after");
  advance(20000);
  r.fetchIdentity = async () => { calls += 1; return { userId: "u1" }; };
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: true });
  assert.equal(calls, 2, "after retry-after Discord is asked again and confirms");
});

test("confirmForWrite: a removed role found after a 429 still ends the session at once (the grace never covers a definite no)", async () => {
  for (const sessionTier of ["owner", "admin"]) {
    const { rev, sessions, r, advance } = rig({ sessionTier });
    advance(8000);
    r.fetchIdentity = async () => { throw rateLimited(2000); };
    assert.equal((await rev.confirmForWrite({ id: "s1", userId: "u1", tier: sessionTier })).ok, true);
    advance(3000); // retry-after has passed, Discord answers: the role is gone
    r.fetchIdentity = async () => ({ userId: "u1" });
    r.resolveTier = async () => ({ tier: "", source: "roles", reason: "not_authorized" });
    assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: sessionTier }), { ok: false, reason: "revoked" }, sessionTier);
    assert.ok(!sessions.has("s1"), sessionTier);
  }
});

test("confirmForWrite: a rejected token is not softened by the grace window", async () => {
  const { rev, sessions, r, advance } = rig({ sessionTier: "owner" });
  advance(8000);
  r.fetchIdentity = async () => { throw Object.assign(new Error("HTTP 401"), { upstreamStatus: 401 }); };
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: false, reason: "unconfirmed", cause: "token_rejected" });
  advance(6000);
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: false, reason: "revoked" }, "second rejection in a row ends it");
  assert.ok(!sessions.has("s1"));
});

test("confirmForWrite: a sweep that saw a denial earlier is not graced by a later outage", async () => {
  const { rev, r, advance } = rig({ sessionTier: "moderator" });
  r.resolveTier = async () => ({ tier: "", source: "roles", reason: "not_authorized" });
  await rev.sweep(); // one strike on record
  advance(8000);
  r.fetchIdentity = async () => { throw rateLimited(1000); };
  assert.equal((await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "moderator" })).ok, false);
});

// #1784 review: a 429 on the member-roles call arrives as an identity with roleLookupFailed, not as a
// thrown error. It must still set the retry time, so neither sweeps nor writes ask Discord again early.
test("confirmForWrite: a rate-limited member-roles lookup honours retry-after like a rate-limited identity call", async () => {
  const { rev, r, advance } = rig({ sessionTier: "owner" });
  advance(8000);
  let calls = 0;
  // The real resolver gives no tier when the member lookup failed; the identity says why.
  r.resolveTier = async (identity) => (identity?.roleLookupFailed ? { tier: "", source: "roles", reason: "role_lookup_failed" } : { tier: "owner", source: "roles" });
  r.fetchIdentity = async () => { calls += 1; return { userId: "u1", roleLookupFailed: true, roleLookupRateLimited: true, roleLookupRetryAfterMs: 20000 }; };
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: true, graced: true });
  advance(6000);
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: true, graced: true });
  await rev.sweep();
  assert.equal(calls, 1, "no further Discord request inside retry-after");
  advance(20000);
  r.fetchIdentity = async () => { calls += 1; return { userId: "u1" }; };
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: true });
  assert.equal(calls, 2);
});

test("confirmForWrite: a rate-limited member-roles lookup past the grace window is refused with the rate-limit cause", async () => {
  const { rev, r, advance } = rig({ sessionTier: "owner" });
  advance(70000);
  r.resolveTier = async (identity) => (identity?.roleLookupFailed ? { tier: "", source: "roles", reason: "role_lookup_failed" } : { tier: "owner", source: "roles" });
  r.fetchIdentity = async () => ({ userId: "u1", roleLookupFailed: true, roleLookupRateLimited: true, roleLookupRetryAfterMs: 2000 });
  assert.deepEqual(await rev.confirmForWrite({ id: "s1", userId: "u1", tier: "owner" }), { ok: false, reason: "unconfirmed", cause: "discord_rate_limited" });
});
