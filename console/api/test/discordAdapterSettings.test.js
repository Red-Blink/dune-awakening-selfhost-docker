import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateDiscordRoleIds,
  readDiscordBotSettingsState,
  enableDiscordBotAdapter,
  updateDiscordBotRoleIds,
  regenerateDiscordBotToken,
  applyDiscordBotEnableRequest,
  discordAdminRoleIdsChanged
} from "../src/integrations/discord/adapterSettings.js";
import { readDiscordBotApiToken } from "../src/integrations/discord/routes.js";

const OLD_ENV = { ...process.env };
test.afterEach(() => {
  process.env = { ...OLD_ENV };
});

test("validateDiscordRoleIds accepts a comma-separated list of real Discord snowflakes", () => {
  const result = validateDiscordRoleIds("111111111111111111, 222222222222222222");
  assert.deepEqual(result, { ok: true, roleIds: ["111111111111111111", "222222222222222222"] });
});

test("validateDiscordRoleIds rejects a non-numeric value", () => {
  const result = validateDiscordRoleIds("not-a-role-id");
  assert.equal(result.ok, false);
});

test("validateDiscordRoleIds rejects a too-short numeric value (not a real snowflake)", () => {
  const result = validateDiscordRoleIds("123");
  assert.equal(result.ok, false);
});

test("validateDiscordRoleIds accepts an empty string as no role IDs configured", () => {
  const result = validateDiscordRoleIds("");
  assert.deepEqual(result, { ok: true, roleIds: [] });
});

test("readDiscordBotSettingsState reports disabled with no role IDs when nothing is configured", () => {
  delete process.env.DUNE_DISCORD_ADAPTER_ENABLED;
  delete process.env.DISCORD_PLAYER_ROLE_IDS;
  const state = readDiscordBotSettingsState({});
  assert.equal(state.enabled, false);
  assert.deepEqual(state.roleIds, { player: [], moderator: [], admin: [] });
  assert.equal(state.tokenConfigured, false);
});

test("readDiscordBotSettingsState reports enabled with existing role IDs -- the state-detection fix for pre-existing manual configs", () => {
  process.env.DUNE_DISCORD_ADAPTER_ENABLED = "true";
  process.env.DISCORD_PLAYER_ROLE_IDS = "111111111111111111";
  process.env.DISCORD_MODERATOR_ROLE_IDS = "222222222222222222";
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-settings-"));
  const tokenFile = join(dir, "discord-adapter-token.txt");
  writeFileSync(tokenFile, "existing-token-value\n");
  process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE = tokenFile;

  const state = readDiscordBotSettingsState({});
  assert.equal(state.enabled, true);
  assert.deepEqual(state.roleIds.player, ["111111111111111111"]);
  assert.deepEqual(state.roleIds.moderator, ["222222222222222222"]);
  assert.equal(state.tokenConfigured, true);
});

test("updateDiscordBotRoleIds writes only the 3 role-ID keys and never touches the token file or the enabled flag", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-roleids-"));
  const tokenFile = join(dir, "runtime", "secrets", "discord-adapter-token.txt");
  mkdirSync(join(dir, "runtime", "secrets"), { recursive: true });
  writeFileSync(join(dir, ".env"), "DUNE_DISCORD_ADAPTER_ENABLED=true\nDUNE_DISCORD_ADAPTER_TOKEN_FILE=runtime/secrets/discord-adapter-token.txt\n");
  writeFileSync(tokenFile, "existing-token-value\n");

  const result = await updateDiscordBotRoleIds({ repoRoot: dir }, { player: ["111111111111111111"], moderator: [], admin: ["222222222222222222"] });
  assert.equal(result.ok, true);

  const envContent = readFileSync(join(dir, ".env"), "utf8");
  assert.match(envContent, /^DUNE_DISCORD_ADAPTER_ENABLED=true$/m, "the enabled flag must be untouched");
  assert.match(envContent, /^DISCORD_PLAYER_ROLE_IDS=111111111111111111$/m);
  assert.match(envContent, /^DISCORD_ADMIN_ROLE_IDS=222222222222222222$/m);
  const tokenContent = readFileSync(tokenFile, "utf8").trim();
  assert.equal(tokenContent, "existing-token-value", "role-ID updates must never rotate the live token");
});

