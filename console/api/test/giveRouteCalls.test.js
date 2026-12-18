import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GIVE_ROUTE_DEPRECATION_DATE, OLD_GIVE_ROUTES, createGiveRouteCounter, createOldRouteWarner, deprecationHeaders, oldGiveRouteKey } from "../src/giveRouteCalls.js";
import { actionForRoute } from "../src/actions.js";
import { DEFAULT_POLICIES, evaluate } from "../src/policy.js";

// The old give, fill, add and delete routes answer with a deprecation notice and are counted, so an operator can see when nothing
// calls them any more. The count holds numbers and two timestamps per route: no body, player, item or address.

const scratch = () => mkdtempSync(join(tmpdir(), "give-calls-"));
const KEY = "POST /api/bases/:baseId/containers/:containerId/give-item";
const warnings = () => { const lines = []; return { lines, warn: (line) => lines.push(String(line)) }; };
const counter = (file, extra = {}) => createGiveRouteCounter({ file, flushMs: 0, ...warnings(), ...extra });

test("the old routes are the sixteen the unified route replaces (nine gives, seven deletes), recognised by method and path", () => {
  assert.deepEqual(OLD_GIVE_ROUTES.map((route) => route.key), [
    "POST /api/bases/:baseId/containers/:containerId/give-item",
    "POST /api/bases/:baseId/containers/:containerId/give-items",
    "POST /api/bases/:baseId/containers/:containerId/fill-item",
    "POST /api/bases/:baseId/containers/:containerId/items",
    "POST /api/storage/:storageId/give-item",
    "POST /api/storage/:storageId/fill-item",
    "POST /api/players/:playerId/give-item",
    "POST /api/players/:playerId/give-item-id",
    "POST /api/players/:playerId/give-items",
    "DELETE /api/bases/:baseId/containers/:containerId/items/:itemId",
    "DELETE /api/bases/:baseId/containers/:containerId/items",
    "DELETE /api/bases/:baseId/containers/:containerId/all-items",
    "DELETE /api/vehicles/:vehicleId/storage/items/:itemId",
    "DELETE /api/vehicles/:vehicleId/storage/items",
    "DELETE /api/vehicles/:vehicleId/storage/all-items",
    "DELETE /api/players/:playerId/inventory/:itemId"
  ]);
  assert.equal(oldGiveRouteKey("POST", "/api/players/71001/give-item"), "POST /api/players/:playerId/give-item");
  assert.equal(oldGiveRouteKey("POST", "/api/players/71001/give-item-id"), "POST /api/players/:playerId/give-item-id");
  assert.equal(oldGiveRouteKey("POST", "/api/players/71001/give-items"), "POST /api/players/:playerId/give-items");
  assert.equal(oldGiveRouteKey("GET", "/api/players/71001/give-items"), null);
  assert.equal(oldGiveRouteKey("POST", "/api/players/71001/give-items/extra"), null);
  assert.equal(oldGiveRouteKey("POST", "/api/players/71001/repair-items"), null);
  assert.equal(oldGiveRouteKey("POST", "/api/bases/12/containers/345/give-item"), KEY);
  assert.equal(oldGiveRouteKey("POST", "/api/storage/9/fill-item"), "POST /api/storage/:storageId/fill-item");
  assert.equal(oldGiveRouteKey("POST", "/api/bases/12/containers/345/items"), "POST /api/bases/:baseId/containers/:containerId/items");
  assert.equal(oldGiveRouteKey("DELETE", "/api/bases/12/containers/345/items"), "DELETE /api/bases/:baseId/containers/:containerId/items");
  assert.equal(oldGiveRouteKey("DELETE", "/api/bases/12/containers/345/items/7"), "DELETE /api/bases/:baseId/containers/:containerId/items/:itemId");
  assert.equal(oldGiveRouteKey("DELETE", "/api/bases/12/containers/345/all-items"), "DELETE /api/bases/:baseId/containers/:containerId/all-items");
  assert.equal(oldGiveRouteKey("DELETE", "/api/vehicles/9500/storage/items/7"), "DELETE /api/vehicles/:vehicleId/storage/items/:itemId");
  assert.equal(oldGiveRouteKey("DELETE", "/api/vehicles/9500/storage/items"), "DELETE /api/vehicles/:vehicleId/storage/items");
  assert.equal(oldGiveRouteKey("DELETE", "/api/vehicles/9500/storage/all-items"), "DELETE /api/vehicles/:vehicleId/storage/all-items");
  assert.equal(oldGiveRouteKey("DELETE", "/api/players/71001/inventory/5"), "DELETE /api/players/:playerId/inventory/:itemId");
  for (const [method, path] of [
    ["GET", "/api/bases/12/containers/345/items"],
    ["POST", "/api/bases/12/containers/345/all-items"],
    ["GET", "/api/vehicles/9500/storage/items"],
    ["PATCH", "/api/players/71001/inventory/5"],
    ["GET", "/api/players/71001/inventory/5"],
    ["DELETE", "/api/players/71001/inventory"],
    ["DELETE", "/api/players/71001/inventory/5/extra"],
    ["DELETE", "/api/storage/9/remove-items"],
    ["POST", "/api/give"],
    ["GET", "/api/give/route-calls"],
    ["POST", "/api/bases/12/containers/345/items/7"]
  ]) assert.equal(oldGiveRouteKey(method, path), null, `${method} ${path}`);
});

