import test from "node:test";
import assert from "node:assert/strict";
import { startDiscordConsole } from "../test-support/discordConsole.js";
import { createZipArchive } from "../src/services/zipArchive.js";

test("addon testing requires an admin session, protects preview assets and confines bridge access", { timeout: 30000 }, async (t) => {
  // Sessions of a chosen tier come from the stand-in Discord sign-in: a console start ends
  // every stored session (#1787), so they can no longer be written into the store beforehand.
  const consoleUnderTest = await startDiscordConsole({ env: {
    NODE_ENV: "test", ADMIN_MOCK_MODE: "1", ADMIN_AUTH_DISABLED: "0", ADMIN_AUTO_START_STACK_ON_BOOT: "0", DUNE_DB_PORT: "1",
    DISCORD_SESSION_REVALIDATE_SECONDS: "3600"
  } });
  try {
    const base = consoleUnderTest.base;
    consoleUnderTest.discord.tier = "moderator";
    const moderator = await consoleUnderTest.signIn();
    consoleUnderTest.discord.tier = "admin";
    consoleUnderTest.discord.userId = "222222222222222202";
    const admin = await consoleUnderTest.signIn();
    const headers = (session) => ({ cookie: session.cookie, "x-csrf-token": session.csrf });
    const endpoint = "/api/addons/testing";
    function post(path, payload, session = admin) {
      return fetch(`${base}${path}`, {
        method: "POST", headers: { ...headers(session), "content-type": "application/json" }, body: JSON.stringify(payload)
      });
    }
    assert.equal((await fetch(base + endpoint)).status, 401);
    assert.equal((await fetch(base + endpoint, { headers: headers(moderator) })).status, 403);
    assert.equal((await post(endpoint, { enabled: true }, moderator)).status, 403);
    const state = await fetch(base + endpoint, { headers: headers(admin) });
    assert.equal((await state.json()).enabled, false);
    assert.equal((await fetch(base + endpoint, { method: "POST", headers: { cookie: headers(admin).cookie } })).status, 403);

    const manifest = { id: "fixture-addon", name: "Fixture", type: "ui", version: "1.0", entry: { path: "index.html" }, permissions: ["files:addon-data", "rewards:grant"] };
    const archive = createZipArchive([
      { name: "addon.json", content: JSON.stringify(manifest) },
      { name: "index.html", content: "<!doctype html><title>Fixture</title>" },
      { name: "module.js", content: "export const ready = true;" }
    ]);
    function upload() {
      return fetch(base + endpoint + "/build", { method: "POST", headers: { ...headers(admin), "content-type": "application/zip" }, body: archive });
    }
    assert.equal((await upload()).status, 403);
    assert.equal((await post(endpoint, { enabled: true })).status, 200);
    const uploaded = await upload();
    assert.equal(uploaded.status, 200);
    const { current } = await uploaded.json();
    const bridge = `${endpoint}/${current.buildId}/bridge`;
    assert.equal((await post(endpoint + "/preview", { buildId: current.buildId })).status, 404);
    assert.equal((await post(bridge, { action: "addon.storage.list" })).status, 404);
    assert.equal((await post(endpoint + "/approve", { buildId: current.buildId, permissions: current.previewPermissions })).status, 200);
    const { src } = await post(endpoint + "/preview", { buildId: current.buildId }).then((response) => response.json());
    const html = await fetch(base + src);
    assert.equal(html.status, 200);
    assert.match(html.headers.get("content-security-policy"), /sandbox allow-scripts/);
    assert.equal(html.headers.get("cache-control"), "no-store");
    assert.match(await html.text(), /dune-addon-test-diagnostic/);
    const module = await fetch(new URL("module.js", base + src));
    assert.equal(module.status, 200);
    assert.equal(module.headers.get("access-control-allow-origin"), "null");

    // Only the listed read and storage actions run against a test build; everything that reaches the installed addon is refused.
    for (const action of ["rewards.deliver", "rewards.status", "players.message.send", "admin.items.grant", "database.query", "database.execute", "scheduler.schedule.get", "scheduler.run"]) {
      assert.equal((await post(bridge, { action })).status, 403, action);
    }
    assert.equal((await post(bridge, { action: "addon.storage.put", key: "probe", value: "Test build only" })).status, 200);
    const result = await post(bridge, { action: "addon.storage.get", key: "probe" }).then((response) => response.json());
    assert.equal(result.result.value, "Test build only");
    assert.equal((await post("/api/auth/logout", {})).status, 200);
    assert.equal((await fetch(base + src)).status, 404);
  } finally {
    await consoleUnderTest.stop();
  }
});
