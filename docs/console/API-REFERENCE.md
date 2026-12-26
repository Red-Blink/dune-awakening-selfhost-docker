# Dune: Awakening Console API Reference

**Status:** Current | **Last Updated:** December 2026

Complete reference for all HTTP API endpoints in the Dune Docker Console. All endpoints require authentication unless otherwise noted (the exceptions are listed under [Authentication](#authentication)) — either a browser session (session cookie + CSRF token) or a scoped API key sent as `Authorization: Bearer <key>`. See [api-keys.md](api-keys.md) for how key scopes are granted and what they can never reach. For the database these endpoints read and write — the encryption view layer, the notify channels that decide whether a write reaches a running map server, and the capability probes that make an endpoint report a feature as unsupported rather than fail — see [DATABASE.md](../architecture/DATABASE.md).

**Format:** HTTP Method | Route | Description | Parameters

**Host details in responses:** command output (`stdout`, `stderr`, `exitCode`, the typed `data` parsed from them), task results, log downloads and streams, and exports are sent unchanged only to the Owner's browser session. For Admin, Moderator, Player, every API key and a request with no session, IP addresses are replaced by `[address hidden]`, e-mail addresses by `[email hidden]`, and host paths are cut to their last name, in every string and key of the body; the field names and the exit code are unchanged. For those callers `data.summary.serverIp` of `GET /api/server/status` is `null`, and `GET /api/backups` returns each backup as name, battlegroup id, created time, size and type with empty `stdout` and `stderr`. See [console-iam.md](../console-iam.md).

---

## Table of Contents

- [Authentication & Setup](#authentication--setup)
- [Server Operations](#server-operations)
- [Updates](#updates)
- [Backups](#backups)
- [Players](#players)
- [Dungeons](#dungeons)
- [Guilds](#guilds)
- [Bases & Storage](#bases--storage)
- [Vehicles](#vehicles)
- [Market Board](#market-board)
- [Blueprints](#blueprints)
- [Maps & World](#maps--world)
- [Live Map](#live-map)
- [Realtime Data](#realtime-data)
- [Database](#database)
- [Admin Tools](#admin-tools)
- [Care Package System](#care-package-system)
- [Addons](#addons)
- [Logs & Monitoring](#logs--monitoring)
- [Chat](#chat)
- [Settings & Public Directory](#settings--public-directory)
- [Localization (i18n)](#localization-i18n)
- [IAM Policies](#iam-policies)
- [API Keys](#api-keys)
- [Discord Adapter (Experimental)](#discord-adapter-experimental)
- [Implementation Details](#implementation-details)

---

## Authentication & Setup

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/auth/state` | Authentication state, CSRF token and — for a two-factor enrollment or re-setup session — `scope` (`enroll`/`resetup`), so a reloaded page resumes the setup screen instead of the console. Signed out, `config` holds only `appName`, `passwordSignInEnabled` and `discordOAuthConfigured`; the instance id, version, build id and the Discord disabled and pending-restart detail are returned to a signed-in session only | None |
| POST | `/api/auth/login` | Login with password; also carries the second factor when one is enrolled | `password` (string), optionally `totpCode` or `recoveryCode` |
| POST | `/api/auth/logout` | Logout current session | None |
| GET | `/api/auth/me` | The signed-in principal — `user{id,username,tier,guildId}`, `scope`, `allowedActions` (what the policy engine will allow this session) — plus second-factor state (`secondFactorEnrolled`, `secondFactorUnavailable`) and, for a session that may read settings, `consoleRestartPending` | None |
| POST | `/api/auth/2fa/setup` | Begin TOTP enrollment; returns secret, otpauth URI and QR | None (enrollment-scope session) |
| POST | `/api/auth/2fa/confirm` | Confirm enrollment; returns the one-time recovery codes | `code` (string) |
| POST | `/api/auth/2fa/enable` | Owner-initiated start of two-factor setup. Proves the current password, then replaces the session with a short-lived enrollment-scope session (new CSRF token returned as `csrfToken`, `enrollmentRequired: true`) that continues through `/api/auth/2fa/setup` and `/api/auth/2fa/confirm`. 400 when two-factor is unavailable or authentication is disabled; 409 when a second factor is already enabled | `currentPassword` (string). Signed-in session and CSRF token |
| POST | `/api/auth/2fa/disable` | Turn two-factor off: removes the stored second factor. Every other password session is signed out (`sessionsRevoked` in the response). Returns `{ ok: true, sessionsRevoked }` | `currentPassword`, `totpCode`. Signed-in session and CSRF token |
| POST | `/api/auth/2fa/cancel` | Abandon an in-progress setup started with `/api/auth/2fa/enable` and return to the signed-in session that started it (new `csrfToken`). 409 if the setup changed in the meantime | None (enrollment-scope session and its CSRF token) |
| POST | `/api/auth/2fa/recovery-codes/regenerate` | Issue a fresh recovery-code set, invalidating the old one | `currentPassword`, `totpCode` |
| GET | `/api/auth/discord/start` | Begin Discord sign-in (302 to Discord; sets the PKCE state cookie). With `?setup=1` (owner session required — the admin password comes first) the round-trip is *setup mode*: the callback captures identity + guild list for the wizard and mints no session | `setup` (query, optional) |
| GET | `/api/auth/discord/callback` | Discord redirects here; resolves the tier — the home server's owner is Owner, else the highest mapped role (or the owner allowlist when bootstrap is on); with a bot handoff configured the handoff is authoritative — applies the Discord-2FA gate, and sets the session cookie. Failures render an HTML page with a link back to sign-in and set no cookie | `code`, `state` (query) |
| GET | `/api/health` | Health check. Returns `{ok, app}` and never a version or build id. With `?build=<id>` it adds `match` (boolean): whether the answering process serves that build id (the value `dune console restart` and `reload` read from the container they just started). A build older than this change ignores the query and returns no `match`. One address gets 120 comparisons a minute; past that the answer is the plain `{ok, app}`. The restart script's own check sends `x-dune-restart-check: 1` from the host (a strict loopback peer, 127.0.0.1 or ::1, with no forwarding header; a LAN or container-network peer shares the per-address bucket) and has a bucket of its own, so a flood behind an undeclared local proxy cannot starve it | `build` (query, optional) |
| GET | `/api/setup/state` | Get setup completion state. The saved Discord sign-in settings are included only for callers with `settings:read` | None |
| POST | `/api/setup/preflight` | Run preflight checks | None |
| POST | `/api/setup/write-config` | Write setup config | `SERVER_IP?`, `SERVER_IP_MODE?`, `SERVER_TITLE?`, `SERVER_REGION?`, `HOST_DATACENTER_ID?` (letters, digits, dots and hyphens, max 253; 400 if invalid), `SERVER_PROVIDER?`, `STEAM_APP_ID?`, `BATTLEGROUP_ID?`. Other keys are ignored |
| POST | `/api/setup/save-token` | Save Funcom token | `token` (string, at least 20 characters) |
| POST | `/api/setup/init` | Initialize setup | None |
| GET | `/api/setup/tasks` | List background tasks | None |
| GET | `/api/setup/tasks/{id}` | Get task status | `id` (string) |
| GET | `/api/setup/tasks/{id}/stream` | Stream task output (SSE) | `id` (string) |
| GET | `/api/setup/community-stats` | Public numbers from the DuneDocker.app server directory for the setup wizard's welcome step: `{ available, total, counted, online, playersOnline, regions, featured[] (name, region, playersOnline, capacity; top 4 online by players), updatedAt, directoryUrl }`. Fetched server-side (`DUNE_PUBLIC_DIRECTORY_URL`, at most 20 pages of 100), cached 10 minutes; nothing about this host is sent. A failed fetch answers `{ available: false }` (or the last good answer) and is not retried for 2 minutes. Requires `setup:read` | None |

An API key refused by its scopes gets `403` with `{"error": "This API key is not permitted to use this endpoint.", "code": "api_key_scope", "action": "<action>"}`. A path with no action gets `403` with `{"error": "This endpoint does not exist or cannot be called with an API key.", "code": "api_key_unknown_route"}`. Refusals and rate-limit responses are audited; see [API Keys: Refused requests](api-keys.md#refused-requests).

Refused writes, sign-in blocks and logouts are audited too (`web-admin-audit.jsonl`). A failed sign-in is always `auth.login` with `ok: false` and a `reason` (`bad_password`, `rate_limited`, `totp_*`). A write refused for a missing session, a bad CSRF token, a missing permission or the admin-change limit is `request.refused` with `reason` and `status`. `auth.logout` names the signed-in `principal`. Every row carries `remote` (the connecting address) and, behind a trusted proxy, `client` (the forwarded address); refusal rows are written once per client, reason and minute, with separate budgets so that an attacker with many source addresses cannot hide a signed-in person's refusal: anonymous rows (no session, no known browser) are capped at 60 a minute in all and 5 a minute per address (an IPv6 /64 counts as one address), and identified rows (a valid session or known browser) at 60 a minute in all and 10 a minute per principal; a repeat row carries `suppressed` (how many were held back since the previous row), and a `request.refused.suppressed` row once a minute says how many more were held back by a cap, split into `identified` and `anonymous`. A refusal row stores the request path only, never the query string. Rows never hold a code, password or token.

**Changed action name:** a failed sign-in used to be `auth.login-failed`; it is now `auth.login` with `ok: false` and `reason: bad_password`. External alert or fail2ban rules that match `auth.login-failed` must match `auth.login` rows with `ok: false` instead.


---

## Server Operations

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/server/status` | Structured server status and command diagnostics | `raw?` (`0` omits legacy command output), `fresh?` (`1` skips cached snapshots) |
| GET | `/api/server/performance` | Performance snapshot (CPU, memory, disk) | None |
| GET | `/api/server/restart-history` | Recent restart rows (newest first, at most 100) and `lastBattlegroupRestart` | None |
| GET | `/api/server/readiness` | Service readiness check | `fresh?` (`1` skips cached snapshots) |
| GET | `/api/server/ports` | List service ports | None |
| GET | `/api/server/services` | List services and status | None |
| GET | `/api/server/doctor` | Run diagnostic check | None |
| POST | `/api/server/network-bind/fix` | Fix network binding issue | None |
| POST | `/api/server/storage/cleanup-images` | Clean unused Docker images across the host | `confirmation: "CLEAN UNUSED DOCKER IMAGES"` |
| POST | `/api/server/storage/cleanup-build-cache` | Clean Docker build cache | `confirmation: "CLEAN DOCKER BUILD CACHE"` |
| GET | `/api/server/storage/cleanup-schedule` | Read automatic Docker cleanup: `{ enabled, nextRunAt, lastRunAt, lastStatus (succeeded/failed/null), running, canConfigure }`. `canConfigure` says whether the caller holds `server:storage-cleanup`. While it runs, the two manual cleanup routes above return 409 | None |
| POST | `/api/server/storage/cleanup-schedule` | Enable or disable weekly cleanup of unused images and build cache across the host. Disabled by default; enabling schedules the first run a week out. Returns the same shape as the GET. 400 for a non-boolean `enabled` or a missing confirmation. Rate-limited and audited | `enabled` (boolean), `confirmation: "ENABLE AUTOMATIC DOCKER CLEANUP"` when enabling |
| POST | `/api/server/start` | Start server | None |
| POST | `/api/server/stop` | Stop server | None |
| POST | `/api/server/restart` | Restart all services | None |
| POST | `/api/server/restart-service` | Restart specific service | `service` (`postgres`, `rmq-admin`, `rmq-game`, `text-router`/`tr`, `director`/`bgd`, `gateway`/`sgw`, `survival`, `survival-1`, `overmap`, `orchestrator`, `autoscaler`, `coriolis`, or a `dune-server-<name>` container name; 400 otherwise) |
| POST | `/api/server/title` | Set server title | `title` (1-80 characters, no line breaks) |
| GET | `/api/server/local-ips` | List active LAN and VPN IPv4 choices and saved selection. Requires `server:write-credentials` (owner only; no API keys). | Returns `selected` (`auto` or IPv4) and `addresses` with `address` and `interface` |
| GET | `/api/server/private-network` | Read Tailscale state, game ports, saved address and game bindings. A managed identity can include an opaque `removalProof` and a `serverToken` availability flag. | Authenticated owner session with `server:write-credentials` only. No Console API keys. |
| POST | `/api/server/private-network` | Manage the optional Tailscale container. Owner and CSRF checks apply. | `action` accepts `install`, `start`, `connect`, `disconnect`, `remove` or `remove-device`. Local `remove` returns `removedIp` (last observed IP or null) in that response only. On HTTP finish manually in Tailscale. HTTPS-only `remove-device` takes the current `removalProof` and either `apiToken` or `useServerToken: true`. The server derives the device ID. Only `connect` can return a private login link. Never store or log request or response bodies; the audit log records the action only. See [Private Network](private-network.md). |
| POST | `/api/server/config` | Set server config | `title?` (as `/api/server/title`), `mode?` (`public` \| `local`). At least one is required. With `mode: "local"`, `localIp` accepts `"auto"` (default) or an assigned address from the list above. A title-only save preserves the selection. Sending `localIp` also requires `server:write-credentials`. |
| POST | `/api/server/funcom-token` | Save Funcom token and restart all services (returns 202 with a task) | `token` (string, at least 20 characters) |
| GET | `/api/server/funcom-token/check` | Check Funcom token validity | `since?` (query: log window such as `10m` or `2h`, or an ISO-8601 UTC timestamp; default `5m`, also used for invalid values) |
| GET | `/api/server/restart-schedule` | Get restart schedule status | None |
| POST | `/api/server/restart-schedule` | Save restart schedule | `enabled` (boolean; false disables and ignores the rest), `time?` (`HH:MM`, default `05:00`), `notifyMinutes?` (integer 1-1440, default 15) |
| GET | `/api/server/ip-change-restart` | Get IP change restart status | None |
| POST | `/api/server/ip-change-restart` | Save IP change restart config | `enabled`, `intervalMinutes?` (integer 1-1440, default 5), `notifyMinutes?` (integer 0-60, default 1) |
| POST | `/api/server/ip-change-restart/check` | Check for IP changes now | None |
| GET | `/api/server/restart-queue` | Get restart-queue settings, defaults, active state and battlegroup online count | `partitionId?`, `map?` (query; either scopes `playersOnline` to that map or partition; `battlegroupPlayersOnline` stays battlegroup-wide) |
| POST | `/api/server/restart-queue` | Save restart-queue settings (partial; merges onto the current settings) | `enabled?`, `defaultCountdownMinutes?` (1-1440), `broadcastCheckpoints?` (up to 12 values of 1-1440), `broadcastDurationSec?` (1-3600), `recoveryGraceMinutes?` (0-1440), `messages?` (`{battlegroup,map}.{title,body}`; title max 80, body max 500) |
| POST | `/api/server/restart-queue/cancel` | Cancel one active countdown | `id` |
| POST | `/api/server/restart-queue/restart-now` | Execute one queued restart immediately | `id` |
| GET | `/api/server/shutdown-protection` | Get shutdown protection status | None |
| POST | `/api/server/shutdown-protection` | Enable/disable shutdown protection | `enabled` (boolean) |
| POST | `/api/server/shutdown-protection/remove` | Remove shutdown protection | None |

When the Restart Queue is enabled, the restart routes above (`/api/server/restart`,
`/api/server/restart-service`, and the map/sietch restart paths) return
**`202 { queued: true, ... }`** when a restart is queued behind a countdown and
**`409 { queued: false, error }`** on a concurrency conflict; append
`?restartQueue=immediate` to force an immediate restart. See
[restart-queue.md](restart-queue.md).

### Structured Server Status

`GET /api/server/status` returns a stable, versioned object for integrations. Use `data` instead of parsing command output:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "data": {
    "summary": {
      "overall": "READY",
      "title": "My Dune Server",
      "region": "Europe",
      "mode": "public",
      "serverIp": "203.0.113.10",
      "battlegroup": "sh-example",
      "population": { "current": 4, "capacity": 60 }
    },
    "containers": [{ "name": "dune-postgres", "status": "Up 2 hours" }],
    "listeners": [{ "name": "Postgres localhost", "port": 15432, "protocol": "TCP", "status": "OK" }],
    "database": { "worldPartitions": 36 },
    "gameServers": [{ "map": "Survival_1", "status": "READY", "uptime": "Up 2 hours" }],
    "automation": { "autoscaler": "RUNNING", "autoUpdates": "DISABLED" },
    "rabbitmq": { "directorConnections": 1, "gameServerConnections": 2, "textRouterConnections": 1, "details": null },
    "fls": { "directorHeartbeat": "OK", "populationDeclaration": "OK", "maxCapacityDeclaration": "OK", "gatewayDbMonitoring": "OK" }
  }
}
```

Unavailable numeric and boolean values are `null`, and unavailable collections are empty arrays. `ok` reports whether the underlying status command completed successfully; health is reported separately in `data.summary.overall`. The legacy `operation`, `stdout`, `stderr`, and `exitCode` fields remain available for command diagnostics and backward compatibility. Add `?raw=0` to omit those legacy fields and return only the compact structured response. Status snapshots are cached briefly and refreshed in the background so frequent integration polling does not repeatedly block on the same host checks. Add `?fresh=1` to wait for a current reading instead. Responses carry `sampledAt`, when the command actually ran (a cached answer keeps its original time), and `fromCache`; both are absent when the command failed. Starting, stopping or restarting the Battlegroup discards cached snapshots. `/api/server/readiness` takes the same `fresh` parameter and returns the same two fields.

---

## Updates

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| POST | `/api/updates/check-game` | Check for game updates | `fresh?` (boolean) |
| POST | `/api/updates/apply-game` | Apply game updates | None |
| POST | `/api/updates/fix-steamcmd` | Fix SteamCMD issues | None |
| POST | `/api/updates/install-assets` | Install game files and images only, without touching the database | None |
| POST | `/api/console/reload` | Recreate the Console container so it reads a changed `.env` (no image rebuild) | None |
| GET | `/api/updates/qa/status` | QA Tester Login state for this browser session and the installed channel (`release` or `qa`) | `refresh?` (`1` re-checks with the QA service) |
| POST | `/api/updates/qa/login` | Start a Discord-gated QA Tester Login (device flow). Returns `requestId` and an `authorizeUrl` to open | None |
| POST | `/api/updates/qa/logout` | End this session's QA Tester Login | None |
| GET | `/api/updates/qa/build` | Latest QA pre-release build (`sha`, `ready`, `updateAvailable`, `commitsAheadOfRelease`). 403 unless the QA login is authorized | None |
| POST | `/api/updates/qa/apply` | Install the latest QA build as a task. 409 if the build has not passed all checks or is already installed | None |
| POST | `/api/updates/qa/reinstall-release` | Reinstall the public release (leave the QA channel) as a task. Needs an authorized QA login | None |
| GET | `/api/updates/stack-progress` | Progress of a running Console self-update; `consoleReplaced` is true once the Console process was replaced. 400 on a bad `runId` | `runId` (query, required UUID; 400 if missing or invalid), `startedAt?` (query, ISO timestamp of the task start) |
| POST | `/api/updates/check-stack` | Check for stack updates | None |
| POST | `/api/updates/apply-stack` | Apply stack updates | None |
| GET | `/api/updates/auto-game` | Get auto-update status | None |
| POST | `/api/updates/auto-game` | Save auto-update config | `confirmation: "SAVE AUTO GAME UPDATES"`, `enabled` (boolean; false disables and ignores the rest), `intervalMinutes?` (5-1440, default 60), `applyEnabled?` (default true), `notifyEnabled?` (default true), `notifyMinutes?` (1-12 unique descending minute marks of 1-1440, array or comma string; default `15,10,5,1`), `waitUntilEmpty?` (default false), `maxWaitMinutes?` (0-10080, default 360), `updateConsole?` (boolean, default false), `manageTanks?` (boolean, default false) |
| POST | `/api/updates/repair-runtime` | Repair runtime installation | None |

Successful game checks are cached for 30 minutes in
`runtime/generated/game-update-check.json`, including across Console restarts.
Authenticated browser requests may pass `fresh: true` to force a live Steam
query; API keys always use the shared cached path.

---

## Backups

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/backups` | List all backups | None |
| POST | `/api/backups/create` | Create new backup | None |
| POST | `/api/backups/restore` | Owner session only. A populated database is backed up before replacement. | `confirmRestore` (must be true), `backup` (string, filename), `identityMode?` (`adopt-backup` or `keep-current`) |
| GET | `/api/backups/{backup}/download` | Download backup archive (dump + metadata). API keys require explicit `backups:download-database`. Delegated browser users also need `backups:read` and an explicit download grant. | `backup` (string) |
| DELETE | `/api/backups/{backup}` | Delete backup | `backup` (string) |
| POST | `/api/backups/delete-all` | Delete all backups | None |
| POST | `/api/backups/delete-selected` | Delete the named database backups | `backups` (1-100 file names) |
| POST | `/api/backups/import-external` | Import external backup (owner session only) | multipart form: `backup`, `metadata` |
| GET | `/api/backups/system` | List encrypted system backups (archive + non-secret sidecar fields) | None |
| POST | `/api/backups/system/create` | Create an encrypted system backup (database + `.env` + `runtime/generated` + `runtime/secrets`). Requires `backups:create-system` | `passphrase` (string, 12-1024 chars, at least 5 different characters, no line breaks), **or** `useSavedPassphrase: true` to encrypt with the saved scheduled-backup passphrase (400 if none is saved). Set `includeDiagnosticLogs: true` to include archived game and container logs |
| GET | `/api/backups/system/auto` | Returns scheduled system backup status including `enabled`, `backupTime`, `intervalHours`, `keep`, `includeDiagnosticLogs`, `execution` (`image` or `host`), `timer`, `nextRun`, `lastRunAt`, `lastResult` (`success`, `skipped`, `failed` or `running`), `lastMessage`, `lastArchive`, `passphraseSaved`, `passphraseSavedAt`, `automaticCount` and `automaticBytes`. Requires `backups:read` | None |
| POST | `/api/backups/system/auto` | Save the scheduled system backup policy and install or remove its systemd timer. Enabling returns 400 when no passphrase is saved. Requires `backups:write-config` | `enabled` (boolean, false removes the timer), `time?` (`HH:MM`, default `04:30`), `intervalHours?` (integer 1–168, default 24), `keep?` (integer 1–365, default 7), `includeDiagnosticLogs?` (boolean, defaults to the saved value or false). A bare `{ "enabled": false }` keeps the saved policy |
| PUT | `/api/backups/system/passphrase` | Save or replace the passphrase scheduled backups encrypt with. Write-only: no route returns it. Replacing it does not re-encrypt older archives. 409 while a system backup or restore is running. Rate-limited (429). Requires `backups:set-system-passphrase` (Owner only) | `passphrase`, `passphraseConfirm` (must match; same rules as create). Returns `savedAt` and `replaced` |
| DELETE | `/api/backups/system/passphrase` | Remove the saved passphrase. 409 while scheduled system backups are on, or while a system backup or restore is running. Requires `backups:set-system-passphrase` (Owner only) | None. Returns `removed` |
| POST | `/api/backups/system/import` | Owner session only. Upload a system backup including the `.tar` the download produces, or a bare `.tar.gz.enc`. Body is the file itself, streamed to disk. Requires `backups:import-system` | `filename?` (query; a name is minted if absent or invalid), `onConflict?` (query: `overwrite` or `rename`; without it an existing name returns 409 with `conflict`); the body is the raw file |
| GET | `/api/backups/transfer/defaults` | Default source connection for the Server Transfer Import (`host`, `port`, `database`, `user`; overridable with `ADMIN_TRANSFER_SOURCE_*`). Never includes a password. Requires `backups:read` | None |
| POST | `/api/backups/transfer/analyze` | Read-only comparison of a source Dune server database (e.g. CubeCoders AMP) with this one: patch compatibility, players matched by FLS id (with transferable items, progression and a per-category `sync` preview for players that already exist here), bases with overlaps and a suggested overlap-free position, and what was already transferred from this source (`previousTransfer` on players and bases, from the transfer ledger; `sourceKey` identifies the source). Rate-limited. Requires `backups:import-transfer` (Owner only) | `source` (`host`, `port`, `database`, `user`, `password?`), `ssh?` (`host`, `port?` default 22, `user`, `password` or `privateKey`, `instance?`): reach a source on another host through an SSH tunnel; with `ssh`, `source.port` 0 reads `DUNE_PG_PORT` from the AMP instance. The response carries `connection` (mode, SSH host/user, AMP instance, database port; never the key) |
| POST | `/api/backups/transfer/apply` | Execute a transfer plan in one transaction. `plan.dryRun` defaults to `true` (everything rolled back); a real run takes a database safety backup first. 409 on patch mismatch, online target player, missing base owner, an online source character for `sync`, or a base already transferred from this source (`base_already_transferred`) without `repeat`. Every real run records players, items and bases in the transfer ledger. Requires `backups:import-transfer` (Owner only) | `source` and `ssh?` (as above), `plan` (`dryRun`, `players[]`: `fls`, `mode` `skip`/`create`/`merge`/`sync`, `merge` `{itemIds[], progression, specializations, buildingSets}`, `sync` `{categories[]}` (defaults to `progression`, `research`, `recipes`, `customizations`, `journeys`, `mapAreas`, `lore`, `dialogue`, `tutorials`, `factions`, `specializations`, `buildingSets`, `currency`, `lessons`. Include `items` explicitly to copy inventory); `bases[]`: `totemId`, `owner` `player`/`unassigned`, `placement` `world`/`backup`, `repeat?`), `allowVersionMismatch?` |
| GET | `/api/backups/system/{name}/download` | Download a system backup as one uncompressed `.tar` holding the encrypted archive and its `.yaml` sidecar. Add `?raw=1` for the bare archive, or name the sidecar directly to fetch it alone. Streamed, never buffered. Requires `backups:download-system` | `name` (string), `raw` (optional) |
| DELETE | `/api/backups/system/{name}` | Delete a system backup and its `.yaml` sidecar. Requires `backups:delete-system` | `name` (string) |
| POST | `/api/backups/system/delete-selected` | Delete the named system backups. Requires `backups:delete-system` | `backups` (string array) |
| POST | `/api/backups/system/delete-all` | Delete every system backup. Requires `backups:delete-system` | None |
| POST | `/api/backups/system/{name}/restore` | Owner session only. Restore a system backup including database, `.env`, `runtime/generated`, `runtime/secrets`. Dry run unless `apply` is set. **An apply is refused with 409 unless the same caller has successfully previewed this archive** (see below). Does not restart the stack. Requires `backups:restore-system` | `name` (string), `passphrase` (12-1024 chars), `apply` (optional), `identityMode` (optional: `adopt-backup` or `keep-current`), `auditLogMode` (optional: `adopt-backup` or `keep-current`) |
| GET | `/api/backups/auto` | Get auto-backup status | None |
| POST | `/api/backups/auto` | Save auto-backup config | `enabled` (boolean; false disables and ignores the rest), `time?` (`HH:MM`, default `05:00`), `retentionDays?` (integer 0-3650, default 0 = no limit), `intervalHours?` (integer 1-168, default 24) |

See [database-backups.md](database-backups.md) for the difference between a plain
backup and a system backup, the passphrase and Battlegroup-identity rules the
`system/*` and `restore` routes above enforce, and how to move an archive to a
new host. Its [Scheduled system backups](database-backups.md#scheduled-system-backups)
section covers the `system/auto` and `system/passphrase` routes.

### Preview before apply is enforced by the API

A system restore replaces `.env`, `runtime/secrets/`, `runtime/generated/` and the
database. `apply` is therefore refused with **409** unless the *same* caller has
already run a preview of that archive that **succeeded**:

- Send the restore with `apply` omitted (or false) and wait for the task to
  finish. A preview that fails authorizes nothing.
- Then send it again with `apply: true`.

The preview is remembered against the calling session or API key, the archive's
name, and a hash of the archive's bytes. An apply is refused when the archive
changed after the preview (409, "changed after it was previewed"), when the
preview has expired (409, "expired"), or when it was another caller who
previewed. A successful restore consumes the preview, so a repeated apply needs
a fresh one; a *failed* restore does not, so a retry does not need one.

`identityMode` and `auditLogMode` may be chosen at apply time even when the
preview did not carry them — the preview is what reveals that a choice is
needed. Changing an answer the preview already carried is refused.

The window is `ADMIN_RESTORE_PREVIEW_TTL_MS` (default 15 minutes, floor 1 minute,
ceiling 2 hours). Previews are held in memory, so restarting the console clears
them.

---

## Players

### Listing & Search

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/players` | List players (paginated). Set `recentOnly=1` to keep online players and hide offline players beyond the configured inactivity threshold. | `q?`, `page?`, `pageSize?` (1-200, default 50), `status?` (`all`, `online`, `offline`, or `banned`), `sortColumn?`, `sortDirection?`, `recentOnly?` (`1`) |
| GET | `/api/players/list-settings` | Read the Active Players visibility threshold (`null`/Never by default), whether the session may change it, and `pvpVisible`/`reason` | None |
| POST | `/api/players/list-settings` | Change the inactivity threshold; `null` means Never | `inactiveWeeks` (whole number from 1 to 8, or `null`) |
| GET | `/api/players/online` | List currently online players | `page?`, `pageSize?` |
| GET | `/api/players/search` | Search players by name/ID | `q?` (query param; omitted lists the first page of all players) |
| GET | `/api/players/deleted-characters` | List deleted characters holding bases or vehicles, plus unattributed orphaned assets. See [deleted-characters.md](deleted-characters.md) | None |
| GET | `/api/players/combat` | Read recorded combat statistics and recent PvP kills. API keys require `players:read`; browser access uses the existing Console login. | `controllerId?` (positive signed-bigint player controller ID), `leaderboardLimit?`, `killsLimit?` (`10`, `20`, `50`, or `all`) |

The Players → PvP view and each player's Combat tab use this endpoint. The Console captures available native type-0 death events every 30 seconds into its own `dune_console_combat` history tables. It does not modify game tables. Type-5 kill notifications are not counted again. Distinct attacker/victim Player deaths count toward PvP K/D; self-deaths, known non-player causes and unclassified deaths have separate counters. K/D is `null` when there are no PvP deaths.

Players hides the PvP view when every configured partition is confirmed PvE and no recorded PvP history exists. This includes all sietches and Deep Desert, using the existing configuration resolver. Unknown/conflicting modes, configuration drift, or retained PvP history keep the view available. Visibility is refreshed each minute; individual character Combat tabs remain available for other death statistics.

The response includes `supported`, recorder `status`/`reason`, `recordingStartedAt`, `recordedSince`, `lastCapturedAt`, `selfOnly`, `leaderboard` and `recentKills`. The Console defaults to ten rows in each panel, with independent selectors for 10, 20, 50 or All. API calls omitting the limit parameters retain the original defaults of 100 players and 50 kills. `all` returns every available recorded entry in that panel, including entries beyond the old caps, within the existing query timeout. Invalid sizes return HTTP 400. Rows are keyed by controller ID, not character name. History survives native actor/event deletion once captured, but events removed before collection cannot be recovered. These totals describe available recorded history, not lifetime statistics. No weapon attribution is inferred.

Player rows include `total_playtime_seconds`. The console samples `player_state.online_status` every 10 seconds and persists completed session time in `dune.console_player_playtime`; the currently active session is included from `last_login_time`. Tracking begins when this console version first runs, so time from older completed sessions cannot be reconstructed.

### Player Profile & Data

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/players/{playerId}` | Get player profile summary | `playerId` |
| GET | `/api/players/{playerId}/inventory` | Get player inventory items — backpack, character gear, loadout, and unique-gear schematics (emote containers excluded), each row tagged with `inventory_type` | `playerId` |
| GET | `/api/players/{playerId}/vehicles` | Get vehicles owned by or shared with the player, including the player's access relationship. Returns at most 200 rows, including the character's own vehicles in Vehicle Backup and Stored for Recovery (matched through the stored-vehicle tables, because the game clears their roster); each row carries `lifecycle_state` and `stored_at` (recovery vehicles only). Optional `?access=owner\|coowner` narrows the list: `owner` is a vehicle the player's account owns, where they hold roster rank 1, or that is stored for their character; `coowner` is roster rank 2 on a vehicle their account does not own (default and any other value: all roster ranks; guild/public piece access is not per-player and is never listed). The filter narrows what is returned; it is not an authorization control, and `players:read` still gates the route | `playerId` |
| GET | `/api/players/{playerId}/bases` | List the bases the player holds a roster rank on (one request, capped at 5,000 rows), with the player's access relationship. Optional `?access=owner\|coowner` narrows to rank 1 / rank 2 (default and any other value: all roster ranks; guild/public access is per-piece, so it is not listed here), and the totals follow the filter. Also accepts `q`, `sortColumn`, `sortDirection` | `playerId`, `q?`, `access?` (`owner` or `coowner`), `sortColumn?`, `sortDirection?` |
| GET | `/api/players/{playerId}/currency` | Get player currency totals | `playerId` |
| GET | `/api/players/{playerId}/solaris-coin` | Get Solaris Coin total | `playerId` |
| GET | `/api/players/{playerId}/processed-ice` | Get Processed Ice total (game 1.6.0 item currency, stacks held in the player's inventories) | `playerId` |
| GET | `/api/players/{playerId}/factions` | Get faction reputation | `playerId` |
| GET | `/api/players/{playerId}/intel` | Get intel data | `playerId` |
| GET | `/api/players/{playerId}/specs` | Get skill specializations. Each `skillModules` row carries the raw `skill_points_spent` (the game stores a cumulative point *cost*, not a rank) plus `max_level` from the catalog and the `level` resolved against that module's `pointLadder` in `runtime/data/admin-skill-modules.json` — read `level` for the rank. Each track row also carries `keystones`: `[{ name, owned }]`, the track's keystones by their own name and whether the character owns them (the counts `keystone_count` and `keystone_total` come from the same list; an empty list when the keystone tables are absent) | `playerId` |
| GET | `/api/players/{playerId}/landsraad` | Read-only Landsraad standing of one character for the current term: per house task their contribution, which reward tiers it reached, house rewards still pending for them and whether the one-time house swatch is held. See [Player Landsraad standing](#player-landsraad-standing). Needs only `players:read` (not `landsraad:read`), so a read-only API key with `players:read` can call it, for any character | `playerId` |
| GET | `/api/players/{playerId}/position` | Get player position on map | `playerId` |
| GET | `/api/players/{playerId}/progression` | Get level and progression | `playerId` |
| GET | `/api/players/{playerId}/vitals` | Get health, hydration, addiction, Sunstroke (`heatExhaustion` of `maxHeatExhaustion`, `sunstroke` flag) and Frostbite (`coldLevel` of `maxColdLevel`, `frostbiteStacks` (the game's persisted Frostbite stack count, see the note below), `frostbiteStage` 0 to 3 with `frostbiteStageName`, `frostbiteThresholds` 0.33 and 0.7 of the bar). The cold values are `null` when the save holds none (it is not yet confirmed that the game saves the cold bar at all), and then the maximum is `null` too. With a value, `maxColdLevel` is 100 and `maxColdLevelEstimated` is true when the save has no maximum. `frostbiteStage` is derived from the current bar, not read from saved state; `frostbiteStacks` is a separate saved counter and is not the source of the stage; it is read independently of the cold fields, so it can be a number while they are `null`. Stages 1 and 2 are the game's two debuff tiers; stage 3 (health loss) is taken to start at a full bar (inferred) | `playerId` |
| GET | `/api/players/{playerId}/dungeons` | List the dungeon runs the player took part in, from `dune.dungeon_completion` and `dune.dungeon_completion_players` (whose `player_id` is the Player Controller id). Returns `{ totalRuns, truncated, runs: [{ completionId, dungeonId, difficulty, durationMs, playerCount, party: [{ controllerId, actorId, characterName }] }] }`, newest first, at most 500 runs (`truncated` is true when there are more). The game stores no completion time, so order is by `completionId`. `difficulty` is the raw game integer. When either table is missing it returns `{ capabilities: { dungeons: false }, rows: [], reason }` instead. For every run on the server, see [Dungeons](#dungeons) | `playerId` |
| GET | `/api/players/{playerId}/crafting-recipes` | Get unlocked recipes | `playerId` |
| GET | `/api/players/{playerId}/research-items` | Get research progress: `rows` (one per research entry the character has), `tabInfo` and `tabEntries` (the Water Discipline tab, see [Research and the Water Discipline tab](#research-and-the-water-discipline-tab)) and `capabilities`. Each row carries `itemKey`, `displayName`, `category`, `productGroup`, `type` (`Recipe`, `Building` or `Group`), `tab`, `stackOf`, `unlockedState`, `unlocked`, `researchPurchased`, `unlockKind`, `unlockId`, `unlockMaterialized`, `needsUnlockRepair`, `locked` (the game keeps the entry locked, on this character or on any other, or through its group) and `actionable` | `playerId` |
| GET | `/api/players/{playerId}/journey` | Get journey progress, read-only contract rows and the detected server build when it differs from the catalog | `playerId` |
| GET | `/api/players/{playerId}/events` | Get player events | `playerId` (unsupported) |
| GET | `/api/players/{playerId}/stats` | Get player stats | `playerId` (unsupported) |
| GET | `/api/players/{playerId}/history` | Get player history | `playerId` (unsupported) |
| GET | `/api/players/{playerId}/teleport-destinations` | Safe teleport destinations for this player: other players and bases in the player's current partition | `playerId` |
| GET | `/api/players/{playerId}/building-unlocks` | Building Sets catalog with the player's per-set status, plus `capabilities`. Rows with `readOnly: true` are experimental previews with status `Unknown`. Exclude them from grant controls. | `playerId` |
| GET | `/api/players/{playerId}/character-recovery` | Deleted-character recovery candidates for the account, and whether the player is online | `playerId` |

`frostbiteStacks` in the vitals response is the game's persisted Frostbite stack count, read from the saved key path `ColdnessLevelActorComponent.m_PersistedFrostbiteStackCount`. That key was observed in the saved properties of real player characters on one production deployment (3 of 108 player-character actors, stored as a JSON number, value 0 on all three); a non-zero count has not yet been observed. Only a plain decimal whole number from 0 up to 999,999,999 is read (so `3.0`, a negative number or a longer number is not), and `null` means the save has no value or it could not be parsed, while `0` means a saved zero.

#### Player Landsraad standing

`GET /api/players/{playerId}/landsraad` never writes. `playerId` is the actor id, like the sibling routes; the console resolves it to the Player Controller id, which keys `dune.landsraad_task_player_contributions`, `dune.landsraad_house_rewards` and `dune.landsraad_player_one_time_house_rewards`. Only that character's rows are read and the answer carries no other player's id or amount. The optional tables, and the columns that differ between builds, are probed first; a build without one leaves the matching `capabilities` flag `false` instead of failing, and so does an optional reward table whose columns do not have the expected types (that section is skipped, the rest of the answer is still returned). The route needs only `players:read`, so a key with `players:read` and without `landsraad:read` can read every character's standing; a portal that shows a person only their own standing has to map identity itself. A character with no Player Controller row has no per-character data: `contribution` is `0`, the reward lists are empty and `capabilities.playerContributions`, `capabilities.pendingRewards` and `capabilities.oneTimeRewards` are `false` (so `oneTimeSwatchStatus` and `oneTimeSwatchHeld` are `null`); that is "unknown", not the same as having contributed nothing. Without `dune.landsraad_decree_term` or `dune.landsraad_tasks` the answer is `{ "capabilities": { "landsraad": false }, "rows": [], "reason": "...", "term": null, "tasks": [] }` (`term` and `tasks` are there so a caller can read `tasks` without checking the shape first). Check `capabilities.landsraad` first: that answer has no `player` object. While a capability is `false`, the numbers and lists it covers are zero values that mean "unknown"; the `oneTimeSwatch*` fields use `null` for that (`capabilities.oneTimeRewards` can be `true` while `oneTimeSwatchStatus` and `oneTimeSwatchHeld` are `null`, when one of the swatch reads failed). Errors use the console's usual `{ "supported": false, "error": "...", "reason": "..." }` body: `404` for an unknown id or an id that is not a character, `401` without an API key, `403` for a key without the `players:read` scope, `503` when PostgreSQL is unavailable; a non-numeric id is rejected as `Invalid player id` with status `500`, as on the sibling player routes. The id is resolved first, so an unknown or non-numeric id is rejected as above even on a build without the Landsraad tables; there, a valid id gets the unsupported answer with status `200`.

```json
{
  "capabilities": { "landsraad": true, "playerContributions": true, "rewardTiers": true, "pendingRewards": true, "oneTimeRewards": true },
  "player": { "actorId": 1001 },
  "term": { "termId": "7", "startTime": "2026-12-01 ...", "endTime": "2026-12-08 ..." },
  "tasks": [
    {
      "taskId": "41", "boardIndex": 0, "houseName": "DA_HouseAlexin", "displayName": "Alexin",
      "goalAmount": 8000, "completed": true, "winningFaction": "Atreides",
      "contribution": 3500.5,
      "tiers": [ { "threshold": 1000, "templateId": "TierA", "amount": 1, "reached": true } ],
      "pendingRewards": [ { "templateId": "Pending", "amount": 4, "lastUpdated": "2026-12-01 ..." } ],
      "oneTimeSwatch": { "templateId": "Alexin_Placeables_Swatch", "threshold": 14000, "amount": 1 },
      "oneTimeSwatchStatus": "pending", "oneTimeSwatchHeld": true, "oneTimeSwatchTermId": null
    }
  ]
}
```

- `term` is the newest row of `dune.landsraad_decree_term` (`null` between terms, with `tasks: []`; the `capabilities` flags other than `landsraad` are all `false` then, because nothing else is read, so every flag that depends on a term reads `false` and is not meaningful while `term` is `null`); `termId` is a string; `startTime`/`endTime` are Postgres timestamp text or `null`.
- `contribution` is a number, the column's value as stored (summed per task for the current term), not scaled by the console, `0` when the character has no row for the task. `tiers` lists the task's reward tiers from `dune.landsraad_task_rewards` in ascending `threshold` order; `reached` is `contribution >= threshold`. While `capabilities.playerContributions` is `false`, `contribution` is `0` and `reached` is computed from that `0`, so `reached` is not meaningful: `false` means "unknown", not "not reached". The contribution and tier reads are each skipped (capability `false`, the rest of the answer still returned) when their columns are missing or the query fails.
- `pendingRewards` are the character's `dune.landsraad_house_rewards` rows for the task's house with `amount > 0` (the game sets 0 once collected), so it is `[]` when nothing waits. The house's one-time swatch row is left out of this list (it is reported by the `oneTimeSwatch*` fields), so the two never double-count. They are keyed by house, not by term, and the single-player game database defines `landsraad_tasks` as unique per `(term_id, house_name)`, so each task lists its own house's rows; a row left over from an earlier term for the same house is listed under the current term's task. Not read (`capabilities.pendingRewards: false`, and `pendingRewards: []` then means "unknown", not "nothing waits") when the table or one of its columns (`player_id`, `house_name`, `template_id`, `amount`) is missing, the character has no Player Controller row, the read fails, or the swatch template is unknown (neither the swatch definition nor the swatch-state read worked, so the swatch row cannot be left out of the list).
- The one-time house swatch is read from two places, because installs differ: `dune.landsraad_player_one_time_house_rewards` (a row per character and house once awarded) and the character's `dune.landsraad_house_rewards` row whose template is the house's swatch template in `dune.landsraad_one_time_house_rewards`. On some installs the first table stays empty while the second shows the swatch, so the second is the more reliable one.
  - `oneTimeSwatch` is the house's swatch definition `{ templateId: string, threshold: number, amount: number }` or `null`. `null` means either that the house has no swatch or that the definition table is absent or could not be read, so it does not by itself say the house has none; the status and held fields below say whether the swatch is known.
  - `oneTimeSwatchStatus` is `"pending"` (a reward row with `amount > 0`: delivered, not yet collected), `"collected"` (a reward row with `amount` 0, or the one-time table records the house for the character and no reward row is waiting) or `"none"` (every source that exists on the build was read and neither has the house; also the answer for a house that has no swatch, which `oneTimeSwatch: null` tells apart only while every source and the definition were read); `null` (cannot tell) when neither source exists, the character has no Player Controller row, or a source, the swatch definition or the reward-row source (`dune.landsraad_house_rewards`) exists but could not be read, so a held swatch is never reported as `"none"`. A pending row wins over a collected one.
  - `oneTimeSwatchHeld` is `true` when the swatch was awarded to the character (a one-time row exists, or the status is `pending` or `collected`), `false` when the sources were read and held nothing, and `null` when that cannot be told (the same cases as a `null` status).
  - `oneTimeSwatchTermId` is the newest term id (string) from the one-time table, or `null` (always `null` where that table is empty).

### Player Mutations (Item/XP/Skills)

**Storage targets.** Both Storage Give and Fill check the actor inside the write transaction. Use a built Storage container that has an owner and resolves to a base, or a vehicle. Other inventories are refused before insertion.

**Inventory edits.** Player inventory rows expose `takes_grade` and `takes_durability`. A null flag means the Console has no rule for that item. Player and generic item updates reject new grades outside 0 to 5, nonzero grades on ineligible items, new durability on non-wearing items and increases to stored durability limits. An unchanged legacy value may stay. A grade can be cleared to 0.

**Give Item compatibility.** Player, Storage, base Give, Fill, batch and Add accept integer `quality` values from 0 to 5. Storage, base Give, Fill and batch now reject values above 5. Catalog rows expose `takesGrade`. When it is false, a valid nonzero grade becomes 0 and the result includes `gradeIgnored` and `gradeNote`. Batch grants report this per item. Unknown IDs keep the old grade behavior where supported. Existing rows are unchanged.

**Player capacity.** Before sending any items the Console checks combined stack and volume demand against the player's stored backpack limits. A nonpositive limit disables that dimension. Unknown item volumes do not consume the calculated volume allowance. Live commands cannot reserve capacity while the game changes the inventory.

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| POST | `/api/players/{playerId}/give-item` | Give item by name | `itemName`, `quantity?` (integer 1-1000000, default 1), `quality?` or `grade?` (integer 0-5), `augments?` (array, max 20; player must be offline), `augmentQuality?` (integer 1-5, default 1) |
| POST | `/api/players/{playerId}/give-items` | Give multiple items | `items[]` (1-25 entries, each as give-item or give-item-id), `historyScope?` (`admin-tools` records Admin Tools history), `historyFriendly?` (history label). Without `items` the legacy bundle grant runs, taking `template?` (only `scout-ornithopter-mk6`). A capacity refusal returns 400 with an empty results array. An invalid entry also identifies its index. Database-only sets roll back together. Live command failures can return 207 with individual results |
| POST | `/api/players/{playerId}/give-item-id` | Give item by template ID | `itemId`, `quantity?` (integer 1-1000000, default 1), `quality?` or `grade?` (integer 0-5), `augments?` (array, max 20; player must be offline), `augmentQuality?` (integer 1-5, default 1) |
| POST | `/api/players/{playerId}/add-xp` | Add XP | `amount` (integer 1-100000000) |
| POST | `/api/players/{playerId}/set-skill-points` | Set skill points | `points` (integer 0-100000; player must be online, else 409) |
| POST | `/api/players/{playerId}/set-skill-module` | Set skill module | `module` (slug-like value `[A-Za-z0-9_./:-]` up to 200 characters, or free text up to 120 characters), `level` (integer 0-100); player must be online, else 409 |
| POST | `/api/players/{playerId}/refill-water` | Refill hydration | `amount?` (integer 1-1000000000, default 1000000) |
| GET | `/api/players/{playerId}/customizations` | Cosmetic catalog and current status. Exclude `readOnly` rows and groups from grant actions. A row is `Unlocked` when the character's customization library holds every id the cosmetic unlocks (unlocked in this character, not an account entitlement); the answer also carries `libraryAvailable` (false when the character has no library or none of its entries can be read) and `libraryCount` (distinct lower-cased ids), and `capabilities.customizationOwnership` stays false (see [customization-unlocks.md](customization-unlocks.md)). Errors: `400` for a malformed player id, `404` for a player that does not exist, `5xx` for a database or server fault | `playerId` |
| POST | `/api/players/{playerId}/customizations/grant` | Grant a cosmetic or set. The `december-2026` group requires world build 2205802 or later and all 38 mappings. Use the IDs from the Customizations response. A cosmetic with a pending token is always skipped (`status: "Pending"`, `skipped: true`); a group grant also skips a cosmetic the character's library already holds (`status: "Unlocked"`, `skipped: true`); a grant by `itemId` still delivers an Unlocked one that has no pending token (API only: the Customizations tab does not offer it) | `itemId` or `groupId` (`all` grants every group), `confirmation: "GRANT CUSTOMIZATIONS"` |
| GET | `/api/players/{playerId}/appearance` | Read-only: helmet and Eyes of Ibad toggles and the armor variant and dye of each worn and loadout piece. See [Appearance](#appearance-read-only-routes-for-players-vehicles-and-bases) | `playerId` |

Name lookup (`itemName`, here and in the other give-item routes and in
`runtime/scripts/dune admin grant-item`) matches the catalog display name,
ignoring case. When several catalog rows carry the name, the lookup picks the
one that is the same item listed twice, then the row whose id is exactly the
text sent, then the only row that is not a schematic. Otherwise the request
fails with `Ambiguous item name`, listing the matching ids, and the caller
repeats it with `itemId`. A straight and a typographic apostrophe are the same
character in a name (`Smuggler's Stillsuit Boots` finds the row the game spells
with `U+2019`), in the API and in the command line alike. Names are not aliased:
after the game renames an item, the old name stops resolving. Scripts should send
`itemId`. A Care Package item saved by name only is checked against the catalog
before delivery: if its name no longer resolves, that item fails with a message
that gives the new name where `runtime/data/item-renames.json` knows the rename;
the rest of the package is still delivered, and a package in which every item
fails sends no welcome message. A name that still resolves, but now belongs to a
different item than it did before a rename, is delivered with a warning in the
grant row.

The Halloween 2026 set contains the Derelict Recovery Suit, both plague doctor
mask variants, and the Halloween swatch. These four entries unlock directly in
the character's customization list and require the player to be fully offline.
They report `Unlocked`; repeated requests preserve the existing list and skip
duplicates. Other sets retain their inventory-token delivery and entitlement
requirements. The response separates `unlocked` from `delivered` and
`requested`; per-entry `ownershipVerified` applies only to direct event unlocks.
These customization IDs are excluded from the general inventory catalog.

A catalog row may carry `grantId`, the id the game's item tables use when it
differs from the row's `id`. The one row that does is Desert Mechanic Set 02:
its `id` is `MTX_Neut_DesertMechanicSet02_Patent`, the key of the game's building
unlock data (which is spelled without the underscore before `02`), and its
`grantId` is `MTX_Neut_DesertMechanicSet_02_Patent`, the only spelling the game has
as an item. The Building Sets list, the ownership status and the research lock use
the row `id`; every give, fill, Care Package and `dune admin grant-item` hands the
game the `grantId`. A request that sends either spelling, or the name, finds the
same row, so callers and saved Care Packages that used the old id keep working. A
resolved item then reports `itemId` (what is given) and `catalogId` (the row id).

### Appearance (read-only routes for players, vehicles and bases)

What an entity looks like right now, per entity. Read-only: no write action and no schema change. Added for third-party tools; the data is in the game database and had no route before. In this section, "swatch" is the game's name for a dye.

| Entity | Route | Scope | Returns |
|---|---|---|---|
| Player | `GET /api/players/{playerId}/appearance` | `players:read` | `helmetShown`, `eyesOfIbadVisible`, `worn[]` of `{ source, template, variant, swatch }` |
| Vehicle | `GET /api/vehicles/{vehicleId}/appearance` | `vehicles:read` | `look` (paint), `partDyes[]` of `{ swatch, parts }` |
| Base | `GET /api/bases/{baseId}/appearance` | `bases:read` | `dyed[]` of `{ name, swatch, count }`, `dyes[]` of `{ swatch, count }`, `dyedTruncated`, `dyesTruncated`, `stored` |

`{playerId}` is the player's numeric character id, the one `GET /api/players` returns as `actor_id`, as on the other player routes. The 16-character hex id is not accepted here (`400`).

**Not the same as `customizations`.** `GET /api/players/{playerId}/customizations` (plural) is the grant tool's route: the catalog of cosmetics that can be granted, with a status per item. It answers "what could be granted and what is held". The `appearance` routes answer "what is applied now". They are separate routes on purpose, so clients and policies cannot mistake one for the other.

**Answer shape (all three).** A resolvable entity always answers `200` with `{ capabilities, capabilityReasons?, ...sections }`. `capabilities.<section>` is a boolean per section: `true` when the tables and columns the section reads exist on this game database. A `false` section is left out of the body entirely (never `null`, never `[]`) and has a reason in `capabilityReasons`. A `true` section may carry a reason when its source is degraded (for example a stored vehicle whose stored record has no look column, or a base whose pieces cannot be found). `null` means "supported, nothing applied"; an empty array means "supported, nothing to list". A client can therefore tell "this database cannot say" (flag `false`), "nothing applied" (`null` or `[]`) and "the read failed" (a non-200 answer) apart.

| State | Answer |
|---|---|
| Supported, with a value | `200`, the value |
| Supported, nothing applied | `200`, `null` (or `[]`) |
| Section not supported by this database | `200`, flag `false`, section omitted, reason given |
| Unknown id, or an id of another kind (a player id on the vehicle route and so on) | `404`, the same body for both |
| Malformed id (not a plain positive number, or whitespace or a leading zero around it) | `400` |
| Database too slow, restoring, restarting or out of connections | `503` with `retry-after` (5 seconds after a timeout, 10 when the database is away) |
| Too many appearance requests at once | `503` with `retry-after: 2` |
| Any other failure | `500` with a fixed message (never database text, never reported as "unsupported") |

Error bodies are `{ "error": "<fixed text>" }`. Every answer the route itself produces (200, 400, 404, 500 and 503) carries `cache-control: private, no-store`. Answers produced before the route runs (`401`, `403`, `429`, and the `404` for a method other than `GET`) do not carry it. If both tables a section needs are missing from the database, any well-formed id answers `200` with the flags `false`, so a `200` there does not prove the entity exists.

**Fields.**

- `helmetShown` and `eyesOfIbadVisible` are booleans, or `null` when the game has not recorded the flag for this character.
- `worn[]` lists the equipped items and the loadout items of the character: `source` is `worn` (the equipped-items inventory) or `loadout` (the character's loadout inventory); it says which inventory the item came from, and the data carries no equipment slot name, so a client that needs one maps it from `template`. `template` is the item's content name (`null` if it is not a usable name); `variant` and `swatch` are `null` when nothing is applied or the stored value is not a usable name. Order: worn before loadout, then by position. At most 200 entries; there is no truncation flag because a character cannot wear that many.
- `look` is the vehicle's paint (`null` for "None" or when none is stored). `partDyes[]` counts parts per dye, biggest first then by name; undyed parts are not listed; at most 100 entries (no truncation flag; a vehicle has far fewer parts).
- `dyed[]` groups dyed placeables by building type and dye. `name` is the building type, with `Unknown Building` as the fallback. `dyes[]` counts placeables per dye over the whole base. Both lists are ordered biggest first, then by name in byte order. The limits are 500 `dyed` groups and 100 `dyes`. The corresponding truncation flags indicate when those limits are reached. `dyes` counts include placeables from groups omitted from `dyed`. `stored` is `true` when the base has been picked up. Counts exclude holograms and the base's totem. `stored`, `dyedTruncated` and `dyesTruncated` are absent when the sections are unsupported.
- A base with an unresolved link to its placeables returns empty lists and a reason. A linked base with zero dyed placeables returns `dyed: []`.

Examples (the values are illustrative; they are item and dye names of the kind the game uses):

```json
{
  "capabilities": { "helmetShown": true, "eyesOfIbadVisible": false, "worn": true },
  "helmetShown": true,
  "eyesOfIbadVisible": false,
  "worn": [
    { "source": "worn", "template": "Stillsuit_Chest_T2", "variant": "MTX_Atre_CaladanTrenchcoat_Top", "swatch": "StillSCharDyepackWydras" },
    { "source": "loadout", "template": "Sword_T3", "variant": null, "swatch": null }
  ]
}
```

```json
{
  "capabilities": { "look": true, "partDyes": true },
  "look": "MTX_Buggy_Nomad",
  "partDyes": [{ "swatch": "VehicleDyeSand", "parts": 2 }, { "swatch": "VehicleDyeRed", "parts": 1 }]
}
```

```json
{
  "capabilities": { "dyed": true, "dyes": true },
  "dyed": [{ "name": "Fabricator_Placeable", "swatch": "PlaceableDyePackAtreides", "count": 2 }],
  "dyedTruncated": false,
  "dyes": [{ "swatch": "PlaceableDyePackAtreides", "count": 2 }],
  "dyesTruncated": false,
  "stored": false
}
```

A section the database cannot supply (the flag is `false`, the section is left out):

```json
{
  "capabilities": { "look": false, "partDyes": true },
  "capabilityReasons": { "look": "Not available on this game database: missing dune.actors.class" },
  "partDyes": []
}
```

```json
{ "error": "Not found" }
```

**Values** are raw game content names (variant, swatch, look, template, building type). They are not display names and are not promised stable across game patches. A content name is letters, digits and `._:-`, in up to four words separated by single spaces (some dye names are spaced, for example `Watershippers Global`); a value that does not look like one is answered as `null` (or as `Unknown Building` for a building type); the routes never carry an actor, row, account, controller or permission id, an owner or character name, player-entered text or a coordinate. `capabilityReasons` names the missing table or column, which tells an operator what the database lacks.

**Access.** The scope is the only gate: a key holding `players:read`, `vehicles:read` or `bases:read` (at the Read level or listing the action), and a Console role that holds those read actions, reads these routes for every player, vehicle and base on the deployment, as it does the sibling read routes; there is no per-entity ownership rule.

**Upgrade note.** Existing keys and roles that already hold those read scopes gain these routes when the Console is updated. Review which third-party keys hold them.

Only `GET` is served. Other methods on these paths reach no handler: they answer `404`, or `403` for a key or session that may not use that method. `HEAD` and `OPTIONS` are not supported and no CORS headers are sent, so a browser on another origin cannot call these routes; use them from a server. There is no addon-bridge method.

**Limits.**

- The data reads of each answer run in one read-only snapshot with a 5 second statement timeout. The limit is per statement and an answer runs several, so a slow database can take longer than 5 seconds overall; the existence and capability checks that come first run as ordinary reads under the Console's normal 15 second query limit.
- At most 4 appearance answers run at once, 32 more wait for a slot for up to 10 seconds, and further requests (and any that wait longer) are turned away with `503` and `retry-after: 2`, so a burst cannot use up the database connections the rest of the Console shares. A malformed id is answered `400` without taking a place in this queue, and a base answer that is cached or already being read does not take one either.
- The base route filters placeables to the requested base before reading their actor appearances. It groups them in SQL and can return a cached answer up to 30 seconds old by default. Cached answers are cleared during a database restore and when the Console reconnects to the database. HTTP responses use `no-store`.
- Two optional environment variables: `ADMIN_APPEARANCE_BASE_CACHE_MS` (the cache lifetime, default `30000`, `0` turns the cache off, held to at most `300000`; a value that is not a number falls back to the default; the cache is also off while `DUNE_SCHEMA_CACHE_TTL_MS` is `0`) and `ADMIN_APPEARANCE_STATEMENT_TIMEOUT_MS` (default `5000`, held between `100` and `30000`; it exists so a test can force a timeout, and a deployment has no reason to set it).
- Clients should honour `retry-after`, add some random delay before retrying, back off after repeated `503` answers, and keep only a few requests in flight.

**No audit row.** Reads are not written to an audit log per request; for a key, only its last-used time and address are recorded, as on the sibling read routes.

**Compatibility rule for clients.** No response key, in any section, has a lower-cased name (ignoring `_` and `-`) that ends in "id", so a client that drops identifier-looking keys loses nothing. The routes are tested for this (`test-support/appearanceWalker.js` holds the predicate).

**Status of the data.** Read live on a development deployment: every character, vehicle and base answered, and the base dye counts matched a direct database count. Confirmed by changing the value in game and reading it again: a character's armor variant and dye, a vehicle's look and part dyes, and a base's dye. The helmet and Eyes of Ibad flags were read but not change-tested, and the records of a stored (recovered or backed-up) vehicle were not seen live, so for a stored vehicle the route falls back to the world copy's look when the stored record cannot be read.

### Research and the Water Discipline tab

The game's Research screen has a tab named Water Discipline (game 1.6.0). The research listing describes it so a client keeps no copy:

- `tabInfo`: `{ name, sections }`, the tab's name (`Water Discipline`) and its five sections in the game's order (Water Discipline, Combat, Construction, Exploration, Vehicles).
- `tabEntries`: the 64 entries of the tab as the table has them, whether or not the character has a row for them yet (the game writes research rows lazily): `{ itemKey, displayName, category, type, stackOf }`. A `Group` entry (`DA_GRP_*`) is one card of the tab and the recipes that name it in `stackOf` are the stack on it.
- On a row, `tab` is the tab's name for those 64 entries and empty for every other entry, and `stackOf` is the group a piece belongs to.

The meaning of two existing fields changes for those 64 entries. `category` is the section the entry is drawn under on the tab (it was a keyword guess from the key); `productGroup` is the same section name (it was a material tier such as `Steel Products`; the game's own group label for the tab is not known). Every other entry keeps its category and product group. Clients that filter by category should leave out rows whose `tab` is not empty, or they count the tab's entries twice.

A card has four states: purchased, not purchased, locked by the game, and needs repair. Needs repair means the entry is purchased but the recipe or building it gives is missing from the character; the single and the group unlock repair it by writing that recipe or building, which changes the character's save, so the character must be offline.

#### The game lock (409)

The game marks entries it keeps closed as `ManuallyLocked`. The console treats an entry as locked when the target character's row, the entry's alias (`BLD_X` and `BLD_X_Patent` are the same unlock), or a group the entry belongs to is `ManuallyLocked`. A purchased entry on this character is not treated as locked, so a damaged purchase can still be repaired. The check runs inside the write transaction, after the character's row is locked, for the single unlock, the group unlock, the crafting recipe unlock and for the recipes and groups a journey completion gives. The Building Sets grant and reward delivery also check the target character before sending a live grant. For a journey completion, one the game keeps locked for the character is left out of the journey change and counted in `recipesSkippedLocked` of the response, and the rest of the change goes ahead.

A refusal answers `409 Conflict` (before this change a locked refusal answered `400`) with the usual `error` and `reason` text and a machine-readable code:

```json
{ "supported": false, "error": "Research entry BLD_AmmoContainer_Patent is locked by the game (ManuallyLocked) and cannot be unlocked here. Nothing was changed.", "reason": "...", "code": "research_locked_by_game" }
```

The building-set grant route answers `{ "ok": false, "error": "...", "code": "research_locked_by_game" }` with the same status. Every other validation failure still answers `400`.

### Player Actions (Kick/Teleport/Vehicles)

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| POST | `/api/players/{playerId}/kick` | Kick player from server | None |
| GET | `/api/players/{playerId}/ban` | Get persistent account-ban status | None |
| POST | `/api/players/{playerId}/ban` | Persistently ban and enforce removal of a player's FLS account | `confirmation: "BAN PLAYER"`, `reason?` (max 500 characters) |
| DELETE | `/api/players/{playerId}/ban` | Remove a persistent account ban | None |
| POST | `/api/players/{playerId}/repair-login-queue` | Fix login queue issues | `confirmation: "REPAIR LOGIN QUEUE"` |
| POST | `/api/players/{playerId}/teleport` | Teleport to coordinates, a player or a base | `mode?` (`coordinates` default, `player`, or `base`), `x`, `y`, `z` (numbers within ±100000000; coordinates mode), `destinationId` (player or base id; `player` and `base` modes, same map only), `partitionId?` (online: must be the player's current partition; offline: required, coordinates mode only) |
| POST | `/api/players/{playerId}/spawn-vehicle` | Spawn vehicle | `vehicleId`, `template`, `offset?` (number 0-100000, default 1000) |

### Player Reset/Clean Operations

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| POST | `/api/players/{playerId}/clean-inventory` | Remove invalid items | `confirmation: "CLEAN INVENTORY"` |
| POST | `/api/players/{playerId}/reset-progression` | Reset character level | `confirmation: "RESET PROGRESSION"` |

### Player Resources & Progression

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| POST | `/api/players/{playerId}/add-currency` | Add currency | `currencyId?` (default 0 = Solaris; 1 = House Credit), `amount` (non-zero integer within ±1000000000000; negative subtracts), `confirmation: "ADD CURRENCY"` |
| POST | `/api/players/{playerId}/add-faction-reputation` | Add faction reputation | `factionId` (integer 1-32767), `amount` (non-zero integer within ±12474), `confirmation: "ADD FACTION REPUTATION"` |
| POST | `/api/players/{playerId}/faction` | Assign Atreides, Harkonnen, or Neutral | `factionId` (`1` Atreides, `2` Harkonnen, `3` Neutral), `confirmation: "CHANGE PLAYER FACTION"` |
| POST | `/api/players/{playerId}/add-intel` | Add intel | `amount` (integer 1-1000000000; the balance is capped at 2779), `confirmation: "ADD INTEL"` |
| POST | `/api/players/{playerId}/specializations/add-xp` | Add spec XP | `trackType` (`Combat`, `Crafting`, `Exploration`, `Gathering` or `Sabotage`; case-insensitive), `amount` (non-zero integer within ±44182), `confirmation: "ADD SPECIALIZATION XP"` |
| POST | `/api/players/{playerId}/specializations/grant-max` | Max out specialization | `trackType` (as add-xp), `confirmation: "GRANT MAX SPECIALIZATION"` |
| POST | `/api/players/{playerId}/specializations/reset` | Reset specialization | `trackType` (as add-xp), `confirmation: "RESET SPECIALIZATION"` |
| POST | `/api/players/{playerId}/specializations/keystones/grant-all` | Grant all keystones | `confirmation: "GRANT ALL KEYSTONES"` |
| POST | `/api/players/{playerId}/specializations/keystones/reset-all` | Reset all keystones | `confirmation: "RESET ALL KEYSTONES"` |
| POST | `/api/players/{playerId}/crafting-recipes/unlock` | Unlock recipe. It writes the recipe library entry and, when the recipe has a node in the tech tree, the research entry `RCP_<recipe>` (`Purchased`) in the same transaction; `researchWritten` says whether it wrote one (a recipe with no node, such as a patent, gets the library entry only). A recipe the character already knows gets the missing research entry too (`alreadyUnlocked: true`). A recipe whose research entry the game keeps locked is refused with `409` and `code: "research_locked_by_game"` | `recipeId`, `confirmation: "UNLOCK CRAFTING RECIPE"` |
| GET | `/api/players/{playerId}/crafting-recipes/repair-research` | Preview, read only: the recipes the character knows whose research entry is missing or not purchased, as `{ ok, dryRun: true, repairCount, repairs: [{ recipeId, itemKey, state }], skippedLocked }` (`state` is `missing` or the stored state; `skippedLocked` are recipes the game keeps locked, never written). Recipes learned through an older console, which wrote the recipe library only, show up here | `playerId` |
| POST | `/api/players/{playerId}/crafting-recipes/repair-research` | Write the research entries the preview names, in one transaction; the recipe library is not touched. Offline player only; takes a backup first, and none when there is nothing to repair. Returns the same shape as the preview with `dryRun: false` | `confirmation` (`REPAIR RECIPE RESEARCH`) |
| POST | `/api/players/{playerId}/research-items/unlock` | Unlock one research entry and write the recipe or building it gives. The player must be offline. An entry the game keeps locked is refused with `409` and `code: "research_locked_by_game"` (see [the game lock](#the-game-lock-409)) | `itemKey`, `confirmation: "UNLOCK RESEARCH ITEM"` |
| POST | `/api/players/{playerId}/research-items/unlock-group` | Unlock the pieces of one group card of the Water Discipline tab in one transaction (all or nothing), and mark the group entry purchased when every piece is done. Needs the same permission as the single unlock (`players:grant`), the player must be offline, and the request counts as one mutation for the rate limit. Pieces that are purchased and written already are left alone; pieces the game keeps locked, or that the character has no entry for yet, are skipped and counted. A group the game keeps locked is refused with `409` and `code: "research_locked_by_game"`. Returns `{ ok, player, groupKey, changed, unlocked, repaired, alreadyUnlocked, skippedLocked, skippedMissing, leftOut, groupMarked }` (`unlocked`, `repaired` and `alreadyUnlocked` list the keys; `skippedLocked` names each piece the game keeps locked as `{ "key", "name" }` (the research key and its display name); `skippedMissing` lists keys; `leftOut` counts both skipped lists) | `groupKey` (a `DA_GRP_*` key of the tab), `confirmation: "UNLOCK RESEARCH GROUP"` |
| POST | `/api/players/{playerId}/journey/complete` | Complete an offline player's selected journey and update known dependencies, tags and schematic unlocks | `nodeId` (max 500 characters), `confirmation: "COMPLETE JOURNEY NODE"`, `confirmedBuild` when the Journey response supplies an `unverifiedBuild` |
| POST | `/api/players/{playerId}/journey/reset` | Clear journey progress and cooldowns and reconcile dependent steps. Existing XP, inventory and recipes are retained | `nodeId`, `confirmation: "RESET JOURNEY NODE"`, `confirmedBuild` when the Journey response supplies an `unverifiedBuild` |
| POST | `/api/players/{playerId}/tutorials/complete` | Complete tutorial | `tutorialId` (integer 1-32767), `confirmation: "COMPLETE TUTORIAL"` |
| POST | `/api/players/{playerId}/tutorials/reset` | Reset tutorial | `tutorialId` (integer 1-32767), `confirmation: "RESET TUTORIAL"` |
| POST | `/api/players/{playerId}/building-unlocks/grant` | Grant one Building Set. No-op if already owned or pending; `status` is `Delivered` (online) or `Pending`. A set whose research entry the game keeps locked is refused with `409` and `code: "research_locked_by_game"` | `itemId`, `confirmation: "GRANT BUILDING UNLOCK"` |
| POST | `/api/players/{playerId}/repair-faction-reputation` | Resynchronise faction reputation and vendor access. The player must be offline | `confirmation: "REPAIR FACTION REPUTATION"` |
| POST | `/api/players/{playerId}/repair-third-ability-slot` | Check the offline character's Fourth Trial altar and restore only a missing Spice unlock. Requires `players:repair`. Backs up before writing. Returns `backupCreated` and `result.repairCount` (0 or 1). | `confirmation: "REPAIR THIRD ABILITY SLOT"` |
| POST | `/api/players/{playerId}/repair-landsraad-quests` | Repair stuck Landsraad quests. Diagnoses first and takes a full-database backup only when a repair is needed. The player must be offline | `confirmation: "REPAIR LANDSRAAD QUESTS"` |
| POST | `/api/players/{playerId}/character-recovery` | Recover a replaced (deleted) character: takes a safety backup, stops the Survival partition, restores, then restarts it (`mapRestarted`, `restartError`). The player must be offline | `candidateId`, `confirmation: "RECOVER DELETED CHARACTER"` |

### Player Equipment & Maintenance

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/players/{playerId}/repair-items` | Preview unsupported grades and durability for this offline character. Returns `previewId`, item names and counts. Requires a signed-in Console session with `players:repair` and player read access. |
| POST | `/api/players/{playerId}/repair-items` | Send the matching `previewId` and `confirmation` set to `REPAIR ITEMS`. Requires a Console session with `players:repair`. Creates a safety backup before changes, rechecks the offline player and inventory, and updates only this character in one transaction. A clean scan requires no backup. |
| POST | `/api/players/{playerId}/repair-gear` | Repair all equipment | `confirmation: "REPAIR GEAR"` |
| POST | `/api/players/{playerId}/repair-vehicle-decay` | Repair vehicle decay. The player must be offline. Any running map partition holding an affected vehicle is stopped, repaired, then restarted (`mapServersRestarted`, `restartedMaps`, `restartFailures`) | `thresholdPercent?` (number 1-100, default 50), `confirmation: "REPAIR VEHICLE DECAY"` |
| POST | `/api/players/{playerId}/refuel-vehicle` | Refuel vehicle | `vehicleId` (vehicle actor id owned by the player), `confirmation: "REFUEL VEHICLE"` |
| POST | `/api/players/{playerId}/augment-item` | Apply augments to item | `itemId` (inventory item id), `augments[]` (1-20 augment template ids), `augmentQuality?` (integer 1-5, default 1), `confirmation: "APPLY AUGMENTS"` |

### Inventory Editing

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| DELETE | `/api/players/{playerId}/inventory/{itemId}` | Delete inventory item | `confirmation: "DELETE ITEM"` |
| PATCH | `/api/players/{playerId}/inventory/{itemId}` | Modify inventory item | `confirmation: "SAVE ITEM"`, `values` (object; editable keys `stack_size`, `quality_level`, `position_index`, `current_durability`; others are ignored; `max_durability` is rejected) |

### Bulk Actions

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| POST | `/api/players/kick-all-online` | Kick all online players | `confirmation: "KICK ALL ONLINE PLAYERS"` |

---

## Dungeons

Server-wide dungeon completions from `dune.dungeon_completion` and `dune.dungeon_completion_players`. Both routes need `players:read`. A run has the same shape as in `/api/players/{playerId}/dungeons`: `{ completionId, dungeonId, difficulty, durationMs, playerCount, party: [{ controllerId, actorId, characterName }] }`. The game stores no completion time, so recency is by `completionId`. `difficulty` is the raw game integer. `actorId` is the member's player actor id (the `playerId` the player routes take). Both `actorId` and `characterName` are null for a soft-deleted character, and a permanently deleted character's party rows are gone. Successful responses carry `capabilities: { dungeons: true }`. When either table is missing, both routes return `capabilities.dungeons: false` with a `reason`. A non-integer or out-of-range `page`, `pageSize`, `difficulty` or `playerId` is rejected with a 500 error, and a well-formed `playerId` that matches no player returns 404.

Both routes take the same optional filters: `dungeonId` (exact asset id, e.g. `DA_Dgn_089_Radiation`), `difficulty` (integer), and `playerId` (a player actor id as used by `/api/players/{playerId}`, matched against the run's party through that player's controller id).

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/dungeons/runs` | Every run on the server, each listed once, newest first. Returns `{ page, pageSize, totalCount, totalRuns, runs }`: `totalCount` counts runs that match the filters, `totalRuns` counts every run on the server | `page?` (default 0), `pageSize?` (1-500, default 50), `dungeonId?`, `difficulty?`, `playerId?` |
| GET | `/api/dungeons/leaderboard` | The fastest run per dungeon and difficulty (ties go to the earlier run), ordered by dungeon then difficulty. Returns `{ entries: [{ runCount, best }] }`, where `runCount` is the number of matching runs for that dungeon and difficulty and `best` is a run. With `playerId`, both `runCount` and `best` cover only that player's runs | `dungeonId?`, `difficulty?`, `playerId?` (the player's personal bests) |

---

## Guilds

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/guilds` | List guilds (paginated) | `q?`, `page?`, `pageSize?`, `sortColumn?`, `sortDirection?` |
| GET | `/api/guilds/{guildId}/members` | Get guild member list | `guildId` |
| POST | `/api/guilds/{guildId}/members` | Add a player to a guild. Enforces the live server member limit; refused if the player is already in a guild or the faction is incompatible | `playerId`, `roleId?` (1-99, default 1; never creates a second Leader) |
| DELETE | `/api/guilds/{guildId}/members/{playerId}` | Remove a member. Refused for the guild leader | `guildId`, `playerId` |
| POST | `/api/guilds/{guildId}/members/{playerId}/promote` | Promote one rank: Member to Officer, Officer to Leader (the current Leader is demoted). A Leader answers `alreadyLeader: true`. Online players may need to relog | `guildId`, `playerId` |
| POST | `/api/guilds/{guildId}/members/{playerId}/demote` | Demote an Officer to Member. Refused for the Leader and for a plain Member | `guildId`, `playerId` |
| DELETE | `/api/guilds/{guildId}` | Disband a guild; its member rows go with it | `guildId`, `confirmation: "DISBAND GUILD"` |

---

## Bases & Storage

### Bases

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/bases` | List bases (paginated) | `q?`, `page?`, `pageSize?`, `sortColumn?`, `sortDirection?` |
| GET | `/api/bases/{baseId}/export` | Export base as blueprint | `baseId` |
| GET | `/api/bases/{baseId}/export-backup` | Export a live (not picked-up) base as a base backup file, importable with `POST /api/base-backups/import` (`bases:export-backup`; rate limited, audited). Read-only; 409 `no_owner` for an ownerless base, 409 `picked_up` for a picked-up one. See [base-backups.md](base-backups.md#downloading-a-live-base-as-a-base-backup) | `baseId`; 400 bad id, 404 unknown base or no totem, 501 unsupported, 503 timeout |
| POST | `/api/bases/{baseId}/refill-generators` | Refill all base generators and windtrap filters (queued instead if the map isn't safely writable right now). Windtrap filters keep their current tier, capped at 5. Returns "No generators, wind turbines or windtraps were found at this base" if none exist | `baseId` |
| GET | `/api/bases/pending-refills` | List queued generator refills, grouped by restart target | None |
| DELETE | `/api/bases/{baseId}/queued-refill` | Cancel a base's queued generator refill | `baseId` |
| GET | `/api/bases/auto-refill` | Get per-base auto-refill enrollment state | None |
| POST | `/api/bases/{baseId}/auto-refill` | Enable/disable auto-refill for a base | `baseId`, `enabled` |
| GET | `/api/bases/auto-refill/settings` | Get the threshold and scan interval for both auto-refill subsystems, with the source (`console`/`env`/`default`), reset value, and range of each | None |
| POST | `/api/bases/auto-refill/settings` | Save auto-refill thresholds/intervals. A number sets, `null` resets to the env/default layer, an omitted key is unchanged. Rate limited; requires `bases:write-config`, not `bases:mutate` | At least one of `thresholdPercent?`, `windtrapThresholdPercent?`, `waterThresholdPercent?` (1-99), `intervalHours?`, `waterIntervalHours?` (1-168). Whole numbers; `null` resets to the env/default layer, an omitted key is unchanged |
| GET | `/api/bases/{baseId}/water` | Get built water holders. Unknown types return stored water, `capacityKnown: false` and capacity 0. Both Ice Refinery variants have 5,000 mL capacity and are read-only | `baseId` |
| POST | `/api/bases/{baseId}/refill-water` | Refill eligible built water storage, queued if the map is busy. Skips holograms, refineries and unknown holders. Leaves blood unchanged | `baseId` |
| GET | `/api/bases/pending-water-refills` | List queued water refills, grouped by restart target | None |
| DELETE | `/api/bases/{baseId}/queued-water-refill` | Cancel a base's queued water refill | `baseId` |
| GET | `/api/bases/auto-refill-water` | Get per-base water auto-refill enrollment state | None |
| POST | `/api/bases/{baseId}/auto-refill-water` | Enable/disable water auto-refill for a base | `baseId`, `enabled` |
| GET | `/api/bases/{baseId}/appearance` | Groups the base's dyed placeables by building type and dye and returns a count per dye. See [Appearance](#appearance-read-only-routes-for-players-vehicles-and-bases) | `baseId` |
| GET | `/api/bases/{baseId}/inventory` | Get a base's stored items, rolled up by item template and by container (storage, refining, crafting, other). Merged per template, not per slot. Each container entry carries `acceptedItemIds`: the ids a type-restricted container takes, null for any other container | `baseId` |
| GET | `/api/bases/{baseId}/containers/{placeableId}` | Get one container's inventories and their individual slots (item id, slot number, quantity, quality, durability, applied augments with their own per-augment quality), plus `deleteSafety` and `addSafety`. Answers `found: false` when that container is not at the base | `baseId`, `placeableId` |
| DELETE | `/api/bases/{baseId}/containers/{placeableId}/items/{itemId}` | Delete an item from a plain Storage container, or part of its stack with `count`. Refused unless the owning map is verifiably and safely stopped; Crafting and Refining contents are read-only. Requires `{ confirmation: "DELETE ITEM" }` | `baseId`, `placeableId`, `itemId`, `count?` |
| POST | `/api/bases/{baseId}/containers/{placeableId}/items` | Add a new item to a plain Storage container. Creates a separate row at the highest free position in a fixed grid. The caller cannot choose a slot. Refused unless the owning map is verifiably and safely stopped; Crafting and Refining contents are read-only. Requires `{ confirmation: "ADD ITEM TO CONTAINER" }`. The six type-restricted 1.6.0 containers (Schematic Archive, Mineral Vault, Sand Silo, Salvage Locker, Medical Storage Bin, Ammunition Chest) skip an item that is not on their allowed list (`runtime/data/typed-container-rules.json`): nothing is written for it, and it is named in `skippedNotAccepted` (`[{ templateId, name, reason }]`). Tags are resolved to catalog item ids in that file; an item id outside the item catalog is refused on those containers unless their own list names it. | `baseId`, `placeableId`, `itemId`\|`itemName`, `quantity?` (1-1000000, default 1; clamped to the item's stack limit), `quality?` (0-5, default 0), `augments?`, `augmentQuality?`, `confirmation: "ADD ITEM TO CONTAINER"` |
| DELETE | `/api/bases/{baseId}/containers/{placeableId}/items` | Delete a chosen set of whole stacks from a plain Storage container. Does not need a stopped map | `baseId`, `placeableId`, `itemIds[]` (1-200 ids), `confirmation: "DELETE ITEMS"` |
| DELETE | `/api/bases/{baseId}/containers/{placeableId}/all-items` | Empty a plain Storage container (the item list is read inside the transaction) | `baseId`, `placeableId`, `confirmation: "DELETE ALL ITEMS"` |
| POST | `/api/bases/{baseId}/containers/{placeableId}/give-item` | Add one item to a plain Storage container. Ordinary storage accepts all grantable catalog items, including gear and schematics. A missing stack limit uses one unit per slot. Specialized storage takes only members of its own list. In a volume-capped container an item with no catalogued volume is refused (as on Add Item); an id the catalog does not carry is refused unless a type-restricted container's own list names it. Does not need a stopped map. The six type-restricted 1.6.0 containers (Schematic Archive, Mineral Vault, Sand Silo, Salvage Locker, Medical Storage Bin, Ammunition Chest) skip an item that is not on their allowed list (`runtime/data/typed-container-rules.json`): nothing is written for it, and it is named in `skippedNotAccepted` (`[{ templateId, name, reason }]`). Tags are resolved to catalog item ids in that file; an item id outside the item catalog is refused on those containers unless their own list names it. | `itemName`\|`itemId`, `quantity?` (1), `quality?`, `augments?`, `augmentQuality?`, `confirmation: "GIVE ITEM TO STORAGE"` |
| POST | `/api/bases/{baseId}/containers/{placeableId}/give-items` | Give 1–50 entries in one transaction using the same destination and volume rules as Give. An item a type-restricted container does not accept (the container's own list only) or insufficient slots, volume or remaining stack rows (1,000 total) returns HTTP 400 identifying the first failing entry (an id outside the item catalog is refused on a type-restricted container unless its own list names it). Nothing is written. Success gives every entry in full. Older versions could partially deliver or return `skippedNotAccepted`. | `items[]` (each as give-item), `confirmation: "GIVE ITEMS TO STORAGE"` |
| POST | `/api/bases/{baseId}/containers/{placeableId}/fill-item` | Fill using the same destination rules as Give. Use `quantity: 0` to fill to capacity. Clamped by free slots, volume and per-item stack size. Capacity requires a known stack size or positive unit volume and a slot limit or applicable volume limit. Otherwise supply an explicit quantity. The six type-restricted 1.6.0 containers (Schematic Archive, Mineral Vault, Sand Silo, Salvage Locker, Medical Storage Bin, Ammunition Chest) skip an item that is not on their allowed list (`runtime/data/typed-container-rules.json`): nothing is written for it, and it is named in `skippedNotAccepted` (`[{ templateId, name, reason }]`). Tags are resolved to catalog item ids in that file; an item id outside the item catalog is refused on those containers unless their own list names it. | same fields as give-item, `confirmation: "FILL ITEM TO STORAGE"` |
| GET | `/api/bases/{baseId}/land-claim` | A base's land claim, including Sub-Fief segments, vertical level, `maxVerticalLevel` and `maxSegments`. The limits count expansions beyond the original Sub-Fief. `maxSegments` is null when the editor enforces no map-specific segment cap. 501 if the schema lacks the tables | `baseId` |
| PUT | `/api/bases/{baseId}/land-claim` | Expand a land claim within its map limits. Takes a full-database backup first (`backupCreated: true`). 409 for a queued delete or a backed-up base | `addSegments[]?` (`{x,y}` whole numbers within ±128, max 100, no duplicates, edge-connected, not 0,0), `verticalLevel?` (0 through `maxVerticalLevel`, expansion only), `confirmation: "EDIT LAND CLAIM"`. Supply segments, a level or both. |
| GET | `/api/bases/{baseId}/permissions` | Get a base's permission roster (Owner, Co-Owners, Associates) | `baseId` |
| POST | `/api/bases/{baseId}/system-custodian` | Transfer ownership to the Server or detected GM system custodian while preserving the roster; provisions Server when no custodian exists | `baseId` |
| PUT | `/api/bases/{baseId}/permissions` | Replace a base's permission roster | `baseId`, `entries[]` (`playerId`, `rank`) |
| GET | `/api/bases/permission-candidates` | Search players eligible to be added to a roster | `q?`, `limit?` |
| GET | `/api/bases/{baseId}/child-access` | Every child piece (door, device) on a base plus its own root totem (`is_child=false`), each with its access level — a different 5-tier scale from the roster rank above; Sub-Fief is Associate (3) | `baseId` |
| POST | `/api/bases/{baseId}/child-access` | Set specific pieces to specific access levels (1-5); queued for the next map restart instead if the base's map is live (`result.queued`). Requires `{ updates: [{ actorId, accessLevel }], confirmation: "SET CHILD ACCESS" }` | `baseId`, `updates[]` (1-100 entries of `{ actorId, accessLevel }`, `accessLevel` 1-5), `confirmation: "SET CHILD ACCESS"` |
| GET | `/api/bases/pending-child-access` | List queued permission changes, grouped by restart target. Each entry carries its own `updates[]` payload | None |
| DELETE | `/api/bases/{baseId}/queued-child-access` | Discard a base's queued permission changes | `baseId` |
| DELETE | `/api/bases/{baseId}` | Permanently delete a base and everything on it (queued instead if the map isn't safely writable right now); takes a full-database safety backup first. Waits for a Give, Fill or Add already running on the base, and answers 409 if one is still running after 30 seconds (409 too if the base was picked up into a backup meanwhile, 503 if its state cannot be read). Requires `{ confirmation: "DELETE BASE" }` | `baseId` |
| GET | `/api/bases/pending-deletes` | List queued base deletes, grouped by restart target | None |
| DELETE | `/api/bases/{baseId}/queued-delete` | Cancel a base's queued delete | `baseId` |
| GET | `/api/base-backups` | List the game's base backups (picked-up bases) optionally for one player; includes a `supported` flag, `missing[]` when schema support is incomplete, and `maps[]` (maps a backup can be moved to) | `playerId?` (player pawn id, to list one player's backups); returns 404 if playerId is not a player |
| GET | `/api/base-backups/{backupId}/export` | Download one base backup as a JSON file (attachment named `<owner>_<backup>_base-backup_<id>.json`; `bases:export-backup`; rate limited, audited) | `backupId`; 400 bad id, 404 unknown backup, 501 unsupported, 503 timeout |
| PUT | `/api/base-backups/{backupId}` | Reassign a picked-up base to another player, rename it and/or move it to another map (`bases:edit-backup`). The current owner must be offline | JSON `{ ownerPlayerId?, name?, map? }` (`ownerPlayerId` is a player pawn id; `name` 1-23 characters, not starting with `##`; `map` one of the list response's `maps`); 400 invalid_name / invalid_map / no_change, 404 backup or player not found, 409 owner_online or invalid_target, 501 unsupported, 503 timeout |
| DELETE | `/api/base-backups/{backupId}` | Permanently delete a picked-up base and everything stored in it (`bases:delete-backup`). Takes a full-database safety backup first; the current owner must be offline | JSON `{ confirmation: "DELETE BACKUP" }`; 400 confirmation_required, 404 not_found, 409 owner_online, 501 unsupported (no `dune.base_backup_delete`), 503 timeout |
| POST | `/api/base-backups/import` | Import a base backup file as a new backup for a player | Multipart form: `player_id` (pawn id), `file`, optional `allow_version_mismatch=1`; 400 invalid_file / invalid player_id / unsupported_version, 404 player not found, 409 version_mismatch or invalid_target (player has no controller), 501 unsupported, 503 timeout |

Base backups are the backups created when a player picks up a base with the
game's own tool. See [Base backups](base-backups.md#export-and-import) for
import/export details.

`GET /api/bases` excludes a base that has been picked up via the game's own
base-backup tool (unclaimed and registered in `dune.base_backup_linked_actors`
— see [base-backups.md](base-backups.md)), and every mutation route below
rejects one with **409** for the same reason.

A base that is unclaimed for any *other* reason still lists, and `GET
/api/bases/{baseId}/permissions` still reads it, reporting `claimed: false`. The
two permission mutation routes reject it with **400** rather than letting the
write fail `permission_actor_rank`'s foreign key — see
[base-permissions.md](base-permissions.md).

Each `GET /api/bases` row carries generator fuel held (`fuelCells`), its capacity (`generatorFuelCapacity`: device count times the shipped full-load cap, 499 for fuel and spice generators and wind turbines; `generatorFuelCapacityComplete` is `false` when a counted type has no shipped cap, such as the isotope generator, so the sum is a floor) and the lowest queued runtime (`generatorRuntimeSeconds`; days left is that over 86400). Each `generators[]` entry has its own `fuelCapacity` (`null` without a shipped cap). Windtraps and the cooling system are listed but left out of the base sums.

Each `GET /api/bases` row carries `partitionMap` and `dimensionIndex` alongside
`map` and `partition_id`. `map` is the game's own name (`HaggaBasin`) and cannot
distinguish two instances of one map; `partitionMap` is the name the rest of the
console uses (`Survival_1`), and `partition_id` identifies the single running
instance. Both are empty on a schema without `dune.world_partition`.

`GET /api/bases` reports `capabilities.basePermissions`; the permission routes are
unavailable when it is false (the schema lacks the required tables or the game's
`permission_set_player_rank` / `permission_remove_player_rank` procedures).

`GET /api/bases` also reports `capabilities.baseDelete` (the schema has the tables
and the game's `permission_actor_destroy` / `delete_actors` procedures) and
`capabilities.baseDeleteQueue` (additionally has `dune.world_partition`, so a
delete against a live map can be queued instead of written immediately). The
delete route is unavailable when `baseDelete` is false; without `baseDeleteQueue`
a delete against a live map is written straight away rather than queued, matching
the refill routes' behavior on a schema without `world_partition`. See
[Base deletion](base-deletion.md).

`GET /api/bases` also reports `capabilities.baseChildAccessQueue` (child access
plus `dune.world_partition`). Without it a child-access write against a live map
is applied straight away rather than queued, matching how the refill and delete
queues degrade on an older schema. Unlike those queues this one is not about an
autosave race — the write would stick — but a running map never applies an
access level change, so queuing keeps the console from showing a level the game
does not enforce. See
[base-child-permissions.md](base-child-permissions.md).

`PUT` takes the whole roster rather than a delta — the server diffs it against
current state and applies only the difference. `rank` is `1` Owner, `2` Co-Owner,
`3` Associate, and exactly one entry must be rank 1. `playerId` must be a player's
`player_state.player_controller_id`; any other actor id belonging to the same
account is rejected, because the game would ignore such a row. The roster size
limit comes from live server config, not a constant.

Changes reach a running map immediately — there is no restart queue, unlike the
generator refill routes above. See [base-permissions.md](base-permissions.md).

`GET /api/bases/{baseId}/inventory` covers storage containers plus refinery,
fabricator, and other inventories (recycler, repair station, the base's own
Sub-Fief console); generator fuel and windtrap filters belong to the refill route
above, and stored water belongs to the water route. Its `containers[].items[]` is merged per item template, not per
slot — `GET /api/bases/{baseId}/containers/{placeableId}` is the per-slot view,
fetched one container at a time because slots roughly triple the response.

`POST …/containers/{placeableId}/items` (Add Item to Container, upstream's own
route) is refused unless `baseRefillTarget` can verify that the owning map is
safely stopped — an unknown state fails closed, and the route repeats the
check immediately before the write. It needs `bases:add-item`, not
`bases:mutate`. The add never merges into an existing stack and always
appends to `max(position_index) + 1`; the caller cannot pick a slot.

`DELETE …/containers/{placeableId}/items/{itemId}` (and the bulk
`DELETE …/items` / `DELETE …/all-items` routes), plus
`POST …/containers/{placeableId}/give-item`, `give-items`, and `fill-item`
(this fork's own #347 work), do **not** require the owning map to be
stopped — these are pure database writes with no live-sync path to a running
map (see [base-inventory.md](base-inventory.md)'s "Deletion does not require
a stopped map" section for the live-tested evidence this rests on). They need
`bases:delete-item`/`bases:bulk-delete-items`/`bases:give-item`/
`bases:fill-item` respectively, not `bases:mutate`.

Across all of the above, only plain Storage contents are mutable; Crafting
and Refining remain read-only because active jobs can reference their item
rows. The same allowlist that keeps fuel inventories out of the read keeps
them out of every write. This tab shipped read-only, so a `bases:mutate`
grant cannot be read as consent to destroy or fabricate items in any of these
routes. See [base-inventory.md](base-inventory.md).

Both `GET /api/bases/{baseId}/water` and `GET /api/bases/{baseId}/inventory`
answer **200 with `supported: false` and a `reason`** when the detected schema
lacks a table they need, rather than an error status — the same capability shape
`/api/bases` uses. An error status from either means a genuine failure, so the
tab can offer a retry only where retrying could actually help.

### Storage

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/storage` | List all storage containers | None |
| GET | `/api/storage/{storageId}` | Get storage details | `storageId` |
| GET | `/api/storage/{storageId}/items` | Get storage inventory | `storageId` |
| POST | `/api/storage/{storageId}/give-item` | Add item to storage. The six type-restricted 1.6.0 containers (Schematic Archive, Mineral Vault, Sand Silo, Salvage Locker, Medical Storage Bin, Ammunition Chest) skip an item that is not on their allowed list (`runtime/data/typed-container-rules.json`): nothing is written for it, and it is named in `skippedNotAccepted` (`[{ templateId, name, reason }]`). Tags are resolved to catalog item ids in that file; an item id outside the item catalog is refused on those containers unless their own list names it. | `itemName`\|`itemId`, `quantity?` (1-1000000, default 1), `quality?`, `augments?`, `augmentQuality?`, `confirmation: "GIVE ITEM TO STORAGE"` |
| GET | `/api/storage/{storageId}/export` | Export storage as JSON | `storageId` |

---

## Vehicles

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/vehicles` | List all player vehicles (paginated), each with owner, shared-with roster, lowest-component condition %, fuel %, map/partition, coordinates, and per-component durability. `status` narrows the list: `owned` (has an owner or is in `Travel`, not put away), `recovery` (Stored for Recovery), `backup` (Vehicle Backup), `unowned` (no owner, not put away or in `Travel`), or `all` (default) | `q?`, `page?`, `pageSize?`, `sortColumn?`, `sortDirection?`, `status?` |
| GET | `/api/players/{playerId}/vehicles` | List the selected player's owned and shared vehicles using the same vehicle details. Accepts the same optional `?access=owner\|coowner` filter and 200-row cap | `playerId`, `access?` (`owner`\|`coowner`) |
| GET | `/api/vehicles/{vehicleId}/permissions` | Get a vehicle's permission roster (Owner, Co-Owners, Associates) plus the detected system custodian | `vehicleId` |
| PUT | `/api/vehicles/{vehicleId}/permissions` | Replace a vehicle's permission roster | `vehicleId`, `entries[]` (`playerId`, `rank`) |
| PUT | `/api/vehicles/{vehicleId}/modules/{moduleId}/augments` | Set the augments on a compatible deployed power supply. Requires `vehicles:augment`, an offline owner and `{ confirmation: "EDIT VEHICLE AUGMENTS" }`. Takes a database backup and restarts the map if it was running. | `vehicleId`, `moduleId`, `augments[]`, `expectedAugments[]` (the currently installed IDs), `augmentQuality?` |
| POST | `/api/vehicles/{vehicleId}/system-custodian` | Transfer ownership to the Server or detected GM system custodian while preserving the roster; provisions Server when no custodian exists | `vehicleId` |
| GET | `/api/vehicles/permission-candidates` | Search players eligible to be added to a vehicle roster | `q?`, `limit?` |
| GET | `/api/vehicles/{vehicleId}/appearance` | Read-only: the vehicle's look (paint) and a count of parts per dye. See [Appearance](#appearance-read-only-routes-for-players-vehicles-and-bases) | `vehicleId` |
| GET | `/api/vehicles/{vehicleId}/storage` | Read a vehicle's cargo hold slot by slot (read-only): capacity, per-slot item, quantity, grade, durability and augments | `vehicleId` |
| DELETE | `/api/vehicles/{vehicleId}/storage/items/{itemId}` | Delete one stack from a vehicle's cargo hold, or part of it with `count`. Requires `{ confirmation: "DELETE ITEM" }` | `vehicleId`, `itemId`, `count?` |
| DELETE | `/api/vehicles/{vehicleId}/storage/items` | Delete a chosen set of whole stacks (max 200). Requires `{ confirmation: "DELETE ITEMS" }` | `vehicleId`, `itemIds[]` |
| DELETE | `/api/vehicles/{vehicleId}/storage/all-items` | Empty a vehicle's cargo hold. Requires `{ confirmation: "DELETE ALL ITEMS" }` | `vehicleId` |
| DELETE | `/api/vehicles/{vehicleId}` | Permanently delete a vehicle and everything on it (queued instead if the map isn't safely writable right now); takes a full-database safety backup first. Requires `{ confirmation: "DELETE VEHICLE" }` | `vehicleId` |
| DELETE | `/api/vehicles/{vehicleId}/stored` | Permanently delete a vehicle that is Stored for Recovery; refused for any other state and while its owner is online. Takes a full-database safety backup first. Requires `{ confirmation: "DELETE STORED VEHICLE" }` and both the `vehicles:delete` and `vehicles:stored-delete` actions | `vehicleId` |
| GET | `/api/vehicles/pending-deletes` | List queued vehicle deletes, grouped by restart target | None |
| DELETE | `/api/vehicles/{vehicleId}/queued-delete` | Cancel a vehicle's queued delete | `vehicleId` |

`GET /api/vehicles` and the player-scoped list are read-only; the permission
routes share their implementation with the base permission routes -- see
[vehicle-permissions.md](vehicle-permissions.md). The system-custodian route
mirrors the base one exactly, minus the backed-up guard: a vehicle's stored
states (`VehicleBackup`, `VehicleRecovery`) are actor lifecycle states rather
than an unclaimed base. The delete route mirrors `DELETE /api/bases/{baseId}`
and refuses those states and `Travel`; `DELETE /api/vehicles/{vehicleId}/stored`
is the separate, separately-permissioned delete for a `VehicleRecovery` vehicle --
see [vehicle-deletion.md](vehicle-deletion.md). The storage routes read and
delete the vehicle's single cargo hold -- reached through
`dune.inventories.actor_id`, not `vehicle_module_id`, which is empty in
production. Deletion needs no stopped map but refuses while the vehicle is in
`Travel`/`VehicleBackup`/`VehicleRecovery`, and is gated on `vehicles:delete-item`
/ `vehicles:bulk-delete-items` rather than `vehicles:mutate` -- see
[vehicle-storage.md](vehicle-storage.md).

`GET /api/vehicles` reports `capabilities.vehicles`; it is false (with a
`reason`) when the schema lacks the required tables (`vehicles`, `vehicle_modules`,
`actors`, `permission_actor`, `permission_actor_rank`, `player_state`,
`actor_fgl_entities`, `fgl_entities`). It also reports
`capabilities.vehicleStorage` (the schema additionally has `dune.inventories`
and `dune.items`, which is what gates the Components tab's View Contents
button), and `capabilities.vehiclePermissions` (the schema additionally has `dune.map_names`
and the game's `permission_set_player_rank` / `permission_remove_player_rank`
procedures) -- the permission routes and the Permissions tab are unavailable
when it is false. `capabilities.vehicleDelete` similarly gates the Delete
Vehicle action (`dune.vehicles`/`vehicle_modules`/`actors` plus
`permission_actor_destroy`/`delete_actors`), and `capabilities.vehicleDeleteQueue`
additionally requires `dune.world_partition` -- without it, deletes are
always immediate rather than queued when the map is live.
`capabilities.vehicleStoredDelete` gates the Delete Stored Vehicle action; it
needs `vehicleDelete` plus `dune.actors.state`, `dune.recovered_vehicles`
(`vehicle_id`, `character_id`, `time_stored`, `reason`) and `dune.player_state`
(`id`, `account_id`, `character_name`, `online_status`). See
[vehicle-deletion.md](vehicle-deletion.md). Sortable `sortColumn` values: `id`, `name`,
`type`, `owner`, `condition_percent`, `fuel_percent`, `map`; `q` matches vehicle
name, type, owner, map, and exact id. Response fields mirror the paginated-list
convention (`rows`, `totalCount`, unfiltered `totalVehicles`). Owner resolves from
the rank-1 permission holder, falling back to the actor's account owner and then,
for a stored vehicle, to the character on its `dune.recovered_vehicles` or
`dune.backup_vehicles` record (the game clears the roster when it stores one). Each
row carries `lifecycle_state`; a `VehicleRecovery` row also carries `stored_at` and
`stored_reason` (`Normal`, `Migrated`, `RecoveredFromLostState`), which are null
otherwise. The
`shared_with` roster is the rank 2/3 holders. A component's maximum durability uses
a verified game-data override when one is available, then its own stats blob
(`MaxDurability`, else the decayed cap). If no known or stored maximum exists, it
is inferred only when at least two non-null current-durability observations exist
for the same template; inferred rows set `maxInferred: true`.
Missing current durability remains null and is never treated as 0% or 100%.
`condition_percent` is the lowest comparable component and
`condition_estimated` reports whether an inferred maximum contributed. Fuel
capacity is likewise the highest observed current fuel for a generator template;
`fuel_percent` is null with fewer than two non-null samples, while `current_fuel`
remains available for raw display.

The player-scoped route is also read-only. Its rows include `relationship`, derived
from account ownership and permission rank: `Owner`, `Co-Owner`, `Associate`, or
`Rank N` for a future/unknown nonstandard rank.

Each row also carries a `region` sub-region name where the map has a region table
(`runtime/data/hagga-regions.json`, extracted from the game paks; Hagga Basin and
Polar Sink are covered). It is resolved from the nearest `dune.markers.area_id` and is best-effort
— absent when marker data is unavailable. Deep Desert instead exposes its A–I/1–9
sector grid as the `sector` field, derived from each row's coordinates.
`partition_id` remains null when Funcom has not deployed the vehicle into a
current world partition; it is never rewritten as the nonexistent partition 0.
When available, `lifecycle_state` explains these records (`Travel`,
`VehicleBackup`, or `VehicleRecovery`) so clients can label them as in transit
or stored rather than spawned.

The separate `/api/admin/vehicles*` routes under [Admin Tools](#admin-tools) are a
different, CLI-backed surface (blueprint catalog and spawning), not this Postgres
read.

---

## Market Board

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/exchange/items` | List active CHOAM exchange sell orders aggregated by item + grade (paginated): lowest price, total stock, listing count | `q?`, `page?`, `pageSize?`, `sortColumn?`, `sortDirection?`, `owner?`, `category?` |
| GET | `/api/exchange/board` | Market Board rows: one per item with its grades, player and bot prices, and the choices for the filters (paginated) | `q?`, `templateId?`, `page?`, `pageSize?`, `sortColumn?` (`display_name`\|`lowest_price`\|`delta`\|`total_stock`\|`listing_count`), `sortDirection?`, `view?` (`all`\|`player`\|`bot`\|`below`), `category?`, `tier?` (`0` includes items without a tier), `quality?` |
| GET | `/api/exchange/listings` | List the individual sell orders for one item, each with a resolved seller | `templateId`, `quality?`, `owner?` |
| GET | `/api/exchange/stats` | Aggregate totals (total, bot, player listings; unique items) | None |
| GET | `/api/exchange/transactions` | Paginated completed-order activity captured from this Console release forward, plus filtered event/unit/value totals | `q?`, `page?`, `pageSize?`, `hours?` (`0`\|`24`\|`168`\|`720`\|`2160`), `party?` (`all`\|`player`\|`bot`\|`npc`), `exchangeId?`, `templateId?`, `ownerId?`, `quality?`, `since?`, `until?` (ISO times within `hours`), `export?=1` (one bounded snapshot of up to 10,000 filtered rows; normal paging remains capped at 200 rows) |
| GET | `/api/exchange/transactions/overview` | Sales over time, the previous period, the five best-selling items, and party counts for the same filters | `q?`, `hours?`, `party?`, `exchangeId?`, `templateId?`, `ownerId?`, `since?`, `until?`, `timeZone?` (IANA name, default `UTC`) |
| GET | `/api/exchange/config` | Read the console-local bot/blacklist filter config | None |
| POST | `/api/exchange/config` | Save the bot/blacklist filter config (audited, rate-limited) | body: `includeNpcBroker?` (default true), `botOwnerIds?[]`, `blacklistedOwnerIds?[]` (numeric id strings, max 1000 each; an omitted list is saved as empty) |

The board endpoints are read-only over the game's own exchange rows (the game
writes them; the console never mutates them). `GET /api/exchange/items` reports `capabilities.exchange`; it
is false (with a `reason`) when the schema lacks the required tables
(`dune_exchange_orders`, `dune_exchange_sell_orders`, `items`, `actors`,
`player_state`).

The `owner` filter selects `all` (default for `/items`), `player`, or `bot`, where
**bot** = the in-game NPC broker (unless excluded via `includeNpcBroker: false`) OR a
configured `botOwnerIds` entry, **player** = the complement, and **all** = no owner
predicate. Blacklisted owner ids are excluded on every `owner` value. `includeNpcBroker`
(default true) is the built-in broker toggle: set it false to stop classifying the
in-game broker's orders as bot. Sortable `sortColumn` values: `display_name`, `template_id`,
`category`, `quality_level`, `tier`, `lowest_price`, `total_stock`, `listing_count`;
`q` matches `display_name`, `category`, and `template_id`. `category` filters to an
exact catalog category; the response also returns `categories` — the distinct
categories present in the current owner scope (computed before the category/search
filters, so the list is stable for populating a dropdown). The response mirrors the
paginated-list convention (`rows`, `totalCount` filtered, `totalItems` unfiltered).
The exchange `tier` is read from a leading `T6_`-style prefix of the template id (`null` when there is none); it is not
the game's own tier that `/api/admin/items/catalog` can carry. Because `display_name` and `category` come from the local
`admin-items.json` catalog rather than the database, search and sort run in the service after
enrichment (a short-TTL cache of the enriched aggregate keeps interactive paging
cheap).

`GET /api/exchange/board` folds the same orders into one row per item. `delta` is the
lowest player price relative to the bot price (`-0.2` = 20% below the bot) and never
compares different grades; `delta_quality` names the grade it belongs to. `counts` holds
the number of items in each `view` for the current filters. `categories`, `tiers`, and
`qualities` list every choice with its item count, independent of the active filters.
Unlike `/items`, `tier` is the catalog's own tier, with the id prefix as fallback.

`GET /api/exchange/listings` requires `templateId`; `quality` and `owner` are
optional. Each row carries `owner_type` (`player`|`bot`) and a resolved `owner_name`
(`owner_id` is the id used by the filter config; the name comes via `actors.owner_account_id → player_state.character_name`, falling back to the
actor class; NPC/broker orders show the in-game broker), plus `price`, `stock`, and
`quality`.

`GET /api/exchange/transactions` reads the Console-owned
`console_market_history.transactions` table. Its installation trigger snapshots
new fulfilled rows and positive `stack_size` update deltas without changing the
game row; ordinary recorder errors are handled inside the trigger. Quantities,
prices, values, and ids that originate as PostgreSQL `bigint` are returned as
decimal strings. `capabilities.exchangeHistory` reports schema support.

`GET /api/exchange/transactions/overview` returns `buckets` per hour (`hours=24`), day,
week, or month in `timeZone`, including empty ones. `since` and `until` of a bucket can be
passed back to the list to show its sales; in the overview they narrow only `topItems`.
`previous` is null until recording covers the whole period before the current one.

`POST /api/exchange/config` is the only user-triggered write in the board surface
and persists **only** the console-local `runtime/generated/exchange-config.json`
(no game-row writes). Ids are validated as numeric owner-id strings, deduped, and length-capped.
See [exchange.md](exchange.md) for how bot listings are identified and how the
blacklist behaves.

### Market Bot (console-managed seeding / buyback)

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/exchange/market` | Market Bot status: seed-plan availability, named seed-plan list (`plans`), both schedules, and the commodity-stack catalog | None |
| GET | `/api/exchange/market/exchanges` | Discover exchanges (BIGINT ids as strings; access-pointed exchanges first) | None |
| POST | `/api/exchange/market/buyback/probe` | Read-only buyback diagnostics: total, recognized, eligible, above-threshold, unknown-template, and invalid price/stack listing counts (no backup taken) | body: `exchangeId?`, `priceMultiplier?`, `augmentMultiplier?`, `rankedArmorMultiplier?`, `rankedWeaponMultiplier?`, `buybackPercent?`, `buybackPriceBasis?`, `maxBuys?` |
| GET | `/api/exchange/market/buyback/log` | Stored Buyback Sweep Log batches (purchased and skipped listings with reasons). Batches older than 5 days are omitted; the scheduler deletes them from disk at most hourly. | None |
| POST | `/api/exchange/market/buyback/log` | Read-only dry-run classify of player sell listings (eligible first, then skip reasons; capped at 1000 stored rows with leftovers reserved); appends a log batch (no backup taken). Rate-limited. | body: same optional overrides as the probe |
| POST | `/api/exchange/market/buyback/log/clear` | Clear stored Buyback Sweep Log batches. Requires `exchange:market-write`. Rate-limited. | None |
| POST | `/api/exchange/market/buyback/schedule` | Save the buyback schedule (audited, rate-limited) | body (all optional, merged over the saved schedule; may be wrapped as `{ schedule: {...} }`): `enabled?`, `intervalMinutes?` (10-1440, default 30), `exchangeId?` (required before `enabled: true`), `priceMultiplier?` (integer 1-100, default 5), `augmentMultiplier?`, `rankedArmorMultiplier?`, `rankedWeaponMultiplier?` (1-5), `buybackPercent?` (integer 1-500, default 60), `buybackPriceBasis?` (`seeded`\|`average`\|`lowest`, default `seeded`), `maxBuys?` (integer 1-5000, default 500) |
| POST | `/api/exchange/market/seed/schedule` | Save the market reseed schedule (audited, rate-limited) | body (all optional, merged over the saved schedule; may be wrapped as `{ schedule: {...} }`): `enabled?`, `intervalMinutes?` (10-1440, default 15), `exchangeId?` (required before `enabled: true`), `priceMultiplier?` (integer 1-100, default 5), `augmentMultiplier?`, `rankedArmorMultiplier?`, `rankedWeaponMultiplier?` (1-5), `augmentPricing?` (`discounted`\|`original`, default `discounted`), `commodityStacks?` (object of templateId → integer 1-20 for allowlisted commodities; unknown ids ignored) |
| POST | `/api/exchange/market/buyback/run` | Run a buyback sweep now with the saved schedule (probe → backup → sweep) | None |
| POST | `/api/exchange/market/seed/run` | Run a market reseed now with the saved schedule (backup → clear bot listings → seed) | None |
| POST | `/api/exchange/market/seed/clear` | Remove the bot's NPC listings from one exchange without reseeding (probe → backup → clear; no backup when the bot has none). Player listings and pending seller payments are never touched. Requires `exchange:market-write`. Rate-limited. | body: `exchangeId?` (defaults to the saved seed schedule's exchange) |
| POST | `/api/exchange/market/settings` | Save bot-wide Market Bot settings. `safetyBackups: false` skips the pre-write backup for buyback, reseed, and clear runs (scheduled and manual) and requires `confirmation: "DISABLE MARKET BOT BACKUPS"`; re-enabling needs no phrase. `contentPacks` lists the optional content packs to include (default none). `vendorOnlyBuyback: true` lets buyback take vendor-only Polar Cap schematics whose rows are switched on (default off). Current settings are returned as `settings` by `GET /api/exchange/market`, which also lists the packs as `contentPacks` (`id`, `label`, `items`, `enabled`). Requires `exchange:market-write`. Audited, rate-limited. | body: `safetyBackups?` (boolean; omitted keeps the current value), `contentPacks?` (array of known pack ids, currently `1.6.0`; replaces the list, omitted keeps it), `vendorOnlyBuyback?` (boolean; omitted keeps the current value), `confirmation?` (`DISABLE MARKET BOT BACKUPS`, required only when turning backups off) |
| GET | `/api/exchange/market/plans/csv` | Download the selected (or active) seed plan as CSV, with the Items editor's price/listings/enabled edits and added items applied (`enabled` column) | query: `planId?` |
| POST | `/api/exchange/market/plans/csv` | Upload a UTF-8 CSV as the current seeding list: creates or replaces a named custom plan and makes it active. Only the documented seed-plan columns (names and numbers) are accepted; extra columns, SQL/JSON/HTML, formulas, and non-numeric cells are rejected. The bundled plan is never overwritten. Requires `exchange:market-write`. Rate-limited. | multipart: `file` (`.csv`), `name?` (friendly name; required when creating a plan), `planId?` (existing custom plan to replace) |
| POST | `/api/exchange/market/plans/active` | Set the active seed plan used by reseed and buyback | body: `planId` (`bundled` or a custom plan id) |
| POST | `/api/exchange/market/plans/name` | Rename a custom seed plan | body: `planId`, `name` |
| POST | `/api/exchange/market/plans/save-as` | Save a plan (including `bundled`) plus the Items editor's edits as a new named custom plan. Does not change the active plan. Rejects a name already in use. Requires `exchange:market-write`. Rate-limited. | body: `planId`, `name` |
| GET | `/api/exchange/market/items` | Merged, display-ready bot item catalog (bundled plan rows + admin-added new items), annotated with `overridden`/`isNew`/`unsafe`/`content`/`vendorOnly` per row, the plan's own values (`planPrice`, `planListings`, `planEnabled`), `inGamePrice` (what the next reseed would ask), `priceFactor` (in-game price per unit of `price`; null when the price follows the item's schematic), and `playerPrice` (lowest live player price or null), plus `contentPacks` and an editor `revision` | None |
| GET | `/api/exchange/market/items/catalog` | Item picker for "add item": `admin-items.json` filtered to allowed categories and unsafe-id-free | query: `q?`, `category?` |
| POST | `/api/exchange/market/items` | Save per-item overrides/new items/removals in one batch (audited, rate-limited). Requires `exchange:market-write`. | body: `overrides?` (object of templateId → qualityLevel `0`-`5` → `{enabled?, price? (1-999999999), listings? (integer 1-99)}`; an empty patch removes the override), `newItems?` (object of templateId → `{name?, price (1-999999999), listings (integer 1-99), enabled?, qualityLevel? (0-5), stackSize?}`; ids already in the bundled plan are rejected), `removedNewItems?` (array of templateId), `revision?` (from the catalog response; stale revisions return HTTP 409 without saving) |

The three category multipliers (`augmentMultiplier`, `rankedArmorMultiplier`,
`rankedWeaponMultiplier`) accept 1–5 (up to two decimals, default 1 = no change)
and scale prices on top of the base `priceMultiplier` for augments & augment
schematics, ranked (grade 1–5) armor including stillsuits, and ranked weapons
respectively. On the seed schedule they raise the seeded sell prices; on the
buyback schedule they reprice the reconstructed "seeded" price basis. Ready-made
augment item caps also follow the reseed schedule's `augmentPricing`
(`discounted` vs `original`) so `buybackPercent` is a percentage of what the bot
actually lists, even when the two schedules use different augment multipliers.

The seed schedule's `commodityStacks` map overrides how many full stacks of
allowlisted commodities a reseed lists (1–20, default 2). Unknown template ids
are ignored. Units per stack stay at the plan `stack_size`. The catalog of
editable items is returned on `GET /api/exchange/market` as
`commodityStackCatalog` / `commodityStackGroups`.

The `/api/exchange/market/items*` routes are a separate, per-item override layer
on top of the bundled seed plan (`runtime/generated/market-bot/items.json`, never
written back into `market-seed-plan.json`). They are merged in at read time for
both the seed run and the buyback price caps, so a disabled or repriced item
behaves the same in both jobs. New items may only reference a template id already
present in `runtime/data/admin-items.json` (never free text); `buildings`,
`contracts`, and `emotes` categories and any id in the seed plan's
`unsafe_template_ids` are rejected outright. See
[exchange.md](exchange.md#bot-items-catalog-overrides) for the full behavior.

Unlike the board above, these routes **do write the game database** through the
native Market Bot engine (`addonJobs.js` / `addonSeedJob.js`). Reads and the probe
require `exchange:market`; the dry-run log refresh, schedule saves, run-now, and
log clear require `exchange:market-write` (the admin tier's `exchange:*` covers both).
Schedules saved here are marked `source: "console"`, run unattended inside the
console API process, and do not require an addon; the seed plan is the **active**
named plan (the bundled `runtime/data/market-seed-plan.json` until the operator
imports a CSV-backed list and sets it active). `buybackPercent` is an integer
from 1 to 500. Every write is preceded by a database
backup unless Safety Backups are turned off (`POST /api/exchange/market/settings`), and buyback runs probe eligibility read-only first so idle intervals
never take a backup. See [exchange.md](exchange.md#market-bot) for behavior
details.

---

## Blueprints

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/blueprints` | List all blueprints | None |
| GET | `/api/blueprints/{blueprintId}/export` | Export single blueprint | `blueprintId` |
| POST | `/api/blueprints/export` | Bulk export blueprints | `ids[]` (array, max 500) |
| POST | `/api/blueprints/import` | Import blueprint file | multipart form: `player_id`, `file` |
| DELETE | `/api/blueprints/{blueprintId}` | Delete blueprint | `blueprintId` |
| GET | `/api/blueprints/community` | Browse the public community Blueprint catalog (502 if unreachable) | `q?` (max 100 characters), `set?` (max 60 characters), `sort?` (`newest`\|`popular`\|`downloads`, default `newest`), `limit?` (1-60, default 20), `offset?` (0-1000000, default 0) |
| GET | `/api/blueprints/community/{id}/preview` | Preview image for one community Blueprint (cached 5 minutes) | `id` |
| POST | `/api/blueprints/community/{id}/install` | Install a community Blueprint for a player (writes the Solido item and Blueprint rows; needs `blueprints:import`) | `id`, `playerId` (player pawn id) |

See [blueprints.md](blueprints.md) for the full import/export design.

---

## Maps & World

### Map Management

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/maps` | List all maps | `raw?` (`0` omits legacy command output) |
| GET | `/api/map/status` | Get structured status of all maps | `raw?` (`0` omits legacy command output) |
| GET | `/api/maps/mode` | Get map mode (static/dynamic) | `map?` (query param) |
| POST | `/api/maps/mode` | Set map mode | `map`, `mode` (`dynamic`\|`always-on`\|`overmap-active`\|`disabled`), `confirmation: "SET MAP MODE"` |
| POST | `/api/maps/settings` | Save map settings | `map`, `partitionId?`, `mode?` (as `/api/maps/mode`; used when `modeChanged`), `memory?` (e.g. `12G`; used when `memoryChanged`), `modeChanged?`, `memoryChanged?` (at least one must be true, else 400), `confirmation: "SAVE MAP SETTINGS"`. For `PolarCap_1`, sending `memoryChanged` with `partitionId` returns 400 (`Set Memory per World on Polar Sink to update all its worlds.`) |
| GET | `/api/maps/runtime-settings` | Get runtime configuration | None |
| POST | `/api/maps/runtime-settings` | Save runtime configuration. 400 unless `hostMemoryProtectionEnabled` is a boolean | `alwaysOnStartupParallelism`, `hostMemoryProtectionEnabled` (required boolean), `hostMemoryReserveGiB?` (whole GB below physical RAM; `null` or empty for Automatic) |
| POST | `/api/maps/reconcile` | Reconcile map state | `confirmation: "RECONCILE MAPS"` |
| POST | `/api/maps/spawn` | Spawn map server | `target`, `confirmation: "SPAWN MAP"` |
| POST | `/api/maps/despawn` | Despawn map server | `target`, `confirmation: "DESPAWN MAP"` |
| POST | `/api/maps/respawn` | Restart a map with no managed service (despawn then respawn its partition) | `target`, `confirmation: "RESTART MAP"` |

### Structured Map Status

`GET /api/map/status` returns `schemaVersion`, `ok`, and a `data` object with these integration-ready fields:

- `data.maps`: map configuration rows with `map`, `mode`, numeric `partitions`, and numeric `assigned` values.
- `data.partitions`: partition rows with numeric IDs and ports, nullable booleans for `ready` and `alive`, and a derived `status`.
- `data.readiness`: overall readiness plus a `checks` array of `{ section, status, label }` objects.
- `data.autoscaler`: the Autoscaler state, container name, and container status.

The existing `maps`, `services`, `readiness`, and `autoscaler` command result objects remain available for backward compatibility. Each contains its raw `stdout`, `stderr`, and `exitCode`; new integrations should consume `data` instead and use `?raw=0` for a smaller response. `GET /api/maps` follows the same contract: typed map rows are available under `data.maps`, while its legacy command fields remain present unless `?raw=0` is supplied.

### Memory Management

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/maps/memory` | Get memory status | None |
| POST | `/api/maps/memory` | Set/unset map memory | `map` or `partitionId`, `memory` (number + `M`/`G`, e.g. `12G`; not used for unset), `action?` (`unset`; anything else sets), `confirmation` (`SET MAP MEMORY`, or `UNSET MAP MEMORY` for unset) |
| GET | `/api/maps/memory/balancer` | Get memory balancer state | None |
| POST | `/api/maps/memory/balancer` | Enable/disable memory balancer | `enabled` |
| GET | `/api/maps/memory/swap` | Get memory swap status | None |
| POST | `/api/maps/memory/swap` | Enable/disable memory swap | `enabled` (only `true` enables), `perServerGiB?` (integer 1-16, default 2), `poolGiB` (integer 0-32; required when enabling), `swappiness?` (integer 0-100, default 10), `confirmation` (`ENABLE MEMORY SWAP`, or `DISABLE MEMORY SWAP` when disabling) |
| GET | `/api/maps/memory/live` | Get live per-map RAM usage and, when enabled/supported, current swap usage and allowance | None |

### Autoscaler

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/maps/autoscaler` | Get autoscaler status | None |
| POST | `/api/maps/autoscaler` | Autoscaler action | `action` (`status`\|`start`\|`stop`\|`restart`\|`logs`), `confirmation: "AUTOSCALER CHANGE"` |

### Spicefields & Trade

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/maps/spicefields` | List spicefields | None |
| PATCH | `/api/maps/spicefields/{typeId}` | Update spicefield config | `typeId` (path, positive integer); at least one of `max_globally_active?`, `max_globally_primed?` (integers 0-10000), `is_spawning_active?` (boolean), `global_spawn_weight?` (number 0-100000) |
| GET | `/api/maps/choam-terminals` | Get CHOAM terminal overview | None |
| POST | `/api/maps/choam-terminals` | Install CHOAM terminals in every active partition of the trade post's map, or only in `dimensionIndex` | `tradeCenterKey`, `dimensionIndex?` |
| DELETE | `/api/maps/choam-terminals` | Remove CHOAM terminals from every partition, or only from `dimensionIndex` | `tradeCenterKey`, `dimensionIndex?` |
| GET | `/api/maps/choam-terminals/capture` | Preview where a terminal would sit if placed at a character's position (saves nothing). Polled — see below | `tradeCenterKey`, `playerId`, and on follow-up polls `afterSerial`, `afterX`, `afterY`, `afterZ`, `afterYaw` (query params) |
| POST | `/api/maps/choam-terminals/position` | Save a custom terminal position for a trade post | `tradeCenterKey`, `x`, `y`, `z`, `yaw`, `sourcePlayerId?`, `applyNow?` |
| DELETE | `/api/maps/choam-terminals/position` | Clear a custom position and fall back to the shipped default | `tradeCenterKey` |

Trade posts live on more than one map: four in Hagga Basin and the Polar Cap Trade Post. Each
post carries `mapName` and, in the overview, `instances` — the active partitions of its own map —
so coverage and per-partition install/remove are counted against that map, not Hagga Basin.
Moving an installed terminal (`applyNow`) reinstalls only in partitions that already had one.

A custom position is bounded to its trade post: `CHOAM_POSITION_RADIUS_UU` (default 5000 uu / 50 m)
horizontally and `CHOAM_POSITION_VERTICAL_UU` (default 2000 uu) vertically, measured from the
shipped default rather than from any previously saved override. Saving only changes what the next
install writes — an already-installed terminal must be removed and reinstalled to move.

`capture` derives the placement from a standing character: the terminal root sits 15 uu below the
character's `z` (the Blueprint's mesh-component offset; a pawn's stored `z` is at ground level),
and the terminal's yaw is the character's facing minus 90° (the console mesh fronts on local +Y
while a pawn faces local +X). It requires `players:read`, not `maps:read`, because it returns a
live player position.

**`capture` is polled, not awaited.** `dune.actors` lags live movement, and repeated reads inside
that lag return identical *stale* values — so a position that has stopped changing is not
necessarily current. Freshness is established from `dune.actors.serial`, a periodic row heartbeat
(~60 s) that rewrites the row with the live position even when the character has not moved. The
first call returns `{ ready: false, serial }`; the client passes that `serial` and position back as
`afterSerial`/`afterX`/`afterY`/`afterZ`/`afterYaw` and keeps polling. Once `serial` advances the
row is current by construction: if the position it wrote matches the baseline the response is
`ready` (the character held still across the write), otherwise `state: "moving"` and the caller
re-baselines. Expect up to ~2 minutes.

`applyNow: true` on a save also moves any already-installed terminals for that post, removing and
reinstalling them **in a single transaction** so a failed install cannot leave the post with no
terminal. Without it the save only changes what the next install writes, and the response carries
`reinstallRequired: true`. A restart of that terminal's map is still required for either to appear in-game.

### Combat & User Settings

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/maps/combat-state` | Get combat state by partition | `map` (query param) |
| GET | `/api/maps/user-settings/schema` | Get user settings schema | None |
| GET | `/api/maps/user-settings/restart-pending` | Check if a Landsraad-field restart is pending | None |
| GET | `/api/maps/user-settings/deferred-pending` | Check if a "Restart later" deferred save is pending (any UserEngine/UserGame save) | None |
| GET | `/api/maps/user-settings/values` | Get settings values | `scope?` (default `global`; `engine`\|`mapEngine`\|`partitionEngine`\|`global`\|`map`\|`partition`\|`serverCustomGlobal`\|`serverCustomMap`\|`serverCustomPartition`), `map?` (default `Survival_1`), `partitionId?` (for partition scopes) |
| GET | `/api/maps/user-settings/raw` | Get raw settings file | `kind?` (default `engine`; `engine`\|`profile`\|`client-game`\|`client-engine`; any other value reads UserGame), `map?` (default `Survival_1`), `partitionId?` |
| POST | `/api/maps/user-settings/save` | Save user settings | `scope?` (default `map`, also used for unknown values; the values listed for `/values`, plus `profile`), `map?` (default `Survival_1`), `partitionId?`, `values?` (object), `restart?` (`false` skips the restart), `deferRestart?` (`true` defers it) |
| POST | `/api/maps/user-settings/reset` | Reset to defaults | `scope?` (as save), `map?` (default `Survival_1`), `partitionId?`, `confirmation: "RESTORE MAP DEFAULTS"`, `deferRestart?` |
| POST | `/api/maps/user-settings/raw` | Save raw settings | `scope?` (default `map`; `profile` and `engine` select those files, anything else writes UserGame), `map?`, `partitionId?`, `content` (string), `deferRestart?` |
| POST | `/api/maps/user-settings/materialize` | Refresh settings | `confirmation: "REFRESH MAP SETTINGS"` |

### Engine & Game Settings

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/maps/userengine` | Get UserEngine configuration | None |
| GET | `/api/maps/usergame` | Get UserGame configuration | `map?`, `partitionId?` |

### Sietches & Deep Desert

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/sietches` | List sietches | None |
| GET | `/api/sietches/dimensions` | Get sietch dimensions | `map?` (default `Survival_1`), `ids?` (`1` returns ids only) |
| POST | `/api/sietches/update` | Update sietch config | `action` plus its fields. `set-max`, `set-active`: `map`, `count` (1-64); `set-max` also accepts `combatModes?` (`[{ world, mode }]`, `mode` `pve`\|`pvp`, `PolarCap_1` only, at most one entry per `world` 1..`count`, so at most `count` entries). `set-display`: `partitionId`, `displayName`. `set-password`: `partitionId`, `password?`. `set-settings`: `partitionId`, `displayName`, `password?`. `restart`: `partitionId`. `reconcile`: `map`. `sync`, `validate`: nothing. `confirmation`: `UPDATE SIETCHES` for `set-active`, `set-display`, `set-password`, `set-settings` and `reconcile`, and for `set-max` when `map` is `PolarCap_1`; `RESTART SIETCH` for `restart`; none otherwise |
| GET | `/api/deepdesert` | Get Deep Desert status | None |
| POST | `/api/deepdesert/update` | Update Deep Desert | `action` (`enable`\|`disable`\|`bootstrap`\|`repair`; required unless `instances` is sent), `instances?` (integer 1-3; when sent `action` is ignored), `thirdRole?` (`pve`\|`pvp`, default `pve`; used with `instances`), `confirmation: "UPDATE DEEP DESERT"` |

---

## Live Map

See [live-map.md](live-map.md) for how the panel uses these endpoints --
partition display-name resolution, the spice/POI data model, the
Layers legend's default-settings mechanism, and what `coriolisLayout`
drives: the WebGL renderer that draws the Deep Desert's own cartography
meshes, and the conditions under which it falls back to the flat image.

Coordinate-bearing Deep Desert marker rows include a `sector` field such as
`"F6"`. It is `null` when a coordinate lies outside the A1–I9 grid. This applies
to the combined marker response and the dedicated player, base, storage, spice,
and POI responses, so announcement tools and bots do not need to duplicate the
coordinate conversion.

The routes need `maps:read`, except `teleport-player`, which needs `maps:teleport`. The four
single-layer routes need a second permission as well: `players` also needs `players:read`,
`bases` needs `bases:read`, `storage` needs `storage:read`, and `services` needs `server:read`.
`markers`, `overlays` and `capabilities` leave out any of those layers the caller cannot read.

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/map/capabilities` | Get map feature capabilities | None |
| GET | `/api/map/markers` | Get map markers & configuration (actors, merged with spice/POI rows; response also includes `coriolisSeed`, `coriolisNextCycleAt`, `coriolisSeedStaleSince`, and `coriolisLayout`) | `map?`, `partitionId?`, `static?` (`0` omits static archive/POI rows for lightweight live refreshes) |
| GET | `/api/map/spice` | Get spice/flour-sand layers (static pool, active blows, flour sand) for a map/partition | `map?`, `partitionId?` (query params) |
| GET | `/api/map/poi` | Get registry-driven POI layers (ore, scrap, flora, poi, house_representative, trainer, fortress, hazard, enemy) for a map. A row the game's map tooltip data gives a yield to carries `yieldGroup` (by marker kind; on the Polar Sink, by exact place), and the response carries `poiYields`: `{ <group>: [{ id?, name, image? }] }` for the groups the rows use, from `runtime/data/map-poi-yields.json` (absent when that file is missing). `/api/map/markers` always carries `poiYields` (`{}` with `static=0`) | `map?` (query param) |
| POST | `/api/map/teleport-player` | Teleport a player to coordinates in the player's current ready partition; this never starts a dynamic map or crosses partitions. A position outside the destination map's `teleportBounds` (else its rect) is refused with 400 | `playerId`, `x`, `y`, `z?` (default 5000), `yaw?` (default 0), `partitionId?` (omitted or 0 = player's current partition), `online?` (`true` = live teleport, otherwise offline path) |
| GET | `/api/map/partitions` | List live-map partitions, including `alive` and `ready` runtime state for stopped dynamic maps | None |
| GET | `/api/map/players` | Get player positions | `map?` (query param) |
| GET | `/api/map/bases` | Get base locations | `map?` (query param) |
| GET | `/api/map/storage` | Get storage locations | `map?` (query param) |
| GET | `/api/map/services` | Get service locations | `map?` (query param) |
| GET | `/api/map/overlays` | Live-map marker rows for a map (the raw rows, without the spice/POI merge that `/api/map/markers` adds) | `map?` (query param) |

---

## Realtime Data

Live sandworms, vehicles, NPCs, civilians, storms and Coriolis state from the optional MapViewer3D position agent (see [realtime.md](realtime.md)). All three routes need `realtime:read`; player objects are included only when the caller also holds `players:read`.

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/realtime/healthz` | Position-agent health. 503 `{ available: false }` when the agent is not running | None |
| GET | `/api/realtime/objects` | Snapshot of live objects (plus players with `players:read`) | None |
| GET | `/api/realtime/stream` | Server-sent events (`snap`, `pos`), re-authorised every 10 seconds. 429 beyond 4 open streams per principal or 16 in total | None |

---

## Database

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/database/status` | Database status | None |
| GET | `/api/database/schemas` | List database schemas | None |
| GET | `/api/database/routines` | List functions and procedures in a schema (at most 500) | `schema?` (default: "dune"), `q?` |
| GET | `/api/database/routines/{oid}` | Source definition of one routine | `oid` (numeric routine OID) |
| GET | `/api/database/tables` | List tables in schema | `schema?` (default: "dune"), `approximate?` (`1` returns estimated row counts) |
| GET | `/api/database/tables/{schema}/{table}/columns` | Get column information | `schema`, `table` |
| GET | `/api/database/tables/{schema}/{table}/preview` | Preview table data | `schema`, `table`, `limit?` (1-10000, default 50), `offset?`, `filter?` (query: JSON filter tree, max 20 terms) |
| GET | `/api/database/tables/{schema}/{table}/count` | Get row count | `schema`, `table`, `filter?` (query: JSON filter tree, max 20 terms) |
| PATCH | `/api/database/tables/{schema}/{table}/row` | Update table row | `rowId` (`__rowid` from the preview), `values` (object) |
| GET | `/api/database/search` | Search database | `q` or `term` (query param) |
| POST | `/api/database/query` | Run a query. Returns `409` if another write is in progress in this Console process. | `query` (read or write) — see note below |
| POST | `/api/database/export` | Export query results | `query` (read-only SELECT/WITH/SHOW/EXPLAIN) |
| POST | `/api/database/password` | Change the database password and restart all services (202 with a task). 400 while `ADMIN_DATABASE_URL` is set | `password` (4-256 characters) |
| GET | `/api/database/table/{schema.table}` | Preview table | `schema.table` (one path segment), `limit?`, `offset?` |

Only one SQL write can run at a time per Console process, including its pre-write backup.
A second write receives HTTP 409 and an audit entry. It takes no backup and executes no SQL.
Reads can still run. If a request times out, check its result before retrying. A retry after
the first write finishes executes again.

**`/api/database/query` authorizes on the SQL, not just the route.** The route
resolves to `database:query`, which covers read-only SQL (`SELECT`, `WITH`,
`SHOW`, `EXPLAIN`). SQL the classifier reads as a write additionally requires
`database:execute`, checked inside the handler once the body is parsed; a caller
without it gets `403` before the rate-limit tick and before the pre-write backup.

**The permission is not the enforcement.** `database:execute` is selected by a
classifier that a mutating `select dune.<fn>(...)` passes — so a write can be
routed down the read path. That path executes inside a `set transaction read
only` transaction, and Postgres refuses the write whatever the classifier
concluded. The transaction is the guarantee; the action decides which path is
taken and whether a backup is made.

`database:query` and `database:execute` are owner-only; the default `admin`
policy keeps the table routes (`database:read`). Use `/api/database/export` for
read-only result export.

A body with nothing to execute — empty, whitespace, `;`, or entirely
commented-out SQL — returns `400` first. Such input does not start with a read
keyword, so without that check it classifies as a write and triggers a full
pre-write backup before the query is rejected.

---

## Admin Tools

### Item & Vehicle Catalogs

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/admin/items/catalog` | Item catalog with search. Each row carries `id`, `itemId`, `name`, `category`, `source` and `image`, plus these when the catalog has them: `grantId`, `group`, `volume`, `stackSize`, `placeholderName`, `abilityRemoved`, `directUnlock`, `requiredDlc`, `requiredSteamDlc`, `entitlementControlled`. `tier` is the game's own tier, a whole number 0 to 6, present only when the game tagged the item: a row without a tier has no `tier` key, and 0 is a real tier, so test for the key, not for truthiness. The same optional `tier` can appear on any route that returns catalog rows. It is not the exchange `tier`, which is read from a `T6_`-style id prefix. `limit` is at most 10000 (default 500) | `q?`, `limit?` |
| GET | `/api/admin/items/refining` | Read-only refining recipes from the Console's game data: `{ source, recipes }`, `recipes` sorted by `row`. Scope `admin:items:read`, `GET` only, answers `no-store`. `404` when the Console has no refining data, `500` when the data fails its checks. Details under [Refining recipes](#refining-recipes) | None |
| GET | `/api/admin/items/search` | Search items | `q` (query param) |
| GET | `/api/admin/items` | List items by category | `category?` (query param) |
| GET | `/api/admin/vehicles/structured` | Get structured vehicle list; templates newer than the installed game build (`template_min_build`) are left out | None |
| GET | `/api/admin/vehicles` | List or search vehicles | `q?` (query param) |
| GET | `/api/admin/skill-modules` | List or search skill modules | `q?` (query param) |

### Refining recipes

`GET /api/admin/items/refining` serves the game's refining recipes from `runtime/data/refining-recipes.json`, after checking the file. The file ships in `runtime/data` with the release, so a local edit or a copy placed by hand is replaced on update. A Console without the file answers `404`. Only `GET` is served, under the scope `admin:items:read`; the answer is never cached (`cache-control: no-store`).

```json
{
  "source": "1.6.0.1",
  "recipes": [
    {
      "row": "AluminiumBarRecipe",
      "stations": ["MediumOreRefinery"],
      "craftingTimeSec": 30,
      "waterIn": 150,
      "waterOut": 0,
      "ingredients": [{ "item": "BauxiteOre", "amount": 7 }],
      "outcome": [{ "item": "AluminiumBar", "amount": 1 }]
    },
    {
      "row": "AluminiumBar_FastRefinery_Recipe",
      "stations": ["FastRefinery"],
      "craftingTimeSec": 10,
      "waterIn": 300,
      "waterOut": 0,
      "ingredients": [{ "item": "BauxiteOre", "amount": 6 }],
      "outcome": [{ "item": "AluminiumBar", "amount": 1 }]
    }
  ]
}
```

- `source` names the game build the data came from. `recipes` is never empty and is sorted by `row` in byte order. The field names are the game export's own: `row` is the id of one recipe, and `outcome` is a list.
- `stations` is a non-empty list of the game's internal station names, not catalog ids. The current data uses ten: `FastRefinery`, `SmallOreRefinery`, `MediumOreRefinery`, `LargeOreRefinery`, `SmallChemicalRefinery`, `MediumChemicalRefinery`, `SpiceRefinery`, `MediumSpiceRefinery`, `LargeSpiceRefinery` and `IceRefinery`. A later game build may add more, so do not treat the list as closed.
- `craftingTimeSec` is the time of one run in seconds, a number that may be fractional (for example 7.5). `waterIn` and `waterOut` are whole numbers, 0 or more. They are the game's own water amounts, on the same scale as the game's base storage water capacities; the data names no unit and the Console does not convert it. Amounts are per one run of the recipe, like the ingredient amounts beside them. `waterOut` is the water the recipe returns: the ice refinery's water recipe returns water and has no item output, so a recipe with an empty `outcome` has a `waterOut` above 0.
- `ingredients` is a non-empty list of `{ item, amount }` and so is `outcome`, `amount` a whole number of at least 1 for one run. The one exception: `outcome` is an empty list for a recipe that returns water and no item, which is only allowed when `waterOut` is above 0. No station or item repeats inside one recipe.
- Every `item` is an id the catalog file (`admin-items.json`) knows. To show names and pictures, join `item` to `GET /api/admin/items/catalog?limit=10000` by `id`; a few accepted ids (grant-id aliases, rows the catalog list hides) are not in that list, so a client should cope with a missing match. Ids use letters, digits and `_ . / : & -`. Counts and water are at most 1000000000, `craftingTimeSec` at most 1000000. A file over 1000000 bytes, or one that is not a regular file, is refused unread.
- The set can be smaller than the game's: the data leaves out any recipe that names an item the catalog does not have.
- The file is checked on every load, and one unknown item id, a duplicate or a bad number refuses the whole file, so a client never sees half a recipe book. The result is kept per file version and catalog version, so the check is not repeated for every request.

| Status | Body | Meaning and remedy |
|--------|------|--------------------|
| `200` | `{ source, recipes }` | The data is installed and valid |
| `404` | `{ "error": "No refining data is installed on this Console." }` | The file is absent. Not a fault: this install has no refining data. Update the Console to a release that ships the file; there is nothing to configure |
| `500` | `{ "error": "Refining data is unavailable." }` | The file or the catalog could not be read, or the file failed its checks. The body never says why. Read the Console log (below); updating the Console to the release's own files clears it at the next request |

For the reason behind a `500`, read the Console log: one line starting `Refining data could not be served:` names the cause, written once while the cause stays the same, until a request works again. A read failure (a busy disk) is not remembered and is retried on the next request; a file found wrong is judged once and stays refused until it or the catalog changes.

### History & Settings

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/admin/history` | Get admin command history | None |
| POST | `/api/admin/history/clear` | Clear admin history | `scope?` ("all" or "admin-tools") |
| GET | `/api/admin/character-transfer-settings` | Get character transfer settings | None |
| POST | `/api/admin/character-transfer-settings` | Save/restore character transfer settings | `settings?` or `restoreDefaults: true` |
| GET | `/api/admin/message-of-the-day` | Get MOTD settings | None |
| POST | `/api/admin/message-of-the-day` | Save/restore MOTD | `settings?` or `restoreDefaults: true` |
| GET | `/api/admin/player-announcements` | Get announcement settings | None |
| POST | `/api/admin/player-announcements` | Save/restore announcements | `settings?` or `restoreDefaults: true` |

Character transfer settings are persisted and applied through Director's live settings API without restarting services. POST returns `200` with `applied: true` after verifying the effective settings; it does not create a restart task. If persistence succeeds but live application cannot be confirmed, POST returns `503` explaining that the settings remain saved and can be retried. GET includes `applied` (`true` when confirmed, `false` when settings differ, or `null` when Director cannot be checked).

### Landsraad

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/admin/landsraad` | Get Landsraad overview | None |
| GET | `/api/admin/landsraad/terms` | Earlier Landsraad terms, newest first: `number`, `current`, `startTime`, `endTime`, `testTerm`, `reigningFaction`, `activeDecree`, `electedDecree`, `winningFaction`, `houseCount`, `housesCompleted`, `factions[]` (`name`, `progress`, `housesWon`) and `houses[]` (`name`, `completed`, `winningFaction`). Names and numbers only: no row ids, no player data. Read-only (`landsraad:read`) | `limit?` (1-50, default 12) |
| GET | `/api/admin/landsraad/decrees` | The decree pool: `decrees[]` (`name`, `weight`, `disabled`, `inRotation`, `active`, `elected`), the names in the current `rotation[]` and the newest term's `term` number. Names and flags only. Read-only (`landsraad:read`) | None |
| GET | `/api/admin/landsraad/milestone-preset` | Get milestone preset | None |
| POST | `/api/admin/landsraad/milestone-preset` | Save milestone preset | `enabled`, `goalAmount`, `thresholds[]` |
| POST | `/api/admin/landsraad/task-goal` | Update task goal | `taskId`, `goalAmount` |
| POST | `/api/admin/landsraad/term-task-goals` | Update term task goals | `termId`, `goalAmount` |
| POST | `/api/admin/landsraad/reward-tier` | Update reward tier | `rowLocator` (`(page,tuple)` text from the overview), `taskId`, `threshold`, `newThreshold?` (defaults to `threshold`), `templateId` (1-256 characters), `amount` |
| POST | `/api/admin/landsraad/player-contribution` | Set player contribution | `playerId`, `taskId`, `amount` |

### Broadcasts & Messages

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| POST | `/api/admin/broadcast` | Broadcast message to all | `body` or `message` (1-500 characters), `title?` (max 80, default `Admin Broadcast`), `durationSec?` (1-3600, default 30), `texts?[]` (1-10 entries of `Key`, `Title`, `Body`; replaces `title` and `body`) |
| POST | `/api/admin/map-chat` | Send map chat message | `body` or `message` (1-500 characters), `mapName?` or `region?` (default `HaggaBasin`), `dimension?` (0-9999, default 0) |
| POST | `/api/admin/broadcast-shutdown` | Broadcast shutdown notice | `confirmation: "SHUTDOWN BROADCAST"`, `shutdownType?` (`Restart` default, `Maintenance` or `Update`), `delayMinutes?` (0-1440, default 15), `frequency?` (1-3600, default 60), `duration?` (1-3600, default 30), `cancel?` (boolean) |
| GET | `/api/admin/map-chat-schedules` | List scheduled map chat messages | None |
| POST | `/api/admin/map-chat-schedules` | Save, delete or run a scheduled map message (400 on any other `action`) | `action` (`save` default, `delete` or `run`; else 400). Save, flat or under `schedule`: `id?` (omit to create; max 100 schedules), `name?` (max 80), `enabled?` (default true), `mapName?` (default `HaggaBasin`; `AllMaps` targets every map with players), `dimension?` (0-9999, default 0), `message` (1-500; required when creating), `frequency?` (`daily` default or `weekly`), `daysOfWeek?` (integers 0-6, 0 = Sunday; required for weekly), `time?` (`HH:MM`, default `09:00`), `timezone?` (IANA name, default `UTC`). Delete and run: `id` |

---

## Care Package System

Automatic scans return skipped-player results without adding routine skips to grant history. When history reaches 8 MiB, background maintenance compacts it to the latest 500 non-skip records within a 4 MiB budget. Existing oversized files are streamed rather than loaded into memory in full. Older display records are removed, not rotated into additional archives.

Successful and partially delivered grants are preserved as compact eligibility receipts independently of display history. These receipts and first-online claims are included in self-update backups; history cleanup does not reset eligibility or authorize duplicate rewards.

The Console checks backpack slots and volume before sending each Care Package item to the game. It reserves space for earlier commands until matching quantity increases appear in the backpack. Database items keep their transaction checks and account for pending commands. The live check is best effort. The game may have newer inventory data, and simultaneous changes to the same item can be indistinguishable from delivery. If the backpack cannot be read, live commands can still proceed.

An item that does not fit has its own failed result. Other items and XP can still be delivered. If capacity blocks every item before any delivery attempt, the player receives no welcome whisper and automatic scans can try again. Once any content succeeds the first-online claim is kept. **Retrying a partial package can duplicate delivered items.** Give only the missing items separately.

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/care-package/capabilities` | Get care package capabilities | None |
| GET | `/api/care-package/config` | Get care package configuration | None |
| POST | `/api/care-package/config` | Save care package config | Config object + `confirmation: "SAVE CARE PACKAGE"` |
| GET | `/api/care-package/grants` | Get grant history | `limit?` |
| GET | `/api/care-package/history` | Get grant history (alias) | `limit?` |
| POST | `/api/care-package/history/clear` | Clear grant history | `confirmation: "CLEAR GRANT HISTORY"` |
| GET | `/api/care-package/eligible` | Get eligible players | `ruleId?`, `onlyEligible?` (`1` returns only eligible players) |
| POST | `/api/care-package/grant-eligible` | Grant to eligible players | `confirmation: "GRANT CARE PACKAGE TO ELIGIBLE PLAYERS"` |
| POST | `/api/care-package/run` | Run care package scan | `confirmation: "RUN CARE PACKAGE SCAN"` |
| POST | `/api/care-package/grant/{playerId}` | Grant to one matching player. Unknown IDs return `404` and ambiguous IDs return `409`. | `playerId`, `confirmation: "GRANT CARE PACKAGE"`, `kitId?` (defaults to the active kit), `source?` (default `manual`, other values default to the auto-grant kit) |
| POST | `/api/care-package/retry/{grantId}` | Retry failed grant | `grantId`, `confirmation: "RETRY CARE PACKAGE"` |
| POST | `/api/care-package/enable` | Enable care package | `confirmation: "ENABLE CARE PACKAGE"` |
| POST | `/api/care-package/disable` | Disable care package | `confirmation: "DISABLE CARE PACKAGE"` |

Manual grants require an ID that matches one player in the server roster. Action, Funcom,
FLS, account, actor and pawn IDs match without regard to case. IDs are limited to 128
characters and cannot start with a dash, dot or slash. A wildcard cannot receive a manual
grant. The server uses the matched player's details for delivery, history and first-online
claims. Scripts supplying an unknown ID and a separate actor ID now get a refusal.

---

## Addons

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/addons/community` | Get community addon catalog | None |
| GET | `/api/addons/installed` | Get installed addons | None |
| POST | `/api/addons/community/install` | Install community addon | `id`, `approvedPermissions[]` |
| POST | `/api/addons/community/update` | Update community addon | `id`, `approvedPermissions[]` |
| POST | `/api/addons/installed/{id}/enable` | Enable addon | `id` |
| POST | `/api/addons/installed/{id}/disable` | Disable addon | `id` |
| DELETE | `/api/addons/installed/{id}` | Remove addon | `id` |
| POST | `/api/addons/installed/{id}/bridge` | Addon bridge API | `id`, `action`, payload varies |
| GET | `/api/addons/installed/{id}/content/{path}` | Get addon content file | `id`, `path` |

### Addon Testing

Upload an addon ZIP and preview it in a sandboxed frame without installing it. Every route needs `addons:testing` **and** an owner or admin browser session: API keys, other tiers and `ADMIN_AUTH_DISABLED=1` get 403. Mutations are rate-limited, and all but `preview` are audited (`addons.testing`). The GET and the other mutating routes return the testing state `{ enabled, current, previous, maxUploadBytes }`, where each build is `{ buildId, id, name, version, permissions, uploadedAt, sha256, approved, previewPermissions }` or `null`. Build routes return 403 while testing is disabled. Upload, approve, rollback and delete return 409 when `buildId` (or `build`) is not the current build or another ZIP is still being validated; `preview` and the bridge return 404 instead for a build that is not current or not approved.

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/addons/testing` | Read the testing state | None |
| POST | `/api/addons/testing` | Enable or disable Addon Testing. Disabling revokes approval of both kept builds | `enabled` (boolean) |
| POST | `/api/addons/testing/build` | Upload a ZIP as the new current build (the old current becomes `previous`; older builds are deleted). Body is the raw ZIP with `content-type: application/zip` (415 otherwise). Limits: `maxUploadBytes` (at most 20 MB; 413), 80 MB expanded, 2000 entries, `addon.json` at the root, an HTML entry, safe unique paths and no links (400) | `build` query param: the current `buildId`, omitted when there is none |
| POST | `/api/addons/testing/approve` | Approve the current build for preview. `permissions` must equal its `previewPermissions` (400 otherwise) | `buildId`, `permissions[]` |
| POST | `/api/addons/testing/rollback` | Swap the current and previous builds (404 without a previous build) | `buildId` |
| POST | `/api/addons/testing/preview` | Open a preview of the approved current build (404 if it is not approved). Returns `{ src }`, a `/addon-test-preview/{ticket}/{entry}` URL valid for 15 minutes, for this session only (opening another replaces it; 429 past 64 open previews) | `buildId` |
| DELETE | `/api/addons/testing/build` | Remove both kept builds and their test storage | `buildId` |
| POST | `/api/addons/testing/{buildId}/bridge` | Bridge for the approved current build. Only the typed reads (`leadership.players.list`, `players.summary.list`, `players.identity.list`, `players.progression.get`, the `ops.health.*`, `ops.activity.summary`, `ops.resources.summary`, `ops.combat.deaths` and `ops.economy.summary` reads, `server.hardware.status`, `realtime.health`, `realtime.objects`) and `addon.storage.*` (kept per build, separate from installed addon data) are accepted (403 for other actions); each needs one of the build's manifest permissions among `players:read`, `ops:read`, `server:status`, `realtime:read`, `files:addon-data`. Rate-limited per session; audited as `addons.testing.bridge` | `action`, payload varies |

Preview files are served from `/addon-test-preview/{ticket}/...` (outside `/api/`) with a sandboxed CSP limited to that ticket's paths. A ticket stops working when it expires, the build changes or is unapproved, testing is disabled, or the session that opened it can no longer test addons (404).

### Player Identity Bridge

`players.identity.list` requires an approved `players:read` addon permission. It returns the minimal player identity data needed to correlate addon events: `name`, `actorId`, `controllerId`, `accountId`, `funcomId`, `flsId`, `platformId`, `platformName`, `status`, and `map`. Addons do not need direct access to the Console player REST endpoints.

### Addon Runtime Bridge

`players.summary.list` and `players.progression.get` provide typed player and
supported progression data under `players:read`. `addon.storage.*` provides
versioned addon-scoped JSON storage under `files:addon-data`.
`rewards.deliver`, `rewards.status`, and `rewards.list` provide persistent,
idempotent reward delivery under `rewards:grant`. `players.message.*` provides
queued private messages under `players:message`. See
[Addon Runtime API](../addons/addon-runtime-api.md) for payloads and delivery
semantics.

### Realtime Data Bridge

`realtime.health` and `realtime.objects` require approved `realtime:read` addon permission and return snapshots from the optional position agent; player objects additionally need `players:read`. See [Addon Runtime API](../addons/addon-runtime-api.md#realtime-data).

### Hardware Status Bridge

`server.hardware.status` requires approved `server:status` addon permission and returns the core-owned hardware snapshot documented in [Addon Hardware Status Bridge](../addons/hardware-status.md). Addon packages are never permitted to execute their own telemetry scripts.

---

## Logs & Monitoring

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/logs/services` | List available services | None |
| GET | `/api/logs/{service}` | Get service logs | `service` |
| GET | `/api/logs/{service}/stream` | Stream service logs (SSE) | `service` |
| GET | `/api/logs/{service}/download` | Download service logs | `service` |

---

## Chat

Opt-in Map, Guild and Proximity chat history; see [CHAT-HISTORY-RESEARCH.md](../runtime/CHAT-HISTORY-RESEARCH.md). Collection is disabled by default.

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/chat/history` | Read stored chat, newest first. Requires `chat:read`. Returns `{ settings, state, lastCheckedAt, maxRows, maxBytes, channels, rows, total, page, limit, canConfigure }`; 400 on invalid filters | `q?` (truncated to 200 characters), `channel?` (`Map`\|`Guild`\|`Proximity`), `context?` (truncated to 180 characters), `page?` (0-10000, default 0), `limit?` (`25`\|`50`\|`100`\|`200`, default 50) |
| POST | `/api/chat/settings` | Save collection settings. Requires `chat:configure`; audited. Returns the updated status; 400 on invalid values | `enabled` (boolean), `retentionDays` (integer 1-30). Defaults: disabled, 7 days |
| DELETE | `/api/chat/history` | Clear stored chat history. Requires `chat:configure`; audited | None |

---

## Settings & Public Directory

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| POST | `/api/settings/admin-password` | Change admin password. `newPassword` needs at least 13 characters with a lowercase letter, an uppercase letter, a digit and a symbol. Returns 400 when `ADMIN_PASSWORD` manages the password or admin authentication is disabled | `currentPassword`, `newPassword`, plus `totpCode` when a second factor is enrolled |
| POST | `/api/setup/write-oauth-config` | Save Discord OAuth settings incl. role→tier mapping and the 2FA-required tiers | `DISCORD_OAUTH_CLIENT_ID`, `DISCORD_OAUTH_REDIRECT_URI`, `DISCORD_HOME_GUILD_ID`, `DISCORD_OAUTH_OWNER_ALLOWLIST`, `DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP`, `DISCORD_CONSOLE_{ADMIN,MODERATOR,PLAYER}_ROLE_IDS`, `DISCORD_OAUTH_REQUIRE_MFA_TIERS` (tier list; empty means the default `owner,admin`, `none` turns the check off) |
| POST | `/api/setup/discord-finalize` | Complete the guided setup from an owner session (owner session is the authorization; no password): a server the captured identity **owns**, and the role mapping; writes the config and reports `restartRequired`; returns 400 `operator_mfa_missing` if the request asks to require Discord 2FA while the captured account has 2FA off (self-lockout guard) | `guildId`, `adminRoleIds`, `moderatorRoleIds`, `playerRoleIds`, `requireMfa` |
| POST | `/api/setup/discord-restart` | Owner-only: rebuild and restart the console container (via the docker socket) so a just-saved Discord config takes effect. Instead of a session it also accepts the one-time `x-console-restart-token` header that the disable, enable and forget routes return, only to a session that holds `settings:write` (the same action that guards the route; any other actor's change leaves no token). The token is valid once, for 15 minutes, for this restart only, and a newer one replaces it; it is checked before the session because a disable ends the Discord session that made the change. A token that is wrong, spent or expired does not end the request: when the caller also has a session with `settings:write` the request goes on as a session request (CSRF applies), otherwise it is refused with 403. Wrong tokens from a caller with no usable session are rate limited per address (429 after 10 failures a minute) and audited at most once per window; a valid token, and a signed-in owner whose request carries a stale token, are never held back by that limit. A valid token is spent only when a restart really starts: when one is already in progress (202) or the Console cannot restart itself (409) it stays valid for a retry. The token lives in the browser page's memory only: after a page reload it is gone, and a session that was ended by the change (a Discord session after Disable) has no way to ask, so run `dune console restart` on the server. A restart that is already in progress answers 202 with a message saying so; a Console that cannot be restarted from here (no compose project) answers 409 naming `dune console restart`. The audit row for a token restart records who the token was issued to (`issuedTo`), never the token | None |
| GET | `/api/setup/discord-identity` | The identity captured by this owner session's setup-mode round-trip and the servers it **owns** (only owned servers are kept; every entry has `owner: true`); 404 until a round-trip has happened | None |
| POST | `/api/setup/save-oauth-secret` | Store the Discord client secret at `runtime/secrets/discord-oauth-client-secret.txt` (0600); refuses with 400 if `DISCORD_OAUTH_CLIENT_SECRET` is set as an inline env var, since that value always takes precedence over the file | `secret`, `overwrite` |
| POST | `/api/settings/web-port` | Change web console port | `port` (number 1-65535) |
| GET | `/api/settings/iam/policies` | The active IAM policy store plus the action catalog the Access Control editor renders: `policies`, `actions` (route keys), `actionMap` (route → action), `allActions`, `namespaces` (`settings:read`, owner-only by default) | None |
| PUT | `/api/settings/iam/policy` | Validate and atomically replace the whole tier-keyed policy store (`runtime/generated/iam-policies.json`); refuses an action pattern outside `[a-z0-9:*-]` by name and any store that removes the owner's `settings:write` (`settings:write`) | `{ owner, admin, moderator, player }` documents |
| POST | `/api/settings/iam/policy/test` | Evaluate one action for one tier against the active store without changing it | `action`, `tier` |
| POST | `/api/settings` | Write config | Config object |
| GET | `/api/settings` | Get setup state | None |
| GET | `/api/public-directory/status` | Get public directory status | None |
| POST | `/api/settings/public-directory` | Save public directory and anonymous-count settings | `enabled?`, `anonymousCountEnabled?`, `discordInvite?` |
| POST | `/api/settings/public-directory/claim` | Claim server listing | `code` |
| GET | `/api/settings/discord-bot` | Owner-only (`settings:discord-bot-read`; no other tier and no API key can read it). Read the Discord Bot adapter's current settings state: enabled flag, configured role IDs per tier, whether a bot token is configured, and the hosted bot connection details. `settingsUnreadable` is `true` while `.env` could not be read, and the adapter then answers 503. Never returns the token itself. | None |
| POST | `/api/settings/discord-bot/enable` | Owner-only. Enable the Discord Bot adapter: validates the given role IDs, generates a fresh adapter token, and writes it and the enabled flag plus role IDs to `.env` **and mirrors them live into the running process** -- takes effect immediately, no restart. Returns the plaintext token **once** -- it is never returned again by `GET /api/settings/discord-bot`. On an adapter that is already enabled it only saves the roles given, like `role-ids` below, `roleSync` included. | `playerRoleIds?`, `moderatorRoleIds?`, `adminRoleIds?` (each a comma-separated string of Discord role snowflakes) |
| POST | `/api/settings/discord-bot/role-ids` | Owner-only. Update only the 3 role-ID env keys for an already-enabled adapter, writing to `.env` and mirroring live into the running process -- takes effect immediately, no restart. Never touches the token file or the enabled flag. On a hosted connection with `MENTAT_LINK_CONSOLES_BASE_URL` set, the roles are then sent to the hosted bot service, and the answer has `roleSync` ([states](#hosted-bot-registration)). A failure there does not undo the save: the answer is still 200 with `ok: true`. | `playerRoleIds?`, `moderatorRoleIds?`, `adminRoleIds?` (each a comma-separated string of Discord role snowflakes) |
| POST | `/api/settings/discord-bot/restart` | Owner-only. Re-reads the saved Discord Bot settings from `.env` into the running process; touches no container. Returns `{ ok, applied }`, or 500 if the reload fails. **Read Settings Again** in Settings calls it when `.env` could not be read at start-up. | None |
| POST | `/api/settings/discord-bot/regenerate-token` | Owner-only. Overwrite the adapter token file with a freshly generated token. Takes effect immediately since the token file's content is read fresh on every request. Returns the plaintext token **once**. A connected server is first removed from the hosted bot service; the answer then has `removal` ([ending a connection](#ending-a-hosted-connection)). | None |
| POST | `/api/settings/discord-bot/disable` | Owner-only. Fully reset the Discord Bot adapter back to never-configured: invalidates the token (file removed), clears all 3 role-ID env keys, and clears the persisted hosted/self-hosted choice and hosted-bot connection -- live and immediately, no restart. A connected server is first removed from the hosted bot service; the answer then has `removal` ([ending a connection](#ending-a-hosted-connection)). | `localOnly?` (`true`: do not ask the service) |
| POST | `/api/settings/discord-bot/oauth-config` | Owner-only. Configure the hosted-bot connection's own, independent Discord Application (Client ID + Redirect URI) -- deliberately separate from Settings -> Discord OAuth's console-sign-in credentials; neither requires the other. Mirrors live into the running process (same as the other settings above) -- takes effect immediately, no restart. | `clientId?` (Discord snowflake), `redirectUri?` (URL) |
| POST | `/api/settings/discord-bot/oauth-secret` | Owner-only. Save the hosted-bot connection's Discord Application client secret. File-only, written to its own secrets file, never echoed back; the value is trimmed before its length is checked. Answers 409 with the `dune secrets` steps (ending with a console restart) once the secret has moved into the encrypted store. Answers 500 if the secret could not be saved, or, with its own message, if it was saved to its file but a copy in `.env` could not be cleared and still overrides it. | `secret` (at least 20 characters) |
| POST | `/api/settings/discord-bot/choice` | Owner-only. Persist the hosted/self-hosted deployment choice immediately, ahead of role config or enabling the adapter. Does not restart the console. While `hosted` is chosen and no server is connected, the adapter refuses every request. `self-hosted` ends a hosted connection: the server is first removed from the hosted bot service (`removal`, see [ending a connection](#ending-a-hosted-connection)) and the token is replaced (`tokenReplaced`). `enable` and `role-ids` do the same when they are given `self-hosted`. | `deploymentChoice` (`"hosted"` or `"self-hosted"`) |
| POST | `/api/settings/server-startup` | Choose whether the Battlegroup starts automatically when the Console boots | `autoStartBattlegroup` (boolean) |
| GET | `/api/settings/webhooks` | Webhook notification settings, limits, map types (`mapCategories`) and the last delivery per webhook. URLs and signing secrets are never returned (`hasUrl`, `urlHint`, `hasSigningSecret`). Requires `settings:read`; unavailable to API keys. See [webhooks](../integrations/webhooks/README.md) | None |
| POST | `/api/settings/webhooks` | Replace all webhooks (max 5). Omitting `url` / `signingSecret` for an existing `id` keeps the stored value; `signingSecret: ""` removes it. Invalid input returns 400. Requires `settings:write`; audited without URLs | `updateCheckMinutes` (30–1440), `webhooks[]`: `id`?, `name`, `type` (`discord`/`generic`), `url`?, `signingSecret`?, `enabled`, `events` (`serverRestart`, `mapStarted`, `mapStopped`, `gameUpdate`, `consoleUpdate`), `restartScopes` (`battlegroup`/`map`/`service`), `restartTriggers` / `mapTriggers` (`manual`/`automatic`), `restartFailuresOnly`, `mapCategories`, `discordMentionRoleId`, `discordMentionOn` (`never`/`failures`/`always`) |
| POST | `/api/settings/webhooks/test` | Send a test message to a saved webhook; returns `{ ok, status, error }`. 404 for an unknown id. Requires `settings:write`; rate-limited and audited | `id` |
| GET | `/api/settings/experimental-tanks` | Experimental Tanks state, plus `queuedEntryId` and `queuedEnabled` when a change is queued behind the restart queue | None |
| POST | `/api/settings/experimental-tanks` | Enable or disable Experimental Tanks (restarts Hagga) as a task | `enabled` (boolean), `confirmRestart: true` |
| GET | `/api/settings/encrypted-api` | Encrypted API access state (`available`, `enabled`, `running`, `state`, `health`, `port`, `fingerprint`); no secret. See [encrypted-api.md](encrypted-api.md) | None |
| POST | `/api/settings/encrypted-api` | Turn the HTTPS front door on or off. Helper-script failures return 502. Audited | `enabled` (boolean) |
| GET | `/api/settings/realtime-agent` | Optional position-agent status (`available`, `installed`, `running`, `state`, `reachable`, `reason`, `busy`). Requires `settings:read`; unavailable to API keys | None |
| POST | `/api/settings/realtime-agent` | Build/start or remove the optional position agent. Requires `settings:write`; unavailable to API keys and addons. Setup grants host process access; see [realtime.md](realtime.md). Returns 409 while another change runs and 502 if setup/removal fails | `enabled` (boolean), `confirmed: true` when enabling |
| POST | `/api/settings/console-access/confirm` | Confirm a pending `ADMIN_ALLOWED_IPS` review. 409 if the list would block the caller or the review is stale | `confirmed: true`, `fingerprint` |
| POST | `/api/settings/discord-oauth/disable` | Turn Discord sign-in off. Requires `settings:disable-discord-oauth` (owner-only by default); audited. Takes effect in the running process at once and ends every Discord session; the `.env` change needs a restart. Returns `{ ok, restartRequired, restartToken }` and marks the restart pending (`consoleRestartPending` on `GET /api/auth/me` for sessions that may read settings, until the console restarts); 400 when Discord sign-in is not configured, the body is not a JSON object, or the password or second-factor proof is wrong; 429 when the shared credential-proof limiter trips | `currentPassword`, plus `totpCode` when a second factor is enrolled |
| POST | `/api/settings/discord-oauth/enable` | Turn Discord sign-in back on after a disable. Requires `settings:enable-discord-oauth`; audited; no password proof, since it only restores an existing sign-in option. Returns `{ ok, restartRequired, restartToken }` and marks the restart pending (`consoleRestartPending` on `GET /api/auth/me` for sessions that may read settings, until the console restarts); 400 when Discord sign-in is not disabled, or when the configuration was forgotten in this process and must be set up again | None |
| POST | `/api/settings/discord-oauth/forget` | Clear the whole Discord sign-in configuration: the client, guild and role-mapping settings in `.env` and the stored client secret. Requires `settings:forget-discord-oauth`; audited, with the cleared non-secret values recorded so a mistaken forget can be recovered. Ends every Discord session at once. Returns `{ ok, restartRequired, restartToken }` and marks the restart pending (`consoleRestartPending` on `GET /api/auth/me` for sessions that may read settings, until the console restarts); 400 when nothing is configured, when `DISCORD_OAUTH_CLIENT_SECRET` is set as an environment variable (remove it first), or on a wrong proof; 500 if the secret file cannot be deleted after the settings were cleared | `currentPassword`, plus `totpCode` when a second factor is enrolled |
| GET | `/api/settings/console-https` | Status of the optional HTTPS connection to the Console: `providers` (detected connectors), `provider`, `enabled`, `busy`, `phase`, `target`, `ngrokTokenSaved`, `running`, `url`, `approvalUrl`, `verified`, `error`. Console owner browser session only: any other tier, and any API key, gets 403 whatever the IAM policy says. Requires `settings:read` | None |
| POST | `/api/settings/console-https` | Start, stop or re-detect the HTTPS connection. Same owner-only rule as the GET (403 otherwise); also requires `settings:write`. `start` returns 202 `{ accepted }` and is audited; 400 for an unknown provider, a missing confirmation or a bad ngrok token; `stop` returns `{ ok }` and is audited; `detect` returns `{ providers }`; any other `action` returns 400 | `action` (`start`\|`stop`\|`detect`); for `start`: `provider` (`cloudflare`\|`tailscale`\|`ngrok`), `confirmed: true`, `token?` (ngrok authtoken, needed unless one is saved) |

---

## Localization (i18n)

`settings:write` is the owner tier only under the default policy. The two read routes are public, and the `mesh` routes authenticate with signed headers from an enrolled peer instead of a session.

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/i18n/languages` | Language catalog and status. **Public: no session or key** | None |
| GET | `/api/i18n/translations` | Reviewed UI-phrase translations for one language. **Public** | `lang?` (default `EN`; 400 if unsupported) |
| POST | `/api/i18n/translate` | Translate and cache reviewed UI phrases (400 with `rejectedUnreviewedCount` for any phrase that is not reviewed). `settings:write` | `lang?` (default `EN`; 400 if unsupported), `texts[]` (first 250 are used) |
| POST | `/api/i18n/key` | Store the DeepL API key encrypted at rest. `settings:write` | `apiKey` (10-256 characters) |
| DELETE | `/api/i18n/key` | Remove the stored DeepL key. `settings:write` | None |
| POST | `/api/i18n/settings` | Save peer-sync mesh settings. `settings:write` | `peerSyncEnabled?`, `peers?[]`, `replacePeers?`, `meshEnrollmentKey?`, `generateMeshEnrollmentKey?`, `triggerPeerSync?` |
| POST | `/api/i18n/sync-all` | Pull peer packs, then translate every database language. `settings:write` | `languages?[]` |
| POST | `/api/i18n/suggestions` | Submit a community translation correction (`community:suggest-translation`, available to every tier; 201 receipt, 502 on delivery failure) | `lang`, `source`, `translation` (max 1800 characters), `credit?` (max 60) |
| GET | `/api/i18n/mesh/manifest` | Peer-mesh manifest as an encrypted envelope. 403 when peer sync is disabled or the headers do not verify | None |
| GET | `/api/i18n/mesh/pack` | Peer-mesh language pack (same authentication) | `lang` (query; any supported language except `EN`) |
| POST | `/api/i18n/mesh/push` | Peer-mesh pack push (same authentication) | `envelope` |

---

## IAM Policies

Per-tier Allow/Deny documents for the action catalog. Architecture and evaluation order: [../console-iam.md](../console-iam.md).

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/settings/iam/policies` | Active policy store, plus `actions`: the full sorted catalog of valid action names | None |
| PUT | `/api/settings/iam/policy` | Validate and atomically save the complete policy store | Policy store object (every tier) |
| POST | `/api/settings/iam/policy/test` | Evaluate one action for one tier without changing policy | `action`, `tier` |

`PUT` refuses two kinds of bad action name, each with its own `400` payload:

- **`unknownActions`** — the name matches nothing in the catalog. The test is
  whether a pattern matches at least one catalogued action, so wildcards remain
  legal (`players:*`, `bases:delete-*`) while near-misses that match nothing
  (`player:*`, `players:reset-*`) are rejected. This matters because the failure
  is asymmetric: a misspelled action in an `Allow` grants nothing, but in a
  `Deny` it withholds nothing while reading exactly like a restriction.
- **`deprecatedActions`** — the name is one the catalog used to have
  (`players:mutate`, `guilds:mutate`, `blueprints:mutate`, `addons:mutate`). Each
  entry carries `successors`, so the edit is mechanical. These still evaluate
  with their original meaning, so a stored policy keeps working; only saving is
  refused. See [../console-iam.md](../console-iam.md#upgrading-a-policy-that-names-a-removed-action).

`POST .../test` returns `known` alongside `allowed`. A misspelled action answers
`allowed: false`, which reads as a working `Deny`; `known: false` is what separates a
real denial from a typo.

---

## API Keys

API keys are named, revocable bearer credentials. Review [item creation and vehicle spawning permissions](api-keys.md#who-can-create-items-and-vehicles) before granting Read+Write on Players or Bases.

| Method | Route | Description | Parameters |
|--------|-------|-------------|------------|
| GET | `/api/settings/api-keys` | List API keys, without any secret or hash. Each key carries `lastDeniedAt` and `lastDeniedAction` (both null when unset) | None |
| GET | `/api/settings/api-keys/catalog` | List the namespaces a key can be scoped to, and whether each supports writes | None |
| POST | `/api/settings/api-keys` | Create a key. Returns the full key once, in `secret` | `name`, `scopes?` (map of namespace to `"read"` \| `"write"`, or to an array of explicit action names; only the array form can grant actions a level never covers, such as `backups:download-system`), `expiresAt?` (ISO date or null), `rateLimitPerMinute?` (1-10000, default 60) |
| PUT | `/api/settings/api-keys/{id}` | Update a key. `scopes` replaces wholesale. The response carries `lastDeniedAt` and `lastDeniedAction` (both null when unset) | `id`, `name?`, `scopes?`, `enabled?`, `expiresAt?`, `rateLimitPerMinute?`, `clearLastDenied?` (`true` dismisses the recorded refusal; any other value is a 400) |
| DELETE | `/api/settings/api-keys/{id}` | Revoke a key permanently | `id` |

These five routes map to `settings:read` and `settings:write`, and the `settings` namespace is permanently denied to API keys — so a key can never list, create, or revoke keys, including itself. Key management is a browser-session operation only.

`POST` returns `{ key, secret }`. `secret` is the only time the full key exists outside the server; only its SHA-256 hash is stored, so a lost key must be revoked and replaced rather than recovered.

A key omitting `scopes` is created with no access at all. Unrecognised namespaces, unrecognised levels, and the permanently denied `settings`, `database`, `setup` and `community` namespaces are dropped rather than coerced — nothing falls back to `"read"`. A `"write"` level on `updates` or `addons`, whose writes are denied to keys, is stored as `"read"`.

Invalid input to the create and update routes — a blank or over-long name, or an expiry that is not a future date string — returns `400` with the reason.

Requests authenticated by a key return `401` when the credential is invalid, disabled or expired, `403` when the key's scopes do not cover the route's action, and `429` with a `retry-after` header when the key exceeds its per-minute limit (or, for failed credentials, when a client address exceeds 30 rejected attempts a minute). A request carrying no `Authorization` header is unaffected and uses the browser session as before.

---

## Discord Adapter (Experimental)

All Discord adapter endpoints require the adapter bearer token (`DUNE_DISCORD_ADAPTER_TOKEN`). The adapter is disabled by default (404 `adapter_disabled`); enable with `DUNE_DISCORD_ADAPTER_ENABLED=true`.

Only `health`, `catalog` and `version` are `GET`, and they need the bearer token alone. `backups/list` is `POST` and needs an actor with `backups:read` (a `GET` answers 403 `actor_required`). Every other route is `POST` with an `actor` object in the JSON body (`guildId`, `channelId`, `userId`, `username`, `roleIds`, optional `interactionId` and `commandName`). The actor's role tier decides which capability the route may use. The Capability column lists the capability each route checks. Discord role tiers map to capabilities in `integrations/discord/policy.js`.

On a hosted connection, a route that takes an actor answers 403 `guild_mismatch` when `actor.guildId` is not the connected Discord server, before the role check and before any status, command or player lookup runs. While the hosted bot is chosen, or the token has been given to the hosted service, and no server is connected, every adapter route answers 403 `guild_mismatch`, `health`, `version` and `catalog` included. A self-hosted adapter accepts any `guildId`. When the console could not read its saved settings at start-up, every adapter route answers 503 until they are read again (`settings/discord-bot/restart`). See [the adapter contract](../integrations/discord-control-bot/api-adapter-contract.md#server-binding-on-a-hosted-connection).

See [../integrations/discord-integration/README.md](../integrations/discord-integration/README.md) for setup and configuration, or [../integrations/discord-control-bot/api-adapter-contract.md](../integrations/discord-control-bot/api-adapter-contract.md) for the full adapter contract.

### Health & Status

| Method | Route | Description | Capability |
|--------|-------|-------------|-----------|
| GET | `/api/integrations/discord/health` | Adapter health, live and planned route lists, role-policy configuration and `protocolVersion` | None (bearer token only) |
| GET | `/api/integrations/discord/version` | Console version | None (bearer token only) |
| GET | `/api/integrations/discord/catalog` | Command catalog (names, descriptions, capabilities and minimum tiers for every live route, machine-readable). Read-only metadata about route shape, not game or player data (see `commandCatalog.js`) | None (bearer token only) |
| POST | `/api/integrations/discord/status` | Server status | `status:read` (`logs:read` when the body sends `diagnostic: true`) |
| POST | `/api/integrations/discord/readiness` | Service readiness | `readiness:read` |
| POST | `/api/integrations/discord/services` | Services list | `services:read` |
| POST | `/api/integrations/discord/population` | Aggregate player population (no per-player detail) | `population:read` |
| POST | `/api/integrations/discord/servers` | Server list (`dune servers` output) | `services:read` |
| POST | `/api/integrations/discord/ports` | Port list (`dune ports` output) | `services:read` |
| POST | `/api/integrations/discord/db` | Database status (runs the `dbStatus` command; it does not accept a query) | `services:read` |

### Logs & Monitoring

| Method | Route | Description | Capability |
|--------|-------|-------------|-----------|
| POST | `/api/integrations/discord/logs` | Last 50 sanitized log lines for one service (`service` in the body) | `logs:read` |
| POST | `/api/integrations/discord/ops/activity` | Ops activity | `ops:activity:read` |
| POST | `/api/integrations/discord/ops/combat` | Ops combat stats | `ops:combat:read` |
| POST | `/api/integrations/discord/ops/resources` | Ops resources | `ops:resources:read` |
| POST | `/api/integrations/discord/ops/economy` | Ops economy | `ops:economy:read` |
| POST | `/api/integrations/discord/ops/inventory` | Ops inventory | `ops:inventory:read` |
| POST | `/api/integrations/discord/ops/soc` | Ops SOC summary | `ops:soc:read` |
| POST | `/api/integrations/discord/ops/prometheus` | Ops Prometheus metrics | `ops:prometheus:read` |

Ops responses are bounded by `DUNE_OPS_QUERY_TIMEOUT_MS` (default 5000) and `DUNE_OPS_MAX_RESPONSE_BYTES` (default 65536). `ops/location` and `ops/dashboard` are declared but planned: they answer 404.

### World State

| Method | Route | Description | Capability |
|--------|-------|-------------|-----------|
| POST | `/api/integrations/discord/map-state` | Map list | `maps:read` |
| POST | `/api/integrations/discord/maintenance` | Runs the readiness check (it does not change maintenance mode) | `readiness:read` |
| POST | `/api/integrations/discord/backups/list` | Backup list (metadata only, at most 100 rows) | `backups:read` (Moderator and above) |
| POST | `/api/integrations/discord/broadcast` | Send an in-game broadcast (`message`, truncated to 200 characters). 403 `writes_disabled` unless `DUNE_DISCORD_WRITES_ENABLED` is true; the stock `docker-compose.web.yml` does not forward that variable | `broadcast:send` |
| POST | `/api/integrations/discord/announcements` | Read the player-announcement settings | `maps:read` |

### Inventory & Players

| Method | Route | Description | Capability |
|--------|-------|-------------|------------|
| POST | `/api/integrations/discord/players/link` | Link Discord to player. Limited per user and per user and character, never per character across users (429 `link_rate_limited` for the caller's own limit); every other outcome returns the same `pending` reply | `player-link:write` |
| POST | `/api/integrations/discord/players/link/verify` | Verify player link. After 5 wrong codes in 10 minutes a user gets 429 `verify_rate_limited` until the window passes (held in memory: a restart clears it; the code is 30 bits and lives 5 minutes); a correct code does not count | `player-link:write` |
| POST | `/api/integrations/discord/players/unlink` | Unlink Discord from player | `player-link:write` |
| POST | `/api/integrations/discord/players/me` | Get the linked player | `inventory:read` |
| POST | `/api/integrations/discord/players/inventory` | Get the linked player's inventory | `inventory:read` |
| POST | `/api/integrations/discord/players/storage` | Get the linked player's storage | `storage:read` |
| POST | `/api/integrations/discord/players/find` | Search items across the linked player's holdings | `inventory:read` |
| POST | `/api/integrations/discord/players/inventory-search` | Search inventory | `inventory:read` |

The `player` field on `inventory`, `storage`, `find` and `inventory-search` looks up another player and is Admin-only; any other tier gets 403 `lookup_not_allowed` and the attempt is audited. Everyone else reads their own linked player.

### Guilds

| Method | Route | Description | Capability |
|--------|-------|-------------|------------|
| POST | `/api/integrations/discord/guilds/storage` | Get guild storage | `guild:read` |
| POST | `/api/integrations/discord/guilds/find` | Search items across the linked player's guild | `guild:read` |

### Hosted Bot Registration

**The hosted path is not verified end to end.** With `MENTAT_LINK_CONSOLES_BASE_URL` set, the Console can have the hosted bot service confirm three things: that this server is registered with this Console, that the service holds the same roles, and that a registration was removed. Each is what the service answered. The Console cannot look at Discord itself or see whether the bot works there, so the hosted setup always shows a "Not verified end to end" notice. The requests are tested against a stand-in for the service; they have not been run against a real service, its proxy or Discord. Without the value nothing can be confirmed, and Settings shows only what is active on this Console and "Not confirmed by the hosted bot service". The self-hosted path is not affected.

| Method | Route | Description | IAM Action | Tier |
|--------|-------|-------------|-----------|------|
| GET | `/api/integrations/discord/hosted-bot/oauth/start` | Begin hosted bot registration OAuth flow (Discord login) | `settings:discord-bot-hosted-oauth` | owner |
| GET | `/api/integrations/discord/hosted-bot/oauth/callback` | OAuth callback handler for hosted bot registration | `settings:discord-bot-hosted-oauth` | owner |
| POST | `/api/integrations/discord/hosted-bot/register` | Complete hosted bot registration with OAuth token and adapter secret | `settings:discord-bot-hosted-register` | owner |
| POST | `/api/integrations/discord/hosted-bot/auto-invite/start` | Start the fully-automated auto-invite flow: silently enables the hosted-bot adapter token if needed, asks mentat-link to mint a pending state, and returns the single Discord consent-screen `authorizeUrl` for the console to open in a popup | `settings:discord-bot-hosted-oauth` | owner |
| GET | `/api/integrations/discord/hosted-bot/auto-invite/complete` | Popup return leg reached via mentat-link's signed bounce page; verifies the double-submit state cookie and renders a small page that `postMessage`s the outcome (`ok`/`guildName`/`reason`/`reclaimed`/`confirmationId`) back to the opener before closing | `settings:discord-bot-hosted-oauth` | owner |
| GET | `/api/integrations/discord/hosted-bot/auto-invite/confirmation-status` | Completion-signal poll: forwards `confirmationId` to mentat-link's own `/confirmation-status` proxy and returns `{status, guildName?}`; on `status: "confirmed"`, persists the connected guild the same way the old `/register` route does | `settings:discord-bot-hosted-oauth` | owner |
| POST | `/api/integrations/discord/hosted-bot/auto-invite/abandon` | Ends a connection attempt that never got an answer (the Discord window was closed, or the wait ran out). Only the browser that started the attempt may end it: it must hold the attempt's state cookie (until the Discord window returns) or confirmation cookie, otherwise the answer is 409 and nothing changes; ending it also retires the attempt, so a Discord window that returns later cannot complete it. When the browser holds a confirmation id, the hosted service is asked first: if the owner has confirmed there, the connection is recorded and nothing is replaced (`confirmed: true`); if the service cannot be reached, or says confirmed without a usable guild id, nothing is changed (`unverified: true`). Otherwise it replaces the token shared with the hosted bot service, clears the shared marker and, when the hosted setup itself turned the adapter on (recorded when it did, hosted choice, no roles mapped), disables it again; an adapter the operator enabled earlier stays on. Returns `{ok, tokenReplaced, disabled}` plus `confirmed` or `unverified` in the two cases above; does nothing once a connection is confirmed | `settings:discord-bot-hosted-oauth` | owner |
| GET | `/api/integrations/discord/hosted-bot/registration` | Asks the hosted bot service, with a signed request, what it holds for the connected server. Changes nothing. Answers 200 with a `state` (below) | `settings:discord-bot-read` | owner |
| POST | `/api/integrations/discord/hosted-bot/roles/sync` | Sends the saved Player, Moderator and Admin role IDs to the hosted bot service again. Takes no body fields. Answers 200 with `{roleSync}` (below) | `updates:apply` | owner |
| POST | `/api/integrations/discord/hosted-bot/unregister/retry` | Asks the hosted bot service again to remove a server ([below](#ending-a-hosted-connection)). Body: `id` of the removal. Answers 200 with `{hostedBotRemovals}`, 404 when there is no such open removal, or 409 while a server is being connected | `settings:discord-bot-disable` | owner |
| POST | `/api/integrations/discord/hosted-bot/unregister/forget` | Stops asking for an open removal and deletes its key, or takes away the message about a finished one. Body: `id`. Answers as above | `settings:discord-bot-disable` | owner |

`GET .../hosted-bot/registration` returns `{state, checkedAt?, reason?, roleMappingHash?, registrationUpdatedAt?, roleSync?}`:

| `state` | Meaning |
|---------|---------|
| `off` | `MENTAT_LINK_CONSOLES_BASE_URL` is empty. Nothing is asked |
| `not_connected` | No hosted connection is recorded. Nothing is asked |
| `confirmed` | The service has the server registered with this Console, and the control key that signed belongs to that registration |
| `suspended` | Registered, but the bot was removed from the Discord server |
| `unregistered` | The service has ended the registration |
| `register_again` | The connection has no usable control key: none was made, it was lost, or the adapter token has changed since. The server has to be connected again |
| `older_service` | The service, or the proxy in front of it, does not offer this read |
| `unreachable` | The service gave no answer. `reason`: `timeout`, `unreachable` or `service_error` |
| `refused` | The service answered, but did not confirm. `reason`: `unauthorized` (no key was accepted), `server_check_failed` (the service works but could not check this server), `rate_limited`, `unavailable`, `proxy_refused`, `console_mismatch`, `invalid_request`, `conflict`, `bad_response`, or `changed` when the connection changed during the read |

`checkedAt` is the Console's own time of the attempt. `roleMappingHash` is the hash of the roles the service holds; `roleSync` is how they compare with the saved ones. `confirmed` is about the registration only: the service's own answer stays the same after the adapter token has changed on the Console, which is why the Console checks that itself (`register_again`). A read usually takes well under a second and at most about 25 seconds when the service is slow, and requests made at the same time share one. Each read that asks the service is audited as `hosted-bot.registration.read` with the state and reason, without keys, signatures or text from the service.

`roleSync` is `{state, reason?, checkedAt?, recheckInSeconds?, noRoles?, unknownRoles?, rolesNotChecked?}`. The Console sends the whole mapping, one request at a time, after `role-ids` (or `enable` on an enabled adapter), after a server was connected when at least one role is set, and on `roles/sync`. `DISCORD_OWNER_ROLE_IDS` is not sent.

| `state` | Meaning |
|---------|---------|
| `synced` | The service holds the same roles. `noRoles`: none are set. `unknownRoles`: how many the bot did not find in the Discord server when they were sent. `rolesNotChecked`: the bot could not see the server's roles then |
| `pending` | `reason` `sending`: a request is under way. `unanswered`: a request got no answer and may still take effect. The Console reads the registration again after `recheckInSeconds` (240 seconds after the request) and sends the roles again if they differ. Until then nothing is called `synced` |
| `differs` | The service holds other roles. `noRoles`: none are set on the Console |
| `unconfirmed` | It is not known which roles the service holds. `reason` is the state or reason of the read, or `changed` when the connection changed while the roles were sent |
| `conflict` | The same role has more than one access level. Nothing was stored by the service |
| `failed` | The roles were not sent, or the service did not confirm that it took them; it may hold the same ones from before. `reason`: `everyone_role`, `invalid_role_id` (17 to 20 digits), `too_many_roles` (250 per level), `hash_mismatch` (the service answered with other roles), `internal`, or a reason of the read above |
| `older_service` | The service takes no roles from a Console |
| `register_again` | No usable control key, as above |
| `off`, `not_connected` | Only in the answer of `roles/sync`; elsewhere `roleSync` is left out |

Role IDs can be saved with 15 to 21 digits, as before; the service takes 17 to 20. `synced` says nothing about whether the bot can reach the Console. `sending` is also the answer when a request takes longer than 15 seconds; it goes on. Each request and each later check is audited as `hosted-bot.roles.sync` with the trigger (`save`, `connect`, `retry` or `recheck`), state and reason, without role IDs or keys; saves that wait for the same request share its row. Role IDs changed by editing `.env` are not sent by themselves: the state is then `differs`. A check that is still open is kept in `runtime/generated/discord-hosted-bot-role-sync.json` (the server ID, a fingerprint of the key and times, no keys or roles), so it survives a restart; the file is removed when the check is done. The Console stops after five checks, and at once when the connection ends or is made anew. An older release ignores the file.

The hosted bot service's endpoints have no built-in default. When they are not set, `POST /api/integrations/discord/hosted-bot/register` (needs `MENTAT_BACKEND_REGISTER_URL`), `POST /api/integrations/discord/hosted-bot/auto-invite/start` (needs `MENTAT_LINK_AUTO_INVITE_START_URL`, `AUTO_INVITE_DISCORD_REDIRECT_URI` and `AUTO_INVITE_DISCORD_CLIENT_ID`) and `GET /api/integrations/discord/hosted-bot/auto-invite/confirmation-status` (needs `MENTAT_LINK_CONFIRMATION_STATUS_URL`) answer `503` with `{ "error": "The hosted bot service is not configured on this console. Ask the console owner to set it up.", "reason": "hosted_service_not_configured" }` before doing any other work or making any outbound request. `GET /api/settings/discord-bot` reports `hostedServiceConfigured` (`true` only when all five are set) and `hostedControlConfigured` (`true` when `MENTAT_LINK_CONSOLES_BASE_URL` below is set).

`MENTAT_LINK_CONSOLES_BASE_URL` is an optional sixth value: the `https://` address of the service's console API, ending in `/api/consoles`. While it is empty nothing changes. When it is set, `register` and `auto-invite/start` also send a new control key with the registration, with which the Console signs requests about its own registration. The key is stored only in `runtime/secrets/discord-hosted-bot-control-key.json` (mode 0600; `...-control-key-pending.json` until the registration is known to be in force). No route returns it, and it is deleted with the connection. A Console that connected before this was set has no key and has to connect once more to get one; until then everything else keeps working. The service is asked first whether it supports control keys; if not, the registration is sent without one. The key is used by `GET .../hosted-bot/registration` and for sending the roles, both above.

A release from before this feature does not know these two files. After going back to one, delete both. After the next upgrade the Console then counts as connected without a key, until it connects once more.

#### Ending a hosted connection

`disable`, `regenerate-token`, and `choice`, `enable` or `role-ids` with `self-hosted` end a connection in this order: the Console puts the removal on file, sends the service a signed unregister request, reads the registration to check that it is gone, and then makes its own change. The Console's change is made whatever the service answers. The service is asked to let the bot leave the Discord server. The answer can take up to about a minute. While it runs, `register`, `auto-invite/start` and `auto-invite/abandon` answer 409.

`removal` in the answer, and each entry of `hostedBotRemovals` in `GET /api/settings/discord-bot`, is `{id, guildName, trigger, state, reason?, bot?, unfinished?, requestedAt, lastTryAt?, nextTryAt?, until?}`:

| `state` | Meaning |
|---------|---------|
| `removed` | The service answered that everything is removed, and a signed read then said `unregistered`. `bot`: `left`, `already_absent`, `kept`, or `failed` (the bot could not leave; remove it in Discord) |
| `pending` | Not confirmed. `reason`: `timeout`, `unreachable`, `service_error`, `unavailable`, `rate_limited`, `unregister_in_progress`, `not_verified` (the read failed) or `not_configured` |
| `failed` | Not confirmed, and the service refused. `reason`: `unauthorized`, `console_mismatch`, `proxy_refused`, `unsupported`, `not_all_removed`, `still_registered`, `bad_response`, `not_saved` (the removal could not be put on file and is not tried again), or another reason of the read above |
| `local_only` | The owner chose not to ask the service, or to stop asking |
| `expired` | Not confirmed in time. The Console has stopped |
| `not_asked` | The connection had no control key to ask with |
| `unknown` | A connection attempt that the service may have completed; the Console could not find out. `guildName` is empty |

`pending` and `failed` are tried again after 1, 5, 30 and 120 minutes and then every 6 hours, also after a restart, for 7 days (`REMOVAL_RETRY_WINDOW_MS` in `hostedRemovals.js`) and at least 8 tries. While a server is being connected they wait, because the service still takes the old key until the owner has confirmed. Every try sends the same `Idempotency-Key`, so the service does the work once; a key that the service refuses as used is replaced. Connecting the same server again ends its removal. `unfinished` means that the Console could not make its own change yet, for example on a full disk; it tries that again too, and at the next start before it answers any request.

A connection attempt that ended without a confirmation can still be completed on the service's side: the owner confirms late, or the answer to `register` got lost. The Console looks for that, for about an hour and longer while the service gives no answer, and removes the registration if it finds one. It asks about an invite every 2 minutes, because the service forgets a confirmation after 5. When it could not ask in time, or the service no longer knows an invite whose time was not up, for example after a restart of the service, the state is `unknown`. An answer without a status, such as a page from a proxy, counts as no answer. An invite that a newer one may have replaced, or whose time was up, is forgotten without a message. It has nothing to ask with when the Discord window never came back. An owner who confirms while the attempt is still open is connected, also when the page has been closed. All of this needs a control key: without `MENTAT_LINK_CONSOLES_BASE_URL`, or with a service that takes no key, only the open page hears of a confirmation. Connecting a different server while one is connected ends the first connection in the same way (`trigger` is `other_server`).

The open removals are in `runtime/secrets/discord-hosted-bot-removals.json` (mode 0600) with the control keys that sign the requests. The keys are deleted when a removal is finished. A key in this file gives no access to this Console, and no route returns it. The adapter token is not in it. A file with damaged content is set aside as `discord-hosted-bot-removals.json.damaged`; it can still hold keys, so delete it once the bots are gone. Each try is audited as `hosted-bot.unregister` with `source`, `trigger`, `state`, `reason` and `bot`, without keys, tokens or server IDs.

`.env` has one new value, `DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED_FINGERPRINT`, written by the Console: a hash of the token that was given to the service. The record that the token was shared, and the connected server, count only for that token. A connection from an older release has no hash and keeps working. An older release ignores the value and the removals file. After going back to one, delete the removals file, and either delete the value from `.env` or connect the server again after the next upgrade: if the older release connected with another token, the newer one otherwise treats the connection as not made and refuses its requests. Leaving for `self-hosted` in that state still replaces the token.

---

## Implementation Details

### Rate Limiting
- Most mutation endpoints are rate-limited per user session and IP address
- Limits are typically 20 requests/minute per session+IP combination
- Exceeding limits returns `429 Too Many Requests`

### Confirmation Phrases
Destructive/dangerous operations require exact confirmation phrases in the request body:
- Examples: `"DELETE ITEM"`, `"SAVE ITEM"`, `"SET MAP MODE"`, `"CLEAN INVENTORY"`
- This is independent of any client-side dialog and provides server-side protection
- All required confirmations are listed in the endpoint tables above

### Error Responses
Failed requests return error objects:
```json
{
  "error": "...",
  "reason": "...",
  "details": { ... }
}
```

### Pagination
List endpoints with paginated results use these query parameters:
- `q` — search query (optional)
- `page` — page number (default: 0)
- `pageSize` — results per page (default: 50; `/api/players/online` defaults to 200)
- `sortColumn` — column to sort by
- `sortDirection` — "asc" or "desc"

Results include:
- `totalCount` — filtered result count
- `totalXxx` — unfiltered total (e.g., `totalPlayers`, `totalBases`)

### Task Tracking
Long-running operations return task objects:
```json
{
  "task": {
    "id": "task-uuid",
    "type": "...",
    "operation": "...",
    "status": "running|completed|failed",
    ...
  }
}
```

Poll status with `GET /api/setup/tasks/{id}` or stream with `GET /api/setup/tasks/{id}/stream` (Server-Sent Events).

### Database Mutations
- Read-only: queries starting with `SELECT`, `WITH`, `SHOW`, `EXPLAIN`
- Write-capable: `INSERT`, `UPDATE`, `DELETE`, `CREATE`, `ALTER`
- Write SQL (anything that needs `database:execute`) takes a full-database safety backup (origin `destructive-sql`) before it runs. The query response carries no `backupCreated` field.

### Authentication
- `/api/auth/2fa/setup`, `/api/auth/2fa/confirm` and `/api/auth/2fa/cancel` are
  reachable only with the short-lived enrollment-scope session issued by
  `/api/auth/2fa/enable` (owner-initiated setup) or by `/api/auth/login` after a
  recovery-code sign-in (re-setup). Besides those three routes that session can
  reach only `/api/auth/me` and `/api/auth/logout`.
- `/api/auth/discord/start` and `/api/auth/discord/callback` are public (they *create* the session) and sit behind the login rate limiter.
- All endpoints except `/api/health`, `/api/auth/login`, and `/api/auth/state`
  require either a bearer API key (`Authorization: Bearer …`, no cookie and no
  CSRF token — see [api-keys.md](api-keys.md)) or:
  - Session cookie: `asc_session`
  - CSRF token header: `x-csrf-token`
- Obtain CSRF token from `GET /api/auth/state`
- A scoped API key (`Authorization: Bearer dak_...`) replaces the cookie and CSRF token; see [api-keys.md](api-keys.md).
- Exceptions: the Discord adapter (`/api/integrations/discord/*`, its own bearer token), the public i18n reads (`GET /api/i18n/languages` and `/translations`), and the signed peer-mesh i18n routes (`/api/i18n/mesh/*`).

### Discord Adapter Auth
- The Console trusts the Discord user and roles supplied by the token holder. Keep this credential on the bot backend and follow the [actor verification requirements](../integrations/discord-control-bot/api-adapter-contract.md#required-actor-context).
- Uses bearer token: `Authorization: Bearer <DUNE_DISCORD_ADAPTER_TOKEN>`
- The Console checks `DUNE_DISCORD_ADAPTER_TOKEN` first, then the token file specified by `DUNE_DISCORD_ADAPTER_TOKEN_FILE` or `DUNE_BOT_API_TOKEN_FILE`. The [stock Compose setup](../integrations/discord-integration/README.md) forwards the direct token and `DUNE_BOT_API_TOKEN_FILE`.
- Enforces role-based capabilities per actor; game-data writes are disabled, and the only writes are `players/link`, `players/link/verify`, `players/unlink` (adapter-local) and `broadcast` (needs `DUNE_DISCORD_WRITES_ENABLED`, not forwarded by the stock compose file)

---

## Notes

- **Source of truth:** the route dispatch in `console/api/src/server.js` (`handleApi`), `console/api/src/services/i18nService.js` and `console/api/src/integrations/discord/routes.js`. The permission each route needs is in `console/api/src/actions.js`.
- **Coverage:** every route those files dispatch is listed here. When you add a route, add its row in the same change.
