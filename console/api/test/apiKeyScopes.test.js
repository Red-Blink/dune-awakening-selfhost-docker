// Mechanical gate for the API key scope vocabulary, in the spirit of
// rbacParity.test.js: the read/write classifier is only safe to rely on if it
// cannot silently drift as routes are added.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { allKnownActions, isCrownJewelAction } from "../src/policy.js";
import { actionForRoute } from "../src/actions.js";
import {
  EXTRA_READ_ACTIONS,
  KEY_DENIED_NAMESPACES,
  LEVEL_EXCLUDED_ACTIONS,
  KEY_WRITE_DENIED_NAMESPACES,
  actionsByNamespace,
  grantableActions,
  isReadAction,
  namespaceHasWriteActions,
  namespaceOf,
  normalizeScopes,
  scopeAllowsAction,
  scopeCatalog,
  KEY_DENIED_ACTIONS,
  selectableNamespaces
} from "../src/apiKeyScopes.js";
import { createApiKeyStore, keyAllows } from "../src/apiKeys.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

test("every catalog action classifies as exactly one of read or write", () => {
  for (const action of allKnownActions()) {
    const read = isReadAction(action);
    assert.equal(typeof read, "boolean", `${action} did not classify`);
    assert.ok(namespaceOf(action), `${action} has no namespace`);
  }
});

test("EXTRA_READ_ACTIONS contains no action that has left the catalog", () => {
  const known = allKnownActions();
  for (const action of EXTRA_READ_ACTIONS) {
    assert.ok(known.has(action), `${action} is in EXTRA_READ_ACTIONS but not in the IAM catalog — renamed or removed?`);
  }
});

test("actions ending in :read are reads, at any depth", () => {
  assert.equal(isReadAction("bases:read"), true);
  assert.equal(isReadAction("admin:items:read"), true);
  assert.equal(isReadAction("admin:transfer-settings:read"), true);
  assert.equal(isReadAction("bases:mutate"), false);
  assert.equal(isReadAction("admin:motd:write"), false);
  assert.equal(isReadAction(""), false);
  assert.equal(isReadAction(null), false);
});

test("Landsraad history and rotation require the Landsraad read scope", () => {
  for (const resource of ["terms", "decrees"]) {
    const path = `/api/admin/landsraad/${resource}`;
    const action = actionForRoute(path, "GET");
    assert.equal(action, "landsraad:read");
    assert.equal(keyAllows({ scopes: { landsraad: "read" } }, action), true);
    assert.equal(keyAllows({ scopes: { players: "read" } }, action), false);
    assert.notEqual(actionForRoute(path, "POST"), action);
  }
});

test("the private network and local address routes are owner-only and refused to every key", () => {
  // Choosing the address the game advertises and signing the host into a
  // private network change who can reach the server: the same class as the
  // server IP change, so a `server: write` key must not reach them.
  for (const [method, path] of [
    ["GET", "/api/server/local-ips"],
    ["GET", "/api/server/private-network"],
    ["POST", "/api/server/private-network"],
  ]) {
    const action = actionForRoute(path, method);
    assert.equal(action, "server:write-credentials", `${method} ${path}`);
    assert.equal(keyAllows({ scopes: { server: "write" } }, action), false, `${method} ${path}`);
    assert.ok(isCrownJewelAction(action), `${method} ${path}`);
  }
});

test("the two POST-shaped read exceptions are reachable by a read grant", () => {
  const exchange = { scopes: { exchange: "read" } };
  assert.equal(keyAllows(exchange, "exchange:read"), true);
  assert.equal(keyAllows(exchange, "exchange:market"), true, "a read-only market dashboard needs exchange:market");
  assert.equal(keyAllows(exchange, "exchange:market-write"), false);
  assert.equal(keyAllows(exchange, "exchange:write-config"), false);

  const updates = { scopes: { updates: "read" } };
  assert.equal(keyAllows(updates, "updates:check"), true, "a monitoring key needs updates:check");
  assert.equal(keyAllows(updates, "updates:apply"), false);
  assert.equal(keyAllows(updates, "updates:repair"), false);
});

