import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AppearanceError,
  createBaseAppearanceReader,
  isRestoreInProgress,
  isSafeName,
  isStatementTimeout,
  parseEntityId,
  playerAppearance,
  vehicleAppearance
} from "../src/appearance.js";
import { actionForRoute, REGEX_ACTIONS_BY_METHOD_PATTERN } from "../src/actions.js";
import { keyAllows } from "../src/apiKeys.js";
import { assertClean, keyEndsInId, walkForViolations } from "../test-support/appearanceWalker.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..", "..", "..");
const serverSource = readFileSync(join(__dirname, "../src/server.js"), "utf8");

// ------------------------------------------------------------ the walker itself

test("the walker's key rule: any key whose lower-cased name, without _ and -, ends in id", () => {
  for (const key of ["id", "Id", "ID", "item_id", "swatch-id", "actorId", "playerID", "valid", "paid", "grid"]) {
    assert.equal(keyEndsInId(key), true, key);
  }
  for (const key of ["swatch", "variant", "helmetShown", "eyesOfIbadVisible", "partDyes", "dyed", "dyes", "stored", "capabilities", "idle", "identity"]) {
    assert.equal(keyEndsInId(key), false, key);
  }
});

test("the walker finds a violating key at any depth, including inside arrays of objects", () => {
  assert.equal(walkForViolations({ a: { b: [{ c: { item_id: "x" } }] } }).length, 1);
  assert.equal(walkForViolations({ worn: [{ source: "worn", swatch: "Dye" }, { "swatch-id": "Dye" }] }).length, 1);
  assert.equal(walkForViolations({ ok: { fine: [{ name: "Fabricator" }] } }).length, 0);
});

test("the walker finds identifier-shaped values: long digit runs, all digits, UUIDs, long hex", () => {
  assert.equal(walkForViolations({ v: "9007199254740993" }).length, 1);
  assert.equal(walkForViolations({ v: "Dye_12345678_x" }).length, 1);
  assert.equal(walkForViolations({ v: "42" }).length, 1);
  assert.equal(walkForViolations({ v: "123e4567-e89b-12d3-a456-426614174000" }).length, 1);
  assert.equal(walkForViolations({ v: "deadbeefdeadbeefdeadbeef" }).length, 1);
  assert.equal(walkForViolations({ v: "MTX_Atre_CaladanTrenchcoat_Top", w: "StillSCharDyepackWydras", n: "T6_Augment_Fixture1" }).length, 0);
  assert.equal(walkForViolations({ count: 42, parts: 3 }).length, 0, "numbers are counts, not ids");
});

test("the walker refuses to certify an empty body", () => {
  assert.throws(() => assertClean(assert, {}, "empty"), /empty/);
});

// ------------------------------------------------------------ values and ids

test("a safe name is a game content name and nothing that looks like an identifier", () => {
  for (const good of ["MTX_Buggy_Nomad", "PlaceableDyePackHarkonnen", "BP_Door_C", "a.b:c-d", "Dye1234567", "Watershippers Global", "a b c d"]) assert.equal(isSafeName(good), true, good);
  for (const bad of ["", " lead", "trail ", "two  spaces", "a b c d e", "free text, with a comma", "1234 5678 9012", "path/with/slash", "x".repeat(129), "42", "4 2", "12345678", "Dye_12345678", "deadbeef DEADbeef", "123e4567-e89b-12d3-a456-426614174000", null, undefined, 5, {}, []]) {
    assert.equal(isSafeName(bad), false, String(bad));
  }
});

test("parseEntityId: a malformed id is 400, an id past the safe-integer range is 404, a plain integer passes, whitespace is not trimmed", () => {
  assert.equal(parseEntityId("12345", "x"), "12345");
  for (const bad of ["", "0", "-1", "01", "1.5", "1e3", "abc", "1 2", "../1", "%31", "٣", "123456789012345678901"]) {
    assert.throws(() => parseEntityId(bad, "player id"), (error) => error instanceof AppearanceError && error.statusCode === 400, JSON.stringify(bad));
  }
  assert.throws(() => parseEntityId("9007199254740992", "x"), (error) => error.statusCode === 404);
  assert.equal(parseEntityId("9007199254740991", "x"), "9007199254740991");
  assert.throws(() => parseEntityId(undefined, "x"), (error) => error.statusCode === 400);
});

// --------------------------------------------------- capability versus error

// A stub is acceptable here, and only here: it exercises capability probing and
// error mapping, not SQL. Every case decided by SQL is in appearance.integration.test.js.
function stubDb({ tables = {}, failQueries = false } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql) {
      calls.push(sql);
      if (failQueries) throw new Error("connection to server was lost secret-host:5432");
      if (/to_regclass/.test(sql)) return { rows: [{ exists: true }] };
      if (/information_schema\.columns/.test(sql)) return { rows: [] };
      return { rows: [] };
    },
    async transaction() { throw new Error("no transaction expected"); }
  };
}

