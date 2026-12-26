import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  clearHostedBotConnectedGuild, confirmHostedBotConnection, disableDiscordBotAdapter, dropHostedControlKey, enableDiscordBotAdapter, followHostedControlKey,
  markHostedBotTokenShared, mintHostedControlKey, persistHostedBotConnectedGuild, readDiscordBotSettingsState, regenerateDiscordBotToken, revertHostedBotSetup,
  revokeUnconfirmedHostedBotToken, setDeploymentChoice
} from "../src/integrations/discord/adapterSettings.js";
import { controlKeyRef, hostedControlKeyStatus, readHostedControlKeys } from "../src/integrations/discord/hostedControlKey.js";
import { readDiscordBotApiToken } from "../src/integrations/discord/routes.js";
import { parseControlKey } from "../src/integrations/discord/hostedControlClient.js";

const OLD_ENV = { ...process.env };
const GUILD = "111111111111111111";
const OTHER_GUILD = "222222222222222222";
const dirs = [];
test.afterEach(() => {
  process.env = { ...OLD_ENV };
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function newConsole(overrides = {}) {
  const repoRoot = mkdtempSync(join(tmpdir(), "hosted-control-key-"));
  dirs.push(repoRoot);
  writeFileSync(join(repoRoot, ".env"), "");
  process.env.DUNE_DISCORD_ADAPTER_TOKEN = TOKEN;
  return { repoRoot, mentatLinkConsolesBaseUrl: "https://bot.example/api/consoles", ...overrides };
}
const TOKEN = "adapter-token-of-this-console";
const CONSOLE_URL = "https://console.example";
const mint = (config, registerUrl = "https://bot.example/api/consoles/register") =>
  mintHostedControlKey(config, { registerUrl, consoleUrl: CONSOLE_URL, adapterToken: readDiscordBotApiToken(config) });
const secrets = (config) => join(config.repoRoot, "runtime", "secrets");
const activeFile = (config) => join(secrets(config), "discord-hosted-bot-control-key.json");
const pendingFile = (config) => join(secrets(config), "discord-hosted-bot-control-key-pending.json");
const keyFiles = (config) => (existsSync(secrets(config)) ? readdirSync(secrets(config)).filter((name) => name.includes("control-key")) : []);

async function connect(config, guildId = GUILD) {
  const minted = await mint(config);
  const result = await persistHostedBotConnectedGuild(config, { guildId, guildName: "Fleetyard", controlKeyRef: minted?.ref });
  return { minted, result };
}

test("nothing is minted while the base URL is empty", async () => {
  const config = newConsole({ mentatLinkConsolesBaseUrl: "" });
  assert.equal(await mint(config), null);
  assert.deepEqual(keyFiles(config), []);
  assert.equal(hostedControlKeyStatus(config), "off");
});

test("no key is minted for a registration that would carry it in the clear", async () => {
  const config = newConsole();
  assert.equal(await mint(config, "http://bot.example/api/consoles/register"), null);
  assert.equal(await mint(config, ""), null);
  assert.deepEqual(keyFiles(config), []);
  assert.ok(await mint(config, "http://127.0.0.1:9/api/consoles/register"));
});

test("a minted key is 32 random bytes, on disk with mode 0600 before it is sent, and never in .env", async () => {
  const config = newConsole();
  const first = await mint(config);
  await dropHostedControlKey(config, first.ref);
  const second = await mint(config);
  assert.ok(parseControlKey(first.key));
  assert.notEqual(first.key, second.key, "each registration gets its own key");
  assert.ok(readFileSync(pendingFile(config), "utf8").includes(second.key));
  assert.equal(existsSync(activeFile(config)), false);
  if (process.platform !== "win32") assert.equal(statSync(pendingFile(config)).mode & 0o777, 0o600);
  await persistHostedBotConnectedGuild(config, { guildId: GUILD, guildName: "x", controlKeyRef: second.ref });
  if (process.platform !== "win32") assert.equal(statSync(activeFile(config)).mode & 0o777, 0o600);
  assert.deepEqual(keyFiles(config), ["discord-hosted-bot-control-key.json"], "no pending or temporary file is left");
  const env = readFileSync(join(config.repoRoot, ".env"), "utf8");
  assert.equal(env.includes(first.key) || env.includes(second.key), false);
  assert.equal(JSON.stringify(process.env).includes(second.key), false);
});

test("an accepted key makes the console registered with a key", async () => {
  const config = newConsole();
  assert.equal(hostedControlKeyStatus(config), "not_connected");
  const { minted, result } = await connect(config);
  assert.deepEqual(result, { ok: true, controlKey: "stored" });
  assert.equal(hostedControlKeyStatus(config), "registered");
  const [active, ...rest] = readHostedControlKeys(config);
  assert.deepEqual(rest, []);
  assert.equal(active.key, minted.key);
  assert.equal(active.state, "active");
  assert.match(active.fingerprint, /^[0-9a-f]{12}$/);
  assert.equal(minted.key.includes(active.fingerprint), false);
  assert.equal(active.consoleUrl, CONSOLE_URL, "signed requests need the URL exactly as it was registered");
  assert.equal(readFileSync(activeFile(config), "utf8").includes(TOKEN), false, "the adapter token is not copied into the key file");
});

test("a console that registered before control keys has to register again", async () => {
  const config = newConsole();
  await persistHostedBotConnectedGuild(config, { guildId: GUILD, guildName: "Fleetyard" });
  assert.equal(hostedControlKeyStatus(config), "register_again");
  assert.deepEqual(readHostedControlKeys(config), []);
});

test("a key of another server, or a damaged file, does not count", async () => {
  const config = newConsole();
  await connect(config);
  process.env.DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_ID = OTHER_GUILD;
  assert.equal(hostedControlKeyStatus(config), "register_again");
  assert.deepEqual(readHostedControlKeys(config), []);
  process.env.DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_ID = GUILD;
  assert.equal(hostedControlKeyStatus(config), "registered");
  for (const damage of ["", "{", "null", "[]", JSON.stringify({ version: 1, key: "short", guildId: GUILD })]) {
    writeFileSync(activeFile(config), damage);
    assert.equal(hostedControlKeyStatus(config), "register_again", damage);
  }
});

test("registering without an accepted key ends the old key", async () => {
  const config = newConsole();
  await connect(config);
  const minted = await mint(config);
  await dropHostedControlKey(config, minted.ref); // the service did not accept it
  const result = await persistHostedBotConnectedGuild(config, { guildId: GUILD, guildName: "x", controlKeyRef: minted.ref });
  assert.deepEqual(result, { ok: true, controlKey: "none" });
  assert.equal(hostedControlKeyStatus(config), "register_again");
  assert.deepEqual(keyFiles(config), []);
});

test("auto-invite: the old key stays until the attempt that carried the new one is confirmed", async () => {
  const config = newConsole();
  const { minted: old } = await connect(config);
  await markHostedBotTokenShared(config);
  const next = await mint(config);
  await followHostedControlKey(config, next.ref, controlKeyRef("state", "s1"));
  await followHostedControlKey(config, controlKeyRef("state", "s1"), controlKeyRef("confirmation", "c1"));
  assert.deepEqual(readHostedControlKeys(config).map(({ key, state }) => [key, state]), [[old.key, "active"], [next.key, "pending"]]);

  const confirm = () => confirmHostedBotConnection(config, { guildId: GUILD, guildName: "x", controlKeyRef: controlKeyRef("confirmation", "c1") });
  assert.deepEqual(await confirm(), { ok: true, controlKey: "stored" });
  assert.deepEqual(await confirm(), { ok: true, controlKey: "kept" }, "the page polls again after the confirmation");
  assert.deepEqual(readHostedControlKeys(config).map(({ key }) => key), [next.key]);
  assert.equal(hostedControlKeyStatus(config), "registered");
});

test("auto-invite: a confirmation never activates the key of another attempt", async () => {
  const config = newConsole();
  await markHostedBotTokenShared(config);
  const first = await mint(config);
  await followHostedControlKey(config, first.ref, controlKeyRef("confirmation", "c1"));
  const second = await mint(config);
  await followHostedControlKey(config, second.ref, controlKeyRef("confirmation", "c2"));
  await confirmHostedBotConnection(config, { guildId: GUILD, guildName: "x", controlKeyRef: controlKeyRef("confirmation", "c1") });
  assert.equal(readHostedControlKeys(config)[0].key, first.key);
});

test("two registrations that overlap leave both keys usable, whichever is answered first", async () => {
  for (const [first, second] of [[0, 1], [1, 0]]) {
    const config = newConsole();
    const minted = [await mint(config), await mint(config)];
    const settle = (index) => persistHostedBotConnectedGuild(config, { guildId: GUILD, guildName: "x", controlKeyRef: minted[index].ref });
    assert.equal((await settle(first)).controlKey, "stored");
    assert.equal((await settle(second)).controlKey, "stored");
    assert.equal(hostedControlKeyStatus(config), "registered");
    const keys = readHostedControlKeys(config);
    assert.equal(keys[0].key, minted[second].key);
    // Answered out of order: the service may have saved either one last.
    assert.deepEqual(keys.slice(1).map(({ key }) => key), second === 0 ? [minted[1].key] : []);
    delete process.env.DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_ID;
  }
});

test("a late poll of an earlier confirmation leaves the key of a newer registration alone", async () => {
  const config = newConsole();
  await markHostedBotTokenShared(config);
  const early = await mint(config);
  const ref = controlKeyRef("confirmation", "c1");
  await followHostedControlKey(config, early.ref, ref);
  const poll = () => confirmHostedBotConnection(config, { guildId: GUILD, guildName: "x", controlKeyRef: ref });
  assert.equal((await poll()).controlKey, "stored");
  const { minted } = await connect(config);
  assert.equal((await poll()).controlKey, "kept");
  assert.equal(readHostedControlKeys(config)[0].key, minted.key);
});

test("after a rollback, a key left by a newer release does not count for a connection made without it", async () => {
  const config = newConsole();
  const { minted } = await connect(config);
  assert.equal(hostedControlKeyStatus(config), "registered");
  // The older release replaced the token and connected the same server again. It
  // does not know the key file, which is still there.
  process.env.DUNE_DISCORD_ADAPTER_TOKEN = "token-minted-by-the-older-release";
  assert.equal(hostedControlKeyStatus(config), "register_again");
  // Only the token was changed by hand: the service may still take the key, so an
  // unregister can still try it, after all others.
  const next = await mint(config);
  assert.deepEqual(readHostedControlKeys(config).map(({ key, state }) => [key, state]), [[next.key, "pending"], [minted.key, "stale"]]);
});

test("only the newest unresolved keys are kept", async () => {
  const config = newConsole();
  await connect(config);
  const minted = [];
  for (let index = 0; index < 6; index += 1) minted.push(await mint(config));
  assert.deepEqual(readHostedControlKeys(config).filter(({ state }) => state === "pending").map(({ key }) => key), minted.slice(-4).reverse().map(({ key }) => key));
});

test("a confirmation after the token was replaced stores no key", async () => {
  const config = newConsole();
  const minted = await mint(config);
  const result = await confirmHostedBotConnection(config, { guildId: GUILD, guildName: "x", controlKeyRef: minted.ref });
  assert.equal(result.reason, "token_replaced");
  assert.equal(existsSync(activeFile(config)), false);
});

for (const [name, end] of [
  ["disabling the bot", (config) => disableDiscordBotAdapter(config)],
  ["a new adapter token", (config) => regenerateDiscordBotToken(config)],
  ["switching to self-hosted", (config) => setDeploymentChoice(config, "self-hosted")],
  ["clearing the connection", (config) => clearHostedBotConnectedGuild(config)]
]) {
  test(`${name} deletes every control key`, async () => {
    const config = newConsole();
    await enableDiscordBotAdapter(config, {}, { deploymentChoice: "hosted" });
    await markHostedBotTokenShared(config);
    await connect(config);
    await mint(config);
    assert.equal(keyFiles(config).length, 2);
    await end(config);
    assert.deepEqual(keyFiles(config), []);
    assert.equal(hostedControlKeyStatus(config), "not_connected");
  });
}

test("an attempt that ends without a connection leaves no key behind", async () => {
  const config = newConsole();
  await enableDiscordBotAdapter(config, {}, { deploymentChoice: "hosted" });
  await markHostedBotTokenShared(config);
  await mint(config);
  await revokeUnconfirmedHostedBotToken(config);
  assert.deepEqual(keyFiles(config), []);

  const { token } = await enableDiscordBotAdapter(config, {}, { deploymentChoice: "hosted", byHostedSetup: true });
  await mint(config);
  await revertHostedBotSetup(config, { mintedToken: token });
  assert.deepEqual(keyFiles(config), []);
});

test("an unresolved attempt on a connected console keeps both keys", async () => {
  const config = newConsole();
  await markHostedBotTokenShared(config);
  await connect(config);
  const next = await mint(config);
  assert.deepEqual(await revokeUnconfirmedHostedBotToken(config), { tokenReplaced: false, disabled: false });
  assert.deepEqual(readHostedControlKeys(config).map(({ state }) => state), ["active", "pending"]);
  assert.equal(readHostedControlKeys(config)[1].key, next.key);
});

test("a key that cannot be saved is an error, so that nothing is sent", async () => {
  const config = newConsole();
  mkdirSync(join(config.repoRoot, "runtime"), { recursive: true });
  writeFileSync(secrets(config), "not a folder");
  await assert.rejects(mint(config));
});

test("a connection whose key cannot be moved into place is recorded, and the key is not lost", async () => {
  const config = newConsole();
  await connect(config);
  const next = await mint(config);
  // A folder in place of the file: neither replaced nor read as a key.
  rmSync(activeFile(config));
  mkdirSync(activeFile(config));
  writeFileSync(join(activeFile(config), "x"), "");
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  let result;
  try {
    result = await persistHostedBotConnectedGuild(config, { guildId: GUILD, guildName: "x", controlKeyRef: next.ref });
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(result, { ok: true, controlKey: "not_stored" });
  assert.equal(hostedControlKeyStatus(config), "register_again");
  assert.deepEqual(readHostedControlKeys(config).map(({ key, state }) => [key, state]), [[next.key, "pending"]]);
  assert.ok(warnings.length > 0);
  assert.equal(warnings.join("\n").includes(next.key), false);
});

test("the settings state never holds a key", async () => {
  const config = newConsole();
  const { minted } = await connect(config);
  const next = await mint(config);
  // The one thing it says about control: whether the setting is filled in.
  const { hostedControlConfigured, ...rest } = readDiscordBotSettingsState(config);
  assert.equal(hostedControlConfigured, true);
  const state = JSON.stringify(rest);
  assert.equal(state.includes(minted.key) || state.includes(next.key), false);
  assert.equal(/control/i.test(state), false);
});

test("a file made readable by others is written back with mode 0600", { skip: process.platform === "win32" }, async () => {
  const config = newConsole();
  await mint(config);
  chmodSync(pendingFile(config), 0o644);
  await mint(config);
  assert.equal(statSync(pendingFile(config)).mode & 0o777, 0o600);
});
