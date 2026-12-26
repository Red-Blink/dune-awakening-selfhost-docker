// The shared marker and the connected server belong to one token. A failure, or a
// regenerate or disable at the same time, leaves the adapter bound or the token
// dead (#1848), and a hosted choice with nothing connected answers nobody (#1849).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DISCORD_ADAPTER_ROUTES, DISCORD_LIVE_ADAPTER_ROUTES } from "../src/integrations/discord/adapter.js";
import {
  confirmHostedBotConnection, disableDiscordBotAdapter, enableDiscordBotAdapter, markHostedBotTokenShared, persistHostedBotConnectedGuild,
  readDiscordBotSettingsState, regenerateDiscordBotToken, reloadDiscordBotSettings, revokeUnconfirmedHostedBotToken, setDeploymentChoice, updateDiscordBotRoleIds
} from "../src/integrations/discord/adapterSettings.js";
import { guildMismatchAuditLimiter } from "../src/integrations/discord/guildBinding.js";
import { loadSavedDiscordSettings } from "../src/integrations/discord/managedEnv.js";
import { handleDiscordAdapterRoute, readDiscordBotApiToken } from "../src/integrations/discord/routes.js";

const GUILD_A = "111111111111111111";
const GUILD_B = "222222222222222222";
const ROLE = "333333333333333333";
const CHOICE = "DUNE_DISCORD_ADAPTER_DEPLOYMENT_CHOICE";
const SHARED = "DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED";
const FINGERPRINT = "DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED_FINGERPRINT";
const TOKEN_FILE = "runtime/secrets/discord-adapter-token.txt";
const OLD_ENV = { ...process.env };
let config;
const isDiscordKey = (key) => /^(DUNE_DISCORD_|DUNE_BOT_API_|DISCORD_)/.test(key);
const clearEnv = () => { for (const key of Object.keys(process.env)) if (isDiscordKey(key)) delete process.env[key]; };

test.beforeEach(() => {
  process.env = { ...OLD_ENV };
  clearEnv();
  const dir = mkdtempSync(join(tmpdir(), "hosted-token-binding-"));
  config = { repoRoot: dir, generatedDir: join(dir, "generated"), auditLog: join(dir, "audit.jsonl"), duneScript: join(dir, "no-such-dune"), mockMode: true };
  guildMismatchAuditLimiter.reset();
});
test.afterEach(() => {
  process.env = { ...OLD_ENV };
  loadSavedDiscordSettings(mkdtempSync(join(tmpdir(), "hosted-token-binding-reset-")), {}); // readable again
  rmSync(config.repoRoot, { recursive: true, force: true });
});

async function call(token, guildId, { path = DISCORD_ADAPTER_ROUTES.STATUS, method = "POST" } = {}) {
  const out = {};
  await handleDiscordAdapterRoute({
    req: { method, url: path, headers: { authorization: `Bearer ${token}` } }, res: {}, path, config, db: { query: async () => ({ rows: [] }) },
    readJson: async () => ({ actor: { guildId, channelId: "c", userId: "u", username: "t", roleIds: [ROLE] } }),
    json: (_res, status, payload) => { out.status = status; out.code = payload.code; },
    statusProvider: async () => ({ ready: true })
  });
  return out;
}
const enable = async (choice = "hosted") => (await enableDiscordBotAdapter(config, { admin: [ROLE] }, { deploymentChoice: choice })).token;
async function connect() {
  const token = await enable();
  await markHostedBotTokenShared(config);
  await persistHostedBotConnectedGuild(config, { guildId: GUILD_A, guildName: "Server" });
  return token;
}
// As after a restart of the console with an empty container environment.
function restart() {
  clearEnv();
  loadSavedDiscordSettings(config.repoRoot);
}
const envText = () => readFileSync(join(config.repoRoot, ".env"), "utf8");
// "bound": only the connected server is served. "dead": the token is refused.
async function assertBoundOrDead(token, label) {
  const other = await call(token, GUILD_B);
  assert.ok([401, 403, 404, 503].includes(other.status), `${label}: another server got ${other.status}`);
}

// --- 1849 ---