test("carepackage:scan is a write despite its verb-shaped name", () => {
  // POST /api/care-package/run actually runs a grant cycle. The counter-case
  // to the two exceptions above: the name is not the test, the route is.
  assert.equal(isReadAction("carepackage:scan"), false);
  assert.equal(keyAllows({ scopes: { carepackage: "read" } }, "carepackage:scan"), false);
  // A grant cycle gives items, so it is owner-only: no key level reaches it.
  assert.equal(keyAllows({ scopes: { carepackage: "write" } }, "carepackage:scan"), false);
});

test("item grants through storage and bases are out of every key level's reach", () => {
  for (const [namespace, action] of [["storage", "storage:mutate"], ["bases", "bases:give-item"], ["bases", "bases:fill-item"], ["bases", "bases:add-item"]]) {
    assert.equal(keyAllows({ scopes: { [namespace]: "write" } }, action), false, action);
    assert.equal(keyAllows({ scopes: { [namespace]: [action] } }, action), false, `${action} named explicitly`);
    assert.equal(keyAllows({ scopes: { [namespace]: "write" } }, `${namespace}:read`), true);
  }
});

test("logs, realtime, storage, updates and addons are the only namespaces offering no write level", () => {
  // logs and realtime have no write action at all; storage, updates and addons
  // have write actions but they are denied. All render a two-segment
  // None/Read control.
  const namespaces = selectableNamespaces();
  const readOnly = new Set(["logs", "realtime", "storage", ...KEY_WRITE_DENIED_NAMESPACES]);
  for (const namespace of readOnly) {
    assert.ok(namespaces.includes(namespace), `${namespace} should still be selectable, just not writable`);
    assert.equal(namespaceHasWriteActions(namespace), false, `${namespace} offers a write level it should not`);
  }
  for (const namespace of namespaces) {
    if (readOnly.has(namespace)) continue;
    assert.equal(namespaceHasWriteActions(namespace), true, `${namespace} reports no write actions`);
  }
});

test("a write-denied namespace cannot be promoted by a hand-edited store", () => {
  // normalizeScopes coerces this on save; keyAllows is the second check, for a
  // record that never went through normalizeScopes.
  const forged = { scopes: { updates: "write" } };
  assert.equal(keyAllows(forged, "updates:read"), true);
  assert.equal(keyAllows(forged, "updates:check"), true, "the monitoring read must survive the write denial");
  assert.equal(keyAllows(forged, "updates:apply"), false);
  assert.equal(keyAllows(forged, "updates:fix"), false);
  assert.equal(keyAllows(forged, "updates:repair"), false);
  assert.equal(keyAllows(forged, "updates:write-config"), false);
  assert.deepEqual(normalizeScopes({ updates: "write" }), { updates: "read" });
});

test("setup is denied outright, not merely write-denied", () => {
  // setup:read exposes configuration and setup:write rewrites .env, so unlike
  // updates there is no half of it worth granting.
  assert.ok(!selectableNamespaces().includes("setup"));
  const forged = { scopes: { setup: "read" } };
  assert.equal(keyAllows(forged, "setup:read"), false);
  assert.equal(keyAllows({ scopes: { setup: "write" } }, "setup:write"), false);
});

// #710: KEY_DENIED_ACTIONS/KEY_DENIED_NAMESPACES were never reconciled with
// policy.js's CROWN_JEWEL_DENY_ACTIONS (the owner-only backstop for tiered/
// Discord sessions) -- a key scoped e.g. players:"write" could reach
// players:give-item/reset/recover, denied even to a human admin session.
// Mirrors this file's own "every catalog action classifies" style: iterate
// the real catalog, not a hardcoded sample, so a future crown-jewel addition
// is covered automatically.
test("every crown-jewel action is absent from the API-key scope catalog", () => {
  for (const action of allKnownActions()) {
    if (!isCrownJewelAction(action)) continue;
    const namespace = namespaceOf(action);
    const entry = actionsByNamespace().get(namespace);
    if (!entry) continue; // whole namespace already denied -- see KEY_DENIED_NAMESPACES
    assert.ok(!entry.read.includes(action) && !entry.write.includes(action), `${action} is crown-jewel but still appears in the key-scope catalog`);
    assert.ok(!grantableActions(namespace).includes(action), `${action} is crown-jewel but grantableActions(${namespace}) still offers it`);
  }
});

