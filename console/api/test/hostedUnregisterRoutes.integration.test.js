// Disable, Regenerate Token and leaving for the self-hosted bot over real requests,
// with a real console process and the stand-in for the hosted bot service.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { cookieFrom } from "../test-support/consoleHarness.js";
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

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, message) {
  for (let waited = 0; !(await check()); waited += 100) {
    assert.ok(waited < 15000, message);
    await pause(100);
  }
}
// The console asks for the state of an open invite every 2 minutes; here twice a second.
const SOON = { NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(`const real = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms === ${2 * 60 * 1000} ? 500 : ms, ...rest);`)}` };

async function startInvite({ service, call }, guildId = GUILD) {
  const start = await call(`${HOSTED}/auto-invite/start`, { body: { consoleUrl: "https://console.example.test" } });
  assert.equal(start.status, 200, start.text);
  const state = cookieFrom(start.res, "auto_invite_state");
  const confirmationId = service.consent(state, { guildId });
  const comeBack = () => call(`${HOSTED}/auto-invite/complete?state=${encodeURIComponent(state)}&ok=true&confirmationId=${confirmationId}`, { cookies: `auto_invite_state=${state}` });
  return { confirmationId, comeBack };
}

test("the owner confirms after the console's page was closed: the console connects by itself", async () => {
  await withHostedConsole(SOON, async ({ service, call, rows }) => {
    const { confirmationId, comeBack } = await startInvite({ service, call });
    assert.equal((await comeBack()).status, 200);
    service.ownerAnswers(confirmationId);
    await until(async () => (await settings(call)).hostedBotConnectedGuildId === GUILD, "the confirmation was never heard");
    assert.equal(service.guilds.has(GUILD), true);
    assert.equal(rows("hosted-bot.auto-invite.confirmed").length, 1);
    assert.deepEqual((await settings(call)).hostedBotRemovals, []);
  });
});

test("the token is replaced while the Discord window is open: it returns as expired, and a confirmation is removed", async () => {
  await withHostedConsole(SOON, async ({ service, call }) => {
    const { confirmationId, comeBack } = await startInvite({ service, call });
    assert.equal((await call(`${SETTINGS}/regenerate-token`, { body: {} })).status, 200);
    service.ownerAnswers(confirmationId);
    assert.equal((await comeBack()).status, 400);
    await until(() => !service.guilds.has(GUILD), "the registration with the dead token was never removed");
    assert.equal((await settings(call)).hostedBotConnectedGuildId, null);
  });
});

test("Try Again while a server is being connected is refused", async () => {
  await withHostedConsole({}, async ({ service, call, register }) => {
    await register();
    service.fault("unregister", "drop", { times: 2 });
    const { removal } = (await call(`${SETTINGS}/regenerate-token`, { body: {} })).json();
    await startInvite({ service, call });
    const before = sent(service).length;
    assert.equal((await call(`${HOSTED}/unregister/retry`, { body: { id: removal.id } })).status, 409);
    assert.equal(sent(service).length, before);
  });
});

test("the token is replaced while the service is asked to start an invite: the invite is not opened", async () => {
  await withHostedConsole({}, async ({ service, call }) => {
    service.fault("start", "delay", { delayMs: 1500 });
    const starting = call(`${HOSTED}/auto-invite/start`, { body: { consoleUrl: "https://console.example.test" } });
    while (!service.requestsTo("start").length) await pause(20);
    assert.equal((await call(`${SETTINGS}/regenerate-token`, { body: {} })).status, 200);
    const answer = await starting;
    assert.equal(answer.status, 409, answer.text);
    assert.equal(answer.json().authorizeUrl, undefined);
  });
});

test("a start that fails that way leaves a self-hosted console self-hosted", async () => {
  await withHostedConsole({}, async ({ service, call }) => {
    await call(`${SETTINGS}/enable`, { body: { deploymentChoice: "self-hosted", playerRoleIds: "900000000000000001" } });
    service.fault("start", "delay", { delayMs: 1500 });
    const starting = call(`${HOSTED}/auto-invite/start`, { body: { consoleUrl: "https://console.example.test" } });
    while (!service.requestsTo("start").length) await pause(20);
    await call(`${SETTINGS}/regenerate-token`, { body: {} });
    assert.equal((await starting).status, 409);
    const state = await settings(call);
    assert.equal(state.deploymentChoice, "self-hosted");
    assert.equal(state.enabled, true);
  });
});

test("the owner declines after the console's page was closed: the attempt ends here at once, without a message", async () => {
  await withHostedConsole(SOON, async ({ service, call, tempDir }) => {
    const { confirmationId, comeBack } = await startInvite({ service, call });
    assert.equal((await comeBack()).status, 200);
    service.ownerAnswers(confirmationId, "denied");
    await until(async () => (await settings(call)).enabled === false, "the refusal was never heard");
    assert.deepEqual((await settings(call)).hostedBotRemovals, []);
    assert.equal(existsSync(join(tempDir, "runtime/secrets/discord-hosted-bot-removals.json")), false);
  });
});

test("an invite that a newer one for the same server has replaced does not count as open", async () => {
  await withHostedConsole(SOON, async ({ service, call, tempDir }) => {
    const first = await startInvite({ service, call });
    await first.comeBack();
    await until(() => service.requestsTo("confirmation-status").length > 0, "the console never asked");
    const second = await startInvite({ service, call });
    await second.comeBack();
    service.dropInvite(first.confirmationId);
    service.ownerAnswers(second.confirmationId);
    await until(async () => (await settings(call)).hostedBotConnectedGuildId === GUILD, "the second invite was never recorded");
    await until(() => !existsSync(join(tempDir, "runtime/secrets/discord-hosted-bot-control-key-pending.json")), "the replaced invite still counts as open");
  });
});

test("of two open invites one is confirmed: removals still wait for the other", async () => {
  await withHostedConsole(SOON, async ({ service, call, register }) => {
    await register();
    service.fault("unregister", "drop", { times: 2 });
    const { removal } = (await call(`${SETTINGS}/regenerate-token`, { body: {} })).json();
    const other = "444444444444444444";
    const first = await startInvite({ service, call }, other);
    assert.equal((await first.comeBack()).status, 200);
    const second = await startInvite({ service, call });
    assert.equal((await second.comeBack()).status, 200);
    service.ownerAnswers(first.confirmationId);
    await until(async () => (await settings(call)).hostedBotConnectedGuildId === other, "the first invite was never recorded");
    assert.equal((await call(`${HOSTED}/unregister/retry`, { body: { id: removal.id } })).status, 409);
  });
});

test("an attempt that is given up while a server is connected holds nothing back", async () => {
  await withHostedConsole(SOON, async ({ service, call, register }) => {
    await register();
    service.fault("unregister", "drop", { times: 2 });
    const { removal } = (await call(`${SETTINGS}/regenerate-token`, { body: {} })).json();
    const other = "444444444444444444";
    const first = await startInvite({ service, call }, other);
    await first.comeBack();
    service.ownerAnswers(first.confirmationId);
    await until(async () => (await settings(call)).hostedBotConnectedGuildId === other, "the invite was never recorded");
    const start = await call(`${HOSTED}/auto-invite/start`, { body: { consoleUrl: "https://console.example.test" } });
    const cookies = `auto_invite_state=${cookieFrom(start.res, "auto_invite_state")}`;
    assert.equal((await call(`${HOSTED}/auto-invite/abandon`, { body: {}, cookies })).status, 200);
    assert.equal((await call(`${HOSTED}/unregister/retry`, { body: { id: removal.id } })).status, 200);
    assert.equal(service.guilds.has(GUILD), false);
    assert.equal(service.guilds.has(other), true);
  });
});

// --- #1856: an answer that does not say what became of the invite ---

const asked = (service) => service.requestsTo("confirmation-status").length;
const keyFiles = (tempDir) => ["control-key-pending", "removals"].map((name) => join(tempDir, `runtime/secrets/discord-hosted-bot-${name}.json`))
  .filter((path) => existsSync(path)).map((path) => readFileSync(path, "utf8")).join("\n");

for (const [name, body] of [["an HTML page", "<!doctype html><title>One moment</title>"], ["JSON without a status", {}]]) {
  test(`a 200 with ${name} does not end an invite that still waits: the owner's confirmation connects`, async () => {
    await withHostedConsole(SOON, async ({ service, call }) => {
      const { confirmationId, comeBack } = await startInvite({ service, call });
      assert.equal((await comeBack()).status, 200);
      await until(() => asked(service) > 0, "the console never asked");
      service.fault("confirmation-status", "answer", { answer: { status: 200, body } });
      const before = asked(service);
      await until(() => asked(service) > before + 1, "the console stopped asking after an answer it could not read");
      service.ownerAnswers(confirmationId);
      await until(async () => (await settings(call)).hostedBotConnectedGuildId === GUILD, "the confirmation was never heard");
      assert.deepEqual((await settings(call)).hostedBotRemovals, []);
    });
  });
}