test("hosted chosen with nothing connected: every adapter route is refused, also those without an actor", async () => {
  const token = await enable("self-hosted");
  assert.equal((await call(token, GUILD_B)).status, 200);
  await setDeploymentChoice(config, "hosted");
  for (const path of DISCORD_LIVE_ADAPTER_ROUTES) {
    for (const method of ["GET", "POST"]) {
      const out = await call(token, GUILD_B, { path, method });
      assert.deepEqual(out, { status: 403, code: "guild_mismatch" }, `${method} ${path}`);
    }
  }
  assert.equal((await call("wrong", GUILD_B)).status, 401, "a wrong token learns nothing about the state");
  await setDeploymentChoice(config, "self-hosted");
  assert.equal((await call(token, GUILD_B)).status, 200, "its own bot works again");
});

test("hosted with an attempt open, or after Regenerate Token: refused until a server is connected", async () => {
  const token = await enable();
  await markHostedBotTokenShared(config);
  assert.equal((await call(token, GUILD_A, { path: DISCORD_ADAPTER_ROUTES.HEALTH, method: "GET" })).status, 403);
  await persistHostedBotConnectedGuild(config, { guildId: GUILD_A, guildName: "Server" });
  assert.equal((await call(token, GUILD_A, { path: DISCORD_ADAPTER_ROUTES.HEALTH, method: "GET" })).status, 200);
  const { token: next } = await regenerateDiscordBotToken(config);
  assert.equal((await call(next, GUILD_A)).status, 403);
});

// --- 1848 ---

test("sharing records which token was shared, as a hash only", async () => {
  const token = await connect();
  const { [FINGERPRINT]: fingerprint } = process.env;
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.ok(envText().includes(`${FINGERPRINT}=${fingerprint}`));
  assert.equal(envText().includes(token), false);
});

for (const [name, change] of [["regenerated", () => regenerateDiscordBotToken(config)], ["disabled", () => disableDiscordBotAdapter(config)]]) {
  test(`register: the token was ${name} while the service was asked, so no server is stored`, async () => {
    await enable();
    const sharedWith = await markHostedBotTokenShared(config);
    await change();
    const result = await persistHostedBotConnectedGuild(config, { guildId: GUILD_A, guildName: "Server", sharedWith });
    assert.deepEqual(result, { ok: false, reason: "token_replaced" });
    assert.equal(readDiscordBotSettingsState(config).hostedBotConnectedGuildId, null);
    assert.doesNotMatch(envText(), new RegExp(GUILD_A));
  });
}

test("a late confirmation is matched to the token its own attempt sent, not to any shared one", async () => {
  await enable();
  const first = await markHostedBotTokenShared(config);
  await regenerateDiscordBotToken(config);
  const second = await markHostedBotTokenShared(config);
  assert.notEqual(first, second);
  assert.equal((await confirmHostedBotConnection(config, { guildId: GUILD_A, guildName: "x", sharedWith: first })).reason, "token_replaced");
  assert.equal((await confirmHostedBotConnection(config, { guildId: GUILD_A, guildName: "x", sharedWith: second })).ok, true);
});

test("the end of an old attempt leaves the token of a newer one alone", async () => {
  await enable();
  const first = await markHostedBotTokenShared(config);
  const { token } = await regenerateDiscordBotToken(config);
  const second = await markHostedBotTokenShared(config);
  assert.deepEqual(await revokeUnconfirmedHostedBotToken(config, first), { tokenReplaced: false, disabled: false });
  assert.equal(readDiscordBotApiToken(config), token);
  assert.equal((await revokeUnconfirmedHostedBotToken(config, second)).tokenReplaced, true);
});

test("the end of an attempt whose token is not known any more changes nothing", async () => {
  const token = await enable();
  await markHostedBotTokenShared(config);
  assert.equal((await revokeUnconfirmedHostedBotToken(config, null)).tokenReplaced, false);
  assert.equal(readDiscordBotApiToken(config), token);
});

test("leaving the hosted bot replaces a token that an older release has shared beside a stale hash", async () => {
  const token = await connect();
  process.env[FINGERPRINT] = "0".repeat(64);
  for (const change of [() => setDeploymentChoice(config, "self-hosted"), () => updateDiscordBotRoleIds(config, { admin: [ROLE] }, { deploymentChoice: "self-hosted" })]) {
    process.env[FINGERPRINT] = "0".repeat(64);
    process.env[SHARED] = "true";
    const before = readDiscordBotApiToken(config);
    assert.equal((await change()).tokenReplaced, true);
    assert.notEqual(readDiscordBotApiToken(config), before);
  }
  assert.equal((await call(token, GUILD_B)).status, 401);
});

