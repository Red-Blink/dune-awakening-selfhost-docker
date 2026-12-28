# System Architecture Overview

**Status:** Current | **Last Updated:** December 2026

This document is the whole-system engineering reference for
`dune-awakening-selfhost-docker`. The repository's per-feature documentation
(indexed in [`docs/README.md`](../README.md)) is component-scoped; this
document describes how the pieces fit together end to end. It does not replace any
existing component doc — it links to them. Where this document and a
linked component doc disagree, the component doc is authoritative for that
component; open an issue to reconcile the discrepancy.

Audience: engineers working on this project's code (Core, the console, the
runtime scripts, the addon platform). For an operator-facing walkthrough of
running a server day to day, see [`docs/operator-guide.md`](../operator-guide.md).

The facts below are maintained against `main` and were verified by reading the
actual source files cited. Prefer the linked component documentation and source
when an exact count or implementation detail changes.

---

## 1. Component Map

The system is composed of several independently-deployed pieces, all coordinated
by shell scripts under `runtime/scripts/`:

```
                    ┌─────────────────────────────┐
                    │   Host (Linux, Docker)       │
                    │                               │
  operator ──SSH──► │  runtime/scripts/dune  (CLI) │
                    │        │                      │
                    │        ├─► docker-compose.yml           → orchestrator (SteamCMD)
                    │        ├─► docker-compose.web.yml        → console API + web (Web UI)
                    │        ├─► docker-compose.metrics.yml     → Prometheus + exporters (opt-in)
                    │        ├─► docker-compose.public-probe*.yml → public-probe (opt-in, started by the console)
                    │        ├─► docker-compose.tls-front.yml   → encrypted API front (opt-in)
                    │        ├─► docker-compose.realtime-agent.yml → position agent (opt-in)
                    │        └─► raw `docker run` for: Postgres, RabbitMQ, TextRouter,
                    │             BattlegroupDirector, the always-on world servers
                    │             (Survival_1, Overmap), ServerGateway, each
                    │             dynamically-spawned map partition (Deep Desert, ...),
                    │             and the Autoscaler / Coriolis Coordinator helpers
                    └─────────────────────────────┘
   docker-compose.socket-proxy.yml → manual overlay for docker-compose.web.yml (opt-in)
```

The always-on core path uses Compose for the `orchestrator` and web console;
the opt-in metrics, public-probe, encrypted-API and realtime-agent stacks each
run in their own Compose project. The actual gameplay containers (Postgres,
RabbitMQ, TextRouter, the Director, the Gateway, the always-on world servers,
and dynamically spawned map partitions) are started as raw `docker run`
containers by `runtime/scripts/start-all.sh` and related scripts, not by Compose.

### 1.1 The `orchestrator` container

Defined in `docker-compose.yml` (single service, `network_mode: host`,
Docker-socket bind-mounted). Built from `orchestrator/Dockerfile`
(`FROM ubuntu:24.04`, installs 32-bit compat libs required by the 32-bit
SteamCMD binary). Its entrypoint (`orchestrator/entrypoint.sh`) repairs
directory ownership for the non-root `dune` user, then drops privileges
(`runuser`/`gosu`/`setpriv`/`su`, in that preference order) before running
its default command, `dune daemon` — a Python CLI
(`orchestrator/dune_orchestrator.py`) with four subcommands: `daemon`
(sleep loop, keeps the container alive), `status`, `preflight` (disk-space
check, default minimum 25 GiB free), and `download` (installs SteamCMD on
first use, then runs it anonymously to fetch/validate the actual Dune
Awakening dedicated-server binaries into the shared `dune-server` named
volume). This container's sole job is managing the SteamCMD-installed game
binaries independently of whether the gameplay containers are running.

### 1.2 The console (`redblink-dune-docker-console`)