test("the notice is RFC 9745: a Deprecation date, a successor link, and no Sunset until there is a date", () => {
  assert.equal(typeof GIVE_ROUTE_DEPRECATION_DATE, "string");
  assert.ok(Number.isFinite(Date.parse(GIVE_ROUTE_DEPRECATION_DATE)), "the one date constant parses");
  const headers = deprecationHeaders();
  assert.match(headers.Deprecation, /^@\d+$/);
  assert.equal(headers.Deprecation, `@${Math.floor(Date.parse(GIVE_ROUTE_DEPRECATION_DATE) / 1000)}`);
  assert.equal(headers.Link, '</api/give>; rel="successor-version"');
  assert.deepEqual(Object.keys(headers).sort(), ["Deprecation", "Link"]);
  assert.equal(Object.keys(headers).some((name) => name.toLowerCase() === "sunset"), false);
});

test("a call is counted in memory and shows first and last call times and nothing else", () => {
  const dir = scratch();
  try {
    let tick = 0;
    const c = counter(join(dir, "calls.json"), { now: () => new Date(Date.UTC(2026, 11, 15, 8, 0, tick++)) });
    c.record(KEY);
    c.record(KEY);
    const snap = c.snapshot();
    assert.equal(snap.routes[KEY].calls, 2);
    assert.equal(snap.routes[KEY].firstCallAt, "2026-12-15T08:00:00.000Z");
    assert.equal(snap.routes[KEY].lastCallAt, "2026-12-15T08:00:01.000Z");
    assert.deepEqual(Object.keys(snap.routes[KEY]).sort(), ["calls", "firstCallAt", "lastCallAt"]);
    assert.equal(snap.routes["POST /api/storage/:storageId/give-item"].calls, 0, "every old route is listed, uncalled ones with zero");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a key that is not an old route is not counted, so the table cannot grow", () => {
  const dir = scratch();
  try {
    const c = counter(join(dir, "calls.json"));
    c.record("POST /api/anything/else");
    c.record(undefined);
    assert.equal(Object.keys(c.snapshot().routes).length, OLD_GIVE_ROUTES.length);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("counts are written in one batch, atomically, and survive a restart", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    const c = counter(file);
    for (let i = 0; i < 5; i += 1) c.record(KEY);
    assert.equal(readdirSync(dir).length, 0, "recording alone writes nothing");
    assert.equal(c.flush(), true);
    assert.deepEqual(readdirSync(dir), ["calls.json"], "no temp file is left behind");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).routes[KEY].calls, 5);
    const again = counter(file);
    again.record(KEY);
    assert.equal(again.snapshot().routes[KEY].calls, 6, "the count carries on from the file");
    assert.equal(counter(file).flush(), true, "nothing to write is not a failure");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a corrupt file is moved aside, a warning says so, and counting starts again from zero", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    writeFileSync(file, "{ this is not json");
    const { lines, warn } = warnings();
    const c = createGiveRouteCounter({ file, flushMs: 0, warn });
    assert.equal(c.snapshot().routes[KEY].calls, 0);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /moved aside/);
    const moved = readdirSync(dir).filter((name) => name.startsWith("calls.json.corrupt-"));
    assert.equal(moved.length, 1);
    assert.equal(readFileSync(join(dir, moved[0]), "utf8"), "{ this is not json", "the bad file is kept, not deleted");
    c.record(KEY);
    assert.equal(c.flush(), true);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).routes[KEY].calls, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a file with the wrong shape counts as corrupt, and negative or fractional counts are not trusted", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    writeFileSync(file, JSON.stringify({ routes: [] }));
    assert.equal(counter(file).snapshot().routes[KEY].calls, 0);
    assert.equal(readdirSync(dir).filter((name) => name.includes(".corrupt-")).length, 1);
    writeFileSync(file, JSON.stringify({ version: 1, routes: { [KEY]: { calls: -4, firstCallAt: "x", lastCallAt: "y" } } }));
    assert.equal(counter(file).snapshot().routes[KEY].calls, 0);
    writeFileSync(file, JSON.stringify({ version: 1, routes: { [KEY]: { calls: 1.5, firstCallAt: null, lastCallAt: null } } }));
    assert.equal(counter(file).snapshot().routes[KEY].calls, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a file that cannot be written is a warning and the counts stay in memory, never an error for a call", () => {
  const dir = scratch();
  try {
    const blocked = join(dir, "calls.json");
    const { lines, warn } = warnings();
    const c = createGiveRouteCounter({ file: blocked, flushMs: 0, warn });
    // A directory where the file must go, made after the counter has started (a directory found at start is moved aside as
    // corrupt): from here on the rename cannot succeed.
    mkdirSync(blocked);
    assert.doesNotThrow(() => c.record(KEY));
    assert.equal(c.flush(), false, "a failed write reports false and does not throw");
    assert.equal(c.flush(), false);
    assert.equal(lines.filter((line) => /could not be written/.test(line)).length, 1, "one warning per run of failures, not one per flush");
    const snap = c.snapshot();
    assert.equal(snap.routes[KEY].calls, 1, "the count is still there");
    assert.equal(snap.persisted, false);
    assert.match(snap.lastWriteError, /./);
    rmSync(blocked, { recursive: true });
    assert.equal(c.flush(), true, "once the folder works the held count is written");
    assert.equal(c.snapshot().persisted, true);
    assert.equal(c.snapshot().lastWriteError, null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a folder that does not exist yet is created by the first write", () => {
  const dir = scratch();
  try {
    const file = join(dir, "later", "calls.json");
    const c = counter(file);
    c.record(KEY);
    assert.equal(c.flush(), true);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).routes[KEY].calls, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a throwing logger and a throwing writer never make record() or flush() throw", () => {
  const c = createGiveRouteCounter({ file: "unused", flushMs: 0, warn: () => { throw new Error("warn broke"); }, writeJsonSync: () => { throw new Error("disk gone"); } });
  assert.doesNotThrow(() => c.record(KEY));
  assert.equal(c.flush(), false);
  assert.equal(c.snapshot().routes[KEY].calls, 1);
});

test("with a flush interval, the first call schedules one write and further calls share it", async () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    const c = createGiveRouteCounter({ file, flushMs: 20, warn: () => {} });
    c.record(KEY); c.record(KEY); c.record(KEY);
    for (let waited = 0; waited < 5000 && !existsSync(file); waited += 25) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(JSON.parse(readFileSync(file, "utf8")).routes[KEY].calls, 3);
    c.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the deprecation date is a real date: not the placeholder epoch, UTC midnight, from the release series that carries it", () => {
  assert.match(GIVE_ROUTE_DEPRECATION_DATE, /^\d{4}-\d{2}-\d{2}T00:00:00Z$/, "a UTC date at midnight");
  const at = Date.parse(GIVE_ROUTE_DEPRECATION_DATE);
  assert.ok(at >= Date.parse("2026-12-18T00:00:00Z"), "not the placeholder: no earlier than the day this change was prepared");
  assert.ok(at <= Date.parse("2027-12-31T00:00:00Z"), "and not a far-future guess");
  assert.equal(new Date(at).toISOString().slice(0, 10), GIVE_ROUTE_DEPRECATION_DATE.slice(0, 10), "a date that exists");
});

test("a count file that could not be read at the start is not reported as persisted with zero counts", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    writeFileSync(file, JSON.stringify({ version: 1, routes: { [KEY]: { calls: 7, firstCallAt: "2026-01-01T00:00:00.000Z", lastCallAt: "2026-01-02T00:00:00.000Z" } } }));
    const c = createGiveRouteCounter({ file, flushMs: 0, warn: () => {}, readText: () => { throw Object.assign(new Error("disk"), { code: "EIO" }); } });
    const answer = c.snapshot();
    assert.equal(answer.persisted, false, "the count in the file is not known, so the answer is not 'persisted'");
    assert.equal(answer.lastWriteError, "read_failed");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).routes[KEY].calls, 7, "and the file was left alone");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a write that failed is tried again by the timer, without another call", async () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    let failures = 1;
    const c = createGiveRouteCounter({ file, flushMs: 20, warn: () => {}, writeJsonSync: (path, value, mode) => {
      if (failures-- > 0) throw Object.assign(new Error("full"), { code: "ENOSPC" });
      writeFileSync(path, JSON.stringify(value), { mode });
    } });
    c.record(KEY);
    for (let waited = 0; waited < 5000 && !existsSync(file); waited += 25) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(existsSync(file), "the count was written by the second try, with no second call");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).routes[KEY].calls, 1);
    assert.equal(c.snapshot().persisted, true);
    c.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a counter file that names a route this release does not know keeps the ones it knows and drops the rest on the next write", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    writeFileSync(file, JSON.stringify({ version: 1, routes: { [KEY]: { calls: 4, firstCallAt: "2026-12-15T08:00:00.000Z", lastCallAt: "2026-12-16T08:00:00.000Z" }, "POST /api/not/a/route": { calls: 9, firstCallAt: null, lastCallAt: null } } }));
    const c = counter(file);
    assert.equal(c.snapshot().routes[KEY].calls, 4);
    assert.equal(c.snapshot().routes["POST /api/not/a/route"], undefined);
    c.record(KEY);
    c.flush();
    const written = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(written.routes[KEY].calls, 5);
    assert.equal(Object.keys(written.routes).length, OLD_GIVE_ROUTES.length);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The status route shows when an operator gave or deleted items, so it is not for every tier that may read the server's state.
