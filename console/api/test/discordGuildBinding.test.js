// A hosted bot service serves many Discord servers with one bot. On a hosted
// connection the adapter answers only for the Discord server this console is
// connected to; every other adapter is left alone.
import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DISCORD_ADAPTER_ROUTES, DISCORD_LIVE_ADAPTER_ROUTES } from "../src/integrations/discord/adapter.js";
import {
  confirmHostedBotConnection, disableDiscordBotAdapter, enableDiscordBotAdapter, markHostedBotTokenShared,
  persistHostedBotConnectedGuild, regenerateDiscordBotToken, setDeploymentChoice
} from "../src/integrations/discord/adapterSettings.js";
import { GUILD_MISMATCH_ROWS_PER_MINUTE, guildMismatchAuditLimiter } from "../src/integrations/discord/guildBinding.js";
import { applySavedDiscordSettings } from "../src/integrations/discord/managedEnv.js";
import { handleDiscordAdapterRoute } from "../src/integrations/discord/routes.js";

const GUILD_A = "111111111111111111";
const GUILD_B = "222222222222222222";
const OWNER_ROLE = "333333333333333333";
const ACTION = "hosted-bot.adapter.guild-mismatch";
const CHOICE = "DUNE_DISCORD_ADAPTER_DEPLOYMENT_CHOICE";
const SHARED = "DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED";
const GUILD = "DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_ID";
const TOKEN_ONLY_ROUTES = [DISCORD_ADAPTER_ROUTES.HEALTH, DISCORD_ADAPTER_ROUTES.VERSION, DISCORD_ADAPTER_ROUTES.CATALOG];
const ACTOR_ROUTES = DISCORD_LIVE_ADAPTER_ROUTES.filter((route) => !TOKEN_ONLY_ROUTES.includes(route));

const OLD_ENV = { ...process.env };
let config;

test.beforeEach(() => {
  process.env = { ...OLD_ENV };
  for (const key of Object.keys(process.env)) {
    if (/^(DUNE_DISCORD_|DUNE_BOT_API_|DISCORD_)/.test(key)) delete process.env[key];
  }
  const dir = mkdtempSync(join(tmpdir(), "discord-guild-binding-"));
  config = { repoRoot: dir, generatedDir: join(dir, "generated"), auditLog: join(dir, "audit.jsonl"), duneScript: join(dir, "no-such-dune"), mockMode: true };
  guildMismatchAuditLimiter.reset();
});
test.afterEach(() => {
  process.env = { ...OLD_ENV };
  rmSync(config.repoRoot, { recursive: true, force: true });
});

const actor = (guildId, extra = {}) => ({ guildId, channelId: "channel-1", userId: "user-1", username: "tester", roleIds: [OWNER_ROLE], ...extra });

async function enable(choice) {
  const { token } = await enableDiscordBotAdapter(config, { admin: [OWNER_ROLE] }, { deploymentChoice: choice });
  process.env.DISCORD_OWNER_ROLE_IDS = OWNER_ROLE;
  process.env.DUNE_DISCORD_WRITES_ENABLED = "true";
  return token;
}

async function connectHosted(guildId = GUILD_A) {
  const token = await enable("hosted");
  await markHostedBotTokenShared(config);
  await persistHostedBotConnectedGuild(config, { guildId, guildName: "Server" });
  return token;
}

// `ran` counts every backend the route could reach after the policy gate.
async function call(token, body, { path = DISCORD_ADAPTER_ROUTES.STATUS, method = "POST", readJson, cfg = config } = {}) {
  const out = { ran: 0 };
  const backend = (value) => async () => { out.ran += 1; return value; };
  const db = { query: async () => ({ rows: [], rowCount: 0 }) };
  db.transaction = (fn) => fn(db);
  await handleDiscordAdapterRoute({
    req: { method, url: path, headers: { authorization: `Bearer ${token}` } }, res: {}, path, config: cfg, db,
    readJson: readJson || (async () => body),
    json: (_res, status, payload) => { out.status = status; out.body = payload; },
    statusProvider: backend({ ready: true }), readinessProvider: backend({}), servicesProvider: backend({}), populationProvider: backend({}),
    commandRunner: backend({ code: 0, stdout: "", stderr: "" }), dockerLogsRunner: backend({ code: 0, stdout: "", stderr: "" }),
    announcementsProvider: backend({})
  });
  return out;
}

