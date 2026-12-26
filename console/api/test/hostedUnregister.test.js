// Ending a hosted connection: the service is asked first, this console is cleaned
// up whatever it says, and a removal it did not confirm is tried again (#1773, #1770).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  confirmHostedBotConnection, disableDiscordBotAdapter, enableDiscordBotAdapter, endHostedInvites, followHostedControlKey, markHostedBotTokenShared, mintHostedControlKey,
  persistHostedBotConnectedGuild, readDiscordBotSettingsState, regenerateDiscordBotToken, revokeUnconfirmedHostedBotToken
} from "../src/integrations/discord/adapterSettings.js";
import { controlKeyRef } from "../src/integrations/discord/hostedControlKey.js";
import { REMOVAL_RETRY_WINDOW_MS } from "../src/integrations/discord/hostedRemovals.js";
import { loadSavedDiscordSettings } from "../src/integrations/discord/managedEnv.js";
import { createHostedUnregister, inviteOutcome } from "../src/integrations/discord/hostedUnregister.js";
import { readDiscordBotApiToken } from "../src/integrations/discord/routes.js";
import { startFakeHostedBotService } from "../test-support/fakeHostedBotService.js";

const GUILD = "111111111111111111";
const OTHER_GUILD = "222222222222222222";
const CONSOLE_URL = "https://console.example";
const FILE = "runtime/secrets/discord-hosted-bot-removals.json";
const FAST = { attemptTimeoutMs: 400, budgetMs: 1200, retryDelayMs: 5, minAttemptMs: 50 };
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const OLD_ENV = { ...process.env };
const refusal = (status, code) => ({ answer: { status, body: { error: { code, message: "x" } } } });