Defined in `docker-compose.web.yml` (`name:
dune-awakening-selfhost-docker`, a project name fixed for this file only,
independent of the main stack's resolved Compose project name — see §3).
Built from `console/api/Dockerfile` (`node:20-trixie`), `network_mode: host`,
listens on `ADMIN_BIND_HOST:ADMIN_BIND_PORT` (default `0.0.0.0:8088`;
`ADMIN_WEB_PORT` overrides the port). It runs as
`${DUNE_HOST_UID}:${DUNE_HOST_GID}`, which `dune console`
(`runtime/scripts/console.sh`) sets to the invoking host user (the Compose
fallback is `0:0`), and bind-mounts the whole repo at `/repo` and the Docker
socket. This is the Web UI — see §2.

### 1.3 The metrics stack (opt-in)

Defined in `docker-compose.metrics.yml`, run as a *separate* Compose
project (`${DUNE_COMPOSE_PROJECT_NAME}-metrics`, overridable with
`DUNE_METRICS_COMPOSE_PROJECT_NAME`) via `dune metrics`
(`runtime/scripts/metrics-stack.sh`). Four services: `dune-prometheus`,
`dune-node-exporter`, `dune-cadvisor`, `dune-postgres-exporter`, on the
external `dune-net` network. Prometheus publishes only on `127.0.0.1`
(`METRICS_PROMETHEUS_PORT`, default `9090`). See
[`docs/runtime/E2E-METRICS-TESTING.md`](../runtime/E2E-METRICS-TESTING.md).

### 1.4 The public probe (opt-in)

Defined in `docker-compose.public-probe.yml` (a small Go program,
`runtime/public-probe/main.go`, hardened: `read_only`, `cap_drop: [ALL]`,
`no-new-privileges`) plus a `docker-compose.public-probe-host.yml` overlay
that switches it to `network_mode: host` on native Linux (not WSL or Docker
Desktop). Requires three mandatory env vars
(`DUNE_PUBLIC_PROBE_SERVER_ID`, `_SECRET`, `_SIGNAL_URL`), which
`runtime/scripts/public-probe.sh` reads from
`runtime/generated/public-probe.env`; the console's public directory service
(§7.6) runs that script. This is the
mechanism backing the DuneDocker.app public server directory heartbeat —
see the root [`README.md`](../../README.md), "Public Server Directory." On
native Linux it confines direct ICE candidates to UDP `32000-32015`; when that
range is not permitted through the host and upstream network, the website's
relay path remains available.

### 1.4.1 Other opt-in Compose files

`docker-compose.tls-front.yml` runs `dune-tls-front`, the optional HTTPS front
door for the Console API (default port `8797`, managed by
`runtime/scripts/tls-front.sh` and Settings → Encrypted API Access; see
[`docs/console/encrypted-api.md`](../console/encrypted-api.md)).
`docker-compose.socket-proxy.yml` is an overlay applied by hand together with
`docker-compose.web.yml` (no script invokes it): it adds a `dune-docker-socket-proxy` container
(`tecnativa/docker-socket-proxy`, bound to `127.0.0.1:2375`) and points the
console at it instead of mounting the Docker socket directly.
`docker-compose.realtime-agent.yml` runs `dune-realtime-agent`, the optional
Realtime Data position agent (host networking, serves `127.0.0.1:8796`,
managed by `runtime/scripts/realtime-agent.sh` and Settings → API Keys; see
[`docs/console/realtime.md`](../console/realtime.md)).

### 1.5 The gameplay containers (raw `docker run`, not Compose)

Started/stopped/restarted by `runtime/scripts/start-all.sh` /
`stop-all.sh` / the `dune restart <target>` dispatch in
`runtime/scripts/dune`. In dependency order: Postgres → RabbitMQ →
TextRouter → BattlegroupDirector → the always-on world servers
(`Survival_1`, `Overmap`) → ServerGateway → dynamically-spawned/despawned
map partitions (via `dune spawn` / `dune despawn`). The Autoscaler
(`runtime/scripts/autoscaler.sh`) runs continuously in the `dune-autoscaler`
container (orchestrator image, started by `runtime/scripts/start-autoscaler.sh`)
to spawn/despawn dynamic maps based on demand signals it tracks under
`runtime/generated/autoscaler-*`. Its two loop intervals are tunable
(`DUNE_AUTOSCALER_INTERVAL`, default 5 s; `DUNE_AUTOSCALER_DEMAND_INTERVAL`,
default 2 s), and its
database queries go through the transport seam described in
[DATABASE.md §2.1](DATABASE.md#21-how-runtime-scripts-connect) — relevant
because this is the one process that queries Postgres continuously.

Director log-based scans share one reconnecting, timestamped log follower.
Its private, indexed cache retains the configured scan windows; replacing
Director clears evidence from the previous container. Travel checks run on
the demand interval, and unavailable log evidence defers recovery.
Chat repair snapshots existing bindings and repairs only missing bindings in
batches of at most 200. The optional `.env` values
`DUNE_AUTOSCALER_CHAT_EXCHANGE_REPAIR_SECONDS` (default 300) and
`DUNE_AUTOSCALER_CHAT_EXCHANGE_REPAIR_TIMEOUT_SECONDS` (default 60) are
forwarded when the Autoscaler is recreated.

`start-all.sh` also starts the `dune-coriolis-coordinator` container
(orchestrator image) and background loops for the Sietch override publisher,
the Deep Desert warm-up publisher and the spice-field override reconciler
(each tracked by a pid file under `runtime/generated/`).

---

## 2. The console (`console/api` + `console/web`)

### 2.1 API (`console/api/`)

- **Runtime:** plain Node.js (`engines.node >= 18.19.0`; the image ships
  Node 20), **no HTTP framework** — `src/server.js` is a monolithic
  dispatcher built directly on Node's `node:http` module: `handleApi()` is
  an ordered chain of path/method checks, and anything outside `/api/` is
  served from the built web bundle (`ADMIN_STATIC_DIR`). The production dependencies are `pg` and
  `yauzl` (zip reading for local addon testing, `services/addonTesting.js`)
  (`console/api/package.json`).
- **Entrypoint:** `src/server.js` (`npm start` → `node src/server.js`).
- **Test framework:** Node's built-in `node --test` (`npm test`), with tests
  under `console/api/test/`. Integration tests (suffixed
  `.integration.test.js`) spin up isolated per-test Postgres databases via
  `console/api/test-support/pgIntegrationDb.js` and must run at
  `--test-concurrency=1` (CI runs the suite that way,
  `.github/workflows/ci.yml`).
- **Key source modules** (non-exhaustive; see the file for the full list):
  `auth.js` (session/cookie auth), `apiKeys.js` (bearer API keys),
  `policy.js` (IAM policy evaluation), `actions.js` (route→action mapping),
  `rateLimit.js`, `audit.js`, `tasks.js`/`runner.js` (queued operations
  that run `runtime/scripts/dune`), `duneDb.js` (the large game-data
  query/mutation layer — the single largest source file in the repo),
  `db.js` (the Postgres connection pool), `addons.js` (the addon
  manager), `config.js` (env/secret loading), plus the `services/` and
  `integrations/discord/` directories (the latter is the Discord adapter —
  see §5).
- **Background work:** the API process is also the console's scheduler.
  `server.js` runs in-process timers: a 10-second tick (player ban
  enforcement, playtime and session tracking, Care Package, Welcome Back
  recovery, Message of the Day, player login messages, player
  announcements, addon scheduled jobs and queued deliveries, scheduled map
  messages, Landsraad presets, Bases auto-refill, the restart queue,
  automatic Docker cleanup, skipped in mock mode), plus chat history (5 s),
  combat history (30 s), webhook notifications (15 s), the market
  transaction recorder check and Server Activity wallet and transfer sampling
  (5 min), Instant Buyback (1 s, idle while off), the memory balancer and the death
  poller (each on its own interval, only when enabled), and the queue flush
  (every 5 s, `ADMIN_REFILL_FLUSH_INTERVAL_MS`), which applies queued
  generator and water refills, base and vehicle deletes, and base
  permission changes once their map is down. These run only while the
  console container is running.

### 2.2 Web (`console/web/`)

- **Stack:** React 19 + TypeScript, built with Vite 8
  (`npm run build` → `tsc -b && vite build`). No router or state-management
  library (`lucide-react` supplies icons); a main hand-written stylesheet
  (`src/styles.css`) plus smaller per-feature stylesheets.
- **Test framework:** Vitest (`npm test` → `vitest run`); CI also runs
  `npm run check:i18n` (translation catalog) and `npm run build`.
- **Structure:** `src/api/` (typed HTTP client modules, one per backend
  feature area), `src/features/` (one directory per Web UI feature area),
  `src/components/` (shared UI), `src/lib/` (utilities), `src/themes/`
  (per-browser Console Theme; see [`docs/console/themes.md`](../console/themes.md))
  and `src/skins/` (custom dashboard layouts).

### 2.3 Authentication and authorization

Full detail: [`docs/console-iam.md`](../console-iam.md) (current, and the
authoritative source for this subsection).

Authorization is a pipeline invoked per request inside `server.js`, not
framework middleware. Before any route runs, the request handler rejects a
request whose encrypted-API forwarding identity is invalid and, when an IP
allowlist is active (`ADMIN_ALLOWED_IPS`, applied only after it is confirmed
in Settings; review state in `runtime/generated/console-access-review.json`),
any client address not on it. `/api/health`, `/api/auth/*` (failed logins
are rate-limited per client address, 8 per 15 minutes, plus a global limit),
the Discord adapter routes (§5) and the public i18n routes are handled ahead
of the main gate. Every other `/api/` route then goes through:

1. **Principal.** An `Authorization: Bearer dak_<id>_<secret>` header is an
   API key (`apiKeys.js`; only a SHA-256 hash is stored, in
   `runtime/secrets/api-keys.json`), checked against a per-key request limit;
   an invalid key returns 401 (429 after repeated failures) and is audited. See
   [`docs/console/api-keys.md`](../console/api-keys.md). Without one,
   `auth.requireAuth()` verifies an HMAC-signed opaque session cookie
   (`asc_session`, 12h sliding expiry, `HttpOnly; SameSite=Lax`); for any
   mutating request it also requires a matching `x-csrf-token` header.
   Session state (identity, tier, CSRF token) is held server-side, never in
   the cookie itself. It is persisted to `runtime/generated/sessions.json`
   (mode 0600), each entry authenticated with an HMAC under a key derived
   from the admin password and session secret, so sessions survive a Console
   restart until they expire; changing either value discards them.
2. `actionForRoute()` (`actions.js`) — maps the HTTP method + path to one
   IAM action string.
3. `policy.evaluate()` (`policy.js`) — evaluates the session's tier
   against JSON policy documents with explicit **Deny > Allow > default
   Deny** precedence (AWS-IAM-style).
   An API key is additionally limited by its own scope map
   (`apiKeys.allows()`), which never grants the `settings`, `database`,
   `setup` or `community` namespaces.
4. An authenticated route with no action mapping is denied by default; a
   dedicated test (`test/rbacParity.test.js`) prevents merging a new route
   with no mapping. A route whose action depends on the request body
   re-checks with the narrower action (`requireAction()`).

Handlers then apply a mutation rate limit (`applyMutationRateLimit()`,
20 per minute, keyed by scope, session and client address) to
sensitive writes and record them with `audit()` in
`runtime/generated/web-admin-audit.jsonl`; the session id is never written
there.

Five tiers are defined: `owner`, `admin`, `moderator`, `player`,
`observer` (`policy.js`). Password login and `ADMIN_AUTH_DISABLED=1` both
always produce an `owner`-tier session. Policy documents persist to
`runtime/generated/iam-policies.json` (mode `0600`) via an atomic write; a
policy update that would strip the `owner` tier's `settings:write` action
is rejected outright — the deliberate anti-lockout guard.

**This IAM gate does not cover the Discord adapter.** Discord-originated
requests use a separate bearer-token + Discord-role-based capability check
(`console/api/src/integrations/discord/policy.js`) with its own five-tier
list (`public`, `observer`, `moderator`, `admin`, `owner`) — see §5.

### 2.4 Data layer

The console maintains one Postgres connection pool to the local game
database inside its own process (`db.js`, built on `pg`; recreated when the
database password is changed from the console). Server Transfer Import
(§7.2) additionally opens a short-lived, read-only pool to the source server.
The console and the dedicated game
server both write to the same `dune` schema, but they are separate OS
processes — the closed-source game server establishes its own connection
to Postgres independently; it does not share this repo's in-process `pg`
pool object. The `dune` schema is the game-world schema, populated
primarily by the closed-source dedicated server itself. A small number of
project-authored objects also live in this database, including the
`console_market_history` and `dune_console_combat` schemas and the Discord
adapter's `dune.discord_player_links` / `dune.discord_pending_links` tables.

**See [`DATABASE.md`](DATABASE.md) for the database itself** — the
encryption view layer, partition provisioning, the notify channels that
make a write take effect on a running map server, the capability probes
that absorb schema drift between game builds, and a domain map of the
tables. That document is the reference; this section only places the
database within the component map.

Backups of this database are covered by the `pg_dump`-based backup
pipeline — see
[`docs/console/database-backups.md`](../console/database-backups.md).

### 2.5 Addon platform

Implemented in `console/api/src/addons.js`. Community addons are fetched
from `https://raw.githubusercontent.com/Red-Blink/dune-docker-addons/main/index.json`,
verified by SHA-256 against the addon's manifest, and validated against a
fixed, hardcoded permission allowlist
(`ALLOWED_ADDON_PERMISSIONS`, e.g. `players:read`,
`files:addon-data`, `rewards:grant`, `players:message`, `database:write`,
`admin:grant-items`, `broadcast:send` — see the source
for the exact, current full list). An optional
`DUNE_SELF_UPDATE_TOKEN` (GitHub token), if configured, is attached to
the catalog index/manifest fetch only — it is never sent with the addon
archive download and never reaches installed-addon runtime code. An addon's
manifest (`addon.json`, `schemaVersion: 1`, `type: "ui"` only) declares
the permissions it wants; **installing an addon does not by itself grant those
permissions** — the permission list must be approved when the operator confirms
the install or enable, and `requireApprovedPermissions()` refuses an install or
enable whose requested permissions are not all approved. An update runs the
same check against the new manifest, so any newly requested permission must
be approved. Catalog entries also carry a
lifecycle state (`active`, `deprecated`, `unsupported`, `removed`, `blocked`);
the last three block installation. Addon files and state live under
`runtime/addons/` (`installed/`, `staging/`, `downloads/`, per-addon `data/`
and `deliveries/`, `state.json`). See
[`docs/addons/addon-runtime-api.md`](../addons/addon-runtime-api.md),
[`docs/addons/addon-item-grants.md`](../addons/addon-item-grants.md),
[`docs/addons/addon-scheduled-jobs.md`](../addons/addon-scheduled-jobs.md),
[`docs/addons/hardware-status.md`](../addons/hardware-status.md), and
[`docs/security/addon-provenance.md`](../security/addon-provenance.md)
for the developer-facing contract in full.

The operator-facing click path (the sidebar **Addons** page, implemented in
`console/web/src/features/addons/AddonsPanel.tsx`) is described in
[`docs/operator-guide.md`](../operator-guide.md) §6.

---

## 3. The `dune` CLI and Compose-project-name resolution

`runtime/scripts/dune` is the primary operational entry point once a
server is installed. The Web UI runs stack operations through the same
script (`runner.js` invokes `runtime/scripts/dune`); some console features
(for example addons and chat history) have no CLI equivalent. It dispatches
on its first argument to one of a few dozen subcommands (`init`, `start`, `stop`,
`status`, `ps`, `servers`, `spawn`, `despawn`, `autoscaler`, `ports`, `ping`,
`ready`, `logs`, `coriolis`, `restart <target>`, `stop-service`, `console`/`web`,
`metrics`, `update`, `self-update`, `restart-schedule`,
`ip-change-restart`, `encrypted-api`, `realtime-agent`,
`shutdown-protection`, `version`, `doctor`,
`storage`, `network`, `db`, `db-manage`/`database`, `secrets`,
`config`/`server`, `memory`, `memory-swap`, `sietches`, `maps`,
`deepdesert`, `admin`), each delegating to a dedicated script under
`runtime/scripts/`. Run `dune help` for the exact, current usage text; it
lives in the same file as the dispatcher.

Two behaviors are load-bearing enough to call out explicitly here because
they are easy to miss reading any single script in isolation:

### 3.1 Compose project name resolution (`runtime/scripts/compose-project.sh`)

Every invocation of `dune` resolves one Compose project name before doing
anything else, in this order: an explicit `DUNE_COMPOSE_PROJECT_NAME` env
var, then `COMPOSE_PROJECT_NAME`, then either of those keys already
persisted in `.env`, then live Docker inspection: the project that owns the
`dune-orchestrator` container (or the only project with an `orchestrator`
service, or the main project named in the console container's
environment), else the one Compose-project prefix that owns a complete set
of the five expected named volumes (`dune-server`, `dune-steam`,
`dune-cache`, `dune-generated`, `dune-work`). Only when none of these
exists does it fall back to the checkout directory's name. If more than one
complete volume set exists (or more than one project has an orchestrator)
and no explicit name settles it, resolution **errors out** rather than
guessing. Together with persisting the resolved name to `.env`, this keeps
a directory rename from silently orphaning an operator's existing game-data
volumes. This is also why this
project's main `docker-compose.yml` deliberately does not hardcode a
project `name:`. The separately-deployed `docker-compose.web.yml`,
`docker-compose.public-probe.yml`, `docker-compose.tls-front.yml` and
`docker-compose.realtime-agent.yml` each fix their own project name,
independently of the main stack's resolved name.

### 3.2 `VERSION`-driven Git-state self-repair

On every `dune` invocation except `init`/`help` (and unless
`DUNE_SKIP_STACK_GIT_REPAIR=1`), `auto_repair_stack_git_state()`
checks whether the `VERSION` file itself has an uncommitted diff and, if
so, treats `VERSION`'s content (a `v*` tag) as the ground truth for what commit the
checkout *should* be at: it resolves the Git tag matching `VERSION`
(fetching it from `origin` if not present locally) and, if `HEAD` doesn't
match that tag's commit, backs up the project files (excluding `.git`,
`.env` and runtime state) to a timestamped tarball under
`runtime/backups/self-update/git-state-repair-*` and force-resets
(`git reset --hard`) to the tagged commit. This exists to self-heal a
checkout that drifted from its installed `VERSION` (e.g. after an
interrupted self-update) — it is not a general-purpose safety net for
arbitrary local changes, since it only ever activates on a diff to the
`VERSION` file specifically.

### 3.3 Game and stack updates

Two separate update paths exist:

- **Game files** — `dune update` (`runtime/scripts/update.sh`) runs
  `dune preflight` and `dune download` inside the `orchestrator` container
  (`docker compose exec`, starting it if needed), then loads the game's
  container images with `docker load`. A normal game update runs the matching
  Funcom database migration and checks the live patch history before starting
  the updated game servers. `dune update auto enable` installs the
  `dune-awakening-auto-update` systemd timer, writing the units directly or,
  when the host's systemd is not writable, through a privileged helper
  container (console image by default).
- **This stack** — `dune self-update` (`runtime/scripts/self-update.sh`)
  installs a published GitHub release of this repository: with a Git
  checkout it fetches the tag and `git reset --hard`s to it, otherwise it
  unpacks the release tarball. Either way it first backs up the project
  files under `runtime/backups/self-update/<timestamp>-<version>`, restores
  local state (`.env`, generated state) afterwards, verifies the installed
  `VERSION`, and rebuilds the console container — from a short-lived helper
  container when the update was started from the Web UI, since that
  container is the one being replaced. `DUNE_SELF_UPDATE_TOKEN`, if set,
  authenticates the GitHub API calls. Authorized project testers can also
  install a QA build of a specific commit from the Updates page
  (`services/qaUpdates.js`).

See [`docs/operator-guide.md`](../operator-guide.md) §5.

---

## 4. Runtime state directories

Confirmed via `.gitignore` and cross-referenced against every script that
reads/writes them. All are relative to the repo root.

| Directory | Git-ignored? | Contents |
|---|---|---|
| `runtime/secrets/` | Yes | Operator credentials: Funcom Self-Host Service Token, FLS API key, RabbitMQ HTTP token-auth secret, command-auth token, the console's own auto-generated admin password (`admin-web-password.txt`), hashed API keys (`api-keys.json`), the public directory identity (`public-directory.json`). Created empty by `dune init`. |
| `runtime/generated/` | Yes | Ephemeral/derived state written by running scripts and the console: battlegroup identity (`battlegroup.env`), image-tag resolution (`image-tags.env`), spawn port reservations, map/sietch/Deep-Desert config, systemd-timer state (auto-update, restart-schedule, IP-change-restart, shutdown-protection, system backups), the IAM policy store (`iam-policies.json`), console sessions (`sessions.json`), the console audit log (`web-admin-audit.jsonl`), the admin command audit log (`admin-command-audit.jsonl`), and console feature state such as `chat-history.json` and `docker-cleanup-schedule.json`. Created empty by `dune init`. |
| `runtime/backups/` | Yes | `db/` (database backups), `self-update/` (both the CLI's own Git-state-repair tarballs and `self-update.sh`'s own backups), `system/` (encrypted full-system archives, mode `0600`, each with a non-secret `.yaml` sidecar), `restore-<timestamp>/` (what a system restore replaced, written before it applies), `.system-backup.lock` (held by whichever system backup or restore is running), plus feature-specific directories such as `market-bot-eda-retirement/`, `experimental-tanks/` and `init-reset-<timestamp>/`. |
| `runtime/addons/` | Yes | Installed community addons, staging and download areas, per-addon data and queued deliveries, Addon Testing builds (`testing/`), and `state.json` (§2.5). |
| `runtime/game/`, `runtime/rabbitmq-admin/`, `runtime/rabbitmq-game/`, `runtime/director/`, `runtime/server-gateway/` | Yes | Generated config and state bind-mounted into the gameplay containers, e.g. each map server's `Saved/` directory under `runtime/game/<server>/`. Postgres data is not here: it lives in the `dune-postgres-data` named volume. |
| `runtime/system-backup/` | Yes | The passphrase scheduled system backups encrypt with (`passphrase`, `0600`) and when it was saved (`passphrase.json`), in a `0700` directory. Deliberately outside `runtime/secrets/`, so it is never inside an archive and a restore never overwrites it. Included in the host permission repair. A Console update leaves it in place and keeps it out of the `self-update` backup archives. |
| `runtime/private-network/` | Yes | The optional Tailscale API token for the Private Network tab. Kept out of system backups. |
| `runtime/data/` | No (shipped in the repo) | Static reference/lookup JSON read by `dune admin` and the console: item/vehicle/skill-module/XP-event-tag catalogs, augment compatibility, customization unlocks, Hagga Basin regions, item pictures and renames, journey tags, map POI yields, the Market Bot seed plan, typed-container rules, refinery recipes (`refining-recipes.json`, built against the shipped item catalog, whose rows may carry an optional `tier`; see [`docs/console/refining-recipes.md`](../console/refining-recipes.md)) — not operator-generated. |
| `runtime/defaults/` | No (shipped in the repo) | `UserEngine.ini`, `UserGame.ini` — default engine config templates referenced by the multi-server documentation and `usersettings.py`. Patch-1.5 native difficulty controls live in each server's `runtime/game/<server>/Saved/Config/LinuxServer/ServerCustomSettings.ini` instead ([`docs/console/server-custom-settings.md`](../console/server-custom-settings.md)). |

`.env` is also git-ignored and holds the resolved Compose project name plus
every operator-set configuration value (see `.env.example` for the full,
commented list of every supported variable, grouped by feature area).

### 4.1 System backups

`runtime/backups/system/` is the one runtime directory whose contents are
*more* sensitive than the tree they came from: each archive bundles a database
dump together with `.env`, `runtime/generated/` (minus caches rebuilt on start
and half-written temp files) and all of `runtime/secrets/`. Nothing is
redacted or excluded on the grounds of being a secret — confidentiality comes entirely from GPG AES-256-OCB (AEAD)
encryption under an operator-supplied passphrase, and there is no recovery
without it.

Four structural points, each load-bearing:

- **Shell-owned.** `backup_system` and `restore_system` live in
  `runtime/scripts/db.sh`, not the console, because they have to work on a host
  whose console is not configured yet — which is the migration case the
  feature exists for. The console invokes them like any other operation.
- **The passphrase never enters argv, the payload, or the audit log.** A typed
  one travels in the task's environment (`tasks.create`'s `options.env`, kept
  in the run closure only, since the task object itself is retained and
  serialized). The audit call and the secret are on different arguments. A
  saved one (scheduled backups, or "Use Saved Passphrase") is not passed at
  all: the task gets `DUNE_SYSTEM_BACKUP_PASSPHRASE_FILE`, a path, and db.sh
  reads the file itself.
