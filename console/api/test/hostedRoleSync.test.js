// Sending the role mapping to the hosted bot service, and what the console says
// about it, for every answer the service can give (#1774).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearHostedBotConnectedGuild, mintHostedControlKey, persistHostedBotConnectedGuild, updateDiscordBotRoleIds } from "../src/integrations/discord/adapterSettings.js";
import { readHostedControlKeys } from "../src/integrations/discord/hostedControlKey.js";
import { createHostedControlClient } from "../src/integrations/discord/hostedControlClient.js";
import { createHostedRoleSync } from "../src/integrations/discord/hostedRoleSync.js";
import { fakeServiceRoleHash, startFakeHostedBotService } from "../test-support/fakeHostedBotService.js";

const GUILD = "111111111111111111";
const TOKEN = "adapter-token-of-this-console";
const CONSOLE_URL = "https://console.example";
const PLAYER = "900000000000000001";
const MODERATOR = "900000000000000002";
const ADMIN = "1000000000000000003";
const STATE_FILE = "runtime/generated/discord-hosted-bot-role-sync.json";
const OLD_ENV = { ...process.env };
const FAST = { attemptTimeoutMs: 600, budgetMs: 2500, retryDelayMs: 5, minAttemptMs: 50 };
const unavailable = { answer: { status: 503, body: { error: { code: "unavailable", message: "x" } } } };

