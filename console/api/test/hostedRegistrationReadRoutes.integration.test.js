// GET .../hosted-bot/registration with a real console process and the stand-in
// for the hosted bot service (#1852).
import assert from "node:assert/strict";
import test from "node:test";
import { GUILD, withHostedConsole } from "../test-support/hostedConsole.js";
import { actionForRoute } from "../src/actions.js";
import { evaluate } from "../src/policy.js";

const ROUTE = "/api/integrations/discord/hosted-bot/registration";

test("the registration read is for the owner only", () => {
  const action = actionForRoute(ROUTE, "GET");
  assert.equal(action, "settings:discord-bot-read");
  assert.equal(evaluate({ tier: "owner" }, action), true);
  for (const tier of ["admin", "moderator", "player"]) assert.equal(evaluate({ tier }, action), false, tier);
});

test("registers, reads its registration, and says what the service answers", async () => {
  await withHostedConsole({}, async ({ service, call, register, rows }) => {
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
    assert.deepEqual(Object.keys(rest).sort(), ["registrationUpdatedAt", "roleMappingHash", "roleSync", "state"]);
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
  await withHostedConsole({}, async ({ service, call, register, rows }) => {
    await register();
    service.fault("registration", "delay", { delayMs: 500 });
    const answers = await Promise.all([call(ROUTE), call(ROUTE), call(ROUTE)]);
    assert.deepEqual(answers.map((answer) => answer.json().state), ["confirmed", "confirmed", "confirmed"]);
    assert.equal(service.requestsTo("registration").length, 1);
    assert.equal(rows().length, 3, "each caller is on record");
  });
});

test("with no control address the route says off and asks nothing", async () => {
  await withHostedConsole({ MENTAT_LINK_CONSOLES_BASE_URL: "" }, async ({ service, call, register, rows }) => {
    await register();
    const before = service.requests.length;
    assert.deepEqual((await call(ROUTE)).json(), { state: "off" });
    assert.equal((await call("/api/settings/discord-bot")).json().hostedControlConfigured, false);
    assert.equal(service.requests.length, before);
    assert.deepEqual(rows(), []);
  });
});
