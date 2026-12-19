import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AppearanceBusyError,
  AppearanceError,
  MAX_BASE_CACHE_MS,
  appearanceCacheMs,
  createAppearanceGate,
  createBaseAppearanceReader,
  isDatabaseUnavailable,
  isSafeName,
  isStatementTimeout,
  parseEntityId
} from "../src/appearance.js";
import { assertClean, walkForViolations } from "../test-support/appearanceWalker.js";

// Unit tests for the pieces added by the independent review of the leaves:
// the busy/away classification, the concurrency gate, the cache setting, the
// id parser's strictness and the UUID branch of the safe-name rule.

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("an id with whitespace around it is malformed, not a second spelling of the same id", () => {
  for (const padded of [" 5", "5 ", "5\n", "\t5", "\n5\n"]) {
    assert.throws(() => parseEntityId(padded, "player id"), (error) => error instanceof AppearanceError && error.statusCode === 400, JSON.stringify(padded));
  }
  assert.equal(parseEntityId("5", "player id"), "5");
});

test("busy or away database errors are recognised from the message or the SQLSTATE; broken queries are not", () => {
  for (const message of [
    "timeout exceeded when trying to connect",
    "Connection terminated unexpectedly",
    "terminating connection due to administrator command",
    "the database system is starting up",
    "the database system is shutting down",
    "the database system is in recovery mode",
    "sorry, too many clients already",
    "connect ECONNREFUSED 127.0.0.1:15432",
    "read ECONNRESET",
    "connect ETIMEDOUT 10.0.0.5:5432",
    "connect EHOSTUNREACH 10.0.0.5:5432",
    "getaddrinfo ENOTFOUND dune-postgres",
    "Database restore is in progress. Try again after it finishes."
  ]) {
    assert.equal(isDatabaseUnavailable(new Error(message)), true, message);
  }
  for (const code of ["57P01", "57P02", "57P03", "08006", "08001", "53300"]) {
    assert.equal(isDatabaseUnavailable(Object.assign(new Error("generic"), { code })), true, code);
  }
  for (const message of ["relation \"dune.items\" does not exist", "invalid input syntax for type bigint", "permission denied for table actors", "cannot execute UPDATE in a read-only transaction"]) {
    assert.equal(isDatabaseUnavailable(new Error(message)), false, message);
  }
  assert.equal(isDatabaseUnavailable(Object.assign(new Error("duplicate key"), { code: "23505" })), false);
  assert.equal(isDatabaseUnavailable(null), false);
  // A statement timeout has its own answer (503 with a shorter retry); it is not "away".
  assert.equal(isStatementTimeout(new Error("canceling statement due to statement timeout")), true);
  assert.equal(isDatabaseUnavailable(new Error("canceling statement due to statement timeout")), false);
});

test("the gate runs at most `active` answers at once, queues a few, and turns the rest away with a retry-after", async () => {
  const gate = createAppearanceGate({ active: 2, queued: 1 });
  let running = 0;
  let peak = 0;
  const releases = [];
  const job = (label) => gate(async () => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => releases.push(resolve));
    running -= 1;
    return label;
  });
  const first = job("a");
  const second = job("b");
  const third = job("c"); // waits for a slot
  await tick();
  assert.equal(running, 2, "only `active` run at once");
  assert.equal(releases.length, 2);

  await assert.rejects(job("d"), (error) => error instanceof AppearanceBusyError && error instanceof AppearanceError && error.statusCode === 503 && error.retryAfter === 2);

  releases.shift()(); // a finishes, its slot passes to c
  assert.equal(await first, "a");
  await tick();
  assert.equal(running, 2, "the slot went to the waiter");
  while (releases.length) { releases.shift()(); await tick(); }
  assert.deepEqual([await second, await third], ["b", "c"]);
  assert.equal(peak, 2, "never more than `active` at once");

  // Everything released: the gate takes two new answers at once again.
  const again = [job("e"), job("f")];
  await tick();
  assert.equal(releases.length, 2);
  while (releases.length) { releases.shift()(); await tick(); }
  assert.deepEqual(await Promise.all(again), ["e", "f"]);
});

