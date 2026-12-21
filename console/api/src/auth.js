import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual, scryptSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { writeJsonAtomic } from "./jsonStore.js";
import { verifyLiteralPassword, verifyPassword } from "./passwordHash.js";
import { preferredContentEncoding } from "./http/contentEncoding.js";
import { bodyForViewer } from "./errorDisclosure.js";
import { bodyForHostView } from "./hostDataView.js";

const MIN_JSON_COMPRESSION_BYTES = 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_PERSIST_MIN_INTERVAL_MS = 30 * 1000;

export const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "geolocation=(), microphone=(), camera=()",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
};

// Constant-time comparison for the CSRF token header against the session token.
// Returns false for anything that is not a string or whose length differs.
export function csrfTokenMatches(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function withSecurityHeaders(headers = {}) {
  return { ...SECURITY_HEADERS, ...headers };
}

export function parseCookies(header = "") {
  const cookies = new Map();
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    cookies.set(part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim()));
  }
  return cookies;
}

export function createAuth(config) {
  const sessions = new Map();
  const now = config.now || (() => Date.now());

  // A Discord-derived session (userId set) carries a tier that was
  // resolved ONCE at sign-in, and the idle expiry slides on every request, so a
  // role removed or a member who left the guild would keep that tier forever. An
  // ABSOLUTE expiry (never extended by activity) bounds that lag: after it, the
  // user signs in again and the roles are re-resolved from Discord. 0 disables it.
  const DISCORD_SESSION_MAX_AGE_MS = Math.max(0, Number(config.discordSessionMaxAgeMs ?? 60 * 60 * 1000) || 0);
  function absoluteExpiryFor(userId, scope) {
    return userId && !scope && DISCORD_SESSION_MAX_AGE_MS > 0 ? now() + DISCORD_SESSION_MAX_AGE_MS : null;
  }
  const pastAbsoluteExpiry = (session) => Number.isFinite(session.absoluteExpiresAt) && session.absoluteExpiresAt < now();
  const sessionStoreFile = config.sessionStoreFile ? String(config.sessionStoreFile) : "";

  // Security generation (#1787). Every session carries the generation it was issued
  // under; a session from another generation is refused and removed. The generation
  // moves on every console start (a restart ends every session, password and Discord
  // alike) and whenever a security setting changes while the console runs
  // (bumpSecurityGeneration). It is kept in config.securityGenerationFile next to the
  // fingerprint of the security-relevant configuration. The fingerprint is NOT part of
  // enforcement: the generation already moves on every start, so a stored session never
  // survives a restart whether or not the configuration changed. It only feeds the
  // `reason` of the start-up audit row (restart or security_config_changed). Without that file (unit tests that build
  // createAuth directly) the generation stays 0 and sessions behave as before.
  const securityGenerationFile = config.securityGenerationFile ? String(config.securityGenerationFile) : "";
  let securityGeneration = 0;
  const securityBoot = { generation: 0, reason: null, ended: 0 };
  // The inputs that decide who may sign in, and how. A change to any of them while
  // the console is stopped (a host-side .env edit) shows up as a different value.
  // The value is written to disk, so it must not be an offline guessing oracle for the
  // admin password or the Discord secrets: the inputs go through scrypt with a random
  // salt that is kept beside the value, never through a fast digest keyed by a secret
  // that may be empty. A password already stored as a scrypt hash enters as that hash.
  function securityFingerprint(salt) {
    const stable = (value) => {
      if (Array.isArray(value)) return value.map(stable);
      if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
      return value ?? null;
    };
    const inputs = stable({
      password: config.adminPassword || "",
      sessionSecret: config.sessionSecret || "",
      passwordEnvManaged: Boolean(config.adminPasswordEnvManaged),
      authDisabled: Boolean(config.authDisabled),
      totp: Boolean(config.consoleTotpEnabled),
      discord: {
        disabled: Boolean(config.discordOAuthDisabled),
        clientId: config.discordOAuthClientId || "",
        clientSecret: config.discordOAuthClientSecret || "",
        redirectUri: config.discordOAuthRedirectUri || "",
        homeGuildId: config.discordHomeGuildId || "",
        roleTiers: config.discordConsoleRoleTiers || null,
        requireMfaTiers: config.discordOAuthRequireMfaTiers || null,
        ownerAllowlist: config.discordOAuthOwnerAllowlist || [],
        ownerBootstrap: Boolean(config.discordOAuthAllowOwnerBootstrap),
        handoffSecret: config.discordBotHandoffSecret || "",
        handoffUrl: config.discordBotHandoffUrl || ""
      }
    });
    return scryptSync(JSON.stringify(inputs), Buffer.from(String(salt), "hex"), 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("base64url");
  }
  // Monotonic and also above any generation an earlier life of this console could
  // have written, even when the file was deleted: a stored session can never match.
  const nextGeneration = (previous) => Math.max(Number(previous) + 1, now());
  let fingerprintSalt = "";
  const warn = typeof config.warn === "function" ? config.warn : (line) => console.warn(line);
  function writeSecurityGeneration() {
    if (!securityGenerationFile) return;
    if (!fingerprintSalt) fingerprintSalt = randomBytes(16).toString("hex");
    try {
      writeJsonAtomic(securityGenerationFile, { version: 1, generation: securityGeneration, salt: fingerprintSalt, fingerprint: securityFingerprint(fingerprintSalt) }, 0o600);
    } catch (error) {
      // The in-memory generation still applies to this process, but the file is the
      // only floor under later generations: if it stays stale and the clock then steps
      // back, a later start could reuse a generation. Say so (the error code only: no
      // path, no value).
      try { warn(`The security generation could not be saved (${error?.code || "write error"}); a later start after a clock set-back could reuse a generation until it can be saved.`); } catch { /* logging is optional */ }
    }
  }
  if (securityGenerationFile) {
    let prior = null;
    try {
      const parsed = JSON.parse(readFileSync(securityGenerationFile, "utf8"));
      if (parsed?.version === 1 && Number.isFinite(parsed.generation)) prior = parsed;
    } catch { /* first start, or an unreadable file: treated as no prior */ }
    // Keep the salt so the same settings give the same value; a missing or odd salt
    // starts a new one (the first start after that reports a configuration change).
    if (prior && typeof prior.salt === "string" && /^[a-f0-9]{32}$/.test(prior.salt)) fingerprintSalt = prior.salt;
    securityGeneration = nextGeneration(prior?.generation || 0);
    securityBoot.generation = securityGeneration;
    securityBoot.reason = !prior ? "first_start" : !fingerprintSalt || prior.fingerprint !== securityFingerprint(fingerprintSalt) ? "security_config_changed" : "restart";
    writeSecurityGeneration();
  }

  let lastPersistAt = 0;
  let persistenceCredential, persistenceSecret, persistenceKey;

  // Integrity tag over an opaque session id -- NOT password storage.
  //
  // CodeQL flags this as js/insufficient-password-hash, which fires when a
  // credential is hashed with a fast hash instead of a slow KDF. There is no
  // password here and no stored digest for anyone to crack: `value` is a
  // server-generated random id, `config.sessionSecret` is an HMAC KEY, and the
  // output authenticates the cookie rather than standing in for a secret. A KDF
  // would be the wrong primitive -- it is not a verifier for a low-entropy,
  // human-chosen input.
  //
  // The id's unguessability comes from randomBytes(32), and the server-side
  // store is the real authority regardless of the signature -- both proven in
  // test/sessionFixation.test.js.
  // codeql[js/insufficient-password-hash]
  function sign(value) {
    return createHmac("sha256", config.sessionSecret).update(value).digest("base64url");
  }

  function sessionPersistenceKey() {
    // Password-dependent persistence uses a slow KDF once per credential change.
    // The password never enters the fast cookie-signing data path. Version 1
    // sessions are intentionally expired on upgrade; credentials remain valid.
    if (!persistenceKey || persistenceCredential !== config.adminPassword || persistenceSecret !== config.sessionSecret) {
      persistenceKey = scryptSync(String(config.adminPassword || ""), `dune-session-store-v2:${config.sessionSecret}`, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
      persistenceCredential = config.adminPassword;
      persistenceSecret = config.sessionSecret;
    }
    return persistenceKey;
  }

  function sessionMac(entry) {
    return createHmac("sha256", sessionPersistenceKey()).update(JSON.stringify([entry.id, entry.csrf, entry.expiresAt, entry.tier || "owner", entry.userId || "", entry.username || "", entry.guildId || "", Boolean(config.adminPasswordEnvManaged), ...(entry.displayName ? [String(entry.displayName)] : []), ...(entry.absoluteExpiresAt ? ["abs", Number(entry.absoluteExpiresAt)] : []), ...(entry.generation ? ["gen", Number(entry.generation)] : [])])).digest("base64url");
  }

  function qaGrantKey() {
    // The broker credential needs confidentiality as well as integrity.
    return createHmac("sha256", sessionPersistenceKey()).update("dune-console-qa-grant-v1").digest();
  }

  function readQaGrant(id) {
    const session = sessions.get(id);
    if (!session?.qaGrant || session.expiresAt < now()) return null;
    try {
      const sealed = Buffer.from(session.qaGrant, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", qaGrantKey(), sealed.subarray(0, 12));
      decipher.setAAD(Buffer.from(id));
      decipher.setAuthTag(sealed.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString("utf8"));
    } catch {
      return null;
    }
  }

  function writeQaGrant(id, grant) {
    const session = sessions.get(id);
    if (!sessionStoreFile || !session || session.expiresAt < now()) return;
    if (grant) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", qaGrantKey(), iv);
      cipher.setAAD(Buffer.from(id));
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(grant), "utf8"), cipher.final()]);
      session.qaGrant = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
    } else {
      if (!session.qaGrant) return;
      delete session.qaGrant;
    }
    persistSessions(true);
  }

  function constantTimeStringEqual(left, right) {
    const a = Buffer.from(String(left || ""));
    const b = Buffer.from(String(right || ""));
    return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  }

  function loadPersistedSessions() {
    if (!sessionStoreFile || !existsSync(sessionStoreFile)) return;
    try {
      const parsed = JSON.parse(readFileSync(sessionStoreFile, "utf8"));
      if (parsed?.version !== 2) return;
      const entries = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
      const currentNow = now();
      for (const entry of entries) {
        if (!entry || typeof entry.id !== "string" || typeof entry.csrf !== "string") continue;
        const expiresAt = Number(entry.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt < currentNow) continue;
        if (!entry.mac || !constantTimeStringEqual(sessionMac(entry), entry.mac)) continue;
        // Issued under another security generation (a restart or a security change since).
        if (Number(entry.generation || 0) !== securityGeneration) { securityBoot.ended += 1; continue; }
        // A Discord-derived session written before the absolute cap existed has no
        // cap to enforce: drop it so the user re-signs in once and gets one.
        const absoluteExpiresAt = Number(entry.absoluteExpiresAt);
        if (entry.userId && DISCORD_SESSION_MAX_AGE_MS > 0 && !Number.isFinite(absoluteExpiresAt)) continue;
        if (Number.isFinite(absoluteExpiresAt) && absoluteExpiresAt < currentNow) continue;
        sessions.set(entry.id, {
          id: entry.id,
          csrf: entry.csrf,
          expiresAt,
          tier: entry.tier || "owner",
          userId: entry.userId || "",
          username: entry.username || "",
          displayName: entry.displayName || entry.username || "",
          guildId: entry.guildId || "",
          generation: securityGeneration,
          qaGrant: typeof entry.qaGrant === "string" && entry.qaGrant.length <= 512 ? entry.qaGrant : undefined,
          ...(Number.isFinite(absoluteExpiresAt) ? { absoluteExpiresAt } : {})
        });
      }
    } catch {
      // Corrupt or unreadable session store starts cleanly with in-memory sessions.
    }
  }

  function persistSessions(force = false) {
    if (!sessionStoreFile) return;
    const currentNow = now();
    if (!force && currentNow - lastPersistAt < SESSION_PERSIST_MIN_INTERVAL_MS) return;
    lastPersistAt = currentNow;
    try {
      const active = [];
      for (const [id, session] of sessions) {
        if (!session || session.expiresAt < currentNow || pastAbsoluteExpiry(session)) {
          sessions.delete(id);
          continue;
        }
        // Enrollment / resetup sessions (scope set) are short-lived, non-renewable and
        // memory-only: restoring one after a restart without its scope would hand back
        // a full session, so they are never written to the store.
        if (session.scope || session.renewable === false) continue;
        active.push({
          id: session.id,
          csrf: session.csrf,
          expiresAt: session.expiresAt,
          tier: session.tier || "owner",
          userId: session.userId || "",
          username: session.username || "",
          ...(session.displayName ? { displayName: session.displayName } : {}),
          guildId: session.guildId || "",
          ...(session.absoluteExpiresAt ? { absoluteExpiresAt: session.absoluteExpiresAt } : {}),
          ...(securityGeneration ? { generation: securityGeneration } : {}),
          qaGrant: session.qaGrant,
          mac: sessionMac({ ...session, generation: securityGeneration })
        });
      }
      writeJsonAtomic(sessionStoreFile, { version: 2, sessions: active }, 0o600);
    } catch {
      // Best-effort persistence: in-memory sessions continue working if disk is read-only.
    }
  }

  loadPersistedSessions();

  const DEFAULT_TTL_MS = SESSION_TTL_MS;

  // scope: null for a normal session; "enroll" for the short-lived, non-renewable
  // second-factor enrollment session (RFC §4) that the route gate restricts to
  // the enrollment endpoints only. renewable:false keeps the enrollment window
  // fixed so it can't be extended by activity.
  // expectedFactorVersion: only set on a recovery-login resetup session
  // (scope:"resetup") -- the second-factor store's factorVersion (see
  // secondFactorStore.js) as of the recovery code that minted this session,
  // re-checked by commit() at confirm time so a stale/concurrent resetup
  // session can't overwrite an authenticator a different session already
  // replaced (review finding, upstream PR #201, 2026-09-06).
  // absoluteExpiresAt: given when an existing session is re-issued under a new
  // id (leaving 2FA setup), so that its cap carries over instead of restarting.
  function makeSession({ tier = "owner", userId = "", username = "", displayName = "", guildId = "", scope = null, ttlMs = DEFAULT_TTL_MS, renewable = true, expectedFactorVersion = null, absoluteExpiresAt: carriedAbsoluteExpiresAt = null } = {}) {
    const id = randomBytes(32).toString("base64url");
    const csrf = randomBytes(24).toString("base64url");
    const expiresAt = now() + ttlMs;
    const absoluteExpiresAt = carriedAbsoluteExpiresAt || absoluteExpiryFor(userId, scope);
    const session = { id, csrf, expiresAt, tier, userId, username, displayName, guildId, scope, renewable, expectedFactorVersion, generation: securityGeneration, ...(absoluteExpiresAt ? { absoluteExpiresAt } : {}) };
    sessions.set(id, session);
    if (!scope) persistSessions(true);
    return { ...session, cookie: `${id}.${sign(id)}` };
  }

  function readSession(req) {
    if (config.authDisabled) return { id: "dev", csrf: "dev", expiresAt: Number.MAX_SAFE_INTEGER, tier: "owner", scope: null, renewable: true };
    const raw = parseCookies(req.headers.cookie || "").get("asc_session");
    if (!raw) return null;
    const [id, sig] = raw.split(".");
    if (!id || !sig || !constantTimeStringEqual(sign(id), sig)) return null;
    const session = sessions.get(id);
    if (!session || session.expiresAt < now() || pastAbsoluteExpiry(session) || session.generation !== securityGeneration) {
      if (sessions.delete(id)) persistSessions(true);
      return null;
    }
    if (session.renewable !== false) session.expiresAt = now() + DEFAULT_TTL_MS;
    if (!session.scope) persistSessions(false);
    return session;
  }

  // Server-side lookup by session id, for a flow that must hand data back to
  // a specific live session it did not receive a cookie for (the Discord setup
  // callback). Expiry is honored exactly as readSession does.
  function readSessionById(id) {
    const session = sessions.get(id);
    if (!session || session.expiresAt < now() || pastAbsoluteExpiry(session) || session.generation !== securityGeneration) return null;
    return session;
  }

  // Live re-validation support. Copies only: callers never receive the live object.
  function listSessions() {
    const out = [];
    for (const session of sessions.values()) {
      if (session.expiresAt < now() || pastAbsoluteExpiry(session) || session.generation !== securityGeneration) continue; // dead entries are pruned lazily; never re-check them
      out.push({ id: session.id, userId: session.userId || "", tier: session.tier, scope: session.scope || null });
    }
    return out;
  }

  // Changes the tier of a live session in place (a role was added or removed in Discord).
  function setSessionTier(id, tier) {
    const session = sessions.get(id);
    if (!session || session.tier === tier) return false;
    session.tier = tier;
    if (!session.scope) persistSessions(true);
    return true;
  }

  function revokeSession(req) {
    const raw = parseCookies(req?.headers?.cookie || "").get("asc_session");
    if (!raw) return;
    const [id, sig] = raw.split(".");
    if (!id || !sig || !constantTimeStringEqual(sign(id), sig)) return;
    if (sessions.delete(id)) persistSessions(true);
  }

  // Like readSession, but for long-lived checks (open streams): it never
  // renews the idle expiry and never deletes anything.
  function endBrowserSessions() {
    sessions.clear();
    persistSessions(true);
  }

  function peekSession(req) {
    if (config.authDisabled) return { id: "dev", csrf: "dev", expiresAt: Number.MAX_SAFE_INTEGER, tier: "owner" };
    const raw = parseCookies(req.headers.cookie || "").get("asc_session");
    if (!raw) return null;
    const [id, sig] = raw.split(".");
    if (!id || !sig || !constantTimeStringEqual(sign(id), sig)) return null;
    return peekSessionById(id);
  }

  function peekSessionById(id) {
    const session = sessions.get(id);
    return session && session.expiresAt >= now() && !pastAbsoluteExpiry(session) && session.generation === securityGeneration ? session : null;
  }

  // A security setting changed while the console runs: every session ends, except the
  // one that made the change (keepId). That one is not left on its old id: it is moved
  // to a NEW session id (and so a new cookie) under the new generation, and the old id
  // is dead, so a copy of the old cookie taken before the change stops working. The
  // csrf token is kept so the open page carries on. Returns the ended session ids and
  // `kept` ({ oldId, id, cookie, expiresAt }) for the caller to set the new cookie.
  function bumpSecurityGeneration({ keepId = "" } = {}) {
    securityGeneration = nextGeneration(securityGeneration);
    const ended = [];
    let kept = null;
    for (const [id, session] of [...sessions]) {
      if (id === keepId && !session.scope) {
        const newId = randomBytes(32).toString("base64url");
        sessions.delete(id);
        session.id = newId;
        session.generation = securityGeneration;
        sessions.set(newId, session);
        kept = { oldId: id, id: newId, cookie: `${newId}.${sign(newId)}`, expiresAt: session.expiresAt };
        continue;
      }
      sessions.delete(id);
      ended.push(id);
    }
    writeSecurityGeneration();
    persistSessions(true);
    return { generation: securityGeneration, ended, kept };
  }

  // Invalidate one session by id (enrollment completion, logout, rotation).
  function invalidateSession(id) {
    const session = sessions.get(id);
    const removed = sessions.delete(id);
    // Ordinary sessions are persisted, so removing one must reach the store too.
    if (removed && session && !session.scope) persistSessions(true);
    return removed;
  }

  // Invalidate every OTHER password/TOTP-authenticated session (RFC §2.3/§5:
  // credential rotation clears sessions of the rotated credential type only).
  // Discord- (and future passkey-) authenticated sessions always carry a
  // non-empty userId and are left untouched; this fork has not yet adopted
  // upstream's explicit `local-owner` principal for the password/TOTP tier
  // (deferred, meta), so an empty userId is what currently marks
  // this credential type.
  //
  // `session.scope` must ALSO be excluded (review finding, upstream PR #201,
  // 2026-09-08): an enroll/resetup-scope session (RFC §4) carries no userId
  // either -- the same marker a normal password/TOTP session uses -- so
  // without this check, calling this from inside the 2FA confirm route to
  // fix the finding above would kill a DIFFERENT, still-legitimate concurrent
  // enrollment session's cookie before it ever gets to make its own request,
  // turning its expected 409 (already_configured) into an opaque 403
  // (session/CSRF invalid). Caught by the existing
  // "a second enrollment that loses the race gets 409" test going red on the
  // very first version of that fix. Returns the number of sessions
  // invalidated.
  // Discord sign-in was disabled or forgotten: every Discord-derived session ends with it.
  function invalidateDiscordSessions() {
    let count = 0;
    for (const [id, session] of sessions) {
      if (!session.userId || session.scope) continue;
      sessions.delete(id);
      count++;
    }
    if (count) persistSessions(true);
    return count;
  }

  function invalidatePasswordSessions(exceptId) {
    let count = 0;
    for (const [id, session] of sessions) {
      if (id === exceptId || session.userId || session.scope) continue;
      sessions.delete(id);
      count++;
    }
    // These are ordinary (scope-less) sessions, which are persisted.
    if (count) persistSessions(true);
    return count;
  }

  // Invalidate every OTHER outstanding recovery (resetup-scope) session --
  // called when one resetup session successfully replaces the authenticator
  // (review finding, upstream PR #201, 2026-09-06). commit()'s
  // expectedFactorVersion check already stops a stale sibling from
  // overwriting the newly-committed factor; this additionally ends the
  // sibling's session outright so returning to it surfaces an immediate,
  // unambiguous "your session expired, sign in again" via the normal
  // readSession() expiry path, rather than a confusing generation-mismatch
  // error at the very end of a full re-enrollment flow. Returns the number of
  // sessions invalidated.
  function invalidateResetupSessions(exceptId) {
    let count = 0;
    for (const [id, session] of sessions) {
      if (id === exceptId || session.scope !== "resetup") continue;
      sessions.delete(id);
      count++;
    }
    if (count) persistSessions(true);
    return count;
  }

  // Merged during the 2026-09-21 upstream rebase: upstream/main independently
  // added scrypt-file-password support (async, verifyPassword()) while this
  // fork's tier3-upstream branch was in flight -- kept async and delegating
  // to verifyPassword()/constantTimeStringEqual() (upstream's newer, more
  // capable implementation, understands both the legacy plaintext and the
  // newer scrypt on-disk password formats) rather than reverting to the
  // simpler timingSafeEqual-only version this branch had, which would have
  // been a real regression for any operator already on a scrypt-hashed
  // password file. See server.js's own merge for the matching await-site
  // fixes this made necessary.
  async function passwordMatches(value) {
    // ADMIN_PASSWORD is an operator-supplied literal. Password files may be
    // either the legacy plaintext format or the scrypt format written by a
    // newer Console build, so file-backed credentials must understand both.
    if (config.adminPasswordEnvManaged) return verifyLiteralPassword(value, config.adminPassword);
    const credential = config.adminPassword;
    const valid = await verifyPassword(value, credential);
    return valid && credential === config.adminPassword;
  }

  function requireAuth(req, res) {
    const session = readSession(req);
    if (!session) {
      json(res, 401, { error: "Your browser login session expired. Refresh the page, then sign in again." });
      return null;
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method || "")) {
      const csrf = req.headers["x-csrf-token"];
      if (!config.authDisabled && !csrfTokenMatches(csrf, session.csrf)) {
        json(res, 403, { error: "Your browser login session expired. Refresh the page, then sign in again." });
        return null;
      }
    }
    return session;
  }

  return { securityBoot, securityGeneration: () => securityGeneration, bumpSecurityGeneration, endBrowserSessions, makeSession, readSession, peekSessionById, readSessionById, revokeSession, peekSession, listSessions, setSessionTier, invalidateDiscordSessions, passwordMatches, requireAuth, invalidateSession, invalidatePasswordSessions, invalidateResetupSessions, readQaGrant, writeQaGrant };
}

