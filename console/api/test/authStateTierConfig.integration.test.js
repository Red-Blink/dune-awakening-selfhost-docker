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

test("a signed-out request, a wrong password and a refused callback still get the config without the install directory", options, async () => {
  const console_ = await startDiscordConsole();
  try {
    const hostDetails = (text) => text.includes(console_.tempDir) || /"repoRoot"|"host":\s*"127\.0\.0\.1"/.test(text);
    const signedOut = await console_.get("/api/auth/state");
    assert.equal(signedOut.status, 200);
    const signedOutText = await signedOut.text();
    assert.equal(hostDetails(signedOutText), false, "signed-out state has no host details");
    assert.equal(JSON.parse(signedOutText).authenticated, false);

    const wrong = await fetch(`${console_.base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: `${OWNER_PASSWORD}-wrong` })
    });
    assert.equal(wrong.status, 401);
    const wrongText = await wrong.text();
    assert.equal(hostDetails(wrongText), false, "a wrong password gets no config");
    assert.equal(wrong.headers.getSetCookie().some((value) => value.startsWith("asc_session=") && !/Max-Age=0|Expires=Thu, 01 Jan 1970/.test(value)), false, "no session is issued");

    const start = await fetch(`${console_.base}/api/auth/discord/start`, { redirect: "manual" });
    const stateCookie = start.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.includes("discord_oauth_state="));
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const refused = await fetch(`${console_.base}/api/auth/discord/callback?error=access_denied&state=${encodeURIComponent(state)}`, { headers: { cookie: stateCookie }, redirect: "manual" });
    const refusedText = await refused.text();
    assert.equal(hostDetails(refusedText), false, "a refused callback shows no host details");
    assert.equal(refused.headers.getSetCookie().some((value) => value.startsWith("asc_session=") && !/Max-Age=0|Expires=Thu, 01 Jan 1970/.test(value)), false, "a refused callback issues no session");
  } finally {
    await console_.stop();
  }
});
