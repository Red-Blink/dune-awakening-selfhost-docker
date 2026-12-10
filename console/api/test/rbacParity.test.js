// Dispatcher parity test — statically parses server.js's handleApi if/else
// chain and asserts that every route branch has an IAM action assignment
// in actions.js (ROUTE_ACTIONS, REGEX_ACTIONS, REGEX_ACTIONS_BY_METHOD).
// A new route without an action fails this test.
//
// This is the load-bearing gate from §8.1 of the RBAC design doc.
// Updated 2026-08-07: now checks actions.js instead of rbac.js.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { actionForRoute, ROUTE_ACTIONS, REGEX_ACTIONS, REGEX_ACTIONS_BY_METHOD, REGEX_ACTIONS_BY_METHOD_PATTERN } from "../src/actions.js";
import { EXTRA_READ_ACTIONS, isReadAction } from "../src/apiKeyScopes.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverSrc = readFileSync(join(__dirname, "../src/server.js"), "utf8");

// Extract all path+method combinations from the handleApi if/else chain.
// The function starts with "async function handleApi(req, res)" and uses
// flat if/else by path. We look for patterns like:
//   if (path === "/api/foo") return ...
//   if (path === "/api/foo" && req.method === "GET") return ...
function extractRoutes(source) {
  const routes = [];

  // find handleApi body — from "async function handleApi" to end of function
  const funcMatch = source.match(/async function handleApi\(req,\s*res\)\s*\{/);
  if (!funcMatch) return routes;
  const start = funcMatch.index + funcMatch[0].length;

  // Extract the function body by tracking brace depth
  let depth = 1;
  let end = start;
  for (let i = start; i < source.length && depth > 0; i++) {
    const ch = source[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (depth === 0) { end = i; break; }
  }
  const body = source.slice(start, end);

  // Match route patterns in the if/else chain
  // Pattern 1: if (path === "PATH") return ...
  // Pattern 2: if (path === "PATH" && req.method === "METHOD") return ...
  const pathMethodRegex = /path\s*===\s*"([^"]+)"\s*(?:&&\s*req\.method\s*===\s*"([^"]+)")?/g;
  let match;
  while ((match = pathMethodRegex.exec(body)) !== null) {
    const path = match[1];
    const method = match[2] || "*";
    routes.push({ path, method });
  }

  // Also match template literal paths: path === `/api/logs/${service}`
  const templateRegex = /path\s*===\s*`([^`]+)`/g;
  while ((match = templateRegex.exec(body)) !== null) {
    const path = match[1];
    // template literal with ${...} means regex pattern
    if (path.includes("${")) {
      // Extract base prefix before any ${}
      const prefix = path.split("${")[0] || "/api/";
      routes.push({ path: prefix.endsWith("/") ? prefix : prefix + "/", method: "*", isPrefix: true });
    } else {
      routes.push({ path, method: "*" });
    }
  }

  // Also match `path.startsWith("/api/...")` patterns
  const startsWithRegex = /path\.startsWith\("([^"]+)"\)/g;
  while ((match = startsWithRegex.exec(body)) !== null) {
    const prefix = match[1];
    routes.push({ path: prefix.endsWith("/") ? prefix : prefix + "/", method: "*", isPrefix: true });
  }

  return routes;
}

const ALL_METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH"];

function methodsToCheck(route) {
  if (route.method && route.method !== "*") return [route.method];
  return ALL_METHODS;
}

// Discord adapter routes are handled separately, outside the IAM model.
const DISCORD_PREFIX = "/api/integrations/discord/";
// Public routes return null from actionForRoute — those are expected.
const PUBLIC_EXACT = ["/api/health", "/api/auth/state", "/api/auth/login", "/api/auth/logout", "/api/auth/me", "/api/auth/characters", "/api/auth/discord/start", "/api/auth/discord/callback", "/api/auth/discord/exchange"];

function isCovered(route) {
  if (route.path.startsWith(DISCORD_PREFIX)) return true;
  // Deliberate local shadow of the module-level PUBLIC_EXACT above (kept
  // during the 2026-09-21 upstream rebase, not a duplication mistake): the
  // These /2fa/* entries are not public at all -- they require an
  // enrollment-scope session AND membership in server.js's ENROLL_ALLOWED.
  // They sit here only because the central gate does not cover them, and the
  // separate test below pins that distinction so "add it to the module-level
  // PUBLIC_EXACT to make the parity test green" -- the remedy actions.js
  // itself suggests -- cannot silently ship an ungated route.
  const PUBLIC_EXACT = ["/api/health", "/api/auth/state", "/api/auth/login", "/api/auth/logout", "/api/auth/me", "/api/auth/characters", "/api/auth/discord/start", "/api/auth/discord/callback", "/api/auth/discord/exchange", "/api/auth/2fa/setup", "/api/auth/2fa/confirm", "/api/auth/2fa/cancel"];
  if (PUBLIC_EXACT.includes(route.path)) return true;

  for (const method of methodsToCheck(route)) {
    // Check exact match first
    const action = actionForRoute(route.path, method);
    if (action) return true;

    // Check method-aware regex patterns
    for (const [key] of Object.entries(REGEX_ACTIONS_BY_METHOD)) {
      const [m, prefix] = key.split(" ", 2);
      if (method === m && route.path.startsWith(prefix)) return true;
    }

    // Check method-agnostic regex patterns
    for (const [prefix] of REGEX_ACTIONS) {
      if (route.path.startsWith(prefix)) return true;
    }
  }
  return false;
}

test("parity: every non-adapter route in handleApi has an IAM action", () => {
  const routes = extractRoutes(serverSrc);

  assert.ok(routes.length > 50, `Expected >50 routes, found ${routes.length}`);

  const uncovered = [];

  for (const route of routes) {
    if (!isCovered(route)) {
      uncovered.push(`${route.method} ${route.path}`);
    }
  }

  if (uncovered.length > 0) {
    const message = [
      `${uncovered.length} route(s) have no IAM action assignment:\n  ${uncovered.join('\n  ')}`,
      `\nactions.js ROUTE_ACTIONS must be updated when routes are added.`,
    ].join('\n');
    assert.fail(message);
  }
});

test("parity: all IAM actions reference known namespaces", () => {
  const validNamespaces = new Set([
    "setup", "server", "logs", "backups", "database", "updates", "settings",
    "players", "guilds", "bases", "maps", "sietches", "deepdesert", "admin",
    "landsraad", "addons", "carepackage", "storage", "blueprints", "vehicles",
    "exchange", "realtime", "community", "chat"
  ]);
  for (const action of Object.values(ROUTE_ACTIONS)) {
    if (typeof action !== "string") continue;
    const ns = action.includes(":") ? action.split(":")[0] : action;
    assert.ok(validNamespaces.has(ns), `Unknown namespace in action: ${action}`);
  }
});

test("parity: all REGEX_ACTIONS entries reference known namespaces", () => {
  const validNamespaces = new Set([
    "setup", "server", "logs", "backups", "database", "updates", "settings",
    "players", "guilds", "bases", "maps", "sietches", "deepdesert", "admin",
    "landsraad", "addons", "carepackage", "storage", "blueprints", "vehicles",
    "exchange"
  ]);
  for (const [, action] of REGEX_ACTIONS) {
    if (typeof action !== "string") continue;
    const ns = action.includes(":") ? action.split(":")[0] : action;
    assert.ok(validNamespaces.has(ns), `Unknown namespace in regex action: ${action}`);
  }
  for (const action of Object.values(REGEX_ACTIONS_BY_METHOD)) {
    if (typeof action !== "string") continue;
    const ns = action.includes(":") ? action.split(":")[0] : action;
    assert.ok(validNamespaces.has(ns), `Unknown namespace in method action: ${action}`);
  }
  for (const { action } of REGEX_ACTIONS_BY_METHOD_PATTERN) {
    if (typeof action !== "string") continue;
    const ns = action.includes(":") ? action.split(":")[0] : action;
    assert.ok(validNamespaces.has(ns), `Unknown namespace in pattern action: ${action}`);
  }
});

test("parity: DELETE /api/bases/{baseId} resolves to bases:delete, distinct from other bases DELETE routes", () => {
  assert.equal(actionForRoute("/api/bases/12858", "DELETE"), "bases:delete");
  // Sibling sub-resource DELETEs must stay in the shared, reversible bucket
  // -- only the base delete itself gets its own action.
  assert.equal(actionForRoute("/api/bases/12858/queued-delete", "DELETE"), "bases:mutate");
  assert.equal(actionForRoute("/api/bases/12858/queued-refill", "DELETE"), "bases:mutate");
  assert.equal(actionForRoute("/api/bases/12858/queued-water-refill", "DELETE"), "bases:mutate");
});

test("parity: base container give/fill/bulk-delete routes resolve to their own narrow actions, not bases:mutate", () => {
  // Same consent argument as bases:delete-item: base inventory shipped
  // read-only, so an operator's existing bases:mutate grant (refills,
  // permission edits) must not silently widen to cover item creation or
  // bulk/delete-all destruction just because these routes share the
  // /api/bases/ prefix.
  assert.equal(actionForRoute("/api/bases/12858/containers/42/give-item", "POST"), "bases:give-item");
  assert.equal(actionForRoute("/api/bases/12858/containers/42/give-items", "POST"), "bases:give-item");
  assert.equal(actionForRoute("/api/bases/12858/containers/42/fill-item", "POST"), "bases:fill-item");
  assert.equal(actionForRoute("/api/bases/12858/containers/42/items", "DELETE"), "bases:bulk-delete-items");
  assert.equal(actionForRoute("/api/bases/12858/containers/42/all-items", "DELETE"), "bases:bulk-delete-items");
  // The existing single-item delete route must be unaffected by these new
  // sibling routes/regexes.
  assert.equal(actionForRoute("/api/bases/12858/containers/42/items/99", "DELETE"), "bases:delete-item");
});

test("parity: POST vehicle system-custodian transfer resolves to vehicles:mutate, not the read-only fallback", () => {
  // Regression guard: REGEX_ACTIONS_BY_METHOD has no "POST /api/vehicles/"
  // entry, so without a REGEX_ACTIONS_BY_METHOD_PATTERN entry this route
  // would fall through to the method-agnostic "/api/vehicles/" ->
  // vehicles:read rule, silently authorizing an ownership transfer under a
  // read-only grant.
  assert.equal(actionForRoute("/api/vehicles/2048/system-custodian", "POST"), "vehicles:mutate");
  assert.notEqual(actionForRoute("/api/vehicles/2048/system-custodian", "POST"), "vehicles:read");
});

test("parity: DELETE vehicle resolves to vehicles:delete, not the read-only fallback", () => {
  // Regression guard, same shape as the system-custodian one above: no
  // "DELETE /api/vehicles/" prefix rule exists in REGEX_ACTIONS_BY_METHOD,
  // so without the pattern entry this would fall through to
  // "/api/vehicles/" -> vehicles:read, silently authorizing an irreversible
  // delete under a read-only grant.
  assert.equal(actionForRoute("/api/vehicles/2048", "DELETE"), "vehicles:delete");
  assert.notEqual(actionForRoute("/api/vehicles/2048", "DELETE"), "vehicles:read");
});

test("parity: DELETE stored vehicle resolves to vehicles:stored-delete, not vehicles:delete or the read-only fallback", () => {
  // Its own action so a policy granting vehicles:delete (junk vehicles) does
  // not also grant taking a recoverable vehicle away from a player -- and the
  // sub-path must not shadow, or be shadowed by, the whole-vehicle delete.
  assert.equal(actionForRoute("/api/vehicles/2048/stored", "DELETE"), "vehicles:stored-delete");
  assert.notEqual(actionForRoute("/api/vehicles/2048/stored", "DELETE"), "vehicles:read");
  assert.equal(actionForRoute("/api/vehicles/2048", "DELETE"), "vehicles:delete");
});

test("parity: community Blueprint browsing is read-only while installation requires import access", () => {
  assert.equal(actionForRoute("/api/blueprints/community", "GET"), "blueprints:read");
  assert.equal(actionForRoute(`/api/blueprints/community/${"1".repeat(8)}-1111-4111-8111-${"1".repeat(12)}/preview`, "GET"), "blueprints:read");
  assert.equal(actionForRoute(`/api/blueprints/community/${"1".repeat(8)}-1111-4111-8111-${"1".repeat(12)}/install`, "POST"), "blueprints:import");
});

test("parity: DELETE vehicle queued-delete cancel resolves to vehicles:mutate, not the read-only fallback", () => {
  assert.equal(actionForRoute("/api/vehicles/2048/queued-delete", "DELETE"), "vehicles:mutate");
  assert.notEqual(actionForRoute("/api/vehicles/2048/queued-delete", "DELETE"), "vehicles:read");
});

// The read-only fallback is the CORRECT answer here, unlike the three cases
// above -- this pins that it is reached at all, so a future explicit rule for
// a sibling sub-resource cannot accidentally shadow it into null (which fails
// closed and would 403 every tier, owner included).
test("parity: GET vehicle storage resolves to vehicles:read via the prefix fallback", () => {
  assert.equal(actionForRoute("/api/vehicles/2048/storage", "GET"), "vehicles:read");
  assert.notEqual(actionForRoute("/api/vehicles/2048/storage", "GET"), null);
  assert.notEqual(actionForRoute("/api/vehicles/2048/storage", "GET"), "vehicles:mutate");
});

// The mirror of the three base-container carve-outs above: without these
// explicit patterns a DELETE under /api/vehicles/ has no method-aware prefix
// rule to land on, so it would fall through to the method-agnostic
// "/api/vehicles/" -> vehicles:read bucket and let a read-only tier destroy
// cargo.
test("parity: vehicle cargo deletes resolve to their own actions, not the read-only fallback", () => {
  for (const path of ["/api/vehicles/2048/storage/items", "/api/vehicles/2048/storage/all-items"]) {
    assert.equal(actionForRoute(path, "DELETE"), "vehicles:bulk-delete-items");
    assert.notEqual(actionForRoute(path, "DELETE"), "vehicles:read");
  }
  assert.equal(actionForRoute("/api/vehicles/2048/storage/items/77", "DELETE"), "vehicles:delete-item");
  assert.notEqual(actionForRoute("/api/vehicles/2048/storage/items/77", "DELETE"), "vehicles:read");
  // And the new siblings must not shadow the whole-vehicle delete beside them.
  assert.equal(actionForRoute("/api/vehicles/2048", "DELETE"), "vehicles:delete");
});

test("parity: GET vehicle pending-deletes resolves to vehicles:read", () => {
  assert.equal(actionForRoute("/api/vehicles/pending-deletes", "GET"), "vehicles:read");
});

// The generalization of the bespoke "not the read-only fallback" guards above.
// Each of those was written after a mutating route silently landed on a read
// action -- vehicles:read for an ownership transfer, backups:read for a route
// that writes .env and runtime/secrets. Asserting a route resolves to a
// NON-NULL action, which is all the parity test above does, cannot catch that:
// the wrong action is still an action. This asserts the shape.
const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

// POST-shaped but genuinely read-only. Keep this tiny and justify every entry.
//   POST /api/settings/iam/policy/test -- a policy simulator: it calls
//   evaluate() and returns a boolean. It writes nothing. It is not in
//   EXTRA_READ_ACTIONS because `settings` is denied to API keys outright, so
//   it never appears in the key scope catalog that set describes.
const READ_SHAPED_MUTATIONS = new Set(["POST /api/settings/iam/policy/test"]);

test("parity: no mutating route resolves to a read-shaped action", () => {
  const routes = extractRoutes(serverSrc).filter((route) => MUTATING_METHODS.includes(route.method));
  assert.ok(routes.length > 50, `Expected >50 mutating routes, found ${routes.length}`);

  const offenders = [];
  for (const route of routes) {
    if (route.path.startsWith(DISCORD_PREFIX)) continue;
    if (PUBLIC_EXACT.includes(route.path)) continue;
    if (READ_SHAPED_MUTATIONS.has(`${route.method} ${route.path}`)) continue;

    const action = actionForRoute(route.path, route.method);
    // A null action is the parity test's business, not this one.
    if (!action) continue;
    if (isReadAction(action) && !EXTRA_READ_ACTIONS.has(action)) {
      offenders.push(`${route.method} ${route.path} -> ${action}`);
    }
  }

  assert.deepEqual(offenders, [], `mutating route(s) authorizing under a read action: ${offenders.join(", ")}`);
});

// Third category. The parity check above models exactly two states -- "in
// PUBLIC_EXACT" or "has an IAM action" -- so an enrollment-scoped route is
// indistinguishable from a genuinely unauthenticated one. This pins the real
// classification: every /api/auth/2fa/* path listed as public must actually be
// confined by ENROLL_ALLOWED, and any that is not must carry an IAM action.
test("every /api/auth/2fa/* route is either enrollment-confined or IAM-gated, never merely 'public'", () => {
  const server = serverSrc;
  const block = server.slice(server.indexOf("const ENROLL_ALLOWED"), server.indexOf("]);", server.indexOf("const ENROLL_ALLOWED")));
  const enrollAllowed = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(enrollAllowed.length > 0, "ENROLL_ALLOWED was not parseable -- this guard would silently pass");

  const twoFactorRoutes = [...server.matchAll(/path === "(\/api\/auth\/2fa\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(twoFactorRoutes.length >= 3, "expected at least setup, confirm and regenerate");

  const iamMapped = new Set(Object.keys(ROUTE_ACTIONS).map((k) => k.split(" ").slice(1).join(" ")));
  for (const path of new Set(twoFactorRoutes)) {
    const confined = enrollAllowed.includes(path);
    const gated = iamMapped.has(path);
    assert.ok(
      confined || gated,
      `${path} is neither in ENROLL_ALLOWED nor mapped to an IAM action -- it would ship with no gate at all. ` +
      "Adding it to rbacParity's PUBLIC_EXACT would hide that, which is exactly what this test exists to prevent."
    );
    assert.ok(
      !(confined && gated),
      `${path} is BOTH enrollment-confined and IAM-gated. Those are different trust models; pick one deliberately.`
    );
  }
});

// Every GET route needs an action of its own. A GET that only matches a generic
// prefix bucket ("/api/players/" -> players:read, "/api/backups/" -> backups:read)
// is authorized by whatever that bucket happens to say, so a new GET route added
// under one silently inherits it -- the same trap the mutating-route guards above
// close for POST and DELETE. The buckets are fine as a floor; a route should not
// rely on them.
//
// Routes that resolve through a bucket today are listed here, as patterns over the sample path
// the extractor builds ("sample" stands in for each path segment), each with the reason it is
// acceptable, so adding one is a visible decision. Every rule below resolves today to the plain
// read action of its namespace, which is the intended level for a read-only route; none is a gap
// in the action a tier needs. They are listed, not fixed, so an explicit action stays a separate,
// reviewed decision per route. Do not add a route to make this test green without that reason.
const GET_BUCKET_ALLOWLIST = [
  { pattern: /^\/api\/players\/sample(\/(ban|bases|building-unlocks|character-recovery|crafting-recipes|currency|customizations|dungeons|events|factions|history|intel|inventory|journey|landsraad|position|processed-ice|progression|research-items|solaris-coin|specs|stats|teleport-destinations|vehicles|vitals))?$/, reason: "one player's record and its read-only sub-resources; players:read, then the player-tier scoping in playerScope.js" },
  { pattern: /^\/api\/guilds\/sample\/members$/, reason: "a guild roster; guilds:read" },
  { pattern: /^\/api\/bases\/sample\/(child-access|containers\/sample|export|inventory|land-claim|permissions|water)$/, reason: "read-only views of one base; bases:read" },
  { pattern: /^\/api\/vehicles\/sample\/(permissions|storage)$/, reason: "read-only views of one vehicle; vehicles:read" },
  { pattern: /^\/api\/storage\/sample(\/(export|items))?$/, reason: "one storage container and its read-only views; storage:read" },
  { pattern: /^\/api\/blueprints\/community\/sample\/preview$/, reason: "preview of a community blueprint; blueprints:read" },
  { pattern: /^\/api\/database\/routines\/sample$/, reason: "one routine definition; database:read" },
  { pattern: /^\/api\/database\/tables\/sample\/sample\/(columns|count|preview)$/, reason: "read-only views of one table; database:read" },
  { pattern: /^\/api\/backups\/sample\/download$/, reason: "download of a database backup file; served at backups:read" }
];
const allowlistedGet = (path) => GET_BUCKET_ALLOWLIST.some(({ pattern }) => pattern.test(path));

function handleApiBody(source) {
  const start = source.indexOf("async function handleApi(req, res) {");
  assert.ok(start > 0, "handleApi was not found -- this guard would silently pass");
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i);
  }
  throw new Error("handleApi body was not parseable");
}

// A dispatch line serves GET when it carries no method guard, or a guard for GET.
// Lines guarded only for another method are skipped, as are lines that mention no path.
function dispatchedGetPaths(source) {
  const exact = new Set();
  const patterns = new Set();
  let skippedPatterns = 0;
  for (const line of handleApiBody(source).split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("if (path")) continue;
    const guards = [...trimmed.matchAll(/req\.method === "([A-Z]+)"/g)].map((m) => m[1]);
    if (guards.length && !guards.includes("GET")) continue;
    for (const m of trimmed.matchAll(/path === "(\/api\/[^"]*)"/g)) exact.add(m[1]);
    for (const m of trimmed.matchAll(/path\.match\(\/\^([^$]+)\$\/\)/g)) {
      // Turn the pattern into one sample path; anything fancier than a plain
      // segment placeholder is counted, not guessed at.
      const sample = m[1].replace(/\\\//g, "/").replace(/\[\^\/\]\+/g, "sample").replace(/\\d\+/g, "1");
      if (/[\\()\[\]?|*+{}]/.test(sample)) skippedPatterns++;
      else patterns.add(sample);
    }
  }
  return { paths: [...exact, ...patterns].sort(), skippedPatterns };
}

// Explicit = its own ROUTE_ACTIONS entry, or a method-aware pattern entry. Resolving
// only through REGEX_ACTIONS / REGEX_ACTIONS_BY_METHOD prefix buckets is not.
function hasExplicitGetAction(path) {
  if (Object.hasOwn(ROUTE_ACTIONS, `GET ${path}`)) return true;
  return REGEX_ACTIONS_BY_METHOD_PATTERN.some(({ method, pattern }) => method === "GET" && pattern.test(path));
}

test("parity: every GET route has an explicit action, not only a generic prefix bucket", () => {
  const { paths, skippedPatterns } = dispatchedGetPaths(serverSrc);
  assert.ok(paths.length > 100, `Expected >100 GET routes, found ${paths.length}`);
  assert.ok(skippedPatterns < 20, `${skippedPatterns} route patterns could not be sampled -- the extractor needs updating`);

  const viaBucket = [];
  for (const path of paths) {
    if (path.startsWith(DISCORD_PREFIX) || PUBLIC_EXACT.includes(path)) continue;
    // Unresolved routes (null) are the first parity test's business.
    if (!actionForRoute(path, "GET")) continue;
    if (!hasExplicitGetAction(path) && !allowlistedGet(path)) viaBucket.push(`GET ${path} -> ${actionForRoute(path, "GET")}`);
  }
  assert.equal(viaBucket.length, 0, `GET route(s) authorized only by a prefix bucket: ${viaBucket.join(" ; ")}`);

  // An allowlist rule that matches no bucket-only route any more hides nothing but rots: drop it.
  const bucketOnly = paths.filter((path) => actionForRoute(path, "GET") && !hasExplicitGetAction(path));
  const stale = GET_BUCKET_ALLOWLIST.filter(({ pattern }) => !bucketOnly.some((path) => pattern.test(path))).map(({ pattern }) => String(pattern));
  assert.deepEqual(stale, [], `allowlist rules that no longer match a bucket-only GET route: ${stale.join(", ")}`);
});
