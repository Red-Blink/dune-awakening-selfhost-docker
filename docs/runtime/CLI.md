# Host CLI reference (`dune`)

**Status:** Current | **Last Updated:** December 2026

`dune` manages the game server stack from the Linux host. For guided day-to-day management use Dune Docker Console; see the [operator guide](../operator-guide.md).

## Running it

- From the repository root, run `runtime/scripts/dune <command>`. The script changes to the repository root itself, so a full path to it also works.
- Examples below write `dune`. Use `runtime/scripts/dune` if `dune` is not on your `PATH`.
- `status`, `ps`, `servers`, `ports`, `ping`, `ready`, `logs`, `doctor` and the read-only `metrics` commands re-run themselves with `sudo` if your shell cannot reach Docker yet.
- **Git repair:** before most commands (not `init` or `help`), if `VERSION` has uncommitted changes and the checkout is not at that version's tag, the CLI saves the project files under `runtime/backups/self-update/` and runs `git reset --hard` to the tag. Set `DUNE_SKIP_STACK_GIT_REPAIR=1` to prevent this.

### Confirmation prompts

Many commands ask before changing anything. For scripts and other non-interactive use:

| Commands | How to skip the prompt |
|---|---|
| `dune admin` live commands that prompt (XP, skills, water, inventory, progression, teleport, vehicle spawns) and `specialization-xp`/`-max` | `DUNE_ADMIN_ASSUME_YES=1` |
| `dune admin kick`, `dune admin repair-login-queue` | `--yes` |
| `dune db` restore, import, delete, transfer | `DUNE_DB_ASSUME_YES=1` (`transfer` also takes `--yes`) |
| `dune memory set`/`unset` | `DUNE_MEMORY_ASSUME_YES=1` |
| `dune config`, `dune deepdesert`, `dune update` | `--yes` |

`DUNE_ADMIN_DRY_RUN=1` previews `kick`, item grants, specialization edits and the prompting live commands without sending them. `repair-login-queue` and `broadcast-restart-warning` ignore it.

## Status and diagnostics

| Command | What it does | Affects players? |
|---|---|---|
| `dune status` | Overall state (`READY`, `WARMING`, `ISSUE`, `STOPPED`), containers, listeners, game servers, automation and Funcom/FLS summary. Console: Home. | No |
| `dune ready` | Pass/wait/fail readiness checks. Exit 0 ready, 2 warming, 1 not ready. It also attempts to repair core map readiness records in the database. | No |
| `dune ps` | Lists `dune-*` containers. | No |
| `dune servers` | Lists every world partition with its ports and ready/alive state. | No |
| `dune ports`, `dune ping` | Network and ping diagnostics (both run the same script). `ping-diagnostics` is an alias. | No |
| `dune doctor` | Troubleshooting checks and suggestions. Console: Server Control → Doctor Diagnostics. | No |
| `dune version` | Version information. | No |
| `dune logs <service> [--raw]` | Follows a service log with common tokens and IDs redacted. `--raw` shows unredacted logs after a prompt. Services: `postgres`, `rmq-admin`, `rmq-game`, `text-router`\|`tr`, `director`\|`bgd`, `gateway`\|`sgw`, `survival`\|`survival-1`, `overmap`. Console: Logs. | No |

See also [performance troubleshooting](PERFORMANCE-TROUBLESHOOTING.md).

## Start, stop and restart

