// The control key on its way through the real registration routes, with a real
// console process and the stand-in for the hosted bot service.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { auditLogPath, cookieFrom, getFreePort, login, startConsole, stopProcess, waitForHealth } from "../test-support/consoleHarness.js";
import { startFakeHostedBotService } from "../test-support/fakeHostedBotService.js";
import { createHostedControlClient } from "../src/integrations/discord/hostedControlClient.js";

const PASSWORD = "correct-password";
const GUILD = "333333333333333333";
const CONSOLE_URL = "https://console.example.test";
const HOSTED = "/api/integrations/discord/hosted-bot";

async function startFakeDiscord() {
  const server = createServer((req, res) => {
    req.resume();
    const path = new URL(req.url, "http://localhost").pathname;
    const body = {
      "/oauth2/token": { access_token: "discord-access", token_type: "Bearer", expires_in: 604800 },
      "/users/@me": { id: "222222222222222222", username: "owner" },
      "/users/@me/guilds": [{ id: GUILD, name: "Fleetyard", owner: true }]
    }[path];
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body || {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

// The console has asked the service what it supports, and waits for the answer.
async function probed(service) {
  for (let waited = 0; !service.requestsTo("capabilities").length; waited += 10) {
    assert.ok(waited < 10000, "the console never asked the service what it supports");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function withConsole({ service: serviceOptions, env = {} }, run) {
  const service = await startFakeHostedBotService(serviceOptions);
  const discord = await startFakeDiscord();
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-control-routes-"));
  const child = startConsole(port, tempDir, {
    ADMIN_PASSWORD: PASSWORD, ...service.env(),
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id", DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}${HOSTED}/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: discord.url, ...env
  });
  const seen = []; // everything the console answered to the browser
  try {
    await waitForHealth(port, 20000, child.logs);
    const session = await login(port, { password: PASSWORD });
    const call = async (path, { body, cookies = "" } = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: body ? "POST" : "GET", redirect: "manual",
        headers: { cookie: `asc_session=${session.cookie}${cookies ? `; ${cookies}` : ""}`, "x-csrf-token": session.csrf, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined
      });
      const text = await res.text();
      seen.push(`${JSON.stringify([...res.headers])}${text}`);
      return { status: res.status, res, text, json: () => JSON.parse(text) };
    };
    // Registers directly, through the whole sign-in with (fake) Discord.
    const register = async () => {
      const start = await call(`${HOSTED}/oauth/start`);
      const state = cookieFrom(start.res, "hosted_bot_oauth_state");
      const callback = await call(`${HOSTED}/oauth/callback?code=ok&state=${encodeURIComponent(state)}`, { cookies: `hosted_bot_oauth_state=${state}` });
      const handle = cookieFrom(callback.res, "hosted_bot_registration_handle");
      return call(`${HOSTED}/register`, { cookies: `hosted_bot_registration_handle=${handle}`, body: { guildId: GUILD, guildName: "Fleetyard", consoleUrl: CONSOLE_URL } });
    };
    // Starts an auto-invite and comes back from the Discord window.
    const invite = async () => {
      const start = await call(`${HOSTED}/auto-invite/start`, { body: { consoleUrl: CONSOLE_URL } });
      assert.equal(start.status, 200, start.text);
      const state = cookieFrom(start.res, "auto_invite_state");
      const confirmationId = service.consent(state, { guildId: GUILD });
      const complete = await call(`${HOSTED}/auto-invite/complete?ok=true&state=${state}&confirmationId=${confirmationId}`, { cookies: `auto_invite_state=${state}` });
      assert.equal(complete.status, 200);
      return confirmationId;
    };
    const poll = async (confirmationId) => (await call(`${HOSTED}/auto-invite/confirmation-status?confirmationId=${confirmationId}`, { cookies: `auto_invite_confirmation_id=${confirmationId}` })).json();
    const files = () => readdirSync(join(tempDir, "runtime", "secrets")).filter((name) => name.includes("control-key"));
    const activeKey = () => JSON.parse(readFileSync(join(tempDir, "runtime", "secrets", "discord-hosted-bot-control-key.json"), "utf8")).key;
    const audits = (action) => readFileSync(auditLogPath(tempDir), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((row) => row.action === action).map((row) => row.detail);
    // Whether the service takes a request signed with the key the console kept.
    const signedRead = (key) => createHostedControlClient({ baseUrl: service.baseUrl }).readRegistration({ guildId: GUILD, key, consoleUrl: CONSOLE_URL });
    const enable = () => call("/api/settings/discord-bot/enable", { body: { deploymentChoice: "hosted", playerRoleIds: "900000000000000001" } });
    await run({ service, call, register, invite, poll, files, activeKey, audits, signedRead, enable, tempDir });

    // Whatever the test did: no key in an answer, a log line, the audit log or .env.
    const keys = service.requests.flatMap(({ body }) => (body.includes("controlKey") ? [JSON.parse(body).controlKey] : []));
    const written = [...seen, child.logs(), readFileSync(auditLogPath(tempDir), "utf8"), existsSync(join(tempDir, ".env")) ? readFileSync(join(tempDir, ".env"), "utf8") : ""].join("\n");
    for (const key of keys) assert.equal(written.includes(key), false, "a control key was shown or logged");
  } finally {
    await stopProcess(child.child);
    await service.close();
    discord.server.closeAllConnections?.();
    await new Promise((resolve) => discord.server.close(resolve));
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const sentKeys = (service, route) => service.requestsTo(route).map(({ body }) => JSON.parse(body).controlKey);

test("register: sends a new control key, keeps it once accepted, and the service takes its signature", async () => {
  await withConsole({}, async ({ service, register, enable, files, activeKey, audits, signedRead, tempDir }) => {
    await enable();
    const answer = await register();
    assert.equal(answer.status, 200, answer.text);
    assert.deepEqual(answer.json(), { ok: true });
    assert.deepEqual(files(), ["discord-hosted-bot-control-key.json"]);
    if (process.platform !== "win32") assert.equal(statSync(join(tempDir, "runtime", "secrets", files()[0])).mode & 0o777, 0o600);
    assert.deepEqual(sentKeys(service, "register"), [activeKey()]);
    assert.equal((await signedRead(activeKey())).status, "active");
    assert.deepEqual(audits("hosted-bot.register"), [{ ok: true, guildId: GUILD, control: "stored" }]);

    // Registering again replaces the key on both sides.
    const old = activeKey();
    assert.equal((await register()).status, 200);
    assert.notEqual(activeKey(), old);
    assert.equal((await signedRead(activeKey())).status, "active");
    await assert.rejects(signedRead(old), (error) => error.code === "unauthorized");
  });
});

test("register: with no base URL the request is the one it always was", async () => {
  await withConsole({ env: { MENTAT_LINK_CONSOLES_BASE_URL: "" } }, async ({ service, register, enable, files, audits }) => {
    await enable();
    assert.equal((await register()).status, 200);
    assert.deepEqual(Object.keys(JSON.parse(service.requestsTo("register")[0].body)).sort(), ["adapterToken", "consoleUrl", "discordAccessToken", "guildId"]);
    assert.deepEqual(files(), []);
    assert.deepEqual(audits("hosted-bot.register"), [{ ok: true, guildId: GUILD }]);
  });
});

for (const [name, options] of [["an older service", { olderService: true }], ["a service that cannot store keys", { controlAvailable: false }]]) {
  test(`${name}: connects as before, is sent no key, and none is kept`, async () => {
    await withConsole({ service: options }, async ({ service, call, register, invite, poll, enable, files, audits }) => {
      await enable();
      assert.equal((await register()).status, 200);
      const confirmationId = await invite();
      service.ownerAnswers(confirmationId);
      assert.equal((await poll(confirmationId)).status, "confirmed");
      assert.deepEqual([...sentKeys(service, "register"), ...sentKeys(service, "start")], [undefined, undefined]);
      assert.deepEqual(files(), []);
      assert.equal((await call("/api/settings/discord-bot")).json().hostedBotConnectedGuildId, GUILD);
      assert.deepEqual(audits("hosted-bot.register"), [{ ok: true, guildId: GUILD, control: "unsupported" }]);
      assert.deepEqual(audits("hosted-bot.auto-invite.start"), [{ ok: true, control: "unsupported" }]);
    });
  });
}

test("register: when the service cannot say what it supports, the key is sent and dropped if it is not taken", async () => {
  await withConsole({ service: { olderService: true } }, async ({ service, register, enable, files, audits }) => {
    await enable();
    service.fault("capabilities", "drop", { times: 2 }); // the probe is retried once
    assert.equal((await register()).status, 200);
    assert.equal(sentKeys(service, "register").filter(Boolean).length, 1);
    assert.deepEqual(files(), []);
    assert.deepEqual(audits("hosted-bot.register"), [{ ok: true, guildId: GUILD, control: "none" }]);
  });
});

test("auto-invite: a token replaced while the service is asked what it supports is not the one sent", async () => {
  await withConsole({}, async ({ service, call, enable }) => {
    await enable();
    service.fault("capabilities", "delay", { delayMs: 1500 });
    const starting = call(`${HOSTED}/auto-invite/start`, { body: { consoleUrl: CONSOLE_URL } });
    await probed(service);
    const regenerated = await call("/api/settings/discord-bot/regenerate-token", { body: {} });
    assert.equal(regenerated.status, 200);
    assert.equal((await starting).status, 200);
    assert.equal(JSON.parse(service.requestsTo("start")[0].body).adapterToken, regenerated.json().token);
  });
});

test("register: a console switched to the self-hosted bot while the service is asked sends nothing and stays switched", async () => {
  await withConsole({}, async ({ service, call, register, enable, files, audits }) => {
    await enable();
    service.fault("capabilities", "delay", { delayMs: 1500 });
    const registering = register();
    await probed(service);
    assert.equal((await call("/api/settings/discord-bot/choice", { body: { deploymentChoice: "self-hosted" } })).status, 200);
    assert.equal((await registering).status, 403);
    assert.equal(service.requestsTo("register").length, 0);
    assert.deepEqual(files(), []);
    assert.deepEqual(audits("hosted-bot.register"), [{ ok: false, reason: "not_hosted_choice" }]);
    assert.equal((await call("/api/settings/discord-bot")).json().deploymentChoice, "self-hosted");
  });
});

test("register: a success whose body is cut off keeps the new key as pending", async () => {
  await withConsole({}, async ({ service, register, enable, files, audits }) => {
    await enable();
    await register();
    service.fault("register", "cut-body");
    assert.equal((await register()).status, 200);
    assert.deepEqual(files(), ["discord-hosted-bot-control-key-pending.json"]);
    assert.equal(audits("hosted-bot.register").at(-1).control, "unknown");
  });
});

test("register: a refusal keeps the key of the existing connection; a lost answer keeps both", async () => {
  await withConsole({}, async ({ service, register, enable, files, activeKey, signedRead }) => {
    await enable();
    await register();
    const old = activeKey();
    service.fault("register", "answer", { answer: { status: 403, body: { error: "no" } } });
    assert.equal((await register()).status, 502);
    assert.deepEqual(files(), ["discord-hosted-bot-control-key.json"]);
    assert.equal(activeKey(), old);
    assert.equal((await signedRead(old)).status, "active");

    service.fault("register", "lost");
    assert.equal((await register()).status, 502);
    assert.equal(activeKey(), old);
    assert.equal(files().length, 2, "the service may hold the new key now, so it is not thrown away");
    assert.equal(service.requestsTo("register").length, 3, "a registration is never sent twice");
  });
});

test("auto-invite: the key becomes active when the owner has confirmed, not before", async () => {
  await withConsole({}, async ({ service, call, invite, poll, files, activeKey, signedRead, audits }) => {
    const confirmationId = await invite();
    assert.deepEqual(files(), ["discord-hosted-bot-control-key-pending.json"]);
    assert.equal((await poll(confirmationId)).status, "pending");
    assert.deepEqual(files(), ["discord-hosted-bot-control-key-pending.json"]);
    service.ownerAnswers(confirmationId);
    assert.equal((await poll(confirmationId)).status, "confirmed");
    assert.equal((await poll(confirmationId)).status, "confirmed");
    assert.deepEqual(files(), ["discord-hosted-bot-control-key.json"]);
    assert.deepEqual(sentKeys(service, "start"), [activeKey()]);
    assert.equal((await signedRead(activeKey())).status, "active");
    assert.equal(audits("hosted-bot.auto-invite.confirmation-status").at(-1).status, "confirmed");

    // A second attempt that the owner declines changes nothing.
    const before = activeKey();
    const second = await invite();
    service.ownerAnswers(second, "denied");
    assert.equal((await poll(second)).status, "denied");
    assert.deepEqual(files(), ["discord-hosted-bot-control-key.json"]);
    assert.equal(activeKey(), before);
    assert.equal((await signedRead(before)).status, "active");

    assert.equal((await call("/api/settings/discord-bot/disable", { body: {} })).status, 200);
    assert.deepEqual(files(), []);
  });
});

test("auto-invite: a confirmation the page only reports as abandoned still activates the key", async () => {
  await withConsole({}, async ({ service, call, invite, activeKey, signedRead }) => {
    const confirmationId = await invite();
    service.ownerAnswers(confirmationId);
    const abandoned = await call(`${HOSTED}/auto-invite/abandon`, { body: {}, cookies: `auto_invite_confirmation_id=${confirmationId}` });
    assert.equal(abandoned.json().confirmed, true);
    assert.equal((await signedRead(activeKey())).status, "active");
  });
});

test("auto-invite: the roles that are set are sent once, by the poll or by abandon", async () => {
  await withConsole({}, async ({ service, enable, invite, poll, audits }) => {
    await enable();
    const confirmationId = await invite();
    await poll(confirmationId);
    assert.equal(service.requestsTo("roles").length, 0, "not before the owner has confirmed");
    service.ownerAnswers(confirmationId);
    assert.equal((await poll(confirmationId)).status, "confirmed");
    assert.equal((await poll(confirmationId)).status, "confirmed");
    assert.equal(service.requestsTo("roles").length, 1);
    assert.deepEqual(service.guilds.get(GUILD).roles.playerRoleIds, ["900000000000000001"]);
    assert.deepEqual(audits("hosted-bot.roles.sync"), [{ ok: true, trigger: "connect", state: "synced", control: "active" }]);
  });
  await withConsole({}, async ({ service, call, enable, invite }) => {
    await enable();
    const confirmationId = await invite();
    service.ownerAnswers(confirmationId);
    const abandoned = await call(`${HOSTED}/auto-invite/abandon`, { body: {}, cookies: `auto_invite_confirmation_id=${confirmationId}` });
    assert.equal(abandoned.json().confirmed, true);
    assert.deepEqual(service.guilds.get(GUILD).roles.playerRoleIds, ["900000000000000001"]);
  });
});

test("auto-invite: a failed start, a failed return and an older service leave no key", async () => {
  await withConsole({}, async ({ service, call, enable, files, invite, poll }) => {
    await enable();
    service.fault("start", "drop");
    assert.equal((await call(`${HOSTED}/auto-invite/start`, { body: { consoleUrl: CONSOLE_URL } })).status, 502);
    assert.deepEqual(files(), []);

    const start = await call(`${HOSTED}/auto-invite/start`, { body: { consoleUrl: CONSOLE_URL } });
    const state = cookieFrom(start.res, "auto_invite_state");
    assert.equal(files().length, 1);
    await call(`${HOSTED}/auto-invite/complete?ok=false&reason=denied&state=${state}`, { cookies: `auto_invite_state=${state}` });
    assert.deepEqual(files(), []);

    service.options.olderService = true;
    const confirmationId = await invite();
    service.ownerAnswers(confirmationId);
    assert.equal((await poll(confirmationId)).status, "confirmed");
    assert.deepEqual(files(), []);
  });
});