- **Scheduled runs happen one at a time, normally in the console image.** The
  `dune-awakening-system-backup` timer starts a short-lived container from the
  console image (it has GnuPG 2.4; many hosts' gpg cannot write the archive
  format) that runs `dune db auto-system run`. Only when that image is missing
  and the host's own gpg is 2.3+ does the unit run host `dune` instead, as the
  checkout owner. `backup_system` and `restore_system` (apply only) take
  `runtime/backups/.system-backup.lock`, so a scheduled run never overlaps a
  restore. It skips instead, and prunes only archives whose sidecar says
  `automatic`. A restore keeps this host's schedule state files rather than the
  archive's, like the Battlegroup rollback point.
- **The non-secret `.yaml` sidecar is the console's read path.** Listing,
  and the decisions the restore flow has to make before spending a passphrase
  (Battlegroup identity, whether the archive carries an admin audit log), are
  answered from the sidecar rather than by decrypting.

Restore copies everything it is about to replace into
`runtime/backups/restore-<timestamp>/` first, restores the database before
swapping `.env` (the credentials the running process is using), and never
restarts the game stack — restoring `.env` can change the admin password and
the database credentials, so that is left to the operator. The Console only
recreates its own container, after a cancellable five-second countdown
(equivalent to `dune console reload`), so it picks up the restored `.env`. See
[`docs/console/database-backups.md`](../console/database-backups.md).

