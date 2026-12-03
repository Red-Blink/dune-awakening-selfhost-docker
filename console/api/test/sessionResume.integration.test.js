// A Discord owner who starts two-factor setup and then cancels or completes it
// gets a new session id. That session keeps the original absolute expiry and
// stays re-checkable, so the next revalidation sweep does not end it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { base32Decode, totpCode } from "../src/auth/totp.js";
import { cookieFrom } from "../test-support/consoleHarness.js";
import { OWNER_PASSWORD, startDiscordConsole } from "../test-support/discordConsole.js";

const SWEEP_SECONDS = 5;
const pastOneSweep = () => new Promise((resolve) => setTimeout(resolve, (SWEEP_SECONDS + 2) * 1000));

test("a Discord owner stays signed in, with the same cap, after cancelling or completing 2FA setup", { timeout: 120000 }, async () => {
  const consoleUnderTest = await startDiscordConsole({ env: { CONSOLE_TOTP_ENABLED: "1", DISCORD_SESSION_REVALIDATE_SECONDS: String(SWEEP_SECONDS) } });
  try {
    consoleUnderTest.discord.guildOwner = true;
    const discordCaps = () => JSON.parse(readFileSync(join(consoleUnderTest.tempDir, "runtime/generated/sessions.json"), "utf8"))
      .sessions.filter((session) => session.userId).map((session) => session.absoluteExpiresAt);
    let session = await consoleUnderTest.signIn();
    const [cap] = discordCaps();
    assert.ok(cap, "the Discord session has an absolute expiry");

    // Starts setup, runs `finish` with the setup session, returns the resumed one.
    const throughSetup = async (finish) => {
      const enable = await consoleUnderTest.post("/api/auth/2fa/enable", session, { currentPassword: OWNER_PASSWORD });
      assert.equal(enable.status, 200, await enable.clone().text());
      const setupSession = { cookie: `asc_session=${cookieFrom(enable)}`, csrf: (await enable.json()).csrfToken };
      const done = await finish(setupSession);
      assert.equal(done.status, 200, await done.clone().text());
      return { cookie: `asc_session=${cookieFrom(done)}`, csrf: (await done.json()).csrfToken };
    };
    const stillOwner = async (label) => {
      assert.deepEqual(discordCaps(), [cap], `${label}: cap unchanged`);
      await pastOneSweep();
      const me = await consoleUnderTest.get("/api/auth/me", session);
      assert.equal(me.status, 200, `${label}: still signed in after a sweep\n${consoleUnderTest.logs()}`);
      assert.equal((await me.json()).user?.tier, "owner", label);
    };

    session = await throughSetup((setupSession) => consoleUnderTest.post("/api/auth/2fa/cancel", setupSession));
    await stillOwner("after cancel");

    session = await throughSetup(async (setupSession) => {
      const setup = await consoleUnderTest.post("/api/auth/2fa/setup", setupSession);
      assert.equal(setup.status, 200, await setup.clone().text());
      const { secret } = await setup.json();
      return consoleUnderTest.post("/api/auth/2fa/confirm", setupSession, { code: totpCode(base32Decode(secret), Math.floor(Date.now() / 1000)) });
    });
    await stillOwner("after confirm");
  } finally {
    await consoleUnderTest.stop();
  }
});
