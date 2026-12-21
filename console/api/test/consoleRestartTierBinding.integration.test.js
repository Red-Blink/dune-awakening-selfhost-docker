import test from "node:test";
import assert from "node:assert/strict";

import { api, login } from "../test-support/consoleHarness.js";
import { OWNER_PASSWORD, startDiscordConsole } from "../test-support/discordConsole.js";

// #1786: the one-time restart token is handed only to a session that holds settings:write,
// the action that guards the restart route. Checked through the real routes with Discord
// sessions of the Moderator and Admin tiers and the Owner's password session (the earlier
// structural test only read server.js).
const options = { timeout: 120000, skip: process.platform === "win32" };
const TOKEN = /^[0-9a-f]{64}$/;

test("Moderator and Admin sessions are given no restart token and cannot ask for a restart; the Owner is given one", options, async () => {
  const consoleUnderTest = await startDiscordConsole();
  try {
    const port = new URL(consoleUnderTest.base).port;
    for (const tier of ["moderator", "admin"]) {
      consoleUnderTest.discord.tier = tier;
      const session = await consoleUnderTest.signIn();
      for (const [route, body] of [["disable", { currentPassword: OWNER_PASSWORD }], ["enable", {}], ["forget", { currentPassword: OWNER_PASSWORD }]]) {
        const response = await consoleUnderTest.post(`/api/settings/discord-oauth/${route}`, session, body);
        const text = await response.text();
        assert.equal(response.status, 403, `${tier} ${route}: ${text}`);
        assert.equal(text.includes("restartToken"), false, `${tier} ${route}`);
      }
      assert.equal((await consoleUnderTest.post("/api/setup/discord-restart", session, {})).status, 403, `${tier} restart`);
      // A made-up token plus the tier's own session: the session route refuses it.
      const withToken = await fetch(`${consoleUnderTest.base}/api/setup/discord-restart`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: session.cookie, "x-csrf-token": session.csrf, "x-console-restart-token": "a".repeat(64) },
        body: "{}"
      });
      assert.equal(withToken.status, 403, `${tier} restart with a token header`);
      const me = await (await consoleUnderTest.get("/api/auth/me", session)).json();
      assert.ok(!me.consoleRestartPending, `${tier} sees no pending restart`);
    }
    const owner = await login(port, { password: OWNER_PASSWORD });
    assert.ok(owner.cookie && owner.csrf, "owner signs in");
    const disabled = await api(port, "/api/settings/discord-oauth/disable", { cookie: owner.cookie, csrf: owner.csrf, body: { currentPassword: OWNER_PASSWORD } });
    const result = await disabled.json();
    assert.equal(disabled.status, 200, JSON.stringify(result));
    assert.match(result.restartToken, TOKEN);
  } finally { await consoleUnderTest.stop(); }
});