test("the owner confirms and the service restarts before it is asked again: the key of the invite is not lost", async () => {
  await withHostedConsole(SOON, async ({ service, call, tempDir }) => {
    const { confirmationId, comeBack } = await startInvite({ service, call });
    assert.equal((await comeBack()).status, 200);
    await until(() => asked(service) > 0, "the console never asked");
    const { controlKey } = JSON.parse(service.requestsTo("start")[0].body);
    service.ownerAnswers(confirmationId);
    service.forgetInvites();
    const before = asked(service);
    await until(() => asked(service) > before + 1 || !keyFiles(tempDir).includes(controlKey), "the console never asked again");
    assert.equal(service.guilds.has(GUILD), true);
    assert.equal(keyFiles(tempDir).includes(controlKey), true, "the service holds a registration whose key was dropped here");
  });
});

test("the owner declines while the console was used with an own bot: the log says that the adapter is closed, and the way out", async () => {
  await withHostedConsole(SOON, async ({ service, call, logs }) => {
    await call(`${SETTINGS}/enable`, { body: { deploymentChoice: "self-hosted", playerRoleIds: "900000000000000001" } });
    const { confirmationId, comeBack } = await startInvite({ service, call });
    assert.equal((await comeBack()).status, 200);
    service.ownerAnswers(confirmationId, "denied");
    await until(() => /Hosted Bot is selected but no Discord server is connected[^\n]*select Self Hosted[^\n]*Regenerate Token/.test(logs()), "the owner was not told");
    assert.equal((await settings(call)).enabled, true);
  });
});

