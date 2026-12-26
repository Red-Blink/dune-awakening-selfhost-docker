import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import test from "node:test";
import {
  ControlRequestError, consoleUrlHash, createHostedControlClient, newIdempotencyKey, parseConsolesBaseUrl, parseControlKey, roleMappingHash, signControlRequest
} from "../src/integrations/discord/hostedControlClient.js";
import { fakeServiceRoleHash, fakeServiceSignature, startFakeHostedBotService } from "../test-support/fakeHostedBotService.js";

// Copied unchanged from the hosted bot service: Project-Arrakis/mentat,
// test/fixtures/console-control-v1.json, commit aec0df7b93bf803c83f4afe80a9145917b6109d1.
// Do not edit it here: a change of the contract starts at the service.
const VECTOR_FILE_SHA256 = "b09e9f2a1f1b24557e6883f4a888b629e8dea24055dc3505637d92db18362604";
const vectorText = readFileSync(new URL("./fixtures/console-control-v1.json", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const golden = JSON.parse(vectorText);

const GUILD = "111111111111111111";
const CONSOLE_URL = "https://console.example";
const KEY = Buffer.from(golden.keyHex, "hex").toString("base64url");
const TOKEN = "adapter-token-value";
const roles = { playerRoleIds: ["900000000000000001"], moderatorRoleIds: [], adminRoleIds: ["1000000000000000003"] };

async function withService(options, run, clientOptions = {}) {
  const service = await startFakeHostedBotService(options);
  service.register(GUILD, { consoleUrl: CONSOLE_URL, adapterToken: TOKEN, controlKey: KEY });
  const client = createHostedControlClient({ baseUrl: service.baseUrl, attemptTimeoutMs: 400, retryDelayMs: 5, ...clientOptions });
  try {
    await run({ service, client });
  } finally {
    await service.close();
  }
}

const read = (client, extra = {}) => client.readRegistration({ guildId: GUILD, key: KEY, consoleUrl: CONSOLE_URL, ...extra });
const unregister = (client, extra = {}) => client.unregister({ guildId: GUILD, key: KEY, consoleUrl: CONSOLE_URL, reason: "console_disable", idempotencyKey: "a".repeat(32), ...extra });

async function refusal(promise) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ControlRequestError, `expected a ControlRequestError, got ${inspect(error)}`);
    return error;
  }
  return assert.fail("the request should have failed");
}

test("the golden vector file is the service's, unchanged", () => {
  assert.equal(createHash("sha256").update(vectorText).digest("hex"), VECTOR_FILE_SHA256);
  assert.equal(golden.vectors.length, 7);
});

for (const vector of golden.vectors) {
  test(`golden signature: ${vector.name}`, () => {
    const key = Buffer.from(golden.keyHex, "hex");
    assert.equal(signControlRequest(key, vector), vector.signature);
    assert.equal(fakeServiceSignature(key, vector), vector.signature, "the test service must agree with the vectors too");
  });
}

test("golden console URL hashes", () => {
  for (const vector of golden.consoleUrlVectors) assert.equal(consoleUrlHash(vector.consoleUrl), vector.consoleUrlHash);
});

test("golden role mapping hashes", () => {
  for (const vector of golden.roleMappingVectors) {
    assert.equal(roleMappingHash(vector), vector.roleMappingHash, vector.name);
    assert.equal(fakeServiceRoleHash(vector), vector.roleMappingHash, vector.name);
  }
});

test("a control key is 32 bytes in canonical unpadded base64url", () => {
  assert.deepEqual(parseControlKey(KEY), Buffer.from(golden.keyHex, "hex"));
  for (const bad of [undefined, null, 5, "", KEY.slice(1), `${KEY}=`, `${KEY}A`, KEY.replace(/.$/, "9"), golden.keyHex]) assert.equal(parseControlKey(bad), null, String(bad));
});

test("the base URL must be https and end in /api/consoles; loopback may use http", () => {
  assert.equal(parseConsolesBaseUrl("https://bot.example/api/consoles"), "https://bot.example/api/consoles");
  assert.equal(parseConsolesBaseUrl(" https://bot.example:8443/api/consoles/ "), "https://bot.example:8443/api/consoles");
  assert.equal(parseConsolesBaseUrl("http://127.0.0.1:9000/api/consoles"), "http://127.0.0.1:9000/api/consoles");
  for (const bad of [undefined, "", " ", "bot.example/api/consoles", "http://bot.example/api/consoles", "http://127.0.0.1.example/api/consoles", "ftp://bot.example/api/consoles",
    "https://bot.example", "https://bot.example/prefix/api/consoles", "https://user:pw@bot.example/api/consoles", "https://bot.example/api/consoles?a=1", "https://bot.example/api/consoles#x"]) {
    assert.equal(parseConsolesBaseUrl(bad), null, String(bad));
  }
  assert.throws(() => createHostedControlClient({ baseUrl: "http://bot.example/api/consoles" }), (error) => error.code === "not_configured");
});

