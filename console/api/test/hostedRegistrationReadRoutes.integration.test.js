// GET .../hosted-bot/registration with a real console process and the stand-in
// for the hosted bot service (#1852).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { auditLogPath, cookieFrom, getFreePort, login, startConsole, stopProcess, waitForHealth } from "../test-support/consoleHarness.js";
import { startFakeHostedBotService } from "../test-support/fakeHostedBotService.js";
import { actionForRoute } from "../src/actions.js";
import { evaluate } from "../src/policy.js";

const PASSWORD = "correct-password";
const GUILD = "333333333333333333";
const CONSOLE_URL = "https://console.example.test";
const HOSTED = "/api/integrations/discord/hosted-bot";
const ROUTE = `${HOSTED}/registration`;

test("the registration read is for the owner only", () => {
  const action = actionForRoute(ROUTE, "GET");
  assert.equal(action, "settings:discord-bot-read");
  assert.equal(evaluate({ tier: "owner" }, action), true);
  for (const tier of ["admin", "moderator", "player"]) assert.equal(evaluate({ tier }, action), false, tier);
});

async function withConsole(env, run) {
  const service = await startFakeHostedBotService();
  const discord = createServer((req, res) => {
    req.resume();
    const body = {
      "/oauth2/token": { access_token: "discord-access", token_type: "Bearer", expires_in: 604800 },
      "/users/@me": { id: "222222222222222222", username: "owner" },
      "/users/@me/guilds": [{ id: GUILD, name: "Fleetyard", owner: true }]
    }[new URL(req.url, "http://localhost").pathname];
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body || {}));
  });
  await new Promise((resolve) => discord.listen(0, "127.0.0.1", resolve));
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-registration-routes-"));
  const child = startConsole(port, tempDir, {
    ADMIN_PASSWORD: PASSWORD, ...service.env(),
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id", DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}${HOSTED}/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discord.address().port}`, ...env
  });
  const shown = [];
  try {
    await waitForHealth(port, 20000, child.logs);
    const session = await login(port, { password: PASSWORD });
    const call = async (path, { body, cookies = "", headers = {}, signedIn = true } = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: body ? "POST" : "GET", redirect: "manual",
        headers: { ...(signedIn ? { cookie: `asc_session=${session.cookie}${cookies ? `; ${cookies}` : ""}`, "x-csrf-token": session.csrf } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined
      });
      const text = await res.text();
      shown.push(`${JSON.stringify([...res.headers])}${text}`);
      return { status: res.status, res, text, json: () => JSON.parse(text) };
    };
    const register = async () => {
      await call("/api/settings/discord-bot/enable", { body: { deploymentChoice: "hosted", playerRoleIds: "900000000000000001" } });
      const start = await call(`${HOSTED}/oauth/start`);
      const state = cookieFrom(start.res, "hosted_bot_oauth_state");
      const callback = await call(`${HOSTED}/oauth/callback?code=ok&state=${encodeURIComponent(state)}`, { cookies: `hosted_bot_oauth_state=${state}` });
      const handle = cookieFrom(callback.res, "hosted_bot_registration_handle");
      const answer = await call(`${HOSTED}/register`, { cookies: `hosted_bot_registration_handle=${handle}`, body: { guildId: GUILD, guildName: "Fleetyard", consoleUrl: CONSOLE_URL } });
      assert.equal(answer.status, 200, answer.text);
    };
    const rows = () => readFileSync(auditLogPath(tempDir), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((row) => row.action === "hosted-bot.registration.read");
    await run({ service, call, register, rows });

    const secrets = service.requestsTo("register").flatMap(({ body }) => { const { controlKey, adapterToken } = JSON.parse(body); return [controlKey, adapterToken]; })
      .concat(service.requests.flatMap(({ headers }) => [headers["x-mentat-console-signature"], headers["x-mentat-console-nonce"]])).filter(Boolean);
    // The one answer that shows the adapter token is the enable's own.
    const answers = shown.filter((text) => text.includes('"checkedAt"') || text.includes('"state"'));
    const written = [...answers, child.logs(), readFileSync(auditLogPath(tempDir), "utf8")].join("\n");
    for (const secret of secrets) assert.equal(written.includes(secret), false, "a secret was shown or logged");
    if (existsSync(join(tempDir, ".env"))) assert.equal(readFileSync(join(tempDir, ".env"), "utf8").includes("x-mentat"), false);
  } finally {
    await stopProcess(child.child);
    await service.close();
    discord.closeAllConnections?.();
    await new Promise((resolve) => discord.close(resolve));
    rmSync(tempDir, { recursive: true, force: true });
  }
}