---

## 5. Discord integration

1. **The Discord adapter** (`console/api/src/integrations/discord/`) — a
   built-in, disabled-by-default, bearer-token-protected, role-gated
   HTTP surface the console exposes for a companion Discord bot. It is
   read-mostly: routes return server status, population and similar data, and
   its only writes are player-link bookkeeping in the console's own
   `dune.discord_player_links` / `dune.discord_pending_links` tables and the
   opt-in `/broadcast` (`broadcastProvider.js`), which requires
   `DUNE_DISCORD_WRITES_ENABLED` and an admin or owner role. The stock
   `docker-compose.web.yml` does not forward that variable, so `/broadcast`
   stays disabled there. This is the operator-facing integration — see
   [`docs/integrations/discord-integration/README.md`](../integrations/discord-integration/README.md)
   for the full route list and RBAC config.
2. **The `discord-control-bot` prototype docs** under
   `docs/integrations/discord-control-bot/` are a **Historical record** of an
   early prototype and are not maintained; use the adapter docs above. The
   exception is `api-adapter-contract.md` in that directory, which is the
   current adapter contract.

[`docs/rw-architecture.md`](../rw-architecture.md) describes a proposed
two-phase (preview/execute with nonces) Discord write-command architecture.
It was never built; the adapter above is what ships.