// One clock for the console and the service, moved by the test. Timers do not run
// by themselves: `later(seconds)` moves the clock and runs the one that is due.
async function withSync(run, options = {}) {
  const clock = { ms: Date.parse("2027-01-15T08:00:00.000Z") };
  const service = await startFakeHostedBotService({ now: () => clock.ms, ...options });
  const repoRoot = mkdtempSync(join(tmpdir(), "hosted-role-sync-"));
  writeFileSync(join(repoRoot, ".env"), "");
  process.env.DUNE_DISCORD_ADAPTER_TOKEN = TOKEN;
  for (const tier of ["PLAYER", "MODERATOR", "ADMIN"]) process.env[`DISCORD_${tier}_ROLE_IDS`] = "";
  const config = { repoRoot, mentatLinkConsolesBaseUrl: service.baseUrl };
  const results = [];
  let timer = null;
  const create = (more = {}) => {
    timer = null;
    return createHostedRoleSync(config, {
      now: () => clock.ms, client: FAST, onResult: (entry) => results.push(entry),
      setTimer: (fn, ms) => (timer = { fn, at: clock.ms + ms }), clearTimer: (old) => { if (timer === old) timer = null; }, ...more
    });
  };
  const mint = () => mintHostedControlKey(config, { registerUrl: `${service.baseUrl}/register`, consoleUrl: CONSOLE_URL, adapterToken: process.env.DUNE_DISCORD_ADAPTER_TOKEN });
  const registerAtService = (key) => service.register(GUILD, { consoleUrl: CONSOLE_URL, adapterToken: process.env.DUNE_DISCORD_ADAPTER_TOKEN, controlKey: key });
  const connect = async () => {
    const minted = await mint();
    registerAtService(minted.key);
    await persistHostedBotConnectedGuild(config, { guildId: GUILD, guildName: "Fleetyard", controlKeyRef: minted.ref });
    return minted;
  };
  const save = (roles) => updateDiscordBotRoleIds(config, roles);
  const later = async (seconds) => {
    clock.ms += seconds * 1000;
    if (timer && timer.at <= clock.ms) { const { fn } = timer; timer = null; await fn(); }
  };
  const held = () => service.guilds.get(GUILD).roles;
  const statePath = join(repoRoot, STATE_FILE);
  const stored = () => { try { return JSON.parse(readFileSync(statePath, "utf8")); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };
  try {
    await run({ service, config, sync: create(), create, clock, mint, registerAtService, connect, save, later, held, stored, statePath, results, armed: () => timer !== null });
  } finally {
    process.env = { ...OLD_ENV };
    await service.close();
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

const roleSyncOf = async (sync) => (await sync.readRegistration()).roleSync;
const strip = ({ checkedAt: _checkedAt, ...rest }) => rest;

test("with no control address, or no connection, nothing is asked", async () => {
  await withSync(async ({ service, config, sync, connect, save }) => {
    await save({ player: [PLAYER] });
    assert.deepEqual(await sync.push("save"), { state: "not_connected" });
    assert.equal("roleSync" in await sync.readRegistration(), false);
    await connect();
    config.mentatLinkConsolesBaseUrl = "";
    assert.deepEqual(await sync.push("save"), { state: "off" });
    assert.deepEqual(await sync.readRegistration(), { state: "off" });
    assert.equal(service.requests.length, 0);
  });
});

test("synced: the whole mapping is sent once, and the service holds it", async () => {
  await withSync(async ({ service, sync, connect, save, held, stored, results }) => {
    await connect();
    service.guilds.get(GUILD).roles = { playerRoleIds: ["900000000000000009"], moderatorRoleIds: [], adminRoleIds: [] };
    await save({ player: [PLAYER, PLAYER], moderator: [MODERATOR], admin: [ADMIN] });
    assert.equal((await roleSyncOf(sync)).state, "differs", "not sent yet");
    assert.deepEqual(strip(await sync.push("save")), { state: "synced" });
    const [request, ...more] = service.requestsTo("roles");
    assert.equal(more.length, 0);
    assert.equal(request.method, "PUT");
    assert.deepEqual(JSON.parse(request.body), { consoleUrl: CONSOLE_URL, playerRoleIds: [PLAYER], moderatorRoleIds: [MODERATOR], adminRoleIds: [ADMIN] });
    assert.deepEqual(held(), { playerRoleIds: [PLAYER], moderatorRoleIds: [MODERATOR], adminRoleIds: [ADMIN] });
    assert.deepEqual(strip(await roleSyncOf(sync)), { state: "synced" });
    assert.equal(stored(), null, "nothing is left to check");
    assert.deepEqual(results.map(({ trigger, result, control }) => [trigger, result.state, control]), [["save", "synced", "active"]]);
  });
});

test("clearing every role reaches the service too, and is said", async () => {
  await withSync(async ({ sync, connect, save, held }) => {
    await connect();
    await save({ player: [PLAYER] });
    await sync.push("save");
    await save({});
    assert.deepEqual(strip(await sync.push("save")), { state: "synced", noRoles: true });
    assert.deepEqual(held(), { playerRoleIds: [], moderatorRoleIds: [], adminRoleIds: [] });
  });
});

test("drift: roles changed at the service, or here without sending them", async () => {
  await withSync(async ({ service, sync, connect, save }) => {
    await connect();
    await save({ player: [PLAYER] });
    await sync.push("save");
    service.guilds.get(GUILD).roles = { playerRoleIds: [PLAYER, MODERATOR], moderatorRoleIds: [], adminRoleIds: [] };
    assert.deepEqual(await roleSyncOf(sync), { state: "differs" });
    assert.equal(service.requestsTo("roles").length, 1, "a read never sends roles");
    assert.equal((await sync.push("retry")).state, "synced");
    process.env.DISCORD_PLAYER_ROLE_IDS = MODERATOR;
    assert.deepEqual(await roleSyncOf(sync), { state: "differs" });
  });
});

for (const [name, roles, expected] of [
  ["the same role in two tiers", { player: [PLAYER], admin: [PLAYER] }, { state: "conflict" }],
  ["@everyone as moderator", { moderator: [GUILD] }, { state: "failed", reason: "everyone_role" }],
  ["@everyone as admin", { admin: [GUILD] }, { state: "failed", reason: "everyone_role" }],
  ["an id the service does not take", { player: ["123456789012345"] }, { state: "failed", reason: "invalid_role_id" }],
  ["more roles than the service takes", { player: Array.from({ length: 251 }, (_, index) => String(900000000000000000n + BigInt(index))) }, { state: "failed", reason: "too_many_roles" }]
]) {
  test(`not sent: ${name}`, async () => {
    await withSync(async ({ service, sync, connect, save, armed }) => {
      await connect();
      await save(roles);
      assert.deepEqual(await sync.push("save"), expected);
      assert.equal(service.requestsTo("roles").length, 0);
      assert.deepEqual(await roleSyncOf(sync), expected, "the page says the same after a reload");
      assert.equal(armed(), false);
    });
  });
}

test("@everyone may be a player role", async () => {
  await withSync(async ({ sync, connect, save, held }) => {
    await connect();
    await save({ player: [GUILD] });
    assert.equal((await sync.push("save")).state, "synced");
    assert.deepEqual(held().playerRoleIds, [GUILD]);
  });
});

const refused = (status, code, headers) => ({ answer: { status, body: { error: { code, message: "service text" } }, headers } });
for (const [name, prepare, expected] of [
  ["409 role_conflict", ({ service }) => service.fault("roles", "answer", refused(409, "role_conflict")), { state: "conflict" }],
  ["409 console_mismatch", ({ service }) => { service.guilds.get(GUILD).consoleUrl = "https://other.example"; }, { state: "failed", reason: "console_mismatch" }],
  ["400", ({ service }) => service.fault("roles", "answer", refused(400, "invalid_request")), { state: "failed", reason: "invalid_request" }],
  ["401", ({ registerAtService }) => registerAtService(Buffer.alloc(32, 7).toString("base64url")), { state: "failed", reason: "unauthorized" }],
  ["403 of the proxy", ({ service }) => service.fault("roles", "answer", { answer: { status: 403, body: "Forbidden" } }), { state: "failed", reason: "proxy_refused" }],
  ["429", ({ service }) => { service.options.requestsPerMinute = 0; }, { state: "failed", reason: "rate_limited" }],
  ["503 for this server", ({ service }) => service.fault("roles", "answer", { times: 2, ...unavailable }), { state: "failed", reason: "server_check_failed" }],
  ["a service that cannot sign", ({ service }) => { service.options.controlAvailable = false; }, { state: "failed", reason: "unavailable" }],
  ["a service that says yes but holds other roles", ({ service }) => { service.options.keepsRoles = true; }, { state: "failed", reason: "hash_mismatch" }],
  ["a service that cannot be asked at all", ({ service }) => service.fault("capabilities", "drop", { times: 2 }), { state: "failed", reason: "unreachable" }],
  ["an older service", ({ service }) => { service.options.olderService = true; }, { state: "older_service" }],
  ["a service without the role route", ({ service }) => { service.options.withoutFeatures = ["roles.v2"]; }, { state: "older_service" }],
  ["a changed adapter token", () => { process.env.DUNE_DISCORD_ADAPTER_TOKEN = "another-token-set-by-hand"; }, { state: "register_again" }]
]) {
  test(`definite answer: ${name}`, async () => {
    await withSync(async (context) => {
      const { sync, connect, save, armed, stored } = context;
      await connect();
      await save({ player: [PLAYER] });
      prepare(context);
      assert.deepEqual(strip(await sync.push("save")), expected);
      assert.equal(armed(), false, "nothing can still arrive");
      assert.equal(stored(), null);
      assert.equal(process.env.DISCORD_PLAYER_ROLE_IDS, PLAYER, "the saved roles stay");
    });
  });
}

test("a service that can be read but takes no roles is not reported as drift", async () => {
  await withSync(async ({ sync, connect, save }) => {
    await connect();
    await save({ player: [PLAYER] });
    assert.deepEqual(await roleSyncOf(sync), { state: "older_service" });
  }, { withoutFeatures: ["roles.v2"] });
});

test("roles the bot does not see, and roles it could not check, are said", async () => {
  await withSync(async ({ service, sync, connect, save }) => {
    await connect();
    await save({ player: [PLAYER], admin: [ADMIN] });
    assert.deepEqual(strip(await sync.push("save")), { state: "synced", unknownRoles: 1 });
    assert.deepEqual(strip(await roleSyncOf(sync)), { state: "synced", unknownRoles: 1 });
    service.options.cacheStale = true;
    assert.deepEqual(strip(await sync.push("save")), { state: "synced", rolesNotChecked: true });
    await save({ player: [PLAYER] });
    service.guilds.get(GUILD).roles = { playerRoleIds: [PLAYER], moderatorRoleIds: [], adminRoleIds: [] };
    assert.deepEqual(strip(await roleSyncOf(sync)), { state: "synced" }, "that was about another mapping");
  }, { knownRoles: [PLAYER] });
});

for (const kind of ["timeout", "drop", "lost", "proxy-502", "proxy-502-after-commit", "slow-body", "cut-body"]) {
  test(`no answer (${kind}): pending until a check 240 seconds later, whatever the service holds now`, async () => {
    await withSync(async ({ service, sync, connect, save, later, held, stored, armed }) => {
      await connect();
      await save({ player: [PLAYER] });
      service.fault("roles", kind, { times: 2 });
      const { state, recheckInSeconds } = await sync.push("save");
      assert.equal(state, "pending");
      assert.ok(recheckInSeconds >= 239 && recheckInSeconds <= 240, `${recheckInSeconds}`);
      assert.equal((await roleSyncOf(sync)).state, "pending");
      assert.notEqual(stored(), null);
      await later(239);
      assert.equal((await roleSyncOf(sync)).state, "pending");
      await later(2);
      assert.equal((await roleSyncOf(sync)).state, "synced");
      assert.deepEqual(held().playerRoleIds, [PLAYER]);
      const done = ["lost", "proxy-502-after-commit", "slow-body", "cut-body"].includes(kind);
      assert.equal(service.requestsTo("roles").length, done ? 2 : 3, "sent again only when the service holds something else");
      assert.equal(stored(), null);
      assert.equal(armed(), false);
    });
  });
}

test("a first request without an answer keeps it pending, although the retry was answered", async () => {
  await withSync(async ({ service, sync, connect, save, later }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "timeout");
    assert.equal((await sync.push("save")).state, "pending");
    await later(241);
    assert.equal((await roleSyncOf(sync)).state, "synced");
    assert.equal(service.requestsTo("roles").length, 2);
  });
});

test("a late request that undoes a later save is found and corrected", async () => {
  await withSync(async ({ service, sync, connect, save, later, held }) => {
    await connect();
    await save({ admin: [ADMIN] });
    service.fault("roles", "late");
    service.fault("roles", "timeout");
    assert.equal((await sync.push("save")).state, "pending");

    await later(30);
    await save({ player: [PLAYER] });
    assert.equal((await sync.push("save")).state, "pending", "the earlier request may still arrive");
    assert.deepEqual(held().adminRoleIds, []);

    await later(30);
    assert.deepEqual(service.deliverLate(), [200]);
    assert.deepEqual(held().adminRoleIds, [ADMIN], "the older mapping is back");
    assert.equal((await roleSyncOf(sync)).state, "pending");

    await later(181);
    assert.deepEqual(held(), { playerRoleIds: [PLAYER], moderatorRoleIds: [], adminRoleIds: [] });
    assert.equal((await roleSyncOf(sync)).state, "synced");
  });
});

test("after 240 seconds the service no longer takes the late request", async () => {
  await withSync(async ({ service, sync, connect, save, later }) => {
    await connect();
    await save({ admin: [ADMIN] });
    service.fault("roles", "late");
    service.fault("roles", "timeout");
    await sync.push("save");
    await later(241);
    assert.deepEqual(service.deliverLate(), [401]);
  });
});

test("an unreachable service is checked a few times more, then the owner has to act", async () => {
  await withSync(async ({ service, sync, connect, save, later, armed, stored, results }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "timeout", { times: 2 });
    await sync.push("save");
    service.fault("capabilities", "drop", { times: 1000 });
    let checks = 0;
    while (armed() && checks < 20) { await later(241); checks += 1; }
    assert.ok(checks > 1 && checks < 10, `${checks} checks`);
    assert.equal(stored(), null);
    assert.deepEqual(results.at(-1).result, { state: "unconfirmed", reason: "unreachable" });
    assert.deepEqual(await roleSyncOf(sync), { state: "unconfirmed", reason: "unreachable" });
  });
});

test("a check that sends the roles again and gets no answer does not go on for ever", async () => {
  await withSync(async ({ service, sync, connect, save, later, armed }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "timeout", { times: 1000 });
    await sync.push("save");
    let checks = 0;
    while (armed() && checks < 20) { await later(241); checks += 1; }
    assert.ok(checks < 10, `${checks} checks`);
    assert.deepEqual(await roleSyncOf(sync), { state: "differs" });
  });
});