const auditRows = () => (existsSync(config.auditLog) ? readFileSync(config.auditLog, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const mismatchRows = () => auditRows().filter((row) => row.action === ACTION);

function assertRefused(out, label = "") {
  assert.equal(out.status, 403, label);
  assert.equal(out.body.code, "guild_mismatch", label);
  assert.equal(out.body.ok, false, label);
  assert.equal(out.ran, 0, `${label}: no backend may run`);
}

test("hosted: the connected server is served", async () => {
  const token = await connectHosted();
  const out = await call(token, { actor: actor(GUILD_A) });
  assert.equal(out.status, 200);
  assert.equal(out.ran, 1);
  assert.equal((await call(token, { actor: actor(` ${GUILD_A} `) })).status, 200, "the policy trims the id, so the comparison does too");
  assert.deepEqual(mismatchRows(), []);
});

test("hosted: every route that takes an actor refuses another server, whatever its roles, before any provider or command runs", async () => {
  const token = await connectHosted();
  assert.ok(ACTOR_ROUTES.length > 25);
  for (const path of ACTOR_ROUTES) {
    const out = await call(token, { actor: actor(GUILD_B), service: "gateway", message: "hi", characterName: "Someone", code: "ABC", query: "x" }, { path });
    assertRefused(out, path);
    assert.equal(out.body.error.includes(GUILD_A), false, "the answer must not name the connected server");
  }
});

test("hosted: near misses of the connected id are refused", async () => {
  const token = await connectHosted();
  for (const guildId of [GUILD_A.slice(0, -1), `${GUILD_A}1`, `0${GUILD_A}`, `${GUILD_A},${GUILD_B}`, [GUILD_A, GUILD_B], Number(GUILD_A), "undefined", "null"]) {
    assertRefused(await call(token, { actor: actor(guildId) }), String(guildId));
  }
});

test("hosted: a missing actor or actor.guildId is refused as before, never served", async () => {
  const token = await connectHosted();
  for (const path of ACTOR_ROUTES) {
    for (const guildId of [undefined, null, "", "   "]) {
      const out = await call(token, { actor: actor(guildId) }, { path });
      assert.equal(out.status, 400, path);
      assert.equal(out.body.code, "invalid_actor", path);
      assert.equal(out.ran, 0, path);
    }
    const none = await call(token, { guildId: GUILD_A }, { path });
    assert.equal(none.status, 400, path);
    assert.equal(none.body.code, "missing_actor", path);
  }
  assert.deepEqual(mismatchRows(), []);
});

test("hosted: a token the service was given is refused for every server until a connection is stored", async () => {
  const token = await enable("hosted");
  await markHostedBotTokenShared(config);
  assertRefused(await call(token, { actor: actor(GUILD_A) }));
  assert.equal(mismatchRows()[0].detail.reason, "no_connected_guild");
  assert.equal((await confirmHostedBotConnection(config, { guildId: GUILD_A, guildName: "Server" })).ok, true);
  assert.equal((await call(token, { actor: actor(GUILD_A) })).status, 200);
  assertRefused(await call(token, { actor: actor(GUILD_B) }));
});

test("hosted: a server stored by an older version, without the shared marker, is enforced", async () => {
  const token = await enable("hosted");
  await persistHostedBotConnectedGuild(config, { guildId: GUILD_A, guildName: "Server" });
  delete process.env[SHARED];
  assert.equal((await call(token, { actor: actor(GUILD_A) })).status, 200);
  assertRefused(await call(token, { actor: actor(GUILD_B) }));
});

test("hosted: connecting another server moves the binding, the token being the same", async () => {
  const token = await connectHosted(GUILD_A);
  await persistHostedBotConnectedGuild(config, { guildId: GUILD_B, guildName: "Other" });
  assertRefused(await call(token, { actor: actor(GUILD_A) }));
  assert.equal((await call(token, { actor: actor(GUILD_B) })).status, 200);
});

test("not hosted: any server id is served, even with a server left over from an earlier connection", async () => {
  const token = await enable("self-hosted");
  assert.equal((await call(token, { actor: actor(GUILD_B) })).status, 200);
  assert.equal((await call(token, { actor: actor("any-guild") })).status, 200);
  process.env[GUILD] = GUILD_A;
  assert.equal((await call(token, { actor: actor(GUILD_B) })).status, 200);
  delete process.env[CHOICE];
  assert.equal((await call(token, { actor: actor(GUILD_B) })).status, 200, "an adapter set up by hand has no choice stored");
  assert.deepEqual(mismatchRows(), []);
});

test("hosted chosen but the token never shared and nothing connected: refused, since a token entered by hand at the service looks the same", async () => {
  const token = await enable("self-hosted");
  await setDeploymentChoice(config, "hosted");
  assertRefused(await call(token, { actor: actor(GUILD_B) }));
  assert.equal(mismatchRows()[0].detail.reason, "no_connected_guild");
});

// If the token cannot be replaced, the hosted service still holds a live one.
test("a switch to self-hosted that fails before the token is replaced keeps the shared token bound", async () => {
  const token = await connectHosted();
  process.env.DUNE_DISCORD_ADAPTER_TOKEN = token;
  const secrets = join(config.repoRoot, "runtime", "secrets");
  rmSync(secrets, { recursive: true });
  writeFileSync(secrets, "in the way");
  await assert.rejects(setDeploymentChoice(config, "self-hosted"));
  assert.equal(process.env[CHOICE], "hosted", "the choice changes with the token");
  assertRefused(await call(token, { actor: actor(GUILD_B) }));
  assert.equal((await call(token, { actor: actor(GUILD_A) })).status, 200);
  rmSync(secrets);
  assert.equal((await setDeploymentChoice(config, "self-hosted")).tokenReplaced, true);
  assert.equal((await call(token, { actor: actor(GUILD_A) })).status, 401, "repeating the switch ends the shared token");
});

test("a restart keeps the binding: it is read back from .env", async () => {
  const token = await connectHosted();
  for (const key of [CHOICE, SHARED, GUILD]) delete process.env[key];
  applySavedDiscordSettings(config.repoRoot);
  assert.equal((await call(token, { actor: actor(GUILD_A) })).status, 200);
  assertRefused(await call(token, { actor: actor(GUILD_B) }));
});

test("rotated: the shared token is dead, and the new one is refused until a server is connected with it", async () => {
  const oldToken = await connectHosted();
  const { token } = await regenerateDiscordBotToken(config);
  const old = await call(oldToken, { actor: actor(GUILD_A) });
  assert.equal(old.status, 401);
  assert.equal(old.body.code, "invalid_bot_token");
  assertRefused(await call(token, { actor: actor(GUILD_B) }));
  await markHostedBotTokenShared(config);
  assertRefused(await call(token, { actor: actor(GUILD_A) }));
  await persistHostedBotConnectedGuild(config, { guildId: GUILD_A, guildName: "Server" });
  assert.equal((await call(token, { actor: actor(GUILD_A) })).status, 200);
});

test("disconnected: disable answers 404 and switching to self-hosted kills the shared token", async () => {
  const token = await connectHosted();
  await setDeploymentChoice(config, "self-hosted");
  assert.equal((await call(token, { actor: actor(GUILD_A) })).status, 401);
  await disableDiscordBotAdapter(config);
  const out = await call(token, { actor: actor(GUILD_A) });
  assert.equal(out.status, 404);
  assert.equal(out.body.code, "adapter_disabled");
});

test("a request let in with the shared token stays bound when the token is replaced while its body arrives", async () => {
  const token = await connectHosted();
  const out = await call(token, null, { readJson: async () => { await regenerateDiscordBotToken(config); return { actor: actor(GUILD_B) }; } });
  assertRefused(out);
});

test("hosted: health, version and catalog carry no actor and stay token-only", async () => {
  const token = await connectHosted();
  for (const path of TOKEN_ONLY_ROUTES) assert.equal((await call(token, null, { path, method: "GET" })).status, 200, path);
});

test("the refusal is audited with a token fingerprint and no token, server id or user", async () => {
  const token = await connectHosted();
  await call(token, { actor: actor(GUILD_B, { userId: "user-secretive" }) });
  const rows = mismatchRows();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].detail, {
    ok: false,
    reason: "other_guild",
    route: DISCORD_ADAPTER_ROUTES.STATUS,
    fp: createHmac("sha256", token).update("fingerprint").digest("hex").slice(0, 12)
  });
  const text = readFileSync(config.auditLog, "utf8");
  for (const secret of [token, GUILD_A, GUILD_B, "user-secretive"]) assert.equal(text.includes(secret), false);
});

