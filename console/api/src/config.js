import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, statSync, chownSync } from "node:fs";
import { parseRoleIdList, requiredMfaTiers, roleTierConflicts } from "./integrations/discord/roleTiers.js";
import { loadSavedDiscordSettings, readEnvFileSettings } from "./integrations/discord/managedEnv.js";
import { parseConsolesBaseUrl } from "./integrations/discord/hostedControlClient.js";
import { dirname, resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { clampInt } from "./jsonStore.js";
import { readQaChannel } from "./services/qaUpdates.js";

export const APP_NAME = "Dune Docker Console";

// Single source of truth for every host-facing port this console cares
// about. Stock (Instance 1) values are the fallback defaults only --
// multi-server / single-public-IP deployments override these via .env.
// These values MUST stay in sync with runtime/scripts/lib/ports.sh's
// resolve_*_port() functions -- that file is the shell-side equivalent
// used by non-Node scripts, and the two must never drift (found 6
// places across the codebase that hardcoded these stock values directly
// instead of reading them from a shared source, breaking any deployment
// running non-default configured ports).
//
// Requirement 20 Layer 3 (integration) audit finding, CRITICAL,
// independently reproduced before this fix: this comment previously
// claimed the shell-side resolve_client_port_base()/resolve_igw_port_base()
// (runtime-env.sh) fall back to .env's CLIENT_PORT_BASE/IGW_PORT_BASE
// before the profile file exists -- that was never true. Reading
// runtime-env.sh's usersettings_engine_value() directly: its real
// fallback chain is gameplay-profile.ini -> runtime/generated/
// usersettings.json's legacy "engine" config -> the stock literal.
// .env is NEVER consulted anywhere in that chain. Directly reproduced
// the divergence this caused: with CLIENT_PORT_BASE=7001 set in .env
// and no profile file yet, the old Node-side code here returned 7001
// while the real shell/Python resolver returned stock 7777, so the Web
// UI could show a port the game server's own startup scripts (which
// all resolve through runtime-env.sh, not through this file) would
// never actually bind to. Fixed by matching the real shell/Python
// fallback chain exactly instead of the previously-assumed (and
// incorrect) one: profile file -> usersettings.json's legacy engine
// config -> stock. .env's CLIENT_PORT_BASE/IGW_PORT_BASE are no longer
// read for these two specific fields (they remain read for every other
// field in this function, which genuinely are env-var-only with no
// other source of truth -- confirmed those fields have no equivalent
// in ENGINE_FIELDS/usersettings.json).
// Reads a secret from an env value when set, else from a 0600 file (empty when neither).
function readInlineOrFile(inline, file) {
  if (inline) return String(inline).trim();
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

export function resolvePorts(env = process.env, repoRoot = process.cwd()) {
  const enginePorts = readEnginePortsFromProfile(repoRoot);
  const legacyEnginePorts = enginePorts.port === null || enginePorts.igwPort === null
    ? readEnginePortsFromLegacyUsersettings(repoRoot)
    : { port: null, igwPort: null };
  // Route profile-parsed values through portValue() too (not just the
  // legacy/stock fallback branch) -- a corrupted/malformed
  // gameplay-profile.ini could otherwise produce an out-of-range value
  // (e.g. Port=0 or a 10-digit garbage number) that bypasses range
  // validation entirely and flows through to the frontend and the
  // public-hosting reminder text unvalidated.
  const rawClientBase = enginePorts.port !== null
    ? portValue(enginePorts.port, 7777)
    : (legacyEnginePorts.port !== null ? portValue(legacyEnginePorts.port, 7777) : 7777);
  const rawIgwBase = enginePorts.igwPort !== null
    ? portValue(enginePorts.igwPort, 7888)
    : (legacyEnginePorts.igwPort !== null ? portValue(legacyEnginePorts.igwPort, 7888) : 7888);
  // Upstream review finding: portValue() only range-checks the base
  // port itself (1-65535), but every Player/Game and IGW base is
  // actually the start of a 34-slot range (see spawn-server.sh's
  // game_end=$((CLIENT_PORT_BASE + 33))/igw_end=$((IGW_PORT_BASE + 33)),
  // covering the maximum 34 world partitions this project supports) --
  // a base in the valid 1-65535 range can still overflow past 65535
  // once the +33 offset for the highest partition (or the console's
  // own +1 "secondary" port, used for the stock 2-partition default) is
  // applied. A base that would overflow is exactly as unusable as one
  // that's already out of range, so it falls back to stock the same
  // way portValue() already does for a directly out-of-range value.
  const clientBase = rawClientBase + 33 <= 65535 ? rawClientBase : 7777;
  const igwBase = rawIgwBase + 33 <= 65535 ? rawIgwBase : 7888;
  return {
    postgres: portValue(env.POSTGRES_PORT || env.DUNE_DB_PORT || env.PGPORT, 15432),
    rmqAdmin: portValue(env.RMQ_ADMIN_PORT, 32573),
    rmqGame: portValue(env.RMQ_GAME_PORT, 31982),
    rmqGameHttp: portValue(env.RMQ_GAME_HTTP_PORT, 31983),
    rmqGameLocalHttp: portValue(env.RMQ_GAME_LOCAL_HTTP_PORT, 15672),
    textRouter: portValue(env.TEXT_ROUTER_PORT, 5059),
    director: portValue(env.DIRECTOR_PORT, 11717),
    metricsPrometheus: portValue(env.METRICS_PROMETHEUS_PORT, 9090),
    clientBase,
    clientBaseSecondary: clientBase + 1,
    igwBase,
    igwBaseSecondary: igwBase + 1
  };
}

// Reads Port/IGWPort directly from the [Engine:URL] section of
// runtime/generated/gameplay-profile.ini -- a cheap, synchronous read
// (no shelling out to usersettings.py, which resolvePorts() cannot
// afford given it's called from hot paths like server.js's error
// handler). Returns { port: null, igwPort: null } if the file doesn't
// exist yet (fresh install, before the first `dune init`/materialize)
// or doesn't have an [Engine:URL] section -- callers fall back to
// readEnginePortsFromLegacyUsersettings() / stock values in that case,
// exactly matching runtime-env.sh's own
// resolve_client_port_base()/resolve_igw_port_base() fallback behavior
// (see usersettings_engine_value() in runtime-env.sh, which calls
// `usersettings.py engine-values` first, then falls back to reading
// runtime/generated/usersettings.json's legacy "engine" config
// directly -- .env is never consulted anywhere in that real chain).
function readEnginePortsFromProfile(repoRoot) {
  const profilePath = resolve(repoRoot, "runtime/generated/gameplay-profile.ini");
  if (!existsSync(profilePath)) return { port: null, igwPort: null };
  let text;
  try {
    text = readFileSync(profilePath, "utf8");
  } catch {
    return { port: null, igwPort: null };
  }
  // Normalize CRLF -> LF before parsing. The section-boundary regex
  // below relies on `$` (multiline) matching end-of-line -- `$` matches
  // before `\n` but not before a `\r` that precedes it, so an
  // unnormalized CRLF file causes the lookahead to treat the position
  // right before the trailing `\r` as the section boundary, silently
  // truncating the section one line early and dropping whichever key
  // (Port or IGWPort) comes last. usersettings.py always writes LF-only
  // on this project's Linux hosts, so this is a defensive normalization
  // for hand-edited/out-of-band files, not the common path.
  const normalized = text.replace(/\r\n/g, "\n");
  const sectionMatch = normalized.match(/^\[Engine:URL\]\s*$([\s\S]*?)(?=^\[|\s*$(?!\n))/m);
  // Upstream review finding: if [Engine:URL] is absent entirely (a
  // stripped-down or hand-edited profile file), this previously fell
  // back to scanning the WHOLE file for a Port=/IGWPort= match -- which
  // could silently pick up an unrelated key from a different section
  // (e.g. [Engine:ConsoleVariables]'s own Port= override, which means
  // something entirely different) and report it as the real game port.
  // The real Python tool (usersettings.py's profile_get_key()) only
  // ever looks inside the named section; if the section doesn't exist,
  // it returns nothing for that key, not a value from elsewhere in the
  // file. Match that exactly: no section match -> no port match, fall
  // through to the legacy usersettings.json / stock fallback chain.
  if (!sectionMatch) return { port: null, igwPort: null };
  const sectionText = sectionMatch[1];
  // Layer 3 audit regression: if a section has a duplicate key (Port=
  // appearing twice, which usersettings.py's own
  // _advanced_editor_duplicate_key_warnings() explicitly anticipates and
  // warns about as a real, reachable state, not a theoretical one), the
  // LAST occurrence wins -- matching usersettings.py's profile_get_key()/
  // profile_get_raw_key(), which both iterate reversed(block["lines"])
  // for exactly this reason (standard INI semantics: a later assignment
  // overrides an earlier one in the same section). Directly verified via
  // both implementations against the same duplicate-key fixture -- a
  // previous first-match approach here disagreed with the real Python
  // tool the game server itself uses to materialize this file, which
  // would have shown operators a different port than the one the engine
  // actually bound to. matchAll() + at(-1) implements "last match" for a
  // global multiline regex.
  const portMatches = [...sectionText.matchAll(/^\s*Port\s*=\s*(\d+)\s*$/gm)];
  const igwMatches = [...sectionText.matchAll(/^\s*IGWPort\s*=\s*(\d+)\s*$/gm)];
  return {
    port: portMatches.length ? Number(portMatches.at(-1)[1]) : null,
    igwPort: igwMatches.length ? Number(igwMatches.at(-1)[1]) : null
  };
}

// Reads Port/IGWPort from runtime/generated/usersettings.json's legacy
// "engine" config -- the SECOND step of the real fallback chain used by
// runtime-env.sh's usersettings_engine_value() (see that function and
// usersettings.py's load_config()/ENGINE_FIELDS for the authoritative
// implementation this mirrors). This is genuinely a legacy path: once
// `dune init`/materialize has run at least once, gameplay-profile.ini
// exists and this function is never reached for these two fields. It
// matters only in the narrow fresh-install window before the first
// materialize call, which is exactly the window a Requirement 20 Layer
// 3 audit found this file's Node-side resolver handling differently
// (and incorrectly, relative to the real shell/Python resolver) by
// falling back to .env instead. usersettings.json's schema is
// {"engine": {"port": "...", "igw_port": "..."}, ...} -- see
// usersettings.py's load_config().
function readEnginePortsFromLegacyUsersettings(repoRoot) {
  const path = resolve(repoRoot, "runtime/generated/usersettings.json");
  if (!existsSync(path)) return { port: null, igwPort: null };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { port: null, igwPort: null };
  }
  const engine = parsed && typeof parsed === "object" ? parsed.engine : null;
  if (!engine || typeof engine !== "object") return { port: null, igwPort: null };
  const rawPort = engine.port;
  const rawIgwPort = engine.igw_port;
  return {
    port: rawPort !== undefined && rawPort !== null && String(rawPort).trim() !== "" ? Number(rawPort) : null,
    igwPort: rawIgwPort !== undefined && rawIgwPort !== null && String(rawIgwPort).trim() !== "" ? Number(rawIgwPort) : null
  };
}

// Minutes -> ms. Unset = 60 minutes. "0" disables the cap. Anything else invalid
// falls back to the default; a positive value below 5 is raised to 5 so a typo cannot
// lock every Discord user out of a console they just signed in to.
function sessionMaxAgeMs(value) {
  if (value === undefined || value === null || String(value).trim() === "") return 60 * 60 * 1000;
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes < 0) {
    console.warn(`DISCORD_SESSION_MAX_AGE_MINUTES=${JSON.stringify(String(value).slice(0, 40))} was ignored (it must be a number of minutes, 0 or more); using the default of 60 minutes.`);
    return 60 * 60 * 1000;
  }
  return minutes === 0 ? 0 : Math.max(5, minutes) * 60 * 1000;
}

// Seconds. Unset = 30. Live re-validation cannot be turned off: "0", a negative number
// or anything that is not a number keeps the default, because with it off a demoted or removed
// user would keep their tier for the whole session cap. Positive values are raised to at least 5
// so a typo cannot hammer Discord's API for every signed-in user.
function sessionRevalidateMs(value) {
  const defaultMs = 30 * 1000;
  if (value === undefined || value === null || String(value).trim() === "") return defaultMs;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    console.warn(`DISCORD_SESSION_REVALIDATE_SECONDS=${JSON.stringify(String(value).slice(0, 40))} was ignored (it must be a positive number of seconds); using the default of ${defaultMs / 1000} seconds. Live re-checking of Discord sessions cannot be turned off.`);
    return defaultMs;
  }
  return Math.max(5, seconds) * 1000;
}

