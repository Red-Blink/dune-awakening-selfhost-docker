// Console IAM — Action catalog with 1:1 route-to-action mapping.
//
// Every console route that requires authorization maps to exactly one
// action in this catalog. Routes that are always public (health, auth
// state, login/logout, Discord OAuth) do NOT appear here — they are
// handled before the authorization gate in server.js.
//
// The catalog is the single source of truth for what permissions exist.
// The IAM policy engine and the UI editor both read from this catalog
// to know what actions can be granted or denied.
//
// Naming convention: namespace:action-name (e.g. "players:kick",
// "bases:refill-generators", "server:restart")
//
// ---- WHEN ADDING A NEW ROUTE IN server.js (hard requirement) ----
//
// 1. If the route requires authorization: add it to ROUTE_ACTIONS below
//    in the same commit. Follow the existing "METHOD /path": "ns:action"
//    format exactly — one line, alphabetically grouped by namespace.
//
// 2. If the route is always public (no IAM action needed): add the EXACT
//    path to the PUBLIC_EXACT array in test/rbacParity.test.js. The
//    parity test statically extracts every route from server.js and
//    asserts 100% coverage — a missing entry is a hard test failure.
//
// 3. Verify: `node --test test/rbacParity.test.js` must pass before push.
//    This gate enforces the requirement mechanically.

// ---- Namespaces ----

export const NAMESPACES = {
  COMMUNITY:   "community",
  SETUP:       "setup",
  SERVER:      "server",
  LOGS:        "logs",
  CHAT:        "chat",
  BACKUPS:     "backups",
  DATABASE:    "database",
  UPDATES:     "updates",
  SETTINGS:    "settings",
  PLAYERS:     "players",
  GUILDS:      "guilds",
  BASES:       "bases",
  MAPS:        "maps",
  SIETCHES:    "sietches",
  DEEPDESERT:  "deepdesert",
  ADMIN:       "admin",
  LANDSRAAD:   "landsraad",
  ADDONS:      "addons",
  CAREPACKAGE: "carepackage",
  STORAGE:     "storage",
  BLUEPRINTS:  "blueprints",
  VEHICLES:    "vehicles",
  EXCHANGE:    "exchange",
  REALTIME:    "realtime",
};

// ---- Actions: route → action mapping ----
//
// Format: { "METHOD /path": "namespace:action" }
// Routes with parameterized segments (e.g. /players/:id/...) use the
// literal path pattern from server.js; the policy engine matches
// against the normalized path.

