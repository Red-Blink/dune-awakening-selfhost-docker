// #1802: the sign-in state route gives the host install directory and the bound
// host to the Owner only. Every other signed-in tier gets the state without them,
// and a player also gets no port numbers.
import test from "node:test";
import assert from "node:assert/strict";

import { OWNER_PASSWORD, startDiscordConsole } from "../test-support/discordConsole.js";
import { selectableNamespaces } from "../src/apiKeyScopes.js";

const options = { timeout: 120000 };

test("the sign-in state route returns the host install directory to the Owner only", options, async () => {
  const console_ = await startDiscordConsole();
  try {
    const ownerLogin = await fetch(`${console_.base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: OWNER_PASSWORD })
    });
    assert.equal(ownerLogin.status, 200);
    const ownerCookie = ownerLogin.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.startsWith("asc_session="));
    const owner = await (await console_.get("/api/auth/state", { cookie: ownerCookie })).json();
    assert.equal(typeof owner.config.repoRoot, "string");
    assert.ok(owner.config.repoRoot.includes(console_.tempDir) || console_.tempDir.includes(owner.config.repoRoot), "the Owner still gets the install directory");
    assert.equal(owner.config.host, "127.0.0.1");
    assert.ok(owner.config.ports && owner.config.port, "the Owner still gets the port details");

    for (const tier of ["admin", "moderator", "player"]) {
      console_.discord.tier = tier;
      const session = await console_.signIn();
      const response = await console_.get("/api/auth/state", session);
      assert.equal(response.status, 200, tier);
      const text = await response.text();
      const state = JSON.parse(text);
      assert.equal(state.authenticated, true, tier);
      assert.equal(text.includes(owner.config.repoRoot), false, `${tier} is not given the install directory`);
      assert.equal(text.includes(console_.tempDir), false, `${tier} is not given any host path`);
      for (const key of ["repoRoot", "host"]) assert.equal(key in state.config, false, `${tier}: config has no ${key}`);
      // What the web app draws stays.
      assert.equal(state.config.appName, owner.config.appName, tier);
      assert.equal(state.config.version, owner.config.version, tier);
      assert.equal(typeof state.config.discordOAuthConfigured, "boolean", tier);
      assert.equal("ports" in state.config, tier !== "player", `${tier}: port map presence`);
      assert.equal("port" in state.config, tier !== "player", `${tier}: port presence`);
    }
  } finally {
    await console_.stop();
  }
});

test("the Owner keeps the whole config on the login reply and the setup routes; an API key reaches none of it", options, async () => {
  const console_ = await startDiscordConsole();
  try {
    const login = await fetch(`${console_.base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: OWNER_PASSWORD })
    });
    const cookie = login.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.startsWith("asc_session="));
    const loginBody = await login.json();
    assert.equal(typeof loginBody.config.repoRoot, "string", "the Owner's password sign-in still has the install directory");
    const { csrfToken } = await (await console_.get("/api/auth/state", { cookie })).json();
    for (const route of ["/api/setup/state", "/api/settings"]) {
      const owner = await (await console_.get(route, { cookie })).json();
      assert.equal(typeof owner.config.repoRoot, "string", `${route}: Owner`);
      assert.equal(owner.config.host, "127.0.0.1", `${route}: Owner`);
    }
    const scopes = Object.fromEntries(selectableNamespaces().map((namespace) => [namespace, "read"]));
    const created = await console_.post("/api/settings/api-keys", { cookie, csrf: csrfToken }, { name: "config-view", scopes });
    assert.equal(created.status, 200);
    const { secret } = await created.json();
    // Keys cannot read the setup or settings namespaces at all (KEY_DENIED_NAMESPACES), and
    // the sign-in state route reads the cookie only: a Bearer key sees the signed-out view.
    // Neither path has the install directory or the bound host, and the projection
    // (config.js publicConfigForSession) would drop them for a key even if one were reachable.
    for (const route of ["/api/setup/state", "/api/settings"]) {
      const response = await fetch(console_.base + route, { headers: { authorization: `Bearer ${secret}` } });
      assert.equal(response.status, 403, `${route}: a key does not read this`);
      assert.equal((await response.text()).includes(console_.tempDir), false);
    }
    const state = await fetch(`${console_.base}/api/auth/state`, { headers: { authorization: `Bearer ${secret}` } });
    const text = await state.text();
    assert.equal(text.includes(console_.tempDir), false);
    assert.equal("repoRoot" in (JSON.parse(text).config || {}), false);
    assert.equal("host" in (JSON.parse(text).config || {}), false);
  } finally {
    await console_.stop();
  }
});

test("the sign-in state route gives no host details to a signed-out, setup-scope, revoked or unknown session cookie", options, async () => {
  const console_ = await startDiscordConsole({ env: { CONSOLE_TOTP_ENABLED: "1" } });
  try {
    const hostDetails = (text) => text.includes(console_.tempDir) || /"repoRoot"|"host":\s*"127\.0\.0\.1"/.test(text);
    const cookieOf = (response, name) => response.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.startsWith(`${name}=`));
    const stateFor = async (label, cookie) => {
      const response = await console_.get("/api/auth/state", cookie ? { cookie } : undefined);
      assert.equal(response.status, 200, label);
      const text = await response.text();
      assert.equal(hostDetails(text), false, `${label}: no host details anywhere in the body`);
      for (const key of ["repoRoot", "host", "tempDir"]) assert.equal(text.includes(`"${key}"`), false, `${label}: no ${key}`);
      return JSON.parse(text);
    };

    // No cookie.
    assert.equal((await stateFor("signed out")).authenticated, false);

    // An unknown or expired cookie value is the signed-out view.
    assert.equal((await stateFor("unknown cookie", "asc_session=not-a-session-this-console-issued")).authenticated, false);

    // A password sign-in, then a sign-out: the revoked cookie is the signed-out view.
    const login = await fetch(`${console_.base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: OWNER_PASSWORD })
    });
    assert.equal(login.status, 200);
    const ownerCookie = cookieOf(login, "asc_session");
    const { csrfToken } = await (await console_.get("/api/auth/state", { cookie: ownerCookie })).json();

    // An enrollment-scope session (minted by the Owner's two-factor enable) is a restricted session: it
    // reads the state but never the install directory or the bound host.
    const enable = await console_.post("/api/auth/2fa/enable", { cookie: ownerCookie, csrf: csrfToken }, { currentPassword: OWNER_PASSWORD });
    assert.equal(enable.status, 200);
    const enrollCookie = cookieOf(enable, "asc_session");
    assert.ok(enrollCookie, "an enrollment cookie was issued");
    const enrolled = await stateFor("enroll scope", enrollCookie);
    assert.equal(enrolled.authenticated, true);
    assert.equal(enrolled.scope, "enroll");

    const logout = await console_.post("/api/auth/logout", { cookie: ownerCookie, csrf: csrfToken });
    assert.equal(logout.status, 200);
    assert.equal((await stateFor("revoked cookie", ownerCookie)).authenticated, false);
  } finally {
    await console_.stop();
  }
});