function portValue(value, fallback) {
  const parsed = Number(value || fallback);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : fallback;
}

// The value itself is not logged: a mistyped address can hold a password.
function consolesBaseUrl(value) {
  if (!String(value || "").trim()) return "";
  const baseUrl = parseConsolesBaseUrl(value);
  if (!baseUrl) console.warn("MENTAT_LINK_CONSOLES_BASE_URL was ignored: it must be an https:// address that ends in /api/consoles. Signed control requests to the hosted bot service are off.");
  return baseUrl || "";
}

export function loadConfig() {
  const repoRoot = resolve(process.env.DUNE_DOCKER_DIR || process.env.RUNTIME_DIR || process.cwd());
  const generatedDir = resolve(repoRoot, "runtime/generated");
  const secretsDir = resolve(repoRoot, "runtime/secrets");
  const secureCookieEnv = process.env.ADMIN_SECURE_COOKIES;
  mkdirSync(generatedDir, { recursive: true });
  mkdirSync(secretsDir, { recursive: true });
  repairRootOwnedHostState(repoRoot);
  // Before anything below reads process.env: the container environment can be
  // older than what Settings -> Discord Bot has saved since.
  loadSavedDiscordSettings(repoRoot);

  const adminPasswordFile = resolve(secretsDir, "admin-web-password.txt");
  const adminPasswordEnvManaged = Boolean(process.env.ADMIN_PASSWORD);
  // Same "env managed = read-only from Settings" contract as
  // adminPasswordEnvManaged above: readInlineOrFile() below gives
  // DISCORD_OAUTH_CLIENT_SECRET precedence over
  // runtime/secrets/discord-oauth-client-secret.txt, so Settings' rotate/forget
  // routes touching only the file would report success while the inline value
  // stayed authoritative after a restart, and Forget would leave it fully live.
  // Both routes refuse outright when this is true, matching
  // adminPasswordEnvManaged's own precedent exactly rather than inventing a
  // second convention.
  const discordOAuthClientSecretEnvManaged = Boolean(process.env.DISCORD_OAUTH_CLIENT_SECRET);
  // DISCORD_BOT_HANDOFF_SECRET has no Settings-UI rotate/forget route to guard
  // the way the two flags above do -- it is read-only,
  // `readInlineOrFile()`-sourced config -- so this flag exists purely to drive
  // the boot-time warning below (env-var secrets are visible via
  // `ps`/`/proc/<pid>/environ`; `_FILE`/runtime/secrets/ is preferred).
  const discordBotHandoffSecretEnvManaged = Boolean(process.env.DISCORD_BOT_HANDOFF_SECRET);
  // NOT an EnvManaged flag, deliberately -- reverted after a same-day self
  // review found it was actively wrong for this specific secret, unlike its
  // two siblings above. runtime/scripts/lib/console-secrets-env.sh's
  // export_discord_hosted_bot_oauth_client_secret() re-exports THIS SECRET'S
  // OWN FILE (the one POST /api/settings/discord-bot/oauth-secret writes) as
  // this exact env var on every console restart/recreate -- the documented,
  // sole intended path for this secret, unlike DISCORD_OAUTH_CLIENT_SECRET
  // which genuinely supports direct .env configuration as a first-class
  // alternative to the UI. An EnvManaged flag here can't tell "operator set a
  // real env var" apart from "the shell auto-exported the file I'm trying to
  // rotate right now" -- it would self-lock the Settings UI's rotate route
  // permanently 400 after the very first successful UI-driven configuration,
  // which is worse than the silent-no-op bug it was meant to fix (that bug
  // requires an operator to bypass the UI and set the env var directly, a
  // much rarer path for a secret this deployment model doesn't otherwise
  // support setting that way).
  const oauthHomeGuildId = /^\d{17,19}$/.test(process.env.DISCORD_HOME_GUILD_ID || "") ? process.env.DISCORD_HOME_GUILD_ID : "";
  // "Disable Discord sign-in" writes .env, but a container that is only
  // restarted (not recreated) keeps the environment it was created with. Either
  // source saying "1" keeps sign-in disabled.
  const discordOAuthDisabled = process.env.DISCORD_OAUTH_DISABLED === "1"
    || envFileDisablesDiscordOAuth(repoRoot);
  // Console-native role -> tier mapping (see rfc-console-auth.md). Each key is
  // a comma-separated list of Discord role IDs; malformed entries are dropped,
  // never fatal. "player" maps to the console's player tier (the companion bot's
  // form calls the same field "Player Role").
  // No "owner" key: Owner is the Discord server's owner, derived at sign-in.
  const discordConsoleRoleTiers = {
    admin: parseRoleIdList(process.env.DISCORD_CONSOLE_ADMIN_ROLE_IDS),
    moderator: parseRoleIdList(process.env.DISCORD_CONSOLE_MODERATOR_ROLE_IDS),
    player: parseRoleIdList(process.env.DISCORD_CONSOLE_PLAYER_ROLE_IDS),
  };
  // The updater changes the marker before it restarts the Console. Keep the
  // badge for the running build until the new Console process starts.
  let qaPreviewSha = "";
  try {
    qaPreviewSha = readQaChannel(repoRoot).shortSha;
  } catch (error) {
    console.warn("Could not read the installed QA channel.", error?.code || "");
  }
  return {
    appName: APP_NAME,
    version: readConsoleVersion(repoRoot),
    qaPreviewSha,
    repoRoot,
    duneScript: resolve(repoRoot, "runtime/scripts/dune"),
    host: resolveAdminBindHost(process.env.ADMIN_BIND_HOST),
    port: Number(process.env.ADMIN_BIND_PORT || 8088),
    // A getter, not a plain value: config is loaded once at process
    // startup and lives for the life of the process (see server.js's
    // top-level `const config = loadConfig()`), but clientBase/igwBase
    // are backed by runtime/generated/gameplay-profile.ini, which the
    // Maps UI can rewrite at any time without restarting the console
    // (see userSettingsRawWriteRoute in server.js). A plain value here
    // would silently re-introduce the exact staleness bug resolvePorts()
    // was written to fix -- correct once at boot, stale forever after
    // the first Maps UI port change. Re-resolving on every read keeps
    // every consumer (publicConfig() -> /api/auth/state, preflight.js)
    // live-accurate without requiring a console restart. resolvePorts()
    // is a cheap sync file read (see readEnginePortsFromProfile()), safe
    // to call on every request.
    get ports() {
      return resolvePorts(process.env, repoRoot);
    },
    authDisabled: process.env.ADMIN_AUTH_DISABLED === "1",
    secureCookies: secureCookieEnv === undefined ? process.env.NODE_ENV === "production" : secureCookieEnv === "1",
    allowHostBootstrap: process.env.ALLOW_HOST_BOOTSTRAP === "true",
    mockMode: process.env.ADMIN_MOCK_MODE === "1",
    sessionSecret: getOrCreateSecret(resolve(secretsDir, "admin-web-session-secret.txt"), 48),
    adminPassword: process.env.ADMIN_PASSWORD || getOrCreateSecret(adminPasswordFile, 18),
    adminPasswordFile,
    // Tier 3 password + mandatory TOTP (RFC docs/rfc-console-auth.md §2.3/§4).
    // Off by default (Requirement 0): with the flag unset, password login is
    // byte-identical to today (single factor), and the Settings UI doesn't
    // even offer the feature. When set, TOTP is available but opt-in --
    // enrollment is owner-initiated via POST /api/auth/2fa/enable (Settings ->
    // Two-Factor Authentication), never forced on login (issue #665).
    consoleTotpEnabled: process.env.CONSOLE_TOTP_ENABLED === "1",
    // Real-client-IP rate-limit key. Empty by
    // default -- every operator who never sets this sees byte-identical
    // behavior (the raw socket address). Only exact IPs, not CIDRs: an
    // operator's reverse proxy/tunnel daemon has one fixed address (loopback,
    // or a docker network gateway/service IP), and getting IP-range matching
    // wrong is itself a security bug, so this deliberately does not attempt it.
    trustedProxyIps: String(process.env.CONSOLE_TRUSTED_PROXY_IPS || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    secondFactorFile: resolve(generatedDir, "console-second-factor.json"),
    // #690: the STATIC fallback only. The real, live issuer (SERVER_TITLE
    // when an operator has set one) is computed per-request in the
    // /api/auth/2fa/setup route handler (server.js) via
    // readSetupConfigValues(), which reads .env directly -- baking it in
    // here via process.env silently never worked, since
    // docker-compose.web.yml's environment: passthrough doesn't (and
    // shouldn't) carry every operator-set game-server value.
    totpIssuer: APP_NAME,
    discordSessionRevalidateMs: sessionRevalidateMs(process.env.DISCORD_SESSION_REVALIDATE_SECONDS),
    // Absolute cap on a Discord-derived session (roles re-resolved at the next sign-in). 0 = off.
    discordSessionMaxAgeMs: sessionMaxAgeMs(process.env.DISCORD_SESSION_MAX_AGE_MINUTES),
    enrollmentSessionTtlMs: 10 * 60 * 1000, // §4: short-lived, non-renewable enrollment session
    adminPasswordEnvManaged,
    discordOAuthClientSecretEnvManaged,
    discordBotHandoffSecretEnvManaged,
    // ---- Discord OAuth sign-in (Tier 1, see rfc-console-auth.md) ----
    // "App configured" = the console can start an OAuth round-trip (setup mode
    // uses this); "configured" additionally has a home guild, i.e. sign-in can
    // actually decide a tier. Checked by the actual trimmed secret VALUE, not
    // existsSync -- an empty or whitespace-only secret file (a botched write,
    // a stray `touch`) used to still read as "configured" here while every
    // real token exchange with Discord sent client_secret="" and silently
    // failed.
    //
    // discordOAuthDisabled: an operator's own explicit soft-disable
    // (Settings -> Discord OAuth -> Disable), distinct from "never configured."
    // Gates BOTH booleans below -- gating discordOAuthConfigured alone would leave
    // discordOAuthAppConfigured (and therefore the OAuth callback route and
    // the setup-mode start route, which gate on THAT flag, not the other one)
    // still reachable after "disable," which is not what "disabled" should
    // mean at the API layer. All Discord OAuth config VALUES are deliberately
    // preserved on disk when this is set (soft-disable, not a wipe -- see the
    // disable route below); only reachability is gated here.
    discordOAuthDisabled,
    discordOAuthAppConfigured: Boolean(
      !discordOAuthDisabled &&
      process.env.DISCORD_OAUTH_CLIENT_ID &&
      readInlineOrFile(process.env.DISCORD_OAUTH_CLIENT_SECRET, resolve(secretsDir, "discord-oauth-client-secret.txt")) &&
      process.env.DISCORD_OAUTH_REDIRECT_URI
    ),
    discordOAuthConfigured: Boolean(
      !discordOAuthDisabled &&
      process.env.DISCORD_OAUTH_CLIENT_ID &&
      readInlineOrFile(process.env.DISCORD_OAUTH_CLIENT_SECRET, resolve(secretsDir, "discord-oauth-client-secret.txt")) &&
      process.env.DISCORD_OAUTH_REDIRECT_URI &&
      oauthHomeGuildId
    ),
    discordOAuthClientId: process.env.DISCORD_OAUTH_CLIENT_ID || "",
    discordOAuthClientSecret: readInlineOrFile(process.env.DISCORD_OAUTH_CLIENT_SECRET, resolve(secretsDir, "discord-oauth-client-secret.txt")),
    discordOAuthRedirectUri: process.env.DISCORD_OAUTH_REDIRECT_URI || "",
    // "Connect to hosted bot" does not reuse
    // discordOAuthClientId/discordOAuthClientSecret above (the
    // console-sign-in app). Console sign-in and the hosted-bot connection
    // are unrelated capabilities and must each work without the other
    // configured at all. These are a fully independent Discord Application's
    // credentials -- an operator can configure hosted-bot-connect without
    // ever touching console sign-in, and vice versa. Same
    // readInlineOrFile()/secrets-file convention as the sign-in secret
    // above, just its own file so the two secrets are never conflated.
    discordHostedBotOAuthClientId: process.env.DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID || "",
    discordHostedBotOAuthClientSecret: readInlineOrFile(process.env.DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET, resolve(secretsDir, "discord-hosted-bot-oauth-client-secret.txt")),
    discordHostedBotOAuthRedirectUri: process.env.DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI || "",
    // The hosted bot service's endpoints. An operator who uses a hosted bot
    // service sets these five values (the register URL, the auto-invite start
    // URL, the confirmation-status URL, the Discord redirect URI and the
    // Discord Application ID); there is no built-in default, so a console
    // that leaves them empty refuses the hosted-bot routes cleanly (see
    // hostedServiceConfigured() in integrations/discord/autoInvite.js).
    // Tests point them at a local fake listener.
    // Console-registration endpoint (the direct registration call).
    mentatBackendRegisterUrl: process.env.MENTAT_BACKEND_REGISTER_URL || "",
    // The auto-invite flow's start endpoint. It is a separate value from the
    // register URL above because this flow calls the service's proxy, which
    // attaches its own hop-auth header, so the console never needs to hold the
    // proxy's shared secret.
    mentatLinkAutoInviteStartUrl: process.env.MENTAT_LINK_AUTO_INVITE_START_URL || "",
    // The completion-signal poll target (same proxy and same reasoning as the
    // start endpoint above).
    mentatLinkConfirmationStatusUrl: process.env.MENTAT_LINK_CONFIRMATION_STATUS_URL || "",
    // Optional, and not one of the five values above: where signed control
    // requests go (integrations/discord/hostedControlClient.js). Empty turns
    // them off, and registrations are then sent without a control key.
    mentatLinkConsolesBaseUrl: consolesBaseUrl(process.env.MENTAT_LINK_CONSOLES_BASE_URL),
    // The redirect_uri embedded in the Discord authorize URL this flow builds
    // (the hosted service's own callback route).
    autoInviteDiscordRedirectUri: process.env.AUTO_INVITE_DISCORD_REDIRECT_URI || "",
    // The Discord Application ID the one-click consent screen
    // (autoInvite.js's buildAutoInviteAuthorizeUrl()) authorizes against: the
    // application of the hosted bot the operator chose to use.
    autoInviteDiscordClientId: process.env.AUTO_INVITE_DISCORD_CLIENT_ID || "",
    discordOAuthApiBaseUrl: process.env.DISCORD_OAUTH_BASE_URL || "https://discord.com/api/v10",
    discordOAuthAllowOwnerBootstrap: process.env.DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP === "1",
    discordOAuthOwnerAllowlist: String(process.env.DISCORD_OAUTH_OWNER_ALLOWLIST || "").split(",").map((item) => item.trim()).filter((item) => /^\d{17,19}$/.test(item)),
    discordHomeGuildId: oauthHomeGuildId,
    discordConsoleRoleTiers,
    // Separation of duties (see rfc-console-auth.md): non-empty means the
    // mapping is unsound and Discord sign-in is refused until it is fixed.
    discordConsoleRoleTierConflicts: roleTierConflicts(discordConsoleRoleTiers),
    // Tiers that require the Discord ACCOUNT to have 2FA enabled.
    // Unset or empty -> owner and admin, once a home guild is configured or the
    // console's authenticator is enabled. "none" turns the gate off; password
    // sign-in is not affected either way.
    discordOAuthRequireMfaTiers: requiredMfaTiers(process.env.DISCORD_OAUTH_REQUIRE_MFA_TIERS, {
      homeGuildId: oauthHomeGuildId,
      totpEnabled: process.env.CONSOLE_TOTP_ENABLED === "1"
    }),
    // Optional signed handoff to a companion bot. When configured it is
    // the authoritative tier source and the role mapping above is not used.
    discordBotHandoffSecret: readInlineOrFile(process.env.DISCORD_BOT_HANDOFF_SECRET, resolve(secretsDir, "discord-bot-handoff-secret.txt")),
    discordBotHandoffUrl: (process.env.DISCORD_BOT_HANDOFF_URL || "").replace(/\/+$/, ""),
    generatedDir,
    secretsDir,
    sessionStoreFile: resolve(generatedDir, "sessions.json"),
    // Security generation: moves on every start and on a security change, ending every session issued before it.
    securityGenerationFile: resolve(generatedDir, "console-security-generation.json"),
    apiKeysFile: resolve(secretsDir, "api-keys.json"),
    auditLog: resolve(generatedDir, "web-admin-audit.jsonl"),
    restartHistoryFile: resolve(generatedDir, "restart-history.jsonl"),
    spicefieldOverridesFile: resolve(generatedDir, "spicefield-overrides.json"),
    // Committed data, not runtime state: Large-spice coordinates are a
    // permanent lookup keyed by Coriolis seed (0-11) -- the same seed
    // number produces the same pool on every Deep Desert server, so this
    // ships in the repo and grows over time as more seeds get recorded.
    spiceLocationsFile: resolve(repoRoot, "console/api/data/large-spice-locations.json"),
    // Runtime companion to the committed archive above -- the console
    // fills this in itself as it observes fields going active, growing
    // "Static Spice Spawns" beyond what the committed archive alone has.
    learnedSpiceLocationsFile: resolve(generatedDir, "learned-spice-locations.json"),
    landsraadMilestonePresetFile: resolve(generatedDir, "landsraad-milestones.json"),
    taskRetention: Number(process.env.ADMIN_TASK_RETENTION || 200),
    maxJsonBytes: Number(process.env.ADMIN_MAX_JSON_BYTES || 2 * 1024 * 1024),
    // Clamped, not a bare Number(): this is the only cap on a streamed upload
    // that writes straight to disk, and a non-numeric value makes Number()
    // return NaN, which turns every `received > maxUploadBytes` comparison
    // false and removes the limit entirely. The `|| NaN` keeps an empty value
    // meaning "unset", as the previous `|| default` did -- without it an empty
    // ADMIN_MAX_UPLOAD_BYTES= reads as 0 and clamps to the 1MiB floor.
    maxUploadBytes: clampInt(process.env.ADMIN_MAX_UPLOAD_BYTES || NaN, 1024 * 1024 * 1024, 1024 * 1024, 64 * 1024 * 1024 * 1024),
    // How long a successful restore preview authorizes an apply. Clamped for
    // the same reason as maxUploadBytes -- a NaN here would compare false in
    // the expiry check and turn a short-lived receipt into a permanent one.
    // The floor keeps it long enough to answer the identity and audit-log
    // prompts the preview raises; the ceiling keeps it from becoming a
    // standing authorization to overwrite the host.
    restorePreviewTtlMs: clampInt(process.env.ADMIN_RESTORE_PREVIEW_TTL_MS || NaN, 15 * 60 * 1000, 60 * 1000, 2 * 60 * 60 * 1000),
    commandTimeoutMs: Number(process.env.ADMIN_COMMAND_TIMEOUT_MS || 120000),
    updateCheckCacheMs: Number(process.env.ADMIN_UPDATE_CHECK_CACHE_MS || 30 * 60 * 1000),
    updateCheckCacheFile: resolve(generatedDir, "game-update-check.json"),
    // How long a status/readiness snapshot counts as fresh; 0 disables the cache.
    statusCacheMs: clampInt(process.env.ADMIN_STATUS_CACHE_MS, 5000, 0, 120000),
    staticDir: process.env.ADMIN_STATIC_DIR || resolve(repoRoot, "console/web/dist"),
    allowedIps: parseAllowedIps(process.env.ADMIN_ALLOWED_IPS)
  };
}

export function parseAllowedIps(value) {
  if (!value) return [];
  return String(value)
    .split(",")
    .map((ip) => ip.trim())
    .filter((ip) => ip.length > 0)
    .map((ip) => ip.replace(/^::ffff:/, ""));
}

function repairRootOwnedHostState(repoRoot) {
  if (typeof process.getuid !== "function" || process.getuid() !== 0) return;

  let owner;
  try {
    owner = statSync(repoRoot);
  } catch {
    return;
  }
  if (!owner.uid || owner.uid === 0) return;

  const envPath = resolve(repoRoot, ".env");
  if (existsSync(envPath)) {
    updateEnvFileValue(envPath, "DUNE_HOST_UID", String(owner.uid));
    updateEnvFileValue(envPath, "DUNE_HOST_GID", String(owner.gid));
  }

  // This list is hand-maintained and covers the paths a root-run console must
  // hand back to the host user. It is deliberately NOT shared with any other
  // enumeration of these trees: it must include the addon download/staging
  // caches (which a backup would skip) and needs only two of the secrets. Note
  // runtime/backups/system/ is included: backup_system creates and chmods it,
  // but a root-run console creating it first would leave it root-owned.
  for (const path of [
    repoRoot,
    envPath,
    resolve(repoRoot, "runtime/generated"),
    resolve(repoRoot, "runtime/generated/battlegroup.env"),
    resolve(repoRoot, "runtime/generated/db-backup.env"),
    resolve(repoRoot, "runtime/generated/director-character-transfer.ini"),
    resolve(repoRoot, "runtime/generated/director-deepdesert-dual.ini"),
    resolve(repoRoot, "runtime/generated/ip-change-restart.env"),
    resolve(repoRoot, "runtime/generated/landsraad-milestones.json"),
    resolve(repoRoot, "runtime/generated/map-runtime-modes.json"),
    resolve(repoRoot, "runtime/generated/memory-balancer.json"),
    resolve(repoRoot, "runtime/generated/message-of-the-day.json"),
    resolve(repoRoot, "runtime/generated/message-of-the-day-state.json"),
    resolve(repoRoot, "runtime/generated/player-login-messages.json"),
    resolve(repoRoot, "runtime/generated/player-announcements.json"),
    resolve(repoRoot, "runtime/generated/player-announcements-state.json"),
    resolve(repoRoot, "runtime/generated/scheduled-map-messages.json"),
    resolve(repoRoot, "runtime/generated/player-bans.json"),
    resolve(repoRoot, "runtime/generated/public-directory-status.json"),
    resolve(repoRoot, "runtime/generated/restart-queue.json"),
    resolve(repoRoot, "runtime/generated/restart-queue-state.json"),
    resolve(repoRoot, "runtime/generated/restart-schedule.env"),
    resolve(repoRoot, "runtime/generated/shutdown-protection.env"),
    resolve(repoRoot, "runtime/generated/sessions.json"),
    resolve(repoRoot, "runtime/generated/sietch-config.json"),
    resolve(repoRoot, "runtime/generated/spicefield-overrides.json"),
    resolve(repoRoot, "runtime/generated/learned-spice-locations.json"),
    resolve(repoRoot, "runtime/generated/update-auto.env"),
    resolve(repoRoot, "runtime/generated/usersettings.json"),
    resolve(repoRoot, "runtime/generated/auto-refill-bases.json"),
    resolve(repoRoot, "runtime/generated/auto-refill-water-bases.json"),
    resolve(repoRoot, "runtime/generated/auto-refill-settings.json"),
    resolve(repoRoot, "runtime/generated/pending-generator-refills.json"),
    resolve(repoRoot, "runtime/generated/gameplay-profile.ini"),
    resolve(repoRoot, "runtime/generated/care-package.json"),
    resolve(repoRoot, "runtime/generated/care-package-grants.jsonl"),
    resolve(repoRoot, "runtime/generated/care-package-pending-returns.json"),
    resolve(repoRoot, "runtime/addons"),
    resolve(repoRoot, "runtime/addons/downloads"),
    resolve(repoRoot, "runtime/addons/grant-receipts"),
    resolve(repoRoot, "runtime/addons/installed"),
    resolve(repoRoot, "runtime/addons/staging"),
    resolve(repoRoot, "runtime/addons/state.json"),
    resolve(repoRoot, "runtime/secrets/funcom-token.txt"),
    resolve(repoRoot, "runtime/secrets/public-directory.json"),
    resolve(repoRoot, "runtime/backups"),
    resolve(repoRoot, "runtime/backups/system")
  ]) {
    try {
      if (existsSync(path)) chownSync(path, owner.uid, owner.gid);
    } catch {
      // Best effort. The console should still start even if a mounted path
      // cannot be chowned by the current runtime.
    }
  }
}

function updateEnvFileValue(path, key, value) {
  const current = existsSync(path) ? readFileSync(path, "utf8").split(/\r?\n/) : [];
  let found = false;
  const line = `${key}=${value}`;
  const next = current.map((entry) => {
    if (envLineKey(entry) !== key) return entry;
    found = true;
    return line;
  });
  if (!found) next.push(line);
  writeFileSync(path, `${next.filter((entry, index) => entry !== "" || index < next.length - 1).join("\n")}\n`, { mode: 0o644 });
  try { chmodSync(path, 0o644); } catch {}
}

// The value .env gives `key` (the last line wins, quotes removed), or "".
// Read the way Compose and the Discord Bot settings read .env, so an "export"
// prefix, quotes and a trailing comment do not hide the disable.
function envFileDisablesDiscordOAuth(repoRoot) {
  try {
    return readEnvFileSettings(repoRoot).get("DISCORD_OAUTH_DISABLED")?.value === "1";
  } catch {
    return false;
  }
}

function envLineKey(line) {
  const text = String(line || "").trimStart();
  if (!text || text.startsWith("#")) return "";
  const index = text.indexOf("=");
  return index > 0 ? text.slice(0, index).trim() : "";
}

function readConsoleVersion(repoRoot) {
  try {
    return readFileSync(resolve(repoRoot, "VERSION"), "utf8").trim() || "dev";
  } catch {
    return "dev";
  }
}

export function readConsoleBuildId(staticDir, fallback = "dev") {
  try {
    // Vite's index references every entry asset by its content-hashed
    // filename, so its digest changes whenever the browser-facing build
    // changes. Reading it live also detects an in-place rebuild without
    // requiring VERSION to be bumped or the API process to restart.
    const index = readFileSync(resolve(staticDir, "index.html"));
    return createHash("sha256").update(index).digest("hex").slice(0, 16);
  } catch {
    return fallback;
  }
}

export function resolveAdminBindHost(value) {
  const raw = String(value || "0.0.0.0").trim();
  if (raw && raw !== "auto") return raw;
  return detectPrivateIpv4() || "127.0.0.1";
}

function detectPrivateIpv4() {
  let interfaces = {};
  try {
    interfaces = networkInterfaces();
  } catch {
    return "";
  }
  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses || []) {
      if (address.family !== "IPv4" || address.internal || !isPrivateIpv4(address.address)) continue;
      return address.address;
    }
  }
  return "";
}