export const ROUTE_ACTIONS = {
  "GET /api/chat/history":                     "chat:read",
  "POST /api/chat/settings":                   "chat:configure",
  "DELETE /api/chat/history":                  "chat:configure",
  // --- Setup ---
  "GET /api/setup/state":                      "setup:read",
  "GET /api/setup/tasks":                      "setup:read",
  "POST /api/setup/preflight":                 "setup:write",
  "POST /api/setup/write-config":              "setup:write",
  // Owner-only (settings:*, which the admin tier is explicitly denied): these
  // routes rewrite the console's own authentication trust anchor. Gating them
  // on setup:write let an admin-tier Discord session escalate to owner.
  "POST /api/setup/write-oauth-config":        "settings:write",
  "POST /api/setup/save-oauth-secret":         "settings:write",
  "GET /api/setup/discord-identity":           "settings:read",
  "POST /api/setup/discord-finalize":          "settings:write",
  "POST /api/setup/discord-restart":           "settings:write",
  "POST /api/setup/save-token":                "server:write-credentials",
  "POST /api/setup/init":                      "setup:write",
  "GET /api/public-directory/status":          "setup:read",
  "GET /api/setup/community-stats":            "setup:read",

  // --- Server ---
  "GET /api/server/status":                    "server:read",
  "GET /api/server/performance":               "server:read",
  "GET /api/server/restart-history":           "server:read",
  "DELETE /api/server/restart-history":        "admin:restart-history:clear",
  "GET /api/server/readiness":                 "server:read",
  "GET /api/server/ports":                     "server:read",
  "GET /api/server/local-ips":                 "server:write-credentials",
  "GET /api/server/private-network":           "server:write-credentials",
  "POST /api/server/private-network":          "server:write-credentials",
  "GET /api/server/services":                  "server:read",
  "GET /api/server/doctor":                    "server:read",
  "GET /api/server/storage/cleanup-schedule":  "server:read",
  "GET /api/server/funcom-token/check":        "server:read",
  "GET /api/server/restart-schedule":          "server:read",
  "GET /api/server/ip-change-restart":         "server:read",
  "GET /api/server/shutdown-protection":       "server:read",
  "GET /api/server/restart-queue":             "server:read",
  "POST /api/server/start":                    "server:start",
  "POST /api/server/stop":                     "server:stop",
  "POST /api/server/restart":                  "server:restart",
  "POST /api/server/restart-service":          "server:restart-service",
  "POST /api/server/restart-queue/cancel":     "server:restart",
  "POST /api/server/restart-queue/restart-now":"server:restart",
  "POST /api/server/network-bind/fix":         "server:network-fix",
  "POST /api/server/storage/cleanup-images":   "server:storage-cleanup",
  "POST /api/server/storage/cleanup-build-cache":"server:storage-cleanup",
  // Saves the weekly cleanup schedule, so server:storage-cleanup is more than a one-off cleanup.
  "POST /api/server/storage/cleanup-schedule": "server:storage-cleanup",
  "POST /api/server/funcom-token":             "server:write-credentials",
  "POST /api/server/title":                    "server:write-config",
  "POST /api/server/config":                   "server:write-config",
  "POST /api/server/restart-schedule":         "server:write-config",
  "POST /api/server/ip-change-restart":        "server:write-credentials",
  "POST /api/server/ip-change-restart/check":  "server:write-credentials",
  "POST /api/server/shutdown-protection":      "server:write-config",
  "POST /api/server/shutdown-protection/remove":"server:write-config",
  "POST /api/server/restart-queue":            "server:write-config",

  // --- Logs ---
  "GET /api/logs/services":                    "logs:read",

  // --- Backups ---
  "GET /api/backups":                          "backups:read",
  "GET /api/backups/auto":                     "backups:read",
  "POST /api/backups/create":                  "backups:create",
  "POST /api/backups/restore":                 "backups:restore",
  "POST /api/backups/auto":                    "backups:write-config",
  "POST /api/backups/delete-all":              "backups:delete",
  "POST /api/backups/delete-selected":         "backups:delete",
  "POST /api/backups/import-external":         "backups:import",
  // Its own action, not backups:import: that one takes a database dump, this
  // one takes .env, every secret and the Funcom token, to be applied by a later
  // restore. An operator should be able to grant one without the other.
  "POST /api/backups/system/import":           "backups:import-system",
  // Server Transfer Import reads another server's database (host, port and
  // credentials chosen in the request) and writes characters and bases here.
  // Owner-only (denied to admin in policy.js), never covered by a key level.
  "GET /api/backups/transfer/defaults":        "backups:read",
  "POST /api/backups/transfer/analyze":        "backups:import-transfer",
  "POST /api/backups/transfer/apply":          "backups:import-transfer",
  "GET /api/backups/system":                   "backups:read",
  // Runs pg_dump and writes an encrypted archive holding .env and every file in
  // runtime/secrets. Write-shaped, so a key scoped `backups: read` cannot reach it.
  "POST /api/backups/system/create":           "backups:create-system",
  "POST /api/backups/system/delete-selected":  "backups:delete-system",
  "POST /api/backups/system/delete-all":       "backups:delete-system",
  "GET /api/backups/system/auto":              "backups:read",
  "POST /api/backups/system/auto":             "backups:write-config",
  // Sets the key every scheduled archive is encrypted with. Write-only, but
  // still a credential: owner-only (denied to admin in policy.js) and never
  // covered by a `backups: write` API key level.
  "PUT /api/backups/system/passphrase":        "backups:set-system-passphrase",
  "DELETE /api/backups/system/passphrase":     "backups:set-system-passphrase",

  // --- Database ---
  "GET /api/database/status":                  "database:read",
  "GET /api/database/schemas":                 "database:read",
  "GET /api/database/routines":                "database:read",
  "GET /api/database/tables":                  "database:read",
  "GET /api/database/search":                  "database:read",
  "POST /api/database/query":                  "database:query",
  "POST /api/database/export":                 "database:export",
  "POST /api/database/password":               "database:write-config",

  // --- Updates ---
  "GET /api/updates/auto-game":                "updates:read",
  "POST /api/updates/check-game":              "updates:check",
  "POST /api/updates/apply-game":              "updates:apply",
  "POST /api/updates/fix-steamcmd":            "updates:fix",
  "POST /api/updates/install-assets":          "updates:install-assets",
  "POST /api/console/reload":                  "server:console-reload",
  // Its own action, deliberately NOT updates:check. updates:check is in
  // EXTRA_READ_ACTIONS so a monitoring key can ask "is a game update
  // available" -- that route is absorbed by updateCheckCache. This one runs
  // selfUpdateCheck, which has no cache, so every call spawns a real
  // subprocess. Classifying it as a write keeps it out of reach of a
  // read-scoped key (and `updates` is write-denied to keys entirely).
  "POST /api/updates/check-stack":             "updates:self-check",
  "POST /api/updates/apply-stack":             "updates:apply",
  "GET /api/updates/qa/status":                "updates:read",
  "POST /api/updates/qa/login":                "updates:apply",
  "POST /api/updates/qa/logout":               "updates:apply",
  "GET /api/updates/qa/build":                 "updates:read",
  "POST /api/updates/qa/apply":                "updates:apply",
  "POST /api/updates/qa/reinstall-release":    "updates:apply",
  "GET /api/updates/stack-progress":            "updates:read",
  "POST /api/updates/auto-game":               "updates:write-config",
  "POST /api/updates/repair-runtime":          "updates:repair",

  // --- Settings ---
  "GET /api/settings":                         "settings:read",
  "POST /api/settings":                        "settings:write",
  "POST /api/settings/admin-password":         "settings:change-password",
  "POST /api/auth/2fa/recovery-codes/regenerate": "settings:regenerate-recovery-codes",
  "POST /api/auth/2fa/enable":                    "settings:enable-totp",
  "POST /api/auth/2fa/disable":                   "settings:disable-totp",
  "POST /api/settings/discord-oauth/disable":     "settings:disable-discord-oauth",
  "POST /api/settings/discord-oauth/enable":      "settings:enable-discord-oauth",
  "POST /api/settings/discord-oauth/forget":      "settings:forget-discord-oauth",
  "POST /api/settings/web-port":               "settings:change-port",
  "GET /api/settings/console-https":            "settings:read",
  "POST /api/settings/console-https":           "settings:write",
  "GET /api/settings/iam/policies":            "settings:read",
  "PUT /api/settings/iam/policy":              "settings:write",
  "POST /api/settings/iam/policy/test":        "settings:read",
  "GET /api/settings/api-keys":                "settings:read",
  "GET /api/settings/api-keys/catalog":        "settings:read",
  "POST /api/settings/api-keys":               "settings:write",
  // Realtime Data (services/realtime.js): live sandworms, NPCs, vehicles and
  // storms from the optional MapViewer3D position agent. Read-only, its own
  // namespace so an API key gets it only when "Realtime Data" is granted;
  // player positions additionally need players:read.
  "GET /api/realtime/healthz":                 "realtime:read",
  "GET /api/realtime/objects":                 "realtime:read",
  "GET /api/realtime/stream":                  "realtime:read",
  // Realtime Data agent (services/realtimeAgent.js): shows the optional position agent and
  // sets it up or removes it. It runs as root with ptrace rights, so this is Settings: owner
  // only, never reachable with an API key or an addon.
  "GET /api/settings/realtime-agent":          "settings:read",
  "POST /api/settings/realtime-agent":         "settings:write",
  // Encrypted API access (services/encryptedApi.js): the optional HTTPS front door. Shows its state and
  // key fingerprint and turns it on or off. Settings, so never reachable with an API key.
  "GET /api/settings/encrypted-api":           "settings:read",
  "POST /api/settings/encrypted-api":          "settings:write",
  "POST /api/settings/console-access/confirm": "settings:write",
  "POST /api/settings/public-directory":       "settings:write",
  "POST /api/settings/public-directory/claim": "settings:write",
  "POST /api/settings/server-startup":          "settings:write",
  // Outgoing webhooks (services/webhookNotifier.js). Stored URLs are secrets
  // and never returned; test sends one sample message to a saved webhook.
  "GET /api/settings/webhooks":                "settings:read",
  "POST /api/settings/webhooks":               "settings:write",
  "POST /api/settings/webhooks/test":          "settings:write",
  "GET /api/settings/experimental-tanks":      "settings:read",
  "POST /api/settings/experimental-tanks":     "settings:write",
  // --- Discord Bot Adapter Settings ---
  // The state this route returns includes the role IDs mapped to each tier, the
  // token status and the hosted bot connection details, so it is read by the
  // owner only: its own action under settings:*, which every tier below owner
  // is denied and no API key can reach. The routes below that change this
  // feature's state are owner-only for the same reason.
  "GET /api/settings/discord-bot":              "settings:discord-bot-read",
  // The wizard's early choice-persist: no restart, so the same action as
  // enable/role-ids (owner-only, see the GET route's comment above).
  "POST /api/settings/discord-bot/choice":      "updates:apply",
  "POST /api/settings/discord-bot/enable":      "updates:apply",
  "POST /api/settings/discord-bot/role-ids":    "updates:apply",
  "POST /api/settings/discord-bot/regenerate-token": "settings:discord-bot-regenerate-token",
  // The explicit apply step split out of /enable and /role-ids: the same
  // action as both, since it applies the settings change they save.
  "POST /api/settings/discord-bot/restart":     "updates:apply",
  // Destructive and hard to reverse (invalidates the live token, wipes role-ID
  // mappings including admin-tier ones): owner-only, like
  // settings:discord-bot-regenerate-token above, through its own action name
  // (it falls under the settings:* Deny for admin in policy.js, so no new
  // policy entry is needed).
  "POST /api/settings/discord-bot/disable":     "settings:discord-bot-disable",
  // The hosted-bot connection's own, independent Discord Application config;
  // see server.js's comment on these 2 routes for why it is separate from
  // Settings -> Discord OAuth. These two routes replace the hosted-bot
  // Discord Application's Client ID/Secret/Redirect URI, a credential
  // replacement like regenerate-token, disable and /register, so each has its
  // own owner-only settings:* action. Under updates:apply an admin could
  // substitute their own Discord Application and an attacker-controlled
  // redirectUri, then harvest the owner's Discord identity and access token
  // the next time the owner completed the hijacked OAuth consent flow.
  "POST /api/settings/discord-bot/oauth-config": "settings:discord-bot-oauth-config",
  "POST /api/settings/discord-bot/oauth-secret": "settings:discord-bot-oauth-secret",

  // --- Hosted Bot Registration ---
  // Only the owner can complete the downstream /register call this OAuth
  // round trip exists for. Letting a non-owner admin start it would only let
  // them hold a live Discord access token in the pending-registration store,
  // so it is owner-only, like /register itself.
  "GET /api/integrations/discord/hosted-bot/oauth/start":    "settings:discord-bot-hosted-oauth",
  "GET /api/integrations/discord/hosted-bot/oauth/callback": "settings:discord-bot-hosted-oauth",
  // register has its own owner-only action: this route forwards a live
  // external OAuth credential and the local adapter secret across an
  // organizational trust boundary, at least as sensitive as
  // settings:discord-bot-regenerate-token (also owner-only via the settings:*
  // Deny wildcard).
  "POST /api/integrations/discord/hosted-bot/register":      "settings:discord-bot-hosted-register",

  // The fully-automated auto-invite flow has the same owner-only trust tier as
  // the hosted-bot routes above: it mints and uses the same adapter token and
  // forwards it across the same organizational trust boundary. It reuses
  // settings:discord-bot-hosted-oauth, since these are steps of the same "start
  // a Discord round trip for the hosted bot connection" capability.
  "POST /api/integrations/discord/hosted-bot/auto-invite/start":    "settings:discord-bot-hosted-oauth",
  "GET /api/integrations/discord/hosted-bot/auto-invite/complete":  "settings:discord-bot-hosted-oauth",
  // The completion-signal poll: the same trust tier as the two routes above,
  // since it reads the status of this same in-flight connection.
  "GET /api/integrations/discord/hosted-bot/auto-invite/confirmation-status": "settings:discord-bot-hosted-oauth",
  // Ends an attempt the page saw end without an answer (a closed popup, a wait
  // that ran out): the same trust tier, since it replaces the same token.
  "POST /api/integrations/discord/hosted-bot/auto-invite/abandon": "settings:discord-bot-hosted-oauth",
  // What the hosted bot service holds for this console's server. It changes
  // nothing and adds to what GET /api/settings/discord-bot shows, so it has the
  // same owner-only action.
  "GET /api/integrations/discord/hosted-bot/registration": "settings:discord-bot-read",
  // Sends the saved role IDs to the hosted bot service again: the second half of
  // role-ids above, so it has the same action.
  "POST /api/integrations/discord/hosted-bot/roles/sync": "updates:apply",
  // Both finish what disable started, so they have its owner-only action.
  "POST /api/integrations/discord/hosted-bot/unregister/retry":  "settings:discord-bot-disable",
  "POST /api/integrations/discord/hosted-bot/unregister/forget": "settings:discord-bot-disable",
  "POST /api/i18n/translate":                  "settings:write",
  "POST /api/i18n/key":                        "settings:write",
  "DELETE /api/i18n/key":                      "settings:write",
  "POST /api/i18n/settings":                   "settings:write",
  "POST /api/i18n/sync-all":                   "settings:write",
  "POST /api/i18n/suggestions":                "community:suggest-translation",

  // --- Players (read) ---
  "GET /api/players":                          "players:read",
  "GET /api/players/list-settings":            "players:read",
  "GET /api/players/combat":                   "players:read",
  "GET /api/players/online":                   "players:read",
  "GET /api/players/search":                   "players:read",
  "GET /api/players/deleted-characters":       "players:read",
  "GET /api/dungeons/runs":                    "players:read",
  "GET /api/dungeons/leaderboard":             "players:read",
  "POST /api/players/list-settings":           "players:configure-list",

  // --- Vehicles ---
  "GET /api/vehicles":                         "vehicles:read",
  "GET /api/vehicles/permission-candidates":   "vehicles:read",
  "GET /api/vehicles/pending-deletes":         "vehicles:read",

  // --- Exchange (Market Board) — read-only board + console-local filter config ---
  "GET /api/exchange/items":                   "exchange:read",
  "GET /api/exchange/board":                   "exchange:read",
  "GET /api/exchange/listings":                "exchange:read",
  "GET /api/exchange/stats":                   "exchange:read",
  "GET /api/exchange/transactions":            "exchange:read",
  "GET /api/exchange/transactions/overview":   "exchange:read",
  "GET /api/exchange/config":                  "exchange:read",
  "POST /api/exchange/config":                 "exchange:write-config",

  // --- Exchange Market Bot — console-managed NPC seeding / buyback (game-DB writes) ---
  "GET /api/exchange/market":                  "exchange:market",
  "GET /api/exchange/market/exchanges":        "exchange:market",
  "GET /api/exchange/market/buyback/log":      "exchange:market",
  "POST /api/exchange/market/buyback/probe":   "exchange:market",
  "POST /api/exchange/market/buyback/log":     "exchange:market-write",
  "POST /api/exchange/market/buyback/log/clear": "exchange:market-write",
  "POST /api/exchange/market/buyback/schedule": "exchange:market-write",
  "POST /api/exchange/market/seed/schedule":   "exchange:market-write",
  "POST /api/exchange/market/buyback/run":     "exchange:market-write",
  "POST /api/exchange/market/seed/run":        "exchange:market-write",
  "POST /api/exchange/market/seed/clear":      "exchange:market-write",
  "POST /api/exchange/market/settings":        "exchange:market-write",
  "GET /api/exchange/market/plans/csv":        "exchange:market",
  "POST /api/exchange/market/plans/csv":       "exchange:market-write",
  "POST /api/exchange/market/plans/active":    "exchange:market-write",
  "POST /api/exchange/market/plans/name":      "exchange:market-write",
  "POST /api/exchange/market/plans/save-as":   "exchange:market-write",
  "GET /api/exchange/market/items":            "exchange:market",
  "GET /api/exchange/market/items/catalog":    "exchange:market",
  "POST /api/exchange/market/items":           "exchange:market-write",

  // --- Players (mutations) ---
  "POST /api/players/kick-all-online":         "players:kick-all",

  // --- Guilds (read) ---
  "GET /api/guilds":                           "guilds:read",

  // --- Bases (read) ---
  "GET /api/bases":                            "bases:read",
  "GET /api/bases/pending-refills":            "bases:read",
  "GET /api/bases/auto-refill":                "bases:read",
  "GET /api/bases/auto-refill/settings":       "bases:read",
  "GET /api/bases/pending-water-refills":      "bases:read",
  "GET /api/bases/auto-refill-water":          "bases:read",
  "GET /api/bases/permission-candidates":      "bases:read",
  "GET /api/bases/pending-deletes":            "bases:read",
  "GET /api/bases/pending-child-access":       "bases:read",

  // --- Bases (console-owned settings) ---
  // POST /api/bases/auto-refill/settings — thresholds and scan intervals for
  // both scanners. Its own action for the same consent reason as
  // bases:delete-item below: every other action in the bases:mutate bucket is
  // scoped to one base, whereas this retunes every enrolled base at once, so a
  // bases:mutate grant cannot be read as consent to it. Named for the
  // per-feature settings convention (exchange:write-config, maps:write-config);
  // The shipped owner policy reaches it; lower tiers require an explicit grant.
  //
  // This entry is also what keeps the route off the "POST /api/bases/" →
  // bases:mutate prefix rule, where it would resolve silently rather than
  // failing closed.
  "POST /api/bases/auto-refill/settings":      "bases:write-config",
  // Base backups (the game's "pick up base" tool). Listing and exporting are
  // reads, matching GET /api/bases/{id}/export. Import creates a whole base
  // (actors, pieces, storage items) for a player, so it is its own action:
  // no bases:read or bases:mutate grant should be read as consent to it.
  // The shipped owner policy reaches it; lower tiers require an explicit grant.
  "GET /api/base-backups":                     "bases:read",
  "POST /api/base-backups/import":             "bases:import-backup",

  // --- Storage (read) ---
  "GET /api/storage":                          "storage:read",

  // --- Blueprints ---
  "GET /api/blueprints":                       "blueprints:read",
  "GET /api/blueprints/community":             "blueprints:read",
  // POST-shaped but read-only in effect: blueprintBulkExportRoute only calls
  // exportBlueprint() per id and zips the results, and GET
  // /api/blueprints/{id}/export already resolves to blueprints:read. It is
  // still NOT folded into blueprints:read, deliberately -- one call can pull
  // 500 blueprints, so an operator who granted read-only access to the
  // blueprint list did not thereby agree to bulk extraction. Its own action
  // lets them grant that separately, and nobody's existing read grant widens.
  "POST /api/blueprints/export":               "blueprints:export",
  "POST /api/blueprints/import":               "blueprints:import",

  // --- Admin Tools ---
  "GET /api/admin/items/catalog":              "admin:items:read",
  "GET /api/admin/items/refining":             "admin:items:read",
  "GET /api/admin/items/search":               "admin:items:read",
  "GET /api/admin/items":                      "admin:items:read",
  "GET /api/admin/vehicles/structured":        "admin:vehicles:read",
  "GET /api/admin/vehicles":                   "admin:vehicles:read",
  "GET /api/admin/skill-modules":              "admin:skills:read",
  "GET /api/admin/history":                    "admin:history:read",
  "GET /api/admin/character-transfer-settings": "admin:transfer-settings:read",
  "GET /api/admin/message-of-the-day":         "admin:motd:read",
  "GET /api/admin/player-login-messages":     "admin:player-login-messages:read",
  "GET /api/admin/player-announcements":       "admin:announcements:read",
  "GET /api/server-activity":                   "admin:activity:read",
  "POST /api/server-activity/alerts":            "admin:activity:configure",
  // The map-chat schedules are stored, so admin:map-chat covers saving them as well as sending.
  "GET /api/admin/map-chat-schedules":         "admin:map-chat",
  "POST /api/admin/history/clear":             "admin:history:clear",
  "POST /api/admin/character-transfer-settings":"admin:transfer-settings:write",
  "POST /api/admin/message-of-the-day":        "admin:motd:write",
  "POST /api/admin/player-login-messages":    "admin:player-login-messages:write",
  "POST /api/admin/player-announcements":      "admin:announcements:write",
  "POST /api/admin/broadcast":                 "admin:broadcast",
  "POST /api/admin/map-chat":                  "admin:map-chat",
  "POST /api/admin/map-chat-schedules":        "admin:map-chat",
  "POST /api/admin/broadcast-shutdown":        "admin:broadcast-shutdown",

  // --- Landsraad ---
  "GET /api/admin/landsraad":                  "landsraad:read",
  "GET /api/admin/landsraad/terms":            "landsraad:read",
  "GET /api/admin/landsraad/decrees":          "landsraad:read",
  "POST /api/admin/landsraad":                 "landsraad:write",
  "POST /api/admin/landsraad/task-goal":       "landsraad:write",
  "POST /api/admin/landsraad/term-task-goals": "landsraad:write",
  "GET /api/admin/landsraad/milestone-preset": "landsraad:read",
  "POST /api/admin/landsraad/milestone-preset":"landsraad:write",
  "POST /api/admin/landsraad/reward-tier":     "landsraad:write",
  "POST /api/admin/landsraad/player-contribution":"landsraad:write",

  // --- Addons ---
  "GET /api/addons/community":                 "addons:read",
  "GET /api/addons/installed":                 "addons:read",
  "POST /api/addons/community/install":        "addons:install",
  "POST /api/addons/community/update":         "addons:update",
  "GET /api/addons/testing":                   "addons:testing",
  "POST /api/addons/testing":                  "addons:testing",
  "POST /api/addons/testing/build":            "addons:testing",
  "DELETE /api/addons/testing/build":          "addons:testing",
  "POST /api/addons/testing/approve":          "addons:testing",
  "POST /api/addons/testing/rollback":         "addons:testing",
  "POST /api/addons/testing/preview":          "addons:testing",

  // --- Care Package ---
  "GET /api/care-package/capabilities":        "carepackage:read",
  "GET /api/care-package/config":              "carepackage:read",
  "GET /api/care-package/grants":              "carepackage:read",
  "GET /api/care-package/history":             "carepackage:read",
  "GET /api/care-package/eligible":            "carepackage:read",
  "POST /api/care-package/config":             "carepackage:write-config",
  "POST /api/care-package/history/clear":      "carepackage:clear-history",
  "POST /api/care-package/grant-eligible":     "carepackage:grant",
  "POST /api/care-package/run":                "carepackage:scan",
  "POST /api/care-package/enable":             "carepackage:write-config",
  "POST /api/care-package/disable":            "carepackage:write-config",

  // --- Map (Live Map) ---
  "GET /api/map/status":                       "maps:read",
  "GET /api/map/capabilities":                 "maps:read",
  "GET /api/map/partitions":                   "maps:read",
  "GET /api/map/markers":                      "maps:read",
  "GET /api/map/players":                      "players:read",
  "GET /api/map/bases":                        "bases:read",
  "GET /api/map/storage":                      "storage:read",
  "GET /api/map/services":                     "server:read",
  "GET /api/map/spice":                        "maps:read",
  "GET /api/map/poi":                          "maps:read",
  "GET /api/map/overlays":                     "maps:read",
  "POST /api/map/teleport-player":             "maps:teleport",

  // --- Maps ---
  "GET /api/maps":                             "maps:read",
  "GET /api/maps/mode":                        "maps:read",
  "GET /api/maps/runtime-settings":            "maps:read",
  "GET /api/maps/idle":                        "maps:read",
  "GET /api/maps/autoscaler":                  "maps:read",
  "GET /api/maps/memory":                      "maps:read",
  "GET /api/maps/memory/live":                 "maps:read",
  "GET /api/maps/memory/swap":                 "maps:read",
  "GET /api/maps/memory/balancer":             "maps:read",
  "GET /api/maps/spicefields":                 "maps:read",
  "GET /api/maps/combat-state":                "maps:read",
  "GET /api/maps/choam-terminals":             "maps:read",
  // Returns a live player position, so it is gated on players:read like the
  // other player-location route rather than on maps:read.
  "GET /api/maps/choam-terminals/capture":     "players:read",
  "GET /api/maps/user-settings/schema":        "maps:read",
  "GET /api/maps/user-settings/restart-pending":"maps:read",
  "GET /api/maps/user-settings/deferred-pending":"maps:read",
  "GET /api/maps/user-settings/values":        "maps:read",
  "GET /api/maps/user-settings/raw":           "maps:read",
  "GET /api/maps/userengine":                  "maps:read",
  "GET /api/maps/usergame":                    "maps:read",
  "POST /api/maps/spawn":                      "maps:spawn",
  "POST /api/maps/despawn":                    "maps:despawn",
  "POST /api/maps/respawn":                    "maps:restart",
  "POST /api/maps/settings":                   "maps:write-config",
  "POST /api/maps/mode":                       "maps:write-config",
  "POST /api/maps/runtime-settings":           "maps:write-config",
  "POST /api/maps/memory":                     "maps:write-config",
  "POST /api/maps/memory/swap":                "maps:write-config",
  "POST /api/maps/memory/balancer":            "maps:write-config",
  "POST /api/maps/autoscaler":                 "maps:write-config",
  "POST /api/maps/reconcile":                  "maps:reconcile",
  "POST /api/maps/user-settings/save":         "maps:write-config",
  "POST /api/maps/user-settings/reset":        "maps:write-config",
  "POST /api/maps/user-settings/raw":          "maps:write-config",
  "POST /api/maps/user-settings/materialize":  "maps:write-config",
  "POST /api/maps/choam-terminals":            "maps:write-config",
  "DELETE /api/maps/choam-terminals":          "maps:write-config",
  "POST /api/maps/choam-terminals/position":   "maps:write-config",
  "DELETE /api/maps/choam-terminals/position": "maps:write-config",

  // --- Sietches ---
  "GET /api/sietches":                         "sietches:read",
  "GET /api/sietches/dimensions":              "sietches:read",
  "POST /api/sietches/update":                 "sietches:write",

  // --- Deep Desert ---
  "GET /api/deepdesert":                       "deepdesert:read",
  "POST /api/deepdesert/update":               "deepdesert:write",
};

