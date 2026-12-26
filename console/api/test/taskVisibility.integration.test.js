// Task output is limited by tier: besides the owner, a session reads the tasks
// started by an action its own policy permits.
import test from "node:test";
import assert from "node:assert/strict";

import { cookieFrom } from "../test-support/consoleHarness.js";
import { OWNER_PASSWORD, startDiscordConsole } from "../test-support/discordConsole.js";

test("an admin reads only the tasks its own actions can start", { timeout: 60000 }, async () => {
  const consoleUnderTest = await startDiscordConsole();
  try {
    const login = await fetch(`${consoleUnderTest.base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: OWNER_PASSWORD })
    });
    const cookie = `asc_session=${cookieFrom(login)}`;
    const { csrfToken } = await (await consoleUnderTest.get("/api/auth/state", { cookie })).json();
    const owner = { cookie, csrf: csrfToken };
    consoleUnderTest.discord.tier = "admin";
    const admin = await consoleUnderTest.signIn();

    const start = async (session, path) => {
      const response = await consoleUnderTest.post(path, session);
      const text = await response.text();
      assert.equal(response.status, 202, `${path}: ${text}`);
      return JSON.parse(text).task.id;
    };
    const ownerOnly = await start(owner, "/api/updates/fix-steamcmd");
    const shared = await start(admin, "/api/server/start");

    const listed = async (session) => {
      const body = await (await consoleUnderTest.get("/api/setup/tasks", session)).json();
      return body.tasks.map((entry) => entry.id).sort();
    };
    assert.deepEqual(await listed(admin), [shared]);
    assert.deepEqual(await listed(owner), [ownerOnly, shared].sort());

    for (const suffix of ["", "/stream"]) {
      const response = await consoleUnderTest.get(`/api/setup/tasks/${ownerOnly}${suffix}`, admin);
      assert.equal(response.status, 404, `admin ${suffix}`);
      await response.body?.cancel();
    }
    const own = await consoleUnderTest.get(`/api/setup/tasks/${shared}`, admin);
    assert.equal(own.status, 200);
    const { task } = await own.json();
    assert.equal(task.id, shared);
    assert.equal("requiredAction" in task, false);
    assert.equal((await consoleUnderTest.get(`/api/setup/tasks/${ownerOnly}`, owner)).status, 200);
  } finally {
    await consoleUnderTest.stop();
  }
});