test("the status route needs logs:read: owner, admin and moderator hold it by default, player and observer do not", () => {
  const action = actionForRoute("/api/give/route-calls", "GET");
  assert.equal(action, "logs:read");
  for (const tier of ["owner", "admin", "moderator"]) assert.equal(evaluate({ tier }, action, DEFAULT_POLICIES), true, tier);
  for (const tier of ["player", "observer"]) {
    assert.equal(evaluate({ tier }, action, DEFAULT_POLICIES), false, tier);
    assert.equal(evaluate({ tier }, "server:read", DEFAULT_POLICIES), true, `${tier} still reads the server state, which is why server:read is not the action`);
  }
});

test("the write error the status route shows is a kind (the error code), never a message or a path", () => {
  const secret = "/srv/dune/runtime/generated/give-route-calls.json";
  const { lines, warn } = warnings();
  const boom = Object.assign(new Error(`EACCES: permission denied, open '${secret}'`), { code: "EACCES", path: secret });
  const c = createGiveRouteCounter({ file: secret, flushMs: 0, warn, writeJsonSync: () => { throw boom; } });
  c.record(KEY);
  assert.equal(c.flush(), false);
  assert.equal(c.snapshot().lastWriteError, "EACCES");
  assert.doesNotMatch(JSON.stringify(c.snapshot()), /srv|dune|runtime|give-route-calls/);
  assert.doesNotMatch(lines.join("\n"), /srv|runtime|give-route-calls/, "the log line names the kind, not the path");
  const plain = createGiveRouteCounter({ file: secret, flushMs: 0, warn: () => {}, writeJsonSync: () => { throw new Error(`failed at ${secret}`); } });
  plain.record(KEY);
  plain.flush();
  assert.equal(plain.snapshot().lastWriteError, "write_failed", "an error without a code is a generic kind");
});