---

## 6. Security and compliance tooling

Enforced at commit time (`.pre-commit-config.yaml`): `gitleaks`,
`ggshield` (GitGuardian), `trivy` (secret-scan only), `semgrep`
(`p/default`), plus a repo-specific `tests/security-pr-checks.sh` scoped to
`console/`, `runtime/`, `docker-compose*`, and `.env` changes. Enforced in
CI (`.github/workflows/ci.yml`): `security-checks`, `api-dependency-audit`
(`npm audit --audit-level=high` for `console/api`), and a `release-gate`
job that requires all other CI jobs to succeed. See
[`docs/security/`](../security/) for the individual
security review/hardening documents, most of which are marked **Historical
record** (point-in-time PR evidence) even where the control they describe
is still in force — read [`docs/README.md`](../README.md)'s Security
section for which is which.

---

## 7. Other console subsystems

Each paragraph places a subsystem in the architecture; the linked document
is the reference.

### 7.1 Addon Testing

`console/api/src/services/addonTesting.js` lets an owner or administrator
(`addons:testing`, browser session only, never an API key) upload an
unpublished addon ZIP (read with `yauzl`) and preview it in a sandboxed
frame served from `/addon-test-preview/<ticket>/`. A preview reaches only a
fixed set of typed read actions plus private per-build storage under
`runtime/addons/testing/`; SQL, item grants, rewards, messages and scheduler
actions are refused. See
[`docs/addons/addon-runtime-api.md`](../addons/addon-runtime-api.md),
"Testing a local build".

