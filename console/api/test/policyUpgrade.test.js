// What a stored policy file written for an earlier release may grant after an
// update.
//
// fixtures/policy-v1.4.70.json holds policy files in the shape v1.4.70 stored,
// each with the action set every tier had when v1.4.70 itself loaded it, and
// v1.4.70's action catalog.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { allKnownActions, evaluate, getAllPolicies, isOwnerOnlyAction, loadPolicies, matchAction, resolveAllowedActions, setPolicies, DEFAULT_POLICIES } from "../src/policy.js";

const released = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/policy-v1.4.70.json", import.meta.url)), "utf8"));
const releasedCatalog = new Set(released.catalog);
const LOWER_TIERS = ["admin", "moderator", "player"];

function withPolicyFile(content, run) {
  const root = mkdtempSync(join(tmpdir(), "policy-upgrade-"));
  const file = join(root, "runtime", "generated", "iam-policies.json");
  mkdirSync(join(root, "runtime", "generated"), { recursive: true });
  if (content !== null) writeFileSync(file, content, { mode: 0o644 });
  const lines = [];
  const { warn, log } = console;
  console.warn = (message) => lines.push(String(message));
  console.log = (message) => lines.push(String(message));
  try {
    return run({ root, file, lines });
  } finally {
    console.warn = warn;
    console.log = log;
    rmSync(root, { recursive: true, force: true });
    loadPolicies(join(tmpdir(), "policy-upgrade-no-such-dir"));
  }
}

const allowedFor = (tier) => [...resolveAllowedActions(tier)].sort();
const doc = (tier, ...statements) => ({ version: 1, tier, statements });
const allow = (...Action) => ({ Effect: "Allow", Action });
const deny = (...Action) => ({ Effect: "Deny", Action });

// Per variant, for admin, moderator and player.
const COUNTS = {
  // Admin keeps what the shipped Admin holds (the item Give, Fill and Add routes, the SQL console and export and every players: action it had stored); it gains four actions added since: admin:activity:read, admin:activity:configure, admin:restart-history:clear, vehicles:augment.
  "saved-defaults": [[121, 113], [17, 17], [13, 13]],
  "custom-admin": [[13, 12], [4, 4], [1, 1]],
  "wildcard-admin": [[11, 11], [4, 4], [1, 1]],
  "invalid-pattern": [[13, 12], [1, 1], [1, 1]]
};

for (const name of Object.keys(released.variants)) {
  test(`updating a v1.4.70 policy file (${name}) gives each tier what it had, less the owner-only actions`, () => {
    const { policies, actions: before } = released.variants[name];
    const original = JSON.stringify(policies);
    withPolicyFile(original, ({ root, file }) => {
      loadPolicies(root);
      const current = allKnownActions();
      for (const tier of LOWER_TIERS) {
        const after = allowedFor(tier);
        const kept = before[tier].filter((action) => current.has(action) && !isOwnerOnlyAction(tier, action));
        assert.deepEqual(after.filter((action) => releasedCatalog.has(action)), kept, `${tier}: actions carried over`);
        for (const action of after.filter((entry) => !releasedCatalog.has(entry))) {
          assert.equal(isOwnerOnlyAction(tier, action), false, `${tier}: ${action} is owner-only`);
          const patterns = policies[tier].statements.filter((s) => s.Effect === "Allow").flatMap((s) => s.Action);
          assert.ok(patterns.some((pattern) => matchAction(pattern, action)), `${tier}: nothing stored grants ${action}`);
        }
      }
      assert.equal(evaluate({ tier: "owner" }, "settings:read"), true);
      assert.equal(evaluate({ tier: "owner" }, "settings:write"), true);

      // [actions under v1.4.70, actions after the update]
      assert.deepEqual(LOWER_TIERS.map((tier) => [before[tier].length, allowedFor(tier).length]), COUNTS[name]);
      if (name === "invalid-pattern") {
        assert.equal(readFileSync(file, "utf8"), original, "a file that fails validation is not rewritten");
      }
    });
  });
}