export function setSessionCookie(res, session, config = {}, { maxAgeSeconds = 43200 } = {}) {
  const secure = config.secureCookies ? "; Secure" : "";
  res.setHeader("Set-Cookie", `asc_session=${encodeURIComponent(session.cookie)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`);
}

export function clearSessionCookie(res, config = {}) {
  const secure = config.secureCookies ? "; Secure" : "";
  res.setHeader("Set-Cookie", `asc_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}

// Responses under these prefixes carry sign-in, identity and setup state, so a
// shared or browser cache must never keep them. A handler that sets its own
// Cache-Control keeps it.
const NO_STORE_PATH_PREFIXES = ["/api/auth/", "/api/setup/"];

function defaultNoStoreHeaders(res, headers) {
  if (Object.keys(headers).some((name) => name.toLowerCase() === "cache-control")) return headers;
  const rawUrl = String(res?.req?.url || "");
  const pathname = rawUrl.split("?")[0];
  if (!NO_STORE_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return headers;
  return { "cache-control": "no-store", ...headers };
}

export function json(res, status, body, headers = {}) {
  if (status >= 500 && res?.req?.authApiKey) {
    body = { error: "The Console could not complete this request." };
  }
  headers = defaultNoStoreHeaders(res, headers);
  const session = res?.req?.authSession;
  const payload = serializeJsonResponse(bodyForHostView(session, bodyForViewer(session, status, body)));
  const acceptEncoding = String(res?.req?.headers?.["accept-encoding"] || "").toLowerCase();
  const rawBuffer = acceptEncoding ? Buffer.from(payload, "utf8") : null;
  const encoding = preferredContentEncoding(acceptEncoding);
  if (Buffer.byteLength(payload) >= MIN_JSON_COMPRESSION_BYTES) headers = { vary: "Accept-Encoding", ...headers };
  if (rawBuffer && rawBuffer.length >= MIN_JSON_COMPRESSION_BYTES && !headers["content-encoding"]) {
    if (encoding === "br") {
      const compressed = brotliCompressSync(rawBuffer, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 }
      });
      res.writeHead(status, withSecurityHeaders({
        "content-type": "application/json; charset=utf-8",
        "content-encoding": "br",
        vary: "Accept-Encoding",
        ...headers
      }));
      // host-view: choke (this is json(): bodyForHostView above)
      res.end(compressed);
      return;
    }
    if (encoding === "gzip") {
      const compressed = gzipSync(rawBuffer, { level: 6 });
      res.writeHead(status, withSecurityHeaders({
        "content-type": "application/json; charset=utf-8",
        "content-encoding": "gzip",
        vary: "Accept-Encoding",
        ...headers
      // host-view: choke (json(): bodyForHostView above)
      }));
      res.end(compressed);
      return;
    }
  }
  // host-view: choke (json(): bodyForHostView above)
  res.writeHead(status, withSecurityHeaders({ "content-type": "application/json; charset=utf-8", ...headers }));
  res.end(payload);
}

export function serializeJsonResponse(body) {
  return JSON.stringify(body, (_key, value) => {
    // Route handlers must turn expected failures into explicit public strings.
    // If an Error object reaches this final boundary, never serialize its stack,
    // message, file paths, SQL, or attached process output to the browser.
    if (value instanceof Error) return { error: "An internal server error occurred." };
    return value;
  });
}
