import { createHash } from "node:crypto";

// Live re-validation of Discord-derived console sessions.
//
// A session's tier is fixed at sign-in. Without this, removing someone's Discord role (or
// kicking them from the guild) leaves their console session working until it expires. This
// keeps each session's Discord access token in memory only (never persisted, never logged)
// and re-resolves identity + tier on a short interval:
//   - tier changed       -> session tier updated in place (a demotion takes effect at once)
//   - no tier (role removed, left the guild) -> an owner or admin session is revoked at once;
//     a moderator or player session on the second consecutive sweep
//   - token rejected (401/403/404) -> revoked on the second check in a row, sweep or write (it can also be an
//     IP ban or a missing scope, and a one-off Discord blip must not sign people out)
//   - before any change (non-GET request), confirmForWrite() asks Discord again unless the tier
//     was confirmed in the last few seconds, and refuses the change unless Discord confirms it
//     (a refused change is not retried against Discord for a few seconds, and a sweep and a
//     write share one Discord round trip per session)
//   - a change whose re-check Discord could not answer (rate limited, 5xx, network, handoff down)
//     is let through when this session's tier was confirmed within the last `writeGraceMs` (60 s)
//     and no denial is pending: an Owner who returned from Discord seconds ago must not be refused
//     because Discord answered 429. Past that window it is refused as before. A definite "no" from
//     Discord is never softened by this. A 429's retry-after is honoured: Discord is not asked again
//     for a session until it has passed (at most `retryAfterCapMs`), by sweeps and writes alike.
//   - Discord or the handoff unreachable (network, 5xx, handoff "unreachable") -> keep the
//     session for up to `staleGraceMs`, then revoke. An outage must neither lock everyone out
//     at once nor let a removed user ride it out indefinitely.
// Sessions with no token held (e.g. persisted across a restart) cannot be re-checked, so they
// are revoked at the first sweep: fail closed. start() runs that first sweep at once, so a
// restored session does not keep its stored tier for a whole interval after boot.
// With no interval (only possible when the revalidator is constructed directly; the console
// config always supplies one) no token is kept at all. A token is dropped as soon as its session
// ends through sign-out, revoke, or Discord sign-in being disabled or forgotten; a session that
// ends any other way (for example it expires) has its token removed by the
// next sweep.
// A fault with the same reason is logged at most once in this window, so an outage
// that fails every session on every sweep leaves a few lines, not a flood.
const FAULT_LOG_INTERVAL_MS = 10 * 60 * 1000;
const LOG_TEXT_MAX = 200;
// A Discord-confirmed tier younger than this lets a write through without asking again.
const WRITE_FRESH_MS = 5 * 1000;
// How long after the last Discord confirmation a change is still let through when Discord cannot answer now.
const WRITE_GRACE_MS = 60 * 1000;
// The longest a Discord retry-after is honoured, so one odd header cannot park a session's checks.
const RETRY_AFTER_CAP_MS = 30 * 1000;
// Tiers whose loss of role ends the session at the first definite answer, not the second.
const HIGH_TIERS = new Set(["owner", "admin"]);

// The session id is also the session cookie's secret, so a log line carries a short
// hash of it: enough to tell sessions apart, useless to anyone who reads the log.
const sessionLogId = (id) => createHash("sha256").update(String(id)).digest("hex").slice(0, 8);