// One clock for the console and the service. Timers run only through `later`.
async function withConsole(run, options = {}) {
  process.env = { ...OLD_ENV };
  for (const key of Object.keys(process.env)) if (/^(DUNE_DISCORD_|DUNE_BOT_API_|DISCORD_)/.test(key)) delete process.env[key];
  const clock = { ms: Date.parse("2027-01-15T08:00:00.000Z") };
  const service = await startFakeHostedBotService({ now: () => clock.ms, requestsPerMinute: 100, ...options });
  const repoRoot = mkdtempSync(join(tmpdir(), "hosted-unregister-"));
  writeFileSync(join(repoRoot, ".env"), "");
  const config = { repoRoot, mentatLinkConsolesBaseUrl: service.baseUrl, mentatLinkConfirmationStatusUrl: `${service.baseUrl}/auto-invite/confirmation-status` };
  const results = [];
  let timer = null;
  const connection = { open: false };
  const create = () => {
    timer = null;
    return createHostedUnregister(config, {
      now: () => clock.ms, client: FAST, onResult: (entry) => results.push(entry), connecting: () => connection.open,
      setTimer: (fn, ms) => (timer = { fn, at: clock.ms + ms }), clearTimer: (old) => { if (timer === old) timer = null; }
    });
  };
  const mint = (more = {}) => mintHostedControlKey(config, { registerUrl: `${service.baseUrl}/register`, consoleUrl: CONSOLE_URL, adapterToken: readDiscordBotApiToken(config), ...more });
  const connect = async ({ guildId = GUILD, withKey = true } = {}) => {
    const { token } = await enableDiscordBotAdapter(config, { player: ["900000000000000001"] }, { deploymentChoice: "hosted" });
    const minted = withKey ? await mint({ guildId }) : null;
    await markHostedBotTokenShared(config);
    service.register(guildId, { consoleUrl: CONSOLE_URL, adapterToken: token, controlKey: minted?.key });
    await persistHostedBotConnectedGuild(config, { guildId, guildName: "Fleetyard", controlKeyRef: minted?.ref });
    return { token, key: minted?.key };
  };
  const later = async (seconds) => {
    clock.ms += seconds * 1000;
    if (timer && timer.at <= clock.ms) { const { fn } = timer; timer = null; await fn(); }
  };
  const path = join(repoRoot, FILE);
  const ctx = {
    service, config, clock, connection, create, mint, connect, later, results, path,
    stored: () => (existsSync(path) ? readFileSync(path, "utf8") : ""),
    views: () => readDiscordBotSettingsState(config).hostedBotRemovals,
    armed: () => timer !== null,
    dueInSeconds: () => (timer ? Math.round((timer.at - clock.ms) / 1000) : null)
  };
  ctx.hosted = create();
  try {
    await run(ctx);
  } finally {
    process.env = { ...OLD_ENV };
    await service.close();
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

const unregisters = (service) => service.requestsTo("unregister");
function assertDisabledHere(config) {
  const state = readDiscordBotSettingsState(config);
  assert.equal(state.enabled, false);
  assert.equal(state.tokenConfigured, false);
  assert.equal(state.hostedBotConnectedGuildId, null);
  assert.equal(state.deploymentChoice, null);
}

test("disable: the service is asked while the connection still exists here, and the removal is confirmed by a read", async () => {
  await withConsole(async ({ service, config, hosted, connect, results, stored, armed }) => {
    const { key } = await connect();
    let removedBeforeCleanup = null;
    const { removal } = await hosted.end({ trigger: "disable", change: async () => {
      removedBeforeCleanup = !service.guilds.has(GUILD);
      assert.equal(readDiscordBotSettingsState(config).hostedBotConnectedGuildId, GUILD);
      return disableDiscordBotAdapter(config);
    } });
    assert.equal(removedBeforeCleanup, true);
    assert.equal(removal.state, "removed");
    assert.equal(removal.bot, "left");
    assert.equal(removal.guildName, "Fleetyard");
    assertDisabledHere(config);
    const [request] = unregisters(service);
    assert.deepEqual(JSON.parse(request.body), { consoleUrl: CONSOLE_URL, reason: "console_disable", leaveGuild: true });
    assert.equal(service.requestsTo("registration").length, 1, "the read is what proves it");
    assert.equal(stored().includes(key), false, "a confirmed removal keeps no key");
    assert.equal(armed(), false);
    assert.deepEqual(results.map(({ source, trigger, outcome }) => [source, trigger, outcome.state, outcome.bot]), [["request", "disable", "removed", "left"]]);
  });
});

for (const [bot, options] of [["failed", { leave: "failed" }], ["already_absent", { leave: "already_absent" }], ["kept", { leave: "kept" }]]) {
  test(`disable: "${bot}" for the bot is still a confirmed removal`, async () => {
    await withConsole(async ({ hosted, connect, armed }) => {
      await connect();
      const { removal } = await hosted.end({ trigger: "disable" });
      assert.equal(removal.state, "removed");
      assert.equal(removal.bot, bot);
      assert.equal(armed(), false);
    }, options);
  });
}

for (const [name, fault, state, reason, extra] of [
  ["no answer", "timeout", "pending", "timeout", {}],
  ["a lost connection", "drop", "pending", "unreachable", {}],
  ["the proxy's own error page", "proxy-502", "pending", "service_error", {}],
  ["a service that cannot do it now", "answer", "pending", "unavailable", refusal(503, "unavailable")],
  ["too many requests", "answer", "pending", "rate_limited", { answer: { status: 429, body: {}, headers: { "retry-after": "600" } } }],
  ["an unregister that is still running", "answer", "pending", "unregister_in_progress", refusal(409, "unregister_in_progress")],
  ["another console address", "answer", "failed", "console_mismatch", refusal(409, "console_mismatch")],
  ["a refusing proxy", "answer", "failed", "proxy_refused", { answer: { status: 403, body: "no" } }],
  ["an older service", "answer", "failed", "unsupported", { answer: { status: 404, body: "Not Found" } }],
  ["an answer nobody understands", "answer", "failed", "bad_response", { answer: { status: 200, body: { ok: true } } }],
  ["a part that was not removed", "answer", "failed", "not_all_removed", { answer: { status: 200, body: { unregisterId: "x", unregisteredAt: "2027-01-15T08:00:00.000Z", items: [{ item: "registration", result: "revoked" }, { item: "adapter_token", result: "failed" }, { item: "bot_membership", result: "left" }] } } }]
]) {
  test(`disable with ${name}: off here at once, "${state}" and tried again with the same Idempotency-Key`, async () => {
    await withConsole(async ({ service, config, hosted, connect, views, later, stored, dueInSeconds, armed }) => {
      const { key } = await connect();
      service.fault("unregister", fault, { times: 2, ...extra });
      const { removal } = await hosted.end({ trigger: "disable" });
      assertDisabledHere(config);
      assert.equal(removal.state, state);
      assert.equal(removal.reason, reason);
      assert.ok(Date.parse(removal.nextTryAt) > 0);
      assert.ok(stored().includes(key), "the key stays, to sign the next try with");
      assert.equal(JSON.stringify(views()).includes(key), false);
      assert.equal(dueInSeconds(), reason === "rate_limited" ? 600 : MINUTE);
      while (views()[0].state !== "removed") { assert.ok(armed()); await later(dueInSeconds()); }
      assert.equal(new Set(service.idempotencyKeys()).size, 1);
      assert.equal(service.guilds.has(GUILD), false);
      assert.equal(stored().includes(key), false);
      assert.equal(armed(), false);
    });
  });
}

for (const fault of ["lost", "cut-body", "proxy-502-after-commit"]) {
  test(`disable when the answer gets lost after the service did it (${fault}): the same request brings the stored result`, async () => {
    await withConsole(async ({ service, hosted, connect }) => {
      await connect();
      service.fault("unregister", fault);
      const { removal } = await hosted.end({ trigger: "disable" });
      assert.equal(removal.state, "removed");
      assert.equal(removal.bot, "left", "the first result, not already_absent");
      assert.equal(new Set(service.idempotencyKeys()).size, 1);
    });
  });
}

test("a 200 is not taken as proof while the read cannot confirm it", async () => {
  await withConsole(async ({ service, hosted, connect, later, views }) => {
    await connect();
    service.fault("registration", "drop", { times: 2 });
    const { removal } = await hosted.end({ trigger: "disable" });
    assert.equal(removal.state, "pending");
    assert.equal(removal.reason, "not_verified");
    await later(MINUTE);
    assert.equal(views()[0].state, "removed");
  });
});

test("an Idempotency-Key that the service refuses as used is replaced, not repeated", async () => {
  await withConsole(async ({ service, hosted, connect }) => {
    await connect();
    service.fault("unregister", "answer", refusal(409, "idempotency_key_reused"));
    const { removal } = await hosted.end({ trigger: "disable" });
    assert.equal(removal.state, "removed");
    assert.equal(new Set(service.idempotencyKeys()).size, 2);
  });
});

test("the service holds a newer key whose registration got no answer: every key is tried", async () => {
  await withConsole(async ({ service, hosted, connect, mint }) => {
    const { token } = await connect();
    const next = await mint({ guildId: GUILD });
    service.register(GUILD, { consoleUrl: CONSOLE_URL, adapterToken: token, controlKey: next.key });
    const { removal } = await hosted.end({ trigger: "disable" });
    assert.equal(removal.state, "removed");
    assert.equal(unregisters(service).length, 2);
  });
});

test("rotation and leaving for the self-hosted bot send their own reason", async () => {
  await withConsole(async ({ service, config, hosted, connect }) => {
    for (const [trigger, reason, choice] of [["rotate", "token_rotation", "hosted"], ["self_hosted", "switch_self_hosted", "self-hosted"]]) {
      const { token } = await connect();
      const { removal } = await hosted.end({ trigger });
      assert.equal(removal.state, "removed");
      assert.equal(JSON.parse(unregisters(service).at(-1).body).reason, reason);
      assert.notEqual(readDiscordBotApiToken(config), token);
      assert.equal(readDiscordBotSettingsState(config).deploymentChoice, choice);
    }
  });
});

test("retries follow the schedule, survive a restart, and end after the window with the keys deleted", async () => {
  await withConsole(async ({ service, connect, later, views, stored, results, dueInSeconds, armed, create, clock, hosted }) => {
    const { key } = await connect();
    service.fault("unregister", "drop", { times: 1000 });
    const startedAt = clock.ms;
    await hosted.end({ trigger: "disable" });
    const waits = [];
    for (let index = 0; index < 6; index += 1) { waits.push(dueInSeconds()); await later(dueInSeconds()); }
    assert.deepEqual(waits, [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR, 6 * HOUR]);
    await create().start();
    assert.ok(armed(), "a restart goes on with it");
    while (armed()) await later(dueInSeconds());
    assert.ok(clock.ms - startedAt >= REMOVAL_RETRY_WINDOW_MS && clock.ms - startedAt < REMOVAL_RETRY_WINDOW_MS + 6 * HOUR * 1000);
    assert.equal(REMOVAL_RETRY_WINDOW_MS, 7 * DAY * 1000);
    assert.equal(views()[0].state, "expired");
    assert.equal(stored().includes(key), false);
    assert.equal(results.at(-1).outcome.state, "expired");
  });
});

test("a clock that was wrong does not hold a removal back for longer than one wait", async () => {
  await withConsole(async ({ service, connect, hosted, clock, create, dueInSeconds }) => {
    await connect();
    service.fault("unregister", "drop", { times: 2 });
    await hosted.end({ trigger: "disable" });
    clock.ms -= 400 * DAY * 1000;
    await create().start();
    assert.ok(dueInSeconds() <= 6 * HOUR);
  });
});

test("Try Again asks at once; Stop Trying forgets the keys and says so", async () => {
  await withConsole(async ({ service, connect, hosted, views, stored, armed }) => {
    const { key } = await connect();
    service.fault("unregister", "drop", { times: 4 });
    const { removal } = await hosted.end({ trigger: "disable" });
    await hosted.retryNow(removal.id);
    assert.equal(views()[0].state, "pending");
    hosted.forget(removal.id);
    assert.equal(views()[0].state, "local_only");
    assert.equal(stored().includes(key), false);
    assert.equal(armed(), false);
    assert.equal(service.guilds.has(GUILD), true);
    hosted.forget(removal.id);
    assert.deepEqual(views(), [], "a finished one is only a message");
  });
});

test("on this console only: nothing is sent and no key is kept", async () => {
  await withConsole(async ({ service, config, connect, hosted, stored, armed }) => {
    const { key } = await connect();
    const { removal } = await hosted.end({ trigger: "disable", localOnly: true });
    assert.equal(removal.state, "local_only");
    assert.equal(unregisters(service).length, 0);
    assert.equal(stored().includes(key), false);
    assert.equal(armed(), false);
    assertDisabledHere(config);
  });
});

test("a connection without a control key cannot be removed there, and that is what it says", async () => {
  await withConsole(async ({ service, config, connect, hosted }) => {
    await connect({ withKey: false });
    const { removal } = await hosted.end({ trigger: "disable" });
    assert.equal(removal.state, "not_asked");
    assert.equal(unregisters(service).length, 0);
    assertDisabledHere(config);
  });
});

test("no connection: nothing is asked and nothing is recorded", async () => {
  await withConsole(async ({ service, config, hosted, views }) => {
    await enableDiscordBotAdapter(config, {}, { deploymentChoice: "self-hosted" });
    const { removal, result } = await hosted.end({ trigger: "rotate" });
    assert.equal(removal, null);
    assert.equal(result.token, readDiscordBotApiToken(config));
    assert.deepEqual(views(), []);
    assert.equal(service.requests.length, 0);
  });
});

test("connecting the same server again ends the old removal, so a retry cannot undo it", async () => {
  await withConsole(async ({ service, connect, hosted, views, later, config }) => {
    await connect();
    service.fault("unregister", "drop", { times: 2 });
    await hosted.end({ trigger: "disable" });
    await connect();
    assert.deepEqual(views(), []);
    await later(DAY);
    assert.equal(service.guilds.has(GUILD), true);
    assert.equal(readDiscordBotSettingsState(config).hostedBotConnectedGuildId, GUILD);
  });
});

test("a retry that meets a newer registration before this console has recorded it does not remove that one", async () => {
  await withConsole(async ({ service, connect, hosted, later }) => {
    await connect();
    service.fault("unregister", "drop", { times: 2 });
    await hosted.end({ trigger: "disable" });
    service.register(GUILD, { consoleUrl: CONSOLE_URL, adapterToken: "new-token", controlKey: Buffer.alloc(32, 7).toString("base64url") });
    await later(MINUTE);
    assert.equal(service.guilds.get(GUILD).adapterToken, "new-token");
  });
});

test("another server's removal goes on while a new server is connected", async () => {
  await withConsole(async ({ service, connect, hosted, views, later }) => {
    await connect();
    service.fault("unregister", "drop", { times: 2 });
    await hosted.end({ trigger: "disable" });
    await connect({ guildId: OTHER_GUILD });
    assert.equal(views()[0].state, "pending");
    await later(MINUTE);
    assert.equal(service.guilds.has(GUILD), false);
    assert.equal(service.guilds.has(OTHER_GUILD), true);
  });
});

test("the local change fails after the service removed the server: it is finished later, also by a restart", async () => {
  for (const restart of [false, true]) {
    await withConsole(async ({ config, connect, hosted, later, create, views }) => {
      const { token } = await connect();
      await assert.rejects(hosted.end({ trigger: "disable", change: async () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); } }));
      assert.equal(readDiscordBotApiToken(config), token);
      assert.equal(views()[0].state, "removed");
      if (restart) await create().start();
      else await later(MINUTE);
      assertDisabledHere(config);
    });
  }
});