test("a stored tier that reaches owner-only actions is denied exactly those", () => {
  const { policies } = released.variants["custom-admin"];
  withPolicyFile(JSON.stringify(policies), ({ root, file }) => {
    const result = loadPolicies(root);
    const denied = ["settings:read"];
    assert.deepEqual(result.narrowedTiers.map(({ tier, actions }) => [tier, [...actions].sort()]), [["admin", denied]]);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(stored.admin.statements.slice(0, -1), policies.admin.statements);
    assert.equal(stored.admin.statements.at(-1).Effect, "Deny");
    assert.deepEqual(stored.moderator, policies.moderator);
    assert.deepEqual(stored.player, policies.player);
  });
});

test("an unreadable Allow entry is dropped and the rest of every tier stays as stored", () => {
  const { policies } = released.variants["invalid-pattern"];
  withPolicyFile(JSON.stringify(policies), ({ root, lines }) => {
    const result = loadPolicies(root);
    assert.equal(result.source, "partial");
    assert.equal(result.invalid, true);
    assert.deepEqual(allowedFor("moderator"), ["server:read"]);
    assert.deepEqual(allowedFor("player"), ["players:read"]);
    assert.equal(evaluate({ tier: "admin" }, "backups:create"), true);
    assert.equal(evaluate({ tier: "admin" }, "server:stop"), false);
    assert.equal(evaluate({ tier: "admin" }, "database:query"), true, "the shipped Admin holds the SQL console");
    assert.match(lines.join("\n"), /failed validation/);
    assert.match(lines.join("\n"), /Players:Read/);
  });
});

const READABLE_ADMIN = doc("admin", allow("server:read"));
const owner = doc("owner", allow("*"));
const unreadableModerators = {
  "a Deny with an unreadable pattern": doc("moderator", allow("players:*"), deny("Players:Moderate")),
  "an unknown effect": doc("moderator", allow("players:read"), { Effect: "deny", Action: ["players:read"] }),
  "a Deny without actions": doc("moderator", allow("players:read"), { Effect: "Deny", NotAction: ["players:read"] }),
  "a statement that is not an object": doc("moderator", allow("players:read"), "Deny players:*"),
  "a null statement": doc("moderator", allow("players:read"), null),
  "statements that are not a list": { version: 1, tier: "moderator", statements: allow("players:read") },
  "a document naming another tier": doc("admin", allow("players:read")),
  "a null document": null
};

for (const [label, moderator] of Object.entries(unreadableModerators)) {
  test(`a stored tier with ${label} gets nothing; the other tiers keep their own`, () => {
    const content = JSON.stringify({ owner, admin: READABLE_ADMIN, moderator });
    withPolicyFile(content, ({ root, file, lines }) => {
      assert.equal(loadPolicies(root).invalid, true);
      assert.deepEqual(allowedFor("moderator"), []);
      assert.deepEqual(allowedFor("admin"), ["server:read"]);
      assert.deepEqual(allowedFor("player"), []);
      assert.equal(evaluate({ tier: "owner" }, "settings:write"), true);
      assert.equal(readFileSync(file, "utf8"), content);
      assert.match(lines.join("\n"), /"moderator" has no permissions/);
    });
  });
}

for (const [label, content] of [
  ["is not JSON", "{ not json"],
  ["holds a list", "[]"],
  ["holds null", "null"],
  ["is an empty object", "{}"]
]) {
  test(`a policy file that ${label} leaves lower tiers with nothing and the owner able to repair it`, () => {
    withPolicyFile(content, ({ root, file }) => {
      assert.equal(loadPolicies(root).invalid, true);
      for (const tier of LOWER_TIERS) assert.deepEqual(allowedFor(tier), []);
      assert.deepEqual(getAllPolicies().owner, DEFAULT_POLICIES.owner);

      const repaired = { ...getAllPolicies(), player: doc("player", allow("server:read")) };
      assert.equal(setPolicies(repaired, root).ok, true);
      assert.deepEqual(allowedFor("player"), ["server:read"]);
      assert.notEqual(readFileSync(file, "utf8"), content);
    });
  });
}

test("an unknown tier name is ignored without changing the other tiers", () => {
  withPolicyFile(JSON.stringify({ owner, admin: READABLE_ADMIN, superuser: doc("superuser", allow("*")) }), ({ root, lines }) => {
    assert.equal(loadPolicies(root).invalid, true);
    assert.deepEqual(allowedFor("admin"), ["server:read"]);
    assert.deepEqual(allowedFor("moderator"), []);
    assert.equal(evaluate({ tier: "superuser" }, "server:read"), false);
    assert.match(lines.join("\n"), /"superuser" is not a recognised tier/);
  });
});
