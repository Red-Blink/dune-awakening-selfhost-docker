import net from "node:net";

// Bounds in-memory rate-limit maps so a flood of unique keys (rotating IPs,
// random identifiers) cannot grow the Map without limit and exhaust memory.
// Evicts the oldest tracked key (Map iteration order == insertion order),
// never the shared global counter key.
function evictOldestIfFull(map, maxEntries, protectedKey) {
  if (map.size < maxEntries) return;
  for (const key of map.keys()) {
    if (key === protectedKey) continue;
    map.delete(key);
    return;
  }
}

function trackedEntryLimit(value) {
  const limit = Math.floor(Number(value));
  return Number.isFinite(limit) && limit >= 2 ? limit : 5000;
}

// Resolves the address used to key the login rate limiter.
// prerequisite 3). Deliberately generic, not Cloudflare-specific -- an
// earlier RFC draft's CF-Connecting-IP mechanism was rejected because most
// operators of this project don't run Cloudflare Tunnel/Access at all (see
// docs/rfc-console-auth.md). Default behavior (trustedProxyIps empty) is
// byte-identical to before this existed: the raw socket address, so an
// operator who never sets CONSOLE_TRUSTED_PROXY_IPS sees no change.
//
// X-Forwarded-For is trusted ONLY when the immediate TCP peer is in the
// operator-declared trustedProxyIps list -- an untrusted peer can put
// anything in that header, so honoring it unconditionally would let a
// remote attacker forge their rate-limit key and dodge the limiter entirely
// (or frame another client for their own failures). The RIGHTMOST entry --
// the one the trusted proxy itself appended -- is taken as the real client;
// the client-controlled leftmost entry is never trusted. This handles a single
// trusted-proxy hop only; a chain of more than one trusted proxy is out of
// scope (see docs/rfc-console-auth.md's "generic proxy-aware fix... deferred").
export function resolveClientIp(req, trustedProxyIps = []) {
  const socketIp = normalizeIp(req.socket?.remoteAddress);
  // #599: trustedProxyIps is normalized through the exact same function as
  // socketIp/forwarded below, not just trimmed -- otherwise the comparison
  // silently no-ops the moment either side's textual form differs from the
  // other's, even though both name the same address. This was a real,
  // confirmed gap: with a dual-stack bind (ADMIN_BIND_HOST=::), Node reports
  // an IPv4 peer as `::ffff:10.0.0.1`; an operator who copied that exact
  // string from logs into CONSOLE_TRUSTED_PROXY_IPS never matched a `10.0.0.1`
  // socket address once THAT side was stripped, and separately, IPv6 textual
  // variants (`0:0:0:0:0:0:0:1` vs `::1`, mixed case) never matched at all.
  const normalizedTrustedProxyIps = trustedProxyIps.map(normalizeIp).filter(Boolean);
  if (!normalizedTrustedProxyIps.length || !socketIp || !normalizedTrustedProxyIps.includes(socketIp)) {
    return socketIp || "unknown";
  }
  const header = req.headers?.["x-forwarded-for"];
  if (!header) return socketIp;
  // Take the RIGHTMOST entry -- the one the immediate trusted proxy appended
  // (nginx's proxy_add_x_forwarded_for and equivalents append the real peer to
  // whatever the client sent, so the LEFTMOST entry is fully client-controlled
  // and must never be trusted). Single-trusted-proxy topology only; chains of
  // multiple trusted proxies remain out of scope (see the header note above).
  const parts = String(header).split(",");
  const forwarded = normalizeIp(parts[parts.length - 1].trim());
  return forwarded || socketIp;
}

// Canonicalizes an address for comparison, used identically on both the
// socket/forwarded-header side and the operator's configured
// CONSOLE_TRUSTED_PROXY_IPS entries (see resolveClientIp above) so the two
// can never drift into comparing textually-different-but-equal addresses.
// The IPv4-mapped-IPv6 prefix is stripped BEFORE any IPv6 canonicalization --
// canonicalizing first would rewrite the embedded dotted-decimal suffix into
// hex groups (::ffff:10.0.0.1 -> ::ffff:a00:1), which no operator would ever
// type and would then fail to match a plain "10.0.0.1" entry, the opposite of
// what this function exists to fix.
export function normalizeIp(ip) {
  if (!ip) return "";
  // #578 review finding: net.isIP() (and everything below that depends on
  // it) returns 0 for a bracketed literal like "[::1]" -- a common form an
  // operator copies from nginx/URL configs -- so it fell through unchanged
  // and never matched the unbracketed socket-address form ("::1"). Strip
  // brackets before anything else; they carry no information net.isIP()
  // itself needs.
  const unbracketed = String(ip).trim().replace(/^\[(.+)\]$/, "$1");
  const stripped = unbracketed.replace(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i, "$1");
  if (net.isIP(stripped) !== 6) return stripped;
  // WHATWG URL parsing canonicalizes an IPv6 literal (compresses zero runs,
  // lowercases hex) as a side effect of accepting it as a bracketed host --
  // no separate IPv6-canonicalization dependency needed for this.
  try {
    return new URL(`http://[${stripped}]/`).hostname.slice(1, -1);
  } catch {
    return stripped.toLowerCase();
  }
}