test("the console stops while the service is asked: the next start finishes both sides", async () => {
  await withConsole(async ({ service, config, connect, hosted, create, later }) => {
    await connect();
    service.fault("unregister", "drop", { times: 2 });
    // As a crash would leave it: asked, and then neither cleaned up nor answered.
    await assert.rejects(hosted.end({ trigger: "disable", change: async () => { throw new Error("stopped"); } }));
    const next = create();
    await next.start();
    assertDisabledHere(config);
    await later(MINUTE);
    assert.equal(service.guilds.has(GUILD), false);
  });
});

test("a removal that cannot be put on file still switches the bot off here, and says that it is not tried again", async () => {
  await withConsole(async ({ service, config, connect, hosted, path }) => {
    await connect();
    mkdirSync(join(path, "x"), { recursive: true });
    service.fault("unregister", "drop", { times: 2 });
    const { removal } = await hosted.end({ trigger: "disable" });
    assertDisabledHere(config);
    assert.equal(removal.state, "failed");
    assert.equal(removal.reason, "not_saved");
    assert.equal(removal.nextTryAt, undefined);
  });
});

test("two requests at once: one unregister, and both end", async () => {
  await withConsole(async ({ service, config, connect, hosted }) => {
    await connect();
    service.fault("unregister", "delay", { delayMs: 100 });
    const both = [hosted.end({ trigger: "disable" }), hosted.end({ trigger: "disable" })];
    assert.equal(hosted.busy(), true);
    await Promise.all(both);
    assert.equal(hosted.busy(), false);
    assert.equal(unregisters(service).length, 1);
    assertDisabledHere(config);
  });
});