test("scopeAllowsAction refuses a crown-jewel action even via a hand-edited explicit action list naming it directly", () => {
  // normalizeScopes() would already drop this on save (it filters against
  // grantableActions, which the test above pins as crown-jewel-free) -- this
  // is the defensive check for a stored api-keys.json edited around that,
  // the same class of gap KEY_WRITE_DENIED_NAMESPACES already guards against
  // a few lines below in the real scopeAllowsAction() implementation.
  assert.equal(scopeAllowsAction("players", ["players:give-item"], "players:give-item"), false);
  assert.equal(scopeAllowsAction("backups", ["backups:delete"], "backups:delete"), false);
});

test("denied namespaces are absent from the selectable catalog entirely", () => {
  const namespaces = selectableNamespaces();
  for (const denied of KEY_DENIED_NAMESPACES) {
    assert.ok(!namespaces.includes(denied), `${denied} must never be offered as a key scope`);
    assert.ok(!actionsByNamespace().has(denied));
  }
  assert.equal(namespaces.length, 20);
});

test("scopeCatalog reports write support for the UI", () => {
  const byName = new Map(scopeCatalog().map((entry) => [entry.namespace, entry]));
  assert.equal(byName.get("logs").supportsWrite, false);
  assert.equal(byName.get("updates").supportsWrite, false);
  assert.equal(byName.get("players").supportsWrite, true);
  // A write-denied namespace lists no write actions at all, rather than
  // listing them as something the UI would have to render and disable.
  assert.deepEqual(byName.get("updates").writeActions, []);
  assert.ok(byName.get("updates").readActions.includes("updates:check"));
  assert.equal(byName.get("setup"), undefined);
  assert.ok(byName.get("players").readActions.includes("players:read"));
  // players:mutate was split by consequence (see actionSplits.test.js):
  // an individual kick now resolves to players:moderate. The economy/
  // destructive successors (give-item, grant, reset, delete-item, edit-item,
  // repair, recover) and the players:unclassified sentinel are crown-jewel
  // actions (#710) -- owner-only for a tiered session, and (as of #710's fix)
  // excluded from the key-scope catalog for the same reason, not offerable
  // at any level.
  for (const action of ["players:moderate", "players:teleport", "players:kick-all"]) {
    assert.ok(byName.get("players").writeActions.includes(action), `missing ${action}`);
  }
  for (const action of ["players:give-item", "players:grant", "players:reset", "players:delete-item",
                        "players:edit-item", "players:repair", "players:recover", "players:unclassified"]) {
    assert.ok(!byName.get("players").writeActions.includes(action), `${action} is crown-jewel but still offered to keys`);
  }
  assert.ok(!byName.get("players").writeActions.includes("players:mutate"));
});

test("normalizeScopes drops rather than coerces anything unrecognised", () => {
  assert.deepEqual(normalizeScopes({ players: "read", bases: "write" }), { players: "read", bases: "write" });
  // A misspelled level must become None, never fall back to read.
  assert.deepEqual(normalizeScopes({ players: "readonly" }), {});
  assert.deepEqual(normalizeScopes({ players: true }), {});
  assert.deepEqual(normalizeScopes({ notARealNamespace: "read" }), {});
  assert.deepEqual(normalizeScopes({ settings: "write", database: "read" }), {});
  assert.deepEqual(normalizeScopes(null), {});
  assert.deepEqual(normalizeScopes([]), {});
  assert.deepEqual(normalizeScopes("players:read"), {});
});

test("a write level on logs stores as read, since no write action exists there", () => {
  assert.deepEqual(normalizeScopes({ logs: "write" }), { logs: "read" });
});

test("the key tier is not operator-controlled", () => {
  // keyAllows reads only `scopes`. A stored record carrying a tier — however
  // it got there — must not widen or narrow what the key can reach, or the
  // "one control" property is gone.
  const scoped = { scopes: { players: "read" } };
  for (const tier of ["owner", "admin", "moderator", "player", "observer", "nonsense"]) {
    const withTier = { ...scoped, tier };
    assert.equal(keyAllows(withTier, "players:read"), true, `tier ${tier} changed a granted read`);
    assert.equal(keyAllows(withTier, "players:mutate"), false, `tier ${tier} widened access`);
    assert.equal(keyAllows(withTier, "server:read"), false, `tier ${tier} widened access`);
  }
});