test("a check about a connection that has ended asks nothing", async () => {
  await withSync(async ({ service, config, sync, connect, save, later, stored }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "timeout", { times: 2 });
    await sync.push("save");
    await clearHostedBotConnectedGuild(config);
    const before = service.requests.length;
    await later(241);
    assert.equal(service.requests.length, before);
    assert.equal(stored(), null);
  });
});

test("a check from before a new connection of the same server sends nothing", async () => {
  await withSync(async ({ service, config, sync, connect, save, later, held, stored }) => {
    await connect();
    await save({ player: [PLAYER] });
    await sync.push("save");
    await save({ admin: [ADMIN] });
    service.fault("roles", "timeout", { times: 2 });
    await sync.push("save");
    // Disabled and set up again within the four minutes; no role is set yet.
    await clearHostedBotConnectedGuild(config);
    await save({});
    await connect();
    const sent = service.requestsTo("roles").length;
    assert.deepEqual(await roleSyncOf(sync), { state: "differs", noRoles: true }, "the old request was signed with a key that has ended");
    await later(241);
    assert.equal(service.requestsTo("roles").length, sent);
    assert.deepEqual(held().playerRoleIds, [PLAYER], "the roles the service kept are still there");
    assert.equal(stored(), null);
  });
});

test("the open check survives a restart of the console", async () => {
  await withSync(async ({ service, sync, create, connect, save, later, stored, armed }) => {
    const { key } = await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "lost", { times: 2 });
    await sync.push("save");
    const text = JSON.stringify(stored());
    for (const secret of [key, TOKEN, CONSOLE_URL, PLAYER]) assert.equal(text.includes(secret), false);

    const restarted = create();
    assert.equal(armed(), false);
    restarted.start();
    assert.equal(armed(), true);
    assert.equal((await roleSyncOf(restarted)).state, "pending");
    await later(241);
    assert.equal((await roleSyncOf(restarted)).state, "synced");
    assert.equal(stored(), null);
  });
});

