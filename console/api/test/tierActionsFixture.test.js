import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tierActionsFile, tierActionsText } from "../scripts/export-tier-actions.mjs";

// The web tests read each tier's action list from this file instead of holding a copy.
test("the web tests' tier action lists match console/api/src/policy.js", () => {
  assert.equal(
    fs.readFileSync(tierActionsFile, "utf8"),
    tierActionsText(),
    "Run node console/api/scripts/export-tier-actions.mjs to update console/web/src/test/tierActions.json."
  );
});