// ---- Regex / parameterized route mappings ----
//
// For routes with dynamic segments (e.g. /players/:id/kick),
// the policy engine checks these prefix patterns. Order matters —
// more specific patterns must come first.

export const REGEX_ACTIONS = [
  // Setup tasks
  ["/api/setup/tasks/", "setup:read"],

  // Logs
  ["/api/logs/", "logs:read"],

  // Database (parameterized)
  ["/api/database/routines/", "database:read"],
  ["/api/database/tables/", "database:read"],
  ["/api/database/table/", "database:read"],

  // Backups (parameterized)
  ["/api/backups/", "backups:read"],

  // Players (parameterized) — ordered: mutations before reads
  ["/api/players/", "players:read"],

  // Guilds (parameterized)
  ["/api/guilds/", "guilds:read"],

  // Bases (parameterized)
  ["/api/bases/", "bases:read"],

  // Vehicles (parameterized)
  ["/api/vehicles/", "vehicles:read"],

  // Storage (parameterized)
  ["/api/storage/", "storage:read"],

  // Blueprints (parameterized)
  ["/api/blueprints/", "blueprints:read"],

  // Addons (parameterized)
  ["/api/addons/installed/", "addons:read"],

  // Care Package (parameterized)
  ["/api/care-package/grant/", "carepackage:grant"],
  ["/api/care-package/retry/", "carepackage:grant"],

  // Maps spicefields
  ["/api/maps/spicefields/", "maps:read"],
];