test("regenerateDiscordBotToken overwrites the token file with fresh random bytes, and (idempotently) writes the token FILE PATH in .env to the canonical default", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-regen-"));
  const tokenFile = join(dir, "runtime", "secrets", "discord-adapter-token.txt");
  process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE = tokenFile;
  mkdirSync(join(dir, "runtime", "secrets"), { recursive: true });
  writeFileSync(join(dir, ".env"), "SOME_OTHER_KEY=untouched\n");
  writeFileSync(tokenFile, "old-token-value\n");

  const result = await regenerateDiscordBotToken({ repoRoot: dir });
  assert.equal(result.ok, true);
  assert.equal(result.token.length, 64, "expected a 32-byte hex token returned so the caller can display it once");
  const newToken = readFileSync(tokenFile, "utf8").trim();
  assert.notEqual(newToken, "old-token-value");
  assert.equal(newToken, result.token);
  const envContent = readFileSync(join(dir, ".env"), "utf8");
  assert.match(envContent, /^SOME_OTHER_KEY=untouched$/m);
  // Regenerate must (re-)write the token FILE PATH key to the canonical
  // default, idempotently -- see the dedicated test below for the exact
  // scenario this covers (an operator with only the legacy
  // DUNE_BOT_API_TOKEN_FILE set).
  assert.match(envContent, /^DUNE_DISCORD_ADAPTER_TOKEN_FILE="runtime\/secrets\/discord-adapter-token\.txt"$/m, "regenerate must ensure the token FILE PATH key in .env points at the canonical default, so it can never lose precedence to a legacy DUNE_BOT_API_TOKEN_FILE");
});

// regenerateDiscordBotToken() must write the token FILE PATH
// (DUNE_DISCORD_ADAPTER_TOKEN_FILE) key to .env and process.env, not just
// rewrite the token file's CONTENT. An operator whose .env has ONLY the
// legacy DUNE_BOT_API_TOKEN_FILE set (no DUNE_DISCORD_ADAPTER_TOKEN_FILE at
// all -- a documented manual-setup path) clicks Regenerate Token and is
// shown a fresh token; without the path write, readDiscordBotApiToken()'s
// precedence chain (DUNE_DISCORD_ADAPTER_TOKEN_FILE ||
// DUNE_BOT_API_TOKEN_FILE) would still fall through to the untouched
// legacy var, which still points at the OLD file -- the new token would
// never actually be used to authenticate.
test("regenerateDiscordBotToken makes the fresh token authoritative even when only the legacy DUNE_BOT_API_TOKEN_FILE was previously configured", async () => {
  delete process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE;
  delete process.env.DUNE_DISCORD_ADAPTER_TOKEN;
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-regen-legacy-file-"));
  const legacyTokenFile = join(dir, "old-manual-token.txt");
  writeFileSync(legacyTokenFile, "old-manual-token-value\n");
  writeFileSync(join(dir, ".env"), `DUNE_BOT_API_TOKEN_FILE=${legacyTokenFile}\n`);
  process.env.DUNE_BOT_API_TOKEN_FILE = legacyTokenFile;

  const result = await regenerateDiscordBotToken({ repoRoot: dir });
  assert.equal(result.ok, true);

  // The exact scenario that was silently broken: read the token back
  // through the SAME function the live adapter route uses to authenticate
  // requests, in the SAME process, with no restart in between.
  const resolvedToken = readDiscordBotApiToken({ repoRoot: dir });
  assert.equal(resolvedToken, result.token, "the freshly-minted token must be authoritative, not the stale value at the legacy DUNE_BOT_API_TOKEN_FILE path");

  const envContent = readFileSync(join(dir, ".env"), "utf8");
  assert.match(envContent, /^DUNE_DISCORD_ADAPTER_TOKEN_FILE="runtime\/secrets\/discord-adapter-token\.txt"$/m, "regenerate must write the token FILE PATH key so it takes precedence over the legacy var on a future restart too, not just in this process");
});