test("the file with the keys has mode 0600 and the adapter token is not in it", async () => {
  await withConsole(async ({ service, config, connect, hosted, path, stored }) => {
    const { token } = await connect();
    service.fault("unregister", "drop", { times: 2 });
    await hosted.end({ trigger: "disable" });
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(stored().includes(token), false);
    assert.equal(readFileSync(join(config.repoRoot, ".env"), "utf8").includes(token), false);
    assert.deepEqual(readdirSync(join(config.repoRoot, "runtime/secrets")), ["discord-hosted-bot-removals.json"]);
  });
});

test("a damaged file is ignored, and a control key in it never lets anyone in", async () => {
  await withConsole(async ({ service, config, connect, hosted, path, views }) => {
    const { key } = await connect();
    service.fault("unregister", "drop", { times: 2 });
    await hosted.end({ trigger: "disable" });
    assert.notEqual(readDiscordBotApiToken(config), key);
    for (const damage of ["", "{", "null", '{"version":1,"entries":[null,{"id":1}]}']) {
      writeFileSync(path, damage);
      assert.deepEqual(views(), [], damage);
    }
  });
});

// --- Attempts that end without a connection (#1770) ---

test("a registration whose answer got lost is removed once the attempt has ended", async () => {
  await withConsole(async ({ service, config, hosted, mint, later, views }) => {
    const { token } = await enableDiscordBotAdapter(config, {}, { deploymentChoice: "hosted", byHostedSetup: true });
    const minted = await mint({ guildId: GUILD });
    await markHostedBotTokenShared(config);
    service.register(GUILD, { consoleUrl: CONSOLE_URL, adapterToken: token, controlKey: minted.key }); // stored there, no answer here
    await revokeUnconfirmedHostedBotToken(config);
    hosted.arm();
    assert.deepEqual(views(), [], "whether the service took it is not known yet");
    await later(MINUTE);
    assert.equal(service.guilds.has(GUILD), false);
    assert.equal(views()[0].state, "removed");
  });
});

test("a registration that the service never took is forgotten without a message", async () => {
  await withConsole(async ({ service, config, hosted, mint, later, views, stored, armed, dueInSeconds }) => {
    await enableDiscordBotAdapter(config, {}, { deploymentChoice: "hosted", byHostedSetup: true });
    const minted = await mint({ guildId: GUILD });
    await markHostedBotTokenShared(config);
    await revokeUnconfirmedHostedBotToken(config);
    hosted.arm();
    while (armed()) await later(dueInSeconds());
    assert.deepEqual(views(), []);
    assert.equal(stored().includes(minted.key), false);
    assert.equal(service.guilds.size, 0);
  });
});

