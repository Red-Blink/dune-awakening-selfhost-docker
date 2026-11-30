import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { BRIDGE_CALLER_ACTIONS, assertBridgeCaller } from "../src/addonBridgeAccess.js";
import { allKnownActions } from "../src/policy.js";

test("every bridge permission maps to known console actions, and an unmapped one is refused", () => {
  const known = allKnownActions();
  for (const actions of Object.values(BRIDGE_CALLER_ACTIONS)) {
    for (const action of actions) assert.ok(known.has(action), action);
  }
  assert.doesNotThrow(() => assertBridgeCaller({ tier: "owner" }, "database:write"));
  for (const tier of ["admin", "moderator", "player"]) {
    assert.throws(() => assertBridgeCaller({ tier }, "database:write"), { statusCode: 403 });
    assert.throws(() => assertBridgeCaller({ tier }, "admin:grant-items"), { statusCode: 403 });
  }
  assert.throws(() => assertBridgeCaller({ tier: "owner" }, "something:new"), { statusCode: 403 });
  assert.throws(() => assertBridgeCaller({ tier: "owner" }, "constructor"), { statusCode: 403 });
});

test("the bridge dispatchers never check the add-on's permission without the caller's", () => {
  const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const dispatchers = source.slice(source.indexOf("async function dispatchAddonBridgeAction("), source.indexOf("async function installedAddonsRoute()"));
  assert.ok(dispatchers.includes("bridgePermission(req, id, "));
  assert.doesNotMatch(dispatchers, /assertInstalledAddonPermission\(/);
});