| Command | What it does | Affects players? |
|---|---|---|
| `dune init` | First-time setup wizard. **Destructive on an existing server:** it stops the services and resets the local database volume (after confirmation). | Yes: full outage and new world. Confirms. |
| `dune start` | Clears a manual stop, starts the orchestrator and Console, then the whole battlegroup. | No (starts the server). Console: Server Control. |
| `dune stop` | Stops the whole battlegroup, including the database, and records a manual stop so it is not auto-started during this Linux boot. | **Yes: everyone is disconnected. No confirmation.** |
| `dune restart survival` | Restarts Survival_1 (`survival-1` also works). | Yes: Survival_1 players. No confirmation. |
| `dune restart overmap` | Restarts Overmap. | Yes: Overmap players. No confirmation. |
| `dune restart director` | Restarts the Director (`bgd`) and, if it is running, Survival_1. | Yes: Survival_1 players. No confirmation. |
| `dune restart gateway` | Restarts the Gateway (`sgw`). | No game map is restarted. |
| `dune restart text-router` | Restarts the TextRouter (`tr`). | No game map is restarted. |
| `dune spawn <map-name\|partition-id> [--force]` | Starts a dynamic map server. `--force` allows a disabled map. Console: Maps. | No |
| `dune despawn <map-name\|partition-id\|container> [--force]` | Stops dynamic map servers. A map name stops every running instance. Survival_1 and Overmap are refused. Occupied, recently active and Always On instances are protected. | Only with `--force`: **disconnects players and can end a story run.** |

The help text lists `postgres`, `rmq-admin` and `rmq-game` under "Services for logs/restart", but `dune restart` does not accept them; they work only with `dune logs`.

For a countdown with in-game warnings, use the Console [restart queue](../console/restart-queue.md). CLI restarts run immediately.

## Maps and memory

Console: Maps.

| Command | What it does | Affects players? |
|---|---|---|
| `dune maps list` | Lists maps with mode and state. | No |
| `dune maps mode [map]` | Shows the mode. | No |
| `dune maps set <map> <mode>` | Modes: `dynamic` (default; starts on demand, stops when idle), `always-on`, `overmap-active` (runs while Overmap has players), `disabled`. Survival_1 and Overmap cannot be changed. Some maps allow only `dynamic` or `disabled`. | `disabled`: **yes, running instances are force-stopped. No confirmation.** Others: no. |
| `dune maps set-idle-delay <map> <seconds\|default>` | Idle time before a map unloads: 30–3600 seconds. The server default is 300, set with `DUNE_AUTOSCALER_IDLE_SECONDS`. Not in the main help. | No |
| `dune maps reconcile` | Starts missing Always On servers. | No |
| `dune autoscaler status\|start\|stop\|restart\|logs` | Manages the container that starts and stops dynamic maps. While stopped, maps are not spawned on demand. | No direct disconnect |
| `dune autoscaler` or `autoscaler run` | With no argument (or `run`) the autoscaler loop runs **in the foreground**; it is not a status command. | No |
| `dune memory status`, `list-maps` | Shows memory limits and map names. | No |
| `dune memory set <map\|partition:<id>\|default> <memory>` | Sets a limit such as `4096m`, `8g` or `12g`. | Running map is restarted: Survival_1 and Overmap disconnect their players; an occupied dynamic map is not despawned. `default` applies to future spawns; Polar Sink is updated live. Confirms. |
| `dune memory unset <map\|partition:<id>\|default>` | Removes an override. | Same as `set`. Confirms. |
| `dune memory-swap status` | Shows emergency swap settings. | No |
| `dune memory-swap enable [per-server-gib] [pool-gib] [swappiness]` | Per server 1–16 GiB (default 2), pool 0–32 GiB (default: calculated), swappiness 0–100 (default 10). Changes host swap. | No |
| `dune memory-swap disable` | Removes the swap allowance and project swap. | No |
| `dune sietches [list]`, `show <map>`, `dimensions <map>` | Lists sietch configuration. | No |
| `dune sietches set-max <map> <count>` | Sets the maximum dimensions and creates missing partitions. Polar Sink also accepts `<world-number>:pve\|pvp` pairs. | No confirmation |
| `dune sietches set-active <map> <count> [--defer-start]` | Sets the active dimensions and starts or stops servers to match. Occupied servers are not despawned. | Reducing Survival_1 sietches restarts the Director and Survival_1: **yes, no confirmation.** |
| `dune sietches set-display <partition-id> <name>` | Renames a sietch. A Survival_1 sietch is restarted to publish it. | Survival_1: **yes, no confirmation.** |
| `dune sietches set-password <partition-id> [password]` | Sets or clears (omit) the password. `SIETCH_PASSWORD` can supply it. | Survival_1: **yes, no confirmation.** |
| `dune sietches sync`, `validate` | Syncs saved config from the database, or checks it. | No |
| `dune deepdesert dual status` | Shows the Deep Desert layout. | No |
| `dune deepdesert dual enable\|repair` | Configures two Deep Desert instances. Needs empty Deep Desert instances. Restarts Director and Overmap. | Yes: Overmap players. No confirmation. |
| `dune deepdesert dual disable [--force] [--no-despawn]` | Returns to one instance. Refused while the extra instance has players. It asks before despawning a running extra instance; `--force` skips that question. | Yes: Overmap restarts |
| `dune deepdesert dual bootstrap` | One-time routing fix: force-removes the running first Deep Desert instance once. | **Yes: anyone in that instance.** Confirms. |
| `dune deepdesert layout status\|set <1\|2\|3>\|repair` | Three-instance layout control (not in the main help). `set` accepts `--single-role` or `--third-role pve\|pvp`, needs empty Deep Desert instances and restarts Director and Overmap. | Yes: Overmap players. `set` confirms. |
| `dune coriolis [status]` | Shows the Coriolis coordinator state. | No |
| `dune coriolis scan-once` | Checks recent Survival_1 logs for the game's farm-restart request and **acts on it by restarting the game farm**. | Yes, if a request is found. No confirmation. |

