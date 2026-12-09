# System Architecture Overview

**Status:** Current | **Last Updated:** November 2026

This document is the whole-system engineering reference for
`dune-awakening-selfhost-docker`. It exists because the repository's
per-feature documentation (indexed in [`docs/README.md`](../README.md)) is
comprehensive but component-scoped; no single document previously described
how the pieces fit together end to end. This document does not replace any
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
                    │        ├─► docker-compose.public-probe*.yml → public-probe (opt-in)
                    │        ├─► docker-compose.tls-front.yml   → encrypted API front (opt-in)
                    │        ├─► docker-compose.socket-proxy.yml → web-console overlay (opt-in)
                    │        ├─► docker-compose.realtime-agent.yml → position agent (opt-in)
                    │        └─► raw `docker run` for: Postgres, RabbitMQ, TextRouter,
                    │             BattlegroupDirector, the always-on world servers
                    │             (Survival_1, Overmap), ServerGateway, and each
                    │             dynamically-spawned map partition (Deep Desert, ...)
                    └─────────────────────────────┘
```

The always-on core path uses Compose for the `orchestrator` and web console;
the opt-in metrics and public-probe stacks also define named Compose services
in their own Compose projects. The actual gameplay containers (Postgres,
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
Built from `console/api/Dockerfile`, `network_mode: host`, runs as
`${DUNE_HOST_UID}:${DUNE_HOST_GID}` (non-root by default), bind-mounts the
whole repo at `/repo` and the Docker socket. This is the Web UI — see §2.

### 1.3 The metrics stack (opt-in)

Defined in `docker-compose.metrics.yml`, run as a *separate* Compose
project (`${DUNE_COMPOSE_PROJECT_NAME}-metrics`) via `dune metrics`. Four
services: `dune-prometheus`, `dune-node-exporter`, `dune-cadvisor`,
`dune-postgres-exporter`. Prometheus publishes only on `127.0.0.1` by
default. See
[`docs/runtime/E2E-METRICS-TESTING.md`](../runtime/E2E-METRICS-TESTING.md).

### 1.4 The public probe (opt-in)

Defined in `docker-compose.public-probe.yml` (a small Go program,
`runtime/public-probe/main.go`, hardened: `read_only`, `cap_drop: [ALL]`,
`no-new-privileges`) plus a `docker-compose.public-probe-host.yml` overlay
that switches it to `network_mode: host`. Requires three mandatory env vars
(`DUNE_PUBLIC_PROBE_SERVER_ID`, `_SECRET`, `_SIGNAL_URL`). This is the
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
`docker-compose.socket-proxy.yml` is an overlay used together with
`docker-compose.web.yml`: it adds a `dune-docker-socket-proxy` container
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
map partitions (via `dune spawn` / `dune despawn`). An Autoscaler process
(`runtime/scripts/autoscaler.sh`) runs continuously to spawn/despawn
dynamic maps based on demand signals it tracks under
`runtime/generated/autoscaler-*`. Its two loop intervals are tunable
(`DUNE_AUTOSCALER_INTERVAL`, `DUNE_AUTOSCALER_DEMAND_INTERVAL`), and its
database queries go through the transport seam described in
[DATABASE.md §2.1](DATABASE.md#21-how-runtime-scripts-connect) — relevant
because this is the one process that queries Postgres continuously.

Director log-based scans share one reconnecting, timestamped log follower.
Its private, indexed cache retains the configured scan windows; replacing
Director clears evidence from the previous container. Travel checks retain
their two-second cadence, and unavailable log evidence defers recovery.
Chat repair snapshots existing bindings and repairs only missing bindings in
batches of at most 200. The optional `.env` values
`DUNE_AUTOSCALER_CHAT_EXCHANGE_REPAIR_SECONDS` (default 300) and
`DUNE_AUTOSCALER_CHAT_EXCHANGE_REPAIR_TIMEOUT_SECONDS` (default 60) are
forwarded when the Autoscaler is recreated.

---

## 2. The console (`console/api` + `console/web`)

### 2.1 API (`console/api/`)

- **Runtime:** plain Node.js (`engines.node >= 18.19.0`), **no HTTP
  framework** — `src/server.js` is a monolithic dispatcher built directly
  on Node's `node:http` module. The production dependencies are `pg` and
  `yauzl` (zip reading for local addon testing, `services/addonTesting.js`)
  (`console/api/package.json`).
- **Entrypoint:** `src/server.js` (`npm start` → `node src/server.js`).
- **Test framework:** Node's built-in `node --test` (`npm test`), with tests
  under `console/api/test/`. Integration tests (suffixed
  `.integration.test.js`) spin up isolated per-test Postgres databases via
  `console/api/test-support/pgIntegrationDb.js` and must run at
  `--test-concurrency=1` (CI enforces this,
  `.github/workflows/ci.yml`).
- **Key source modules** (non-exhaustive; see the file for the full list):
  `auth.js` (session/cookie auth), `policy.js` (IAM policy evaluation),
  `actions.js` (route→action mapping), `duneDb.js` (the large game-data
  query/mutation layer — the single largest source file in the repo),
  `db.js` (the Postgres connection pool), `addons.js` (the addon
  manager), `config.js` (env/secret loading), plus the `services/` and
  `integrations/discord/` directories (the latter is the Discord adapter —
  see §5).

### 2.2 Web (`console/web/`)

- **Stack:** React 19 + TypeScript, built with Vite 8
  (`npm run build` → `tsc -b && vite build`). No router or state-management
  library; a main hand-written stylesheet (`src/styles.css`) plus a chat
  feature stylesheet (`src/features/chat/chat.css`).
- **Test framework:** Vitest (`npm test` → `vitest run`).
- **Structure:** `src/api/` (typed HTTP client modules, one per backend
  feature area), `src/features/` (one directory per Web UI feature area),
  `src/components/` (shared UI), `src/lib/` (utilities).

### 2.3 Authentication and authorization

Full detail: [`docs/console-iam.md`](../console-iam.md) (current, and the
authoritative source for this subsection).

Authorization is a four-step pipeline invoked per request inside
`server.js`, not framework middleware:

1. `auth.requireAuth()` — verifies an HMAC-signed opaque session cookie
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
4. An authenticated route with no action mapping is denied by default; a
   dedicated test (`test/rbacParity.test.js`) prevents merging a new route
   with no mapping.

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

The console maintains exactly one Postgres connection pool inside its own
process (`db.js`, built on `pg`). The console and the dedicated game
server both write to the same `dune` schema, but they are separate OS
processes — the closed-source game server establishes its own connection
to Postgres independently; it does not share this repo's in-process `pg`
pool object. The `dune` schema is the game-world schema, populated
primarily by the closed-source dedicated server itself. A small number of
project-authored objects also live in this database, including the
`console_market_history` and `dune_console_combat` schemas.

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
enable whose requested permissions are not all approved. Updates require
confirmation of any newly-requested permission. Catalog entries also carry a
lifecycle state (`active`, `deprecated`, `unsupported`, `removed`, `blocked`);
the last three block installation. See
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
server is installed — the Web UI calls into the same underlying scripts,
but every capability is also available directly from the CLI. It dispatches
on its first argument to one of a few dozen subcommands (`init`, `start`, `stop`,
`status`, `ps`, `servers`, `spawn`, `despawn`, `autoscaler`, `ports`,
`ready`, `logs`, `restart <target>`, `stop-service`, `console`/`web`,
`metrics`, `update`, `self-update`, `restart-schedule`,
`ip-change-restart`, `shutdown-protection`, `version`, `doctor`,
`storage`, `network`, `db`, `db-manage`/`database`, `secrets`,
`config`/`server`, `memory`, `memory-swap`, `sietches`, `maps`,
`deepdesert`, `admin`), each delegating to a dedicated script under
`runtime/scripts/`. Run `dune help` for the exact, current usage text — it
is generated from the same source this document was verified against and
will not drift from it the way a duplicated list in this document
eventually would.

Two behaviors are load-bearing enough to call out explicitly here because
they are easy to miss reading any single script in isolation:

### 3.1 Compose project name resolution (`runtime/scripts/compose-project.sh`)

Every invocation of `dune` resolves one Compose project name before doing
anything else, in this order: an explicit `DUNE_COMPOSE_PROJECT_NAME` env
var, then `COMPOSE_PROJECT_NAME`, then either of those keys already
persisted in `.env`, then live Docker inspection (does exactly one
Compose-project prefix currently own a complete set of the five expected
named volumes — `dune-server`, `dune-steam`, `dune-cache`,
`dune-generated`, `dune-work` — and does that match what's actually
running). If the running project doesn't match, or more than one complete
volume set exists, resolution **errors out** rather than guessing — this
is the safety mechanism that prevents a directory rename from silently
orphaning an operator's existing game-data volumes. This is also why this
project's main `docker-compose.yml` deliberately does not hardcode a
project `name:`. The separately-deployed `docker-compose.web.yml`,
`docker-compose.public-probe.yml`, `docker-compose.tls-front.yml` and
`docker-compose.realtime-agent.yml` each fix their own project name,
independently of the main stack's resolved name.

### 3.2 `VERSION`-driven Git-state self-repair

On every `dune` invocation except `init`/`help`, `auto_repair_stack_git_state()`
checks whether the `VERSION` file itself has an uncommitted diff and, if
so, treats `VERSION`'s content as the ground truth for what commit the
checkout *should* be at: it resolves the Git tag matching `VERSION`
(fetching it from `origin` if not present locally) and, if `HEAD` doesn't
match that tag's commit, backs up the working tree to a timestamped
tarball under `runtime/backups/self-update/` and force-resets
(`git reset --hard`) to the tagged commit. This exists to self-heal a
checkout that drifted from its installed `VERSION` (e.g. after an
interrupted self-update) — it is not a general-purpose safety net for
arbitrary local changes, since it only ever activates on a diff to the
`VERSION` file specifically.

---

## 4. Runtime state directories

Confirmed via `.gitignore` and cross-referenced against every script that
reads/writes them. All are relative to the repo root.

| Directory | Git-ignored? | Contents |
|---|---|---|
| `runtime/secrets/` | Yes | Operator credentials: Funcom Self-Host Service Token, FLS API key, RabbitMQ HTTP token-auth secret, command-auth token, the console's own auto-generated admin password. Created empty by `dune init`. |
| `runtime/generated/` | Yes | Ephemeral/derived state written by running scripts: battlegroup identity, image-tag resolution, per-partition port reservations, map/sietch/Deep-Desert config, systemd-timer state (auto-update, restart-schedule, IP-change-restart, shutdown-protection), the IAM policy store (`iam-policies.json`), the admin command audit log. Created empty by `dune init`. |
| `runtime/backups/` | Yes | `db/` (database backups), `self-update/` (both the CLI's own Git-state-repair tarballs and `self-update.sh`'s own backups), `system/` (encrypted full-system archives, mode `0600`, each with a non-secret `.yaml` sidecar), `restore-<timestamp>/` (what a system restore replaced, written before it applies), `.system-backup.lock` (held by whichever system backup or restore is running). |
| `runtime/system-backup/` | Yes | The passphrase scheduled system backups encrypt with (`passphrase`, `0600`) and when it was saved (`passphrase.json`), in a `0700` directory. Deliberately outside `runtime/secrets/`, so it is never inside an archive and a restore never overwrites it. Included in the host permission repair. A Console update leaves it in place and keeps it out of the `self-update` backup archives. |
| `runtime/data/` | No (shipped in the repo) | Static reference/lookup JSON shipped with the repo for `dune admin` item/vehicle/skill-module/XP-event-tag lookups — not operator-generated. |
| `runtime/defaults/` | No (shipped in the repo) | `UserEngine.ini`, `UserGame.ini` — default engine config templates referenced by the multi-server documentation and `usersettings.py`. Patch-1.5 native difficulty controls are materialized into each server's `Saved/Config/LinuxServer/ServerCustomSettings.ini`. |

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
   early prototype and are not maintained; use the adapter docs above.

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

## Related documents

- [`docs/README.md`](../README.md) — the documentation index; start here
  for anything not covered in this overview.
- [`docs/console-iam.md`](../console-iam.md) — authorization pipeline detail.
- [`docs/console/API-REFERENCE.md`](../console/API-REFERENCE.md) — full HTTP endpoint reference.
- [`docs/runtime/MULTI-SERVER-SINGLE-PUBLIC-IP.md`](../runtime/MULTI-SERVER-SINGLE-PUBLIC-IP.md) — running multiple battlegroups behind one public IPv4.
- [`docs/operator-guide.md`](../operator-guide.md) — end-user/operator walkthrough.
