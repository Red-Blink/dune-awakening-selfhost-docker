// Ending a hosted connection: the service is asked first, this console is cleaned
// up whatever it says, and a removal it did not confirm is tried again (#1773, #1770).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  confirmHostedBotConnection, disableDiscordBotAdapter, enableDiscordBotAdapter, followHostedControlKey, markHostedBotTokenShared, mintHostedControlKey,
  persistHostedBotConnectedGuild, readDiscordBotSettingsState, regenerateDiscordBotToken, revokeUnconfirmedHostedBotToken
} from "../src/integrations/discord/adapterSettings.js";
import { controlKeyRef } from "../src/integrations/discord/hostedControlKey.js";
import { REMOVAL_RETRY_WINDOW_MS } from "../src/integrations/discord/hostedRemovals.js";
import { createHostedUnregister } from "../src/integrations/discord/hostedUnregister.js";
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
  const create = () => {
    timer = null;
    return createHostedUnregister(config, {
      now: () => clock.ms, client: FAST, onResult: (entry) => results.push(entry),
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
    service, config, clock, create, mint, connect, later, results, path,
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

async function stagedInvite({ service, config, mint }) {
  const { token } = await enableDiscordBotAdapter(config, {}, { deploymentChoice: "hosted", byHostedSetup: true });
  const minted = await mint();
  await markHostedBotTokenShared(config);
  const start = await fetch(`${service.baseUrl}/auto-invite/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ consoleUrl: CONSOLE_URL, adapterToken: token, controlKey: minted.key }) });
  const { state } = await start.json();
  const confirmationId = service.consent(state, { guildId: GUILD });
  await followHostedControlKey(config, minted.ref, controlKeyRef("confirmation", confirmationId), confirmationId);
  return confirmationId;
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