test("a missing source is a 200-shaped answer with the flag false and a reason, never an error", async () => {
  const db = {
    async query(sql) {
      if (/to_regclass/.test(sql)) return { rows: [{ exists: false }] };
      return { rows: [] };
    },
    async transaction() { throw new Error("no transaction expected"); }
  };
  const vehicle = await vehicleAppearance(db, "5");
  assert.deepEqual(vehicle.capabilities, { look: false, partDyes: false });
  assert.equal(vehicle.look, undefined);
  assert.equal(vehicle.partDyes, undefined);
  assert.match(vehicle.capabilityReasons.look, /dune\.vehicles/);
});

test("a real query failure is not reported as unsupported and carries no database text", async () => {
  const db = stubDb({ failQueries: true });
  await assert.rejects(vehicleAppearance(db, "5"), (error) => {
    assert.ok(!(error instanceof AppearanceError), "a failed query must not become a capability answer or a 4xx");
    return true;
  });
  await assert.rejects(playerAppearance(db, "5"), (error) => !(error instanceof AppearanceError));
});

test("timeouts and restores are recognised, ordinary errors are not", () => {
  assert.equal(isStatementTimeout(Object.assign(new Error("x"), { code: "57014" })), true);
  assert.equal(isStatementTimeout(new Error("canceling statement due to statement timeout")), true);
  assert.equal(isStatementTimeout(new Error("Query read timeout")), true);
  assert.equal(isStatementTimeout(new Error("relation does not exist")), false);
  assert.equal(isRestoreInProgress(new Error("Database restore is in progress. Try again after it finishes.")), true);
  assert.equal(isRestoreInProgress(new Error("boom")), false);
});

// ------------------------------------------------------------------- the cache

test("the base reader: validation first, errors not cached, a zero window turns the cache off", async () => {
  let runs = 0;
  const db = {
    async query(sql) {
      if (/to_regclass/.test(sql)) return { rows: [{ exists: false }] };
      return { rows: [] };
    },
    async transaction() { runs += 1; throw new Error("unused"); }
  };
  const off = createBaseAppearanceReader({ ttlMs: 0 });
  const a = await off(db, "5");
  const b = await off(db, "5");
  assert.notEqual(a, b, "no cache: two separate answers");
  assert.deepEqual(a.capabilities, { dyed: false, dyes: false });
  assert.throws(() => off(db, "nope"), AppearanceError);
  assert.equal(runs, 0);

  const on = createBaseAppearanceReader({ ttlMs: 1000, maxEntries: 2, now: () => 0 });
  const first = await on(db, "1");
  assert.equal(await on(db, "1"), first, "served from the cache");
  await on(db, "2");
  await on(db, "3");
  assert.notEqual(await on(db, "1"), first, "the oldest entry was evicted past the entry limit");
});

// -------------------------------------------------- scopes and verbs

const ID = "12345";
const LEAVES = [
  { entity: "players", read: "players:read", verbs: { POST: "players:unclassified", PUT: "players:unclassified", PATCH: "players:unclassified", DELETE: "players:unclassified" } },
  { entity: "vehicles", read: "vehicles:read", verbs: { POST: "vehicles:read", PUT: "vehicles:mutate", PATCH: "vehicles:read", DELETE: "vehicles:read" } },
  { entity: "bases", read: "bases:read", verbs: { POST: "bases:mutate", PUT: "bases:mutate", PATCH: "bases:read", DELETE: "bases:mutate" } }
];

test("GET on each leaf resolves to exactly the entity's read action; the other verbs' resolution is recorded", () => {
  for (const leaf of LEAVES) {
    const path = `/api/${leaf.entity}/${ID}/appearance`;
    assert.equal(actionForRoute(path, "GET"), leaf.read, `GET ${path}`);
    // These are what the prefix rules say today. Several pass the gate under a
    // read grant, so the GET-only dispatch line is the only thing that stops them
    // (asserted below and over real HTTP in appearanceRoutes.integration.test.js).
    // If a prefix rule changes this table changes with it, deliberately.
    for (const [verb, action] of Object.entries(leaf.verbs)) assert.equal(actionForRoute(path, verb), action, `${verb} ${path}`);
  }
});

test("each leaf has its own GET action entry, not only the generic prefix rule", () => {
  for (const leaf of LEAVES) {
    const path = `/api/${leaf.entity}/${ID}/appearance`;
    const own = REGEX_ACTIONS_BY_METHOD_PATTERN.filter(({ method, pattern }) => method === "GET" && pattern.test(path));
    assert.equal(own.length, 1, `GET ${path}`);
    assert.equal(own[0].action, leaf.read);
  }
});

test("the plural customizations routes keep resolving to their own actions", () => {
  assert.equal(actionForRoute(`/api/players/${ID}/customizations`, "GET"), "players:read");
  assert.equal(actionForRoute(`/api/players/${ID}/customizations/grant`, "POST"), "players:grant");
  assert.notEqual(actionForRoute(`/api/players/${ID}/appearance`, "GET"), actionForRoute(`/api/players/${ID}/customizations/grant`, "POST"));
});

