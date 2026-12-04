// Reporter behaviour for the Player Portal snapshot upload: the hosted portal
// silently discards one snapshot above ~750 KiB (HTTP 200, stored 0). These tests
// drive the real reporter against a mock hosted portal that behaves that way.
// The first test imports nothing but the reporter so it runs, and fails, on a
// build that has no size guard.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicDirectoryReporter } from "../src/services/publicDirectory.js";
import { hashFor, makeProdShapedSnapshot, makeSnapshot, sizeOf } from "./fixtures/portalSnapshots.js";

const T0 = Date.parse("2026-12-04T12:00:00Z");
const MAX_BYTES = 700 * 1024;

function fixture() {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-portal-cap-"));
  const generatedDir = join(repoRoot, "runtime", "generated");
  const secretsDir = join(repoRoot, "runtime", "secrets");
  mkdirSync(join(repoRoot, "runtime", "director", "config"), { recursive: true });
  mkdirSync(generatedDir, { recursive: true });
  mkdirSync(secretsDir, { recursive: true });
  writeFileSync(join(repoRoot, ".env"), [
    'SERVER_TITLE="Test Sietch"',
    "SERVER_REGION=Europe Test",
    "SERVER_IP_MODE=public",
    "BATTLEGROUP_ID=sh-testbattlegroup-directory"
  ].join("\n"));
  writeFileSync(join(generatedDir, "image-tags.env"), "DUNE_WORLD_IMAGE_TAG=2036754-0-shipping\n");
  writeFileSync(join(generatedDir, "sietch-config.json"), JSON.stringify({ maps: { Survival_1: { active_dimensions: 2 } } }));
  writeFileSync(join(repoRoot, "runtime", "director", "config", "director_config.ini"), [
    "[Server]",
    "PlayerHardCap=60",
    "ShouldUpdatePlayerCountOnFls=true",
    "[Survival_1]",
    "PlayerHardCap=60",
    "ShouldUpdatePlayerCountOnFls=true"
  ].join("\n"));
  return {
    repoRoot,
    generatedDir,
    secretsDir,
    cleanup: () => rmSync(repoRoot, { recursive: true, force: true })
  };
}

function fakeDb() {
  return {
    async query(sql) {
      if (sql.includes("to_regclass")) return { rows: [{ exists: true }] };
      if (sql.includes("sum(coalesce(connected_players")) return { rows: [{ players: 4 }] };
      if (sql.includes("from dune.player_state")) return { rows: [{ players: 3 }] };
      if (sql.includes("ready_maps")) return { rows: [{ ready_maps: 2 }] };
      if (sql.includes("as sietches")) return { rows: [{ sietches: 9 }] };
      throw new Error(`Unexpected SQL: ${sql}`);
    }
  };
}

