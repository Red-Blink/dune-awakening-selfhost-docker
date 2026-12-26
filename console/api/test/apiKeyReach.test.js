import test from "node:test";
import assert from "node:assert/strict";
import { keyAllows } from "../src/apiKeys.js";
import { KEY_DENIED_ACTIONS, KEY_DENIED_NAMESPACES, actionsByNamespace, grantableActions, namespaceOf, normalizeScopes, selectableNamespaces } from "../src/apiKeyScopes.js";
import { allKnownActions, isCrownJewelAction, isOwnerOnlyAction, resolveAllowedActions } from "../src/policy.js";

// An API key holds the scopes the operator gave it one by one. It reaches what it reached on upstream main;
// the tier model's owner-only crown-jewel set is for Discord sessions (Admin, Moderator, Player), not for keys.
// The only action-level key deny is KEY_DENIED_ACTIONS (credential writes, backups restore/import/delete),
// besides the denied namespaces and the interactive-only actions.

// The write-scoped actions that a key reached on main and lost on the tier stack (found by comparing
// the two trees' key catalogs): Market Board writes, Storage mutations, base and player item grants,
// Care Package operations and character-transfer settings.
const RESTORED = {
  exchange: ["exchange:market-write"],
  storage: ["storage:mutate"],
  bases: ["bases:add-item", "bases:fill-item", "bases:give-item"],
  players: ["players:delete-item", "players:edit-item", "players:give-item", "players:grant", "players:recover", "players:repair", "players:reset", "players:unclassified"],
  carepackage: ["carepackage:grant", "carepackage:scan", "carepackage:write-config"],
  admin: ["admin:transfer-settings:write"]
};

test("a key holding a write scope reaches the actions it reached on main, crown-jewel ones included", () => {
  for (const [namespace, actions] of Object.entries(RESTORED)) {
    const level = { scopes: { [namespace]: "write" } };
    const list = { scopes: { [namespace]: actions } };
    for (const action of actions) {
      assert.ok(actionsByNamespace().get(namespace)?.write.includes(action), `${action} is offered in the key scope catalog`);
      assert.ok(grantableActions(namespace).includes(action), `${action} is grantable`);
      assert.equal(keyAllows(level, action), true, `${action} through ${namespace}: write`);
      assert.equal(keyAllows(list, action), true, `${action} through an explicit list`);
      assert.deepEqual(normalizeScopes({ [namespace]: actions }), { [namespace]: [...actions].sort() }, `${action} survives saving a key`);
      assert.equal(keyAllows({ scopes: { [namespace]: "read" } }, action), false, `${action} is not a read`);
    }
  }
});

test("every crown-jewel action a key can be scoped to is reachable, except the key-denied ones", () => {
  let reached = 0;
  for (const action of allKnownActions()) {
    if (!isCrownJewelAction(action)) continue;
    const namespace = namespaceOf(action);
    // The widest key a person can hand out: the namespace's whole grantable list (some actions no level covers).
    const widest = { scopes: { [namespace]: grantableActions(namespace) } };
    if (KEY_DENIED_NAMESPACES.has(namespace) || KEY_DENIED_ACTIONS.has(action)) {
      assert.equal(keyAllows(widest, action), false, `${action} stays key-denied`);
      assert.equal(keyAllows({ scopes: { [namespace]: [action] } }, action), false, `${action} stays key-denied by name`);
    } else if (grantableActions(namespace).includes(action)) {
      assert.equal(keyAllows(widest, action), true, `${action} is offered to keys, so a key holding the scope reaches it`);
      reached += 1;
    }
  }
  assert.ok(reached >= Object.values(RESTORED).flat().length, `reached ${reached}`);
});

test("a stored write level still does not cover the actions only an explicit list grants", () => {
  for (const action of ["backups:download-system", "backups:set-system-passphrase", "backups:import-transfer"]) {
    assert.equal(keyAllows({ scopes: { backups: "write" } }, action), false, `a level must not reach ${action}`);
    assert.equal(keyAllows({ scopes: { backups: [action] } }, action), true, `naming ${action} reaches it, as on main`);
  }
  for (const action of ["backups:import-system", "backups:restore-system"]) {
    assert.equal(keyAllows({ scopes: { backups: [action] } }, action), false, `${action} is interactive-only`);
  }
});

test("a hand-edited key naming a credential or destructive backup action still cannot reach it", () => {
  const denied = ["server:write-credentials", "backups:restore", "backups:import", "backups:delete"];
  for (const action of denied) {
    const namespace = namespaceOf(action);
    assert.ok(KEY_DENIED_ACTIONS.has(action), `${action} is on the key deny list`);
    assert.equal(keyAllows({ scopes: { [namespace]: "write" } }, action), false, `${action} through a write level`);
    assert.equal(keyAllows({ scopes: { [namespace]: [action] } }, action), false, `${action} through a hand-edited list`);
    assert.ok(!grantableActions(namespace).includes(action), `${action} is not offered`);
  }
  for (const action of ["settings:write", "database:execute", "setup:write", "community:submit"]) {
    assert.equal(keyAllows({ scopes: { [namespaceOf(action)]: "write" } }, action), false, `${action}: its namespace is denied`);
  }
});

test("a tiered session keeps the crown-jewel protection: Moderator and Player cannot do the restored actions, Admin only those it holds", () => {
  const restored = Object.values(RESTORED).flat();
  for (const action of restored) assert.ok(isCrownJewelAction(action), `${action} is still a crown-jewel action`);
  for (const tier of ["admin", "moderator", "player"]) {
    const allowed = new Set(resolveAllowedActions(tier));
    for (const action of restored) {
      // The shipped Admin tier holds what upstream main's Admin held and its tests pin (adminDefaults.test.js).
      const adminHolds = tier === "admin" && !isOwnerOnlyAction("admin", action);
      assert.equal(allowed.has(action), adminHolds, `${tier} ${action}`);
    }
  }
  for (const action of ["exchange:market-write", "carepackage:grant", "carepackage:scan", "carepackage:write-config", "admin:transfer-settings:write"]) {
    assert.equal(new Set(resolveAllowedActions("admin")).has(action), false, `admin ${action}`);
  }
  assert.equal(new Set(resolveAllowedActions("owner")).has("exchange:market-write"), true);
});