test("repeated refusals write a bounded number of audit rows, and every one is still refused", async () => {
  const token = await connectHosted();
  for (let i = 0; i < GUILD_MISMATCH_ROWS_PER_MINUTE + 15; i += 1) assertRefused(await call(token, { actor: actor(`${GUILD_B.slice(0, -2)}${10 + i}`) }));
  const rows = mismatchRows();
  assert.equal(rows.length, GUILD_MISMATCH_ROWS_PER_MINUTE);
  assert.equal(rows.at(-1).detail.furtherRowsSuppressedThisMinute, true);
});

test("the first audit row after a full window says how many were left out", async (t) => {
  const token = await connectHosted();
  t.mock.method(guildMismatchAuditLimiter, "admit", () => ({ write: true, suppressedBefore: 3, lastInWindow: false }));
  assertRefused(await call(token, { actor: actor(GUILD_B) }));
  assert.equal(mismatchRows()[0].detail.suppressedBefore, 3);
});

test("an audit log that cannot be written does not change the refusal", async () => {
  const token = await connectHosted();
  const asDirectory = join(config.repoRoot, "audit-is-a-directory");
  mkdirSync(asDirectory);
  const warn = console.warn;
  const warnings = [];
  console.warn = (line) => warnings.push(String(line));
  try {
    assertRefused(await call(token, { actor: actor(GUILD_B) }, { cfg: { ...config, auditLog: asDirectory } }));
  } finally {
    console.warn = warn;
  }
  assert.ok(warnings.some((line) => line.includes(ACTION)));
  assert.equal(warnings.join("\n").includes(token), false);
});