// readDiscordBotApiToken() (routes.js) checks the direct
// DUNE_DISCORD_ADAPTER_TOKEN env var BEFORE the token file. If an
// operator set that var directly (a real, documented manual-setup path),
// Enable/Regenerate must clear it -- otherwise the UI shows a fresh,
// plausible-looking token that the live adapter never actually uses to
// authenticate, because the untouched direct env var keeps winning.
test("enableDiscordBotAdapter clears a direct DUNE_DISCORD_ADAPTER_TOKEN value in .env so the file-based token becomes authoritative", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-enable-clears-direct-"));
  writeFileSync(join(dir, ".env"), "DUNE_DISCORD_ADAPTER_TOKEN=some-direct-manual-value\n");

  const result = await enableDiscordBotAdapter({ repoRoot: dir }, { player: [], moderator: [], admin: [] });
  assert.equal(result.ok, true);

  const envContent = readFileSync(join(dir, ".env"), "utf8");
  assert.match(envContent, /^DUNE_DISCORD_ADAPTER_TOKEN=""$/m, "the direct token env var must be cleared, not left pointing at a now-dead credential");
});

test("regenerateDiscordBotToken clears a direct DUNE_DISCORD_ADAPTER_TOKEN value in .env for the same reason", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-regen-clears-direct-"));
  const tokenFile = join(dir, "runtime", "secrets", "discord-adapter-token.txt");
  process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE = tokenFile;
  mkdirSync(join(dir, "runtime", "secrets"), { recursive: true });
  writeFileSync(join(dir, ".env"), "DUNE_DISCORD_ADAPTER_TOKEN=some-direct-manual-value\n");
  writeFileSync(tokenFile, "old-token-value\n");

  const result = await regenerateDiscordBotToken({ repoRoot: dir });
  assert.equal(result.ok, true);

  const envContent = readFileSync(join(dir, ".env"), "utf8");
  assert.match(envContent, /^DUNE_DISCORD_ADAPTER_TOKEN=""$/m, "the direct token env var must be cleared on regenerate too, or the freshly-shown token would never actually be used");
});

test("readDiscordBotSettingsState: enabled flag true but token file missing reports enabled with tokenConfigured false", () => {
  process.env.DUNE_DISCORD_ADAPTER_ENABLED = "true";
  process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE = "/nonexistent/path/discord-adapter-token.txt";
  const state = readDiscordBotSettingsState({});
  assert.equal(state.enabled, true);
  assert.equal(state.tokenConfigured, false);
});

test("readDiscordBotSettingsState: token file present but enabled flag false/unset reports disabled -- an abandoned manual attempt, not a live config", () => {
  delete process.env.DUNE_DISCORD_ADAPTER_ENABLED;
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-abandoned-"));
  const tokenFile = join(dir, "discord-adapter-token.txt");
  writeFileSync(tokenFile, "leftover-from-a-manual-attempt\n");
  process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE = tokenFile;
  const state = readDiscordBotSettingsState({});
  assert.equal(state.enabled, false, "an abandoned token file with the enabled flag off must still report disabled -- enabled comes from the flag, not file presence");
  assert.equal(state.tokenConfigured, true, "but tokenConfigured should still reflect the file's real presence, since Enable must not blindly overwrite it without the operator seeing it exists");
});

test("readDiscordBotSettingsState: role IDs set independently of the enabled flag are still reported", () => {
  delete process.env.DUNE_DISCORD_ADAPTER_ENABLED;
  process.env.DISCORD_ADMIN_ROLE_IDS = "333333333333333333";
  const state = readDiscordBotSettingsState({});
  assert.equal(state.enabled, false);
  assert.deepEqual(state.roleIds.admin, ["333333333333333333"]);
});

