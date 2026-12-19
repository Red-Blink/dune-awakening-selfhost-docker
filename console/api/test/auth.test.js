import test from "node:test";
import assert from "node:assert/strict";
import crypto, { scryptSync, createHmac } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuth, csrfTokenMatches, clearSessionCookie, setSessionCookie, json, serializeJsonResponse } from "../src/auth.js";

test("non-renewable and setup sessions never become normal sessions after restart", t => {
  const dir = mkdtempSync(join(tmpdir(), "auth-scoped-persistence-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = { sessionSecret: "fixture-session-key", adminPassword: "fixture-password", sessionStoreFile: join(dir, "sessions.json") };
  const auth = createAuth(config);
  const ordinary = auth.makeSession();
  const sessions = [auth.makeSession({ renewable: false }), auth.makeSession({ scope: "enroll", renewable: false }), auth.makeSession({ scope: "resetup", renewable: false })];
  const restarted = createAuth(config);
  const request = session => ({ headers: { cookie: `asc_session=${session.cookie}` } });
  assert.ok(restarted.readSession(request(ordinary)));
  for (const session of sessions) assert.equal(restarted.readSession(request(session)), null);
});

test("restart preserves complete Discord sessions but never enrollment or recovery sessions", t => {
  const dir = mkdtempSync(join(tmpdir(), "auth-dev-rebase-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = { sessionSecret: "synthetic-rebase-key", adminPassword: "synthetic-password", sessionStoreFile: join(dir, "sessions.json") };
  const auth = createAuth(config);
  const request = session => ({ headers: { cookie: `asc_session=${session.cookie}` } });
  const discord = auth.makeSession({ tier: "player", userId: "example-user", username: "example", displayName: "Example Player" });
  const enroll = auth.makeSession({ scope: "enroll", renewable: false });
  const resetup = auth.makeSession({ scope: "resetup", renewable: false, expectedFactorVersion: 2 });
  const restarted = createAuth(config);
  assert.equal(restarted.readSession(request(discord))?.displayName, "Example Player");
  assert.equal(restarted.readSession(request(enroll)), null);
  assert.equal(restarted.readSession(request(resetup)), null);
  const store = JSON.parse(readFileSync(config.sessionStoreFile, "utf8"));
  assert.equal(store.sessions.length, 1);
  store.sessions[0].displayName = "Changed Name";
  writeFileSync(config.sessionStoreFile, JSON.stringify(store));
  assert.equal(createAuth(config).readSession(request(discord)), null);
});

test("development auth invalidations remain effective after restart", t => {
  const dir = mkdtempSync(join(tmpdir(), "auth-dev-revocation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = { sessionSecret: "synthetic-revocation-key", adminPassword: "synthetic-password", sessionStoreFile: join(dir, "sessions.json") };
  const auth = createAuth(config);
  const request = session => ({ headers: { cookie: `asc_session=${session.cookie}` } });
  const owner = auth.makeSession();
  const other = auth.makeSession();
  const discord = auth.makeSession({ tier: "player", userId: "example-user" });
  assert.equal(auth.invalidatePasswordSessions(owner.id), 1);
  let restarted = createAuth(config);
  assert.equal(restarted.readSession(request(other)), null);
  assert.ok(restarted.readSession(request(owner)));
  assert.ok(restarted.readSession(request(discord)));
  auth.invalidateSession(owner.id);
  restarted = createAuth(config);
  assert.equal(restarted.readSession(request(owner)), null);
  assert.ok(restarted.readSession(request(discord)));
});

test("persisted sessions reject tampering, password changes and cross-instance contamination", t => {
  const dir = mkdtempSync(join(tmpdir(), "auth-persistence-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = { sessionSecret: "synthetic-secret", adminPassword: "synthetic-password", sessionStoreFile: join(dir, "sessions.json") };
  const first = createAuth(config);
  const session = first.makeSession({ tier: "player", username: "Name:with:colons" });
  const req = { headers: { cookie: `asc_session=${session.cookie}` } };
  assert.equal(createAuth(config).readSession(req)?.tier, "player");
  assert.equal(createAuth({ ...config, adminPassword: "changed-password" }).readSession(req), null);
  const tampered = JSON.parse(readFileSync(config.sessionStoreFile, "utf8"));
  tampered.sessions[0].tier = "owner";
  writeFileSync(config.sessionStoreFile, JSON.stringify(tampered));
  assert.equal(createAuth(config).readSession(req), null);
  assert.equal(createAuth({ ...config, sessionStoreFile: undefined }).readSession(req), null);
  first.revokeSession(req);
  assert.equal(createAuth(config).readSession(req), null);
});

test("scoped (enroll/resetup) sessions are never persisted, so a restart cannot turn one into a full session", t => {
  const dir = mkdtempSync(join(tmpdir(), "auth-scoped-persistence-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = { sessionSecret: "synthetic-secret", adminPassword: "synthetic-password", sessionStoreFile: join(dir, "sessions.json") };
  const first = createAuth(config);
  const enroll = first.makeSession({ tier: "owner", scope: "enroll", ttlMs: 600000, renewable: false });
  const resetup = first.makeSession({ tier: "owner", scope: "resetup", ttlMs: 600000, renewable: false });
  // Created last: this write sees the scoped sessions already in memory.
  const normal = first.makeSession({ tier: "owner" });
  const reqOf = (s) => ({ headers: { cookie: `asc_session=${s.cookie}` } });
  assert.equal(first.readSession(reqOf(enroll))?.scope, "enroll");
  const stored = JSON.parse(readFileSync(config.sessionStoreFile, "utf8")).sessions.map((e) => e.id);
  assert.deepEqual(stored, [normal.id]);
  const second = createAuth(config);
  assert.ok(second.readSession(reqOf(normal)));
  assert.equal(second.readSession(reqOf(enroll)), null);
  assert.equal(second.readSession(reqOf(resetup)), null);
});

test("invalidating password sessions and single sessions also removes them from the persisted store", t => {
  const dir = mkdtempSync(join(tmpdir(), "auth-invalidate-persistence-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = { sessionSecret: "synthetic-secret", adminPassword: "synthetic-password", sessionStoreFile: join(dir, "sessions.json") };
  const auth = createAuth(config);
  const keep = auth.makeSession({ tier: "owner" });
  const other = auth.makeSession({ tier: "owner" });
  const discord = auth.makeSession({ tier: "player", userId: "u1" });
  const reqOf = (s) => ({ headers: { cookie: `asc_session=${s.cookie}` } });
  assert.equal(auth.invalidatePasswordSessions(keep.id), 1);
  let fresh = createAuth(config);
  assert.ok(fresh.readSession(reqOf(keep)));
  assert.equal(fresh.readSession(reqOf(other)), null, "the other password session must not come back after a restart");
  assert.ok(fresh.readSession(reqOf(discord)), "Discord-authenticated sessions are untouched");
  assert.equal(auth.invalidateSession(keep.id), true);
  fresh = createAuth(config);
  assert.equal(fresh.readSession(reqOf(keep)), null, "a logged-out session must not come back after a restart");
});

test("auth creates readable signed sessions", async () => {
  const auth = createAuth({ sessionSecret: "secret", adminPassword: "admin", authDisabled: false });
  const session = auth.makeSession();
  const req = { headers: { cookie: `asc_session=${encodeURIComponent(session.cookie)}` } };
  assert.equal(auth.readSession(req)?.id, session.id);
  assert.equal(await auth.passwordMatches("admin"), true);
  assert.equal(await auth.passwordMatches("wrong"), false);
});

test("session persistence uses versioned credential-derived MACs and expires legacy stores", t => {
  const dir = mkdtempSync(join(tmpdir(), 'auth-kdf-persistence-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const config = {sessionSecret:'synthetic-instance-key',adminPassword:'Synthetic-Password-123!',sessionStoreFile:join(dir,'sessions.json')};
  const auth = createAuth(config), session = auth.makeSession({tier:'player'});
  const store = JSON.parse(readFileSync(config.sessionStoreFile,'utf8'));
  assert.equal(store.version,2);
  const entry = store.sessions[0];
  const key = scryptSync(config.adminPassword,`dune-session-store-v2:${config.sessionSecret}`,32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
  const expected = createHmac('sha256',key).update(JSON.stringify([entry.id,entry.csrf,entry.expiresAt,entry.tier,'','','',false])).digest('base64url');
  assert.equal(entry.mac,expected);
  assert.ok(!readFileSync(config.sessionStoreFile,'utf8').includes(config.adminPassword));
  const req={headers:{cookie:`asc_session=${session.cookie}`}};
  assert.equal(createAuth(config).readSession(req)?.id,session.id);
  assert.equal(createAuth({...config,sessionSecret:'different-instance-key'}).readSession(req),null);
  writeFileSync(config.sessionStoreFile,JSON.stringify({version:1,sessions:[entry]}));
  assert.equal(createAuth(config).readSession(req),null);
});

test("literal passwords compare every expected byte even when input lengths differ", async () => {
  // Observe the comparison itself. Wall-clock timing varies with the test host.
  const original = crypto.timingSafeEqual;
  const sizes = [];
  crypto.timingSafeEqual = (left, right) => {
    sizes.push([left.length, right.length]);
    return original(left, right);
  };
  syncBuiltinESMExports();
  try {
    for (const adminPasswordEnvManaged of [true, false]) {
      const adminPassword = "fixture-\u00e9-\u{1f30d}";
      const auth = createAuth({ adminPassword, adminPasswordEnvManaged });
      for (const input of ["", "x", adminPassword.slice(1), adminPassword + "\0", adminPassword.normalize("NFD"), adminPassword]) {
        sizes.length = 0;
        assert.equal(await auth.passwordMatches(input), input === adminPassword);
        assert.deepEqual(sizes, [[Buffer.byteLength(adminPassword), Buffer.byteLength(adminPassword)]]);
      }
      const padded = createAuth({ adminPassword: adminPassword + "\0", adminPasswordEnvManaged });
      assert.equal(await padded.passwordMatches(adminPassword), false);
      const empty = createAuth({ adminPassword: "", adminPasswordEnvManaged });
      assert.equal(await empty.passwordMatches(""), false);
    }
  } finally {
    crypto.timingSafeEqual = original;
    syncBuiltinESMExports();
  }
});

test("only file-backed passwords interpret the scrypt prefix", async () => {
  const adminPassword = "scrypt$literal-fixture";
  const env = createAuth({ adminPassword, adminPasswordEnvManaged: true });
  const file = createAuth({ adminPassword, adminPasswordEnvManaged: false });
  assert.equal(await env.passwordMatches(adminPassword), true);
  assert.equal(await file.passwordMatches(adminPassword), false);
});

test("auth accepts a file-backed scrypt password from another Console build", async () => {
  const password = "Dummy-Console-Password-123";
  const salt = "0123456789abcdef0123456789abcdef";
  const key = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const auth = createAuth({
    sessionSecret: "secret",
    adminPassword: `scrypt$${salt}$${key.toString("hex")}`,
    adminPasswordEnvManaged: false,
    authDisabled: false
  });

  assert.equal(await auth.passwordMatches(password), true);
  assert.equal(await auth.passwordMatches("wrong"), false);
});

test("auth keeps tier and identity in the server-side session while the cookie remains opaque", () => {
  const auth = createAuth({ sessionSecret: "secret", adminPassword: "admin", authDisabled: false });
  const session = auth.makeSession({ tier: "moderator", userId: "123", username: "Tester" });
  assert.equal(session.cookie.split(".")[0], session.id);
  assert.equal(auth.readSession({ headers: { cookie: `asc_session=${encodeURIComponent(session.cookie)}` } })?.tier, "moderator");

});

test("auth uses the injected clock for session expiry", () => {
  let currentTime = 1_700_000_000_000;
  const auth = createAuth({ sessionSecret: "secret", adminPassword: "admin", authDisabled: false, now: () => currentTime });
  const session = auth.makeSession();
  currentTime += 12 * 60 * 60 * 1000 + 1;
  assert.equal(auth.readSession({ headers: { cookie: `asc_session=${encodeURIComponent(session.cookie)}` } }), null);
});

test("auth rejects state-changing requests without CSRF token", () => {
  const auth = createAuth({ sessionSecret: "secret", adminPassword: "admin", authDisabled: false });
  const session = auth.makeSession();
  const req = { method: "POST", headers: { cookie: `asc_session=${encodeURIComponent(session.cookie)}` } };
  const res = fakeResponse();
  assert.equal(auth.requireAuth(req, res), null);
  assert.equal(res.status, 403);
});

test("auth accepts state-changing requests with CSRF token", () => {
  const auth = createAuth({ sessionSecret: "secret", adminPassword: "admin", authDisabled: false });
  const session = auth.makeSession();
  const req = { method: "POST", headers: { cookie: `asc_session=${encodeURIComponent(session.cookie)}`, "x-csrf-token": session.csrf } };
  const res = fakeResponse();
  assert.equal(auth.requireAuth(req, res)?.id, session.id);
  assert.equal(res.status, null);
});

test("auth rejects state-changing requests with a wrong or wrong-length CSRF token", () => {
  const auth = createAuth({ sessionSecret: "secret", adminPassword: "admin", authDisabled: false });
  const session = auth.makeSession();
  const cookie = `asc_session=${encodeURIComponent(session.cookie)}`;
  const flipped = `${session.csrf.slice(0, -1)}${session.csrf.endsWith("A") ? "B" : "A"}`;
  for (const token of [flipped, session.csrf.slice(0, -1), `${session.csrf}x`, ""]) {
    const res = fakeResponse();
    assert.equal(auth.requireAuth({ method: "POST", headers: { cookie, "x-csrf-token": token } }, res), null);
    assert.equal(res.status, 403);
  }
});

test("csrfTokenMatches compares equal-length strings and rejects everything else", () => {
  assert.equal(csrfTokenMatches("abc123", "abc123"), true);
  assert.equal(csrfTokenMatches("abc123", "abc124"), false);
  assert.equal(csrfTokenMatches("abc12", "abc123"), false);
  assert.equal(csrfTokenMatches(undefined, "abc123"), false);
  assert.equal(csrfTokenMatches("abc123", undefined), false);
  assert.equal(csrfTokenMatches(["abc123"], "abc123"), false);
});

test("session cookies can opt into Secure for production/container deployments", () => {
  const res = fakeResponse();
  setSessionCookie(res, { cookie: "abc.sig" }, { secureCookies: true });
  assert.match(res.headers["Set-Cookie"], /HttpOnly/);
  assert.match(res.headers["Set-Cookie"], /SameSite=Lax/);
  assert.match(res.headers["Set-Cookie"], /Secure/);

  clearSessionCookie(res, { secureCookies: true });
  assert.match(res.headers["Set-Cookie"], /Max-Age=0/);
  assert.match(res.headers["Set-Cookie"], /Secure/);
});

test("json responses include defensive browser headers", () => {
  const res = fakeResponse();
  json(res, 200, { ok: true });
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.equal(res.headers["x-frame-options"], "DENY");
  assert.equal(res.headers["referrer-policy"], "no-referrer");
  assert.match(res.headers["permissions-policy"], /camera=\(\)/);
  assert.match(res.headers["content-security-policy"], /default-src 'self'/);
});

test("auth persists and restores HMAC-authenticated sessions across restarts when sessionStoreFile is configured", () => {
  const dir = mkdtempSync(join(tmpdir(), "auth-sessions-"));
  try {
    const sessionStoreFile = join(dir, "sessions.json");
    const firstAuth = createAuth({ sessionSecret: "persist-secret", adminPassword: "admin", authDisabled: false, sessionStoreFile });
    const session = firstAuth.makeSession({ tier: "owner", username: "Paul" });
    const restartedAuth = createAuth({ sessionSecret: "persist-secret", adminPassword: "admin", authDisabled: false, sessionStoreFile });
    const restored = restartedAuth.readSession({ headers: { cookie: `asc_session=${encodeURIComponent(session.cookie)}` } });
    assert.equal(restored?.id, session.id);
    assert.equal(restored?.csrf, session.csrf);
    assert.equal(restored?.username, "Paul");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("json response serialization preserves ordinary public payloads", () => {
  const output = serializeJsonResponse({ ok: true, result: { status: "ready" } });
  assert.deepEqual(JSON.parse(output), { ok: true, result: { status: "ready" } });
});

function fakeResponse() {
  return {
    status: null,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[name] = value;
    },
    writeHead(status, headers = {}) {
      this.status = status;
      Object.assign(this.headers, headers);
    },
    end(body) {
      this.body = body;
    }
  };
}

test("peekSession checks a session without renewing its idle expiry", () => {
  let currentTime = 1_700_000_000_000;
  const auth = createAuth({ sessionSecret: "secret", adminPassword: "admin", authDisabled: false, now: () => currentTime });
  const session = auth.makeSession();
  const req = { headers: { cookie: `asc_session=${encodeURIComponent(session.cookie)}` } };
  const first = auth.peekSession(req).expiresAt;
  currentTime += 60 * 60 * 1000;
  assert.equal(auth.peekSession(req).expiresAt, first, "peek must not slide the expiry");
  assert.ok(auth.readSession(req).expiresAt > first, "readSession still renews");
  currentTime += 13 * 60 * 60 * 1000;
  assert.equal(auth.peekSession(req), null);
  assert.equal(auth.peekSession({ headers: { cookie: "asc_session=forged.value" } }), null);
});