test("a console that stops while it sends checks after the restart", async () => {
  await withSync(async ({ service, sync, create, connect, save, later, stored, statePath }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "delay", { delayMs: 150 });
    const sending = sync.push("save");
    while (!service.requestsTo("roles").length) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.notEqual(stored(), null, "on record before the request is sent");
    const onFile = JSON.stringify(stored());
    await sending;
    assert.equal(stored(), null);

    // As if it had stopped before the answer: a new process finds that file.
    writeFileSync(statePath, onFile);
    service.guilds.get(GUILD).roles = { playerRoleIds: [], moderatorRoleIds: [], adminRoleIds: [ADMIN] };
    const restarted = create();
    restarted.start();
    assert.equal((await roleSyncOf(restarted)).state, "pending");
    await later(300);
    assert.equal((await roleSyncOf(restarted)).state, "synced");
    assert.deepEqual(service.guilds.get(GUILD).roles.playerRoleIds, [PLAYER]);
    assert.equal(stored(), null);
  });
});

test("a damaged or far-off record of the open check does no harm", async () => {
  await withSync(async ({ config, create, clock, connect, save, statePath }) => {
    await connect();
    await save({});
    mkdirSync(join(statePath, ".."), { recursive: true });
    for (const text of ["{", "[]", "null", JSON.stringify({ version: 1, guildId: GUILD, until: "soon", nextAt: 0, rechecks: 0 })]) {
      writeFileSync(statePath, text);
      assert.equal((await roleSyncOf(create())).state, "synced", text);
    }
    writeFileSync(statePath, JSON.stringify({ version: 1, guildId: GUILD, key: readHostedControlKeys(config)[0].fingerprint, until: clock.ms + 9e9, nextAt: clock.ms + 9e9, rechecks: 0 }));
    const { state, recheckInSeconds } = await roleSyncOf(create());
    assert.equal(state, "pending");
    assert.ok(recheckInSeconds <= 300, "a clock that was set back does not hold it for days");
  });
});

