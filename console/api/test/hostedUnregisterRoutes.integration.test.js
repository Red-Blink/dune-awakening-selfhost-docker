// Disable, Regenerate Token and leaving for the self-hosted bot over real requests,
// with a real console process and the stand-in for the hosted bot service.
import assert from "node:assert/strict";
import test from "node:test";
import { GUILD, withHostedConsole } from "../test-support/hostedConsole.js";

const SETTINGS = "/api/settings/discord-bot";
const HOSTED = "/api/integrations/discord/hosted-bot";
const settings = async (call) => (await call(SETTINGS)).json();
const sent = (service) => service.requestsTo("unregister").map(({ body }) => JSON.parse(body));

test("disable: removed at the service, off here, audited without a secret", async () => {
  await withHostedConsole({}, async ({ service, call, register, rows }) => {
    await register();
    const answer = await call(`${SETTINGS}/disable`, { body: {} });
    assert.equal(answer.status, 200, answer.text);
    assert.equal(answer.json().ok, true);
    assert.equal(answer.json().removal.state, "removed");
    assert.equal(service.guilds.has(GUILD), false);
    const state = await settings(call);
    assert.equal(state.enabled, false);
    assert.equal(state.hostedBotRemovals[0].state, "removed");
    assert.deepEqual(rows("hosted-bot.unregister").map(({ detail }) => detail), [{ ok: true, source: "request", trigger: "disable", state: "removed", bot: "left" }]);
    assert.equal(rows("settings.discord-bot.disabled").length, 1);
  });
});

for (const [name, path, body, reason, trigger] of [
  ["the choice", "/choice", { deploymentChoice: "self-hosted" }, "switch_self_hosted", "self_hosted"],
  ["Save Roles", "/role-ids", { deploymentChoice: "self-hosted" }, "switch_self_hosted", "self_hosted"],
  ["enable", "/enable", { deploymentChoice: "self-hosted" }, "switch_self_hosted", "self_hosted"],
  ["Regenerate Token", "/regenerate-token", {}, "token_rotation", "rotate"]
]) {
  test(`${name}: the old registration is removed before the token is replaced`, async () => {
    await withHostedConsole({}, async ({ service, call, register, rows }) => {
      await register();
      const answer = await call(`${SETTINGS}${path}`, { body });
      assert.equal(answer.status, 200, answer.text);
      assert.equal(answer.json().removal.state, "removed");
      assert.equal(sent(service)[0].reason, reason);
      assert.equal(rows("hosted-bot.unregister")[0].detail.trigger, trigger);
      assert.equal((await settings(call)).hostedBotConnectedGuildId, null);
      await register();
      assert.equal(service.guilds.has(GUILD), true, "the server can be connected again");
      assert.deepEqual((await settings(call)).hostedBotRemovals, []);
    });
  });
}

test("service down: disable completes here, says that it is unconfirmed, and Try Again removes it", async () => {
  await withHostedConsole({}, async ({ service, call, register }) => {
    await register();
    service.fault("unregister", "drop", { times: 2 });
    const { removal } = (await call(`${SETTINGS}/disable`, { body: {} })).json();
    assert.equal(removal.state, "pending");
    assert.equal((await settings(call)).enabled, false);
    const retried = await call(`${HOSTED}/unregister/retry`, { body: { id: removal.id } });
    assert.equal(retried.status, 200, retried.text);
    assert.equal(retried.json().hostedBotRemovals[0].state, "removed");
    assert.equal(service.guilds.has(GUILD), false);
    const forgotten = await call(`${HOSTED}/unregister/forget`, { body: { id: removal.id } });
    assert.deepEqual(forgotten.json().hostedBotRemovals, []);
  });
});

test("disable on this console only sends nothing", async () => {
  await withHostedConsole({}, async ({ service, call, register, rows }) => {
    await register();
    const { removal } = (await call(`${SETTINGS}/disable`, { body: { localOnly: true } })).json();
    assert.equal(removal.state, "local_only");
    assert.equal(sent(service).length, 0);
    assert.equal(rows("hosted-bot.unregister")[0].detail.state, "local_only");
  });
});

test("the retry and forget routes need the owner's session, a known id and a CSRF token", async () => {
  await withHostedConsole({}, async ({ call, register }) => {
    await register();
    for (const step of ["retry", "forget"]) {
      const path = `${HOSTED}/unregister/${step}`;
      assert.equal((await call(path, { body: { id: "x" }, signedIn: false })).status, 401);
      assert.equal((await call(path, { body: { id: "x" }, headers: { "x-csrf-token": "wrong" } })).status, 403);
      assert.equal((await call(path, { body: { id: "x" } })).status, 404);
    }
  });
});

test("a registration that returns after the token was replaced is not stored here, and is removed there", async () => {
  await withHostedConsole({}, async ({ service, call, register }) => {
    service.fault("register", "delay", { delayMs: 1500 });
    const registering = register().then(() => null, (error) => error);
    while (!service.requestsTo("register").length) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await call(`${SETTINGS}/regenerate-token`, { body: {} })).status, 200);
    assert.match(String((await registering)?.message), /409|was replaced/);
    assert.equal((await settings(call)).hostedBotConnectedGuildId, null);
    for (let waited = 0; service.guilds.has(GUILD); waited += 50) {
      assert.ok(waited < 15000, "the registration with the dead token was never removed");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
});

test("while a server is being removed, no new connection starts", async () => {
  await withHostedConsole({}, async ({ service, call, register }) => {
    await register();
    service.fault("unregister", "delay", { delayMs: 1500 });
    const disabling = call(`${SETTINGS}/disable`, { body: {} });
    while (!service.requestsTo("unregister").length) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await call(`${HOSTED}/auto-invite/start`, { body: { consoleUrl: "https://console.example.test" } })).status, 409);
    assert.equal((await disabling).status, 200);
  });
});