## Updates

Console: Updates.

| Command | What it does | Affects players? |
|---|---|---|
| `dune update check [--repair-dns]` | Checks Steam for a new game build. Exit 100 means an update is available. | No |
| `dune update` | Checks, prompts, backs up the database, stops game servers, updates and restarts. A stopped battlegroup stays stopped. | **Yes: outage. Confirms.** |
| `dune update --yes` | The same without prompting. | **Yes: outage. No confirmation.** |
| `dune update install` | Install/bootstrap mode: skips the update check and prompt, stops game servers and does not start the stack afterwards. Used by setup. | **Yes. No confirmation.** |
| `dune update install-assets [--force]` | Downloads game files and images only. Refused while game servers run unless `--force`. | No servers are stopped |
| `dune update fix-steamcmd` | Removes the SteamCMD app manifest so it is regenerated. | No |
| `dune update fix-install-dir` | Repairs ownership of the install directories. | No |
| `dune self-update [check]` | Checks for a new stack release. Exit 100 means one is available. | No |
| `dune self-update list` | Lists releases. | No |
| `dune self-update install [latest\|<tag>]` | Installs a stack release and rebuilds the Console. `stack-update` is an alias. It does not stop or start game servers itself. | No |

A game update is refused while Experimental Tanks cannot be verified for the new build; see [Experimental Tanks](../../patches/experimental-tanks/README.md).

## Scheduled automation

Console: Admin Tools (scheduled restart, public IP change, shutdown protection). Schedules use systemd on the host.

| Command | What it does | Affects players? |
|---|---|---|
| `dune restart-schedule status` | Shows the schedule. | No |
| `dune restart-schedule enable <HH:MM> [notify-minutes]` | Daily restart in host local time. Notice 1–1440 minutes, default 15. | Yes, at the scheduled time |
| `dune restart-schedule disable` | Removes the schedule. | No |
| `dune restart-schedule run-now` | Restarts the battlegroup now. Skipped if manually stopped, or if a scheduled restart began within the last 900 seconds. | **Yes: full restart, no warning or confirmation.** |
| `dune restart-schedule notify-now <minutes>` | Sends the in-game restart warning only. | Message only |
| `dune ip-change-restart status` | Shows the monitor. | No |
| `dune ip-change-restart enable [interval-minutes] [notify-minutes]` | Watches the public IP (public mode only). Interval 1–1440 (default 5), notice 0–60 (default 1). | Yes, when the IP changes |
| `dune ip-change-restart disable` | Turns the monitor off. | No |
| `dune ip-change-restart check-now` | Checks now; if the IP changed, updates `SERVER_IP` and restarts the battlegroup immediately after sending the warning. | **Yes, if the IP changed. No confirmation.** |
| `dune update auto status\|disable` | Shows or removes automatic updates. | No |
| `dune update auto enable [interval] [apply] [notify] [warnings] [wait-empty] [max-wait] [update-console] [manage-tanks]` | Interval 5–1440 minutes (default 60). `apply` and `notify` 0/1 (default 1). `warnings`: 1–12 descending values of 1–1440 minutes (default `15,10,5,1`). `wait-empty` 0/1 (default 0), `max-wait` 0–10080 minutes (default 360). Console and tank flags 0/1 (default 0). | Yes, when an update is applied |
| `dune shutdown-protection status\|enable\|disable\|remove\|refresh` | Systemd service that stops the battlegroup cleanly when the host shuts down. `refresh` rewrites an enabled unit. | Only when the host shuts down |