// Documentation parity. The scope table in docs/console/api-keys.md is the
// surface an operator reads to decide what to grant, and it has drifted from
// the catalog three times -- `players:kick`, `bases:delete-items` and
// `bases:refill-generators` were all written into it while existing only in an
// actions.js header comment. Nothing about a hand-maintained table stops that,
// so this asserts the shipped doc against scopeCatalog() directly.
test("editing vehicle augments requires an explicit key grant", () => {
  assert.equal(scopeAllowsAction("vehicles", "write", "vehicles:augment"), false);
  assert.equal(scopeAllowsAction("vehicles", ["vehicles:augment"], "vehicles:augment"), true);
});

test("the documented scope table matches the actual catalog", () => {
  const docPath = join(dirname(fileURLToPath(import.meta.url)), "../../../docs/console/api-keys.md");
  const doc = readFileSync(docPath, "utf8");

  const rows = [...doc.matchAll(/^\| `([a-z]+)` \| (.+?) \| (.+?) \|$/gm)]
    .map(([, namespace, read, write]) => ({ namespace, read, write }));
  assert.ok(rows.length > 0, "no scope table rows found in the doc — did the format change?");

  const catalog = scopeCatalog();
  assert.deepEqual(
    rows.map((row) => row.namespace),
    catalog.map((entry) => entry.namespace),
    "documented namespaces differ from scopeCatalog(), in content or order"
  );

  const cells = (value) => [...value.matchAll(/`([^`]+)`/g)].map(([, action]) => action);

  for (const [index, row] of rows.entries()) {
    const entry = catalog[index];
    assert.deepEqual(cells(row.read).sort(), [...entry.readActions].sort(),
      `documented read actions for ${row.namespace} do not match the catalog`);
    // Write cells are namespace-stripped in the doc for readability.
    const documentedWrites = cells(row.write).map((action) => `${row.namespace}:${action}`).sort();
    assert.deepEqual(documentedWrites, [...entry.writeActions].sort(),
      `documented write actions for ${row.namespace} do not match the catalog`);
  }
});

test("every action named anywhere in the API keys doc exists in the catalog", () => {
  // Catches an invented action outside the table too -- the prose sections name
  // actions as well.
  const docPath = join(dirname(fileURLToPath(import.meta.url)), "../../../docs/console/api-keys.md");
  const doc = readFileSync(docPath, "utf8");
  const known = allKnownActions();

  // Table rows are excluded: the previous test validates them properly, and
  // their write cells are deliberately namespace-stripped for readability
  // ("announcements:write" for admin:announcements:write), which would look
  // like an unknown action here.
  const prose = doc.split(/\r?\n/).filter((line) => !line.trimStart().startsWith("|")).join("\n");
  const named = new Set([...prose.matchAll(/`([a-z]+:[a-z0-9:-]+)`/g)].map(([, action]) => action));
  for (const action of named) {
    if (action.endsWith(":*")) continue;                 // wildcard prose, e.g. `settings:*`
    assert.ok(known.has(action), `${action} is named in docs/console/api-keys.md but is not a real action`);
  }

  // The scan above requires a colon, so a namespace-stripped name in prose --
  // `apply`, `fix`, `repair` -- went unchecked entirely. That is the same shape
  // as the three invented names that already shipped. Any bare backticked
  // lowercase token that pairs with a real namespace to form a real action is
  // treated as an action reference and verified; anything that pairs with
  // nothing is ordinary prose and ignored.
  const namespaces = new Set([...known].map((action) => action.split(":")[0]));
  const bare = new Set([...prose.matchAll(/`([a-z][a-z0-9-]*)`/g)].map(([, word]) => word));
  for (const word of bare) {
    if (namespaces.has(word)) continue;                  // a namespace, not an action suffix
    const couldBeAction = [...namespaces].some((ns) => known.has(`${ns}:${word}`));
    const isRealSuffix = [...known].some((action) => action.slice(action.indexOf(":") + 1) === word);
    assert.ok(!couldBeAction || isRealSuffix,
      `\`${word}\` reads as an action suffix in docs/console/api-keys.md but matches no real action`);
  }
});

