// Throttle for refusal audit rows (limiter blocks, a write with no session, a refused write).
// audit() is a synchronous mkdir + append, so a row per refusal would be an unbounded stream of
// writes for anyone who can reach the port (#1792).
//
// Two classes of row, each with its own budget, so that one cannot starve the other (#1821):
//   - anonymous rows (no session, no known browser): an attacker with many source addresses
//     can make as many of these as they like. Capped overall per window, and per address (an
//     IPv6 /64 counts as one address, since a client holds a whole /64);
//   - identified rows (a session principal, or a known browser's own bucket, both of which need
//     a valid cookie): capped overall per window and per principal, so that one signed-in
//     account cannot use the whole identified budget either.
// On top of that, one row per key (action, reason, address, identity, bucket) per window:
// repeats are counted and the next row for that key carries `suppressed`.
// Whatever a limit holds back is tallied by label and class and handed out by drain(), which the
// server writes as one summary row per window, so held-back refusals are counted, not lost.

// An address as the unit for the per-address limit: IPv4-mapped IPv6 is the IPv4 address, and
// any other IPv6 address is reduced to its /64.
export function addressGroup(address) {
  const text = String(address || "").trim().toLowerCase();
  if (!text) return "";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (mapped) return mapped[1];
  if (!text.includes(":")) return text;
  const [head, tail = null] = text.split("::");
  const front = head ? head.split(":") : [];
  const back = tail === null ? [] : (tail ? tail.split(":") : []);
  const groups = tail === null ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, 4).map((g) => (g || "0").replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export function createRefusalAuditGate({
  windowMs = 60 * 1000, maxRowsPerWindow = 60, maxAnonymousRowsPerAddress = 5,
  maxIdentifiedRowsPerWindow = 60, maxRowsPerPrincipal = 10,
  maxKeys = 2000, now = () => Date.now()
} = {}) {
  const keys = new Map(); // key -> { at, suppressed }
  let windowStart = now();
  let writtenAnonymous = 0;
  let writtenIdentified = 0;
  let perAddress = new Map(); // address group -> rows written this window (anonymous)
  let perPrincipal = new Map(); // principal -> rows written this window (identified)
  let tally = new Map(); // label -> held-back count since the last drain
  let heldAnonymous = 0;
  let heldIdentified = 0;

  const hold = (label, identified) => {
    tally.set(label, (tally.get(label) || 0) + 1);
    if (identified) heldIdentified += 1; else heldAnonymous += 1;
  };

  function prune(t) {
    for (const [key, entry] of keys) if (t - entry.at >= windowMs) keys.delete(key);
    // Still over the bound (a flood inside one window): drop the oldest, which are the first inserted.
    for (const key of keys.keys()) { if (keys.size <= maxKeys) break; keys.delete(key); }
  }

  // Returns { write, suppressed }: write the row (carrying `suppressed` when it is above zero), or hold it back.
  // `principal` is set only for a row whose identity was proven by a valid cookie.
  function check(key, label = "refusal", { principal = "", address = "" } = {}) {
    const t = now();
    if (t - windowStart >= windowMs) { windowStart = t; writtenAnonymous = 0; writtenIdentified = 0; perAddress = new Map(); perPrincipal = new Map(); }
    const identified = Boolean(principal);
    const group = identified ? "" : addressGroup(address);
    const entry = keys.get(key);
    if (entry && t - entry.at < windowMs) {
      entry.suppressed += 1;
      hold(label, identified);
      return { write: false, suppressed: 0 };
    }
    const overBudget = identified
      ? writtenIdentified >= maxIdentifiedRowsPerWindow || (perPrincipal.get(principal) || 0) >= maxRowsPerPrincipal
      : writtenAnonymous >= maxRowsPerWindow || (group && (perAddress.get(group) || 0) >= maxAnonymousRowsPerAddress);
    if (overBudget) {
      if (entry) entry.suppressed += 1;
      hold(label, identified);
      return { write: false, suppressed: 0 };
    }
    if (identified) { writtenIdentified += 1; perPrincipal.set(principal, (perPrincipal.get(principal) || 0) + 1); }
    else { writtenAnonymous += 1; if (group) perAddress.set(group, (perAddress.get(group) || 0) + 1); }
    const suppressed = entry?.suppressed || 0;
    keys.delete(key); // re-insert at the end, so the oldest-first prune stays right
    keys.set(key, { at: t, suppressed: 0 });
    if (keys.size > maxKeys) prune(t);
    return { write: true, suppressed };
  }

  // What was held back since the last call, by label and by class; resets the tally.
  function drain() {
    let total = 0;
    const byLabel = {};
    for (const [label, count] of tally) { byLabel[label] = count; total += count; }
    const result = { total, byLabel, identified: heldIdentified, anonymous: heldAnonymous };
    tally = new Map();
    heldAnonymous = 0;
    heldIdentified = 0;
    return result;
  }

  return { check, drain, size: () => keys.size };
}
