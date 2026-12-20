// The config object of the sign-in state, the setup state and the settings, per tier. Two
// changes build it (#1802 in config.js: publicConfigForSession, #1800 in hostDataView.js:
// setupConfigForViewer) and they must give the same answer; this one file runs, unchanged,
// in the tree of either and asserts the same table.
import test from "node:test";
import assert from "node:assert/strict";

import * as configModule from "../src/config.js";

// hostDataView.js exists only in the tree of the host view change.
const hostView = await import("../src/hostDataView.js").catch(() => ({}));

const raw = {
  appName: "Console", version: "v1.0.0", qaPreviewSha: "", staticDir: "/nonexistent-static-dir",
  repoRoot: "/srv/example/install", host: "10.1.2.3", port: 8088, ports: { postgres: 15432 },
  authDisabled: false, adminPasswordEnvManaged: false, discordOAuthClientSecretEnvManaged: false, secureCookies: false,
  allowHostBootstrap: false, mockMode: false, consoleAccessReviewRequired: false, consoleTotpEnabled: false,
  discordOAuthConfigured: true, discordOAuthAppConfigured: true, discordOAuthDisabled: false
};
const full = configModule.publicConfig(raw);

// Whichever of the two helpers this tree has; both when it has both.
function views(session) {
  const out = [];
  if (typeof configModule.publicConfigForSession === "function") out.push(["publicConfigForSession", configModule.publicConfigForSession(raw, session)]);
  if (typeof hostView.setupConfigForViewer === "function") out.push(["setupConfigForViewer", hostView.setupConfigForViewer(session, full)]);
  return out;
}

test("this tree has a setup config helper to check", () => {
  assert.ok(views({ tier: "owner" }).length >= 1);
});

// The two-factor setup session is minted with the literal tier "enroll" (and scope "enroll", or "resetup" after
// a recovery code), after the Owner proved the password. The setup screen reads the port numbers from the
// state it gets (App.tsx), so this session keeps the whole object in both trees.
test("the Owner and the Owner's own two-factor setup session, whatever its tier or scope spelling, get the whole object", () => {
  for (const session of [{ tier: "owner" }, { tier: "owner", scope: "enroll" }, { tier: "enroll", scope: "enroll" }, { tier: "enroll", scope: "resetup" }, { tier: "enroll" }]) {
    for (const [name, view] of views(session)) assert.deepEqual(view, full, `${name} ${JSON.stringify(session)}`);
  }
});

test("Admin, Moderator and an API key get no install directory and no host, and keep the ports Server Control draws", () => {
  for (const session of [{ tier: "admin" }, { tier: "moderator" }, { tier: "owner", apiKeyId: "key-1" }]) {
    for (const [name, view] of views(session)) {
      const label = `${name} ${JSON.stringify(session)}`;
      assert.equal("repoRoot" in view, false, label);
      assert.equal("host" in view, false, label);
      assert.deepEqual(view.ports, raw.ports, label);
      assert.equal(view.port, raw.port, label);
      assert.equal(view.appName, "Console", label);
    }
  }
});

test("a Player, an unknown tier and no session get the name, version and flags only", () => {
  for (const session of [{ tier: "player" }, { tier: "visitor" }, { tier: "OWNER" }, {}, undefined, null]) {
    for (const [name, view] of views(session)) {
      const label = `${name} ${JSON.stringify(session)}`;
      for (const key of ["repoRoot", "host", "port", "ports"]) assert.equal(key in view, false, `${label}: ${key}`);
      assert.equal(view.version, "v1.0.0", label);
      assert.equal(JSON.stringify(view).includes("10.1.2.3"), false, label);
      assert.equal(JSON.stringify(view).includes("/srv/example/install"), false, label);
    }
  }
});

test("the two helpers agree on every session when a tree has both", () => {
  for (const session of [{ tier: "owner" }, { tier: "owner", scope: "enroll" }, { tier: "enroll", scope: "enroll" }, { tier: "owner", apiKeyId: "k" }, { tier: "admin" }, { tier: "moderator" }, { tier: "player" }, {}, undefined]) {
    const found = views(session);
    if (found.length === 2) assert.deepEqual(found[0][1], found[1][1], JSON.stringify(session));
  }
});