test("no key can reach the addon bridge, which authorizes against the addon not the caller", () => {
  // POST /api/addons/installed/{id}/bridge resolves to addons:mutate, and the
  // handler checks the INSTALLED ADDON'S manifest permission. A key holding
  // addons:write could install an addon declaring `database: write` and run
  // arbitrary SQL through it, straight past KEY_DENIED_NAMESPACES.
  for (const level of ["read", "write"]) {
    const key = { scopes: { addons: level } };
    assert.equal(keyAllows(key, "addons:read"), level === "read" || level === "write");
    assert.equal(keyAllows(key, "addons:mutate"), false, `addons: ${level} reached the bridge`);
    assert.equal(keyAllows(key, "addons:install"), false, `addons: ${level} could install an addon`);
    assert.equal(keyAllows(key, "addons:update"), false);
  }
  assert.equal(namespaceHasWriteActions("addons"), false);
  assert.deepEqual(normalizeScopes({ addons: "write" }), { addons: "read" });
});

test("the uncached self-update check is out of reach of every key", () => {
  // updates:check is in EXTRA_READ_ACTIONS so a monitoring key can ask "is a
  // game update available" -- that route is absorbed by updateCheckCache.
  // check-stack runs selfUpdateCheck, which has no cache, so every call spawns
  // a subprocess. It gets its own write-classified action.
  assert.equal(isReadAction("updates:self-check"), false);
  for (const level of ["read", "write"]) {
    assert.equal(keyAllows({ scopes: { updates: level } }, "updates:self-check"), false,
      `updates: ${level} reached the uncached self-update check`);
  }
  // The cached game check stays reachable -- that is the point of the grant.
  assert.equal(keyAllows({ scopes: { updates: "read" } }, "updates:check"), true);
});

// ---- Per-action scopes ----
//
// A namespace level is coarse by construction: `players: "write"` hands over
// all twelve player actions at once -- kicking, banning, wiping progression,
// deleting inventory -- which is exactly what splitting players:mutate was
// meant to make separable. Every carve-out was invisible to a key, the
// principal most likely to be handed to a third party. A namespace may now
// hold an explicit list of actions instead of a level.

test("an explicit action list grants exactly what it lists", () => {
  const key = { scopes: { players: ["players:read", "players:moderate"] } };
  assert.equal(keyAllows(key, "players:read"), true);
  assert.equal(keyAllows(key, "players:moderate"), true);
  for (const withheld of ["players:reset", "players:delete-item", "players:give-item",
                          "players:grant", "players:recover", "players:teleport",
                          "players:kick-all", "players:unclassified"]) {
    assert.equal(keyAllows(key, withheld), false, withheld);
  }
});

test("a list does not imply the read actions of its namespace", () => {
  // No implicit floor: listing one write action grants that action only.
  const key = { scopes: { players: ["players:moderate"] } };
  assert.equal(keyAllows(key, "players:moderate"), true);
  assert.equal(keyAllows(key, "players:read"), false);
});

test("levels keep working exactly as before", () => {
  // The stored form is not migrated, so every existing key must behave
  // identically -- EXCEPT for a crown-jewel action (#710): players:reset was
  // reachable via players:"write" before that fix and no longer is, which is
  // the fix working as intended, not a compatibility break. players:moderate
  // (not crown-jewel) pins that a plain write grant still reaches everything
  // else in the namespace unchanged.
  assert.equal(keyAllows({ scopes: { players: "write" } }, "players:reset"), false);
  assert.equal(keyAllows({ scopes: { players: "write" } }, "players:moderate"), true);
  assert.equal(keyAllows({ scopes: { players: "write" } }, "players:read"), true);
  assert.equal(keyAllows({ scopes: { players: "read" } }, "players:read"), true);
  assert.equal(keyAllows({ scopes: { players: "read" } }, "players:reset"), false);
  assert.equal(keyAllows({ scopes: {} }, "players:read"), false);
});

test("the two forms can be mixed across namespaces", () => {
  const key = { scopes: { players: ["players:read"], bases: "read", server: "write" } };
  assert.equal(keyAllows(key, "players:read"), true);
  assert.equal(keyAllows(key, "players:reset"), false);
  assert.equal(keyAllows(key, "bases:read"), true);
  assert.equal(keyAllows(key, "bases:delete"), false);
  assert.equal(keyAllows(key, "server:restart"), true);
});

test("a denied namespace is unreachable by an action list", () => {
  // The namespace denial is checked before the scope lookup, so listing the
  // action by name cannot route around it.
  for (const scopes of [{ settings: ["settings:write"] }, { database: ["database:read"] },
                        { setup: ["setup:read"] }]) {
    const [[namespace, actions]] = Object.entries(scopes);
    assert.equal(keyAllows({ scopes }, actions[0]), false, namespace);
  }
});