// ---- Method-aware regex patterns ----
//
// These check both method AND prefix. Used when the same path prefix
// has different actions depending on HTTP method.

export const REGEX_ACTIONS_BY_METHOD = {
  // PUT/DELETE /api/settings/api-keys/{id} -- update and revoke. There is
  // no "/api/settings/" fallback anywhere in REGEX_ACTIONS, so without
  // these two lines both routes resolve to null and fail closed for every
  // tier. Kept as prefix rules rather than regexes because
  // rbacParity.test.js extracts path.startsWith() dispatches but not
  // path.match() ones, so this form stays visible to the parity gate.
  "PUT /api/settings/api-keys/":    "settings:write",
  "DELETE /api/settings/api-keys/": "settings:write",

  // PUT included for parity with the /api/bases/ bucket: without it a future
  // PUT /api/players/* route with no explicit entry would fall through to the
  // method-agnostic REGEX_ACTIONS "/api/players/" -> players:read fallback and
  // be authorized for every read-holding tier instead of failing closed.
  // No PUT /api/players/* route exists today; this entry is defense-in-depth,
  // pointed at the same players:unclassified sentinel the other three methods
  // use below.
  "PUT /api/players/":     "players:unclassified",

  // ---- *:unclassified sentinels ----
  //
  // DO NOT DELETE THESE, even though every route that exists today is named in
  // REGEX_ACTIONS_BY_METHOD_PATTERN and rbacParity.test.js proves it. They are
  // the fail-closed floor: REGEX_ACTIONS underneath this tier is
  // method-agnostic and maps "/api/<ns>/" to <ns>:read, so an unnamed POST or
  // DELETE with no sentinel here resolves to a READ action and runs under a
  // read-only grant. Same trap the vehicles:system-custodian entry documents.
  //
  // Coverage is per method and currently uneven: players has POST/DELETE/PATCH/PUT,
  // guilds/addons/blueprints have POST/DELETE, and no namespace has PUT.
  "POST /api/players/":    "players:unclassified",
  "DELETE /api/players/":  "players:unclassified",
  "PATCH /api/players/":   "players:unclassified",

  // Sentinel; see *:unclassified above.
  "POST /api/guilds/":     "guilds:unclassified",
  "DELETE /api/guilds/":   "guilds:unclassified",

  "POST /api/bases/":      "bases:mutate",
  "DELETE /api/bases/":    "bases:mutate",
  "PUT /api/bases/":       "bases:mutate",

  "PUT /api/vehicles/":    "vehicles:mutate",

  "POST /api/storage/":    "storage:mutate",

  // Sentinel; see *:unclassified above.
  "POST /api/addons/":     "addons:unclassified",
  "DELETE /api/addons/":   "addons:unclassified",

  "PATCH /api/maps/spicefields/": "maps:write-config",

  "DELETE /api/backups/":  "backups:delete",

  // Sentinel; see *:unclassified above.
  "POST /api/blueprints/": "blueprints:unclassified",
  "DELETE /api/blueprints/":"blueprints:unclassified",

  "PATCH /api/database/tables/": "database:mutate",
};