### 7.2 Server Transfer Import

**Backups → Server Transfer Import** (`console/api/src/serverTransfer.js`,
`sourceTunnel.js`) moves players and bases from another Dune self-host
database, typically a CubeCoders AMP instance, reached directly or through
an SSH tunnel. The source is only read; analysis proposes a plan, and apply
takes a database safety backup and runs the plan in one local transaction
(a dry run skips the backup and rolls it back). Owner only (`backups:import-transfer`). See
[`docs/console/server-transfer.md`](../console/server-transfer.md).

### 7.3 Automatic Docker cleanup

The console's 10-second tick (§2.1) runs `dune storage cleanup-automatic`
(`runtime/scripts/storage.sh`) weekly when enabled, removing unused Docker
images and build cache; state is in
`runtime/generated/docker-cleanup-schedule.json`
(`services/dockerCleanupSchedule.js`). Manual cleanup from Doctor runs the
same script. See
[`docs/console/docker-storage-cleanup.md`](../console/docker-storage-cleanup.md).

### 7.4 Chat history

`services/chatHistory.js` collects opt-in Map, Guild and Proximity chat
(disabled by default; private whispers are never collected) by binding a
temporary queue to the game RabbitMQ's `chat.intercept` exchange (through a
filter exchange, via the broker's HTTP API) and draining it on
a 5-second tick. Messages are stored in `runtime/generated/chat-history.json`
(bounded in size and rows, retention 1–30 days) and gated by `chat:read` /
`chat:configure`. See
[`docs/runtime/CHAT-HISTORY-RESEARCH.md`](../runtime/CHAT-HISTORY-RESEARCH.md).

