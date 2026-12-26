import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, chmodSync, chownSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { discordAdapterEnabled, discordRoleMappingFromEnv } from "./adapter.js";
import { readDiscordBotApiToken } from "./routes.js";
import { updateEnvFileValues } from "../../services/envFile.js";
import { MANAGED_ENV_KEYS, applySavedDiscordSettings } from "./managedEnv.js";

const SNOWFLAKE_PATTERN = /^\d{15,21}$/;
const DEFAULT_TOKEN_FILE = "runtime/secrets/discord-adapter-token.txt";

// One queue for every function below that changes adapter state, so a check
// ("is the adapter already enabled?") and the writes that depend on it cannot
// interleave with another request's. The exported functions take the queue;
// the *Now functions assume the caller already holds it.
let stateQueue = Promise.resolve();

function withStateLock(change) {
  const result = stateQueue.then(change);
  stateQueue = result.then(() => undefined, () => undefined);
  return result;
}

// Replaces the token file and the matching .env keys as one change. The new
// token is staged beside the file and only renamed over it once .env has been
// written, so a failed write leaves the previous token in force.
async function writeTokenAndEnv(repoRoot, token, entries) {
  const tokenFile = resolve(repoRoot, DEFAULT_TOKEN_FILE);
  mkdirSync(dirname(tokenFile), { recursive: true });
  const stagedFile = `${tokenFile}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(stagedFile, `${token}\n`, { mode: 0o600, flag: "wx" });
    try { chmodSync(stagedFile, 0o600); } catch {}
    // Keep the existing file's owner: a rename would otherwise change it.
    try { const current = statSync(tokenFile); chownSync(stagedFile, current.uid, current.gid); } catch {}
    await updateEnvFileValues(repoRoot, entries);
    renameSync(stagedFile, tokenFile);
  } finally {
    rmSync(stagedFile, { force: true });
  }
  return tokenFile;
}

export function validateDiscordRoleIds(rawValue) {
  const trimmed = String(rawValue || "").trim();
  if (!trimmed) return { ok: true, roleIds: [] };
  const parts = trimmed.split(",").map((part) => part.trim()).filter(Boolean);
  const invalid = parts.filter((part) => !SNOWFLAKE_PATTERN.test(part));
  if (invalid.length) return { ok: false, error: `Invalid Discord role ID(s): ${invalid.join(", ")}. Expected 15-21 digit numeric IDs.` };
  return { ok: true, roleIds: parts };
}

export function readDiscordBotSettingsState(config) {
  const mapping = discordRoleMappingFromEnv();
  const token = readDiscordBotApiToken(config);
  return {
    enabled: discordAdapterEnabled(config),
    roleIds: {
      player: mapping.playerRoleIds,
      moderator: mapping.moderatorRoleIds,
      admin: mapping.adminRoleIds
    },
    tokenConfigured: Boolean(token)
  };
}

// enableDiscordBotAdapter: validates role IDs, generates a fresh token ("Enable"
// always overwrites, never conditionally reuses an abandoned manual attempt's
// file), and writes the secret file and every managed .env key through
// writeTokenAndEnv(). Returns the plaintext token so the route handler can hand
// it to the frontend exactly once, immediately after generation;
// readDiscordBotSettingsState() never returns it on later reads, since the
// token file's own content is the only persistent copy.
export function enableDiscordBotAdapter(config, roleIdsByTier = {}) {
  return withStateLock(() => enableAdapterNow(config, roleIdsByTier));
}

async function enableAdapterNow(config, roleIdsByTier) {
  const repoRoot = config.repoRoot;
  const token = randomBytes(32).toString("hex");

  const entries = [
    [MANAGED_ENV_KEYS.enabled, "true"],
    [MANAGED_ENV_KEYS.tokenFile, DEFAULT_TOKEN_FILE],
    // Clear any direct manual-setup token -- see MANAGED_ENV_KEYS.directToken's
    // own comment for why.
    [MANAGED_ENV_KEYS.directToken, ""],
    [MANAGED_ENV_KEYS.player, (roleIdsByTier.player || []).join(",")],
    [MANAGED_ENV_KEYS.moderator, (roleIdsByTier.moderator || []).join(",")],
    [MANAGED_ENV_KEYS.admin, (roleIdsByTier.admin || []).join(",")]
  ];
  const tokenFile = await writeTokenAndEnv(repoRoot, token, Object.fromEntries(entries));

  // Mirror the values every other part of this feature reads directly from
  // process.env into the RUNNING process too: writing .env on disk does not
  // change what an already-running Node process sees.
  //
  // `enabled`: without it discordAdapterEnabled() keeps evaluating false in
  // THIS process, so a second /enable POST would mint a second fresh token.
  //
  // The cleared direct token: without it readDiscordBotApiToken() (which also
  // reads process.env directly) keeps returning a stale direct value.
  //
  // The token FILE PATH: readDiscordBotApiToken() reads
  // process.env.DUNE_DISCORD_ADAPTER_TOKEN_FILE directly, so without it a fresh
  // install's first enable would report tokenConfigured:false until a restart,
  // even though the token file was just written. Mirror the resolved ABSOLUTE
  // path (the `tokenFile` this function just wrote to), not the relative
  // DEFAULT_TOKEN_FILE written to .env: readDiscordBotApiToken() does a bare
  // readFileSync() with no resolve() against repoRoot, so a relative value
  // would only work while the working directory happens to be repoRoot.
  //
  // The 3 role-ID keys: discordRoleMappingFromEnv() (adapter.js) also reads
  // process.env directly, so without them a GET of the settings state would
  // report the role IDs from before this call.
  process.env[MANAGED_ENV_KEYS.enabled] = "true";
  process.env[MANAGED_ENV_KEYS.directToken] = "";
  process.env[MANAGED_ENV_KEYS.tokenFile] = tokenFile;
  process.env[MANAGED_ENV_KEYS.player] = (roleIdsByTier.player || []).join(",");
  process.env[MANAGED_ENV_KEYS.moderator] = (roleIdsByTier.moderator || []).join(",");
  process.env[MANAGED_ENV_KEYS.admin] = (roleIdsByTier.admin || []).join(",");
  return { ok: true, tokenFile: DEFAULT_TOKEN_FILE, token };
}

// disableDiscordBotAdapter: the counterpart to enableDiscordBotAdapter()
// above, returning the feature to "never configured". Fully resets every
// MANAGED_ENV_KEYS value this feature owns, rather than a soft toggle that
// leaves the old token and role IDs sitting around, so an operator who
// disables and later re-enables goes through the wizard from a clean step 1,
// as on a fresh install.
export function disableDiscordBotAdapter(config) {
  return withStateLock(() => disableAdapterNow(config));
}

async function disableAdapterNow(config) {
  const repoRoot = config.repoRoot;
  const tokenFile = resolve(repoRoot, DEFAULT_TOKEN_FILE);
  // Best-effort: the token file may already be missing (never enabled, or a
  // manual DUNE_DISCORD_ADAPTER_TOKEN_FILE override pointing elsewhere) --
  // disabling must still succeed either way.
  try { unlinkSync(tokenFile); } catch {}

  await updateEnvFileValues(repoRoot, {
    [MANAGED_ENV_KEYS.enabled]: "false",
    [MANAGED_ENV_KEYS.directToken]: "",
    [MANAGED_ENV_KEYS.player]: "",
    [MANAGED_ENV_KEYS.moderator]: "",
    [MANAGED_ENV_KEYS.admin]: ""
  });

  // Mirror into the RUNNING process too -- see enableDiscordBotAdapter()'s
  // own comment above for why this is necessary even though the recreate
  // task (launched by the route handler after this returns) is what makes
  // the change durable across a fresh process.
  process.env[MANAGED_ENV_KEYS.enabled] = "false";
  process.env[MANAGED_ENV_KEYS.directToken] = "";
  process.env[MANAGED_ENV_KEYS.player] = "";
  process.env[MANAGED_ENV_KEYS.moderator] = "";
  process.env[MANAGED_ENV_KEYS.admin] = "";
  return { ok: true };
}

// updateDiscordBotRoleIds: writes ONLY the 3 role-ID env keys, via the
// same atomic updateEnvFileValues() call, and never touches the token file
// or the enabled flag. This is deliberately a separate function from
// enableDiscordBotAdapter() above, not a code path inside it -- an admin
// editing role IDs on an already-enabled adapter must never, as a side
// effect, mint a fresh token and silently break the live bot: the frontend's
// "Save Role IDs" button would otherwise rotate the token on every role-ID
// edit.
export function updateDiscordBotRoleIds(config, roleIdsByTier = {}) {
  return withStateLock(() => updateRoleIdsNow(config, roleIdsByTier));
}

async function updateRoleIdsNow(config, roleIdsByTier) {
  const entries = [
    [MANAGED_ENV_KEYS.player, (roleIdsByTier.player || []).join(",")],
    [MANAGED_ENV_KEYS.moderator, (roleIdsByTier.moderator || []).join(",")],
    [MANAGED_ENV_KEYS.admin, (roleIdsByTier.admin || []).join(",")]
  ];
  await updateEnvFileValues(config.repoRoot, Object.fromEntries(entries));
  // Mirror into the RUNNING process too, for the same reason
  // enableDiscordBotAdapter() does: discordRoleMappingFromEnv() reads
  // process.env directly, so without this a GET of the settings state would
  // report the role IDs from before this save. This is the function an admin
  // editing role IDs on an already-live adapter goes through.
  process.env[MANAGED_ENV_KEYS.player] = (roleIdsByTier.player || []).join(",");
  process.env[MANAGED_ENV_KEYS.moderator] = (roleIdsByTier.moderator || []).join(",");
  process.env[MANAGED_ENV_KEYS.admin] = (roleIdsByTier.admin || []).join(",");
  return { ok: true };
}

// regenerateDiscordBotToken: rewrites the token FILE's content (read fresh on
// every request by readDiscordBotApiToken(), so no restart is needed), and also
// clears any direct DUNE_DISCORD_ADAPTER_TOKEN value in .env (see
// MANAGED_ENV_KEYS.directToken's comment: otherwise an operator who set that
// var manually would be shown a fresh token that never becomes authoritative,
// because the untouched direct var still wins in readDiscordBotApiToken()'s
// precedence order).
//
// It also (re-)writes the token FILE PATH key (DUNE_DISCORD_ADAPTER_TOKEN_FILE)
// to DEFAULT_TOKEN_FILE, the path the fresh token was just written to. Without
// that, an operator whose .env has ONLY the legacy DUNE_BOT_API_TOKEN_FILE (a
// documented manual-setup path that predates this feature) would be shown a
// fresh token that readDiscordBotApiToken() (routes.js) never uses to
// authenticate: its precedence chain only reaches DUNE_BOT_API_TOKEN_FILE
// AFTER DUNE_DISCORD_ADAPTER_TOKEN_FILE, so the untouched legacy path would
// keep pointing at the old token. Writing the same value on every call is
// idempotent, and the in-process mirror below makes it authoritative in THIS
// process immediately.
//
// Returns the plaintext token for the same one-time-display reason as
// enableDiscordBotAdapter() above.
export function regenerateDiscordBotToken(config) {
  return withStateLock(() => regenerateTokenNow(config));
}

async function regenerateTokenNow(config) {
  const repoRoot = config.repoRoot;
  const token = randomBytes(32).toString("hex");
  const tokenFile = await writeTokenAndEnv(repoRoot, token, {
    [MANAGED_ENV_KEYS.directToken]: "",
    [MANAGED_ENV_KEYS.tokenFile]: DEFAULT_TOKEN_FILE
  });
  // Mirror into the RUNNING process too (see enableDiscordBotAdapter()'s
  // comment above). Nothing else refreshes process.env for these vars, so
  // without these lines an operator who set DUNE_DISCORD_ADAPTER_TOKEN
  // directly, or whose process.env still has a stale or legacy token file path
  // from container start, would have the newly shown token ignored by this
  // running process. Mirror the resolved ABSOLUTE path (the `tokenFile` just
  // written to), as enableDiscordBotAdapter() does.
  process.env[MANAGED_ENV_KEYS.directToken] = "";
  process.env[MANAGED_ENV_KEYS.tokenFile] = tokenFile;
  return { ok: true, token };
}

// Re-reads the saved settings into the running console, in the same queue as
// the writes above.
export function reloadDiscordBotSettings(config) {
  return withStateLock(() => {
    applySavedDiscordSettings(config.repoRoot);
    return { ok: true };
  });
}

// applyDiscordBotEnableRequest: the token-safe entry point for the /enable
// route. enableDiscordBotAdapter() always mints a fresh token, whether or not
// the adapter was already enabled. /enable is gated by updates:apply
// (owner-only in the shipped policy, though an operator could widen it), while
// token regeneration is scoped to the owner-only
// settings:discord-bot-regenerate-token action because rotation is disruptive
// and irreversible; a repeat POST to /enable (for example the frontend's
// "Save" on an already-enabled adapter) must not silently re-mint the live
// token.
//
// Once the adapter is enabled, the request goes through
// updateDiscordBotRoleIds() (the token-safe function) instead, so repeat calls
// to /enable behave like /role-ids: safe, idempotent, no token rotation. A
// first-time enable (from disabled) goes through enableDiscordBotAdapter() and
// mints a token. tokenMinted tells the route handler whether to include
// `token` in its response.
export function applyDiscordBotEnableRequest(config, roleIdsByTier = {}) {
  return withStateLock(() => applyEnableRequestNow(config, roleIdsByTier));
}

async function applyEnableRequestNow(config, roleIdsByTier) {
  if (discordAdapterEnabled(config)) {
    const result = await updateRoleIdsNow(config, roleIdsByTier);
    return { ok: result.ok, tokenMinted: false };
  }
  const result = await enableAdapterNow(config, roleIdsByTier);
  return { ok: result.ok, tokenMinted: true, token: result.token, tokenFile: result.tokenFile };
}

// discordAdminRoleIdsChanged: order-independent set comparison used by
// the /enable and /role-ids route handlers to decide whether a request
// is attempting to change which Discord roles map to the "admin"
// bot-command tier. Per policy.js, that tier grants nearly every
// non-self-scoped bot capability, so a request that changes it must not be
// open to an admin-tier console operator granting Discord-bot-admin
// capability to an arbitrary Discord role. A request that only touches
// player/moderator role IDs (this returns false) is not subject to that extra
// check.
export function discordAdminRoleIdsChanged(currentAdminRoleIds, requestedAdminRoleIds) {
  const current = new Set((currentAdminRoleIds || []).map(String));
  const requested = new Set((requestedAdminRoleIds || []).map(String));
  if (current.size !== requested.size) return true;
  for (const id of requested) {
    if (!current.has(id)) return true;
  }
  return false;
}