## Database and backups

See [database backups](../console/database-backups.md) for formats, encryption and recovery. Console: Backups (backups and restores) and Database (table browsing and SQL).

| Command | What it does | Affects players? |
|---|---|---|
| `dune db backup [output-dir]` | Database backup (default `runtime/backups/db`). | No |
| `dune db backup-system [output-dir]` | Encrypted backup of the database, `.env`, generated state and secrets (default `runtime/backups/system`). **Treat the archive as sensitive.** Back up external age key files separately. | No |
| `dune db list`, `list-system [dir]` | Lists backups. | No |
| `dune db status`, `health` | Database checks. | No |
| `dune db restore <file>` / `import <file>` | **Destructive: replaces the current database.** The two are identical. Stops the game services, restores and offers to restart. Makes a safety backup unless `--no-safety-backup`. Other options: `--adopt-backup-battlegroup`, `--keep-current-battlegroup`, `--transfer OLD=NEW`, `--transfer-file <plan.tsv>`. | **Yes: outage, progress rolls back. Confirms.** With `DUNE_DB_ASSUME_YES=1` it restarts automatically. |
| `dune db restore-system <archive> [--dry-run]` | `--dry-run` previews the restore. Applying it **replaces the database, `.env`, generated state and secrets** and leaves the stack stopped. Choose `--adopt-backup-battlegroup` or `--keep-current-battlegroup`, and `--adopt-backup-audit-log` or `--keep-current-audit-log`. | Preview causes no outage. Applying causes an outage and requires typing `RESTORE` unless `DUNE_DB_ASSUME_YES=1`. |
| `dune db delete <file> [more...]` | **Permanently deletes** backups. | No. Confirms. |
| `dune db delete --all` | **Permanently deletes every database backup.** | No. Confirms (type `DELETE`). |
| `dune db delete-system <name> [more...]` | Deletes system backups (not in the main help). | No. Confirms. |
| `dune db transfer [--dry-run] <old-fls-id> <new-fls-id>` | Moves a character to a changed account. Makes a backup unless `--no-backup`. | **Changes account identity. Confirms.** |
| `dune db transfer --file <plan.tsv>` | Applies several transfers. | As above |
| `dune db transfer pending\|apply-pending\|clear-pending` | Handles transfers waiting for the new account's first login. | `apply-pending` changes identities |
| `dune db auto enable <HH:MM> [retention-days] [interval-hours]` | Scheduled backups. Retention 0 keeps everything (default). Interval 1–168 hours (default 24). | No |
| `dune db auto disable\|status`, `auto retention <days>\|off` | Manages the schedule. | No |
| `dune db auto-system enable <HH:MM> [interval-hours] [keep] [include-logs 0\|1]` | Scheduled system backups. Interval 1–168 hours, keep 1–365 (default 7). Needs a saved passphrase. | No |
| `dune db auto-system disable\|status`, `passphrase set\|remove` | Manages the schedule and passphrase. | No |
| `dune database` (`db-manage`) | Interactive browser. Subcommands: `status`, `schemas`, `tables [schema]`, `counts [schema]`, `columns <schema.table>`, `preview <schema.table> [limit] [offset]`, `export <query>` (CSV), `sql <query>`. | `sql` can modify live data. Destructive statements require typing `RUN DESTRUCTIVE SQL` and are backed up first. |