test("capabilities: a current service, one that cannot store keys, and an older one", async () => {
  await withService({}, async ({ service, client }) => {
    assert.deepEqual(await client.capabilities(), { supported: true, available: true, features: ["control.v1", "registration.read", "unregister", "roles.v2"] });
    const [request] = service.requests;
    assert.equal(Object.keys(request.headers).some((name) => name.startsWith("x-mentat")), false, "the probe is not signed");
    service.options.controlAvailable = false;
    assert.deepEqual(await client.capabilities(), { supported: true, available: false, features: [] });
    service.options.olderService = true;
    assert.deepEqual(await client.capabilities(), { supported: false, available: false, features: [] });
  });
});

test("capabilities: an answer of another contract is not used, and a broken one is an error", async () => {
  await withService({}, async ({ service, client }) => {
    service.fault("capabilities", "answer", { answer: { status: 200, body: { contract: 2, features: ["unregister"] } } });
    assert.deepEqual(await client.capabilities(), { supported: false, available: false, features: [] });
    service.fault("capabilities", "answer", { answer: { status: 200, body: { contract: 1, features: "unregister" } } });
    assert.equal((await refusal(client.capabilities())).code, "bad_response");
  });
});

test("a signed read is accepted and answers what the service holds", async () => {
  await withService({}, async ({ service, client }) => {
    const answer = await read(client);
    assert.equal(answer.status, "active");
    assert.equal(answer.keyMatches, true);
    assert.equal(answer.roleMappingHash, roleMappingHash({ playerRoleIds: [], moderatorRoleIds: [], adminRoleIds: [] }));
    assert.ok(Date.parse(answer.updatedAt));
    const [request] = service.requests;
    assert.equal(request.url, `/api/consoles/${GUILD}/registration?consoleUrlHash=${consoleUrlHash(CONSOLE_URL)}`);
    assert.equal(request.body, "");
    assert.match(request.headers["x-mentat-console-nonce"], /^[A-Za-z0-9_-]{22}$/);
    assert.equal(JSON.stringify(request).includes(KEY), false, "the key itself is never sent");
  });
});

test("role mapping: stored, hashed the same on both sides, with a result for each role", async () => {
  await withService({ knownRoles: ["900000000000000001"] }, async ({ client }) => {
    const answer = await client.replaceRoles({ guildId: GUILD, key: KEY, consoleUrl: CONSOLE_URL, ...roles });
    assert.equal(answer.roleMappingHash, roleMappingHash(roles));
    assert.deepEqual(answer.items, [
      { roleId: "900000000000000001", tier: "player", result: "applied" },
      { roleId: "1000000000000000003", tier: "admin", result: "unknown_role" }
    ]);
    assert.equal(answer.cacheStale, false);
    assert.equal((await read(client)).roleMappingHash, roleMappingHash(roles));
  });
});

test("unregister: the result, then the registration reads unregistered", async () => {
  await withService({}, async ({ service, client }) => {
    const answer = await unregister(client);
    assert.equal(answer.items.length, 7);
    assert.deepEqual(answer.items.at(-1), { item: "bot_membership", result: "left" });
    assert.deepEqual(JSON.parse(service.requests[0].body), { consoleUrl: CONSOLE_URL, reason: "console_disable", leaveGuild: true });
    assert.deepEqual({ ...await read(client), updatedAt: "" }, { status: "unregistered", keyMatches: false, roleMappingHash: null, updatedAt: "" });
    // The same key and request replay the result; another request with it is refused.
    assert.deepEqual(await unregister(client), answer);
    assert.equal((await refusal(unregister(client, { leaveGuild: false }))).code, "idempotency_key_reused");
    const again = await unregister(client, { idempotencyKey: newIdempotencyKey() });
    assert.equal(again.unregisterId, answer.unregisterId);
    assert.equal(again.items[0].result, "already_absent");
  });
});

for (const kind of ["timeout", "drop", "lost", "slow-body", "cut-body", "proxy-502", "proxy-502-after-commit"]) {
  test(`one retry with the same Idempotency-Key and a fresh nonce after: ${kind}`, async () => {
    await withService({}, async ({ service, client }) => {
      service.fault("unregister", kind);
      const answer = await unregister(client);
      assert.equal(answer.items[0].result, "revoked", "a result lost after the commit is replayed, not repeated");
      const [first, second, ...more] = service.requestsTo("unregister");
      assert.deepEqual(more, []);
      assert.equal(second.headers["idempotency-key"], first.headers["idempotency-key"]);
      assert.equal(second.body, first.body);
      assert.notEqual(second.headers["x-mentat-console-nonce"], first.headers["x-mentat-console-nonce"]);
      assert.notEqual(second.headers["x-mentat-console-signature"], first.headers["x-mentat-console-signature"]);
    });
  });
}