// A bare POST to /enable must not silently re-mint the live token once the
// adapter is already enabled -- that would let an admin (updates:apply)
// achieve the exact effect the
// owner-only settings:discord-bot-regenerate-token gate exists to
// restrict. Repeat calls to /enable, once already enabled, must behave
// exactly like /role-ids: token-safe and idempotent.
test("applyDiscordBotEnableRequest mints a token on a genuine first enable (from disabled)", async () => {
  delete process.env.DUNE_DISCORD_ADAPTER_ENABLED;
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-apply-first-enable-"));

  const result = await applyDiscordBotEnableRequest({ repoRoot: dir }, { player: ["111111111111111111"], moderator: [], admin: [] });
  assert.equal(result.ok, true);
  assert.equal(result.tokenMinted, true, "a genuine first enable must mint a token");
  assert.equal(result.token.length, 64);

  const envContent = readFileSync(join(dir, ".env"), "utf8");
  assert.match(envContent, /^DUNE_DISCORD_ADAPTER_ENABLED=true$/m);
  assert.match(envContent, /^DISCORD_PLAYER_ROLE_IDS=111111111111111111$/m);
});

test("applyDiscordBotEnableRequest does NOT mint a new token when the adapter is already enabled -- it only updates role IDs, exactly like updateDiscordBotRoleIds", async () => {
  process.env.DUNE_DISCORD_ADAPTER_ENABLED = "true";
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-apply-reenable-"));
  const tokenFile = join(dir, "runtime", "secrets", "discord-adapter-token.txt");
  mkdirSync(join(dir, "runtime", "secrets"), { recursive: true });
  writeFileSync(join(dir, ".env"), "DUNE_DISCORD_ADAPTER_ENABLED=true\nDUNE_DISCORD_ADAPTER_TOKEN_FILE=runtime/secrets/discord-adapter-token.txt\n");
  writeFileSync(tokenFile, "token-a-must-be-unchanged\n");

  const result = await applyDiscordBotEnableRequest({ repoRoot: dir }, { player: ["222222222222222222"], moderator: [], admin: [] });
  assert.equal(result.ok, true);
  assert.equal(result.tokenMinted, false, "re-POSTing /enable on an already-enabled adapter must not mint a new token");
  assert.equal(result.token, undefined, "the response must carry no token field when none was minted");

  const tokenContent = readFileSync(tokenFile, "utf8").trim();
  assert.equal(tokenContent, "token-a-must-be-unchanged", "the live token file must be untouched");
  const envContent = readFileSync(join(dir, ".env"), "utf8");
  assert.match(envContent, /^DISCORD_PLAYER_ROLE_IDS=222222222222222222$/m, "role IDs must still be applied");
});

// Writing a new value to .env on disk does NOT update the RUNNING
// process's own process.env -- that only happens when the container
// restarts and re-reads env vars fresh. discordAdapterEnabled() reads
// process.env.DUNE_DISCORD_ADAPTER_ENABLED directly, so between a first
// successful Enable (which writes .env and queues a container-recreate
// task that finishes asynchronously) and that recreate actually
// completing, a second /enable call landing in this SAME, not-yet-
// recreated process must still see enabled:true -- otherwise it
// re-evaluates as "not yet enabled" and mints a SECOND fresh token,
// reproducing the re-mint bug inside a race window. This simulates that
// exact scenario: two sequential calls into the real business-logic layer
// against ONE persistent process state (no resetting process.env between
// calls, no separate pre-set .env per call), not two independent
// pure-function invocations.
test("applyDiscordBotEnableRequest: a second call before the container recreate completes must not mint a second token (in-process staleness)", async () => {
  delete process.env.DUNE_DISCORD_ADAPTER_ENABLED;
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-double-enable-"));

  const first = await applyDiscordBotEnableRequest({ repoRoot: dir }, { player: ["111111111111111111"], moderator: [], admin: [] });
  assert.equal(first.tokenMinted, true, "the genuine first enable must mint a token");

  // Nothing has restarted this process -- simulate the second /enable POST
  // landing before the queued recreate task finishes.
  const second = await applyDiscordBotEnableRequest({ repoRoot: dir }, { player: ["222222222222222222"], moderator: [], admin: [] });
  assert.equal(second.tokenMinted, false, "a second enable call before the recreate completes must not mint a second token");
  assert.equal(second.token, undefined);

  const tokenFile = join(dir, "runtime", "secrets", "discord-adapter-token.txt");
  const tokenContent = readFileSync(tokenFile, "utf8").trim();
  assert.equal(tokenContent, first.token, "the live token file must still hold the first-minted token, unchanged by the second call");
});

