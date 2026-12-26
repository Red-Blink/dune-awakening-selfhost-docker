// What the console says about its registration at the hosted bot service, for
// every answer the service can give (#1852).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearHostedBotConnectedGuild, mintHostedControlKey, persistHostedBotConnectedGuild, readDiscordBotSettingsState } from "../src/integrations/discord/adapterSettings.js";
import { hostedControlKeyStatus } from "../src/integrations/discord/hostedControlKey.js";
import { readHostedRegistration } from "../src/integrations/discord/hostedRegistration.js";
import { fakeServiceRoleHash, startFakeHostedBotService } from "../test-support/fakeHostedBotService.js";

const GUILD = "111111111111111111";
const TOKEN = "adapter-token-of-this-console";
const CONSOLE_URL = "https://console.example";
const OLD_ENV = { ...process.env };
const NOW = Date.parse("2027-01-15T08:00:00.000Z");
// Short limits, so that a service that does not answer is not waited for.
const FAST = { attemptTimeoutMs: 300, budgetMs: 1500, retryDelayMs: 5, minAttemptMs: 50 };

async function withService(run, options = {}) {
  const service = await startFakeHostedBotService(options);
  const repoRoot = mkdtempSync(join(tmpdir(), "hosted-registration-"));
  writeFileSync(join(repoRoot, ".env"), "");
  process.env.DUNE_DISCORD_ADAPTER_TOKEN = TOKEN;
  const config = { repoRoot, mentatLinkConsolesBaseUrl: service.baseUrl };
  const mint = () => mintHostedControlKey(config, { registerUrl: `${service.baseUrl}/register`, consoleUrl: CONSOLE_URL, adapterToken: process.env.DUNE_DISCORD_ADAPTER_TOKEN });
  const registerAtService = (key, guildId = GUILD) => service.register(guildId, { consoleUrl: CONSOLE_URL, adapterToken: process.env.DUNE_DISCORD_ADAPTER_TOKEN, controlKey: key });
  const connect = (ref) => persistHostedBotConnectedGuild(config, { guildId: GUILD, guildName: "Fleetyard", controlKeyRef: ref });
  const connected = async () => {
    const minted = await mint();
    registerAtService(minted.key);
    await connect(minted.ref);
    return minted;
  };
  const read = () => readHostedRegistration(config, { now: () => NOW, client: FAST });
  try {
    await run({ service, config, mint, registerAtService, connect, connected, read });
  } finally {
    process.env = { ...OLD_ENV };
    await service.close();
    rmSync(repoRoot, { recursive: true, force: true });
  }
}
const CHECKED_AT = new Date(NOW).toISOString();

test("off: with no control address nothing is asked", async () => {
  await withService(async ({ service, config, connected, read }) => {
    await connected();
    config.mentatLinkConsolesBaseUrl = "";
    assert.deepEqual(await read(), { state: "off" });
    assert.equal(service.requests.length, 0);
  });
});

test("not_connected: with no recorded connection nothing is asked", async () => {
  await withService(async ({ service, read }) => {
    assert.deepEqual(await read(), { state: "not_connected" });
    assert.equal(service.requests.length, 0);
  });
});

// Connecting again helps only when the service can take a key: with an older one it
// would end in the same place.
test("a connection without a key has to be made again, but not with an older service", async () => {
  await withService(async ({ service, connect, registerAtService, read }) => {
    registerAtService(undefined);
    await connect(undefined);
    assert.deepEqual(await read(), { state: "register_again", checkedAt: CHECKED_AT });
    service.options.olderService = true;
    assert.deepEqual(await read(), { state: "older_service", checkedAt: CHECKED_AT });
    assert.equal(service.requestsTo("registration").length, 0, "nothing is signed without a key");
  });
});

test("confirmed: the service has this server registered with this console, and says which roles it holds", async () => {
  await withService(async ({ service, connected, read }) => {
    await connected();
    const roles = { playerRoleIds: ["900000000000000001"], moderatorRoleIds: [], adminRoleIds: ["1000000000000000003"] };
    service.guilds.get(GUILD).roles = roles;
    assert.deepEqual(await read(), {
      state: "confirmed", checkedAt: CHECKED_AT, keyState: "active",
      roleMappingHash: fakeServiceRoleHash(roles), registrationUpdatedAt: service.guilds.get(GUILD).updatedAt, takesRoles: true
    });
    const [request] = service.requestsTo("registration");
    assert.equal(request.method, "GET");
    assert.equal(request.url.includes("console.example"), false, "the console URL is sent as a hash only");
  });
});

// keyMatches is about the control key only: the service answers active and true
// although the bot can no longer reach this console.
test("a console whose token changed without registering again is not confirmed, although the service still reads active", async () => {
  await withService(async ({ service, config, connected, read }) => {
    await connected();
    process.env.DUNE_DISCORD_ADAPTER_TOKEN = "another-token-set-by-hand";
    assert.equal(hostedControlKeyStatus(config), "register_again");
    assert.deepEqual(await read(), { state: "register_again", checkedAt: CHECKED_AT });
    assert.equal(service.requestsTo("registration").length, 0);
  });
});

