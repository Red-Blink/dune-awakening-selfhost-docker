// #1796: the signed-out sign-in state route returns only what the sign-in page
// draws. The instance id, exact version, build id and the Discord disabled /
// pending-restart detail go to a signed-in session only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTestConsole } from "../test-support/consoleHttp.js";

const PASSWORD = "Dummy-Console-Password-123";

test("the signed-out state route carries only what the sign-in page draws", { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "dune-console-state-"));
  const { ready, stop } = startTestConsole({
    NODE_ENV: "test", DUNE_DOCKER_DIR: root,
    ADMIN_MOCK_MODE: "1", ADMIN_PASSWORD: PASSWORD,
    ADMIN_AUTH_DISABLED: "0", ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "127.0.0.1",
    ADMIN_SECURE_COOKIES: "0",
    // Soft-disabled Discord sign-in plus a finished-setup marker: the two
    // pieces of detail a signed-out visitor must not learn.
    DISCORD_OAUTH_DISABLED: "1"
  });
  try {
    const base = await ready;
    await mkdir(join(root, "runtime", "generated"), { recursive: true });
    await writeFile(join(root, "runtime", "generated", "discord-setup-pending-restart"), "1");

    const signedOutResponse = await fetch(`${base}/api/auth/state`);
    assert.equal(signedOutResponse.status, 200);
    const signedOutText = await signedOutResponse.text();
    const signedOut = JSON.parse(signedOutText);

    assert.equal(signedOut.authenticated, false);
    assert.equal("instanceId" in signedOut, false, "no instance id before sign-in");
    assert.deepEqual(Object.keys(signedOut.config).sort(), ["appName", "discordOAuthConfigured", "passwordSignInEnabled"]);
    assert.equal(signedOut.config.passwordSignInEnabled, true);
    assert.equal(signedOut.config.discordOAuthConfigured, false);
    for (const key of ["version", "buildId", "qaPreviewSha", "discordOAuthDisabled", "discordSetupPendingRestart", "repoRoot", "ports", "port", "host"]) {
      assert.equal(key in signedOut.config, false, `signed-out config has no ${key}`);
      assert.equal(signedOutText.includes(`"${key}"`), false, `signed-out body has no ${key}`);
    }

    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";", 1)[0];
    const signedIn = await (await fetch(`${base}/api/auth/state`, { headers: { cookie } })).json();

    assert.equal(signedIn.authenticated, true);
    assert.match(String(signedIn.instanceId), /^[0-9a-f-]{36}$/);
    assert.equal(typeof signedIn.config.version, "string");
    assert.ok(signedIn.config.version.length > 0, "a signed-in session still gets the version");
    assert.equal(typeof signedIn.config.buildId, "string");
    assert.equal(signedIn.config.discordOAuthDisabled, true);
    assert.equal(signedIn.config.discordSetupPendingRestart, true);
    assert.ok(typeof signedIn.csrfToken === "string" && signedIn.csrfToken.length > 0);
    // The sign-in response carries the version too, for the page that just signed in.
    assert.equal((await login.json()).config.version, signedIn.config.version);
  } finally {
    await stop();
    await rm(root, { recursive: true, force: true });
  }
});
