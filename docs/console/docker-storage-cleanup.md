# Docker Storage Cleanup

**Status:** Current | **Last Updated:** December 2026

The Console can remove unused Docker images and Docker build cache, either on
request from a Doctor warning or on a weekly schedule. Both run
`runtime/scripts/storage.sh` (`dune storage ...`) on the host. Neither touches
containers, volumes, databases, game files, or backups.

Everything lives on **Server Control → Doctor Diagnostics**, in the **Doctor
Diagnostics & Storage Cleanup** widget.

## Manual cleanup

When Doctor reports unused images or at least 10 GB of reclaimable build cache,
the warning card shows a **Clean Images** or **Clean Build Cache** button. Each
asks for confirmation and queues a `storage` task:

| Button | Route | Typed confirmation | Command |
|---|---|---|---|
| Clean Images | `POST /api/server/storage/cleanup-images` | `CLEAN UNUSED DOCKER IMAGES` | `dune storage cleanup --unused-images` |
| Clean Build Cache | `POST /api/server/storage/cleanup-build-cache` | `CLEAN DOCKER BUILD CACHE` | `dune storage cleanup --build-cache` |

`--unused-images` considers every image on the Docker host, not only this
project's. These stay protected: images used by any container (running or
stopped), the configured startup images, and the installed game build's tank
images. `--build-cache` first runs the same project-scope image removal as a
plain `cleanup`, then `docker builder prune --force --all`; the default
builder is shared, so this can remove build cache from other projects on the
same host. After a real (non-dry-run) cleanup the script re-runs the storage
diagnostics and prints them as `STORAGE_RESULT` lines.

The buttons are disabled while an automatic cleanup is running and for users
who cannot configure cleanup.

## Automatic weekly cleanup

The **Docker Cleanup** section has an **Automatic Cleanup** switch. It is off by
default. Turning it on asks for confirmation; turning it off does not.

- **State file:** `runtime/generated/docker-cleanup-schedule.json`
  (`enabled`, `nextRunAt`, `lastRunAt`, `lastStatus`). Enabling sets
  `nextRunAt` to seven days from now; disabling clears it. A missing file,
  invalid JSON, or `enabled: true` without a valid `nextRunAt` reads as
  disabled; any other read error (such as a permission error) is raised. Self-update keeps this file across
  installs.
- **Schedule:** the Console's 10-second background tick runs the cleanup once
  `nextRunAt` has passed (not in mock mode). It writes the next run (seven days
  later) before starting, so a Console restart cannot run the same week twice.
  It only runs while the Console is running.
- **What it runs:** `dune storage cleanup-automatic`, which runs
  `cleanup --unused-images --build-cache` under two non-blocking locks: the
  battlegroup lifecycle lock (`DUNE_BATTLEGROUP_LIFECYCLE_LOCK_FILE`, default
  `runtime/generated/battlegroup-lifecycle.lock`) and a shared lock on
  `runtime/generated/self-update.lock`. Timeout is the larger of the command
  timeout and 30 minutes.
- **Busy handling:** the tick skips while a `storage`, `updates`, or `setup`
  task is queued or running. If either lock is held, the script exits 75 and
  the run is retried 30 minutes later; no result is recorded.
- **Result:** exit 0 records `lastStatus: "succeeded"`, any other exit
  `"failed"`, with `lastRunAt`. Each finished run writes the audit event
  `server.storage.automatic-cleanup` (`status`, `exitCode`). The widget shows
  **Next Cleanup**, **Last Cleanup**, and **Result**, and polls every 15
  seconds while the Doctor tab is visible.

## API and permissions

| Method | Route | Notes |
|---|---|---|
| GET | `/api/server/storage/cleanup-schedule` | Returns `enabled`, `nextRunAt`, `lastRunAt`, `lastStatus`, `running`, and `canConfigure` |
| POST | `/api/server/storage/cleanup-schedule` | `enabled` (boolean, required); `confirmation: "ENABLE AUTOMATIC DOCKER CLEANUP"` when enabling. Rate-limited; audited as `server.storage.cleanup-schedule` |

All three POST routes need the `server:storage-cleanup` action. For an API key,
`canConfigure` is true only when the key's scopes also allow it.

## Code

- `console/api/src/services/dockerCleanupSchedule.js` (schedule state and tick)
- `console/api/src/server.js` (`dockerCleanupSchedule` wiring and the
  `/api/server/storage/*` routes)
- `console/api/src/runner.js` (`storageCleanup*` command mappings)
- `runtime/scripts/storage.sh` (`cleanup`, `cleanup-automatic`)
- `console/web/src/features/server/ServerPanels.tsx` (Doctor widget)
