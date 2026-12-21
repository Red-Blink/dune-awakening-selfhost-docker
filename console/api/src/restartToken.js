import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// The one-time token that asks for one Console restart (#1786). Disabling Discord
// sign in ends the Discord session that made the change, so the follow-up restart
// request cannot always carry a session: the route that proved who is asking hands
// back a random token instead. Only its hash is kept, in memory. It is valid once,
// for ttlMs, can do nothing but ask for that restart, and a new one replaces the old
// one (rotation). It remembers whom it was issued to, so the audit row of the restart
// can name the principal (never the token).
export const CONSOLE_RESTART_TOKEN_TTL_MS = 15 * 60 * 1000;

export function createRestartTokens({ ttlMs = CONSOLE_RESTART_TOKEN_TTL_MS, now = Date.now } = {}) {
  let hash = null;
  let expiresAt = 0;
  let issuedTo = null;
  const clear = () => { hash = null; expiresAt = 0; issuedTo = null; };
  return {
    // Replaces whatever token was outstanding. Returns the new token.
    issue(principal) {
      const token = randomBytes(32).toString("hex");
      hash = createHash("sha256").update(token).digest();
      expiresAt = now() + ttlMs;
      issuedTo = { tier: principal?.tier || "owner", userId: principal?.userId || "local-owner" };
      return token;
    },
    // A change that is pending but whose actor may not ask for the restart: nobody
    // holds a token, and an earlier one no longer works either.
    revoke: clear,
    // Who the token was issued to when `value` is the live token, otherwise null.
    // Does not spend it: a caller that could not start the restart leaves it valid.
    peek(value) {
      if (!hash || now() > expiresAt) return null;
      const given = createHash("sha256").update(String(value || "")).digest();
      if (!timingSafeEqual(given, hash)) return null;
      return issuedTo || { tier: "unknown" };
    },
    // Spends the token. Returns who it was issued to when valid, otherwise null.
    consume(value) {
      const who = this.peek(value);
      if (who) clear();
      return who;
    },
    outstanding() { return Boolean(hash) && now() <= expiresAt; },
  };
}