async function stagedInvite({ service, config, mint, clock }, { returned = true } = {}) {
  const { token } = await enableDiscordBotAdapter(config, {}, { deploymentChoice: "hosted", byHostedSetup: true });
  const minted = await mint();
  await markHostedBotTokenShared(config);
  const start = await fetch(`${service.baseUrl}/auto-invite/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ consoleUrl: CONSOLE_URL, adapterToken: token, controlKey: minted.key }) });
  const { state } = await start.json();
  const confirmationId = service.consent(state, { guildId: GUILD });
  await followHostedControlKey(config, minted.ref, controlKeyRef("state", state));
  if (returned) await followHostedControlKey(config, controlKeyRef("state", state), controlKeyRef("confirmation", confirmationId), confirmationId, clock.ms);
  return returned ? confirmationId : { confirmationId, ref: controlKeyRef("state", state), key: minted.key };
}

test("an owner who confirms after the attempt has ended: the registration it makes is removed", async () => {
  await withConsole(async (ctx) => {
    const { service, config, hosted, later, views } = ctx;
    const confirmationId = await stagedInvite(ctx);
    await revokeUnconfirmedHostedBotToken(config);
    hosted.arm();
    await later(MINUTE);
    assert.deepEqual(views(), []);
    service.ownerAnswers(confirmationId);
    assert.equal(service.guilds.has(GUILD), true);
    await later(5 * MINUTE);
    assert.equal(service.guilds.has(GUILD), false);
    assert.equal(views()[0].state, "removed");
    assert.equal(views()[0].guildName, "Fleetyard");
    assert.equal(readDiscordBotSettingsState(config).hostedBotConnectedGuildId, null);
  });
});

for (const status of ["denied", "expired"]) {
  test(`an attempt that ended there as ${status} is forgotten`, async () => {
    await withConsole(async (ctx) => {
      const confirmationId = await stagedInvite(ctx);
      await revokeUnconfirmedHostedBotToken(ctx.config);
      ctx.service.ownerAnswers(confirmationId, status);
      ctx.hosted.arm();
      await ctx.later(MINUTE);
      assert.equal(ctx.armed(), false);
      assert.deepEqual(ctx.views(), []);
      assert.equal(unregisters(ctx.service).length, 0);
    });
  });
}

test("a confirmation seen here for a replaced token is refused and removed at once", async () => {
  await withConsole(async (ctx) => {
    const { service, config, hosted, later, dueInSeconds } = ctx;
    const confirmationId = await stagedInvite(ctx);
    await regenerateDiscordBotToken(config);
    service.ownerAnswers(confirmationId);
    const recorded = await confirmHostedBotConnection(config, { guildId: GUILD, guildName: "Fleetyard", controlKeyRef: controlKeyRef("confirmation", confirmationId) });
    assert.equal(recorded.reason, "token_replaced");
    hosted.kick({ confirmationId });
    assert.ok(dueInSeconds() <= 1);
    await later(1);
    assert.equal(service.guilds.has(GUILD), false);
  });
});

test("an attempt that nobody confirmed in time is forgotten without a message", async () => {
  await withConsole(async (ctx) => {
    await stagedInvite(ctx);
    await revokeUnconfirmedHostedBotToken(ctx.config);
    ctx.hosted.arm();
    while (ctx.armed()) await ctx.later(ctx.dueInSeconds());
    assert.deepEqual(ctx.views(), []);
    assert.equal(ctx.stored(), "");
  });
});

for (const [name, outage] of [
  ["the service could not be asked for longer than it remembers", async ({ clock, service }, id) => { service.ownerAnswers(id); clock.ms += 10 * MINUTE * 1000; }],
  ["the service restarted after a confirmation nobody heard of", async ({ clock, service }, id) => { service.ownerAnswers(id); service.forgetInvites(); clock.ms += 10 * MINUTE * 1000; }]
]) {
  test(`${name}: the owner is told that the server may still be registered`, async () => {
    await withConsole(async (ctx) => {
      const id = await stagedInvite(ctx);
      await revokeUnconfirmedHostedBotToken(ctx.config);
      await outage(ctx, id);
      await ctx.create().start();
      await ctx.later(MINUTE);
      assert.equal(ctx.service.guilds.has(GUILD), true);
      const [view] = ctx.views();
      assert.equal(view.state, "unknown");
      assert.equal(view.guildName, "");
      assert.equal(ctx.armed(), false);
      assert.equal(ctx.stored().includes('"key"'), false);
    });
  });
}

test("the status of an invite is asked often enough to hear a confirmation before the service forgets it", async () => {
  await withConsole(async (ctx) => {
    const id = await stagedInvite(ctx);
    await revokeUnconfirmedHostedBotToken(ctx.config);
    ctx.hosted.arm();
    await ctx.later(MINUTE);
    ctx.service.ownerAnswers(id);
    ctx.service.fault("confirmation-status", "answer", { answer: { status: 502, body: "Bad Gateway" }, times: 1 });
    await ctx.later(ctx.dueInSeconds());
    await ctx.later(ctx.dueInSeconds());
    assert.equal(ctx.service.guilds.has(GUILD), false);
    assert.equal(ctx.views()[0].state, "removed");
  });
});

test("an invite that returns from Discord after its attempt has ended here is still followed", async () => {
  await withConsole(async (ctx) => {
    const { service, config, hosted, later, views } = ctx;
    const { confirmationId, ref } = await stagedInvite(ctx, { returned: false });
    await regenerateDiscordBotToken(config);
    hosted.arm();
    await later(MINUTE);
    hosted.inviteReturned(ref, confirmationId);
    service.ownerAnswers(confirmationId);
    await later(MINUTE);
    assert.equal(service.guilds.has(GUILD), false);
    assert.equal(views()[0].state, "removed");
  });
});

test("an invite that was cancelled in Discord is forgotten", async () => {
  await withConsole(async (ctx) => {
    const { ref, key } = await stagedInvite(ctx, { returned: false });
    await regenerateDiscordBotToken(ctx.config);
    assert.equal(ctx.stored().includes(key), true);
    ctx.hosted.inviteReturned(ref, "");
    assert.equal(ctx.stored(), "");
  });
});

test("while a server is being connected no removal is sent, neither by itself nor by Try Again", async () => {
  await withConsole(async ({ service, connect, hosted, views, later, connection }) => {
    await connect();
    service.fault("unregister", "drop", { times: 2 });
    const { removal } = await hosted.end({ trigger: "rotate" });
    const before = unregisters(service).length;
    connection.open = true;
    await later(MINUTE);
    assert.equal(await hosted.retryNow(removal.id), "connecting");
    await later(5 * MINUTE);
    assert.equal(unregisters(service).length, before);
    assert.equal(views()[0].state, "pending");
    connection.open = false;
    await later(MINUTE);
    assert.equal(views()[0].state, "removed");
  });
});

test("while a retry talks to the service, no new connection may start", async () => {
  await withConsole(async ({ service, connect, hosted, later }) => {
    await connect();
    service.fault("unregister", "drop", { times: 2 });
    await hosted.end({ trigger: "rotate" });
    service.fault("unregister", "delay", { delayMs: 100 });
    const retry = later(MINUTE);
    while (unregisters(service).length < 3) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(hosted.busy(), true);
    await retry;
    assert.equal(hosted.busy(), false);
  });
});

test("Stop Trying during a try that gets no answer stays stopped", async () => {
  await withConsole(async ({ service, connect, hosted, views, later, armed }) => {
    await connect();
    service.fault("unregister", "drop", { times: 2 });
    const { removal } = await hosted.end({ trigger: "disable" });
    service.fault("unregister", "timeout", { times: 2 });
    const retry = later(MINUTE);
    while (unregisters(service).length < 3) await new Promise((resolve) => setTimeout(resolve, 5));
    hosted.forget(removal.id);
    await retry;
    assert.equal(views()[0].state, "local_only");
    assert.equal(armed(), false);
  });
});

test("a clock that jumps ahead does not end a removal after a single try", async () => {
  await withConsole(async ({ service, connect, hosted, views, later, clock, dueInSeconds }) => {
    await connect();
    service.fault("unregister", "drop", { times: 4 });
    await hosted.end({ trigger: "disable" });
    clock.ms += 30 * DAY * 1000;
    await later(MINUTE);
    assert.equal(views()[0].state, "pending");
    clock.ms -= 30 * DAY * 1000;
    await later(dueInSeconds());
    assert.equal(service.guilds.has(GUILD), false);
  });
});

test("a clock that jumps ahead does not end the search for a lost registration after a single try", async () => {
  await withConsole(async ({ service, config, hosted, mint, later, clock, stored }) => {
    const { token } = await enableDiscordBotAdapter(config, {}, { deploymentChoice: "hosted", byHostedSetup: true });
    const minted = await mint({ guildId: GUILD });
    await markHostedBotTokenShared(config);
    service.register(GUILD, { consoleUrl: CONSOLE_URL, adapterToken: token, controlKey: minted.key });
    await revokeUnconfirmedHostedBotToken(config);
    hosted.arm();
    service.fault("unregister", "answer", refusal(401, "unauthorized"));
    clock.ms += 30 * DAY * 1000;
    await later(MINUTE);
    assert.equal(stored().includes(minted.key), true);
  });
});

test("an interrupted disable is not forgotten while .env cannot be read", async () => {
  await withConsole(async ({ config, connect, hosted, create }) => {
    await connect();
    await assert.rejects(hosted.end({ trigger: "disable", change: async () => { throw new Error("stopped"); } }));
    const env = join(config.repoRoot, ".env");
    renameSync(env, `${env}.away`);
    mkdirSync(env);
    for (const key of Object.keys(process.env)) if (key.startsWith("DUNE_DISCORD_")) delete process.env[key];
    loadSavedDiscordSettings(config.repoRoot);
    const next = create();
    await next.start();
    rmSync(env, { recursive: true });
    renameSync(`${env}.away`, env);
    loadSavedDiscordSettings(config.repoRoot);
    assert.equal(readDiscordBotSettingsState(config).hostedBotConnectedGuildId, GUILD);
    await next.start();
    assertDisabledHere(config);
  });
});

test("on this console only stays that way when the choice could not be put on file at first", async () => {
  await withConsole(async ({ service, config, connect, hosted, path, later, armed }) => {
    await connect();
    mkdirSync(join(path, "x"), { recursive: true });
    const { removal } = await hosted.end({ trigger: "disable", localOnly: true, change: async () => {
      rmSync(path, { recursive: true });
      return disableDiscordBotAdapter(config);
    } });
    assert.equal(removal.state, "local_only");
    if (armed()) await later(MINUTE);
    assert.equal(unregisters(service).length, 0);
    assert.equal(service.guilds.has(GUILD), true);
  });
});

test("a damaged file is set aside, not overwritten", async () => {
  await withConsole(async ({ service, connect, hosted, path }) => {
    await connect();
    writeFileSync(path, "{damaged");
    service.fault("unregister", "drop", { times: 2 });
    await hosted.end({ trigger: "disable" });
    assert.equal(readFileSync(`${path}.damaged`, "utf8"), "{damaged");
  });
});

// --- Review round 2 ---

test("an earlier invite for the server that is connected now does not remove it; its key ends with the connection", async () => {
  await withConsole(async (ctx) => {
    const { service, config, hosted, later, views, connect } = ctx;
    const id = await stagedInvite(ctx);
    await revokeUnconfirmedHostedBotToken(config);
    await connect();
    service.ownerAnswers(id); // the service now holds the invite's key and its dead token
    hosted.arm();
    await later(MINUTE);
    assert.equal(unregisters(service).length, 0);
    assert.deepEqual(views(), []);
    assert.equal(readDiscordBotSettingsState(config).hostedBotConnectedGuildId, GUILD);
    const { removal } = await hosted.end({ trigger: "disable" });
    assert.equal(removal.state, "removed");
    assert.equal(service.guilds.has(GUILD), false);
  });
});

test("no new connection may start while a registration found through an invite is being removed", async () => {
  await withConsole(async (ctx) => {
    const id = await stagedInvite(ctx);
    await revokeUnconfirmedHostedBotToken(ctx.config);
    ctx.service.ownerAnswers(id);
    ctx.hosted.arm();
    ctx.service.fault("unregister", "delay", { delayMs: 100 });
    const retry = ctx.later(MINUTE);
    while (!unregisters(ctx.service).length) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(ctx.hosted.busy(), true);
    await retry;
    assert.equal(ctx.views()[0].state, "removed");
  });
});

test("connecting another server ends the connection of the first one there too", async () => {
  await withConsole(async ({ service, config, connect, hosted, mint, later, views }) => {
    const { token } = await connect();
    const minted = await mint({ guildId: OTHER_GUILD });
    service.register(OTHER_GUILD, { consoleUrl: CONSOLE_URL, adapterToken: token, controlKey: minted.key });
    await persistHostedBotConnectedGuild(config, { guildId: OTHER_GUILD, guildName: "Second", controlKeyRef: minted.ref });
    hosted.arm();
    assert.deepEqual(views().map(({ guildName, trigger, state }) => [guildName, trigger, state]), [["Fleetyard", "other_server", "pending"]]);
    await later(MINUTE);
    assert.equal(service.guilds.has(GUILD), false);
    assert.equal(service.guilds.has(OTHER_GUILD), true);
    assert.equal(views()[0].state, "removed");
    assert.equal(readDiscordBotSettingsState(config).hostedBotConnectedGuildId, OTHER_GUILD);
  });
});

test("an invite that returns too late to be asked about is reported, not forgotten", async () => {
  await withConsole(async (ctx) => {
    const { confirmationId, ref } = await stagedInvite(ctx, { returned: false });
    await revokeUnconfirmedHostedBotToken(ctx.config);
    ctx.service.ownerAnswers(confirmationId);
    ctx.clock.ms += 10 * MINUTE * 1000;
    ctx.hosted.inviteReturned(ref, confirmationId);
    await ctx.later(1);
    assert.equal(ctx.views()[0].state, "unknown");
  });
});

test("an invite that is given up while a server is connected is followed like any other", async () => {
  await withConsole(async (ctx) => {
    const { service, config, hosted, connect, mint, later, views } = ctx;
    const { token } = await connect();
    const minted = await mint();
    const start = await fetch(`${service.baseUrl}/auto-invite/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ consoleUrl: CONSOLE_URL, adapterToken: token, controlKey: minted.key }) });
    const id = service.consent((await start.json()).state, { guildId: OTHER_GUILD, guildName: "Second" });
    const ref = controlKeyRef("confirmation", id);
    await followHostedControlKey(config, minted.ref, ref, id);
    await endHostedInvites(config, ref);
    service.ownerAnswers(id);
    hosted.arm();
    await later(MINUTE);
    assert.equal(service.guilds.has(OTHER_GUILD), false);
    assert.equal(service.guilds.has(GUILD), true);
    assert.equal(views()[0].guildName, "Second");
  });
});