test("registers, reads its registration, and says what the service answers", async () => {
  await withConsole({}, async ({ service, call, register, rows }) => {
    assert.equal((await call(ROUTE, { signedIn: false })).status, 401);
    assert.deepEqual((await call(ROUTE)).json(), { state: "not_connected" });
    assert.deepEqual(rows(), [], "nothing was asked");
    assert.equal((await call("/api/settings/discord-bot")).json().hostedControlConfigured, true);
    await register();

    const before = service.requests.length;
    const crossSite = await call(ROUTE, { headers: { "sec-fetch-site": "cross-site" } });
    assert.equal(crossSite.status, 403);
    assert.equal(service.requests.length, before, "another site cannot make the console ask");

    const answer = await call(`${ROUTE}?note=not-for-the-audit-log`);
    assert.equal(answer.status, 200, answer.text);
    assert.equal(answer.res.headers.get("cache-control"), "no-store");
    const { checkedAt, ...rest } = answer.json();
    assert.ok(Math.abs(Date.parse(checkedAt) - Date.now()) < 60_000);
    const guild = service.guilds.get(GUILD);
    assert.deepEqual(Object.keys(rest).sort(), ["registrationUpdatedAt", "roleMappingHash", "state"]);
    assert.equal(rest.state, "confirmed");
    assert.equal(rest.registrationUpdatedAt, guild.updatedAt);
    assert.deepEqual(rows().map(({ detail }) => detail), [
      { ok: false, reason: "cross_site_navigation" },
      { ok: true, state: "confirmed", control: "active" }
    ]);
    assert.equal(JSON.stringify(rows()).includes("not-for-the-audit-log"), false);

    service.fault("registration", "proxy-502", { times: 2 });
    const failed = (await call(ROUTE)).json();
    assert.equal(failed.state, "unreachable");
    assert.ok(Date.parse(failed.checkedAt));
    service.guilds.get(GUILD).controlKey = undefined;
    assert.equal((await call(ROUTE)).json().reason, "unauthorized");
    assert.deepEqual(rows().slice(-2).map(({ detail }) => detail), [
      { ok: false, state: "unreachable", reason: "service_error" },
      { ok: false, state: "refused", reason: "unauthorized" }
    ]);
    // Reading changes nothing here.
    assert.equal((await call("/api/settings/discord-bot")).json().hostedBotConnectedGuildId, GUILD);
  });
});

test("tabs that ask at the same time share one read", async () => {
  await withConsole({}, async ({ service, call, register, rows }) => {
    await register();
    service.fault("registration", "delay", { delayMs: 500 });
    const answers = await Promise.all([call(ROUTE), call(ROUTE), call(ROUTE)]);
    assert.deepEqual(answers.map((answer) => answer.json().state), ["confirmed", "confirmed", "confirmed"]);
    assert.equal(service.requestsTo("registration").length, 1);
    assert.equal(rows().length, 3, "each caller is on record");
  });
});

test("with no control address the route says off and asks nothing", async () => {
  await withConsole({ MENTAT_LINK_CONSOLES_BASE_URL: "" }, async ({ service, call, register, rows }) => {
    await register();
    const before = service.requests.length;
    assert.deepEqual((await call(ROUTE)).json(), { state: "off" });
    assert.equal((await call("/api/settings/discord-bot")).json().hostedControlConfigured, false);
    assert.equal(service.requests.length, before);
    assert.deepEqual(rows(), []);
  });
});