export function createLoginRateLimiter(options = {}) {
  const {
    maxAttempts = 8,
    globalMaxAttempts = 32,
    windowMs = 15 * 60 * 1000,
    blockMs = 15 * 60 * 1000,
    maxTrackedKeys = 5000,
    now = () => Date.now()
  } = options;
  const attempts = new Map();
  const globalKey = "__global__";
  const entryLimit = trackedEntryLimit(maxTrackedKeys);

  function check(key) {
    const timestamp = now();
    const blocked = [activeAttempt(key, timestamp), activeAttempt(globalKey, timestamp)]
      .filter((current) => current?.blockedUntil && current.blockedUntil > timestamp)
      .map((current) => Math.ceil((current.blockedUntil - timestamp) / 1000));
    if (blocked.length) return { allowed: false, retryAfterSeconds: Math.max(...blocked) };
    return { allowed: true, retryAfterSeconds: 0 };
  }

  function recordFailure(key) {
    const timestamp = now();
    increment(key, maxAttempts, timestamp);
    // An infinite global cap means "per-key limits only": skip the shared
    // bucket entirely so it is never created or tripped.
    if (globalMaxAttempts !== Infinity) increment(globalKey, globalMaxAttempts, timestamp);
    return check(key);
  }

  function recordSuccess(key) {
    attempts.delete(key);
    // A completing success also relieves one unit of the shared distributed-
    // brute-force bucket. Without this, every metered-but-legitimate step (the
    // 2FA two-step first POST, an OAuth denial) increments __global__ and
    // nothing ever decrements it, so normal traffic ratchets the shared bucket
    // monotonically into a console-wide 15-minute lockout of ALL sign-in. Only
    // relieved while __global__ is not already in its block window -- once
    // tripped, the block serves its full penalty.
    const timestamp = now();
    const global = attempts.get(globalKey);
    if (global && !(global.blockedUntil && global.blockedUntil > timestamp)) {
      if (global.count <= 1) attempts.delete(globalKey);
      else attempts.set(globalKey, { ...global, count: global.count - 1, blockedUntil: 0 });
    }
  }

  function activeAttempt(key, timestamp) {
    const current = attempts.get(key);
    if (!current) return null;
    if (current.blockedUntil && current.blockedUntil > timestamp) return current;
    if (current.firstAttemptAt + windowMs <= timestamp) {
      attempts.delete(key);
      return null;
    }
    return current;
  }

  function increment(key, limit, timestamp) {
    const current = activeAttempt(key, timestamp);
    const next = !current || current.firstAttemptAt + windowMs <= timestamp
      ? { count: 1, firstAttemptAt: timestamp, blockedUntil: 0 }
      : { ...current, count: current.count + 1 };
    if (next.count >= limit) next.blockedUntil = timestamp + blockMs;
    if (!attempts.has(key)) evictOldestIfFull(attempts, entryLimit, globalKey);
    attempts.set(key, next);
  }

  // Reserve verification capacity before awaiting the password hash. A busy
  // global bucket slows new clients down but never locks every address out.
  const verifying = new Set();
  let nextSlot = 0;
  function reserve(key) {
    const timestamp = now();
    const client = activeAttempt(key, timestamp);
    if (client?.blockedUntil > timestamp) return check(key);
    const busy = activeAttempt(globalKey, timestamp)?.blockedUntil > timestamp;
    if (verifying.has(key) || verifying.size >= 8 || (busy && timestamp < nextSlot)) {
      return { allowed: false, retryAfterSeconds: 1 };
    }
    if (busy) nextSlot = timestamp + 1000;
    verifying.add(key);
    return { allowed: true, release: () => verifying.delete(key) };
  }
  return { check, reserve, recordFailure, recordSuccess };
}