test("the key of an attempt that cannot be put on file is kept and filed later", async () => {
  await withConsole(async (ctx) => {
    const { service, config, path, create, later } = ctx;
    const id = await stagedInvite(ctx);
    mkdirSync(join(path, "x"), { recursive: true });
    await revokeUnconfirmedHostedBotToken(config);
    rmSync(path, { recursive: true });
    service.ownerAnswers(id);
    await endHostedInvites(config); // as at the next start
    await create().start();
    await later(MINUTE);
    assert.equal(service.guilds.has(GUILD), false);
  });
});

test("a replaced Idempotency-Key is used again when the try with it got no answer", async () => {
  await withConsole(async ({ service, connect, hosted, later }) => {
    await connect();
    service.fault("unregister", "answer", refusal(409, "idempotency_key_reused"));
    service.fault("unregister", "drop", { times: 2 });
    await hosted.end({ trigger: "disable" });
    const second = service.idempotencyKeys().at(-1);
    await later(MINUTE);
    assert.notEqual(service.idempotencyKeys()[0], second);
    assert.equal(service.idempotencyKeys().at(-1), second);
    assert.equal(service.guilds.has(GUILD), false);
  });
});

test("ending a connection that is only left in .env does not lose the key of its open removal", async () => {
  await withConsole(async ({ service, config, connect, hosted, stored, views }) => {
    const { key } = await connect();
    service.fault("unregister", "drop", { times: 4 });
    await hosted.end({ trigger: "rotate" });
    process.env.DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_ID = GUILD; // clearing it had failed, and the console restarted
    await hosted.end({ trigger: "disable" });
    assert.equal(stored().includes(key), true);
    assert.equal(views()[0].state, "pending");
    assertDisabledHere(config);
  });
});