// enableDiscordBotAdapter() and regenerateDiscordBotToken() both write the
// token file with { mode: 0o600 } plus a belt-and-braces chmodSync. A
// future refactor that accidentally dropped the mode option would silently
// regress to a more permissive default (whatever the process umask allows),
// so these tests assert the mode.
test("enableDiscordBotAdapter writes the token file with mode 0600", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-enable-mode-"));

  const result = await enableDiscordBotAdapter({ repoRoot: dir }, { player: [], moderator: [], admin: [] });

  const stat = statSync(join(dir, "runtime", "secrets", "discord-adapter-token.txt"));
  assert.equal(stat.mode & 0o777, 0o600, "the freshly minted token file must be owner-read/write only");
  assert.equal(result.ok, true);
});

test("regenerateDiscordBotToken writes the token file with mode 0600", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-regen-mode-"));
  const tokenFile = join(dir, "runtime", "secrets", "discord-adapter-token.txt");
  process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE = tokenFile;
  mkdirSync(join(dir, "runtime", "secrets"), { recursive: true });
  writeFileSync(tokenFile, "old-token-value\n", { mode: 0o644 });

  const result = await regenerateDiscordBotToken({ repoRoot: dir });

  const stat = statSync(tokenFile);
  assert.equal(stat.mode & 0o777, 0o600, "the regenerated token file must be owner-read/write only, even if the pre-existing file had a looser mode");
  assert.equal(result.ok, true);
});

// The same in-process-vs-.env-file staleness applies to the direct
// DUNE_DISCORD_ADAPTER_TOKEN var. regenerateDiscordBotToken() deliberately
// never triggers a container recreate (the token file's content is read
// fresh per request, so no recreate should be needed) -- which means
// nothing will EVER refresh process.env for this specific path. An
// operator who previously set DUNE_DISCORD_ADAPTER_TOKEN directly (the
// documented manual-setup path) has that value already loaded into the
// running process's process.env; clearing it in .env alone leaves
// readDiscordBotApiToken() -- which reads process.env directly -- still
// returning the stale direct value forever, in the exact same process,
// with no restart to ever fix it.
test("regenerateDiscordBotToken clears the direct token in the RUNNING process too, so readDiscordBotApiToken() immediately returns the new file token in the same process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-regen-inprocess-"));
  const tokenFile = join(dir, "runtime", "secrets", "discord-adapter-token.txt");
  mkdirSync(join(dir, "runtime", "secrets"), { recursive: true });
  writeFileSync(tokenFile, "old-token-value\n");
  process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE = tokenFile;
  // Simulate an already-running process that loaded a direct manual token
  // at container start -- .env may get rewritten by the time we get here,
  // but THIS process's own process.env still has the old value until
  // something explicitly clears it.
  process.env.DUNE_DISCORD_ADAPTER_TOKEN = "stale-direct-value-loaded-at-container-start";

  const result = await regenerateDiscordBotToken({ repoRoot: dir });
  assert.equal(result.ok, true);

  // The exact scenario that was silently broken: read the token back
  // through the SAME function the live adapter route uses to authenticate
  // requests, in the SAME process, with no restart in between.
  const resolvedToken = readDiscordBotApiToken({ repoRoot: dir });
  assert.equal(resolvedToken, result.token, "the running process must immediately see the freshly-minted file token, not the stale direct value");
});

test("enableDiscordBotAdapter also clears DUNE_DISCORD_ADAPTER_TOKEN in the RUNNING process, not just in .env", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-enable-inprocess-clear-"));
  process.env.DUNE_DISCORD_ADAPTER_TOKEN = "stale-direct-value-loaded-at-container-start";

  await enableDiscordBotAdapter({ repoRoot: dir }, { player: [], moderator: [], admin: [] });

  assert.equal(process.env.DUNE_DISCORD_ADAPTER_TOKEN, "", "the running process's own env var must be cleared immediately, not just the .env file on disk");
});