test("a failing answer gives its slot back", async () => {
  const gate = createAppearanceGate({ active: 1, queued: 1 });
  await assert.rejects(gate(async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await gate(async () => "fine"), "fine");
});

test("the cache setting: unset, empty or garbage is the default; 0 turns it off; very large is held to five minutes", () => {
  for (const value of [undefined, null, "", "abc", "-5", "NaN", "Infinity"]) {
    assert.equal(appearanceCacheMs(value), 30000, String(value));
  }
  assert.equal(appearanceCacheMs("0"), 0);
  assert.equal(appearanceCacheMs(0), 0);
  assert.equal(appearanceCacheMs("1500"), 1500);
  assert.equal(appearanceCacheMs("99999999999"), MAX_BASE_CACHE_MS);
  assert.equal(MAX_BASE_CACHE_MS, 300000);
});

test("the safe-name rule's UUID branch, length limit and token limit each stand alone", () => {
  // No 8-digit run and nothing but name characters, so only the UUID rule can refuse it.
  const uuid = "a1b2c3d4-e5f6-a7b8-c9d0-e1f2a3b4c5d6";
  assert.equal(isSafeName(uuid), false);
  assert.equal(walkForViolations({ v: uuid }).length, 1, "the walker flags it too");
  assert.equal(isSafeName("G".repeat(128)), true);
  assert.equal(isSafeName("G".repeat(129)), false);
  assert.equal(isSafeName("one two three four"), true);
  assert.equal(isSafeName("one two three four five"), false);
  assert.equal(isSafeName("one  two"), false, "a double space");
  assert.equal(isSafeName("trailing "), false);
});

// ------------------------------------------------------------ the documentation

const reference = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "docs", "console", "API-REFERENCE.md"), "utf8");
const section = reference.slice(reference.indexOf("### Appearance (read-only"), reference.indexOf("### Research and the Water Discipline tab"));

test("the documented route rows carry the scope the code enforces", () => {
  for (const [route, scope] of [
    ["`GET /api/players/{playerId}/appearance`", "players:read"],
    ["`GET /api/vehicles/{vehicleId}/appearance`", "vehicles:read"],
    ["`GET /api/bases/{baseId}/appearance`", "bases:read"]
  ]) {
    const row = section.split("\n").find((line) => line.startsWith("|") && line.includes(route));
    assert.ok(row, `${route} has no row in the Appearance table`);
    assert.ok(row.includes(`\`${scope}\``), `${route} is not documented with ${scope}`);
  }
  // every link to the section resolves to its heading
  const anchors = [...reference.matchAll(/\(#(appearance-[a-z-]+)\)/g)].map((match) => match[1]);
  assert.ok(anchors.length >= 3);
  for (const anchor of new Set(anchors)) assert.equal(anchor, "appearance-read-only-routes-for-players-vehicles-and-bases");
});

test("the documented example bodies are valid JSON and pass the same id walker as the real answers", () => {
  const blocks = [...section.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => JSON.parse(match[1]));
  assert.ok(blocks.length >= 5, "one example per route, an unsupported section and an error");
  for (const [index, body] of blocks.entries()) assertClean(assert, body, `documented example ${index + 1}`);
});

test("the documentation names the operator settings, the caps, the busy answer and the upgrade effect", () => {
  for (const text of ["ADMIN_APPEARANCE_BASE_CACHE_MS", "ADMIN_APPEARANCE_STATEMENT_TIMEOUT_MS", "retry-after: 2", "At most 200 entries", "at most 100 entries", "Unknown Building", "**Upgrade note.**", "`HEAD` and `OPTIONS` are not supported"]) {
    assert.ok(section.includes(text), `the Appearance section does not mention: ${text}`);
  }
});

test("a queued request that waits too long is turned away, and its place is freed", async () => {
  const gate = createAppearanceGate({ active: 1, queued: 2, waitMs: 20 });
  let release;
  const holder = gate(() => new Promise((resolve) => { release = resolve; }));
  await tick();
  await assert.rejects(gate(async () => "never"), (error) => error instanceof AppearanceBusyError && error.statusCode === 503 && error.retryAfter === 2);
  // The abandoned waiter left the queue: a later request still gets the slot once it is free.
  const later = gate(async () => "later");
  release("done");
  assert.equal(await holder, "done");
  assert.equal(await later, "later");
});

test("the base reader takes a gate slot only for a read it has to make", async () => {
  let runs = 0;
  const db = { async query(sql) { return /to_regclass/.test(sql) ? { rows: [{ exists: false }] } : { rows: [] }; } };
  const reader = createBaseAppearanceReader({ ttlMs: 60000, run: (fn) => { runs += 1; return fn(); } });
  const first = await reader(db, "10");
  assert.equal(runs, 1, "the first read went through the gate");
  assert.equal(await reader(db, "10"), first);
  assert.equal(runs, 1, "the cached answer did not take a slot");
  assert.throws(() => reader(db, "nope"), AppearanceError);
  assert.equal(runs, 1, "a malformed id did not take a slot");
  const uncached = createBaseAppearanceReader({ ttlMs: 0, run: (fn) => { runs += 1; return fn(); } });
  await uncached(db, "10");
  await uncached(db, "10");
  assert.equal(runs, 3, "with the cache off every read takes a slot");
});