test("suspended and unregistered are not confirmed", async () => {
  await withService(async ({ service, connected, read }) => {
    const { key } = await connected();
    service.guilds.get(GUILD).status = "suspended";
    const suspended = await read();
    assert.equal(suspended.state, "suspended");
    assert.match(suspended.roleMappingHash, /^[0-9a-f]{64}$/);

    service.guilds.delete(GUILD);
    service.tombstones.set(GUILD, { controlKey: key, consoleUrl: CONSOLE_URL, result: { unregisteredAt: "2027-01-14T08:00:00.000Z" } });
    assert.deepEqual(await read(), { state: "unregistered", checkedAt: CHECKED_AT, keyState: "active", roleMappingHash: null, registrationUpdatedAt: "2027-01-14T08:00:00.000Z", takesRoles: true });
  });
});

test("an active registration that the key does not belong to is not confirmed", async () => {
  await withService(async ({ service, connected, read }) => {
    await connected();
    service.fault("registration", "answer", { answer: { status: 200, body: { status: "active", keyMatches: false, roleMappingHash: "a".repeat(64), updatedAt: CHECKED_AT } } });
    assert.deepEqual(await read(), { state: "refused", reason: "bad_response", checkedAt: CHECKED_AT });
  });
});

const capabilities = (body) => ({ answer: { status: 200, body } });
for (const [name, options, prepare] of [
  ["no capabilities route (404)", { olderService: true }, () => {}],
  ["a service without the registration read", {}, (service) => service.fault("capabilities", "answer", capabilities({ contract: 1, features: ["control.v1"], control: { available: true } }))],
  ["another contract", {}, (service) => service.fault("capabilities", "answer", capabilities({ contract: 2, features: ["registration.read"] }))],
  ["a proxy that does not forward the read yet", {}, (service) => service.fault("registration", "answer", { answer: { status: 404, body: "Not Found" } })]
]) {
  test(`older_service: ${name}`, async () => {
    await withService(async ({ service, connected, read }) => {
      await connected();
      prepare(service);
      assert.deepEqual(await read(), { state: "older_service", checkedAt: CHECKED_AT });
      if (name !== "a proxy that does not forward the read yet") assert.equal(service.requestsTo("registration").length, 0);
    }, options);
  });
}

for (const route of ["capabilities", "registration"]) {
  for (const [kind, reason] of [["timeout", "timeout"], ["drop", "unreachable"], ["proxy-502", "service_error"]]) {
    test(`unreachable: ${kind} on ${route}, with the time of the attempt`, async () => {
      await withService(async ({ service, connected, read }) => {
        await connected();
        service.fault(route, kind, { times: 2 });
        assert.deepEqual(await read(), { state: "unreachable", reason, checkedAt: CHECKED_AT });
        assert.equal((await read()).state, "confirmed", "the next read works again");
      });
    });
  }
}

test("one lost answer is retried and still confirms", async () => {
  await withService(async ({ service, connected, read }) => {
    await connected();
    service.fault("registration", "drop");
    assert.equal((await read()).state, "confirmed");
  });
});

for (const [reason, prepare] of [
  ["unavailable", (service) => { service.options.controlAvailable = false; }],
  ["rate_limited", (service) => { service.options.requestsPerMinute = 0; }],
  ["proxy_refused", (service) => service.fault("registration", "answer", { answer: { status: 403, body: "Forbidden" } })],
  ["console_mismatch", (service) => { service.guilds.get(GUILD).consoleUrl = "https://other.example"; }],
  ["bad_response", (service) => service.fault("registration", "answer", { times: 2, answer: { status: 200, body: { status: "active" } } })]
]) {
  test(`refused: ${reason}`, async () => {
    await withService(async ({ service, connected, read }) => {
      await connected();
      prepare(service);
      assert.deepEqual(await read(), { state: "refused", reason, checkedAt: CHECKED_AT });
    });
  });
}

test("refused: the service does not accept the key of a connection that has one", async () => {
  await withService(async ({ service, connected, read, registerAtService }) => {
    await connected();
    registerAtService(Buffer.alloc(32, 7).toString("base64url"));
    assert.deepEqual(await read(), { state: "refused", reason: "unauthorized", checkedAt: CHECKED_AT });
    assert.equal(service.requestsTo("registration").length, 1);
  });
});

// Capabilities says the service is fine, but it cannot check this server. When that lasts
// only connecting again helps, so it is not the same as "unavailable".
test("refused: a lasting 503 for this server only", async () => {
  await withService(async ({ service, connected, read }) => {
    await connected();
    service.fault("registration", "answer", { times: 2, answer: { status: 503, body: { error: { code: "unavailable", message: "x" } } } });
    assert.deepEqual(await read(), { state: "refused", reason: "server_check_failed", checkedAt: CHECKED_AT });
  });
});

