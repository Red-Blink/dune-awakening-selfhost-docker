// Limits on starting a character link.
//
// A link request whispers a code in game to whichever online character the
// caller names. A Player may start one, so the whisper is a way to pester
// another member. Three limits bound it, all held in memory (a restart clears
// them, which loosens a limit for a few minutes and no longer; the verify limit
// is the one a restart helps an attacker with, and the code's own five-minute
// life and 30-bit size bound that):
//
//   user    one Discord user starts at most USER_LIMIT links per window, whatever
//           they name (this also bounds name probing, because every request
//           counts, found or not);
//   pair    one user asks for the same character at most once per PAIR_WINDOW;
//   burst   and at most PAIR_BURST_LIMIT times per PAIR_BURST_WINDOW.
//
// Every per-character limit is keyed by requester AND character. There is no
// count of requests per character across all users: such a cap would let one
// user name a victim's character a few times and silence the victim's own link
// request, because the victim's request is indistinguishable from an attacker's
// until the code is checked. The cost is that several Discord accounts, each
// holding the Player role, can whisper one character more often than one
// account can; each account is still bounded by the three limits above.
//
// Checking a code is limited too. The code is six characters of a 32-letter
// alphabet (30 bits) and lives five minutes; an attacker who asks for a link to
// someone else's online character gets the whisper in that character's game, not
// the code, and must guess it. Each user may fail LINK_VERIFY_FAILURE_LIMIT
// checks per window; a correct code does not count. Every check is counted
// before it is made and a correct one is refunded, so checks in flight together
// cannot exceed the limit.
//
// Only the user limit is reported as such to the caller, because it depends on
// the caller alone. The pair and burst limits answer exactly like a request
// for a character that does not exist, so they reveal nothing about the target.

const MINUTE = 60 * 1000;

export const LINK_USER_LIMIT = 5;
export const LINK_USER_WINDOW_MS = 10 * MINUTE;
export const LINK_PAIR_WINDOW_MS = 30 * 1000;
export const LINK_PAIR_BURST_LIMIT = 3;
export const LINK_PAIR_BURST_WINDOW_MS = 10 * MINUTE;
export const LINK_VERIFY_FAILURE_LIMIT = 5;
export const LINK_VERIFY_WINDOW_MS = 10 * MINUTE;

// A sliding-window counter per key. Bounded: the oldest key is dropped when the
// table is full, so a flood of unique keys cannot grow it without limit.
export function createWindowThrottle({ limit, windowMs, maxKeys = 5000, now = Date.now }) {
  const hits = new Map();
  return {
    // Counts one request for `key` and says whether it is within the limit. A
    // refused request is not counted, so it does not extend its own wait.
    take(key) {
      const t = now();
      const recent = (hits.get(key) || []).filter((stamp) => t - stamp < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return { allowed: false, retryAfterMs: Math.max(1, windowMs - (t - recent[0])) };
      }
      recent.push(t);
      hits.delete(key);
      hits.set(key, recent);
      if (hits.size > maxKeys) hits.delete(hits.keys().next().value);
      return { allowed: true, retryAfterMs: 0 };
    },
    // Gives back the latest turn `key` took (a check that turned out fine).
    refund(key) {
      const recent = hits.get(key);
      if (recent && recent.length) recent.pop();
      if (recent && !recent.length) hits.delete(key);
    },
    // Whether `key` could take a turn now, without counting one.
    peek(key) {
      const t = now();
      const recent = (hits.get(key) || []).filter((stamp) => t - stamp < windowMs);
      if (recent.length >= limit) return { allowed: false, retryAfterMs: Math.max(1, windowMs - (t - recent[0])) };
      return { allowed: true, retryAfterMs: 0 };
    },
    reset() {
      hits.clear();
    }
  };
}

export function createLinkThrottles({ now = Date.now } = {}) {
  return {
    user: createWindowThrottle({ limit: LINK_USER_LIMIT, windowMs: LINK_USER_WINDOW_MS, now }),
    pair: createWindowThrottle({ limit: 1, windowMs: LINK_PAIR_WINDOW_MS, now }),
    burst: createWindowThrottle({ limit: LINK_PAIR_BURST_LIMIT, windowMs: LINK_PAIR_BURST_WINDOW_MS, now }),
    verify: createWindowThrottle({ limit: LINK_VERIFY_FAILURE_LIMIT, windowMs: LINK_VERIFY_WINDOW_MS, now }),
    reset() {
      this.verify.reset();
      this.user.reset();
      this.pair.reset();
      this.burst.reset();
    }
  };
}

export const defaultLinkThrottles = createLinkThrottles();
