// Save Roles, connecting and "send again" with a real console process and the
// stand-in for the hosted bot service (#1774).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { actionForRoute } from "../src/actions.js";
import { evaluate } from "../src/policy.js";
import { GUILD, withHostedConsole } from "../test-support/hostedConsole.js";

const SAVE = "/api/settings/discord-bot/role-ids";
const ENABLE = "/api/settings/discord-bot/enable";
const SEND = "/api/integrations/discord/hosted-bot/roles/sync";
const READ = "/api/integrations/discord/hosted-bot/registration";
const PLAYER = "900000000000000001";
const MODERATOR = "900000000000000002";
const ADMIN = "1000000000000000003";
const AUDIT = "hosted-bot.roles.sync";

test("sending the roles again needs the same right as saving them", () => {
  const action = actionForRoute(SEND, "POST");
  assert.equal(action, actionForRoute(SAVE, "POST"));
  assert.equal(evaluate({ tier: "owner" }, action), true);
  for (const tier of ["admin", "moderator", "player"]) assert.equal(evaluate({ tier }, action), false, tier);
});

test("connecting sends the roles that are set, and Save Roles sends every change", async () => {
  await withHostedConsole({}, async ({ service, call, register, rows }) => {
    await register();
    assert.deepEqual(service.guilds.get(GUILD).roles, { playerRoleIds: [PLAYER], moderatorRoleIds: [], adminRoleIds: [] });
    assert.equal((await call(READ)).json().roleSync.state, "synced");

    const saved = await call(SAVE, { body: { playerRoleIds: "", moderatorRoleIds: MODERATOR, adminRoleIds: ADMIN, deploymentChoice: "hosted" } });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.json().ok, true);
    assert.equal(saved.json().roleSync.state, "synced");
    assert.deepEqual(service.guilds.get(GUILD).roles, { playerRoleIds: [], moderatorRoleIds: [MODERATOR], adminRoleIds: [ADMIN] });

    // The enable route saves roles too once the bot is enabled.
    const enabled = await call(ENABLE, { body: { playerRoleIds: PLAYER } });
    assert.equal(enabled.json().roleSync.state, "synced");
    assert.deepEqual(service.guilds.get(GUILD).roles, { playerRoleIds: [PLAYER], moderatorRoleIds: [MODERATOR], adminRoleIds: [ADMIN] });

    assert.deepEqual(rows(AUDIT).map(({ detail }) => detail), [
      { ok: true, trigger: "connect", state: "synced", control: "active" },
      { ok: true, trigger: "save", state: "synced", control: "active" },
      { ok: true, trigger: "save", state: "synced", control: "active" }
    ]);
    assert.equal(JSON.stringify(rows(AUDIT)).includes(ADMIN), false);
  });
});

test("connecting with no roles set sends none, and the difference is shown", async () => {
  await withHostedConsole({}, async ({ service, call, register }) => {
    service.register(GUILD, { consoleUrl: "https://earlier.example", adapterToken: "earlier" });
    service.guilds.get(GUILD).roles = { playerRoleIds: [], moderatorRoleIds: [], adminRoleIds: [ADMIN] };
    await register({ playerRoleIds: "" });
    assert.equal(service.requestsTo("roles").length, 0);
    assert.deepEqual((await call(READ)).json().roleSync, { state: "differs", noRoles: true });
  });
});

test("Save Roles succeeds here when the service fails, says so, and can be sent again", async () => {
  await withHostedConsole({}, async ({ service, call, register, rows, tempDir }) => {
    await register();
    service.fault("capabilities", "proxy-502", { times: 2 });
    const saved = await call(SAVE, { body: { playerRoleIds: MODERATOR } });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.json().ok, true);
    const { checkedAt, ...rest } = saved.json().roleSync;
    assert.ok(Date.parse(checkedAt));
    assert.deepEqual(rest, { state: "failed", reason: "service_error" });
    assert.deepEqual((await call("/api/settings/discord-bot")).json().roleIds.player, [MODERATOR]);
    assert.match(readFileSync(join(tempDir, ".env"), "utf8"), new RegExp(`DISCORD_PLAYER_ROLE_IDS="?${MODERATOR}`));
    assert.deepEqual((await call(READ)).json().roleSync, { state: "differs" });
    assert.deepEqual(service.guilds.get(GUILD).roles.playerRoleIds, [PLAYER]);

    const again = await call(SEND, { body: {} });
    assert.equal(again.status, 200, again.text);
    assert.equal(again.res.headers.get("cache-control"), "no-store");
    assert.equal(again.json().roleSync.state, "synced");
    assert.deepEqual(service.guilds.get(GUILD).roles.playerRoleIds, [MODERATOR]);
    assert.deepEqual(rows(AUDIT).slice(-2).map(({ detail }) => detail), [
      { ok: false, trigger: "save", state: "failed", reason: "service_error" },
      { ok: true, trigger: "retry", state: "synced", control: "active" }
    ]);

    service.fault("roles", "lost", { times: 2 });
    const unknown = (await call(SAVE, { body: { playerRoleIds: PLAYER } })).json().roleSync;
    assert.equal(unknown.state, "pending");
    assert.ok(existsSync(join(tempDir, "runtime/generated/discord-hosted-bot-role-sync.json")));
    assert.equal((await call(READ)).json().roleSync.state, "pending", "although the service holds the roles by now");
  });
});

test("a conflict is saved here and reported, not sent", async () => {
  await withHostedConsole({}, async ({ service, call, register }) => {
    await register();
    const sent = service.requestsTo("roles").length;
    const saved = await call(SAVE, { body: { playerRoleIds: PLAYER, adminRoleIds: PLAYER } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json().roleSync, { state: "conflict" });
    assert.equal(service.requestsTo("roles").length, sent);
  });
});

test("with no control address, or on a self-hosted bot, Save Roles answers as before", async () => {
  await withHostedConsole({ MENTAT_LINK_CONSOLES_BASE_URL: "" }, async ({ service, call, register, rows }) => {
    await register();
    assert.deepEqual((await call(SAVE, { body: { playerRoleIds: MODERATOR } })).json(), { ok: true });
    assert.deepEqual((await call(SEND, { body: {} })).json(), { roleSync: { state: "off" } });
    assert.equal(service.requestsTo("roles").length, 0);
    assert.deepEqual(rows(AUDIT), []);
  });
  await withHostedConsole({}, async ({ service, call, register }) => {
    await register();
    const sent = service.requestsTo("roles").length;
    const { removal, ...left } = (await call(SAVE, { body: { playerRoleIds: MODERATOR, deploymentChoice: "self-hosted" } })).json();
    assert.deepEqual(left, { ok: true, tokenReplaced: true });
    assert.equal(removal.state, "removed");
    assert.equal(service.requestsTo("roles").length, sent);
  });
});