test("a write-denied namespace refuses a write action in a list", () => {
  // updates and addons are read-only for keys. normalizeScopes drops these on
  // save; keyAllows re-checks for a hand-edited api-keys.json.
  assert.equal(keyAllows({ scopes: { updates: ["updates:apply"] } }, "updates:apply"), false);
  assert.equal(keyAllows({ scopes: { updates: ["updates:read"] } }, "updates:read"), true);
  assert.equal(keyAllows({ scopes: { addons: ["addons:bridge"] } }, "addons:bridge"), false);
  assert.equal(keyAllows({ scopes: { addons: ["addons:read"] } }, "addons:read"), true);
});

test("the POST-shaped read exceptions are grantable by name", () => {
  assert.equal(keyAllows({ scopes: { exchange: ["exchange:market"] } }, "exchange:market"), true);
  assert.equal(keyAllows({ scopes: { exchange: ["exchange:market"] } }, "exchange:market-write"), false);
});

// ---- normalizeScopes on the list form ----

test("normalizeScopes keeps only real actions of that namespace", () => {
  const scopes = normalizeScopes({
    players: ["players:read", "players:moderate", "players:not-a-thing", "bases:read", 42, null]
  });
  assert.deepEqual(scopes, { players: ["players:moderate", "players:read"] });
});

test("normalizeScopes deduplicates and sorts a list", () => {
  const scopes = normalizeScopes({ players: ["players:read", "players:moderate", "players:read"] });
  assert.deepEqual(scopes.players, ["players:moderate", "players:read"]);
});

test("a list that survives nothing becomes None, never a level", () => {
  // Same drop-rather-than-coerce rule the level form follows: an unrecognised
  // grant must not fall back to read.
  assert.deepEqual(normalizeScopes({ players: [] }), {});
  assert.deepEqual(normalizeScopes({ players: ["nonsense"] }), {});
  assert.deepEqual(normalizeScopes({ players: ["bases:read"] }), {});
});

test("normalizeScopes strips write actions from a write-denied namespace", () => {
  assert.deepEqual(normalizeScopes({ updates: ["updates:read", "updates:apply"] }), { updates: ["updates:read"] });
  // Nothing but writes leaves nothing, so the namespace drops entirely.
  assert.deepEqual(normalizeScopes({ updates: ["updates:apply"] }), {});
});

test("normalizeScopes drops a list on a denied namespace", () => {
  assert.deepEqual(normalizeScopes({ database: ["database:read"], settings: ["settings:read"] }), {});
});

test("normalizeScopes does not collapse a full list into a level", () => {
  // Equivalent today, but NOT the same going forward: a level auto-covers
  // actions added later, a list does not. Collapsing would silently widen the
  // key at the next release.
  const all = grantableActions("logs");
  const scopes = normalizeScopes({ logs: all });
  assert.ok(Array.isArray(scopes.logs), "a complete list must stay a list");
  assert.deepEqual(scopes.logs, [...all].sort());
});

test("a list is stored as given, so a later action is NOT auto-covered", () => {
  // The documented trade-off, asserted rather than described. A level covers a
  // hypothetical new read action; a list does not.
  const level = { scopes: { players: "read" } };
  const list = { scopes: { players: ["players:read"] } };
  const futureReadAction = "players:vitals:read";
  assert.equal(isReadAction(futureReadAction), true, "precondition: this is read-shaped");
  assert.equal(keyAllows(level, futureReadAction), true, "a level covers a new read action");
  assert.equal(keyAllows(list, futureReadAction), false, "a list does not");
});

// ---- Round-tripping through the store ----

