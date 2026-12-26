import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// The .env keys the Settings -> Discord Bot routes write, and so reload.
//
// Compose copies .env into the container's environment only when the container
// is created. A restart, a crash or a reboot brings that copy back, however old
// it is. The console therefore reads these keys from .env itself when it starts,
// and .env wins over the container environment.

// Global Constraint: this is the server-side hardcoded set of .env keys the
// adapter settings are ever allowed to write. The env-key name is never derived
// from a request-body field name.
export const MANAGED_ENV_KEYS = Object.freeze({
  enabled: "DUNE_DISCORD_ADAPTER_ENABLED",
  tokenFile: "DUNE_DISCORD_ADAPTER_TOKEN_FILE",
  // directToken: readDiscordBotApiToken() (routes.js) checks this direct
  // value BEFORE the token file -- a real, documented manual-setup path.
  // enableDiscordBotAdapter()/regenerateDiscordBotToken() must clear it
  // whenever they mint a fresh file-based token, or an operator who set it
  // directly would be shown a
  // fresh, plausible-looking token that the live adapter never actually
  // authenticates against, because the untouched direct var keeps winning.
  directToken: "DUNE_DISCORD_ADAPTER_TOKEN",
  player: "DISCORD_PLAYER_ROLE_IDS",
  moderator: "DISCORD_MODERATOR_ROLE_IDS",
  admin: "DISCORD_ADMIN_ROLE_IDS",
  // The console's hosted/self-hosted `choice` toggle: the persisted,
  // server-readable source of truth the hosted-bot /register route gates
  // against.
  deploymentChoice: "DUNE_DISCORD_ADAPTER_DEPLOYMENT_CHOICE",
  // Which guild the hosted-bot /register route last successfully registered,
  // so the "Connected to hosted bot for {name}" status survives a page reload
  // (see persistHostedBotConnectedGuild).
  hostedBotConnectedGuildId: "DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_ID",
  hostedBotConnectedGuildName: "DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_NAME",
  // "true" from the moment the current token is sent to the hosted bot
  // service until it is replaced or deleted.
  hostedBotTokenShared: "DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED",
  // Which token that was, as a hash (hostedConnection.js).
  hostedBotTokenSharedHash: "DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED_FINGERPRINT",
  // "true" when the hosted setup itself turned the adapter on (a connection attempt
  // found it off). Only then may a failed or abandoned attempt switch it off again:
  // an adapter that an operator enabled before choosing the hosted bot stays theirs.
  hostedBotSetupEnabled: "DUNE_DISCORD_HOSTED_BOT_SETUP_ENABLED"
});

export const HOSTED_BOT_CLIENT_SECRET_KEY = "DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET";
const HOSTED_BOT_CLIENT_SECRET_NAME = "discord-hosted-bot-oauth-client-secret";

const RELOADED_KEYS = Object.freeze([
  ...Object.values(MANAGED_ENV_KEYS),
  "DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID",
  "DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI"
]);

// Reads .env the way Compose does for the forms found here: optional "export",
// quoted values, trailing comments, and the last line for a key wins.
// `interpolated` marks a value Compose would expand ($NAME), which only Compose
// can resolve.
export function readEnvFileSettings(repoRoot) {
  let text;
  try {
    text = readFileSync(resolve(repoRoot, ".env"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return new Map();
    throw error;
  }
  const settings = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (match) settings.set(match[1], parseEnvValue(match[2]));
  }
  return settings;
}

function parseEnvValue(raw) {
  const text = raw.trim();
  const single = /^'([^']*)'/.exec(text);
  if (single) return { value: single[1], interpolated: false };
  const double = /^"((?:[^"\\]|\\.)*)"/.exec(text);
  let value;
  if (double) {
    try { value = JSON.parse(double[0]); } catch { value = double[1]; }
  } else {
    value = raw.replace(/\s+#.*$/, "").trim();
  }
  return { value, interpolated: value.includes("$") };
}

// Once a secret has been moved into the encrypted store, a plaintext file is no
// longer a source for it (runtime/scripts/lib/secrets.sh applies the same rule).
// A migration artifact that cannot be inspected (for example EACCES) counts as
// present, because treating it as absent could write a plaintext copy next to an
// encrypted one. That case is logged, so the reason is not silent, but only once
// per process for each path and error code, because this runs on every settings
// read and would otherwise repeat the same line.
const warnedUninspectable = new Set();