// --- Review round 3 ---

test("a start with settings that cannot be read asks for no removal, whatever keys are left", async () => {
  await withConsole(async ({ service, config, connect, mint, create, later, armed }) => {
    const { token } = await connect();
    const newer = await mint({ guildId: GUILD }); // registered again, the answer got lost
    service.register(GUILD, { consoleUrl: CONSOLE_URL, adapterToken: token, controlKey: newer.key });
    const env = join(config.repoRoot, ".env");
    renameSync(env, `${env}.away`);
    mkdirSync(env);
    for (const key of Object.keys(process.env)) if (key.startsWith("DUNE_DISCORD_")) delete process.env[key];
    loadSavedDiscordSettings(config.repoRoot);
    await endHostedInvites(config);
    const next = create();
    await next.start();
    if (armed()) await later(HOUR);
    assert.equal(service.guilds.has(GUILD), true);
    rmSync(env, { recursive: true });
    renameSync(`${env}.away`, env);
    loadSavedDiscordSettings(config.repoRoot);
    await endHostedInvites(config);
    await next.start();
    if (armed()) await later(HOUR);
    assert.equal(service.guilds.has(GUILD), true);
    assert.equal(unregisters(service).length, 0);
  });
});

test("a poll that repeats an earlier confirmation does not take the connection back to that server", async () => {
  await withConsole(async ({ config, connect, mint, views }) => {
    await connect();
    const refs = [];
    for (const [guildId, name] of [[GUILD, "a"], [OTHER_GUILD, "b"]]) {
      const minted = await mint();
      refs.push(controlKeyRef("confirmation", name));
      await followHostedControlKey(config, minted.ref, refs.at(-1), name);
      await confirmHostedBotConnection(config, { guildId, guildName: name, controlKeyRef: refs.at(-1) });
    }
    const again = await confirmHostedBotConnection(config, { guildId: GUILD, guildName: "a", controlKeyRef: refs[0] });
    assert.equal(again.controlKey, "kept");
    assert.equal(readDiscordBotSettingsState(config).hostedBotConnectedGuildId, OTHER_GUILD);
    assert.deepEqual(views().map(({ guildName }) => guildName), ["a"]);
  });
});