test("only the token that is sent can be marked as shared", async () => {
  const token = await enable();
  await regenerateDiscordBotToken(config);
  await assert.rejects(markHostedBotTokenShared(config, token), { code: "TOKEN_REPLACED" });
  assert.notEqual(process.env[SHARED], "true");
});

for (const [name, leave] of [
  ["the choice", () => setDeploymentChoice(config, "self-hosted")],
  ["Save Roles", () => updateDiscordBotRoleIds(config, { admin: [ROLE] }, { deploymentChoice: "self-hosted" })],
  ["Regenerate Token", () => regenerateDiscordBotToken(config)]
]) {
  test(`leaving through ${name}: a token file that cannot be replaced leaves the old token bound, also after a restart`, async () => {
    const token = await connect();
    // A folder in place of the token file makes the rename fail. The token itself stays readable elsewhere.
    const path = join(config.repoRoot, TOKEN_FILE);
    renameSync(path, `${path}.kept`);
    mkdirSync(join(path, "x"), { recursive: true });
    process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE = `${path}.kept`;
    await assert.rejects(leave());
    assert.equal(process.env[CHOICE], "hosted", "the running console changed nothing");
    assert.equal((await call(token, GUILD_A)).status, 200);
    await assertBoundOrDead(token, "before the restart");
    rmSync(path, { recursive: true });
    renameSync(`${path}.kept`, path);
    restart();
    assert.equal(readDiscordBotApiToken(config), token);
    await assertBoundOrDead(token, "after the restart");
  });
}

test("the marker of a replaced token does not count, also when clearing it failed", async () => {
  const token = await connect();
  const { token: next } = await regenerateDiscordBotToken(config);
  // As if the write after the rename had failed: the old marker, hash and server are still in .env.
  const { [CHOICE]: _choice, ...stale } = { [SHARED]: "true", [FINGERPRINT]: "0".repeat(64), DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_ID: GUILD_A };
  Object.assign(process.env, stale);
  assert.equal((await call(token, GUILD_A)).status, 401);
  assert.equal((await call(next, GUILD_A)).status, 403, "hosted, and the server belongs to the old token");
  assert.equal(readDiscordBotSettingsState(config).hostedBotConnectedGuildId, null);
  process.env[CHOICE] = "self-hosted";
  assert.equal((await call(next, GUILD_B)).status, 200, "the operator's own bot is not held by it");
});

test("a marker from a version without the hash still counts for the token in force", async () => {
  const token = await connect();
  delete process.env[FINGERPRINT];
  assert.equal((await call(token, GUILD_A)).status, 200);
  assert.equal((await call(token, GUILD_B)).status, 403);
  process.env[CHOICE] = "self-hosted";
  assert.equal((await call(token, GUILD_B)).status, 403);
});

test("a disable that cannot write .env leaves the token dead", async () => {
  const token = await connect();
  rmSync(join(config.repoRoot, ".env"));
  mkdirSync(join(config.repoRoot, ".env"));
  await assert.rejects(disableDiscordBotAdapter(config));
  await assertBoundOrDead(token, "after a failed disable");
  assert.equal(readDiscordBotApiToken(config), "");
});

test("saved settings that exist but cannot be read at start-up close the adapter until they can", async () => {
  const token = await enable("self-hosted");
  const env = envText();
  rmSync(join(config.repoRoot, ".env"));
  mkdirSync(join(config.repoRoot, ".env"));
  const container = { ...process.env }; // the older environment of the container has no connection
  const warn = console.warn;
  console.warn = () => {};
  try { loadSavedDiscordSettings(config.repoRoot); } finally { console.warn = warn; }
  assert.deepEqual(Object.keys(process.env).filter(isDiscordKey).sort(), Object.keys(container).filter(isDiscordKey).sort());
  for (const [path, method] of [[DISCORD_ADAPTER_ROUTES.STATUS, "POST"], [DISCORD_ADAPTER_ROUTES.HEALTH, "GET"]]) {
    assert.deepEqual(await call(token, GUILD_B, { path, method }), { status: 503, code: "adapter_error" });
  }
  rmSync(join(config.repoRoot, ".env"), { recursive: true });
  writeFileSync(join(config.repoRoot, ".env"), env);
  await reloadDiscordBotSettings(config);
  assert.equal((await call(token, GUILD_B)).status, 200);
});