test("a key created with an action list authenticates against exactly it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-keys-actions-"));
  try {
    const store = createApiKeyStore({ file: join(dir, "api-keys.json") });
    const { key } = await store.create({ name: "narrow", scopes: { players: ["players:read", "players:moderate"] } });
    assert.deepEqual(key.scopes.players, ["players:moderate", "players:read"]);
    const stored = store.get(key.id);
    assert.equal(store.allows(stored, "players:moderate"), true);
    assert.equal(store.allows(stored, "players:reset"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the scopes a key hands back cannot alias the stored grant", async () => {
  // publicKey copies one level deeper than a spread now that a value may be an
  // array; without that, mutating what you got back would edit the live key.
  const dir = mkdtempSync(join(tmpdir(), "api-keys-alias-"));
  try {
    const store = createApiKeyStore({ file: join(dir, "api-keys.json") });
    const { key } = await store.create({ name: "alias", scopes: { players: ["players:read"] } });
    key.scopes.players.push("players:reset");
    const reread = store.get(key.id);
    assert.deepEqual(reread.scopes.players, ["players:read"], "the stored grant was mutated from outside");
    assert.equal(store.allows(reread, "players:reset"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("updating scopes replaces wholesale for lists too", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-keys-update-"));
  try {
    const store = createApiKeyStore({ file: join(dir, "api-keys.json") });
    const { key } = await store.create({ name: "swap", scopes: { players: ["players:read", "players:moderate"] } });
    const updated = await store.update(key.id, { scopes: { players: ["players:read"] } });
    assert.deepEqual(updated.scopes.players, ["players:read"]);
    assert.equal(store.allows(store.get(key.id), "players:moderate"), false);
    // And a list can be swapped back to a level.
    const relevelled = await store.update(key.id, { scopes: { players: "read" } });
    assert.equal(relevelled.scopes.players, "read");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every action in the catalog is grantable by name", () => {
  // Guards the list form against a namespace whose actions cannot be named --
  // e.g. if grantableActions ever stopped including the write bucket.
  for (const entry of scopeCatalog()) {
    const grantable = grantableActions(entry.namespace);
    for (const action of [...entry.readActions, ...entry.writeActions]) {
      assert.ok(grantable.includes(action), `${action} is in the catalog but not grantable`);
      assert.equal(keyAllows({ scopes: { [entry.namespace]: [action] } }, action), true, action);
    }
  }
});

// Levels deliberately auto-cover actions added later. That is right for a
// namespace whose blast radius is stable, and wrong for `backups`, which grew
// from "database dumps" to include an archive of runtime/secrets and
// iam-policies.json. Without LEVEL_EXCLUDED_ACTIONS, every key already stored
// as { "backups": "write" } gained whole-host takeover on upgrade, with no
// re-save and nothing for the operator to review.
test("a stored write level does not reach the whole-host backup actions", () => {
  for (const action of ["backups:download-system", "backups:import-system", "backups:restore-system", "backups:set-system-passphrase", "backups:import-transfer"]) {
    assert.equal(scopeAllowsAction("backups", "write", action), false, `write must not cover ${action}`);
    assert.equal(scopeAllowsAction("backups", "read", action), false, `read must not cover ${action}`);
  }
});

test("a stored bases write level does not reach any base-backup transfer or delete action", () => {
  for (const action of ["bases:import-backup", "bases:edit-backup", "bases:export-backup", "bases:delete-backup"]) {
    assert.equal(scopeAllowsAction("bases", "write", action), false, `write must not cover ${action}`);
    assert.equal(scopeAllowsAction("bases", "read", action), false, `read must not cover ${action}`);
    assert.equal(scopeAllowsAction("bases", [action], action), true);
  }
  // Listing stays under bases:read.
  assert.equal(scopeAllowsAction("bases", "read", "bases:read"), true);
});

test("a stored vehicles write level does not reach the stored-vehicle delete", () => {
  // vehicles:delete (junk vehicles) stays covered by the level; taking a
  // recoverable vehicle away from a player has to be named.
  assert.equal(scopeAllowsAction("vehicles", "write", "vehicles:stored-delete"), false);
  assert.equal(scopeAllowsAction("vehicles", "read", "vehicles:stored-delete"), false);
  assert.equal(scopeAllowsAction("vehicles", ["vehicles:stored-delete"], "vehicles:stored-delete"), true);
  assert.equal(scopeAllowsAction("vehicles", "write", "vehicles:delete"), true);
  assert.equal(keyAllows({ scopes: { vehicles: "write" } }, "vehicles:stored-delete"), false);
  // The route needs both actions, so the explicit list has to carry both.
  const explicit = { scopes: { vehicles: ["vehicles:delete", "vehicles:stored-delete"] } };
  assert.equal(keyAllows(explicit, "vehicles:stored-delete"), true);
  assert.equal(keyAllows(explicit, "vehicles:delete"), true);
  assert.equal(keyAllows({ scopes: { vehicles: ["vehicles:stored-delete"] } }, "vehicles:delete"), false);
});

// Tightened during the 2026-09-21 upstream rebase: these (now four, with set-system-passphrase) were originally
// LEVEL_EXCLUDED_ACTIONS-only (unreachable via a level, but grantable by naming
// them explicitly). Reconciling this list with policy.js's CROWN_JEWEL_DENY_ACTIONS
// (upstream PR #201/#202 review requirement -- these three must stay owner-only
// and excluded from API-key access) added them there too, which
// scopeAllowsAction() checks FIRST and unconditionally -- so naming them
// explicitly no longer works either. LEVEL_EXCLUDED_ACTIONS is now redundant for
// these three specifically (isCrownJewelAction() already excludes them from the
// catalog entirely) but is left in place since other, non-crown-jewel actions
// could use the same level-exclusion mechanism in the future.
test("the excluded actions cannot be granted at all, even by naming them", () => {
  for (const action of ["backups:download-system", "backups:import-system", "backups:restore-system", "backups:set-system-passphrase", "backups:import-transfer"]) {
    assert.equal(scopeAllowsAction("backups", [action], action), false, `an explicit grant of ${action} must still be refused -- it is owner-only`);
  }
  // The database download is not owner-only: a key can hold it, but only when
  // an operator names it explicitly (no level grants it).
  assert.equal(scopeAllowsAction("backups", ["backups:download-database"], "backups:download-database"), true);
  assert.equal(scopeAllowsAction("backups", "write", "backups:download-database"), false);
});

test("the rest of the backups namespace is untouched by the exclusion", () => {
  for (const action of ["backups:create", "backups:create-system", "backups:delete-system"]) {
    assert.equal(scopeAllowsAction("backups", "write", action), true, `write should still cover ${action}`);
  }
  assert.equal(scopeAllowsAction("backups", "read", "backups:read"), true);
});

// Every excluded action must be a real one, or the exclusion is decorative --
// the same trap policy.js guards with unknownActions().
test("every level-excluded action is a real action", () => {
  const known = allKnownActions();
  for (const action of LEVEL_EXCLUDED_ACTIONS) {
    assert.ok(known.has(action), `${action} is not in the action catalog`);
  }
});

// Regression coverage for the action-level key deny (found in an independent
// review of the v1.4.4 merge). Because a key session is synthesized as tier "owner", the
// policy engine is a no-op for keys and KEY_DENIED_ACTIONS is the SOLE barrier
// on these actions -- an empty set or a dropped keyAllows() line ships green
// otherwise. Both halves matter: keyAllows() (enforcement) AND scopeCatalog()
// (the UI would otherwise offer the grant).

const CREDENTIAL_AND_DESTRUCTIVE = [
  "server:write-credentials", // Funcom token + server IP
  "backups:restore",          // overwrite the whole live DB + adopt its identity
  "backups:import",           // stage an untrusted backup for that overwrite
  "backups:delete",           // destroy the recovery path
];

test("credential/identity/whole-DB actions are action-denied to every key, even with the namespace write scope", () => {
  for (const action of CREDENTIAL_AND_DESTRUCTIVE) {
    const ns = action.split(":")[0];
    for (const level of ["read", "write"]) {
      assert.equal(keyAllows({ scopes: { [ns]: level } }, action), false,
        `a key with ${ns}: ${level} reached ${action}`);
    }
  }
  // ...but the namespace stays usable for its safe operations.
  assert.equal(keyAllows({ scopes: { server: "write" } }, "server:write-config"), true);
  assert.equal(keyAllows({ scopes: { backups: "write" } }, "backups:create"), true);
  assert.equal(keyAllows({ scopes: { backups: "write" } }, "backups:write-config"), true);
});

test("action-denied capabilities are absent from the grantable scope catalog", () => {
  const byNs = new Map(scopeCatalog().map((e) => [e.namespace, e]));
  for (const action of CREDENTIAL_AND_DESTRUCTIVE) {
    const ns = action.split(":")[0];
    const entry = byNs.get(ns);
    assert.ok(entry && !entry.writeActions.includes(action) && !entry.readActions.includes(action),
      `${action} is offered as a grantable ${ns} scope`);
  }
});

test("KEY_DENIED_ACTIONS is not silently empty", () => {
  for (const action of CREDENTIAL_AND_DESTRUCTIVE) {
    assert.ok(KEY_DENIED_ACTIONS.has(action), `${action} missing from KEY_DENIED_ACTIONS`);
  }
});
