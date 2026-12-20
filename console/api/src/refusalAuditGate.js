// Throttle for audit rows that an unauthenticated caller can trigger (limiter blocks, a
// write with no session). audit() is a synchronous mkdir + append, so a row per refusal
// would be an unbounded stream of writes for anyone who can reach the port (#1792).
//
// Two limits, both per window:
//   - one row per key (action, reason, address, identity, bucket): repeats are counted and
//     the next row for that key carries `suppressed`;
//   - an overall cap on rows per window across all keys, because the key space is
//     attacker-controlled (a client with many IPv6 addresses gets a new key per address).
// Whatever either limit holds back is tallied by label and handed out by drain(), which the
// server writes as one summary row per window, so held-back refusals are counted, not lost.
export function createRefusalAuditGate({ windowMs = 60 * 1000, maxRowsPerWindow = 60, maxKeys = 2000, now = () => Date.now() } = {}) {
  const keys = new Map(); // key -> { at, suppressed }
  let windowStart = now();
  let written = 0;
  let tally = new Map(); // label -> held-back count since the last drain

  const hold = (label) => tally.set(label, (tally.get(label) || 0) + 1);

  function prune(t) {
    for (const [key, entry] of keys) if (t - entry.at >= windowMs) keys.delete(key);
    // Still over the bound (a flood inside one window): drop the oldest, which are the first inserted.
    for (const key of keys.keys()) { if (keys.size <= maxKeys) break; keys.delete(key); }
  }

  // Returns { write, suppressed }: write the row (carrying `suppressed` when it is above zero), or hold it back.
  function check(key, label = "refusal") {
    const t = now();
    if (t - windowStart >= windowMs) { windowStart = t; written = 0; }
    const entry = keys.get(key);
    if (entry && t - entry.at < windowMs) {
      entry.suppressed += 1;
      hold(label);
      return { write: false, suppressed: 0 };
    }
    if (written >= maxRowsPerWindow) {
      if (entry) entry.suppressed += 1;
      hold(label);
      return { write: false, suppressed: 0 };
    }
    written += 1;
    const suppressed = entry?.suppressed || 0;
    keys.delete(key); // re-insert at the end, so the oldest-first prune stays right
    keys.set(key, { at: t, suppressed: 0 });
    if (keys.size > maxKeys) prune(t);
    return { write: true, suppressed };
  }

  // What was held back since the last call, by label; resets the tally.
  function drain() {
    let total = 0;
    const byLabel = {};
    for (const [label, count] of tally) { byLabel[label] = count; total += count; }
    tally = new Map();
    return { total, byLabel };
  }

  return { check, drain, size: () => keys.size };
}