// ---- Parameterized route actions (regex, not prefix) ----
//
// REGEX_ACTIONS_BY_METHOD only tests a startsWith prefix, which cannot tell
// "/api/bases/{id}" (the base itself) apart from "/api/bases/{id}/queued-
// delete" (a sub-resource under it) — both start with the same
// "/api/bases/" prefix, since the variable segment comes before, not after,
// the part that would distinguish them. Routes that need that distinction
// go here instead, tested as a real regex before the prefix fallback.
export const REGEX_ACTIONS_BY_METHOD_PATTERN = [
  // GET /api/base-backups/{id}/export -- the backup as a file (see
  // bases:export-backup below). Anchored so nothing else under
  // /api/base-backups/ resolves: that path has no prefix rule, so any other
  // route there fails closed.
  { method: "GET", pattern: /^\/api\/base-backups\/[^/]+\/export$/, action: "bases:export-backup" },
  // GET /api/bases/{id}/export-backup -- a live base as a base backup file.
  // Same action as the backup export above: either file carries every item
  // stored in the base and imports as a whole base elsewhere, so neither is a
  // plain bases:read. Anchored ahead of the "/api/bases/" read prefix.
  { method: "GET", pattern: /^\/api\/bases\/[^/]+\/export-backup$/, action: "bases:export-backup" },
  // GET /api/{players,vehicles,bases}/{id}/appearance -- the read-only look of
  // one record. Each reads at the plain read level of its own namespace, like
  // the other views of that record, and is named here so it does not lean on
  // the generic prefix rule. The player tier is kept out by the allowlist in
  // playerScope.js, which does not list this resource.
  { method: "GET", pattern: /^\/api\/players\/[^/]+\/appearance$/, action: "players:read" },
  { method: "GET", pattern: /^\/api\/players\/[^/]+\/crafting-recipes\/repair-research$/, action: "players:read" },
  { method: "GET", pattern: /^\/api\/vehicles\/[^/]+\/appearance$/, action: "vehicles:read" },
  { method: "GET", pattern: /^\/api\/bases\/[^/]+\/appearance$/, action: "bases:read" },
  // PUT /api/base-backups/{id} -- reassign and/or rename a picked-up base.
  // Handing a player a whole base (with its stored items) is the same consent
  // case as import, so it is its own action rather than bases:mutate.
  { method: "PUT", pattern: /^\/api\/base-backups\/\d+$/, action: "bases:edit-backup" },
  // DELETE /api/base-backups/{id} -- permanently deletes a picked-up base and
  // its stored items. Its own action, like bases:delete for a live base.
  { method: "DELETE", pattern: /^\/api\/base-backups\/\d+$/, action: "bases:delete-backup" },
  // Installing a public community Blueprint writes a Solido item and its
  // Blueprint rows for the selected player. Keep it under the existing
  // blueprint import permission, never the read-only /api/blueprints prefix.
  { method: "POST", pattern: /^\/api\/blueprints\/community\/[^/]+\/install$/, action: "blueprints:import" },
  // DELETE /api/bases/{baseId} — the actual, irreversible base delete.
  // Deliberately its own action rather than the shared bases:mutate bucket
  // every other base mutation uses (refills, permission edits, cancelling
  // a queued refill/delete) — those are all reversible; this is not, so an
  // operator's policy should be able to grant one without the other. Every
  // other bases DELETE route (queued-refill, queued-water-refill, queued-
  // delete — all cancellations) still falls through to the
  // "DELETE /api/bases/" prefix rule above, unaffected.
  { method: "DELETE", pattern: /^\/api\/bases\/[^/]+$/, action: "bases:delete" },
  { method: "GET", pattern: /^\/api\/backups\/[^/]+\/download$/, action: "backups:download-database" },
  // GET /api/backups/system/{name}/download -- hands over an archive containing
  // every credential on the host, gated only by the operator's passphrase. Its
  // own write-shaped action, NOT the "/api/backups/" prefix bucket's
  // backups:read. A GET is invisible to the mutating-route parity test, so this
  // entry is the only thing keeping it off a read-only grant.
  { method: "GET", pattern: /^\/api\/backups\/system\/[^/]+\/download$/, action: "backups:download-system" },
  // DELETE /api/backups/system/{name}. Its own action rather than the database
  // backups' backups:delete -- these archives are the only copy of the
  // credentials they contain, so the two should be grantable separately.
  // The optional trailing segment matters: without it "/api/backups/system"
  // fell through to the /api/backups/ prefix bucket and authorized a system
  // path under the database-backup action. The route itself does not exist --
  // this is so the authorization matches the resource family either way.
  { method: "DELETE", pattern: /^\/api\/backups\/system(?:\/[^/]+)?$/, action: "backups:delete-system" },
  // POST /api/backups/system/{name}/restore -- replaces .env, runtime/generated,
  // runtime/secrets and the database from an archive. Its own action: this is a
  // whole-host takeover, not a variation on restoring a database dump.
  { method: "POST", pattern: /^\/api\/backups\/system\/[^/]+\/restore$/, action: "backups:restore-system" },
  // DELETE /api/bases/{baseId}/containers/{placeableId}/items/{itemId} —
  // destroying one stored item. Its own action for a different reason than
  // bases:delete above: not blast radius, but consent. Base inventory shipped
  // read-only, so an operator whose hand-authored policy grants bases:mutate
  // agreed to refills and permission edits and could not have agreed to item
  // destruction — folding this into that bucket would silently widen every
  // existing narrow policy. The shipped owner policy reaches it; lower tiers
  // require an explicit grant.
  { method: "DELETE", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/items\/[^/]+$/, action: "bases:delete-item" },
  // POST /api/bases/{baseId}/containers/{placeableId}/items — creating one
  // stored item. Own action for the same consent reason as bases:delete-item
  // above, read in the other direction: a bases:mutate grant predates any
  // ability to put items into a base at all, so it cannot be read as consent
  // to fabricate them. Note this entry is also what keeps the route off the
  // "POST /api/bases/" → bases:mutate prefix rule; without it the route would
  // resolve to bases:mutate silently rather than failing closed.
  { method: "POST", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/items$/, action: "bases:add-item" },
  // DELETE /api/bases/{baseId}/containers/{placeableId}/items — deleting
  // several selected stacks in one call, and .../all-items — clearing every
  // item in the container. Same consent argument as bases:delete-item above,
  // same narrow action so a policy granting bases:delete-item does not
  // silently also grant bulk/delete-all destruction (and vice versa) without
  // being written that way on purpose.
  //
  // Named bases:bulk-delete-items rather than the more obvious
  // bases:delete-items deliberately (issue #351, found during PR #349's own
  // Layer 3 audit, Architect hat): policy.js's matchAction() supports a
  // "prefix-*" wildcard style where "bases:delete-item*" matches ANY action
  // starting with that string, including "bases:delete-items" -- so a
  // hand-authored policy using that wildcard style near bases:delete-item
  // (e.g. intending "just delete-item, with room to grow") would have
  // silently and non-obviously also granted bulk/delete-all destruction.
  // bases:bulk-delete-items shares no string prefix with bases:delete-item,
  // so no "-*" wildcard pattern can match both. No shipped default policy
  // used the old name (this action was still unreleased when found), so this
  // is a rename with zero migration impact, not a breaking change for any
  // operator's existing hand-authored policy.
  { method: "DELETE", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/items$/, action: "bases:bulk-delete-items" },
  { method: "DELETE", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/all-items$/, action: "bases:bulk-delete-items" },
  // POST /api/bases/{baseId}/containers/{placeableId}/give-item(s) and
  // fill-item — adding items to a Storage-group container. Own actions for
  // the same reason bases:delete-item is its own action: base inventory
  // shipped read-only, so bases:mutate (refills, permission edits) was never
  // agreed to cover item creation either. Kept separate from each other
  // (give-item vs fill-item) rather than one combined "bases:add-item" so a
  // policy author can grant/revoke them independently, even though
  // Give and Fill share the same destination-specific item rules.
  { method: "POST", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/give-item$/, action: "bases:give-item" },
  { method: "POST", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/give-items$/, action: "bases:give-item" },
  { method: "POST", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/fill-item$/, action: "bases:fill-item" },
  // POST /api/vehicles/{vehicleId}/system-custodian — transfer to the reserved
  // Server/GM custodian. Unlike bases (which has a blanket "POST /api/bases/"
  // -> bases:mutate prefix rule that already covers its own system-custodian
  // route), REGEX_ACTIONS_BY_METHOD has no "POST /api/vehicles/" entry, so
  // without this line the route would fall through the method-aware tier
  // entirely and resolve via the method-agnostic REGEX_ACTIONS fallback
  // ("/api/vehicles/" -> vehicles:read) -- silently authorizing an ownership
  // transfer under a read-only grant. Named narrowly, rather than adding a
  // broad "POST /api/vehicles/" prefix rule, so any future POST vehicle route
  // still fails closed until it is deliberately added here.
  { method: "POST", pattern: /^\/api\/vehicles\/[^/]+\/system-custodian$/, action: "vehicles:mutate" },
  // DELETE /api/vehicles/{vehicleId} — the actual, irreversible vehicle
  // delete. Same reasoning as bases:delete above: every other vehicle
  // mutation (roster save, custodian transfer, refuel, repair) is
  // reversible; this is not, so it gets its own action rather than folding
  // into vehicles:mutate.
  { method: "DELETE", pattern: /^\/api\/vehicles\/[^/]+$/, action: "vehicles:delete" },
  // DELETE /api/vehicles/{vehicleId}/stored — deleting a vehicle a player can
  // still recover. Its own action so vehicles:delete does not grant it; named
  // "stored-delete" so no vehicles:delete... wildcard reaches it (issue #351).
  // The route also requires vehicles:delete, and no API-key level covers it.
  { method: "DELETE", pattern: /^\/api\/vehicles\/[^/]+\/stored$/, action: "vehicles:stored-delete" },
  // DELETE /api/vehicles/{vehicleId}/queued-delete — cancelling a queued
  // delete, which is reversible, so it stays in vehicles:mutate like every
  // other vehicle mutation. Needs its own explicit pattern for the same
  // reason the system-custodian POST above does: REGEX_ACTIONS_BY_METHOD has
  // no "DELETE /api/vehicles/" prefix rule for it to fall through to, so
  // without this line it would resolve via the method-agnostic
  // "/api/vehicles/" -> vehicles:read fallback instead.
  { method: "DELETE", pattern: /^\/api\/vehicles\/[^/]+\/queued-delete$/, action: "vehicles:mutate" },
  { method: "POST", pattern: /^\/api\/bases\/[^/]+\/water-cargo\/[^/]+$/, action: "vehicles:mutate" },
  { method: "PUT", pattern: /^\/api\/vehicles\/[^/]+\/modules\/[^/]+\/augments$/, action: "vehicles:augment" },
  // Vehicle cargo deletion. Carved out of vehicles:mutate for the same reason
  // the base container deletes are carved out of bases:mutate: the vehicle
  // panel shipped without any way to destroy items, so an operator whose
  // hand-authored policy grants vehicles:mutate (roster edits, refuel, repair)
  // cannot have agreed to item destruction -- folding this in would silently
  // widen every existing narrow policy. Under the default policy owner
  // ("*") still matches; admin/moderator/player hold only vehicles:read,
  // so the delete-item action is owner-only by default (admin's default was
  // narrowed from vehicles:* to vehicles:read -- see the tier-model notes in
  // console-iam.md).
  //
  // The bulk action is "vehicles:bulk-delete-items", NOT "vehicles:delete-items"
  // (issue #351's lesson, mirrored from bases): policy.js's `-*` wildcard means
  // a pattern written as "vehicles:delete-item*" to grant single-item delete
  // would silently also grant bulk. The two names share no prefix a wildcard
  // can bridge.
  { method: "DELETE", pattern: /^\/api\/vehicles\/[^/]+\/storage\/items\/[^/]+$/, action: "vehicles:delete-item" },
  { method: "DELETE", pattern: /^\/api\/vehicles\/[^/]+\/storage\/items$/, action: "vehicles:bulk-delete-items" },
  { method: "DELETE", pattern: /^\/api\/vehicles\/[^/]+\/storage\/all-items$/, action: "vehicles:bulk-delete-items" },

  // ---- Players ----
  //
  // 41 method+path pairs, split by consequence -- that is the unit an operator
  // delegates on. Previously all one players:mutate, which made kicking
  // inseparable from wiping a character.
  //
  //   players:moderate    session/account control. No economy or progression
  //                       effect. The natural moderator grant.
  //   players:teleport    moving someone. Disruptive; creates and destroys
  //                       nothing.
  //   players:give-item   items and vehicles into the world. The
  //                       economy-inflation surface.
  //   players:grant       currency, XP, reputation, unlocks, specializations,
  //                       skill points, faction, journey/tutorial completion.
  //                       Progression handed out rather than earned.
  //   players:reset       progression destroyed: full reset, journey, tutorials,
  //                       specializations, keystones, clean-inventory.
  //                       Irreversible from the player's side.
  //   players:delete-item destroying one inventory row. Separate for the same
  //                       reason bases:delete-item is.
  //   players:edit-item   editing one inventory row in place (quantity, etc),
  //                       separate from deletion so neither implies the other.
  //   players:repair      gear durability, decayed vehicles, a stuck login
  //                       queue, water/fuel top-ups. Low blast radius, high
  //                       day-to-day utility.
  //   players:recover     character recovery -- restores/rewrites a character,
  //                       so it stands apart from both grant and repair.
  //
  // Issue #351 rule: no action may be a string prefix of another, or an "X*"
  // wildcard bridges the two. delete-item/edit-item share no prefix, and there
  // is no players:delete-items for "players:delete-item*" to catch.
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/kick$/, action: "players:moderate" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/ban$/, action: "players:moderate" },
  // The one path that multiplexes on method: GET reads ban state (and falls
  // through to the players:read prefix rule), POST bans, DELETE unbans. Both
  // mutating methods need naming here or DELETE would land on the
  // players:unclassified catch-all instead of the moderation grant.
  { method: "DELETE", pattern: /^\/api\/players\/[^/]+\/ban$/, action: "players:moderate" },

  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/teleport$/, action: "players:teleport" },

  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/give-item$/, action: "players:give-item" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/give-item-id$/, action: "players:give-item" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/give-items$/, action: "players:give-item" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/augment-item$/, action: "players:give-item" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/spawn-vehicle$/, action: "players:give-item" },

  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/add-currency$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/add-xp$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/add-intel$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/add-faction-reputation$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/faction$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/set-skill-points$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/set-skill-module$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/building-unlocks\/grant$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/customizations\/grant$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/crafting-recipes\/unlock$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/crafting-recipes\/repair-research$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/research-items\/unlock$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/research-items\/unlock-group$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/specializations\/add-xp$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/specializations\/grant-max$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/specializations\/keystones\/grant-all$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/journey\/complete$/, action: "players:grant" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/tutorials\/complete$/, action: "players:grant" },

  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/reset-progression$/, action: "players:reset" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/clean-inventory$/, action: "players:reset" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/journey\/reset$/, action: "players:reset" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/tutorials\/reset$/, action: "players:reset" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/specializations\/reset$/, action: "players:reset" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/specializations\/keystones\/reset-all$/, action: "players:reset" },

  { method: "DELETE", pattern: /^\/api\/players\/[^/]+\/inventory\/[^/]+$/, action: "players:delete-item" },
  { method: "PATCH",  pattern: /^\/api\/players\/[^/]+\/inventory\/[^/]+$/, action: "players:edit-item" },

  { method: "GET",    pattern: /^\/api\/players\/[^/]+\/repair-items$/, action: "players:repair" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/repair-items$/, action: "players:repair" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/repair-gear$/, action: "players:repair" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/repair-faction-reputation$/, action: "players:repair" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/repair-third-ability-slot$/, action: "players:repair" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/repair-landsraad-quests$/, action: "players:repair" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/repair-login-queue$/, action: "players:repair" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/repair-vehicle-decay$/, action: "players:repair" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/refuel-vehicle$/, action: "players:repair" },
  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/refill-water$/, action: "players:repair" },

  { method: "POST",   pattern: /^\/api\/players\/[^/]+\/character-recovery$/, action: "players:recover" },

  // ---- Guilds ----
  //
  // DELETE /api/guilds/{guildId} is DISBAND. It shared guilds:mutate with
  // promoting a member, so fixing a roster and destroying the guild were one
  // grant -- the reversible-vs-irreversible split bases and vehicles already
  // had.
  //
  //   guilds:disband     destroys the guild. Irreversible.
  //   guilds:membership  add and remove. Removal costs a player their
  //                      guild-derived access, so it sits above rank and below
  //                      disband. Add/remove stay one action: two directions of
  //                      the same roster knob. Split if a one-way case appears.
  //   guilds:rank        promote/demote. Rank only; nobody joins or leaves.
  //
  // Both DELETE patterns are anchored so "/api/guilds/{id}" and
  // "/api/guilds/{id}/members/{playerId}" cannot be confused -- the variable
  // segment comes before the distinguishing part, so a startsWith prefix (as
  // bases:delete also found) is not enough.
  { method: "DELETE", pattern: /^\/api\/guilds\/[^/]+\/members\/[^/]+$/, action: "guilds:membership" },
  { method: "POST",   pattern: /^\/api\/guilds\/[^/]+\/members$/, action: "guilds:membership" },
  { method: "POST",   pattern: /^\/api\/guilds\/[^/]+\/members\/[^/]+\/promote$/, action: "guilds:rank" },
  { method: "POST",   pattern: /^\/api\/guilds\/[^/]+\/members\/[^/]+\/demote$/, action: "guilds:rank" },
  { method: "DELETE", pattern: /^\/api\/guilds\/[^/]+$/, action: "guilds:disband" },

  // ---- Blueprints ----
  //
  // blueprints:mutate covered bulk export (a read), import (creation) and
  // delete (destruction) with one grant. Anchored so it cannot swallow
  // /api/blueprints/{id}/export, which stays blueprints:read.
  { method: "DELETE", pattern: /^\/api\/blueprints\/[^/]+$/, action: "blueprints:delete" },

  // ---- Addons ----
  //
  // addons:mutate covered lifecycle AND the bridge -- the route that executes
  // whatever the addon's manifest declares, including SQL. Lifecycle control
  // and "run the addon's code" are not the same privilege.
  //
  //   addons:remove  uninstall an installed addon
  //   addons:toggle  enable/disable, the reversible lifecycle switch
  //   addons:bridge  the manifest-authorized action channel. Authorizes
  //                  against the INSTALLED ADDON's declared permission, not the
  //                  caller (server.js addonBridgeRoute) -- which is why it is
  //                  withheld separately.
  //
  // API keys cannot reach any of these regardless: `addons` is in
  // KEY_WRITE_DENIED_NAMESPACES, and the bridge additionally refuses key
  // principals outright.
  { method: "POST",   pattern: /^\/api\/addons\/testing\/[a-f0-9-]{36}\/bridge$/, action: "addons:testing" },
  { method: "DELETE", pattern: /^\/api\/addons\/installed\/[^/]+$/, action: "addons:remove" },
  { method: "POST",   pattern: /^\/api\/addons\/installed\/[^/]+\/bridge$/, action: "addons:bridge" },
  { method: "POST",   pattern: /^\/api\/addons\/installed\/[^/]+\/enable$/, action: "addons:toggle" },
  { method: "POST",   pattern: /^\/api\/addons\/installed\/[^/]+\/disable$/, action: "addons:toggle" }
];

