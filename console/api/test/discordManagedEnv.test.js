import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { applySavedDiscordSettings, hostedBotClientSecretMigrated, readEnvFileSettings } from "../src/integrations/discord/managedEnv.js";

const SECRET_KEY = "DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET";
const SECRET_FILE = "runtime/secrets/discord-hosted-bot-oauth-client-secret.txt";

function repoWith(files) {
  const repoRoot = mkdtempSync(join(tmpdir(), "discord-managed-env-"));
  mkdirSync(join(repoRoot, "runtime", "secrets"), { recursive: true });
  mkdirSync(join(repoRoot, "runtime", "generated", ".secrets-migrated"), { recursive: true });
  for (const [path, text] of Object.entries(files)) writeFileSync(join(repoRoot, path), text);
  return repoRoot;
}

test("reads the .env forms Compose accepts, and the last line for a key wins", () => {
  const repoRoot = repoWith({ ".env": [
    "# comment",
    "export A=one",
    "B=\"two words\" # trailing comment",
    "C='three $literal'",
    "D=four # trailing comment",
    "E=",
    "F=first",
    "F=last",
    "G=${OTHER}"
  ].join("\r\n") });
  const values = Object.fromEntries([...readEnvFileSettings(repoRoot)].map(([key, entry]) => [key, entry.value]));
  assert.deepEqual(values, { A: "one", B: "two words", C: "three $literal", D: "four", E: "", F: "last", G: "${OTHER}" });
  assert.equal(readEnvFileSettings(repoRoot).get("G").interpolated, true);
  assert.equal(readEnvFileSettings(repoRoot).get("C").interpolated, false);
});

test("changes only the keys .env defines, and leaves values Compose has to expand", () => {
  const repoRoot = repoWith({ ".env": "DISCORD_MODERATOR_ROLE_IDS=\"\"\nDUNE_DISCORD_ADAPTER_TOKEN=${TOKEN_FROM_SHELL}\nADMIN_PASSWORD=from-file\n" });
  const env = { DISCORD_MODERATOR_ROLE_IDS: "111111111111111111", DUNE_DISCORD_ADAPTER_TOKEN: "expanded", ADMIN_PASSWORD: "from-environment" };
  const result = applySavedDiscordSettings(repoRoot, env);
  assert.deepEqual(env, { DISCORD_MODERATOR_ROLE_IDS: "", DUNE_DISCORD_ADAPTER_TOKEN: "expanded", ADMIN_PASSWORD: "from-environment" });
  assert.deepEqual(result, { differing: ["DISCORD_MODERATOR_ROLE_IDS"], unexpanded: ["DUNE_DISCORD_ADAPTER_TOKEN"] });
});

test("makes the token file path absolute without calling it a change", () => {
  const repoRoot = repoWith({ ".env": "DUNE_DISCORD_ADAPTER_TOKEN_FILE=\"runtime/secrets/discord-adapter-token.txt\"\n" });
  const env = { DUNE_DISCORD_ADAPTER_TOKEN_FILE: "runtime/secrets/discord-adapter-token.txt" };
  assert.deepEqual(applySavedDiscordSettings(repoRoot, env).differing, []);
  assert.equal(env.DUNE_DISCORD_ADAPTER_TOKEN_FILE, resolve(repoRoot, "runtime/secrets/discord-adapter-token.txt"));
});

test("takes the client secret from .env, then from the saved file, then from the environment", () => {
  const inline = repoWith({ ".env": `${SECRET_KEY}=from-dotenv\n`, [SECRET_FILE]: "from-file\n" });
  const filed = repoWith({ ".env": `${SECRET_KEY}=\n`, [SECRET_FILE]: "from-file\n" });
  const neither = repoWith({});
  const secretFor = (repoRoot) => {
    const env = { [SECRET_KEY]: "from-environment" };
    applySavedDiscordSettings(repoRoot, env);
    return env[SECRET_KEY];
  };
  assert.equal(secretFor(inline), "from-dotenv");
  assert.equal(secretFor(filed), "from-file");
  assert.equal(secretFor(neither), "from-environment");
});

test("never reads the plaintext client secret once it has been migrated", () => {
  for (const artifact of ["runtime/secrets/discord-hosted-bot-oauth-client-secret.enc", "runtime/generated/.secrets-migrated/discord-hosted-bot-oauth-client-secret.done"]) {
    const repoRoot = repoWith({ [SECRET_FILE]: "old-plaintext\n", [artifact]: "x" });
    const env = { [SECRET_KEY]: "decrypted-by-the-host" };
    applySavedDiscordSettings(repoRoot, env);
    assert.equal(env[SECRET_KEY], "decrypted-by-the-host", artifact);
  }
});

test("logs one warning, never the secret, when the saved client secret file cannot be read", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const repoRoot = repoWith({});
  // A directory where the file belongs makes reading it fail with EISDIR.
  mkdirSync(join(repoRoot, SECRET_FILE));
  const env = { [SECRET_KEY]: "from-environment" };
  applySavedDiscordSettings(repoRoot, env);
  assert.equal(env[SECRET_KEY], "from-environment", "an unreadable file loads nothing");
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /client secret file could not be read \(EISDIR\)/);
});

test("a missing saved client secret file is not worth a warning", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  applySavedDiscordSettings(repoWith({}), {});
  assert.equal(warn.mock.callCount(), 0);
});

test("treats a migration marker that cannot be inspected as migrated, and says why", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const repoRoot = repoWith({});
  // A file where the marker directory belongs makes inspecting the marker fail with ENOTDIR.
  const markerDir = join(repoRoot, "runtime", "generated", ".secrets-migrated");
  rmSync(markerDir, { recursive: true });
  writeFileSync(markerDir, "not a directory");
  assert.equal(hostedBotClientSecretMigrated(repoRoot), true);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /Could not check whether discord-hosted-bot-oauth-client-secret has moved to the encrypted store \(ENOTDIR\)/);
  assert.equal(hostedBotClientSecretMigrated(repoWith({})), false, "nothing to inspect means not migrated");
  assert.equal(warn.mock.callCount(), 1, "the ordinary missing case stays silent");
});

test("says once, not on every check, that a migration marker cannot be inspected", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const repoRoot = repoWith({});
  const markerDir = join(repoRoot, "runtime", "generated", ".secrets-migrated");
  rmSync(markerDir, { recursive: true });
  writeFileSync(markerDir, "not a directory");
  for (let i = 0; i < 3; i += 1) assert.equal(hostedBotClientSecretMigrated(repoRoot), true);
  applySavedDiscordSettings(repoRoot, {});
  assert.equal(warn.mock.callCount(), 1);
});