function response(body = {}, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

// Mock hosted portal. `portal` decides what happens to each snapshot POST; the
// default behaves like the real service: 200 with `stored` counting only the
// snapshots at or under `thresholdBytes`, and a snapshot above it is dropped.
function hostedThreshold(thresholdBytes, stored) {
  return async (body) => {
    let count = 0;
    for (const snapshot of body.snapshots) {
      if (Buffer.byteLength(JSON.stringify(snapshot)) <= thresholdBytes) {
        stored.set(snapshot.accountHash, snapshot);
        count += 1;
      }
    }
    return response({ ok: true, stored: count });
  };
}

function harness(overrides = {}) {
  const files = fixture();
  const clock = { t: T0 };
  const logs = [];
  const requests = [];
  const stored = new Map();
  const state = {
    snapshots: overrides.snapshots || [makeSnapshot()],
    portal: overrides.portal || hostedThreshold(768_000, stored),
    collect: overrides.collect || null
  };
  const fetchImpl = async (url, init = {}) => {
    const entry = { url, init, at: clock.t };
    requests.push(entry);
    if (url.endsWith("/heartbeat")) return response({ ok: true, nextHeartbeatSeconds: 60, listingClaimed: true });
    if (url.endsWith("/claim-status")) {
      return response({
        ok: true,
        claimed: true,
        playerPortalEnabled: true,
        playerPortalMapEnabled: false,
        requestedAccountHashes: state.snapshots.map((snapshot) => snapshot.accountHash)
      });
    }
    if (url.endsWith("/player-portal/snapshot")) {
      entry.body = JSON.parse(init.body);
      return state.portal(entry.body, init, entry);
    }
    return response({ ok: true, stored: true });
  };
  const reporter = createPublicDirectoryReporter({
    repoRoot: files.repoRoot,
    generatedDir: files.generatedDir,
    secretsDir: files.secretsDir
  }, {
    db: fakeDb(),
    getBattlegroupRunning: () => true,
    baseUrl: "https://directory.test/api/v1/servers",
    collectPlayerPortalMarketSnapshot: async () => null,
    collectPlayerPortalContext: async () => ({ serverInfo: {}, includeProcessedIce: false }),
    collectPlayerPortalSnapshots: async (...args) => (state.collect ? state.collect(...args) : state.snapshots),
    fetchImpl,
    setTimeoutFn: () => ({ unref() {} }),
    writeDiagnostic: (record) => logs.push(record),
    now: () => clock.t
  });
  const snapshotPosts = () => requests.filter((request) => request.url.endsWith("/player-portal/snapshot"));
  return {
    files,
    clock,
    logs,
    requests,
    stored,
    state,
    reporter,
    snapshotPosts,
    async tickAt(offsetMs) {
      clock.t = T0 + offsetMs;
      await reporter.tick();
    }
  };
}

function iso(offsetMs = 0) {
  return new Date(T0 + offsetMs).toISOString();
}

for (const threshold of [768_000, 740_000]) {
  test(`REGRESSION: an account whose snapshot is above the hosted limit is still stored (hosted limit ${threshold})`, async () => {
    const h = harness({ snapshots: [makeProdShapedSnapshot(hashFor("b")), makeSnapshot({ hash: hashFor("a") })] });
    h.state.portal = hostedThreshold(threshold, h.stored);
    try {
      assert.ok(sizeOf(h.state.snapshots[0]) > threshold, "the fixture is above what the hosted portal keeps");
      await h.tickAt(0);
      assert.equal(h.stored.has(hashFor("a")), true, "the small account is stored");
      assert.equal(h.stored.has(hashFor("b")), true, "the large account is stored, not silently dropped");
    } finally {
      h.files.cleanup();
    }
  });
}

test("a snapshot at or under the ceiling is uploaded byte for byte as collected", async () => {
  const snapshot = makeSnapshot({ hash: hashFor("a") });
  const h = harness({ snapshots: [snapshot] });
  try {
    await h.tickAt(0);
    const [post] = h.snapshotPosts();
    assert.equal(post.init.body, JSON.stringify({ observedAt: iso(0), snapshots: [snapshot] }));
    assert.deepEqual(h.logs, []);
  } finally {
    h.files.cleanup();
  }
});

test("an oversized snapshot is fitted and logged once with sizes and row counts only", async () => {
  const big = makeProdShapedSnapshot(hashFor("b"));
  const h = harness({ snapshots: [big, makeSnapshot({ hash: hashFor("a") })] });
  try {
    await h.tickAt(0);
    const [post] = h.snapshotPosts();
    const sent = post.body.snapshots.find((snapshot) => snapshot.accountHash === hashFor("b"));
    assert.ok(sizeOf(sent) <= MAX_BYTES);
    assert.equal(sent.data.storage.truncated, true);
    assert.equal(h.logs.length, 1);
    const [record] = h.logs;
    assert.deepEqual(Object.keys(record), ["at", "event", "accounts", "shedAccounts", "largestOriginalBytes", "maxBytes", "shedRows"]);
    assert.equal(record.at, iso(0));
    assert.equal(record.event, "player_portal.snapshot.fitted");
    assert.equal(record.accounts, 2);
    assert.equal(record.shedAccounts, 1);
    assert.equal(record.largestOriginalBytes, sizeOf(big));
    assert.equal(record.maxBytes, MAX_BYTES);
    assert.ok(Object.values(record.shedRows).every((value) => Number.isInteger(value) && value > 0));
    assert.ok(Object.keys(record.shedRows).length >= 1);
  } finally {
    h.files.cleanup();
  }
});

test("a lower hosted limit than the ceiling is reported as a discard, not hidden", async () => {
  const h = harness({ snapshots: [makeProdShapedSnapshot(hashFor("b"))] });
  h.state.portal = hostedThreshold(640_000, h.stored);
  try {
    await h.tickAt(0);
    assert.equal(h.stored.size, 0);
    const discarded = h.logs.filter((record) => record.event === "player_portal.upload.discarded");
    assert.equal(discarded.length, 1);
    assert.equal(discarded[0].stored, 0);
    assert.equal(discarded[0].expected, 1);
  } finally {
    h.files.cleanup();
  }
});

test("stored 0 for a snapshot is logged as a discard with the exact record and keeps the normal 60 s cadence", async () => {
  const snapshot = makeSnapshot({ hash: hashFor("a") });
  const h = harness({ snapshots: [snapshot], portal: async () => response({ ok: true, stored: 0 }) });
  try {
    await h.tickAt(0);
    const body = JSON.stringify({ observedAt: iso(0), snapshots: [snapshot] });
    assert.deepEqual(h.logs, [{
      at: iso(0),
      event: "player_portal.upload.discarded",
      batchSnapshots: 1,
      expected: 1,
      stored: 0,
      requestBytes: Buffer.byteLength(body),
      largestSnapshotBytes: sizeOf(snapshot),
      ms: 0
    }]);
    await h.tickAt(30_000);
    assert.equal(h.snapshotPosts().length, 1, "no retry storm: a discard does not shorten the 60 s cadence");
    await h.tickAt(60_000);
    assert.equal(h.snapshotPosts().length, 2);
  } finally {
    h.files.cleanup();
  }
});

for (const [label, body] of [
  ["missing", { ok: true }],
  ["boolean", { ok: true, stored: true }],
  ["string", { ok: true, stored: "0" }],
  ["null", { ok: true, stored: null }],
  ["object", { ok: true, stored: {} }],
  ["negative", { ok: true, stored: -1 }],
  ["fractional", { ok: true, stored: 0.5 }],
  ["more than sent", { ok: true, stored: 5 }]
]) {
  test(`a ${label} stored value is not treated as a discard`, async () => {
    const h = harness({ portal: async () => response(body) });
    try {
      await h.tickAt(0);
      assert.deepEqual(h.logs, []);
    } finally {
      h.files.cleanup();
    }
  });
}

test("a partial count is logged, but snapshots that were not found are not counted as expected", async () => {
  const partial = harness({
    snapshots: [makeSnapshot({ hash: hashFor("a") }), makeSnapshot({ hash: hashFor("c") })],
    portal: async () => response({ ok: true, stored: 1 })
  });
  try {
    await partial.tickAt(0);
    assert.equal(partial.logs.length, 1);
    assert.equal(partial.logs[0].expected, 2);
    assert.equal(partial.logs[0].stored, 1);
    assert.equal(partial.logs[0].batchSnapshots, 2);
  } finally {
    partial.files.cleanup();
  }
  const withNotFound = harness({
    snapshots: [makeSnapshot({ hash: hashFor("a") }), { accountHash: hashFor("d"), found: false }],
    portal: async () => response({ ok: true, stored: 1 })
  });
  try {
    await withNotFound.tickAt(0);
    assert.deepEqual(withNotFound.logs, []);
  } finally {
    withNotFound.files.cleanup();
  }
});

test("a snapshot that cannot be made to fit is withheld, logged, and does not hold back the others", async () => {
  const hopeless = makeSnapshot({ hash: hashFor("a"), vehicles: 900, vehicleBytes: 1000 });
  const h = harness({ snapshots: [hopeless, makeSnapshot({ hash: hashFor("b") })] });
  try {
    await h.tickAt(0);
    assert.equal(h.stored.has(hashFor("b")), true);
    assert.equal(h.stored.has(hashFor("a")), false);
    assert.equal(h.snapshotPosts().some((post) => post.init.body.includes(hashFor("a"))), false, "never sent");
    const tooLarge = h.logs.find((record) => record.event === "player_portal.snapshot.too_large");
    assert.deepEqual(tooLarge, {
      at: iso(0),
      event: "player_portal.snapshot.too_large",
      accounts: 2,
      withheld: 1,
      largestBytes: sizeOf(hopeless),
      maxBytes: MAX_BYTES
    });
    await h.tickAt(30_000);
    assert.equal(h.snapshotPosts().length, 1, "withholding is not a failure that retries every tick");
  } finally {
    h.files.cleanup();
  }
});

test("one failed batch does not stop the batches after it", async () => {
  const first = makeSnapshot({ hash: hashFor("a"), journeysCompleted: 1500 });
  const second = makeSnapshot({ hash: hashFor("b"), journeysCompleted: 1500 });
  assert.ok(sizeOf({ observedAt: iso(), snapshots: [first, second] }) > 900 * 1024, "the fixture needs two batches");
  let call = 0;
  const h = harness({ snapshots: [first, second] });
  h.state.portal = async (body) => {
    call += 1;
    if (call === 1) return response({ error: "boom" }, 500);
    for (const snapshot of body.snapshots) h.stored.set(snapshot.accountHash, snapshot);
    return response({ ok: true, stored: body.snapshots.length });
  };
  try {
    await h.tickAt(0);
    assert.equal(h.snapshotPosts().length, 2);
    assert.equal(h.stored.has(hashFor("b")), true);
    assert.equal(h.stored.has(hashFor("a")), false);
    assert.equal(h.logs.length, 1);
    assert.equal(h.logs[0].event, "player_portal.upload.failed");
    assert.equal(h.logs[0].phase, "snapshot");
    assert.equal(h.logs[0].kind, "http");
    assert.equal(h.logs[0].httpStatus, 500);
    assert.equal(h.reporter.publicState().state === "error", false, "the heartbeat is unaffected");
  } finally {
    h.files.cleanup();
  }
});

const FAILURES = [
  ["a rejected fetch", () => { throw new TypeError("fetch failed"); }, { kind: "network", errorClass: "TypeError", timedOut: false }],
  ["a timeout abort", () => { throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" }); }, { kind: "timeout", timedOut: true }],
  ["HTTP 413", () => response({ error: "too large" }, 413), { kind: "http", httpStatus: 413, timedOut: false }],
  ["HTTP 500", () => response({}, 500), { kind: "http", httpStatus: 500, timedOut: false }]
];
for (const [label, failure, expected] of FAILURES) {
  test(`${label} on the snapshot upload logs one failed record and the heartbeat still succeeds`, async () => {
    const h = harness({ portal: async () => failure() });
    try {
      await h.tickAt(0);
      assert.deepEqual(h.logs, [{
        at: iso(0),
        event: "player_portal.upload.failed",
        phase: "snapshot",
        ...expected,
        ms: 0,
        consecutiveFailures: 1,
        retryInSeconds: 30
      }]);
      assert.equal(h.reporter.publicState().state === "error", false);
      assert.ok(h.requests.some((request) => request.url.endsWith("/heartbeat")));
    } finally {
      h.files.cleanup();
    }
  });
}

test("a failure while collecting snapshots is logged by phase and class only", async () => {
  const h = harness();
  h.state.collect = async () => { throw new Error(`relation missing for ${hashFor("a")} Sentinel Name`); };
  try {
    await h.tickAt(0);
    assert.deepEqual(h.logs, [{
      at: iso(0),
      event: "player_portal.upload.failed",
      phase: "collect",
      kind: "other",
      errorClass: "Error",
      timedOut: false,
      ms: 0,
      consecutiveFailures: 1,
      retryInSeconds: 30
    }]);
  } finally {
    h.files.cleanup();
  }
});

test("retries back off 30 s, 60 s, 120 s, 240 s then 300 s, and a success resets them", async () => {
  const h = harness({ portal: async () => response({}, 500) });
  try {
    let at = 0;
    await h.tickAt(at);
    for (const wait of [30, 60, 120, 240, 300, 300]) {
      const posts = h.snapshotPosts().length;
      await h.tickAt(at + wait * 1000 - 1);
      assert.equal(h.snapshotPosts().length, posts, `no retry ${wait * 1000 - 1} ms after the failure`);
      at += wait * 1000;
      await h.tickAt(at);
      assert.equal(h.snapshotPosts().length, posts + 1, `retry exactly after ${wait} s`);
    }
    h.state.portal = hostedThreshold(768_000, h.stored);
    at += 300_000;
    await h.tickAt(at);
    assert.equal(h.stored.size, 1);
    h.state.portal = async () => response({}, 500);
    at += 60_000;
    const posts = h.snapshotPosts().length;
    await h.tickAt(at);
    await h.tickAt(at + 30_000);
    assert.equal(h.snapshotPosts().length, posts + 2, "after a success the first retry is 30 s again");
  } finally {
    h.files.cleanup();
  }
});

test("a changed set of requested accounts is not held back by an earlier failure's backoff", async () => {
  const h = harness({ portal: async () => response({}, 500) });
  try {
    await h.tickAt(0);
    h.state.snapshots = [makeSnapshot({ hash: hashFor("a") }), makeSnapshot({ hash: hashFor("e") })];
    await h.tickAt(1000);
    assert.equal(h.snapshotPosts().length, 2);
  } finally {
    h.files.cleanup();
  }
});

test("log lines repeat at most once per 10 minutes and count what was held back", async () => {
  const h = harness({ portal: async () => response({}, 500) });
  try {
    await h.tickAt(0);
    await h.tickAt(301_000);
    assert.equal(h.logs.length, 1, "second failure inside the interval is held back");
    await h.tickAt(602_000);
    assert.equal(h.logs.length, 2);
    assert.equal(h.logs[1].suppressed, 1);
    assert.equal(h.logs[1].at, iso(602_000));
    assert.equal(Object.hasOwn(h.logs[0], "suppressed"), false);
  } finally {
    h.files.cleanup();
  }
});

test("the interval boundary is exactly 10 minutes", async () => {
  const before = harness({ portal: async () => response({}, 500) });
  try {
    await before.tickAt(0);
    await before.tickAt(599_999);
    assert.equal(before.logs.length, 1);
  } finally {
    before.files.cleanup();
  }
  const exactly = harness({ portal: async () => response({}, 500) });
  try {
    await exactly.tickAt(0);
    await exactly.tickAt(600_000);
    assert.equal(exactly.logs.length, 2);
  } finally {
    exactly.files.cleanup();
  }
});

test("the snapshot upload gets a 30 s timeout and the other requests keep 10 s", async () => {
  const delays = [];
  const original = globalThis.setTimeout;
  const timer = mock.method(globalThis, "setTimeout", (fn, ms, ...rest) => {
    if (ms === 10000 || ms === 30000) { delays.push(ms); return { unref() {} }; }
    return original(fn, ms, ...rest);
  });
  const h = harness();
  const seen = [];
  const portal = h.state.portal;
  h.state.portal = async (...args) => { seen.push(delays.at(-1)); return portal(...args); };
  try {
    await h.tickAt(0);
    assert.deepEqual(seen, [30000]);
    assert.ok(delays.includes(10000), "heartbeat keeps the default timeout");
  } finally {
    timer.mock.restore();
    h.files.cleanup();
  }
});

test("no log line or status file contains a hash, a name, a bearer secret or error text", async () => {
  const hash = hashFor("f");
  const snapshot = makeSnapshot({ hash });
  snapshot.data.overview.characterName = "SENTINEL_CHARACTER";
  const h = harness({ snapshots: [snapshot] });
  let secret = "";
  h.state.portal = async (_body, init) => {
    secret = String(init.headers.authorization || "").replace(/^Bearer /, "");
    throw new Error(`boom SENTINEL_ERROR ${hash} ${secret} SENTINEL_CHARACTER`);
  };
  try {
    await h.tickAt(0);
    h.state.portal = async () => response({ ok: true, stored: 0, leak: "SENTINEL_BODY" });
    await h.tickAt(700_000);
    h.state.collect = async () => { throw new Error(`SENTINEL_DB ${hash} SENTINEL_CHARACTER`); };
    await h.tickAt(1_400_000);
    assert.ok(secret.length >= 32, "the fixture saw a real bearer secret");
    assert.ok(h.logs.length >= 2);
    const text = JSON.stringify(h.logs) + readFileSync(join(h.files.generatedDir, "public-directory-status.json"), "utf8");
    for (const needle of [hash, secret, "SENTINEL_CHARACTER", "SENTINEL_ERROR", "SENTINEL_BODY", "SENTINEL_DB", "boom"]) {
      assert.equal(text.includes(needle), false, `leaked ${needle.slice(0, 12)}`);
    }
  } finally {
    h.files.cleanup();
  }
});
