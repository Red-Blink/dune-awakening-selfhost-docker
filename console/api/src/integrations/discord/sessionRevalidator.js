// Live re-validation of Discord-derived console sessions.
//
// A session's tier is fixed at sign-in. Without this, removing someone's Discord role (or
// kicking them from the guild) leaves their console session working until it expires. This
// keeps each session's Discord access token in memory only (never persisted, never logged)
// and re-resolves identity + tier on a short interval:
//   - tier changed       -> session tier updated in place (a demotion takes effect at once)
//   - token rejected (401/403/404) or no tier (role removed, left the guild)
//     -> revoked on the second consecutive sweep (a one-off Discord blip must not sign people out)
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
export function createSessionRevalidator({
  auth, fetchIdentity, resolveTier, intervalMs, staleGraceMs = 5 * 60 * 1000,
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
  const handoffOutage = (reason) => reason === "unreachable" || reason === "malformed_response" || reason === "http_429" || /^http_5\d\d$/.test(String(reason));
  // One strike per denial; two in a row revoke. Returns "kept" or the revoke result.
  const strike = (entry, held, reason) => {
    held.denials = (held.denials || 0) + 1;
    return held.denials >= 2 ? revoke(entry, reason) : "kept";
  };

  async function checkOne(entry) {
    const held = tokens.get(entry.id);
    if (!held) return revoke(entry, "no_token_held");
    let identity;
    try {
      identity = await fetchIdentity(held.accessToken);
    } catch (error) {
      // 401/403 can also be an IP ban or a missing scope, so it takes two in a row like any denial.
      if (isRevoked(error)) return strike(entry, held, "token_revoked");
      return transient(entry, held, "discord_unreachable");
    }
    let resolved;
    try {
      resolved = await resolveTier(identity);
    } catch {
      return transient(entry, held, "resolver_error");
    }
    if (!resolved?.tier) {
      if (identity?.roleLookupFailed) return transient(entry, held, "role_lookup_failed"); // Discord outage, not a removed role
      if (resolved?.source === "handoff" && handoffOutage(resolved.reason)) return transient(entry, held, "handoff_unreachable");
      return strike(entry, held, resolved?.reason || "no_longer_authorized");
    }
    held.denials = 0;
    held.lastOkAt = now();
    if (resolved.tier !== entry.tier && auth.setSessionTier(entry.id, resolved.tier)) {
      audit("auth.session.tier-changed", { userId: entry.userId, from: entry.tier, to: resolved.tier });
    }
    return "ok";
  }

  function transient(entry, held, reason) {
    if (now() - held.lastOkAt > staleGraceMs) return revoke(entry, `${reason}_grace_exceeded`);
    return "kept";
  }

  function revoke(entry, reason) {
    auth.invalidateSession(entry.id);
    tokens.delete(entry.id);
    audit("auth.session.revoked", { userId: entry.userId, tier: entry.tier, reason });
    return "revoked";
  }

  // One line: the operation and the error message only. The message is cut short and
  // any Discord token held for the session is blanked out, so a secret never reaches the log.
  const failureText = (error, secret) => {
    let text = String(error?.message ?? error ?? "unknown error").slice(0, 200);
    if (secret) text = text.split(secret).join("[redacted]");
    return text;
  };
  const logFailure = (line) => { try { log(line); } catch { /* logging must never break the sweep */ } };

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
        try {
          await checkOne(entry);
        } catch (error) {
          failures += 1;
          if (!first) first = { id: String(entry.id).slice(0, 8), text: failureText(error, tokens.get(entry.id)?.accessToken) };
        }
      }
      if (first) logFailure(`[session-revalidator] re-check failed for session ${first.id}... (${failures} of ${live.length} this sweep): ${first.text}`);
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer || !enabled) return;
    const sweepAndLog = () => sweep().catch((error) => logFailure(`[session-revalidator] sweep failed: ${failureText(error)}`));
    timer = setTimer(() => { sweepAndLog(); }, intervalMs);
    timer.unref?.();
    sweepAndLog(); // sessions restored from disk hold no token: end them now, not one interval from now
  }
  function stop() { if (timer) { clearTimer(timer); timer = null; } }

  return { remember, forget, forgetAll, transfer, sweep, start, stop, _tokens: tokens };
}