// --- #1856: "not found" soon after "pending" ---

test("the owner confirms and the service restarts before the next question: the key stays, and the owner is told", async () => {
  await withConsole(async (ctx) => {
    const id = await stagedInvite(ctx);
    await revokeUnconfirmedHostedBotToken(ctx.config);
    ctx.hosted.arm();
    await ctx.later(MINUTE);
    ctx.service.ownerAnswers(id);
    ctx.service.forgetInvites();
    await ctx.later(ctx.dueInSeconds());
    assert.equal(ctx.stored().includes('"key"'), true, "the key was dropped after one answer");
    while (ctx.armed()) await ctx.later(ctx.dueInSeconds());
    assert.equal(ctx.views()[0]?.state, "unknown");
  });
});

test("that also holds when the invite's time runs out soon after the restart", async () => {
  await withConsole(async (ctx) => {
    const id = await stagedInvite(ctx);
    await revokeUnconfirmedHostedBotToken(ctx.config);
    ctx.hosted.arm();
    await ctx.later(MINUTE);
    for (let minute = 1; minute < 11; minute += 2) await ctx.later(ctx.dueInSeconds()); // last heard after 11 minutes
    ctx.service.ownerAnswers(id);
    ctx.service.forgetInvites();
    while (ctx.armed()) await ctx.later(ctx.dueInSeconds());
    assert.equal(ctx.views()[0]?.state, "unknown");
  });
});

test("one 'not found' in between does not lose a confirmation: the registration it makes is removed", async () => {
  await withConsole(async (ctx) => {
    const id = await stagedInvite(ctx);
    await revokeUnconfirmedHostedBotToken(ctx.config);
    ctx.hosted.arm();
    await ctx.later(MINUTE);
    ctx.service.fault("confirmation-status", "answer", { answer: { status: 200, body: { status: "not_found" } } });
    await ctx.later(ctx.dueInSeconds());
    ctx.service.ownerAnswers(id);
    assert.equal(ctx.service.guilds.has(GUILD), true);
    await ctx.later(ctx.dueInSeconds());
    assert.equal(ctx.service.guilds.has(GUILD), false);
    assert.equal(ctx.views()[0]?.state, "removed");
  });
});

test("an invite that a newer one has replaced is forgotten without a message", async () => {
  await withConsole(async (ctx) => {
    const first = await stagedInvite(ctx);
    await revokeUnconfirmedHostedBotToken(ctx.config);
    ctx.hosted.arm();
    await ctx.later(MINUTE); // heard as waiting
    ctx.clock.ms += 1000;
    const second = await stagedInvite(ctx);
    ctx.service.dropInvite(first);
    ctx.service.ownerAnswers(second, "denied");
    await revokeUnconfirmedHostedBotToken(ctx.config);
    ctx.hosted.arm();
    while (ctx.armed()) await ctx.later(ctx.dueInSeconds());
    assert.deepEqual(ctx.views(), []);
    assert.equal(ctx.stored(), "");
  });
});

test("what 'not found' means depends on when the invite was last known to be open", () => {
  const at = 1_800_000_000_000;
  const after = (minutes) => at + minutes * MINUTE * 1000;
  const outcome = (invite, minutes) => inviteOutcome("not_found", invite, after(minutes));
  assert.equal(outcome({ heardAt: at, openedAt: at, newerAt: after(1) }, 2), "ended", "replaced before it was first asked about");
  assert.equal(outcome({ heardAt: at, openedAt: at }, 2), "gone", "never asked about, but it was open two minutes ago");
  assert.equal(outcome({ heardAt: at, openedAt: at }, 6), "unknown");
  assert.equal(outcome({ heardAt: 0, openedAt: at }, 1), "unknown", "its window came back late: nobody knows since when it was over");
  assert.equal(outcome({ heardAt: after(2), openedAt: at, goneAt: after(4), newerAt: after(5) }, 6), "gone", "it had gone before the newer one");
  assert.equal(outcome({ heardAt: after(2), openedAt: at, goneAt: after(4), newerAt: after(4.1) }, 6), "ended", "asked in the moment between the newer one and its return");
  assert.equal(outcome({ heardAt: after(14), openedAt: at }, 16), "ended", "its time was up");
  assert.equal(outcome({}, 0), "unknown", "written by a version that did not note any of this");
});

test("an invite that returns after its attempt had ended here replaces an earlier one, too", async () => {
  await withConsole(async (ctx) => {
    const first = await stagedInvite(ctx);
    const { ref, confirmationId } = await stagedInvite(ctx, { returned: false });
    await regenerateDiscordBotToken(ctx.config);
    ctx.hosted.arm();
    await ctx.later(MINUTE); // the first one is heard as waiting
    ctx.clock.ms += 1000;
    ctx.hosted.inviteReturned(ref, confirmationId);
    ctx.service.dropInvite(first);
    ctx.service.ownerAnswers(confirmationId, "denied");
    while (ctx.armed()) await ctx.later(ctx.dueInSeconds());
    assert.deepEqual(ctx.views(), []);
  });
});