function isPrivateIpv4(value) {
  const parts = String(value || "").split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  if (parts[0] === 10) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return false;
}

function getOrCreateSecret(path, bytes) {
  if (existsSync(path)) {
    return readFileSync(path, "utf8").trim();
  }
  mkdirSync(dirname(path), { recursive: true });
  const value = randomBytes(bytes).toString("base64url");
  writeFileSync(path, `${value}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Best effort on non-POSIX development hosts.
  }
  return value;
}

// What the sign-in state, the setup state and the settings return to a session of
// a given tier (#1802). The install directory and the bound host are for the Owner
// (and the Owner's own two-factor setup session) only; the port numbers go to the
// staff tiers whose Server Control pages draw them, and not to a player. A tier
// that is missing or not one of these is the lowest one: nothing here defaults to
// the Owner.
const CONFIG_TIERS = new Set(["owner", "enroll", "admin", "moderator", "player"]);

export function publicConfigForTier(config, tier) {
  const full = publicConfig(config);
  const level = CONFIG_TIERS.has(tier) ? tier : "player";
  if (level === "owner" || level === "enroll") return full;
  const { repoRoot, host, ...withoutHostDetails } = full;
  if (level === "admin" || level === "moderator") return withoutHostDetails;
  const { port, ports, ...forPlayer } = withoutHostDetails;
  return forPlayer;
}

// The same for a session object. An API key carries the owner tier so the policy
// engine accepts it, but it is scoped automation and not the Owner: it gets the
// staff view. No session at all is the lowest tier.
export function publicConfigForSession(config, session) {
  if (!session) return publicConfigForTier(config, "player");
  if (session.apiKeyId) return publicConfigForTier(config, "admin");
  return publicConfigForTier(config, session.tier);
}

export function publicConfig(config) {
  return {
    appName: config.appName,
    version: config.version,
    qaPreviewSha: config.qaPreviewSha,
    buildId: readConsoleBuildId(config.staticDir, config.version),
    repoRoot: config.repoRoot,
    host: config.host,
    port: config.port,
    ports: config.ports,
    authDisabled: config.authDisabled,
    adminPasswordEnvManaged: config.adminPasswordEnvManaged,
    discordOAuthClientSecretEnvManaged: config.discordOAuthClientSecretEnvManaged,
    secureCookies: config.secureCookies,
    allowHostBootstrap: config.allowHostBootstrap,
    mockMode: config.mockMode,
    consoleAccessReviewRequired: Boolean(config.consoleAccessReviewRequired),
    consoleTotpEnabled: config.consoleTotpEnabled,
    discordOAuthConfigured: config.discordOAuthConfigured,
    discordOAuthAppConfigured: config.discordOAuthAppConfigured,
    // Lets the client tell "soft-disabled, previously fully
    // configured" apart from "never configured" -- without this the wizard's
    // own step derivation (identical for both, since it only reads the two
    // booleans above) would jump a re-opened, soft-disabled wizard straight
    // into re-choosing a guild and re-mapping roles that are already correctly
    // saved and untouched on disk.
    discordOAuthDisabled: config.discordOAuthDisabled
  };
}