for (const [kind, code] of [["timeout", "timeout"], ["drop", "unreachable"], ["proxy-502", "service_error"]]) {
  test(`gives up after the second failure (${kind}) and says the outcome is unknown`, async () => {
    await withService({}, async ({ service, client }) => {
      service.fault("unregister", kind, { times: 5 });
      const error = await refusal(unregister(client));
      assert.equal(error.code, code);
      assert.equal(error.attempts, 2);
      assert.equal(error.retryable, true);
      assert.equal(error.outcomeUnknown, true);
      assert.equal(service.requestsTo("unregister").length, 2);
      service.fault("registration", kind, { times: 5 });
      assert.equal((await refusal(read(client))).outcomeUnknown, false, "a read changes nothing");
    });
  });
}

test("a lost answer followed by a refusal still counts as an unknown outcome", async () => {
  await withService({}, async ({ service, client }) => {
    service.fault("roles", "lost");
    service.fault("roles", "answer", { answer: { status: 401, body: { error: { code: "unauthorized", message: "x" } } } });
    const error = await refusal(client.replaceRoles({ guildId: GUILD, key: KEY, consoleUrl: CONSOLE_URL, ...roles }));
    assert.equal(error.code, "unauthorized");
    assert.equal(error.outcomeUnknown, true);
  });
});

test("while the bot is leaving, the unregister has already happened", async () => {
  await withService({ leaveDelayMs: 300 }, async ({ service, client }) => {
    const running = unregister(client);
    while (service.guilds.has(GUILD)) await new Promise((resolve) => setTimeout(resolve, 5));
    const error = await refusal(unregister(client));
    assert.equal(error.code, "unregister_in_progress");
    assert.equal(error.retryable, true);
    assert.equal(error.outcomeUnknown, true, "the registration is gone although this request was refused");
    const answer = await running;
    assert.deepEqual(await unregister(client), answer, "the same key replays the result afterwards");
  });
});

test("the budget stops a second attempt that no longer fits", async () => {
  await withService({}, async ({ service, client }) => {
    service.fault("unregister", "timeout", { times: 5 });
    const error = await refusal(unregister(client));
    assert.equal(error.code, "timeout");
    assert.equal(error.attempts, 1);
    assert.equal(service.requestsTo("unregister").length, 1);
  }, { budgetMs: 500, minAttemptMs: 200 });
});

test("a service that is not there is unreachable, and the outcome is known", async () => {
  const service = await startFakeHostedBotService();
  await service.close();
  const error = await refusal(unregister(createHostedControlClient({ baseUrl: service.baseUrl, retryDelayMs: 1 })));
  assert.equal(error.code, "unreachable");
  assert.equal(error.outcomeUnknown, false, "nothing was sent");
});

for (const [name, answer, code, extra] of [
  ["400", { status: 400, body: { error: { code: "invalid_request" } } }, "invalid_request", {}],
  ["413", { status: 413, body: { error: { code: "invalid_request" } } }, "invalid_request", {}],
  ["403 from the proxy", { status: 403, body: { error: "Forbidden" } }, "proxy_refused", {}],
  ["404", { status: 404, body: "Not Found" }, "unsupported", {}],
  ["405", { status: 405, body: "Method Not Allowed" }, "unsupported", {}],
  ["409 console_mismatch", { status: 409, body: { error: { code: "console_mismatch" } } }, "console_mismatch", {}],
  ["409 in progress", { status: 409, body: { error: { code: "unregister_in_progress" } } }, "unregister_in_progress", { retryable: true, outcomeUnknown: true }],
  ["409 role_conflict", { status: 409, body: { error: { code: "role_conflict" } } }, "role_conflict", {}],
  ["409 unknown code", { status: 409, body: { error: { code: "<b>new</b>" } } }, "conflict", {}],
  ["429", { status: 429, body: { error: { code: "rate_limited" } }, headers: { "retry-after": "17" } }, "rate_limited", { retryable: true, retryAfterSeconds: 17 }],
  ["429 with an unusable Retry-After", { status: 429, body: {}, headers: { "retry-after": "soon" } }, "rate_limited", { retryable: true, retryAfterSeconds: null }],
  ["302", { status: 302, body: "", headers: { location: "https://elsewhere.example/" } }, "bad_response", {}]
]) {
  test(`typed error without a retry: ${name}`, async () => {
    await withService({}, async ({ service, client }) => {
      service.fault("unregister", "answer", { answer });
      const error = await refusal(unregister(client));
      assert.equal(error.code, code);
      assert.equal(error.status, answer.status);
      assert.equal(error.attempts, 1);
      assert.equal(error.outcomeUnknown, extra.outcomeUnknown || false);
      assert.equal(error.retryable, extra.retryable || false);
      assert.equal(error.retryAfterSeconds, extra.retryAfterSeconds ?? null);
      assert.equal(service.requestsTo("unregister").length, 1);
    });
  });
}