test("saves are sent one at a time, and the last one wins", async () => {
  await withSync(async ({ service, sync, connect, save, held }) => {
    await connect();
    service.fault("roles", "delay", { delayMs: 400 });
    await save({ player: [PLAYER] });
    const first = sync.push("save");
    while (!service.requestsTo("roles").length) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual((await roleSyncOf(sync)), { state: "pending", reason: "sending", recheckInSeconds: 5 });
    await save({ player: [MODERATOR] });
    const second = sync.push("save");
    await save({ player: [ADMIN] });
    const third = sync.push("save");
    for (const { state } of await Promise.all([first, second, third])) assert.equal(state, "synced");
    assert.deepEqual(held().playerRoleIds, [ADMIN]);
    assert.equal(service.requestsTo("roles").length, 2, "the two that waited are one request");
  });
});

test("a read that was overtaken by a save does not report drift", async () => {
  await withSync(async ({ service, sync, connect, save }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("registration", "answer", { delayMs: 400, answer: { status: 200, body: { status: "active", keyMatches: true, roleMappingHash: fakeServiceRoleHash({ playerRoleIds: [], moderatorRoleIds: [], adminRoleIds: [] }), updatedAt: "2027-01-15T08:00:00.000Z" } } });
    const reading = sync.readRegistration();
    while (!service.requestsTo("registration").length) await new Promise((resolve) => setTimeout(resolve, 5));
    await sync.push("save");
    assert.equal((await reading).roleSync.state, "synced");
    assert.equal((await roleSyncOf(sync)).state, "synced");
  });
});