export function createMutationRateLimiter(options = {}) {
  const {
    maxRequests = 20,
    globalMaxRequests = 200,
    windowMs = 60 * 1000,
    maxTrackedKeys = 5000,
    now = () => Date.now()
  } = options;
  const requests = new Map();
  const globalKey = "__global_mutations__";
  const entryLimit = trackedEntryLimit(maxTrackedKeys);

  function check(key) {
    const timestamp = now();
    const current = activeRequest(key, timestamp);
    const global = activeRequest(globalKey, timestamp);
    const retryAfterSeconds = Math.ceil(windowMs / 1000);
    if (current && current.count >= maxRequests) {
      return { allowed: false, retryAfterSeconds: retryAfter(current, timestamp, retryAfterSeconds) };
    }
    if (global && global.count >= globalMaxRequests) {
      return { allowed: false, retryAfterSeconds: retryAfter(global, timestamp, retryAfterSeconds) };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  function record(key) {
    const timestamp = now();
    increment(key, timestamp);
    increment(globalKey, timestamp);
    return check(key);
  }

  function activeRequest(key, timestamp) {
    const current = requests.get(key);
    if (!current) return null;
    if (current.firstRequestAt + windowMs <= timestamp) {
      requests.delete(key);
      return null;
    }
    return current;
  }

  function increment(key, timestamp) {
    const current = activeRequest(key, timestamp);
    const next = current
      ? { ...current, count: current.count + 1 }
      : { count: 1, firstRequestAt: timestamp };
    if (!current) evictOldestIfFull(requests, entryLimit, globalKey);
    requests.set(key, next);
  }

  function retryAfter(current, timestamp, fallback) {
    return Math.max(1, Math.ceil((current.firstRequestAt + windowMs - timestamp) / 1000) || fallback);
  }

  return { check, record };
}

// Per-key API limiter. Unlike the two limiters above, the cap is not fixed at
// construction -- each API key carries its own rateLimitPerMinute, so the
// limit is passed per check() call. Applied to every key-authenticated
// request, reads included: an unbounded polling loop is the likelier accident
// than a burst of writes.
export function createApiKeyRateLimiter(options = {}) {
  const {
    // Callers should pass this explicitly, derived from the per-key maximum --
    // see GLOBAL_RATE_LIMIT_PER_MINUTE in apiKeys.js. This default only applies
    // to standalone construction and is set above that maximum for the same
    // reason: a single key must not be able to exhaust the shared ceiling.
    globalMaxRequests = 20000,
    // Used when a caller passes a non-numeric limit. `count >= undefined` is
    // false, so without this a malformed limit would read as "unlimited" --
    // failing open on the one control that bounds an automated caller.
    fallbackMaxRequests = 60,
    windowMs = 60 * 1000,
    maxTrackedKeys = 5000,
    now = () => Date.now()
  } = options;
  const requests = new Map();
  const globalKey = "__global_api_keys__";
  const entryLimit = trackedEntryLimit(maxTrackedKeys);

  function resolveLimit(maxRequests) {
    const limit = Math.floor(Number(maxRequests));
    return Number.isFinite(limit) && limit > 0 ? limit : fallbackMaxRequests;
  }

  function check(key, maxRequests) {
    const timestamp = now();
    const limit = resolveLimit(maxRequests);
    const retryAfterSeconds = Math.ceil(windowMs / 1000);
    const current = activeRequest(key, timestamp);
    // `ceiling` says which bucket refused, for the rate-limited audit row.
    if (current && current.count >= limit) {
      return { allowed: false, ceiling: "key", retryAfterSeconds: retryAfter(current, timestamp, retryAfterSeconds) };
    }
    const global = activeRequest(globalKey, timestamp);
    if (global && global.count >= globalMaxRequests) {
      return { allowed: false, ceiling: "global", retryAfterSeconds: retryAfter(global, timestamp, retryAfterSeconds) };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  // Checks BEFORE incrementing, so a key configured for N requests gets N, not
  // N-1. Incrementing first and then testing `count >= maxRequests` counted the
  // in-flight request against its own limit, which made rateLimitPerMinute: 1
  // -- the documented minimum -- allow zero requests and 429 forever.
  //
  // A refused request also does not increment: being over the limit should not
  // extend the window or consume the shared global budget.
  function record(key, maxRequests) {
    const verdict = check(key, maxRequests);
    if (!verdict.allowed) return verdict;
    const timestamp = now();
    increment(key, timestamp);
    increment(globalKey, timestamp);
    return verdict;
  }

  function activeRequest(key, timestamp) {
    const current = requests.get(key);
    if (!current) return null;
    if (current.firstRequestAt + windowMs <= timestamp) {
      requests.delete(key);
      return null;
    }
    return current;
  }

  function increment(key, timestamp) {
    const current = activeRequest(key, timestamp);
    if (!current) evictOldestIfFull(requests, entryLimit, globalKey);
    requests.set(key, current ? { ...current, count: current.count + 1 } : { count: 1, firstRequestAt: timestamp });
  }

  function retryAfter(current, timestamp, fallback) {
    return Math.max(1, Math.ceil((current.firstRequestAt + windowMs - timestamp) / 1000) || fallback);
  }

  return { check, record };
}