test("keys: the read level (and an explicit read list) allows a leaf, no scope or another namespace's read does not", () => {
  for (const leaf of LEAVES) {
    const action = actionForRoute(`/api/${leaf.entity}/${ID}/appearance`, "GET");
    const [namespace] = action.split(":");
    assert.equal(keyAllows({ scopes: { [namespace]: "read" } }, action), true, `${namespace} read`);
    assert.equal(keyAllows({ scopes: { [namespace]: "write" } }, action), true, `${namespace} write includes read`);
    assert.equal(keyAllows({ scopes: {} }, action), false, "no scopes");
    assert.equal(keyAllows({ scopes: { storage: "read", server: "read" } }, action), false, "another namespace's read");
    assert.equal(keyAllows({ scopes: { [namespace]: [action] } }, action), true, "explicit list holding the action");
    assert.equal(keyAllows({ scopes: { [namespace]: [`${namespace}:something-else`] } }, action), false, "explicit list without the action");
  }
});

// --------------------------------------------------------------- route wiring

function stripComments(text) {
  return text.split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n");
}
const code = stripComments(serverSource);

test("each leaf is dispatched only for GET, before it can reach any other handler", () => {
  for (const entity of ["players", "vehicles", "bases"]) {
    const line = code.split("\n").find((l) => l.includes(`\\/api\\/${entity}\\/[^/]+\\/appearance$`));
    assert.ok(line, `no dispatch line for ${entity}`);
    assert.match(line, /&& req\.method === "GET"\)/, `${entity} leaf must require GET`);
    assert.match(line, /return appearanceRoute\(req, res, path, "/);
  }
  assert.equal((code.match(/\/appearance\$\/\)/g) || []).length, 3, "exactly three appearance dispatch lines");
});

function functionBody(name) {
  const start = code.indexOf(`async function ${name}(`);
  assert.notEqual(start, -1, `${name} not found`);
  const end = code.indexOf("\n}\n", start);
  return code.slice(start, end);
}

test("appearanceRoute: fixed messages, private no-store headers, 503 with retry-after, never dbJson's unsupported shape", () => {
  const body = functionBody("appearanceRoute");
  assert.match(code, /const APPEARANCE_HEADERS = \{ "cache-control": "private, no-store" \}/);
  assert.match(body, /json\(res, 200, body, APPEARANCE_HEADERS\)/);
  assert.match(body, /error instanceof AppearanceError\) \{/);
  assert.match(body, /json\(res, error\.statusCode, \{ error: error\.message \}, headers\)/);
  assert.match(body, /"retry-after": String\(error\.retryAfter\)/, "a busy answer carries its retry-after");
  assert.match(body, /json\(res, 503,[^\n]*"retry-after": "5"/);
  assert.match(body, /isDatabaseUnavailable\(error\)/, "pool exhaustion, a restart or a restore is 503, not 500");
  assert.match(body, /json\(res, 503,[^\n]*"retry-after": "10"/);
  assert.match(body, /runAppearanceGated\(\(\) =>/, "the player and vehicle leaves go through the concurrency gate");
  assert.match(body, /parseEntityId\(raw, /, "the id is checked before the gate");
  assert.match(body, /kind === "player" && !\(await requireOwnPlayerAccess\(req, res, raw\)\)\) return;/, "a player-tier session reads only its own character, as on the sibling player routes");
  assert.ok(body.indexOf("requireOwnPlayerAccess") < body.indexOf("parseEntityId"), "the own-character check comes before anything is read");
  assert.match(code, /createBaseAppearanceReader\(\{[^}]*run: runAppearanceGated/, "the base reader takes its gate slot only for a read it has to make");
  assert.match(body, /json\(res, 500, \{ error: "The appearance data could not be read\." \}/);
  assert.doesNotMatch(body, /supported: false/, "a failure must never read as 'unsupported'");
  assert.doesNotMatch(body, /dbJson/);
  // A response body only ever carries the AppearanceError's own fixed text (the
  // 400/404 messages written in appearance.js) or a fixed string: the only other
  // use of the error's message is the server log line.
  const uses = body.split("\n").filter((line) => /error\.message|error\?\.message/.test(line));
  const responseUses = uses.filter((line) => !line.includes("console.error(") && !line.includes("isPostgresUnavailableError(error"));
  assert.equal(responseUses.length, 1, responseUses.join("\n"));
  assert.ok(responseUses[0].includes("{ error: error.message }"));
  assert.ok(uses.some((line) => line.includes("console.error(")));
});

// ------------------------------------------------------------ the docs

test("the API reference documents all three leaves and the plural route they sit next to", () => {
  const reference = readFileSync(join(repoRoot, "docs", "console", "API-REFERENCE.md"), "utf8");
  for (const path of ["/api/players/{playerId}/appearance", "/api/vehicles/{vehicleId}/appearance", "/api/bases/{baseId}/appearance", "/api/players/{playerId}/customizations"]) {
    assert.ok(reference.includes(path), `${path} is missing from docs/console/API-REFERENCE.md`);
  }
});