test("a read that starts while the roles are sent, and is answered after that, does not report drift", async () => {
  await withSync(async ({ service, sync, connect, save }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "delay", { delayMs: 200 });
    const sending = sync.push("save");
    while (!service.requestsTo("roles").length) await new Promise((resolve) => setTimeout(resolve, 5));
    service.fault("registration", "answer", { delayMs: 450, answer: { status: 200, body: { status: "active", keyMatches: true, roleMappingHash: fakeServiceRoleHash({ playerRoleIds: [], moderatorRoleIds: [], adminRoleIds: [] }), updatedAt: "2027-01-15T08:00:00.000Z" } } });
    const reading = sync.readRegistration();
    assert.equal((await sending).state, "synced");
    assert.equal((await reading).roleSync.state, "synced");
  });
});

test("a correction that the service cannot take right now is tried again", async () => {
  for (const [route, kind, fault] of [["roles", "answer", { times: 2, ...unavailable }], ["capabilities", "drop", { times: 2 }]]) {
    await withSync(async ({ service, sync, connect, save, later, held, armed }) => {
      await connect();
      await save({ player: [PLAYER] });
      service.fault("roles", "timeout", { times: 2 });
      await sync.push("save");
      if (route === "capabilities") {
        // The read of the check is answered; what fails is the request after it.
        service.fault("registration", "delay", { delayMs: 300 });
        const checking = later(241);
        while (!service.requestsTo("registration").length) await new Promise((resolve) => setTimeout(resolve, 5));
        service.fault(route, kind, fault);
        await checking;
      } else {
        service.fault(route, kind, fault);
        await later(241);
      }
      assert.deepEqual(held().playerRoleIds, [], route);
      assert.equal(armed(), true, `${route}: still being looked after`);
      assert.deepEqual(await roleSyncOf(sync), { state: "differs" }, "and said until then");
      await later(241);
      assert.deepEqual(held().playerRoleIds, [PLAYER], route);
      assert.equal((await roleSyncOf(sync)).state, "synced");
      assert.equal(armed(), false);
    });
  }
});

test("a clock that is set back while the console runs does not hold the check for days", async () => {
  await withSync(async ({ service, sync, clock, connect, save }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "lost", { times: 2 });
    await sync.push("save");
    clock.ms -= 86_400_000;
    const { state, recheckInSeconds } = await roleSyncOf(sync);
    assert.equal(state, "pending");
    assert.ok(recheckInSeconds <= 300, `${recheckInSeconds}`);
  });
});

test("the caller does not wait longer than the limit; the request goes on", async () => {
  await withSync(async ({ service, create, connect, save, held }) => {
    const sync = create({ waitMs: 100 });
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "delay", { delayMs: 400 });
    assert.deepEqual(await sync.push("save"), { state: "pending", reason: "sending", recheckInSeconds: 5 });
    while (!held().playerRoleIds.length) await new Promise((resolve) => setTimeout(resolve, 5));
    while ((await roleSyncOf(sync)).state !== "synced") await new Promise((resolve) => setTimeout(resolve, 5));
  });
});

test("an open check ends without a word when the control address is taken away", async () => {
  await withSync(async ({ service, config, sync, connect, save, later, stored, results }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "timeout", { times: 2 });
    await sync.push("save");
    config.mentatLinkConsolesBaseUrl = "";
    const reported = results.length;
    await later(241);
    assert.equal(results.length, reported);
    assert.equal(stored(), null);
  });
});