test("a counter file over the size cap is moved aside with one warning, and counting starts from zero", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    writeFileSync(file, JSON.stringify({ version: 1, routes: { [KEY]: { calls: 99, firstCallAt: null, lastCallAt: null } }, pad: "x".repeat(1024 * 1024) }));
    const { lines, warn } = warnings();
    const c = createGiveRouteCounter({ file, flushMs: 0, warn });
    assert.equal(c.snapshot().routes[KEY].calls, 0, "a valid file over the cap is not read, whatever it says");
    assert.equal(lines.length, 1);
    assert.match(lines[0], /too large/);
    assert.equal(readdirSync(dir).filter((name) => name.startsWith("calls.json.corrupt-")).length, 1);
    assert.equal(existsSync(file), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a read error is not a corrupt file: it is retried once, and a valid file is never moved aside for it", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    const good = JSON.stringify({ version: 1, routes: { [KEY]: { calls: 7, firstCallAt: "2026-12-15T08:00:00.000Z", lastCallAt: "2026-12-16T08:00:00.000Z" } } });
    writeFileSync(file, good);
    // One transient failure: the retry reads it.
    let failures = 1;
    const reads = () => { if (failures-- > 0) throw Object.assign(new Error("busy"), { code: "EBUSY" }); return readFileSync(file, "utf8"); };
    const once = createGiveRouteCounter({ file, flushMs: 0, warn: () => {}, readText: reads });
    assert.equal(once.snapshot().routes[KEY].calls, 7);
    // A read that keeps failing: the file stays where it is and untouched, counting goes on in memory, and a write waits for the file.
    const { lines, warn } = warnings();
    let broken = true;
    const stuck = createGiveRouteCounter({ file, flushMs: 0, warn, readText: () => { if (broken) throw Object.assign(new Error("io"), { code: "EIO" }); return readFileSync(file, "utf8"); } });
    assert.equal(readdirSync(dir).filter((name) => name.includes(".corrupt-")).length, 0, "not moved aside");
    assert.equal(readFileSync(file, "utf8"), good, "not rewritten");
    assert.equal(lines.length, 1);
    assert.equal(lines[0].includes(dir), false, "no path in the log line");
    stuck.record(KEY);
    assert.equal(stuck.flush(), false, "the held file is not overwritten with a partial count");
    assert.equal(readFileSync(file, "utf8"), good);
    assert.equal(stuck.snapshot().lastWriteError, "read_failed");
    // Once the file can be read, the held count is added to what was there.
    broken = false;
    assert.equal(stuck.flush(), true);
    const merged = JSON.parse(readFileSync(file, "utf8")).routes[KEY];
    assert.equal(merged.calls, 8);
    assert.equal(merged.firstCallAt, "2026-12-15T08:00:00.000Z", "the older first call is kept");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the once-per-route warning never throws, even when the logger does", () => {
  const seen = [];
  const warn = createOldRouteWarner((line) => { seen.push(line); throw new Error("logger broke"); });
  assert.doesNotThrow(() => warn(KEY));
  assert.doesNotThrow(() => warn(KEY));
  assert.equal(seen.length, 1, "one line per route per run, even though the first attempt threw");
  const other = createOldRouteWarner((line) => seen.push(line));
  other("DELETE /api/x");
  assert.match(seen[1], /Deprecated route called: DELETE \/api\/x \(use POST \/api\/give instead\)\./);
});