test("an invite that is replaced before it was asked about does not count as open either", async () => {
  await withHostedConsole(SOON, async ({ service, call, tempDir }) => {
    const first = await startInvite({ service, call });
    assert.equal((await first.comeBack()).status, 200);
    const second = await startInvite({ service, call });
    assert.equal((await second.comeBack()).status, 200);
    service.dropInvite(first.confirmationId);
    service.ownerAnswers(second.confirmationId);
    await until(async () => (await settings(call)).hostedBotConnectedGuildId === GUILD, "the second invite was never recorded");
    await until(() => !existsSync(join(tempDir, "runtime/secrets/discord-hosted-bot-control-key-pending.json")), "the replaced invite still counts as open");
    assert.deepEqual((await settings(call)).hostedBotRemovals, []);
  });
});

test("the log says again that the adapter is closed when a later attempt closes it again", async () => {
  await withHostedConsole(SOON, async ({ service, call, logs }) => {
    await call(`${SETTINGS}/enable`, { body: { deploymentChoice: "self-hosted", playerRoleIds: "900000000000000001" } });
    const said = () => logs().split("Hosted Bot is selected but no Discord server is connected").length - 1;
    for (const times of [1, 2]) {
      assert.equal((await call(`${SETTINGS}/choice`, { body: { deploymentChoice: "self-hosted" } })).status, 200);
      const { confirmationId, comeBack } = await startInvite({ service, call });
      assert.equal((await comeBack()).status, 200);
      service.ownerAnswers(confirmationId, "denied");
      await until(() => said() >= times, `not said after attempt ${times}`);
    }
  });
});
