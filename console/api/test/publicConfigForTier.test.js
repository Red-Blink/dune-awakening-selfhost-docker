// #1802: what the sign-in state route returns for each signed-in tier.
import test from "node:test";
import assert from "node:assert/strict";

import { publicConfig, publicConfigForTier } from "../src/config.js";

const config = {
  appName: "Console", version: "v1.0.0", qaPreviewSha: "", staticDir: "/nonexistent-static-dir",
  repoRoot: "/srv/example/install", host: "10.1.2.3", port: 8088, ports: { postgres: 15432 },
  authDisabled: false, adminPasswordEnvManaged: false, discordOAuthClientSecretEnvManaged: false, secureCookies: false,
  allowHostBootstrap: false, mockMode: false, consoleAccessReviewRequired: false, consoleTotpEnabled: false,
  discordOAuthConfigured: true, discordOAuthAppConfigured: true, discordOAuthDisabled: false
};

test("the Owner and the Owner's own two-factor setup session get the whole object", () => {
  assert.deepEqual(publicConfigForTier(config, "owner"), publicConfig(config));
  assert.deepEqual(publicConfigForTier(config, "enroll"), publicConfig(config));
  assert.deepEqual(publicConfigForTier(config, undefined), publicConfig(config), "a session without a tier is the Owner, as everywhere else");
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
