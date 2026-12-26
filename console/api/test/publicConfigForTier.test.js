// #1802: what the sign-in state route returns for each signed-in tier.
import test from "node:test";
import assert from "node:assert/strict";

import { publicConfig, publicConfigForSession, publicConfigForTier } from "../src/config.js";

const config = {
  appName: "Console", version: "v1.0.0", qaPreviewSha: "", staticDir: "/nonexistent-static-dir",
  repoRoot: "/srv/example/install", host: "10.1.2.3", port: 8088, ports: { postgres: 15432 },
  authDisabled: false, adminPasswordEnvManaged: false, discordOAuthClientSecretEnvManaged: false, secureCookies: false,
  allowHostBootstrap: false, mockMode: false, consoleAccessReviewRequired: false, consoleTotpEnabled: false,
  discordOAuthConfigured: true, discordOAuthAppConfigured: true, discordOAuthDisabled: false
};

test("the Owner and the Owner's own two-factor setup session (tier enroll, scope enroll or resetup) get the whole object", () => {
  assert.deepEqual(publicConfigForTier(config, "owner"), publicConfig(config));
  assert.deepEqual(publicConfigForTier(config, "enroll"), publicConfig(config));
  for (const session of [{ tier: "enroll" }, { tier: "enroll", scope: "enroll" }, { tier: "enroll", scope: "resetup" }]) {
    assert.deepEqual(publicConfigForSession(config, session), publicConfig(config), JSON.stringify(session));
  }
});

test("a missing or unknown tier is the lowest tier, never the Owner", () => {
  for (const tier of [undefined, null, "", "visitor", "OWNER", 7]) {
    const view = publicConfigForTier(config, tier);
    for (const key of ["repoRoot", "host", "port", "ports"]) assert.equal(key in view, false, `${String(tier)}: ${key}`);
  }
});

test("an API key is not the Owner whatever tier it carries; no session is the lowest tier", () => {
  const key = publicConfigForSession(config, { tier: "owner", apiKeyId: "key-1" });
  assert.equal("repoRoot" in key, false);
  assert.equal("host" in key, false);
  assert.deepEqual(key.ports, config.ports);
  for (const session of [undefined, null, {}]) {
    const view = publicConfigForSession(config, session);
    for (const k of ["repoRoot", "host", "port", "ports"]) assert.equal(k in view, false, `${JSON.stringify(session)}: ${k}`);
  }
  assert.deepEqual(publicConfigForSession(config, { tier: "owner" }), publicConfig(config));
  assert.deepEqual(publicConfigForSession(config, { tier: "owner", scope: "enroll" }), publicConfig(config));
});

test("Admin and Moderator get no install directory and no host, but keep what Server Control draws", () => {
  for (const tier of ["admin", "moderator"]) {
    const view = publicConfigForTier(config, tier);
    assert.equal("repoRoot" in view, false, tier);
    assert.equal("host" in view, false, tier);
    assert.deepEqual(view.ports, config.ports, tier);
    assert.equal(view.port, 8088, tier);
    assert.equal(view.version, "v1.0.0", tier);
    assert.equal(view.appName, "Console", tier);
  }
});

test("a Player gets the name, version and flags only", () => {
  const view = publicConfigForTier(config, "player");
  for (const key of ["repoRoot", "host", "port", "ports"]) assert.equal(key in view, false, key);
  assert.equal(view.version, "v1.0.0");
  assert.equal(view.discordOAuthConfigured, true);
  assert.equal(JSON.stringify(view).includes("/srv/example/install"), false);
  assert.equal(JSON.stringify(view).includes("10.1.2.3"), false);
});

test("an unknown tier is treated like a Player, not like the Owner", () => {
  const view = publicConfigForTier(config, "visitor");
  assert.equal("repoRoot" in view, false);
  assert.equal("ports" in view, false);
});