test("503 unavailable is retried once and changed nothing", async () => {
  await withService({ controlAvailable: false }, async ({ service, client }) => {
    const error = await refusal(unregister(client));
    assert.equal(error.code, "unavailable");
    assert.equal(error.attempts, 2);
    assert.equal(error.outcomeUnknown, false);
    assert.equal(service.guilds.has(GUILD), true);
  });
});

test("wrong key, unknown guild and wrong clock all read as unauthorized, once", async () => {
  await withService({}, async ({ service, client }) => {
    const otherKey = Buffer.alloc(32, 9).toString("base64url");
    assert.equal((await refusal(read(client, { key: otherKey }))).code, "unauthorized");
    assert.equal((await refusal(read(client, { guildId: "222222222222222222" }))).code, "unauthorized");
    service.options.now = () => Date.now() + 200_000;
    assert.equal((await refusal(read(client))).code, "unauthorized");
    assert.equal(service.requests.length, 3);
  });
});

test("the service's own limit of signed requests is reported with the time to wait", async () => {
  await withService({ requestsPerMinute: 1 }, async ({ client }) => {
    await read(client);
    const error = await refusal(read(client));
    assert.equal(error.code, "rate_limited");
    assert.equal(error.retryAfterSeconds, 17);
  });
});

test("answers that do not follow the contract are refused", async () => {
  await withService({}, async ({ service, client }) => {
    const hash = "a".repeat(64);
    for (const body of [{}, { status: "owned", keyMatches: true, roleMappingHash: hash, updatedAt: "2027-01-15T08:00:01.000Z" }, { status: "active", keyMatches: "yes", roleMappingHash: hash, updatedAt: "2027-01-15T08:00:01.000Z" },
      { status: "active", keyMatches: true, roleMappingHash: "x", updatedAt: "2027-01-15T08:00:01.000Z" }, { status: "active", keyMatches: true, roleMappingHash: hash, updatedAt: "yesterday" }]) {
      service.fault("registration", "answer", { answer: { status: 200, body } });
      assert.equal((await refusal(read(client))).code, "bad_response");
    }
    service.fault("unregister", "answer", { answer: { status: 200, body: { unregisterId: "x", unregisteredAt: "2027-01-15T08:00:01.000Z", items: [{ item: "registration" }] } } });
    const error = await refusal(unregister(client));
    assert.equal(error.code, "bad_response");
    assert.equal(error.outcomeUnknown, true, "the service said 200, so it may have done it");
    service.fault("registration", "answer", { times: 2, answer: { status: 200, body: `{"pad":"${"x".repeat(1_100_000)}"}` } });
    assert.equal((await refusal(read(client))).code, "bad_response");
  });
});

test("bad arguments are refused before anything is sent", async () => {
  await withService({}, async ({ service, client }) => {
    assert.equal((await refusal(read(client, { key: "short" }))).code, "no_control_key");
    assert.equal((await refusal(read(client, { guildId: "../1" }))).code, "invalid_request");
    assert.equal((await refusal(unregister(client, { idempotencyKey: "short" }))).code, "invalid_request");
    assert.equal(service.requests.length, 0);
  });
});

test("no error carries the key, a signature or the service's text", async () => {
  await withService({}, async ({ service, client }) => {
    service.fault("unregister", "answer", { answer: { status: 409, body: { error: { code: "console_mismatch", message: `echo ${KEY}` } } } });
    service.fault("unregister", "drop", { times: 2 });
    for (const error of [await refusal(unregister(client)), await refusal(unregister(client))]) {
      const text = `${inspect(error, { depth: 9, showHidden: true })}${JSON.stringify(error)}${error.stack}`;
      assert.equal(text.includes(KEY), false);
      for (const { headers } of service.requests) assert.equal(text.includes(headers["x-mentat-console-signature"]), false);
    }
  });
});

test("idempotency keys are new each time and have the contract's form", () => {
  const keys = new Set(Array.from({ length: 50 }, newIdempotencyKey));
  assert.equal(keys.size, 50);
  for (const key of keys) assert.match(key, /^[A-Za-z0-9_-]{16,128}$/);
});
