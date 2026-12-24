import assert from "node:assert/strict";
import test from "node:test";
import { actionForRoute } from "../src/actions.js";
import { evaluate } from "../src/policy.js";

test("Discord Bot settings routes resolve to the expected actions", () => {
  // The state read back includes the role IDs of every tier and the token
  // status, so it has its own owner-only action.
  assert.equal(actionForRoute("/api/settings/discord-bot", "GET"), "settings:discord-bot-read");
  assert.equal(actionForRoute("/api/settings/discord-bot/enable", "POST"), "updates:apply");
  assert.equal(actionForRoute("/api/settings/discord-bot/role-ids", "POST"), "updates:apply");
  assert.equal(actionForRoute("/api/settings/discord-bot/regenerate-token", "POST"), "settings:discord-bot-regenerate-token");
  // The restart trigger is split out of /enable and /role-ids -- same
  // action as both.
  assert.equal(actionForRoute("/api/settings/discord-bot/restart", "POST"), "updates:apply");
  // Disable is owner-only, same tier restriction as regenerate-token, via
  // its own distinct action name.
  assert.equal(actionForRoute("/api/settings/discord-bot/disable", "POST"), "settings:discord-bot-disable");
});

// policy.js's CROWN_JEWEL_DENY_ACTIONS list includes
// "updates:apply"/"updates:fix"/"updates:repair" as owner-only, explicitly
// denied to admin -- a deliberate, strict security posture, not something to
// loosen. Concretely, admin cannot enable the Discord adapter, edit its role
// IDs or trigger its restart (all three routes resolve to updates:apply per
// the route-mapping test above) -- only
// owner can perform any write action in this feature, not just the two
// (regenerate-token, disable) that carry their own owner-only action.
test("admin cannot enable the Discord adapter (updates:apply is owner-only) and cannot regenerate its token either (settings:* denied)", () => {
  assert.equal(evaluate({ tier: "admin" }, "updates:apply"), false);
  assert.equal(evaluate({ tier: "admin" }, "settings:discord-bot-regenerate-token"), false);
});

test("admin cannot disable the Discord adapter (settings:* denied, same as regenerate-token)", () => {
  assert.equal(evaluate({ tier: "admin" }, "settings:discord-bot-disable"), false);
});

test("only the owner can read the Discord Bot settings state", () => {
  for (const tier of ["admin", "moderator", "player"]) {
    assert.equal(evaluate({ tier }, "settings:discord-bot-read"), false, tier);
  }
  assert.equal(evaluate({ tier: "owner" }, "settings:discord-bot-read"), true);
});

test("owner can do both", () => {
  assert.equal(evaluate({ tier: "owner" }, "updates:apply"), true);
  assert.equal(evaluate({ tier: "owner" }, "settings:discord-bot-regenerate-token"), true);
});

test("owner can disable the Discord adapter", () => {
  assert.equal(evaluate({ tier: "owner" }, "settings:discord-bot-disable"), true);
});