// ---- Content-conditional actions ----
//
// Actions that no entry above resolves to, because the action depends on the
// request BODY rather than on its method and path. actionForRoute runs in the
// gate, before any body is read, so these cannot be resolved there; they are
// enforced by a second check inside the handler (server.js requireAction) once
// the body is parsed.
//
// Listed here so allKnownActions() sees them: that set feeds the API-key scope
// catalog and any policy-authoring tool, so an action missing from it is
// invisible to every tool an operator has.
//
//   database:execute -- the write half of POST /api/database/query, which
//     resolves to the read-shaped database:query at the route level. Kept as
//     its own action so that holding the route action never implies writes.
//     Admin can query, but only Owner can execute writes (policy.js). See
//     duneDb.runSql for the additional read-only enforcement in Postgres.
export const CONTENT_CONDITIONAL_ACTIONS = [
  "database:execute",
];

// ---- Removed actions, and what they became ----
//
// Deleting a split action ESCALATES an existing policy rather than narrowing
// it. policy.js's header teaches the idiom
//
//     { "Effect": "Deny",  "Action": ["players:mutate"] },
//     { "Effect": "Allow", "Action": ["players:*"] }
//
// With the name gone the Deny matches nothing and the wildcard matches all ten
// successors, turning "no player mutations" into "every player mutation" -- 22
// actions gained on upgrade, including addons:bridge and guilds:disband.
//
// So the old names keep their MEANING in matchAction (a Deny still denies what
// it denied, an Allow still grants what it granted) while setPolicies refuses
// them on save, naming the successors. Aliases are NOT in the catalog and
// cannot be granted to an API key.
//
// Each list is exactly what the old name's routes resolve to now, no more.
// players:kick-all is ABSENT: it was already its own ROUTE_ACTIONS entry
// (POST /api/players/kick-all-online), so it was never part of players:mutate.
// The *:unclassified sentinels ARE included -- the old *:mutate names were
// themselves the catch-all for unmapped mutating routes.
export const REMOVED_ACTION_ALIASES = Object.freeze({
  "players:mutate": Object.freeze([
    "players:moderate", "players:teleport", "players:give-item", "players:grant",
    "players:reset", "players:delete-item", "players:edit-item", "players:repair",
    "players:recover", "players:unclassified"
  ]),
  "guilds:mutate": Object.freeze([
    "guilds:disband", "guilds:membership", "guilds:rank", "guilds:unclassified"
  ]),
  "blueprints:mutate": Object.freeze([
    "blueprints:export", "blueprints:import", "blueprints:delete", "blueprints:unclassified"
  ]),
  "addons:mutate": Object.freeze([
    "addons:remove", "addons:toggle", "addons:bridge", "addons:unclassified"
  ])
});