## Network and optional services

| Command | What it does | Affects players? |
|---|---|---|
| `dune console status` (`url`) | Shows the Console container and URL (default port 8088). `web` is an alias. | No |
| `dune console restart` / `reload` | Rebuilds and restarts the Console, or only recreates its container to pick up `.env`. | No (Console only) |
| `dune network status\|fix` | Detects a public NAT socket binding risk. `fix` sets `net.ipv4.ip_nonlocal_bind=0` only if at risk; restart the battlegroup to apply. | No until you restart |
| `dune config title ["name"] [--yes] [--no-restart]` | Shows or sets the server title. Restarts running Director and Gateway, and therefore Survival_1. | **Yes: Survival_1 players.** Confirms. |
| `dune config server-settings [--title] [--mode public\|local] [--local-ip auto\|IPv4]` | Changes title or network mode (title up to 80 characters). A mode change also restarts Survival_1 and Overmap. `config local-ips` lists addresses. Neither is in the main help. `server` is an alias of `config`. | Yes: confirms |
| `dune encrypted-api [status]\|enable\|disable\|fingerprint` | HTTPS front for the Console API on TCP 8797. See [encrypted API](../console/encrypted-api.md). Console: Settings. | No |
| `dune realtime-agent [status]\|enable\|disable` | Live position agent. It runs as root with ptrace rights and listens on `127.0.0.1:8796`. See [realtime](../console/realtime.md). | No |
| `dune metrics start\|stop\|restart\|status\|logs\|config\|pull\|validate` | Optional Prometheus stack. See [metrics testing](E2E-METRICS-TESTING.md). | No |
| `dune storage [status]` / `diagnostics` | Docker disk usage. Console: Server Control → Docker Cleanup. See [storage cleanup](../console/docker-storage-cleanup.md). | No |
| `dune storage cleanup [--dry-run] [--unused-images] [--build-cache]` | Removes obsolete Funcom/Dune images. `--unused-images` and `--build-cache` also affect other projects on this Docker host. No confirmation. | No |
| `dune secrets status [name]`, `dune secrets verify [name]` | Show the migration state or check that encrypted login secrets can be read. See [age secrets](../security/age-secrets.md). | No |
| `dune secrets migrate <name> [--dry-run]` | Enable optional encryption for one login secret. Migration checks the container helper before saving the encrypted secret and keeps the plaintext file. | No immediate disconnect. Future starts through the Console and Autoscaler need working decryption. |
| `dune secrets cleanup-legacy <name>` | Verify decryption through the container helper before deleting the original plaintext file. | No immediate disconnect. Keep the external key files available for future starts. |
| `dune experimental-tanks status\|apply <true\|false>` | Regis Tanks patch for Hagga (not in the main help). `apply` restarts running Survival_1 servers. Console: Settings → Experimental Features. | `apply`: **yes, no confirmation.** |

Hosts that have not migrated continue to use their existing login files. The
Director still writes the login secrets in plaintext to
`runtime/director/config/director_config.ini` at startup. Restrict access to
that file even after migration.

## Admin actions

Run as `dune admin <command>`. Console equivalents are on the Players and Admin Tools pages. `<player-id|*>` targets one player or, with `'*'`, everyone; quote the asterisk. History is kept in `runtime/generated/admin-command-history.tsv`.