// enableDiscordBotAdapter() mirrors `enabled` and the cleared direct token
// into the RUNNING process's env (see the two tests above) because
// writing .env to disk does not change what an already-running process sees.
// It must mirror DUNE_DISCORD_ADAPTER_TOKEN_FILE the same way: otherwise
// readDiscordBotSettingsState() -> readDiscordBotApiToken() (which reads
// process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE directly) would keep reporting
// tokenConfigured:false in the SAME process immediately after a genuine
// first enable, even though the token file had just been written to disk --
// an operator viewing the settings page right after enabling would see "no
// token configured" until the console itself restarted (see also
// discordAdapterSettingsRoutes.integration.test.js).
test("enableDiscordBotAdapter mirrors the token file path into the RUNNING process too, so a read immediately after enable in the same process reports tokenConfigured:true", async () => {
  delete process.env.DUNE_DISCORD_ADAPTER_ENABLED;
  delete process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE;
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-enable-mirrors-tokenfile-"));

  const result = await enableDiscordBotAdapter({ repoRoot: dir }, { player: [], moderator: [], admin: [] });
  assert.equal(result.ok, true);

  const state = readDiscordBotSettingsState({ repoRoot: dir });
  assert.equal(state.tokenConfigured, true, "the freshly minted token must be visible in this same process immediately, not only after a restart");
});

// Same class of gap as the token-file mirroring test above, for the 3
// role-ID env keys: discordRoleMappingFromEnv() (adapter.js) reads
// DISCORD_PLAYER_ROLE_IDS/DISCORD_MODERATOR_ROLE_IDS/DISCORD_ADMIN_ROLE_IDS
// from process.env directly. enableDiscordBotAdapter() writes them to .env
// on disk but, before this fix, never mirrored them into the RUNNING
// process -- a GET of the settings state in the same process, in the window
// before the queued console restart completes, would report the role IDs
// that were configured BEFORE this enable call, not what was just submitted.
test("enableDiscordBotAdapter mirrors the role-ID env keys into the RUNNING process too, so a read immediately after enable reflects what was just submitted", async () => {
  delete process.env.DUNE_DISCORD_ADAPTER_ENABLED;
  delete process.env.DISCORD_PLAYER_ROLE_IDS;
  delete process.env.DISCORD_MODERATOR_ROLE_IDS;
  delete process.env.DISCORD_ADMIN_ROLE_IDS;
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-enable-mirrors-roleids-"));

  await enableDiscordBotAdapter({ repoRoot: dir }, { player: ["111111111111111111"], moderator: ["222222222222222222"], admin: [] });

  const state = readDiscordBotSettingsState({ repoRoot: dir });
  assert.deepEqual(state.roleIds.player, ["111111111111111111"], "the freshly submitted player role IDs must be visible in this same process immediately");
  assert.deepEqual(state.roleIds.moderator, ["222222222222222222"]);
});

// Same gap, for updateDiscordBotRoleIds() (the /role-ids route, and the
// "already enabled" branch of applyDiscordBotEnableRequest) -- this is the
// function an admin editing role IDs on an already-live adapter actually
// goes through, so this is the more commonly hit path in practice.
test("updateDiscordBotRoleIds mirrors the role-ID env keys into the RUNNING process too, so a read immediately after saving reflects what was just submitted", async () => {
  process.env.DISCORD_PLAYER_ROLE_IDS = "111111111111111111";
  delete process.env.DISCORD_MODERATOR_ROLE_IDS;
  delete process.env.DISCORD_ADMIN_ROLE_IDS;
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-roleids-mirrors-"));

  await updateDiscordBotRoleIds({ repoRoot: dir }, { player: ["333333333333333333"], moderator: ["444444444444444444"], admin: [] });

  const state = readDiscordBotSettingsState({ repoRoot: dir });
  assert.deepEqual(state.roleIds.player, ["333333333333333333"], "the newly saved player role IDs must be visible in this same process immediately, not the pre-save value");
  assert.deepEqual(state.roleIds.moderator, ["444444444444444444"]);
});