test("a read ends after its overall limit, however many keys there are", async () => {
  await withService(async ({ service, config, connected, mint, registerAtService }) => {
    await connected();
    for (let count = 0; count < 3; count += 1) await mint();
    registerAtService(Buffer.alloc(32, 7).toString("base64url"));
    service.fault("registration", "delay", { times: 9, delayMs: 250 });
    const answer = await readHostedRegistration(config, { now: () => NOW, client: { ...FAST, attemptTimeoutMs: 1000 }, overallMs: 400 });
    assert.deepEqual(answer, { state: "unreachable", reason: "timeout", checkedAt: CHECKED_AT });
    const asked = service.requestsTo("registration").length;
    assert.ok(asked >= 1 && asked < 4, `${asked} of 4 keys were tried`);
  });
});

// After an answer that got lost the service may hold the newer key.
test("a pending key is tried when the service no longer takes the active one", async () => {
  await withService(async ({ service, connected, mint, read, registerAtService }) => {
    await connected();
    registerAtService((await mint()).key);
    const answer = await read();
    assert.equal(answer.state, "confirmed");
    assert.equal(answer.keyState, "pending");
    assert.equal(service.requestsTo("registration").length, 2);
  });
});

test("a connection whose key is only pending is confirmed when the service takes that key, and refused when not", async () => {
  await withService(async ({ connect, mint, read, registerAtService }) => {
    const { key } = await mint();
    await connect(undefined);
    // Not register_again: a wrong clock gives the same 401, and connecting again would not help.
    assert.deepEqual(await read(), { state: "refused", reason: "unauthorized", checkedAt: CHECKED_AT });
    registerAtService(key);
    assert.equal((await read()).state, "confirmed");
  });
});

test("a pending key that went out with another token is not tried", async () => {
  await withService(async ({ service, connect, mint, read, registerAtService }) => {
    registerAtService((await mint()).key);
    process.env.DUNE_DISCORD_ADAPTER_TOKEN = "another-token-set-by-hand";
    await connect(undefined);
    assert.deepEqual(await read(), { state: "register_again", checkedAt: CHECKED_AT });
    assert.equal(service.requestsTo("registration").length, 0);
  });
});

test("an answer about a connection that changed meanwhile is not used", async () => {
  await withService(async ({ service, config, connected, read }) => {
    await connected();
    service.fault("registration", "delay", { delayMs: 150 });
    const reading = read();
    while (!service.requestsTo("registration").length) await new Promise((resolve) => setTimeout(resolve, 5));
    await clearHostedBotConnectedGuild(config);
    assert.deepEqual(await reading, { state: "refused", reason: "changed", checkedAt: CHECKED_AT });
    assert.deepEqual(await read(), { state: "not_connected" });
  });
});

test("a refusal of a key that was replaced meanwhile is not used either", async () => {
  await withService(async ({ service, config, connected, read, registerAtService }) => {
    await connected();
    registerAtService(Buffer.alloc(32, 7).toString("base64url"));
    service.fault("registration", "delay", { delayMs: 150 });
    const reading = read();
    while (!service.requestsTo("registration").length) await new Promise((resolve) => setTimeout(resolve, 5));
    await clearHostedBotConnectedGuild(config);
    assert.equal((await reading).reason, "changed");
  });
});

test("a 503 about a connection that ended meanwhile gives no advice about it", async () => {
  await withService(async ({ service, config, connected }) => {
    await connected();
    service.fault("registration", "answer", { times: 2, answer: { status: 503, body: { error: { code: "unavailable", message: "x" } } } });
    const reading = readHostedRegistration(config, { now: () => NOW, client: { ...FAST, retryDelayMs: 200 } });
    while (!service.requestsTo("registration").length) await new Promise((resolve) => setTimeout(resolve, 5));
    await clearHostedBotConnectedGuild(config);
    assert.equal((await reading).reason, "changed");
  });
});

test("a connection that ended during the first question is not reported as one without a key", async () => {
  await withService(async ({ service, config, connected, read }) => {
    await connected();
    service.fault("capabilities", "delay", { delayMs: 150 });
    const reading = read();
    while (!service.requestsTo("capabilities").length) await new Promise((resolve) => setTimeout(resolve, 5));
    await clearHostedBotConnectedGuild(config);
    assert.equal((await reading).reason, "changed");
    assert.equal(service.requestsTo("registration").length, 0);
  });
});

test("the settings state says whether the service can be asked", () => {
  assert.equal(readDiscordBotSettingsState({}).hostedControlConfigured, false);
  assert.equal(readDiscordBotSettingsState({ mentatLinkConsolesBaseUrl: "https://bot.example/api/consoles" }).hostedControlConfigured, true);
});