export function createSessionRevalidator({
  auth, fetchIdentity, resolveTier, intervalMs, staleGraceMs = 5 * 60 * 1000, writeFreshMs = WRITE_FRESH_MS, writeGraceMs = WRITE_GRACE_MS, retryAfterCapMs = RETRY_AFTER_CAP_MS,
  now = Date.now, audit = () => {}, log = (line) => console.warn(line), setTimer = setInterval, clearTimer = clearInterval
}) {
  const tokens = new Map(); // session id -> { accessToken, lastOkAt }
  const enabled = intervalMs > 0;
  let timer = null;
  let running = false;

  const remember = (sessionId, accessToken) => {
    if (!enabled) return; // nothing would ever use it, so do not keep a live Discord token in memory
    if (sessionId && accessToken) tokens.set(sessionId, { accessToken, lastOkAt: now() });
  };
  const forget = (sessionId) => { tokens.delete(sessionId); };
  const forgetAll = () => { tokens.clear(); };

  // A session re-issued under a new id keeps its token and its denial history.
  const transfer = (fromId, toId) => {
    const held = tokens.get(fromId);
    if (!held) return;
    tokens.delete(fromId);
    tokens.set(toId, held);
  };

  // oauth.js tags a Discord HTTP rejection with `upstreamStatus`; anything without it
  // (network error, timeout, malformed body) is treated as transient.
  const upstream = (error) => Number(error?.upstreamStatus);
  const isRevoked = (error) => [401, 403, 404].includes(upstream(error));
  // A handoff answer that means "the bot could not answer", not "the bot said no".
  // Anything that is not an explicit "no" from the bot: it could not answer, or the two sides
  // disagree about secrets, clocks, routes or payloads (a rotation or an old bot build), which
  // must not end sessions as if the role had been removed.
  // A secret rotation or a clock skew shows up as bad_signature / stale_handoff on every session
  // at once; ending them all on that would sign out everyone for an operator mistake. The cost is
  // that a misconfigured or hostile handoff keeps a removed user's READS going for at most
  // staleGraceMs; a change is let through only inside the 60 s write grace after Discord's last
  // confirmation and refused after it (confirmForWrite answers "unconfirmed").
  const handoffOutage = (reason) => ["unreachable", "malformed_response", "bad_signature", "stale_handoff", "invalid_tier"].includes(reason) || /^http_(401|404|429|5\d\d)$/.test(String(reason));
  // One strike per denial; two in a row revoke. Returns "kept" or the revoke result.
  const strike = (entry, held, reason) => {
    held.denials = (held.denials || 0) + 1;
    held.lastCause = "token_rejected";
    return held.denials >= 2 ? revoke(entry, reason) : "kept";
  };

  // `strict`: a definite "no tier" answer (the role resolver said no; not a token
  // rejection, not a Discord outage) revokes at once instead of on the second check.
  // Used for owner and admin sessions in the sweep, and for every tier before a write.
  // One Discord round trip per session at a time: the sweep and a write that arrive together share it.
  // Known window: a write that joins a check already in flight gets that check's answer, so a role
  // removed after that check's lookups began is only seen by the next write (one round trip later,
  // bounded by Discord's own request timeout; the next write starts a new check once this one ends).
  function checkShared(entry, options) {
    const held = tokens.get(entry.id);
    if (!held) return checkOne(entry, options);
    if (!held.inflight) held.inflight = checkOne(entry, options).finally(() => { held.inflight = null; });
    return held.inflight;
  }

  async function checkOne(entry, { strict = HIGH_TIERS.has(entry.tier) } = {}) {
    const held = tokens.get(entry.id);
    if (!held) return revoke(entry, "no_token_held");
    // Discord said "slow down": do not ask again until it said we may (sweeps and writes alike).
    if (held.retryAt && now() < held.retryAt) return transient(entry, held, "discord_rate_limited");
    let identity;
    try {
      identity = await fetchIdentity(held.accessToken);
    } catch (error) {
      // 401/403 can also be an IP ban or a missing scope, so it takes two in a row like any denial.
      if (isRevoked(error)) return strike(entry, held, "token_revoked");
      if (upstream(error) === 429) {
        holdOff(held, error.retryAfterMs);
        logFault("discord_rate_limited", error, held.accessToken);
        return transient(entry, held, "discord_rate_limited");
      }
      logFault("discord_unreachable", error, held.accessToken);
      return transient(entry, held, "discord_unreachable");
    }
    let resolved;
    try {
      resolved = await resolveTier(identity);
    } catch (error) {
      logFault("resolver_error", error, held.accessToken);
      return transient(entry, held, "resolver_error");
    }
    if (!resolved?.tier) {
      if (identity?.roleLookupFailed) {
        // The member-roles call is the one most likely to be rate limited; its retry-after arrives on the identity.
        if (identity.roleLookupRateLimited) {
          holdOff(held, identity.roleLookupRetryAfterMs);
          return transient(entry, held, "discord_rate_limited");
        }
        return transient(entry, held, "role_lookup_failed"); // Discord outage, not a removed role
      }
      if (resolved?.source === "handoff" && handoffOutage(resolved.reason)) return transient(entry, held, "handoff_unreachable");
      const reason = resolved?.reason || "no_longer_authorized";
      return strict ? revoke(entry, reason) : strike(entry, held, reason);
    }
    held.denials = 0;
    held.retryAt = 0;
    held.lastCause = null;
    held.lastOkAt = now();
    if (resolved.tier !== entry.tier && auth.setSessionTier(entry.id, resolved.tier)) {
      audit("auth.session.tier-changed", { userId: entry.userId, from: entry.tier, to: resolved.tier });
    }
    return "ok";
  }

  // Do not ask Discord again for this session until it said we may (a missing retry-after counts as writeFreshMs).
  function holdOff(held, retryAfterMs) {
    const wait = Number.isFinite(retryAfterMs) ? retryAfterMs : writeFreshMs;
    held.retryAt = now() + Math.min(Math.max(wait, 0), retryAfterCapMs);
  }

  // "transient": Discord (or the handoff) could not answer; nothing says the role is gone.
  function transient(entry, held, reason) {
    held.lastCause = reason;
    if (now() - held.lastOkAt > staleGraceMs) return revoke(entry, `${reason}_grace_exceeded`);
    return "transient";
  }

  function revoke(entry, reason) {
    auth.invalidateSession(entry.id);
    tokens.delete(entry.id);
    audit("auth.session.revoked", { userId: entry.userId, tier: entry.tier, reason });
    return "revoked";
  }

  // One line: the operation and the error message only. Any Discord token held for the
  // session is blanked out FIRST and the result is cut short afterwards, so a token that
  // straddles the cut cannot leave a recognisable fragment in the log.
  const failureText = (error, secret) => {
    let text = String(error?.message ?? error ?? "unknown error");
    if (secret) text = text.split(secret).join("[redacted]");
    return text.replace(/\s+/g, " ").slice(0, LOG_TEXT_MAX);
  };
  const logFailure = (line) => { try { log(line); } catch { /* logging must never break the sweep */ } };

  // The two failures that are treated as transient (Discord unreachable, the tier resolver
  // throwing) would otherwise leave no trace of the real fault. Logged: the reason, the
  // error code, the upstream HTTP status when there is one, and the redacted, cut-short
  // message; at most one line per reason in FAULT_LOG_INTERVAL_MS.
  const lastFaultLogAt = new Map();
  const logFault = (reason, error, secret) => {
    const at = now();
    const last = lastFaultLogAt.get(reason);
    if (last !== undefined && at - last < FAULT_LOG_INTERVAL_MS) return;
    lastFaultLogAt.set(reason, at);
    const code = String(error?.code ?? "none").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40) || "none";
    const status = upstream(error);
    const statusText = Number.isFinite(status) ? ` upstreamStatus=${status}` : "";
    logFailure(`[session-revalidator] ${reason}: code=${code}${statusText}: ${failureText(error, secret)}`);
  };

  async function sweep() {
    if (running) return;
    running = true;
    try {
      const live = auth.listSessions().filter((s) => s.userId && !s.scope);
      const liveIds = new Set(live.map((s) => s.id));
      for (const id of tokens.keys()) if (!liveIds.has(id)) tokens.delete(id); // expired/signed out
      // One bad session never stops the sweep. The first failure of a sweep is logged once
      // (with how many sessions failed), so a persistent fault is visible without a line per
      // session per tick.
      let failures = 0;
      let first = null;
      for (const entry of live) {
        // Taken before the check: revoke() deletes the stored token, and the redaction
        // below must still know it.
        const token = tokens.get(entry.id)?.accessToken;
        try {
          await checkShared(entry);
        } catch (error) {
          failures += 1;
          if (!first) first = { id: sessionLogId(entry.id), text: failureText(error, token) };
        }
      }
      if (first) logFailure(`[session-revalidator] re-check failed for session ${first.id} (${failures} of ${live.length} this sweep): ${first.text}`);
    } finally {
      running = false;
    }
  }

  // Live check before a change. A session's tier is otherwise only as fresh as the last
  // sweep, so a member whose role was just removed could still act for up to two
  // intervals. A write is allowed only when Discord confirmed the tier within the last
  // `writeFreshMs`, or confirms it now. Concurrent writes from one session share one
  // Discord request. Returns { ok: true } or { ok: false, reason: "revoked" | "unconfirmed" }:
  // "unconfirmed" (Discord unreachable, token rejected once) refuses the write but keeps
  // the session, whose fate the sweep and its grace rules still decide.
  async function confirmForWrite(entry) {
    if (!enabled) return { ok: true };
    const held = tokens.get(entry.id);
    if (!held) {
      revoke(entry, "no_token_held");
      return { ok: false, reason: "revoked" };
    }
    if (!held.denials && now() - held.lastOkAt <= writeFreshMs) return { ok: true };
    // Discord could not answer, but it confirmed this session recently and has not denied it since.
    const graceOk = () => !held.denials && now() - held.lastOkAt <= writeGraceMs;
    // A write that could not be confirmed does not trigger another Discord round trip for a few
    // seconds: a loop of writes must not turn into a loop of requests to Discord.
    if (held.unconfirmedUntil && now() < held.unconfirmedUntil) return { ok: false, reason: "unconfirmed", cause: held.lastCause || "unconfirmed" };
    const outcome = await checkShared(entry, { strict: true });
    // The session may have ended (sweep, sign-out, Discord sign-in disabled) while Discord was answering.
    const stillLive = tokens.has(entry.id) && (typeof auth.peekSessionById !== "function" || Boolean(auth.peekSessionById(entry.id)));
    if (outcome === "ok" && stillLive) return { ok: true };
    if (outcome === "revoked" || !stillLive) return { ok: false, reason: "revoked" };
    const after = tokens.get(entry.id);
    if (outcome === "transient" && after && graceOk()) return { ok: true, graced: true };
    if (after) after.unconfirmedUntil = now() + writeFreshMs;
    return { ok: false, reason: "unconfirmed", cause: after?.lastCause || "unconfirmed" };
  }

  function start() {
    if (timer || !enabled) return;
    const sweepAndLog = () => sweep().catch((error) => logFailure(`[session-revalidator] sweep failed: ${failureText(error)}`));
    timer = setTimer(() => { sweepAndLog(); }, intervalMs);
    timer.unref?.();
    sweepAndLog(); // sessions restored from disk hold no token: end them now, not one interval from now
  }
  function stop() { if (timer) { clearTimer(timer); timer = null; } }

  return { remember, forget, forgetAll, transfer, sweep, confirmForWrite, start, stop, _tokens: tokens };
}
