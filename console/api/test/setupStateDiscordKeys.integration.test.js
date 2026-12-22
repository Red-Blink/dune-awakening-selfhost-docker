// /api/setup/state is readable with setup:read. The saved Discord sign-in
// settings in it (server, role mapping, owner allowlist) are only for callers
// who may read settings.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { GUILD_ID, ROLE_IDS, startDiscordConsole } from "../test-support/discordConsole.js";
import { SYNTHETIC_DISCORD_ID } from "../test-support/syntheticIds.js";

test("setup state leaves the Discord sign-in settings out for a caller without settings:read", { timeout: 120000 }, async () => {
  const consoleUnderTest = await startDiscordConsole();
  try {
    writeFileSync(join(consoleUnderTest.tempDir, ".env"), [
      "SERVER_TITLE=Sietch",
      `DISCORD_OAUTH_CLIENT_ID=${SYNTHETIC_DISCORD_ID}`,
      `DISCORD_HOME_GUILD_ID=${GUILD_ID}`,
      `DISCORD_CONSOLE_ADMIN_ROLE_IDS=${ROLE_IDS.admin}`,
      "DISCORD_OAUTH_OWNER_ALLOWLIST=222222222222222209",
      "DISCORD_OAUTH_REQUIRE_MFA_TIERS=owner,admin",
      ""
    ].join("\n"));
    const discordKeys = async (session) => {
      const response = await consoleUnderTest.get("/api/setup/state", session);
      assert.equal(response.status, 200);
      const { serverConfig } = await response.json();
      assert.equal(serverConfig.SERVER_TITLE, "Sietch", "server settings stay");
      return Object.keys(serverConfig).filter((key) => /discord/i.test(key)).sort();
    };

    consoleUnderTest.discord.tier = "admin";
    assert.deepEqual(await discordKeys(await consoleUnderTest.signIn()), []);

    consoleUnderTest.discord.guildOwner = true;
    assert.deepEqual(await discordKeys(await consoleUnderTest.signIn()), [
      "DISCORD_CONSOLE_ADMIN_ROLE_IDS", "DISCORD_HOME_GUILD_ID", "DISCORD_OAUTH_CLIENT_ID",
      "DISCORD_OAUTH_OWNER_ALLOWLIST", "DISCORD_OAUTH_REQUIRE_MFA_TIERS"
    ]);
  } finally {
    await consoleUnderTest.stop();
  }
});