function hasMigrationArtifacts(repoRoot, name) {
  return [`runtime/secrets/${name}.enc`, `runtime/generated/.secrets-migrated/${name}.done`].some((path) => {
    const fullPath = resolve(repoRoot, path);
    try {
      lstatSync(fullPath);
      return true;
    } catch (error) {
      if (error.code === "ENOENT") return false;
      const warnKey = `${fullPath}\0${error.code || error.message}`;
      if (warnedUninspectable.has(warnKey)) return true;
      warnedUninspectable.add(warnKey);
      console.warn(`[config] Could not check whether ${name} has moved to the encrypted store (${error.code || error.message}); treating it as moved.`);
      return true;
    }
  });
}

// True once the hosted bot client secret lives in the encrypted store. From then
// on the plaintext file is ignored, so writing a new value to it would be lost.
export function hostedBotClientSecretMigrated(repoRoot) {
  return hasMigrationArtifacts(repoRoot, HOSTED_BOT_CLIENT_SECRET_NAME);
}

function readSavedClientSecret(repoRoot) {
  if (hasMigrationArtifacts(repoRoot, HOSTED_BOT_CLIENT_SECRET_NAME)) return "";
  try {
    return readFileSync(resolve(repoRoot, "runtime/secrets", `${HOSTED_BOT_CLIENT_SECRET_NAME}.txt`), "utf8").trim();
  } catch (error) {
    // A missing file just means no secret was saved; anything else is worth saying.
    if (error.code !== "ENOENT") {
      console.warn(`[config] The saved hosted bot client secret file could not be read (${error.code || error.message}); no client secret is loaded from it.`);
    }
    return "";
  }
}

// Copies the saved Discord Bot settings into `env`. Keys .env does not define
// keep their current value. The hosted bot client secret comes from .env when it
// is set there, otherwise from the file Settings writes. Returns the names (never
// the values) of keys whose saved value differed from the one in `env`, and of
// keys left alone because only Compose can expand them.
export function applySavedDiscordSettings(repoRoot, env = process.env) {
  let settings;
  try {
    settings = readEnvFileSettings(repoRoot);
    unreadable = false;
  } catch (error) {
    unreadable = true;
    throw error;
  }
  const differing = [];
  const unexpanded = [];
  const apply = (key, value, current = env[key]) => {
    if (current !== undefined && current !== value) differing.push(key);
    env[key] = value;
  };

  for (const key of RELOADED_KEYS) {
    const saved = settings.get(key);
    if (!saved) continue;
    if (saved.interpolated) {
      unexpanded.push(key);
    } else if (key === MANAGED_ENV_KEYS.tokenFile && saved.value) {
      // The token reader opens this path as written, so make it absolute.
      const current = env[key] ? resolve(repoRoot, env[key]) : env[key];
      apply(key, resolve(repoRoot, saved.value), current);
    } else {
      apply(key, saved.value);
    }
  }

  const inline = settings.get(HOSTED_BOT_CLIENT_SECRET_KEY);
  if (inline?.interpolated) {
    unexpanded.push(HOSTED_BOT_CLIENT_SECRET_KEY);
  } else {
    const secret = inline?.value || readSavedClientSecret(repoRoot);
    if (secret) apply(HOSTED_BOT_CLIENT_SECRET_KEY, secret);
  }

  return { differing, unexpanded };
}

// True while .env exists but could not be read. The container environment then used can
// be older than the hosted connection, so the adapter answers nobody (guildBinding.js).
let unreadable = false;
export const savedDiscordSettingsUnreadable = () => unreadable;

// applySavedDiscordSettings() with its outcome written to the log.
export function loadSavedDiscordSettings(repoRoot, env = process.env) {
  try {
    const { differing, unexpanded } = applySavedDiscordSettings(repoRoot, env);
    if (differing.length) {
      console.warn(`[config] The saved Discord Bot settings differ from the container environment; using the saved values for: ${differing.join(", ")}.`);
    }
    if (unexpanded.length) {
      console.warn(`[config] These .env values use $ expansion, so the container environment is used for: ${unexpanded.join(", ")}.`);
    }
  } catch (error) {
    console.warn(`[config] WARNING: .env could not be read (${error.code || error.message}); the Discord Bot settings come from the container environment, and the Discord adapter refuses every request until .env can be read and either the console is restarted or Read Settings Again is selected in Settings, Discord Bot.`);
  }
}