test("a difference says when no role is set here", async () => {
  await withSync(async ({ service, sync, connect, save }) => {
    await connect();
    await save({});
    service.guilds.get(GUILD).roles = { playerRoleIds: [], moderatorRoleIds: [], adminRoleIds: [ADMIN] };
    assert.deepEqual(await roleSyncOf(sync), { state: "differs", noRoles: true });
  });
});

test("a read that was overtaken by a check without a result does not repeat an old state", async () => {
  await withSync(async ({ service, sync, connect, save, later }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "timeout", { times: 2 });
    await sync.push("save");
    service.fault("registration", "answer", { delayMs: 400, answer: { status: 404, body: "Not Found" } });
    const reading = sync.readRegistration();
    while (!service.requestsTo("registration").length) await new Promise((resolve) => setTimeout(resolve, 5));
    service.fault("capabilities", "drop", { times: 2 });
    await later(241);
    assert.notEqual((await reading).roleSync.state, "pending");
  });
});

test("an answer about a connection that ended meanwhile is not used", async () => {
  await withSync(async ({ service, config, sync, connect, save }) => {
    await connect();
    await save({ player: [PLAYER] });
    service.fault("roles", "delay", { delayMs: 150 });
    const sending = sync.push("save");
    while (!service.requestsTo("roles").length) await new Promise((resolve) => setTimeout(resolve, 5));
    await clearHostedBotConnectedGuild(config);
    assert.deepEqual(strip(await sending), { state: "unconfirmed", reason: "changed", recheckInSeconds: 5 }, "the service may have taken them");
  });
});

test("a pending key is tried when the service no longer takes the active one", async () => {
  await withSync(async ({ sync, connect, mint, registerAtService, save, held }) => {
    await connect();
    registerAtService((await mint()).key);
    await save({ player: [PLAYER] });
    assert.equal((await sync.push("save")).state, "synced");
    assert.deepEqual(held().playerRoleIds, [PLAYER]);
  });
});

test("the mapping survives a new registration at the service, and is compared again", async () => {
  await withSync(async ({ sync, connect, save }) => {
    await connect();
    await save({ player: [PLAYER] });
    await sync.push("save");
    await connect();
    assert.equal((await roleSyncOf(sync)).state, "synced");
  });
});

test("unregistered, or not answered: the roles are not called anything", async () => {
  await withSync(async ({ service, sync, connect, save }) => {
    const { key } = await connect();
    await save({ player: [PLAYER] });
    service.fault("registration", "timeout", { times: 2 });
    assert.deepEqual(await roleSyncOf(sync), { state: "unconfirmed", reason: "timeout" });
    service.guilds.delete(GUILD);
    service.tombstones.set(GUILD, { controlKey: key, consoleUrl: CONSOLE_URL, result: { unregisteredAt: "2027-01-14T08:00:00.000Z" } });
    assert.deepEqual(await roleSyncOf(sync), { state: "unconfirmed", reason: "unregistered" });
  });
});

test("a failure in this console never reaches the caller, and says nothing of its cause", async () => {
  await withSync(async ({ config, sync, connect, save }) => {
    await connect();
    await save({ player: [PLAYER] });
    const warn = console.warn;
    const lines = [];
    console.warn = (line) => lines.push(line);
    try {
      Object.defineProperty(config, "mentatLinkConsolesBaseUrl", { get() { throw new Error("secret-detail"); } });
      assert.deepEqual(await sync.push("save"), { state: "failed", reason: "internal" });
    } finally { console.warn = warn; }
    assert.equal(lines.join("").includes("secret-detail"), false);
  });
});

test("the client says when an earlier try of an answered request got no answer", async () => {
  await withSync(async ({ service, connect, clock }) => {
    const { key } = await connect();
    const client = createHostedControlClient({ baseUrl: service.baseUrl, ...FAST, now: () => clock.ms });
    const send = () => client.replaceRoles({ guildId: GUILD, key, consoleUrl: CONSOLE_URL, playerRoleIds: [], moderatorRoleIds: [], adminRoleIds: [] });
    assert.equal((await send()).unanswered, false);
    service.fault("roles", "lost");
    assert.equal((await send()).unanswered, true);
    service.fault("roles", "answer", unavailable);
    assert.equal((await send()).unanswered, false, "a 503 of the service says that nothing was changed");
  });
});