// A file that is gone by the time the held counts are to be merged has nothing to merge: the write goes ahead and succeeds.
test("a counter file that is gone when the held counts are merged has nothing to merge, and the write succeeds", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    writeFileSync(file, JSON.stringify({ version: 1, routes: { [KEY]: { calls: 7, firstCallAt: null, lastCallAt: null } } }));
    let broken = true;
    const { lines, warn } = warnings();
    const c = createGiveRouteCounter({ file, flushMs: 0, warn, readText: (path) => { if (broken) throw Object.assign(new Error("io"), { code: "EIO" }); return readFileSync(path, "utf8"); } });
    assert.equal(lines.length, 1);
    c.record(KEY);
    rmSync(file);
    broken = false;
    assert.equal(c.flush(), true, "ENOENT is not a read failure: there is nothing to merge");
    assert.equal(c.snapshot().lastWriteError, null);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).routes[KEY].calls, 1);
    c.record(KEY);
    assert.equal(c.flush(), true, "and it stays settled");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a directory where the counter file should be is moved aside as unusable, with one warning, and counting works", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    mkdirSync(file);
    const { lines, warn } = warnings();
    const c = createGiveRouteCounter({ file, flushMs: 0, warn });
    assert.equal(lines.length, 1);
    assert.match(lines[0], /not a file|moved aside/);
    assert.equal(readdirSync(dir).filter((name) => name.startsWith("calls.json.corrupt-")).length, 1);
    c.record(KEY);
    assert.equal(c.flush(), true);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).routes[KEY].calls, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("held counts meet the same size cap as the first read: a file that has grown past 1 MiB is moved aside, not merged", () => {
  const dir = scratch();
  try {
    const file = join(dir, "calls.json");
    writeFileSync(file, JSON.stringify({ version: 1, routes: { [KEY]: { calls: 7, firstCallAt: null, lastCallAt: null } } }));
    let broken = true;
    const c = createGiveRouteCounter({ file, flushMs: 0, warn: () => {}, readText: (path) => { if (broken) throw Object.assign(new Error("io"), { code: "EIO" }); return readFileSync(path, "utf8"); } });
    c.record(KEY);
    writeFileSync(file, JSON.stringify({ version: 1, routes: { [KEY]: { calls: 99, firstCallAt: null, lastCallAt: null } }, pad: "x".repeat(1024 * 1024) }));
    broken = false;
    assert.equal(c.flush(), true);
    assert.equal(readdirSync(dir).filter((name) => name.startsWith("calls.json.corrupt-")).length, 1, "the oversized file is moved aside");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).routes[KEY].calls, 1, "and only the held count is written (the oversized file's 99 is not merged)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