// Admin must not be able to grant Discord
// "admin" bot-command tier to an arbitrary role via /enable or
// /role-ids -- the route handler uses this comparison to decide whether
// owner-only gating applies.
test("discordAdminRoleIdsChanged reports false when the admin role ID set is unchanged (order-independent)", () => {
  assert.equal(discordAdminRoleIdsChanged(["111111111111111111", "222222222222222222"], ["222222222222222222", "111111111111111111"]), false);
});

test("discordAdminRoleIdsChanged reports false when neither current nor requested has any admin role IDs", () => {
  assert.equal(discordAdminRoleIdsChanged([], []), false);
});

test("discordAdminRoleIdsChanged reports true when an admin role ID is added", () => {
  assert.equal(discordAdminRoleIdsChanged([], ["111111111111111111"]), true);
});

test("discordAdminRoleIdsChanged reports true when an admin role ID is removed", () => {
  assert.equal(discordAdminRoleIdsChanged(["111111111111111111"], []), true);
});

test("discordAdminRoleIdsChanged reports true when the admin role ID set is swapped for a different one of the same size", () => {
  assert.equal(discordAdminRoleIdsChanged(["111111111111111111"], ["222222222222222222"]), true);
});

function clearAdapterEnv() {
  for (const key of ["DUNE_DISCORD_ADAPTER_ENABLED", "DUNE_DISCORD_ADAPTER_TOKEN", "DUNE_DISCORD_ADAPTER_TOKEN_FILE", "DUNE_BOT_API_TOKEN_FILE"]) delete process.env[key];
}

test("two first-time enables at once mint one token, and it is the live one", async () => {
  clearAdapterEnv();
  const config = { repoRoot: mkdtempSync(join(tmpdir(), "discord-adapter-concurrent-")) };
  const results = await Promise.all([
    applyDiscordBotEnableRequest(config, {}),
    applyDiscordBotEnableRequest(config, {})
  ]);
  const minted = results.filter((result) => result.tokenMinted);
  assert.equal(minted.length, 1, "only one of the two requests may mint a token");
  assert.equal(readDiscordBotApiToken(config), minted[0].token);
});

for (const [name, change] of [["regenerate", (config) => regenerateDiscordBotToken(config)], ["enable", (config) => enableDiscordBotAdapter(config, {})]]) {
  test(`${name}: a failed .env write leaves the previous token in place and no staged file behind`, async () => {
    clearAdapterEnv();
    const dir = mkdtempSync(join(tmpdir(), `discord-adapter-envfail-${name}-`));
    const secrets = join(dir, "runtime", "secrets");
    mkdirSync(secrets, { recursive: true });
    const tokenFile = join(secrets, "discord-adapter-token.txt");
    writeFileSync(tokenFile, "previous-example-token\n", { mode: 0o600 });
    process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE = tokenFile;
    // A directory where .env belongs makes every .env write fail.
    mkdirSync(join(dir, ".env"));

    await assert.rejects(() => change({ repoRoot: dir }));

    assert.equal(readFileSync(tokenFile, "utf8"), "previous-example-token\n");
    assert.equal(readDiscordBotApiToken({ repoRoot: dir }), "previous-example-token");
    assert.deepEqual(readdirSync(secrets), ["discord-adapter-token.txt"]);
  });
}

test("a failed change does not block the changes queued after it", async () => {
  clearAdapterEnv();
  const dir = mkdtempSync(join(tmpdir(), "discord-adapter-queue-"));
  mkdirSync(join(dir, ".env"));
  const failing = regenerateDiscordBotToken({ repoRoot: dir });
  const next = mkdtempSync(join(tmpdir(), "discord-adapter-queue-next-"));
  const following = regenerateDiscordBotToken({ repoRoot: next });
  await assert.rejects(() => failing);
  assert.equal((await following).ok, true);
});
