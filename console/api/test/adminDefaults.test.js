import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_POLICIES, allKnownActions, evaluate, loadPolicies, setPolicies } from "../src/policy.js";

// The shipped Admin tier follows upstream main wherever main's tests or documents pin it, and keeps this
// stack's owner-only hardening everywhere else. Each action is checked on its own so a regression names it.
const __dirname = dirname(fileURLToPath(import.meta.url));
const owner = { version: 1, tier: "owner", statements: [{ Effect: "Allow", Action: "*" }] };
const withTier = (tier, statements) => ({ owner, [tier]: { version: 1, tier, statements } });
const restoreDefaults = () => loadPolicies(join(__dirname, "__no_such_repo_root__"));
const shipped = (tier, action) => evaluate({ tier }, action, DEFAULT_POLICIES);

// Admin held each of these on main; actionSplits, giveFillAddAccess, baseBackups, databaseQueryAuthz and policy
// tests there pin them.
const ADMIN_KEEPS = [
  "bases:add-item", "bases:give-item", "bases:fill-item", "storage:mutate",
  "players:give-item", "players:grant", "players:reset", "players:delete-item", "players:edit-item",
  "players:repair", "players:recover", "players:unclassified", "players:configure-list",
  "bases:import-backup", "bases:edit-backup", "bases:delete-backup", "bases:export-backup", "bases:write-config",
  "database:query", "database:export",
  "guilds:membership", "guilds:rank", "guilds:disband"
];

for (const action of ADMIN_KEEPS) {
  test(`the shipped Admin tier holds ${action}, as on upstream main`, () => {
    assert.equal(shipped("admin", action), true);
    // Moderator and Player never held it.
    assert.equal(shipped("moderator", action), false, `moderator ${action}`);
    assert.equal(shipped("player", action), false, `player ${action}`);
  });
}

test("owner and the shipped Admin tier reach every players: and guilds: action", () => {
  for (const action of [...allKnownActions()].filter((a) => /^(players|guilds):/.test(a))) {
    assert.equal(shipped("owner", action), true, `owner ${action}`);
    assert.equal(shipped("admin", action), true, `admin ${action}`);
  }
});

test("Moderator holds read plus kick-all among the players: actions, and Player only read", () => {
  const players = [...allKnownActions()].filter((a) => a.startsWith("players:"));
  assert.deepEqual(players.filter((a) => shipped("moderator", a)).sort(), ["players:kick-all", "players:read"]);
  assert.deepEqual(players.filter((a) => shipped("player", a)).sort(), ["players:read"]);
});

// The hardening this stack adds that main does not pin stays: Admin does not hold these.
const ADMIN_STILL_DENIED = [
  "settings:write", "server:write-credentials",
  "updates:apply", "updates:fix", "updates:repair",
  "backups:restore", "backups:import", "backups:delete",
  "backups:download-system", "backups:import-system", "backups:restore-system", "backups:set-system-passphrase", "backups:import-transfer",
  "database:execute", "database:mutate", "database:write-config",
  "addons:install", "addons:update", "addons:bridge", "setup:write",
  "carepackage:grant", "carepackage:scan", "carepackage:write-config",
  "exchange:market-write", "admin:transfer-settings:write"
];
for (const action of ADMIN_STILL_DENIED) {
  test(`the shipped Admin tier still does not hold ${action}`, () => {
    assert.equal(shipped("admin", action), false);
  });
}

test("a saved Admin policy may grant what the shipped Admin holds, not the rest of the owner-only list", () => {
  assert.equal(setPolicies(withTier("admin", [{ Effect: "Allow", Action: ["players:*", "bases:*", "storage:*", "database:read", "database:query"] }])).ok, true);
  const refused = setPolicies(withTier("admin", [{ Effect: "Allow", Action: ["carepackage:read", "carepackage:*"] }]));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /carepackage:/);
  assert.equal(setPolicies(withTier("admin", [{ Effect: "Allow", Action: ["updates:apply"] }])).ok, false);
  restoreDefaults();
});

test("the same save is refused for Moderator and Player: the Admin allowance is Admin's alone", () => {
  for (const tier of ["moderator", "player"]) {
    for (const action of ["players:give-item", "bases:give-item", "storage:mutate", "database:query"]) {
      const result = setPolicies(withTier(tier, [{ Effect: "Allow", Action: [action] }]));
      assert.equal(result.ok, false, `${tier} ${action}`);
    }
  }
  restoreDefaults();
});
