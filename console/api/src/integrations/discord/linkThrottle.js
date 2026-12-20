// Limits on starting a character link.
//
// A link request whispers a code in game to whichever online character the
// caller names. A Player may start one, so the whisper is a way to pester
// another member. Three limits bound it, all held in memory (a restart clears
// them, which only ever loosens a limit for a few minutes):
//
//   user    one Discord user starts at most USER_LIMIT links per window, whatever
//           they name (this also bounds name probing, because every request
//           counts, found or not);
//   pair    one user asks for the same character at most once per PAIR_WINDOW;
//   target  one character is whispered for at most TARGET_LIMIT requests per
//           window across all users.
//
// Only the user limit is reported as such to the caller, because it depends on
// the caller alone. The pair and target limits answer exactly like a request
// for a character that does not exist, so they reveal nothing about the target.

const MINUTE = 60 * 1000;

export const LINK_USER_LIMIT = 5;
export const LINK_USER_WINDOW_MS = 10 * MINUTE;
export const LINK_PAIR_WINDOW_MS = 30 * 1000;
export const LINK_TARGET_LIMIT = 5;
export const LINK_TARGET_WINDOW_MS = 10 * MINUTE;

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
    reset() {
      hits.clear();
    }
  };
}

export function createLinkThrottles({ now = Date.now } = {}) {
  return {
    user: createWindowThrottle({ limit: LINK_USER_LIMIT, windowMs: LINK_USER_WINDOW_MS, now }),
    pair: createWindowThrottle({ limit: 1, windowMs: LINK_PAIR_WINDOW_MS, now }),
    target: createWindowThrottle({ limit: LINK_TARGET_LIMIT, windowMs: LINK_TARGET_WINDOW_MS, now }),
    reset() {
      this.user.reset();
      this.pair.reset();
      this.target.reset();
    }
  };
}

export const defaultLinkThrottles = createLinkThrottles();