### 7.5 Realtime Data

The optional `dune-realtime-agent` (§1.4.1) reads sandworms, NPCs, vehicles
and storms from the game server processes and serves them on loopback; the
console (`DUNE_REALTIME_AGENT_URL`, default `http://127.0.0.1:8796`) passes
them on through `/api/realtime/*` to principals holding `realtime:read`
(API keys with Realtime Data, and addons). See
[`docs/console/realtime.md`](../console/realtime.md).

### 7.6 Public directory and Player Portal

`services/publicDirectory.js` publishes the server to the DuneDocker.app
directory (default endpoint `https://dunedocker.app/api/v1/servers`,
overridable with `DUNE_PUBLIC_DIRECTORY_URL` /
`DUNE_PUBLIC_DIRECTORY_CLAIM_URL`) using the identity in
`runtime/secrets/public-directory.json`, manages the public probe (§1.4),
and, when the hosted Player Portal asks for a player, builds that player's
snapshot from the local database and uploads it. Turning the directory off
in Settings stops those uploads. See the root [`README.md`](../../README.md),
"Public Server Directory", and
[`docs/console/player-portal.md`](../console/player-portal.md).

### 7.7 Private Network

`console/api/src/privateNetwork.js` installs and manages an optional Tailscale
container (`dune-private-tailscale`, host networking, `NET_ADMIN`) so players can
join without port forwarding. An existing Tailscale installation on the host is
detected and left alone. See
[`docs/console/private-network.md`](../console/private-network.md).

