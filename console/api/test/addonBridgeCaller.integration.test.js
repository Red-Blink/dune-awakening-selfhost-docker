// The add-on bridge acts with the add-on's approved permissions, so the signed-in
// caller must also hold the matching console action for each one.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_POLICIES } from "../src/policy.js";
import { api, getFreePort, login, readGeneratedPassword, startConsole, stopProcess, waitForHealth } from "../test-support/consoleHarness.js";

const PERMISSIONS = ["files:addon-data", "database:read", "database:write", "players:read"];

function seed(tempDir, deniedToOwner) {
  const addonDir = join(tempDir, "runtime", "addons", "installed", "demo-addon");
  mkdirSync(join(addonDir, "web"), { recursive: true });
  mkdirSync(join(tempDir, "runtime", "generated"), { recursive: true });
  writeFileSync(join(addonDir, "addon.json"), JSON.stringify({
    schemaVersion: 1, id: "demo-addon", name: "Demo", version: "1.0.0", type: "ui",
    entry: { path: "web/index.html" }, permissions: PERMISSIONS
  }));
  writeFileSync(join(tempDir, "runtime", "addons", "state.json"), JSON.stringify({
    "demo-addon": { enabled: true, approvedPermissions: PERMISSIONS }
  }));
  const policies = structuredClone(DEFAULT_POLICIES);
  policies.owner.statements.push({ Effect: "Deny", Action: deniedToOwner });
  writeFileSync(join(tempDir, "runtime", "generated", "iam-policies.json"), JSON.stringify(policies));
}

test("a bridge call is refused when the caller lacks the console action matching the add-on permission", async () => {
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "addon-bridge-caller-"));
  seed(tempDir, ["database:query", "database:execute", "players:read"]);
  const consoleProc = startConsole(port, tempDir, { ADMIN_MOCK_MODE: "1" });
  try {
    await waitForHealth(port, 20000, consoleProc.logs);
    const session = await login(port, { password: readGeneratedPassword(tempDir) });
    const bridge = (body) => api(port, "/api/addons/installed/demo-addon/bridge", { cookie: session.cookie, csrf: session.csrf, body });

    for (const body of [
      { action: "database.query", query: "select 1" },
      { action: "database.execute", query: "update dune.example set value = 1" },
      { action: "players.summary.list" }
    ]) {
      const response = await bridge(body);
      const text = await response.text();
      assert.equal(response.status, 403, `${body.action}: ${text}`);
      assert.match(text, /does not have permission/);
    }
    // A permission that touches only the add-on's own data keeps working.
    const own = await bridge({ action: "addon.storage.list" });
    assert.equal(own.status, 200, await own.text());
  } finally {
    await stopProcess(consoleProc.child);
    rmSync(tempDir, { recursive: true, force: true });
  }
});