| Command | What it does | Affects players? |
|---|---|---|
| `players [--online] [--show-full-ids]` | Lists players. | No |
| `item-search <query>`, `item-list [category]`, `vehicle-list`, `skill-modules [query]` | Catalog lookups. | No |
| `player-location <player-id>` | Shows a player's position. | No |
| `history [lines]` | Admin command history (default 50). | No |
| `unsupported` | Lists actions this port does not provide. | No |
| `login-queues [--all]` | Lists per-player login queues. | No |
| `repair-login-queue <fls-id\|queue> [--yes] [--force]` | Deletes an unused stale login queue. `--force` overrides a stale Online status, never an active queue. | Lets that player reconnect. Confirms. |
| `kick <fls-id> [--dry-run] [--yes] [--force] [--label <name>]` | Disconnects a player. `--force` allows offline or unknown targets. | **Yes. Confirms.** |
| `kick --all-online [--dry-run] [--yes]` | **Disconnects every online player.** | **Yes. Confirms** (type the phrase shown). |
| `grant-item <player-id\|*> <item> [quantity] [durability] [grade]`, `grant-item-id` | Gives items to an online player (defaults 1, 1.0, 0). | Yes. **No confirmation.** |
| `grant-template <player-id\|*> scout-ornithopter-mk6` | Gives the ornithopter parts set. | Yes. No confirmation. |
| `award-xp <player-id\|*> <amount>`, `skill-points <player-id\|*> <points>`, `skill-module <player-id\|*> <module> <level>` | Live progression changes; target must be online. | Yes. Confirms. |
| `refill-water <player-id\|*> [amount]` | Refills water (default 1000000); target must be online. | Yes. Confirms. |
| `clean-inventory <player-id\|*>` | **Destructive: wipes inventory.** | **Yes. Confirms** (type `CONFIRM`). |
| `reset-progression <player-id\|*>` | **Destructive: resets progression.** | **Yes. Confirms** (type `CONFIRM`). |
| `teleport <player-id> <x> <y> <z> [yaw]` | Teleports an online player. | Yes. Confirms. |
| `spawn-vehicle <player-id> <vehicle-id> <template> [offset]` | Spawns a vehicle in front of an online player (offset default 1000). | Yes. Confirms. |
| `spawn-vehicle-at <player-id> <vehicle-id> <template> <x> <y> <z> [rotation]` | Spawns at coordinates. | Yes. Confirms. |
| `specialization-xp <character> (--all\|--track <track>) [--level 0-100] [--xp n] [--grant-keystones] [--unlock-faction Atreides\|Harkonnen] [--dry-run] [--actor-id id]`, `specialization-max <character>` | Edits specialization tables directly after a database backup. | Yes. Confirms (type the phrase shown). |
| `broadcast-restart-warning <minutes>` | Sends a restart warning (1–1440). It does not restart. | Message only |

`DUNE_ADMIN_ASSUME_YES=1` also removes the `CONFIRM` prompt for `clean-inventory` and `reset-progression`; check the target before using it.

## Other and internal commands

These are dispatched but not intended for everyday use.

| Command | Purpose | Affects players? |
|---|---|---|
| `manager`, `menu` | Notes that the CLI manager moved to the Console, and starts the Console if stopped. | No |
| `stop-service survival\|overmap` | Internal: removes one core map server without restarting it. | **Yes** |
| `stop-game-servers-for-db-writes` | Internal: stops the autoscaler and all game servers, keeping the database up. | **Yes: everyone** |
| `sietches restart\|set-settings\|ensure-pool\|reconcile\|preflight\|runtime-args`, `stop-partition`, `start-partition` | Internal helpers used by the Console and other scripts. `sietches edit` only points to the Console. | `restart` and `stop-partition` disconnect that sietch |
| `maps always-on-maps`, `is-*`, `*-polar-world(s)`, `requires-fresh-process`, `grace-remaining` | Internal autoscaler helpers. | No direct disconnect |
| `db auto-system run\|units` | Internal: runs the scheduled backup, or prints its systemd units. | No |
| `update auto run`, `self-update install-qa <sha>`, `self-update rebuild-web-console` | Internal: timer run, QA commit install, Console rebuild. | `auto run` can cause an outage |
| `shutdown-protection run-stop` | Internal: the systemd stop hook. | **Yes: stops the battlegroup** |
| `storage cleanup-automatic` | Internal: scheduled cleanup. | No |
