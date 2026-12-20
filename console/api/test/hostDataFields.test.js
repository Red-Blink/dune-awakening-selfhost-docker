import test from "node:test";
import assert from "node:assert/strict";

import { bodyForHostView, setupConfigForViewer } from "../src/hostDataView.js";

const OWNER = { tier: "owner" };
const NOT_OWNER = [{ tier: "admin" }, { tier: "moderator" }, { tier: "player" }, { tier: "owner", apiKeyId: "key-1" }];

test("the install directory is not sent below the Owner, in the setup state or the settings", () => {
  const body = { config: { appName: "Dune", repoRoot: "/srv/dune-stack", port: 8080 }, files: { env: true } };
  for (const session of NOT_OWNER) {
    const shown = bodyForHostView(session, body);
    assert.deepEqual(shown.config, { appName: "Dune", port: 8080 });
    assert.deepEqual(shown.files, { env: true });
  }
  assert.equal(bodyForHostView(OWNER, body), body);
  assert.equal(body.config.repoRoot, "/srv/dune-stack", "the original body is not changed");
});

test("a settings path is shown as a file name, and the settings themselves are kept", () => {
  const body = { settings: { maxCharacters: 3 }, path: "/home/dune/stack/runtime/generated/director-character-transfer.ini", customized: true };
  const shown = bodyForHostView({ tier: "admin" }, body);
  assert.equal(shown.path, "director-character-transfer.ini");
  assert.deepEqual(shown.settings, { maxCharacters: 3 });
  assert.equal(shown.customized, true);
});

test("an error body names the file that could not be opened, not the directory it is in", () => {
  const body = { error: "ENOENT: no such file or directory, open '/opt/dune/runtime/generated/catalog/items.json'" };
  assert.deepEqual(bodyForHostView({ tier: "admin" }, body), { error: "ENOENT: no such file or directory, open 'items.json'" });
  const python = { error: "python3: can't open file '/home/dune/stack/scripts/user-engine.py': [Errno 2] No such file or directory" };
  assert.match(bodyForHostView({ tier: "admin" }, python).error, /can't open file 'user-engine\.py': \[Errno 2\]/);
});

test("text fields that carry no host path are left as they are", () => {
  const body = { error: "Select a .backup file to import.", reason: "Your character hasn't entered the world yet.", rows: [{ path: "/api/server/status", message: "hi" }] };
  assert.equal(bodyForHostView({ tier: "admin" }, body), body);
});

test("a nested error in a list entry is scrubbed", () => {
  const body = { results: [{ id: 1, ok: false, error: "cannot read /var/lib/dune/data/x.json" }, { id: 2, ok: true }] };
  const shown = bodyForHostView({ tier: "admin" }, body);
  assert.equal(shown.results[0].error, "cannot read x.json");
  assert.equal(shown.results[1], body.results[1]);
});

test("the setup config has no install directory and no bound host address below the Owner", () => {
  const config = { appName: "Dune", repoRoot: "/srv/dune-stack", host: "192.168.77.88", port: 8080 };
  for (const session of [{ tier: "admin" }, { tier: "moderator" }, { tier: "owner", apiKeyId: "key-1" }]) assert.deepEqual(setupConfigForViewer(session, config), { appName: "Dune", port: 8080 });
  // A Player and a request with no session get the port numbers no more than the host (#1802).
  for (const session of [{ tier: "player" }, undefined, {}]) assert.deepEqual(setupConfigForViewer(session, config), { appName: "Dune" });
  assert.equal(setupConfigForViewer(OWNER, config), config);
});

test("an install directory under another key name is cut by its value, not its key", () => {
  const body = {
    dir: "/srv/dune-stack/runtime", file: "/srv/dune-stack/runtime/generated/x.env", root: "/opt/dune", installDir: "/srv/dune-stack", installDirectory: "/srv/dune-stack",
    where: { logDirectory: "/var/log/dune/game", rel: "runtime/generated/battlegroup.env" }, keep: "RUNNING", port: 8080
  };
  const shown = JSON.stringify(bodyForHostView({ tier: "admin" }, body));
  for (const value of ["/srv", "/opt", "/var/log", "runtime/generated"]) assert.ok(!shown.includes(value), `${value} survived: ${shown}`);
  assert.match(shown, /"keep":"RUNNING"/);
  assert.match(shown, /"port":8080/);
  assert.equal("installDir" in JSON.parse(shown), false);
});