### 7.8 Server Activity

`services/serverActivity.js` records sessions, wallet balances and server
transfers in `dune.console_activity_*` tables and reads the game's cheat log. It is
limited to owner and admin browser sessions. See
[`docs/console/server-activity.md`](../console/server-activity.md).

### 7.9 Instant Buyback and Welcome Back

Instant Buyback (`services/instantBuyback.js`) buys matching player listings within
a budget; see [`docs/console/exchange.md`](../console/exchange.md). Welcome Back
recovery (`services/welcomeBack.js`) redelivers a returning-player package the game
failed to grant; see
[`docs/console/care-package.md`](../console/care-package.md#welcome-back-recovery).
Each keeps a ledger in its own database schema.

---

## Related documents

- [`docs/README.md`](../README.md) — the documentation index; start here
  for anything not covered in this overview.
- [`docs/console-iam.md`](../console-iam.md) — authorization pipeline detail.
- [`docs/console/API-REFERENCE.md`](../console/API-REFERENCE.md) — full HTTP endpoint reference.
- [`docs/runtime/MULTI-SERVER-SINGLE-PUBLIC-IP.md`](../runtime/MULTI-SERVER-SINGLE-PUBLIC-IP.md) — running multiple battlegroups behind one public IPv4.
- [`docs/operator-guide.md`](../operator-guide.md) — end-user/operator walkthrough.