// ---- Routes that moved to another action ----
//
// When a route moves to a different action, require both actions to preserve
// existing restrictions. This includes routes added after v1.4.70, such as
// the network controls previously guarded by server:write-config. The gate in
// server.js checks this after the action actionForRoute returns.

export const EARLIER_ROUTE_ACTIONS = Object.freeze({
  "GET /api/map/players":                      "maps:read",
  "GET /api/map/bases":                        "maps:read",
  "GET /api/map/storage":                      "maps:read",
  "GET /api/map/services":                     "maps:read",
  "POST /api/setup/save-token":                "setup:write",
  "POST /api/setup/save-oauth-secret":         "setup:write",
  "POST /api/setup/write-oauth-config":        "setup:write",
  "POST /api/server/funcom-token":             "server:write-config",
  "GET /api/server/local-ips":                 "server:write-config",
  "GET /api/server/private-network":           "server:write-config",
  "POST /api/server/private-network":          "server:write-config",
  "POST /api/server/ip-change-restart":        "server:write-config",
  "POST /api/server/ip-change-restart/check":  "server:write-config"
});

// Returns the second action a route asks for, or null when it has none.
export function earlierActionForRoute(path, method) {
  if (!path || !method) return null;
  const routeMethod = String(method).toUpperCase();
  const exactKey = `${routeMethod} ${path}`;
  if (Object.hasOwn(EARLIER_ROUTE_ACTIONS, exactKey)) return EARLIER_ROUTE_ACTIONS[exactKey];
  // Every PUT under a player asked for players:read, through the
  // method-agnostic prefix below.
  if (routeMethod === "PUT" && path.startsWith("/api/players/")) return "players:read";
  return null;
}

// ---- Action resolution ----
//
// Returns the action string for a given route path and HTTP method.
// Returns null for public routes (no authorization needed).

export function actionForRoute(path, method) {
  if (!path || !method) return null;
  const routeMethod = typeof method === "string" ? method.toUpperCase() : String(method || "");
  const exactKey = `${routeMethod} ${path}`;

  // Exact match
  if (ROUTE_ACTIONS.hasOwnProperty(exactKey)) return ROUTE_ACTIONS[exactKey];

  // Parameterized pattern match (checked before the prefix fallback below,
  // so a route needing a real regex to distinguish itself from a sibling
  // sub-resource wins over the coarser startsWith bucket).
  for (const { method: m, pattern, action } of REGEX_ACTIONS_BY_METHOD_PATTERN) {
    if (routeMethod === m && pattern.test(path)) return action;
  }

  // Method-aware regex match (ordered first — more specific)
  for (const [key, action] of Object.entries(REGEX_ACTIONS_BY_METHOD)) {
    const [m, prefix] = key.split(" ", 2);
    if (routeMethod === m && path.startsWith(prefix)) return action;
  }

  // Method-agnostic regex match
  for (const [prefix, action] of REGEX_ACTIONS) {
    if (path.startsWith(prefix)) return action;
  }

  // Unknown route — return null. server.js's `!action || !evaluate(...)`
  // check fails CLOSED on null: every tier, owner included, gets denied
  // rather than allowed. A new route is invisible to every policy until it is
  // added here, not silently open to the top tier.
  return null;
}
