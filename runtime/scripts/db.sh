#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
ROOT_DIR="$(pwd)"
HOST_ROOT_DIR="${DUNE_HOST_REPO_ROOT:-$ROOT_DIR}"
# shellcheck source=runtime/scripts/env-file.sh
source runtime/scripts/env-file.sh
# shellcheck source=runtime/scripts/lib/container-lifecycle.sh
# A missing helper (a partial copy of the scripts) must never stop a stop.
source runtime/scripts/lib/container-lifecycle.sh 2>/dev/null || dune_container_removal_hook() { :; }

BACKUP_DIR_DEFAULT="runtime/backups/db"
AUTO_STATE_FILE="runtime/generated/db-backup.env"
AUTO_SERVICE_FILE="/etc/systemd/system/dune-awakening-db-backup.service"
AUTO_TIMER_FILE="/etc/systemd/system/dune-awakening-db-backup.timer"
PENDING_TRANSFER_FILE="runtime/generated/pending-character-transfers.tsv"
BATTLEGROUP_RESTORE_FILE="runtime/generated/battlegroup-restore-point.env"
DB_RESTORE_MAINTENANCE_FILE="${DUNE_DB_RESTORE_MAINTENANCE_FILE:-runtime/generated/db-restore-maintenance}"
SYSTEM_AUTO_STATE_FILE="runtime/generated/system-backup-auto.env"
SYSTEM_AUTO_UNIT="dune-awakening-system-backup"
SYSTEM_BACKUP_DIAGNOSTIC_PATHS=(logs/archive logs/containers)
# Outside runtime/secrets/ on purpose: backup_system archives that whole tree and
# restore_system replaces it, so a key kept there would ride inside every archive
# it encrypts and be overwritten by the next restore.
SYSTEM_BACKUP_PASSPHRASE_DIR="runtime/system-backup"
SYSTEM_BACKUP_PASSPHRASE_FILE_DEFAULT="$SYSTEM_BACKUP_PASSPHRASE_DIR/passphrase"
SYSTEM_BACKUP_PASSPHRASE_META_DEFAULT="$SYSTEM_BACKUP_PASSPHRASE_DIR/passphrase.json"

begin_db_restore_maintenance() {
  mkdir -p "$(dirname "$DB_RESTORE_MAINTENANCE_FILE")"
  printf 'Database restore started at %s by PID %s.\n' "$(date -Is)" "$$" > "$DB_RESTORE_MAINTENANCE_FILE"
  chmod 600 "$DB_RESTORE_MAINTENANCE_FILE" 2>/dev/null || true
  trap 'rm -f "$DB_RESTORE_MAINTENANCE_FILE"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

end_db_restore_maintenance() {
  rm -f "$DB_RESTORE_MAINTENANCE_FILE"
  trap - EXIT INT TERM
}

usage() {
  cat <<'EOF'
Usage:
  dune db backup
  dune db backup <output-dir>
  dune db backup-system [output-dir]
  dune db list
  dune db list-system [output-dir]
  dune db status
  dune db health
  dune db import <backup-file>
  dune db restore <backup-file>
  dune db restore <backup-file> --adopt-backup-battlegroup
  dune db restore <backup-file> --keep-current-battlegroup
  dune db restore <backup-file> --no-safety-backup
  dune db restore <backup-file> --transfer OLD=NEW
  dune db restore <backup-file> --transfer-file <plan.tsv>
  dune db transfer OLD_FLS_ID NEW_FLS_ID
  dune db transfer --dry-run OLD_FLS_ID NEW_FLS_ID
  dune db transfer --yes OLD_FLS_ID NEW_FLS_ID
  dune db transfer --file <plan.tsv> [--dry-run]
  dune db transfer pending
  dune db transfer apply-pending
  dune db transfer clear-pending
  dune db delete <backup-file-or-name> [more-backups...]
  dune db delete --all
  dune db auto enable <HH:MM> [retention-days] [interval-hours]
  dune db auto disable
  dune db auto status
  dune db auto retention <days>
  dune db auto retention off
  dune db auto-system enable <HH:MM> [interval-hours] [keep] [include-diagnostic-logs: 0|1]
  dune db auto-system disable [HH:MM] [interval-hours] [keep] [include-diagnostic-logs: 0|1]
  dune db auto-system status
  dune db auto-system run
  dune db auto-system units [HH:MM] [interval-hours]
  dune db auto-system passphrase set
  dune db auto-system passphrase remove

Backups are written as official-style .backup files with a .backup.yaml sidecar.
Import accepts official .backup files and older dune-db-*.dump or .sql backups.
Import requires confirmation and creates a pre-import backup first unless --no-safety-backup is used.
When the backup and current Battlegroup IDs differ, import requires an explicit
choice to adopt the backup identity or keep the current identity. Adopting is
the normal choice when moving the same server to new hardware; keeping the
current identity is for intentionally importing data into a different server.

dune db backup-system requires GnuPG 2.3 or newer, for authenticated
(AEAD/OCB) encryption. It bundles a fresh database dump together with .env,
runtime/generated/, and runtime/secrets/ into one encrypted
dune-system-*.tar.gz.enc archive under runtime/backups/system/ (with a
matching .yaml sidecar containing no secrets, safe to read/share on its
own). Every credential is retained -- the Funcom Self-Host Service Token,
admin console password, RMQ admin credentials, and the sietch join
password are all included verbatim, not redacted or excluded. The
archive's only protection is the passphrase you set when creating it,
encrypted with AES-256 in AEAD (OCB) mode via gpg -- an authenticated
cipher mode, not just confidentiality: a corrupted or tampered archive
is rejected outright at decrypt time rather than silently producing
wrong or manipulated plaintext. You will be prompted for a passphrase
interactively (entered twice, to catch typos); for non-interactive/cron
use, set DUNE_SYSTEM_BACKUP_PASSPHRASE in the environment instead, or
DUNE_SYSTEM_BACKUP_PASSPHRASE_FILE to the path of a file holding it. There
is no way to recover an encrypted system backup without its passphrase --
store the passphrase somewhere durable and separate from the archive
itself (a password manager, not the same disk).

Archived game and container logs are skipped by default. To include them
in a manual backup, set DUNE_SYSTEM_BACKUP_INCLUDE_DIAGNOSTIC_LOGS=1.

The archive is written 600 (owner read/write only) as defense in depth,
but do not rely on filesystem permissions alone -- treat a copy of this
archive as equivalent to a copy of your Funcom token the moment it leaves
this host, unless you are confident in the passphrase's strength.

To decrypt and extract (also printed in the archive's own .yaml sidecar
and on stdout when the backup is created). Enter the passphrase at the
prompt -- do not put it directly on the command line, which would expose
it to any other process on this host via `ps`/`/proc/<pid>/cmdline` for
as long as gpg is running.

Decrypt to a file FIRST and let gpg's exit status gate the extract. The
authentication tag is verified at the END of the stream, so piping
`gpg -d | tar -x` directly extracts almost the whole archive before the
tamper is detected, and tar exiting 0 hides gpg's failure:
  read -r -s -p "Passphrase: " p; echo
  printf '%s' "$p" | gpg --batch --yes --pinentry-mode loopback \
    --passphrase-fd 0 -d <archive> > restore.tar.gz \
    && tar -xzf restore.tar.gz
  unset p; rm -f restore.tar.gz
If gpg reports a checksum error, restore.tar.gz is untrustworthy however
complete it looks -- delete it rather than extracting it.

To restore one: dune db restore-system <archive> [--dry-run]
[--adopt-backup-battlegroup|--keep-current-battlegroup]
[--adopt-backup-audit-log|--keep-current-audit-log]. It restores the
database first (while .env still describes the database it can reach), then
.env, runtime/generated/ and runtime/secrets/, copying whatever it replaces
to runtime/backups/restore-<timestamp>/ first. It does NOT restart the
stack: .env may carry different database credentials and a different admin
console password, so you choose when that takes effect.

dune db auto-system schedules system backups on a systemd timer
(dune-awakening-system-backup.timer). A scheduled run cannot prompt, so it
uses a passphrase saved with `dune db auto-system passphrase set` (or from the
console) in runtime/system-backup/passphrase, mode 600. That file is never put
inside an archive. Scheduled archives are marked automatic and pruned to the
newest [keep] (default 7); manual and imported archives are never counted.
EOF
}

redact_fls() {
  local value="$1"
  local len
  len="${#value}"
  if [ "$len" -le 10 ]; then
    printf '<redacted:%s>' "$len"
  else
    printf '%s...%s' "${value:0:4}" "${value: -4}"
  fi
}

token_payload_value() {
  local token="$1"
  local key="$2"

  TOKEN="$token" TOKEN_KEY="$key" python3 - <<'PY'
import base64
import json
import os
import sys

token = os.environ.get("TOKEN", "").strip()
key = os.environ.get("TOKEN_KEY", "").strip()
parts = token.split(".")
if len(parts) < 2 or not key:
    sys.exit(1)

payload = parts[1] + "=" * (-len(parts[1]) % 4)
try:
    data = json.loads(base64.urlsafe_b64decode(payload.encode()).decode())
except Exception:
    sys.exit(1)

value = data.get(key) or data.get(key[:1].lower() + key[1:])
if value is None:
    sys.exit(1)
print(value)
PY
}

battlegroup_host_id() {
  local battlegroup_id="$1"
  case "$battlegroup_id" in
    sh-*-*) printf '%s\n' "$battlegroup_id" | sed -E 's/^sh-([A-Za-z0-9]+)-.*$/\1/' ;;
    *) return 1 ;;
  esac
}

require_postgres() {
  if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -qx dune-postgres; then
    echo "dune-postgres is not running."
    exit 1
  fi
}

postgres_is_running() {
  docker ps --format '{{.Names}}' 2>/dev/null | grep -qx dune-postgres
}

# Matches the REPOSITORY only, never the tag. image-tags.sh's fallback is a
# hardcoded "17.4" while the tag that actually ships is "17.4-alpine-fc-13", so
# a tag comparison could never match a real image. The question here is only
# whether any local Funcom Postgres image exists; resolve_postgres_image_tag
# picks the tag once one does.
# Counts tables in the dune schema. start-postgres.sh creates the database, but
# on a host that has never restored or migrated it is empty -- which is a
# different thing from "unavailable" and needs a different answer.
#
# Must connect as postgres, not dune. information_schema.tables only lists
# objects the connecting role holds a privilege on, so as dune this returns 0
# for a fully populated database whenever the tables are owned by postgres --
# which is what a `pg_restore --no-owner` leaves behind. The caller reads a 0
# as "empty" and skips the pre-import safety backup immediately before
# recreate_dune_database drops the database.
dune_schema_table_count() {
  docker exec dune-postgres psql -U postgres -d dune -tAc     "select count(*) from information_schema.tables where table_schema = 'dune'" 2>/dev/null     | tr -d '[:space:]'
}

# The .env keys that describe THIS machine rather than the server the archive
# came from. A system restore replaces .env wholesale, which is right for the
# server's own settings and wrong for these: they decide whether the console can
# run and be reached at all.
#
#   DUNE_HOST_REPO_ROOT / DUNE_HOST_UID / DUNE_HOST_GID / DOCKER_SOCKET_GID
#     host_path() translates /repo to a real host path for every bind mount, and
#     the socket gid is what gives the orchestrator docker access.
#   ADMIN_BIND_PORT
#     the port the console answers on. Take the archive's and the operator is
#     left with no console and no URL to find it on.
#   DUNE_COMPOSE_PROJECT_NAME / COMPOSE_PROJECT_NAME
#     which Compose project owns the volumes. Take the archive's and the depot
#     just downloaded into this host's volumes becomes invisible.
#   DUNE_DB_PASSWORD
#     looks like a credential, but the dune role was created in THIS host's
#     cluster with THIS host's password. The role is created IF NOT EXISTS by an
#     initdb script the Postgres entrypoint runs only on an empty PGDATA, so on
#     any host that has run Postgres before it never runs again. Taking the
#     archive's value leaves every client authenticating with a password the role
#     does not have. (The console can reset it, from Settings -- but that writes
#     .env and the role together, so it never produces this mismatch.)
#
#   DUNE_MEMORY_* / DUNE_ALWAYS_ON_* / SERVER_IP
#     how much memory each map gets on THIS machine, and the address THIS
#     machine answers on. Matched by prefix because the memory keys are named
#     per map, so no fixed list can cover a host's own sietches.
#
# The console's own admin password is deliberately NOT here: it is the server's
# credential and moves with it, and the operator knows it because they ran the
# server the archive came from.
HOST_SHAPED_ENV_KEYS="DUNE_HOST_REPO_ROOT DUNE_HOST_UID DUNE_HOST_GID DOCKER_SOCKET_GID ADMIN_BIND_PORT DUNE_COMPOSE_PROJECT_NAME COMPOSE_PROJECT_NAME DUNE_DB_PASSWORD SERVER_IP"
HOST_SHAPED_ENV_PREFIXES="DUNE_MEMORY_ DUNE_ALWAYS_ON_"

# Re-applies this host's values over a just-restored .env. Reads them from the
# pre-restore copy the safety directory already holds, so nothing extra has to
# be captured earlier.
restore_host_shaped_env_values() {
  local previous_env="$1"
  local key value style restored="" cleared="" env_mode

  [ -f "$previous_env" ] || return 0
  # cp -a has already put the archive's .env in place with its own mode, which
  # is 0600 on a live host because the file carries DUNE_DB_PASSWORD and the
  # console's admin password. Passing a literal 644 here would widen it.
  env_mode="$(stat -c '%a' .env 2>/dev/null || echo 600)"
  # The memory keys are named per map, so the set differs by host and no fixed
  # list can cover it. Take the union of both files: a key only this host sets
  # must be kept, and one only the archive sets must be dropped.
  local prefix extra_keys=""
  for prefix in $HOST_SHAPED_ENV_PREFIXES; do
    extra_keys="$extra_keys $(sed -n "s/^\\(${prefix}[A-Za-z0-9_]*\\)=.*/\\1/p" "$previous_env" .env 2>/dev/null | sort -u)"
  done
  for key in $HOST_SHAPED_ENV_KEYS $extra_keys; do
    value="$(config_value "$previous_env" "$key" || true)"
    if [ -n "$value" ]; then
      # Written back in the form the host's own .env used. Without this a
      # quoted value -- DUNE_DB_PASSWORD="two words", or a repo root with a
      # space in it -- comes back unquoted and every consumer that sources
      # .env sees an empty key and runs the remainder as a command.
      style="$(config_value_style "$previous_env" "$key" || echo plain)"
      set_env_file_value .env "$key" "$value" "$env_mode" "$style"
      restored="$restored $key"
    elif [ -n "$(config_value .env "$key" || true)" ]; then
      # This host does not set the key, so it runs on the built-in default --
      # and .env.example ships DUNE_DB_PASSWORD commented out, so that is the
      # ordinary case, not an edge one. Keeping the archive's value here would
      # apply the source host's setting to this machine just as surely as not
      # preserving anything at all.
      unset_env_file_value .env "$key"
      cleared="$cleared $key"
    fi
  done
  [ -z "$restored" ] || echo "Kept this host's own values for:$restored"
  [ -z "$cleared" ] || echo "Dropped the archive's values, so this host keeps its defaults for:$cleared"
}

postgres_image_present() {
  docker images --format '{{.Repository}}' 2>/dev/null \
    | grep -qx registry.funcom.com/funcom/self-hosting/igw-postgres
}

# Brings dune-postgres up for the operations that genuinely need it: backup and
# restore. Stopping the battlegroup does not stop Postgres, it REMOVES it
# (every teardown in this repo is `docker rm -f`, never `docker stop`), so on a
# stopped stack there is no container at all -- only the dune-postgres-data
# volume -- and `dune db backup`, `backup-system` and `restore-system` all
# failed outright, including from the console's own buttons.
#
# Deliberately separate from require_postgres(), which stays a pure check:
# status_db/health_db must report reality, not change it by being asked.
#
# The already-running early return is a SAFETY requirement, not an
# optimization. start-postgres.sh opens with `docker rm -f dune-postgres`, so
# calling it against a live database destroys it -- in backup_db's case, in the
# middle of the dump it was called to enable.
#
# Never stops Postgres again afterward. A backup that tidied up behind itself
# would race an operator starting the stack while it ran and `rm -f` the
# database out from under them; the operator's own `dune stop` is the thing
# that stops Postgres.
#
# manual-stop.env is deliberately not consulted: that lock exists to stop an
# UNATTENDED respawn of the game stack (start-all.sh, update.sh,
# coriolis-coordinator.sh, restart-game-farm.sh all honour it), not to veto a
# single operation an operator explicitly asked for. start-postgres.sh does not
# consult it either.
ensure_postgres_running() {
  postgres_is_running && return 0

  if [ "${DUNE_DB_AUTOSTART_POSTGRES:-1}" != "1" ]; then
    echo "dune-postgres is not running, and DUNE_DB_AUTOSTART_POSTGRES is off." >&2
    return 1
  fi

  # An existing-but-stopped container is a state nothing in this repo currently
  # produces, but `docker start` is the cheap correct answer if one appears --
  # and it must be tried before start-postgres.sh, whose `rm -f` would discard
  # a container that only needed starting.
  if docker ps -a --format '{{.Names}}' 2>/dev/null | grep -qx dune-postgres; then
    echo "Starting the existing dune-postgres container..."
    docker start dune-postgres >/dev/null 2>&1 || true
  else
    # Checked BEFORE start-postgres.sh runs. Without this, that script builds a
    # registry.funcom.com/... reference and `docker run` attempts a pull that
    # cannot succeed for anyone: this repo never logs into that registry, and
    # the images only ever exist locally after SteamCMD downloads the depot and
    # its image tarballs are loaded. The pull failure that produced was reported
    # as "dune-postgres did not come up", which sent the operator to start the
    # stack -- which fails identically.
    if ! postgres_image_present; then
      echo "DUNE_GAME_ASSETS_MISSING" >&2
      echo "Cannot start Postgres: the Funcom database image is not installed on this host." >&2
      echo >&2
      echo "No local registry.funcom.com/funcom/self-hosting/igw-postgres image was found." >&2
      echo "That image is not pullable -- it exists only after the game files are installed." >&2
      echo >&2
      echo "Install the game files first, then retry:" >&2
      echo "  dune update install-assets" >&2
      echo "  (or Console -> Updates -> Install Game Files)" >&2
      return 1
    fi
    echo "dune-postgres is not running. Starting it..."
    if [ ! -f runtime/scripts/start-postgres.sh ]; then
      echo "Cannot start Postgres: runtime/scripts/start-postgres.sh is missing." >&2
      return 1
    fi
    bash runtime/scripts/start-postgres.sh || true
  fi

  # Confirmed, not assumed: start-postgres.sh waits on pg_isready itself, but
  # the caller is about to dump or restore a database and a wrong answer here
  # is the difference between a clear message and a confusing mid-operation
  # failure.
  if ! postgres_is_running; then
    echo "dune-postgres did not come up. Start the stack and try again." >&2
    return 1
  fi
  echo "Postgres is running. It is left running after this operation."
  return 0
}

config_value() {
  if [[ $2 == SERVER_TITLE && -r $1 ]]; then
    ( . runtime/scripts/read-settings.sh "$1" SERVER_TITLE )
    return
  fi
  local file="$1"
  local key="$2"

  [ -f "$file" ] || return 1
  awk -F= -v key="$key" '
    $1 == key {
      value = substr($0, length(key) + 2)
      gsub(/^"/, "", value)
      gsub(/"$/, "", value)
      print value
      exit
    }
  ' "$file"
}

# config_value strips the surrounding quotes, so a caller that reads a value
# and writes it back without them turns KEY="two words" into KEY=two words --
# which every `. ./.env` consumer reads as an empty KEY followed by a stray
# command. This reports which form the file actually uses so the value can be
# round-tripped in the same one.
config_value_style() {
  local file="$1"
  local key="$2"

  [ -f "$file" ] || return 1
  awk -F= -v key="$key" '
    $1 == key {
      value = substr($0, length(key) + 2)
      if (value ~ /^".*"$/) print "quoted"; else print "plain"
      exit
    }
  ' "$file"
}

backup_metadata_value() {
  local backup_file="$1"
  local key="$2"
  local sidecar="${backup_file}.yaml"
  local value=""

  [ -r "$sidecar" ] || return 1
  value="$(awk -F': *' -v key="$key" '
    $1 == key {
      value = substr($0, length($1) + 2)
      sub(/^ */, "", value)
      print value
      exit
    }
  ' "$sidecar")"

  if [ -n "$value" ]; then
    printf '%s\n' "$value"
    return 0
  fi

  case "$key" in
    battlegroup_id|imported_from_battlegroup_id)
      backup_metadata_funcom_battlegroup_id "$sidecar"
      return 0
      ;;
  esac

  return 0
}

backup_metadata_funcom_battlegroup_id() {
  local sidecar="$1"

  awk '
    function clean(value) {
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
      if (value ~ /^".*"$/ || value ~ /^'\''.*'\''$/) value = substr(value, 2, length(value) - 2)
      return value
    }
    function emit_candidate(value) {
      value = clean(value)
      if (value ~ /^funcom-seabass-sh-[A-Za-z0-9]+-[A-Za-z0-9]+$/) {
        sub(/^funcom-seabass-/, "", value)
      }
      if (value ~ /^sh-[A-Za-z0-9]+-[A-Za-z0-9]+$/) {
        print value
        exit
      }
    }
    /^[A-Za-z0-9_.-]+:/ {
      section = $1
      sub(/:.*/, "", section)
      next
    }
    section == "metadata" && /^  name:[[:space:]]*/ {
      value = $0
      sub(/^  name:[[:space:]]*/, "", value)
      emit_candidate(value)
    }
    section == "metadata" && /^  namespace:[[:space:]]*/ {
      value = $0
      sub(/^  namespace:[[:space:]]*/, "", value)
      emit_candidate(value)
    }
    section == "spec" && /^  name:[[:space:]]*/ {
      value = $0
      sub(/^  name:[[:space:]]*/, "", value)
      emit_candidate(value)
    }
    match($0, /sh-[A-Za-z0-9]+-[A-Za-z0-9]+/) {
      print substr($0, RSTART, RLENGTH)
      exit
    }
  ' "$sidecar"
}

current_battlegroup_id() {
  config_value runtime/generated/battlegroup.env BATTLEGROUP_ID || true
}

backup_battlegroup_id() {
  local backup_file="$1"
  local value=""

  value="$(backup_metadata_value "$backup_file" imported_from_battlegroup_id || true)"
  [ -n "$value" ] || value="$(backup_metadata_value "$backup_file" battlegroup_id || true)"
  printf '%s\n' "$value"
}

validate_backup_battlegroup_token() {
  local backup_id="$1"
  local token=""
  local token_host=""
  local backup_host=""

  if ! printf '%s' "$backup_id" | grep -Eq '^sh-[A-Za-z0-9]+-[A-Za-z0-9]+$'; then
    echo "Restore stopped: backup metadata contains an invalid Battlegroup ID: $backup_id" >&2
    return 1
  fi

  token="$(tr -d '\r\n' < runtime/secrets/funcom-token.txt 2>/dev/null || true)"
  token_host="$(token_payload_value "$token" HostId 2>/dev/null || true)"
  backup_host="$(battlegroup_host_id "$backup_id" 2>/dev/null || true)"
  if [ -z "$token_host" ]; then
    echo "Restore stopped: the current Funcom token could not be validated." >&2
    echo "Save the token that belongs to the backup Battlegroup, then retry the restore." >&2
    return 1
  fi
  if [ -z "$backup_host" ] || [ "$(printf '%s' "$token_host" | tr '[:upper:]' '[:lower:]')" != "$(printf '%s' "$backup_host" | tr '[:upper:]' '[:lower:]')" ]; then
    echo "Restore stopped: the current Funcom token does not belong to backup Battlegroup $backup_id." >&2
    echo "Save the matching token before adopting the backup identity." >&2
    return 1
  fi
}

choose_import_battlegroup_action() {
  local backup_file="$1"
  local requested_action="${2:-}"
  local backup_id=""
  local current_id=""
  local answer=""

  IMPORT_BATTLEGROUP_ACTION="keep-current"
  backup_id="$(backup_battlegroup_id "$backup_file")"
  current_id="$(current_battlegroup_id)"

  if [ -z "$backup_id" ] || [ "$backup_id" = "unknown" ]; then
    if [ "$requested_action" = "adopt-backup" ]; then
      echo "Restore stopped: backup metadata has no usable Battlegroup ID to adopt." >&2
      echo "Use --keep-current-battlegroup only if this backup is intentionally being imported into the current server." >&2
      return 1
    fi
    echo "Battlegroup identity: backup metadata has no usable Battlegroup ID; keeping the current identity."
    return 0
  fi
  if [ -z "$current_id" ] || [ "$current_id" = "unknown" ]; then
    echo "Restore stopped: the current Docker Battlegroup ID is unavailable, so identity continuity cannot be verified." >&2
    return 1
  fi
  if [ "$backup_id" = "$current_id" ]; then
    echo "Battlegroup identity: backup already matches $current_id."
    IMPORT_BATTLEGROUP_ACTION="matching"
    return 0
  fi

  echo "Battlegroup identity mismatch detected:"
  echo "  Current Docker Battlegroup: $current_id"
  echo "  Backup Battlegroup:        $backup_id"

  if [ -z "$requested_action" ]; then
    if [ "${DUNE_DB_ASSUME_YES:-0}" = "1" ]; then
      echo "Restore stopped before making changes: choose --adopt-backup-battlegroup or --keep-current-battlegroup." >&2
      return 1
    fi
    echo "Adopt the backup identity when moving the same server to new hardware."
    echo "Keep the current identity only when intentionally importing data into a different server."
    read -r -p "Identity choice: [a]dopt backup / [k]eep current / [c]ancel: " answer
    case "$answer" in
      a|A|adopt|ADOPT) requested_action="adopt-backup" ;;
      k|K|keep|KEEP) requested_action="keep-current" ;;
      *) echo "Import cancelled."; return 1 ;;
    esac
  fi

  case "$requested_action" in
    adopt-backup)
      validate_backup_battlegroup_token "$backup_id" || return 1
      IMPORT_BATTLEGROUP_ACTION="adopt-backup"
      echo "Battlegroup identity: the matching Funcom token was verified; the backup identity will be adopted."
      ;;
    keep-current)
      IMPORT_BATTLEGROUP_ACTION="keep-current"
      echo "WARNING: keeping $current_id. Characters associated with $backup_id may not appear in game."
      ;;
    *)
      echo "Unknown Battlegroup identity choice: $requested_action" >&2
      return 1
      ;;
  esac
}

backup_is_automatic() {
  local backup_file="$1"
  local origin=""

  origin="$(backup_metadata_value "$backup_file" backup_origin || true)"
  [ -n "$origin" ] || origin="$(backup_metadata_value "$backup_file" origin || true)"

  case "$(printf '%s' "$origin" | tr '[:upper:]' '[:lower:]')" in
    automatic|scheduled) return 0 ;;
  esac

  return 1
}

valid_backup_basename() {
  local name="$1"
  printf '%s' "$name" | grep -Eq '^dune-db-([a-z0-9][a-z0-9_-]*__)?[0-9]{8}-[0-9]{6}\.(dump|sql)$|^[a-z0-9][a-z0-9_-]*-[0-9]{8}-[0-9]{6}\.backup$'
}

backup_timestamp_from_name() {
  local name="$1"
  case "$name" in
    *.backup)
      printf '%s' "$name" | sed -E 's/^.*-([0-9]{8}-[0-9]{6})\.backup$/\1/'
      ;;
    *)
      printf '%s' "$name" | sed -E 's/^dune-db-([a-z0-9][a-z0-9_-]*__)?([0-9]{8}-[0-9]{6})\.(dump|sql)$/\2/'
      ;;
  esac
}

backup_scope_from_name() {
  local name="$1"
  if printf '%s' "$name" | grep -Eq '^dune-db-[a-z0-9][a-z0-9_-]*__[0-9]{8}-[0-9]{6}\.(dump|sql)$'; then
    printf '%s' "$name" | sed -E 's/^dune-db-([a-z0-9][a-z0-9_-]*)__[0-9]{8}-[0-9]{6}\.(dump|sql)$/\1/'
  elif printf '%s' "$name" | grep -Eq '^[a-z0-9][a-z0-9_-]*-[0-9]{8}-[0-9]{6}\.backup$'; then
    printf '%s' "$name" | sed -E 's/^([a-z0-9][a-z0-9_-]*)-[0-9]{8}-[0-9]{6}\.backup$/\1/'
  else
    echo "legacy"
  fi
}

backup_scope_slug() {
  local rows primary count secondary

  rows="$(docker exec dune-postgres psql -U postgres -d dune -At -F '|' -c "
    select distinct map
    from dune.world_partition
    where coalesce(server_id, '') <> ''
    order by map;
  " 2>/dev/null || true)"

  count="$(printf '%s\n' "$rows" | sed '/^$/d' | wc -l | tr -d '[:space:]')"
  if [ "${count:-0}" -le 0 ]; then
    echo "all_maps"
    return 0
  fi

  primary="$(printf '%s\n' "$rows" | sed -n '1p' | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/_/g; s/__*/_/g; s/^_//; s/_$//')"
  [ -n "$primary" ] || primary="all_maps"

  case "$count" in
    1)
      echo "$primary"
      ;;
    2)
      secondary="$(printf '%s\n' "$rows" | sed -n '2p' | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/_/g; s/__*/_/g; s/^_//; s/_$//')"
      [ -n "$secondary" ] || secondary="map"
      echo "${primary}_and_${secondary}"
      ;;
    *)
      echo "${primary}_plus_$((count - 1))_more"
      ;;
  esac
}

backup_scope_maps() {
  docker exec dune-postgres psql -U postgres -d dune -At -F ',' -c "
    select string_agg(map, ',' order by map)
    from (
      select distinct map
      from dune.world_partition
      where coalesce(server_id, '') <> ''
    ) maps;
  " 2>/dev/null | tr -d '\r' || true
}

backup_dir_abs() {
  local dir="${1:-$BACKUP_DIR_DEFAULT}"
  mkdir -p "$dir"
  (cd "$dir" && pwd -P)
}

resolve_backup_name() {
  local input="$1"
  local backup_dir="${2:-$BACKUP_DIR_DEFAULT}"
  local backup_abs
  local input_dir
  local name
  local stem
  local matches=()

  if [ -z "$input" ]; then
    echo "Missing backup file."
    return 1
  fi

  backup_abs="$(backup_dir_abs "$backup_dir")"

  case "$input" in
    */*)
      input_dir="$(cd "$(dirname "$input")" 2>/dev/null && pwd -P || true)"
      if [ "$input_dir" != "$backup_abs" ]; then
        echo "Refusing to delete outside the database backup directory: $input"
        return 1
      fi
      name="$(basename "$input")"
      ;;
    *)
      name="$input"
      ;;
  esac

  if ! valid_backup_basename "$name"; then
    stem="${name%.*}"
    if [ "$stem" = "$name" ]; then
      while IFS= read -r candidate; do
        [ -n "$candidate" ] || continue
        if [ "${candidate%.*}" = "$name" ]; then
          matches+=("$candidate")
        fi
      done < <(iter_valid_backup_names "$backup_dir")
      case "${#matches[@]}" in
        1)
          printf '%s' "${matches[0]}"
          return 0
          ;;
        0)
          echo "Not a valid database backup file: $name"
          echo "Accepted: dune-db-<scope>__YYYYMMDD-HHMMSS.dump|sql or <artifact-id>-YYYYMMDD-HHMMSS.backup"
          return 1
          ;;
        *)
          echo "Backup name is ambiguous: $name"
          printf 'Matches:\n'
          printf '  %s\n' "${matches[@]}"
          return 1
          ;;
      esac
    fi
    echo "Not a valid database backup file: $name"
    echo "Accepted: dune-db-<scope>__YYYYMMDD-HHMMSS.dump|sql or <artifact-id>-YYYYMMDD-HHMMSS.backup"
    return 1
  fi

  printf '%s' "$name"
}

backup_path_for_name() {
  local name="$1"
  local backup_dir="${2:-$BACKUP_DIR_DEFAULT}"
  printf '%s/%s' "$backup_dir" "$name"
}

delete_backup_files_for_name() {
  local name="$1"
  local backup_dir="${2:-$BACKUP_DIR_DEFAULT}"
  local file
  local ts
  local scope
  local meta

  file="$(backup_path_for_name "$name" "$backup_dir")"
  ts="$(backup_timestamp_from_name "$name")"
  scope="$(backup_scope_from_name "$name")"
  meta="$backup_dir/dune-db-$scope""__""$ts.meta"

  if [ ! -f "$file" ]; then
    echo "Backup file does not exist: $file"
    return 1
  fi

  command rm -f -- "$file"
  [ -f "$file.yaml" ] && command rm -f -- "$file.yaml"
  [ -f "$meta" ] && command rm -f -- "$meta"
  return 0
}

iter_valid_backup_names() {
  local backup_dir="${1:-$BACKUP_DIR_DEFAULT}"

  [ -d "$backup_dir" ] || return 0

  find "$backup_dir" -maxdepth 1 -type f \( -name 'dune-db-*.dump' -o -name 'dune-db-*.sql' -o -name '*.backup' \) -printf '%f\n' \
    | while IFS= read -r name; do
        if valid_backup_basename "$name"; then
          printf '%s\n' "$name"
        fi
      done
}

validate_live_dune_database_for_backup() {
  local partition_count

  if ! partition_count="$(
    docker exec dune-postgres psql -U postgres -d dune -Atqc \
      "select count(*) from dune.world_partition;" 2>/dev/null
  )"; then
    echo "Backup validation failed: the expected dune.world_partition table is unavailable." >&2
    return 1
  fi

  partition_count="$(printf '%s' "$partition_count" | tr -d '[:space:]')"
  if ! [[ "$partition_count" =~ ^[0-9]+$ ]] || [ "$partition_count" -lt 1 ]; then
    echo "Backup validation failed: the Dune database has no world partitions." >&2
    return 1
  fi
}

validate_custom_backup_archive_in_container() {
  local container_file="$1"

  if ! docker exec dune-postgres pg_restore -l "$container_file" 2>/dev/null | awk '
    /[[:space:]]SCHEMA[[:space:]]+-[[:space:]]+dune([[:space:]]|$)/ { has_schema = 1 }
    /[[:space:]]TABLE[[:space:]]+dune[[:space:]]+world_partition([[:space:]]|$)/ { has_table = 1 }
    /[[:space:]]TABLE DATA[[:space:]]+dune[[:space:]]+world_partition([[:space:]]|$)/ { has_data = 1 }
    END { exit !(has_schema && has_table && has_data) }
  '; then
    echo "Backup validation failed: archive does not contain the expected Dune schema and world partition data." >&2
    return 1
  fi
}

validate_custom_backup_file() {
  local backup_file="$1"
  local tmp_file="/tmp/dune-db-validate-$$-${RANDOM}.backup"
  local result=0

  if ! docker cp "$backup_file" "dune-postgres:$tmp_file" >/dev/null; then
    echo "Backup validation failed: could not copy archive into PostgreSQL for inspection." >&2
    return 1
  fi

  validate_custom_backup_archive_in_container "$tmp_file" || result=$?
  docker exec dune-postgres rm -f "$tmp_file" >/dev/null 2>&1 || true
  return "$result"
}

backup_db() {
  local out_dir="${1:-$BACKUP_DIR_DEFAULT}"
  local ts
  local scope
  local scope_maps
  local artifact_id
  local server_title
  local server_slug
  local backup_file
  local sidecar_file
  local staged_backup_file
  local staged_sidecar_file
  local tmp_file

  if [ -x runtime/scripts/battlegroup-identity.sh ]; then
    if ! runtime/scripts/battlegroup-identity.sh ensure; then
      echo "WARNING: The database backup will continue, but its Battlegroup ID metadata will be recorded as unknown." >&2
      echo "Repair the identity before restarting the battlegroup: runtime/scripts/battlegroup-identity.sh ensure" >&2
    fi
  else
    echo "WARNING: Battlegroup identity validation is unavailable; backup metadata may record an unknown ID." >&2
  fi
  ensure_postgres_running || exit 1
  mkdir -p "$out_dir"

  ts="$(date +%Y%m%d-%H%M%S)"
  scope="$(backup_scope_slug)"
  [ -n "$scope" ] || scope="all_maps"
  scope_maps="$(backup_scope_maps)"
  server_title="$(config_value .env SERVER_TITLE || true)"
  [ -n "$server_title" ] || server_title="Dune Server"
  server_slug="$(printf '%s' "$server_title" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/-/g; s/--*/-/g; s/^-//; s/-$//')"
  [ -n "$server_slug" ] || server_slug="dune-server"
  artifact_id="$server_slug"
  # Market Bot backups carry their origin in the filename so a plain ls of the
  # backup directory shows what minted them (the sidecar's backup_origin is
  # authoritative but not visible without opening it), e.g.
  # kovalt-sietch-market-bot-buyback-20260819-020000.backup
  case "${DB_BACKUP_ORIGIN:-manual}" in
    market-bot-*|vehicle-delete|instant-buyback)
      artifact_id="$server_slug-$(printf '%s' "${DB_BACKUP_ORIGIN}" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/-/g; s/--*/-/g; s/^-//; s/-$//')"
      ;;
  esac
  backup_file="$out_dir/$artifact_id-$ts.backup"
  sidecar_file="$backup_file.yaml"
  staged_backup_file="$backup_file.partial.$$"
  staged_sidecar_file="$sidecar_file.partial.$$"
  tmp_file="/tmp/$artifact_id-$ts.backup"

  echo "Creating database backup..."
  if ! validate_live_dune_database_for_backup; then
    echo "Backup was not created. Existing backup files were left unchanged." >&2
    return 1
  fi
  if ! docker exec dune-postgres pg_dump -U postgres -d dune -Fc -f "$tmp_file"; then
    docker exec dune-postgres rm -f "$tmp_file" >/dev/null 2>&1 || true
    echo "Backup was not created because pg_dump failed." >&2
    return 1
  fi
  if ! validate_custom_backup_archive_in_container "$tmp_file"; then
    docker exec dune-postgres rm -f "$tmp_file" >/dev/null 2>&1 || true
    echo "Backup was rejected before publication. Existing backup files were left unchanged." >&2
    return 1
  fi
  if ! docker cp "dune-postgres:$tmp_file" "$staged_backup_file" >/dev/null; then
    docker exec dune-postgres rm -f "$tmp_file" >/dev/null 2>&1 || true
    command rm -f -- "$staged_backup_file" "$staged_sidecar_file"
    echo "Backup was not created because the archive could not be copied from PostgreSQL." >&2
    return 1
  fi
  docker exec dune-postgres rm -f "$tmp_file" >/dev/null 2>&1 || true

  if [ ! -s "$staged_backup_file" ]; then
    command rm -f -- "$staged_backup_file" "$staged_sidecar_file"
    echo "Backup validation failed: copied archive is empty." >&2
    return 1
  fi

  if ! {
    echo "artifact_id: $artifact_id"
    echo "backup_file: $(basename "$backup_file")"
    echo "created_at: $(date -Iseconds)"
    echo "backup_origin: ${DB_BACKUP_ORIGIN:-manual}"
    echo "database: dune"
    echo "format: pg_dump_custom"
    echo "scope: $scope"
    echo "maps: ${scope_maps:-unknown}"
    echo "server_title: $server_title"
    echo "server_region: $(config_value .env SERVER_REGION || echo unknown)"
    echo "server_ip_mode: $(config_value .env SERVER_IP_MODE || echo unknown)"
    echo "battlegroup_id: $(config_value runtime/generated/battlegroup.env BATTLEGROUP_ID || echo unknown)"
  } > "$staged_sidecar_file"; then
    command rm -f -- "$staged_backup_file" "$staged_sidecar_file"
    echo "Backup was not created because its metadata could not be written." >&2
    return 1
  fi

  if ! chmod 600 "$staged_backup_file" || ! chmod 644 "$staged_sidecar_file"; then
    command rm -f -- "$staged_backup_file" "$staged_sidecar_file"
    echo "Backup was not created because its file permissions could not be secured." >&2
    return 1
  fi
  # System timers run as root, but the Console runs as the installation owner.
  # Keep the dump private while making it readable by that same owner.
  if [ "$(id -u)" = "0" ]; then
    source runtime/scripts/host-file-ownership.sh
    local backup_owner
    backup_owner="$(dune_resolve_host_owner)"
    if ! chown -h "$backup_owner" "$out_dir" "$staged_backup_file" "$staged_sidecar_file"; then
      command rm -f -- "$staged_backup_file" "$staged_sidecar_file"
      echo "Backup was not created because its ownership could not be assigned to the installation owner." >&2
      return 1
    fi
  fi
  if ! mv -f -- "$staged_backup_file" "$backup_file"; then
    command rm -f -- "$staged_backup_file" "$staged_sidecar_file"
    echo "Backup was not created because the validated archive could not be published." >&2
    return 1
  fi
  if ! mv -f -- "$staged_sidecar_file" "$sidecar_file"; then
    command rm -f -- "$backup_file" "$staged_sidecar_file"
    echo "Backup was not created because its metadata could not be published." >&2
    return 1
  fi

  echo "Backup written:"
  echo "  $backup_file"
  echo "Sidecar:"
  echo "  $sidecar_file"

  LAST_DB_BACKUP_FILE="$backup_file"
  LAST_DB_BACKUP_SIDECAR_FILE="$sidecar_file"

  if [ "${DB_BACKUP_PRUNE_AFTER_SUCCESS:-0}" = "1" ]; then
    prune_old_db_backups "$out_dir" "${DB_AUTO_BACKUP_RETENTION_DAYS:-0}"
  fi

  # Market Bot schedules mint backups unattended before every write, so they
  # are capped by count after every successful Market Bot backup. Other
  # origins (manual, automatic, safety) are never candidates.
  case "${DB_BACKUP_ORIGIN:-manual}" in
    market-bot-*)
      prune_market_bot_backups "$out_dir"
      ;;
    instant-buyback)
      prune_instant_buyback_backups "$out_dir"
      ;;
    vehicle-delete)
      prune_vehicle_delete_backups "$out_dir"
      ;;
    base-delete)
      prune_base_delete_backups "$out_dir"
      ;;
  esac
}

SYSTEM_BACKUP_DIR_DEFAULT="runtime/backups/system"
# gpg's --s2k-count accepts 1024..65011712; 65011712 is the maximum
# allowed value, giving comparable KDF work factor to this backup
# format's previous PBKDF2 iteration count.
SYSTEM_BACKUP_S2K_COUNT=65011712
# Opt-in only. 0 keeps every system backup, matching DB_AUTO_BACKUP_RETENTION_DAYS.
SYSTEM_BACKUP_KEEP_DEFAULT="${DUNE_SYSTEM_BACKUP_KEEP:-0}"
# Unlike SYSTEM_BACKUP_KEEP_DEFAULT above, a restore safety copy is NOT the
# only copy of anything -- the archive it was restored from still exists, and
# the live host now IS the restored state. It exists purely so a bad restore
# can be undone in the minutes right after it, so pruning it defaults to ON
# with a small keep count rather than requiring opt-in.
RESTORE_SAFETY_KEEP_DEFAULT="${DUNE_RESTORE_SAFETY_KEEP:-5}"
# Isolated, disposable GNUPGHOME per invocation -- never the operator's
# own ~/.gnupg. This is symmetric passphrase encryption only (no keys
# ever created, imported, or retained), but gpg still writes a keybox/
# trustdb/agent socket into its home directory on first use; using a
# private, per-invocation directory (removed by the same cleanup path
# as every other staging artifact) avoids ever touching or depending on
# an operator's real GnuPG state.

# Ephemeral, process-scoped scratch directories that are fully regenerated
# on every container start and never carry state worth restoring. Excluded
# purely to avoid churn/bloat, not for secrecy -- everything else under
# runtime/generated/ and runtime/secrets/ is retained verbatim. This
# archive intentionally retains every credential (Funcom token, admin
# password, RMQ admin creds, sietch join password, etc.) rather than
# attempting to selectively redact/exclude them -- encryption (below) is
# the only access control, not field-level redaction, so there is no
# secret-shaped value this backup can silently miss.
#
# director-log-cache.* holds the autoscaler's live SQLite cache (a copy taken
# mid-write is torn, and it is rebuilt on start); voice-presence is rewritten
# every few seconds by the voice relay's feed; *.tmp / *.tmp.* are the
# half-written files of the temp-file + rename saves scripts make here.
system_backup_ephemeral_exclude_patterns() {
  cat <<'EOF'
dune-fake-k8s-serviceaccount-*
director-log-cache.*
voice-presence
*.tmp
*.tmp.*
EOF
}

# Checks that every staged *.json under $2 (the copy of $1) parses: tar's
# change warning misses a file rewritten in place mid-read. Returns 0 if all
# parse, 10 if a copy is broken and another attempt may fix it. On the final
# attempt ($3=1) each broken copy is settled instead: source gone -> dropped,
# source broken on disk -> kept with a warning, source valid -> return 11.
# Without python3 nothing is checked.
system_backup_check_staged_json() {
  command -v python3 >/dev/null 2>&1 || return 0
  python3 -I - "$1" "$2" "$3" <<'PY'
import json, os, sys

src, dst, final = sys.argv[1], sys.argv[2], sys.argv[3] == "1"

def parses(path):
    try:
        with open(path, "rb") as handle:
            json.load(handle)
        return True
    except Exception:  # also RecursionError from deeply nested input
        return False

def show(path):
    return path.encode("unicode_escape").decode("ascii")

broken = [os.path.join(base, name)
          for base, _dirs, files in os.walk(dst)
          for name in files
          if name.endswith(".json") and not parses(os.path.join(base, name))]
if not broken:
    sys.exit(0)
if not final:
    sys.exit(10)
for copy in broken:
    source = os.path.join(src, os.path.relpath(copy, dst))
    if not os.path.lexists(source):
        os.remove(copy)
        print(f"Note: {show(source)} was removed during the backup; leaving it out.", file=sys.stderr)
    elif parses(source):
        print(f"{show(source)} was still being rewritten after the last attempt; its copy is incomplete.", file=sys.stderr)
        sys.exit(11)
    else:
        print(f"Warning: {show(source)} is not valid JSON on disk; backing it up as-is.", file=sys.stderr)
PY
}

# Copies the tree at $1 into the existing directory $2 with a tar pipe;
# further arguments are --exclude patterns. With --strict first, a tree that
# is still changing on the last attempt fails instead of being accepted.
#
# The autoscaler and console save into runtime/generated/ every few seconds
# (temp file + rename), and GNU tar exits 1 whenever a file or directory
# changes mid-read. Exit 1 and broken JSON copies are retried; >= 2 fails.
SYSTEM_BACKUP_STAGE_ATTEMPTS=3
system_backup_stage_tree() {
  local strict=0
  if [ "${1:-}" = "--strict" ]; then
    strict=1
    shift
  fi
  local src="$1"
  local dst="$2"
  shift 2
  local -a exclude_args=()
  local pattern
  for pattern in "$@"; do
    exclude_args+=("--exclude=$pattern")
  done

  local attempt=1
  local -a statuses=()
  local final
  local changed
  local json_status
  while :; do
    final=0
    [ "$attempt" -lt "$SYSTEM_BACKUP_STAGE_ATTEMPTS" ] || final=1
    changed=0
    if tar -C "$src" --warning=no-file-changed --warning=no-file-removed \
        "${exclude_args[@]}" -cf - . | tar -C "$dst" -xf -; then
      :
    else
      statuses=("${PIPESTATUS[@]}")
      if [ "${statuses[1]:-1}" -ne 0 ] || [ "${statuses[0]:-2}" -ne 1 ]; then
        return 1
      fi
      changed=1
    fi
    json_status=0
    system_backup_check_staged_json "$src" "$dst" "$final" || json_status=$?
    case "$json_status" in
      0|10) ;;
      *) return 1 ;;
    esac
    if [ "$changed" = 0 ] && [ "$json_status" = 0 ]; then
      return 0
    fi
    if [ "$final" = 1 ]; then
      if [ "$strict" = 1 ]; then
        echo "$src kept changing while it was copied ($attempt attempts)." >&2
        return 1
      fi
      echo "Note: $src kept changing while it was copied ($attempt attempts); using the last copy." >&2
      return 0
    fi
    attempt=$((attempt + 1))
    find "$dst" -mindepth 1 -delete || return 1
    sleep 1
  done
}

# Whether this gpg can do authenticated (AEAD/OCB) encryption, which the
# archive format below requires. AEAD landed in GnuPG 2.3; 2.2 rejects
# --aead-algo outright. Probed as a capability rather than parsed from a
# version string, because distributions backport freely -- and checked at
# all because the console's own container ships 2.2.40, where this used to
# fail with a bare `invalid option "--aead-algo"` only AFTER dumping the
# whole database.
system_backup_encryption_available() {
  command -v gpg >/dev/null 2>&1 || return 1
  gpg --dump-options 2>/dev/null | grep -qx -- '--aead-algo'
}

# Resolves the passphrase used to encrypt/decrypt a system backup.
# DUNE_SYSTEM_BACKUP_PASSPHRASE lets automation (cron, CI, systemd timers)
# supply it non-interactively.
#
# mode="create" (the default, for backup_system): prompted twice (entry +
# confirmation) so a typo does not silently produce an archive nobody can
# ever decrypt -- there is no way to notice a create-time typo later.
# mode="restore": prompted once. A typo here has no silent failure mode --
# gpg simply refuses to decrypt and restore_system reports that immediately
# -- so a second entry only adds friction. This also fixes create's own
# wording ("Set a passphrase to encrypt...") from being shown, confusingly,
# while restoring.
#
# Never echoes the passphrase, never logs it.
resolve_system_backup_passphrase() {
  local mode="${1:-create}"
  local first=""
  local second=""

  if [ -n "${DUNE_SYSTEM_BACKUP_PASSPHRASE:-}" ]; then
    printf '%s' "$DUNE_SYSTEM_BACKUP_PASSPHRASE"
    return 0
  fi

  # A path, not the secret: the console and the timer pass this so the
  # passphrase never sits in a task environment or a systemd EnvironmentFile.
  if [ -n "${DUNE_SYSTEM_BACKUP_PASSPHRASE_FILE:-}" ]; then
    read_saved_system_backup_passphrase "$DUNE_SYSTEM_BACKUP_PASSPHRASE_FILE"
    return
  fi

  if [ ! -t 0 ]; then
    echo "No passphrase available: not running interactively and DUNE_SYSTEM_BACKUP_PASSPHRASE is not set." >&2
    return 1
  fi

  if [ "$mode" = "restore" ]; then
    read -r -s -p "Enter the passphrase for this system backup: " first
    echo >&2
    [ -n "$first" ] || { echo "Passphrase cannot be empty." >&2; return 1; }
    printf '%s' "$first"
    return 0
  fi

  read -r -s -p "Set a passphrase to encrypt this system backup: " first
  echo >&2
  [ -n "$first" ] || { echo "Passphrase cannot be empty." >&2; return 1; }
  read -r -s -p "Confirm passphrase: " second
  echo >&2
  if [ "$first" != "$second" ]; then
    echo "Passphrases did not match. System backup was not created." >&2
    return 1
  fi
  printf '%s' "$first"
}

read_saved_system_backup_passphrase() {
  local file="$1"
  local value

  if [ ! -f "$file" ] || [ ! -r "$file" ]; then
    echo "No saved system backup passphrase is readable at $file." >&2
    return 1
  fi
  # $(...) strips trailing newlines, which a hand-written file usually has.
  value="$(cat -- "$file")" || return 1
  if [ -z "$value" ]; then
    echo "The saved system backup passphrase is empty: $file" >&2
    return 1
  fi
  printf '%s' "$value"
}

saved_system_backup_passphrase_set_at() {
  local meta="${1:-$SYSTEM_BACKUP_PASSPHRASE_META_DEFAULT}"
  [ -r "$meta" ] || return 1
  sed -n 's/.*"savedAt"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$meta" | head -n 1
}

# Creates one encrypted system backup archive (.tar.gz.enc) covering:
#   - a fresh database dump (via backup_db, written directly into out_dir
#     so the caller's requested output directory is honored end-to-end,
#     not just for the final archive)
#   - .env, runtime/generated/, and runtime/secrets/ -- retained verbatim,
#     including every credential. Nothing is redacted or excluded on the
#     basis of being a secret; the archive's confidentiality comes
#     entirely from the AES-256-OCB (AEAD) encryption below, gated on the
#     passphrase the operator supplies.
# The plaintext tar is never written to disk unencrypted outside a
# private (mktemp -d, mode 700) staging directory that is removed by an
# explicit cleanup on every return path, plus a signal trap for INT/TERM/HUP
# so an external kill (the console's task timeout) cannot orphan it -- this
# function does not rely on a RETURN/EXIT trap, because `set -e` aborting
# out of a function does not reliably fire one (verified: an unguarded
# failing command inside a function called as a plain statement, not as
# part of an && / || list, skips a `trap ... RETURN` entirely).
backup_system() {
  local out_dir="${1:-$SYSTEM_BACKUP_DIR_DEFAULT}"
  local ts
  local nonce
  local stage_dir=""
  local db_dump_dir=""
  local db_dump_file=""
  local db_dump_sidecar=""
  local archive_id
  local plain_tar=""
  local archive_file
  local sidecar_file
  local staged_archive=""
  local staged_sidecar=""
  local passphrase
  local gnupg_home=""

  # Every failure path below calls this before returning, so a plaintext
  # DB dump or staging directory never survives a failed run -- the only
  # thing this function is ever allowed to leave behind on disk is either
  # nothing, or a fully-formed encrypted archive. This is called instead
  # of relying on a RETURN/EXIT trap: `set -e` aborting out of a function
  # (via an unguarded failing command, called as a plain statement rather
  # than as part of an && / || list) does not reliably fire a trap set
  # inside that same function -- verified directly against this exact
  # pattern before choosing this explicit-cleanup-on-every-path design.
  backup_system_cleanup_on_failure() {
    [ -z "$stage_dir" ] || rm -rf -- "$stage_dir"
    [ -z "$plain_tar" ] || rm -f -- "$plain_tar"
    [ -z "$staged_archive" ] || rm -f -- "$staged_archive"
    [ -z "$staged_sidecar" ] || rm -f -- "$staged_sidecar"
    [ -z "$db_dump_dir" ] || rm -rf -- "$db_dump_dir"
    [ -z "$gnupg_home" ] || rm -rf -- "$gnupg_home"
    trap - INT TERM HUP
  }

  # The explicit-cleanup-on-every-path design above covers every RETURN, but
  # nothing covers being killed from outside. The console runs this as a task
  # with a 30-minute timeout that ends in killProcessTree -> SIGTERM, and
  # without this trap that leaves $plain_tar behind -- the UNENCRYPTED tar of
  # .env, runtime/generated/ and every file in runtime/secrets/ -- sitting in
  # the container's /tmp. Signals only: a RETURN/EXIT trap would run into the
  # set -e caveat described above, which is why this complements that design
  # rather than replacing it. 143 = 128 + SIGTERM.
  trap 'backup_system_cleanup_on_failure; exit 143' INT TERM HUP

  # Checked before the passphrase prompt and long before the database dump:
  # there is no point asking anyone to type a passphrase twice, or spending a
  # full pg_dump, for an archive that cannot be encrypted.
  if ! command -v gpg >/dev/null 2>&1; then
    echo "System backup was not created because gpg is not installed." >&2
    echo "Install gnupg (2.3 or newer) and try again." >&2
    return 1
  fi
  if ! system_backup_encryption_available; then
    echo "System backup was not created because this gpg cannot do authenticated (AEAD/OCB) encryption." >&2
    echo "  found:    $(gpg --version 2>/dev/null | head -1)" >&2
    echo "  required: GnuPG 2.3 or newer (--aead-algo support)" >&2
    echo "The archive format deliberately uses an authenticated cipher so a corrupted or" >&2
    echo "tampered archive is rejected at decrypt time instead of silently producing" >&2
    echo "wrong plaintext, so it is not downgraded automatically." >&2
    return 1
  fi

  passphrase="$(resolve_system_backup_passphrase)" || return 1
  # Read beside the passphrase, not when the sidecar is written minutes later:
  # a passphrase replaced mid-run would otherwise label this archive with the
  # new one's date.
  local passphrase_saved_at=""
  if [ -z "${DUNE_SYSTEM_BACKUP_PASSPHRASE:-}" ] && [ -n "${DUNE_SYSTEM_BACKUP_PASSPHRASE_FILE:-}" ]; then
    passphrase_saved_at="$(saved_system_backup_passphrase_set_at "$(dirname "$DUNE_SYSTEM_BACKUP_PASSPHRASE_FILE")/passphrase.json" || true)"
  fi

  ensure_postgres_running || exit 1
  mkdir -p "$out_dir"
  chmod 700 "$out_dir" 2>/dev/null || true

  ts="$(date +%Y%m%d-%H%M%S)"
  nonce="$$-$RANDOM"
  archive_id="dune-system-$ts-$nonce"

  # backup_db() names its output using only second-resolution timestamps
  # (shared, unrelated to this feature, load-bearing for `dune db list`'s
  # naming/validation regex elsewhere in this file -- not something this
  # function should change). Two backup_db() calls landing in the same
  # wall-clock second would otherwise compute the IDENTICAL destination
  # path and silently overwrite each other before backup_system() ever
  # reads the result back -- independently reproduced: two concurrent
  # `dune db backup-system` invocations produced two distinct, correctly
  # unique encrypted archives that both silently contained the SAME
  # database dump content, with no error or indication anywhere. Giving
  # backup_db() a private, per-invocation directory (named after this
  # archive's own already-unique id) makes that collision structurally
  # impossible: no two invocations can ever share a destination
  # directory, regardless of what filename backup_db() computes inside it.
  db_dump_dir="$out_dir/.dune-db-dump-$archive_id"
  if ! mkdir -p "$db_dump_dir"; then
    echo "System backup was not created because a database-dump staging directory could not be created." >&2
    return 1
  fi
  chmod 700 "$db_dump_dir" 2>/dev/null || true

  echo "Creating database dump for system backup..."
  LAST_DB_BACKUP_FILE=""
  LAST_DB_BACKUP_SIDECAR_FILE=""
  if ! backup_db "$db_dump_dir"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because the database dump failed." >&2
    return 1
  fi
  db_dump_file="$LAST_DB_BACKUP_FILE"
  db_dump_sidecar="$LAST_DB_BACKUP_SIDECAR_FILE"
  if [ -z "$db_dump_file" ] || [ ! -f "$db_dump_file" ]; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because the database dump could not be located." >&2
    return 1
  fi

  if ! stage_dir="$(mktemp -d)"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because a staging directory could not be created." >&2
    return 1
  fi
  if ! chmod 700 "$stage_dir"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because the staging directory could not be secured." >&2
    return 1
  fi

  # Always write the complete directory shape, even when the source host has
  # not created generated state or secrets yet. restore_system replaces these
  # trees rather than overlaying them, so an empty directory is meaningful.
  if ! mkdir -p "$stage_dir/db" "$stage_dir/generated" "$stage_dir/secrets"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because staging failed." >&2
    return 1
  fi
  if ! cp -a -- "$db_dump_file" "$stage_dir/db/"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because the database dump could not be staged." >&2
    return 1
  fi
  if [ -n "$db_dump_sidecar" ] && [ -f "$db_dump_sidecar" ]; then
    if ! cp -a -- "$db_dump_sidecar" "$stage_dir/db/"; then
      backup_system_cleanup_on_failure
      echo "System backup was not created because the database dump sidecar could not be staged." >&2
      return 1
    fi
  fi

  if [ -f .env ]; then
    if ! cp -a -- .env "$stage_dir/env"; then
      backup_system_cleanup_on_failure
      echo "System backup was not created because .env could not be staged." >&2
      return 1
    fi
  fi

  if [ -d runtime/generated ]; then
    # tar pipe, not rsync: rsync is not installed by install.sh or in the
    # console container image (confirmed directly against both) -- this
    # feature must not introduce a dependency that only happens to be
    # present on a CI runner. tar is already a hard dependency of this
    # same function (used a few lines below to build the plaintext
    # archive), so a tar-to-tar pipe reuses a tool this feature already
    # requires instead of adding a new one.
    #
    # web-admin-audit.jsonl (this console's own audit log) is included
    # deliberately, same as .env and battlegroup.env: a system backup is a
    # migration artifact, and the audit trail is part of what moves with a
    # server. restore_system() decides what to do with it at RESTORE time
    # (adopt vs keep-current, same shape as Battlegroup identity), not here --
    # see [[system-backup-audit-log-choice]]. An earlier version of this
    # function excluded it outright, which broke restore for every host that
    # had ever logged an admin action; do not reintroduce that exclusion
    # without also updating restore_system()'s audit-log handling below.
    local -a generated_excludes=()
    mapfile -t generated_excludes < <(system_backup_ephemeral_exclude_patterns)
    if [ "${DUNE_SYSTEM_BACKUP_INCLUDE_DIAGNOSTIC_LOGS:-0}" != "1" ]; then
      generated_excludes+=("${SYSTEM_BACKUP_DIAGNOSTIC_PATHS[@]/#/./}")
    fi
    if ! system_backup_stage_tree runtime/generated "$stage_dir/generated" "${generated_excludes[@]}"; then
      backup_system_cleanup_on_failure
      echo "System backup was not created because runtime/generated/ could not be staged." >&2
      return 1
    fi
  fi

  if [ -d runtime/secrets ]; then
    # Strict: secrets change rarely, and a credential removed and recreated
    # mid-copy must not be silently left out of the archive.
    if ! system_backup_stage_tree --strict runtime/secrets "$stage_dir/secrets"; then
      backup_system_cleanup_on_failure
      echo "System backup was not created because runtime/secrets/ could not be staged." >&2
      return 1
    fi
  fi

  if ! plain_tar="$(mktemp)"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because a temporary file could not be created." >&2
    return 1
  fi
  if ! chmod 600 "$plain_tar"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because the temporary archive could not be secured." >&2
    return 1
  fi
  if ! tar -cf "$plain_tar" -C "$stage_dir" .; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because the archive could not be written." >&2
    return 1
  fi
  rm -rf -- "$stage_dir"
  stage_dir=""

  archive_file="$out_dir/$archive_id.tar.gz.enc"
  sidecar_file="$archive_file.yaml"
  staged_archive="$archive_file.partial.$$"
  staged_sidecar="$sidecar_file.partial.$$"

  # --passphrase-fd N, not putting the passphrase in argv: the latter
  # would make it visible to any co-resident process/user via `ps`/
  # `/proc/<pid>/cmdline` for the process's lifetime -- the exact
  # GHSA-fc89-h24v-6j3x exposure class this account's own security
  # history already flagged and fixed elsewhere (see
  # docs/security/audit-2026-07-04.md).
  #
  # gpg's own AES-256-OCB (--aead-algo OCB --force-aead) is used instead
  # of openssl's AES-256-CBC: CBC provides confidentiality only, with no
  # integrity/authenticity check -- a corrupted or maliciously modified
  # archive silently decrypts to garbage (or worse) with no error.
  # `openssl enc`'s CLI cannot do any AEAD cipher at all (confirmed
  # directly: `openssl enc -aes-256-gcm` -> "AEAD ciphers not
  # supported", a permanent CLI-level policy, not a version gap -- the
  # same limitation already documented for this repo's secrets library).
  # gpg's OCB mode is AEAD and rejects tampered/corrupted ciphertext
  # outright at decrypt time (verified directly: a single flipped byte
  # anywhere in the ciphertext makes gpg exit non-zero with "WARNING:
  # encrypted message has been manipulated!" and writes no output file).
  #
  # A private, per-invocation GNUPGHOME (never the operator's own
  # ~/.gnupg) is required because gpg writes a keybox/trustdb into its
  # home directory even for pure symmetric-passphrase encryption with no
  # keys ever created or imported.
  if ! gnupg_home="$(mktemp -d)"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because a private GnuPG home could not be created." >&2
    return 1
  fi
  if ! chmod 700 "$gnupg_home"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because the private GnuPG home could not be secured." >&2
    return 1
  fi

  local passphrase_fd
  if ! exec {passphrase_fd}<<< "$passphrase"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because the passphrase could not be prepared for encryption." >&2
    return 1
  fi
  if ! gzip -c "$plain_tar" | GNUPGHOME="$gnupg_home" gpg --batch --yes \
      --pinentry-mode loopback --passphrase-fd "$passphrase_fd" \
      --s2k-digest-algo SHA256 --s2k-count "$SYSTEM_BACKUP_S2K_COUNT" \
      --symmetric --cipher-algo AES256 --aead-algo OCB --force-aead \
      -o "$staged_archive"; then
    exec {passphrase_fd}<&- || true
    backup_system_cleanup_on_failure
    echo "System backup was not created because encryption failed." >&2
    return 1
  fi
  exec {passphrase_fd}<&-
  rm -rf -- "$gnupg_home"
  gnupg_home=""
  rm -f -- "$plain_tar"
  plain_tar=""

  if ! {
    echo "artifact_id: $archive_id"
    echo "backup_file: $(basename "$archive_file")"
    echo "created_at: $(date -Iseconds)"
    echo "backup_origin: ${DB_BACKUP_ORIGIN:-manual}"
    echo "encryption: aes-256-ocb-gpg-aead"
    echo "s2k_digest: sha256"
    echo "s2k_count: $SYSTEM_BACKUP_S2K_COUNT"
    echo "includes_secrets: true"
    # Which passphrase opens this archive, so a replaced saved passphrase does
    # not leave the operator guessing. Never the passphrase or a hash of it.
    if [ -z "${DUNE_SYSTEM_BACKUP_PASSPHRASE:-}" ] && [ -n "${DUNE_SYSTEM_BACKUP_PASSPHRASE_FILE:-}" ]; then
      echo "passphrase_source: saved"
      echo "passphrase_saved_at: $passphrase_saved_at"
    else
      echo "passphrase_source: typed"
    fi
    # Mirrors what the staging tar actually captured, which copies only files
    # that exist. A host that has never logged an admin action has no audit
    # log, and claiming one makes the console offer an adopt/keep choice over
    # history that is not in the archive -- restore_system then discards the
    # answer, because it checks the extracted tree rather than the sidecar.
    if [ -f runtime/generated/web-admin-audit.jsonl ]; then
      echo "includes_audit_log: true"
    else
      echo "includes_audit_log: false"
    fi
    echo "db_backup_file: $(basename "$db_dump_file")"
    echo "server_title: $(config_value .env SERVER_TITLE || echo unknown)"
    echo "server_region: $(config_value .env SERVER_REGION || echo unknown)"
    echo "battlegroup_id: $(config_value runtime/generated/battlegroup.env BATTLEGROUP_ID || echo unknown)"
    echo "decrypt_note: >-"
    echo "  Do not pass the passphrase on the command line -- it would be"
    echo "  visible to other processes via ps/proc for as long as gpg runs."
    echo "  Enter it at a prompt instead. This format is authenticated, so"
    echo "  gpg exits nonzero if the archive was corrupted or tampered with,"
    echo "  but it verifies the tag at the END of the stream and has already"
    echo "  written nearly all of the plaintext by then. Decrypt to a file and"
    echo "  let that exit status gate the extract; never pipe gpg into tar,"
    echo "  which hides the failure behind tar exiting 0."
    echo "decrypt_command: |-"
    echo "  read -r -s -p \"Passphrase: \" p; echo"
    echo "  printf '%s' \"\$p\" | gpg --batch --yes --pinentry-mode loopback \\"
    echo "    --passphrase-fd 0 -d $(basename "$archive_file") > restore.tar.gz \\"
    echo "    && tar -xzf restore.tar.gz"
    echo "  unset p; rm -f restore.tar.gz"
  } > "$staged_sidecar"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because its metadata could not be written." >&2
    return 1
  fi

  chmod 600 "$staged_archive" || true
  chmod 600 "$staged_sidecar" || true

  if ! mv -f -- "$staged_archive" "$archive_file"; then
    backup_system_cleanup_on_failure
    echo "System backup was not created because the archive could not be published." >&2
    return 1
  fi
  staged_archive=""
  if ! mv -f -- "$staged_sidecar" "$sidecar_file"; then
    rm -f -- "$archive_file"
    backup_system_cleanup_on_failure
    echo "System backup was not created because its metadata could not be published." >&2
    return 1
  fi
  staged_sidecar=""

  # The plaintext DB dump that backup_db() wrote into its own private,
  # per-invocation directory is now safely duplicated, encrypted, inside
  # the published archive above -- remove that whole directory so nothing
  # unencrypted survives next to the encrypted archive, defeating the
  # entire point of encrypting it.
  rm -rf -- "$db_dump_dir"
  db_dump_dir=""
  db_dump_file=""
  db_dump_sidecar=""

  # Nothing temporary is left to clean up from here on.
  trap - INT TERM HUP

  prune_system_backups "$out_dir" "$SYSTEM_BACKUP_KEEP_DEFAULT"

  echo "Encrypted system backup written:"
  echo "  $archive_file"
  echo "Sidecar (no secrets, safe to read):"
  echo "  $sidecar_file"
  echo
  echo "This archive includes .env, runtime/generated/ and runtime/secrets/ (Funcom"
  echo "token, admin password, RMQ admin credentials, IAM policies, etc.), encrypted"
  echo "with the passphrase you just set."
  echo "There is no way to recover this archive's contents without that passphrase --"
  echo "store it somewhere durable (a password manager), separately from the archive."
  echo
  echo "To decrypt and extract, enter the passphrase at the prompt -- do not put it"
  echo "on the command line, which would expose it to other processes on this host."
  echo "This format is authenticated, so gpg exits nonzero on a corrupted or tampered"
  echo "archive -- but it verifies the tag at the END, after writing nearly all of the"
  echo "plaintext. Decrypt to a file and let that exit status gate the extract; piping"
  echo "gpg straight into tar extracts almost everything before the failure is seen:"
  echo "  read -r -s -p \"Passphrase: \" p; echo"
  echo "  printf '%s' \"\$p\" | gpg --batch --yes --pinentry-mode loopback \\"
  echo "    --passphrase-fd 0 -d $(basename "$archive_file") > restore.tar.gz \\"
  echo "    && tar -xzf restore.tar.gz"
  echo "  unset p; rm -f restore.tar.gz"
}

# Mirrors choose_import_battlegroup_action()'s shape for a different axis: an
# archive and the current host can each carry their own admin audit history, and
# only a real conflict (both have one) needs an actual decision. Sets
# RESTORE_SYSTEM_AUDIT_LOG_ACTION to "none" (archive has none), "adopt-backup"
# (the extracted copy stands as-is -- the default, and the auto-resolved outcome
# when only the archive has one), or "keep-current" (the caller restores this
# host's own copy from the safety copy afterward).
choose_system_restore_audit_log_action() {
  local archive_has="$1"
  local host_has="$2"
  local requested="${3:-}"
  local answer=""

  RESTORE_SYSTEM_AUDIT_LOG_ACTION="adopt-backup"
  if [ "$archive_has" != "1" ]; then
    RESTORE_SYSTEM_AUDIT_LOG_ACTION="none"
    return 0
  fi
  if [ "$host_has" != "1" ]; then
    echo "Admin audit history: this host has none yet; the archive's own history will be adopted."
    return 0
  fi

  if [ -z "$requested" ]; then
    if [ "${DUNE_DB_ASSUME_YES:-0}" = "1" ]; then
      echo "Restore stopped before making changes: choose --adopt-backup-audit-log or --keep-current-audit-log." >&2
      return 1
    fi
    echo "Adopt the backup's audit history when moving the same server to new hardware."
    echo "Keep this host's own audit history when intentionally restoring into a different server."
    read -r -p "Audit log choice: [a]dopt backup / [k]eep current / [c]ancel: " answer
    case "$answer" in
      a|A|adopt|ADOPT) requested="adopt-backup" ;;
      k|K|keep|KEEP) requested="keep-current" ;;
      *) echo "Restore cancelled."; return 1 ;;
    esac
  fi

  case "$requested" in
    adopt-backup)
      RESTORE_SYSTEM_AUDIT_LOG_ACTION="adopt-backup"
      echo "Admin audit history: the archive's own history will be adopted."
      ;;
    keep-current)
      RESTORE_SYSTEM_AUDIT_LOG_ACTION="keep-current"
      echo "Admin audit history: this host's own history will be kept."
      ;;
    *)
      echo "Unknown audit log choice: $requested" >&2
      return 1
      ;;
  esac
}

# The member-name allow-list above prevents path traversal, but names alone do
# not describe what tar extracted. A crafted archive can make `env` a symlink,
# or place a device/FIFO under generated or secrets. System backups legitimately
# preserve relative convenience symlinks in generated/, so allow those only
# when their fully resolved target remains inside the same restored tree.
validate_system_restore_tree() {
  local tree="$1"
  local special="" link="" resolved="" allowed_root=""

  # Absence is reported by restore_system's existing, more helpful
  # "contains no .env" check below. This gate is specifically about a path
  # that exists but is not safe to install as the host's .env.
  if [ -L "$tree/env" ]; then
    echo "Refusing archive: .env must be a regular file." >&2
    return 1
  fi
  if [ ! -d "$tree/db" ] || [ -L "$tree/db" ] \
      || [ ! -d "$tree/generated" ] || [ -L "$tree/generated" ] \
      || [ ! -d "$tree/secrets" ] || [ -L "$tree/secrets" ]; then
    echo "Refusing archive: db, generated and secrets must be real directories." >&2
    return 1
  fi

  special="$(find "$tree" -xdev ! -type f ! -type d ! -type l -print -quit 2>/dev/null)"
  if [ -n "$special" ]; then
    echo "Refusing archive: unsupported member type: ${special#"$tree"/}" >&2
    return 1
  fi

  while IFS= read -r -d '' link; do
    case "$link" in
      "$tree/generated/"*) allowed_root="$tree/generated" ;;
      "$tree/secrets/"*) allowed_root="$tree/secrets" ;;
      *)
        echo "Refusing archive: unsafe link: ${link#"$tree"/}" >&2
        return 1 ;;
    esac
    resolved="$(realpath -m -- "$link" 2>/dev/null || true)"
    case "$resolved" in
      "$allowed_root"|"$allowed_root/"*) ;;
      *)
        echo "Refusing archive: unsafe link target: ${link#"$tree"/}" >&2
        return 1 ;;
    esac
  done < <(find "$tree" -xdev -type l -print0 2>/dev/null)
}

# Leave omitted diagnostic directories in place. Stopping the game servers
# during import can write new logs after the safety copy was taken.
clear_system_restore_generated() {
  local generated="$1"
  shift
  if [ "$#" -eq 0 ] || [ ! -d "$generated/logs" ] || [ -L "$generated/logs" ]; then
    find "$generated" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
    return
  fi
  local diagnostic_path
  local -a exclusions=()
  for diagnostic_path in "$@"; do
    exclusions+=(! \( -path "$generated/$diagnostic_path" -type d \))
  done
  find "$generated" -mindepth 1 -maxdepth 1 ! -name logs -exec rm -rf -- {} + &&
    find "$generated/logs" -mindepth 1 -maxdepth 1 "${exclusions[@]}" -exec rm -rf -- {} +
}

# Restores an encrypted system backup produced by backup_system(): the database
# dump plus .env, runtime/generated/ and runtime/secrets/.
#
# Lives here rather than in the console because it has to work on a host whose
# console is not configured yet, and because the gpg/passphrase/cleanup
# discipline this needs is the same discipline backup_system() already has.
#
# Deliberately does NOT restart anything. Restoring .env can change the database
# credentials and the admin console password, so the caller decides when the
# stack comes back -- see the closing message.
restore_system() {
  local archive="${1:-}"
  local stage_dir=""
  local plain_tgz=""
  local gnupg_home=""
  local passphrase
  local dry_run=0
  local battlegroup_args=()
  local audit_log_requested=""
  local safety_dir=""
  local arg

  shift || true
  while [ "$#" -gt 0 ]; do
    arg="$1"
    case "$arg" in
      --dry-run) dry_run=1; shift ;;
      --adopt-backup-battlegroup|--keep-current-battlegroup)
        battlegroup_args+=("$arg"); shift ;;
      --adopt-backup-audit-log) audit_log_requested="adopt-backup"; shift ;;
      --keep-current-audit-log) audit_log_requested="keep-current"; shift ;;
      *) echo "Unknown restore-system option: $arg" >&2; exit 2 ;;
    esac
  done

  # The staging tree holds the plaintext .env and every secret, so it must not
  # survive a failure OR an external kill -- same reasoning as backup_system().
  restore_system_cleanup() {
    [ -z "$stage_dir" ] || rm -rf -- "$stage_dir"
    [ -z "$plain_tgz" ] || rm -f -- "$plain_tgz"
    [ -z "$gnupg_home" ] || rm -rf -- "$gnupg_home"
    trap - INT TERM HUP
  }
  trap 'restore_system_cleanup; exit 143' INT TERM HUP

  if [ -z "$archive" ]; then
    echo "Usage: dune db restore-system <archive.tar.gz.enc> [--dry-run] [--adopt-backup-battlegroup|--keep-current-battlegroup] [--adopt-backup-audit-log|--keep-current-audit-log]" >&2
    restore_system_cleanup
    exit 2
  fi
  case "$archive" in
    */*) ;;
    *) archive="$SYSTEM_BACKUP_DIR_DEFAULT/$archive" ;;
  esac
  if [ ! -f "$archive" ]; then
    echo "System backup not found: $archive" >&2
    restore_system_cleanup
    return 1
  fi
  if ! system_backup_encryption_available; then
    echo "This gpg cannot decrypt authenticated (AEAD/OCB) archives." >&2
    echo "  found:    $(gpg --version 2>/dev/null | head -1)" >&2
    echo "  required: GnuPG 2.3 or newer" >&2
    restore_system_cleanup
    return 1
  fi

  passphrase="$(resolve_system_backup_passphrase restore)" || { restore_system_cleanup; return 1; }

  if ! stage_dir="$(mktemp -d)"; then
    echo "Could not create a staging directory for the restore." >&2
    restore_system_cleanup
    return 1
  fi
  chmod 700 "$stage_dir"

  # The console records a digest when it previews an archive and refuses an
  # apply that does not match it. That check runs in the API process, seconds
  # before this script opens the file -- and an upload can rename a different
  # archive onto this name in between, so the digest the console approved need
  # not describe the bytes about to replace the host.
  #
  # Closing it here rather than there: the archive is copied into this restore's
  # own private staging directory, and the digest is taken from THAT copy, which
  # is also what gets decrypted below. Nothing outside this process can reach it
  # between the check and the use, so there is no window left to win.
  #
  # Unset for a CLI restore, which is a local operator acting directly and has
  # its own typed confirmation.
  if [ -n "${DUNE_SYSTEM_RESTORE_EXPECTED_SHA256:-}" ]; then
    local pinned_archive="$stage_dir/archive.tar.gz.enc" actual_sha=""
    if ! cp -- "$archive" "$pinned_archive"; then
      echo "Could not stage the archive for verification." >&2
      restore_system_cleanup
      return 1
    fi
    chmod 600 "$pinned_archive"
    actual_sha="$(sha256sum "$pinned_archive" 2>/dev/null | awk '{print $1}')"
    if [ -z "$actual_sha" ]; then
      echo "Could not compute the archive's checksum; refusing to restore." >&2
      restore_system_cleanup
      return 1
    fi
    if [ "$actual_sha" != "$DUNE_SYSTEM_RESTORE_EXPECTED_SHA256" ]; then
      echo "This archive changed after it was previewed; refusing to restore." >&2
      echo "  expected: $DUNE_SYSTEM_RESTORE_EXPECTED_SHA256" >&2
      echo "  found:    $actual_sha" >&2
      restore_system_cleanup
      return 1
    fi
    # Everything below reads the pinned copy, not the shared path.
    archive="$pinned_archive"
  fi

  if ! plain_tgz="$(mktemp)"; then
    echo "Could not create a temporary file for the restore." >&2
    restore_system_cleanup
    return 1
  fi
  chmod 600 "$plain_tgz"
  if ! gnupg_home="$(mktemp -d)"; then
    echo "Could not create a private GNUPGHOME." >&2
    restore_system_cleanup
    return 1
  fi
  chmod 700 "$gnupg_home"

  echo "Decrypting system backup..."
  local passphrase_fd
  if ! exec {passphrase_fd}<<< "$passphrase"; then
    echo "Could not stage the passphrase for decryption." >&2
    restore_system_cleanup
    return 1
  fi
  # Decrypt to a FILE and let gpg's exit status gate the extract. Piping gpg
  # into tar would write out almost the whole archive before the AEAD tag is
  # verified at the end of the stream, and tar exiting 0 would hide the failure.
  if ! GNUPGHOME="$gnupg_home" gpg --batch --yes --pinentry-mode loopback \
      --passphrase-fd "$passphrase_fd" -d "$archive" > "$plain_tgz" 2>/dev/null; then
    exec {passphrase_fd}<&- || true
    echo "The archive could not be decrypted: wrong passphrase, or it is corrupted or tampered with." >&2
    restore_system_cleanup
    return 1
  fi
  exec {passphrase_fd}<&-
  rm -rf -- "$gnupg_home"
  gnupg_home=""

  # Validate the listing BEFORE extracting: only the members backup_system()
  # writes, no absolute paths, no traversal, and never an audit log.
  local entry
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    # An audit log member is not refused: see [[system-backup-audit-log-choice]] --
    # backup_system() includes it deliberately, and restore_system() resolves
    # what to do with it below, once its own copy exists on disk (host_has_*) to
    # compare against. Still subject to the /* and *..* traversal guard below.
    case "$entry" in
      /*|*..*)
        echo "Refusing archive: unsafe member: $entry" >&2
        restore_system_cleanup
        return 1 ;;
    esac
    case "$entry" in
      ./|./env|./db/*|./generated/*|./secrets/*) ;;
      *)
        echo "Refusing archive: unexpected member: $entry" >&2
        restore_system_cleanup
        return 1 ;;
    esac
  done < <(tar -tzf "$plain_tgz")

  mkdir -p "$stage_dir/tree"
  if ! tar -xzf "$plain_tgz" -C "$stage_dir/tree" --no-same-owner; then
    echo "The decrypted archive could not be extracted." >&2
    restore_system_cleanup
    return 1
  fi
  rm -f -- "$plain_tgz"
  plain_tgz=""

  if ! validate_system_restore_tree "$stage_dir/tree"; then
    restore_system_cleanup
    return 1
  fi

  local dump
  dump="$(find "$stage_dir/tree/db" -maxdepth 1 -type f -name '*.backup' 2>/dev/null | head -1)"
  if [ -z "$dump" ]; then
    echo "Refusing archive: it contains no database dump." >&2
    restore_system_cleanup
    return 1
  fi

  # Checked here rather than at the point of use: the database is restored
  # first, so discovering a missing .env when it is copied would leave this
  # host with the archive's database and its own configuration.
  if [ ! -f "$stage_dir/tree/env" ]; then
    echo "Refusing archive: it contains no .env." >&2
    echo "backup-system stages .env only when the source host had one, so this archive" >&2
    echo "was built before that host was configured. It cannot set this one up." >&2
    restore_system_cleanup
    return 1
  fi

  local generated_count secrets_count
  generated_count="$(find "$stage_dir/tree/generated" -type f 2>/dev/null | wc -l | tr -d '[:space:]')"
  secrets_count="$(find "$stage_dir/tree/secrets" -type f 2>/dev/null | wc -l | tr -d '[:space:]')"

  # Checked here, before anything is touched, so a dry run can report the
  # conflict too -- unlike Battlegroup identity, which import_db only resolves
  # mid-apply and a dry run never reaches.
  local archive_has_audit_log=0 host_has_audit_log=0
  [ -f "$stage_dir/tree/generated/web-admin-audit.jsonl" ] && archive_has_audit_log=1
  [ -f runtime/generated/web-admin-audit.jsonl ] && host_has_audit_log=1

  local diagnostic_path
  local host_generated="runtime/generated"
  local archived_generated="$stage_dir/tree/generated"
  local -a keep_diagnostics=()
  if [ ! -L "$archived_generated/logs" ] \
      && { [ ! -e "$archived_generated/logs" ] || [ -d "$archived_generated/logs" ]; }; then
    for diagnostic_path in "${SYSTEM_BACKUP_DIAGNOSTIC_PATHS[@]}"; do
      if [ ! -e "$archived_generated/$diagnostic_path" ] && [ ! -L "$archived_generated/$diagnostic_path" ]; then
        keep_diagnostics+=("$diagnostic_path")
      fi
    done
  fi

  echo
  echo "This archive will replace:"
  echo "  .env"
  echo "  runtime/generated/   ($generated_count files)"
  echo "  runtime/secrets/     ($secrets_count files)"
  echo "  the dune database    ($(basename "$dump"))"
  for diagnostic_path in "${keep_diagnostics[@]}"; do
    if [ ! -L "$host_generated/logs" ] && [ -d "$host_generated/$diagnostic_path" ] \
        && [ ! -L "$host_generated/$diagnostic_path" ]; then
      printf 'Keeping local diagnostic logs in %s/%s/\n' "$host_generated" "$diagnostic_path"
    fi
  done
  if [ "$archive_has_audit_log" = "1" ] && [ "$host_has_audit_log" = "1" ]; then
    echo
    echo "This archive and this host each have their own admin audit history."
    echo "Choose --adopt-backup-audit-log or --keep-current-audit-log when applying."
  fi

  if [ "$dry_run" = "1" ]; then
    echo
    echo "Dry run: nothing was changed."
    restore_system_cleanup
    return 0
  fi

  if [ "${DUNE_DB_ASSUME_YES:-0}" != "1" ]; then
    local answer
    echo
    echo "This overwrites this host's configuration and credentials, and replaces the database."
    read -r -p "Type RESTORE to confirm: " answer
    if [ "$answer" != "RESTORE" ]; then
      echo "Restore cancelled."
      restore_system_cleanup
      return 1
    fi
  fi

  # Resolved here, before the database is touched, so a cancel bails the whole
  # restore rather than leaving the database replaced but the audit log not yet
  # decided -- a stricter placement than Battlegroup identity gets, which only
  # resolves once already inside import_db.
  if ! choose_system_restore_audit_log_action "$archive_has_audit_log" "$host_has_audit_log" "$audit_log_requested"; then
    restore_system_cleanup
    return 1
  fi

  # Before the safety copy, not inside import_db. import_db checks too, and
  # that check is what actually gates the restore, but reaching it means a
  # safety copy has already been written for a restore that cannot proceed --
  # which is exactly what a stopped battlegroup produced: "dune-postgres is not
  # running" arriving after runtime/backups/restore-* existed. A dry run never
  # gets here, so previewing an archive still needs no database at all.
  if ! ensure_postgres_running; then
    restore_system_cleanup
    return 1
  fi

  safety_dir="runtime/backups/restore-$(date +%Y%m%d-%H%M%S)"
  if ! mkdir -p "$safety_dir"; then
    echo "Could not create a safety copy directory; refusing to restore." >&2
    restore_system_cleanup
    return 1
  fi
  chmod 700 "$safety_dir"
  [ -f .env ] && cp -a .env "$safety_dir/env"
  [ -d runtime/generated ] && cp -a runtime/generated "$safety_dir/generated"
  [ -d runtime/secrets ] && cp -a runtime/secrets "$safety_dir/secrets"
  echo "Copied what is about to be replaced to: $safety_dir"

  # Database first. import_db reaches Postgres through docker exec, not through
  # .env, so the order is not about credentials: it is so a failed database
  # restore leaves the configuration untouched rather than half a host swapped.
  #
  # import_db runs in its own subshell and NOT as an `if` condition. Bash turns
  # errexit off inside anything evaluated as a condition, so a failing
  # pg_restore would let import_db run to its end and return 0 -- and this
  # function would then replace .env and every secret on top of a broken
  # database. The subshell also contains import_db's own `exit` calls, which
  # would otherwise end the whole script before cleanup and strand the
  # plaintext staging tree. DUNE_DB_SKIP_RESTART keeps import_db from starting
  # the stack on the configuration that is about to be replaced.
  # A host that has never run the game has no runtime/generated/battlegroup.env,
  # so current_battlegroup_id() is empty and choose_import_battlegroup_action
  # refuses outright -- before it looks at --adopt-backup-battlegroup, so that
  # flag cannot answer it. The identity it wants to verify against is the one
  # this archive is delivering, which is a genuine chicken-and-egg on the exact
  # host system backups exist for.
  #
  # Installing the archive's identity file first resolves it honestly: the
  # backup then matches the host, import_db reports "already matches" and asks
  # nothing. This only ever runs when the host has no identity of its own --
  # never overwriting one, so a real mismatch still goes through the adopt/keep
  # choice. It is a file this restore is about to write anyway; if the database
  # restore fails below, it is removed again so the host is left as it was.
  local seeded_identity=0
  if [ ! -f runtime/generated/battlegroup.env ] && [ -f "$stage_dir/tree/generated/battlegroup.env" ]; then
    mkdir -p runtime/generated
    if cp -a -- "$stage_dir/tree/generated/battlegroup.env" runtime/generated/battlegroup.env; then
      seeded_identity=1
      echo "This host had no Battlegroup identity; adopting the archive's for the restore."
    fi
  fi

  echo "Restoring database..."
  local import_status=0
  set +e
  ( set -e; DUNE_DB_SKIP_RESTART=1 import_db "$dump" "${battlegroup_args[@]}" )
  import_status=$?
  set -e
  if [ "$import_status" -ne 0 ] && [ "$seeded_identity" = "1" ]; then
    # Put the host back to having no identity, so a failed restore leaves
    # nothing behind that a later run would read as pre-existing.
    rm -f runtime/generated/battlegroup.env
  fi
  if [ "$import_status" -ne 0 ]; then
    echo "Database restore failed (exit $import_status). Configuration and secrets were NOT changed." >&2
    echo "The previous state is still in: $safety_dir" >&2
    restore_system_cleanup
    return 1
  fi

  echo "Restoring configuration and secrets..."
  if ! cp -a -- "$stage_dir/tree/env" .env; then
    echo "Could not restore .env. Previous state is in: $safety_dir" >&2
    restore_system_cleanup
    return 1
  fi
  restore_host_shaped_env_values "$safety_dir/env"
  mkdir -p runtime/generated runtime/secrets

  # The rollback point is host-shaped, like image-tags.env below: it names the
  # Battlegroup id THIS host had before the restore, which import_db wrote a
  # few steps ago. The wholesale extract that follows lands the archive's copy
  # over it, leaving a file that describes the SOURCE host's history --
  # and readPreviousDirectoryInstallationKey's `adoptedKey === currentKey`
  # guard passes with it, so public-directory state migrates from an
  # installation this host never was. Carried across the extract, or removed
  # when this host has no rollback point of its own.
  local restore_point_saved=""
  if [ -f "$BATTLEGROUP_RESTORE_FILE" ]; then
    restore_point_saved="$stage_dir/battlegroup-restore-point.env"
    cp -a -- "$BATTLEGROUP_RESTORE_FILE" "$restore_point_saved"
  fi

  # Same for the scheduled-backup state: it describes THIS host's systemd
  # timer. The archive's copy can say "disabled" over a live timer (every run
  # then silently does nothing) or "enabled" with no timer installed.
  local schedule_state_dir="$stage_dir/host-schedule-state"
  local schedule_file
  mkdir -p "$schedule_state_dir"
  for schedule_file in "$SYSTEM_AUTO_STATE_FILE" "$SYSTEM_AUTO_LAST_RUN_FILE"; do
    [ ! -f "$schedule_file" ] || cp -a -- "$schedule_file" "$schedule_state_dir/"
  done

  # This is a replacement, not an overlay. Leaving a file that the backup does
  # not contain can retain an old API key, session secret, IAM policy or other
  # machine state while the UI reports that the archive was restored. The
  # complete previous trees are already in safety_dir if the operator needs
  # them. Local diagnostics omitted by the archive stay in place. Host-shaped
  # generated files are restored explicitly below.
  if ! clear_system_restore_generated "$host_generated" "${keep_diagnostics[@]}" \
      || ! find runtime/secrets -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +; then
    echo "Could not clear the existing generated state and secrets. Previous state is in: $safety_dir" >&2
    restore_system_cleanup
    return 1
  fi

  if ! tar -C "$stage_dir/tree/generated" -cf - . | tar -C runtime/generated -xf -; then
    echo "Could not restore runtime/generated/. Previous state is in: $safety_dir" >&2
    restore_system_cleanup
    return 1
  fi

  if [ -n "$restore_point_saved" ]; then
    cp -a -- "$restore_point_saved" "$BATTLEGROUP_RESTORE_FILE"
  else
    # This host had none, so the archive's is the source host's and describes a
    # rollback that cannot be performed here.
    rm -f -- "$BATTLEGROUP_RESTORE_FILE"
  fi

  for schedule_file in "$SYSTEM_AUTO_STATE_FILE" "$SYSTEM_AUTO_LAST_RUN_FILE"; do
    if [ -f "$schedule_state_dir/$(basename "$schedule_file")" ]; then
      cp -a -- "$schedule_state_dir/$(basename "$schedule_file")" "$schedule_file"
    else
      rm -f -- "$schedule_file"
    fi
  done

  # SERVER_IP and SERVER_IP_MODE are preserved in .env by
  # restore_host_shaped_env_values, and then quietly overruled: the archive's
  # generated/battlegroup.env carries them too, and every consumer sources
  # .env first and battlegroup.env second, so the archive's address wins. The
  # preservation only appeared to work because ensure-public-ip.sh rewrites the
  # file on the next start -- and it returns early unless SERVER_IP_MODE is
  # "public", so a local-mode host advertised the old machine's address while
  # .env showed the right one.
  #
  # Same rule as .env: this host's value if it has one, otherwise remove the
  # archive's so the .env value is the only answer.
  local address_key address_value address_style address_mode
  if [ -f runtime/generated/battlegroup.env ]; then
    # Preserved rather than assumed: cp -a has just put the archive's file in
    # place with its own mode, and a literal 644 here could widen it.
    address_mode="$(stat -c '%a' runtime/generated/battlegroup.env 2>/dev/null || echo 644)"
    for address_key in SERVER_IP SERVER_IP_MODE; do
      address_value="$(config_value "$safety_dir/generated/battlegroup.env" "$address_key" 2>/dev/null || true)"
      if [ -n "$address_value" ]; then
        address_style="$(config_value_style "$safety_dir/generated/battlegroup.env" "$address_key" || echo plain)"
        set_env_file_value runtime/generated/battlegroup.env "$address_key" "$address_value" "$address_mode" "$address_style"
      elif [ -n "$(config_value runtime/generated/battlegroup.env "$address_key" || true)" ]; then
        unset_env_file_value runtime/generated/battlegroup.env "$address_key"
      fi
    done
  fi

  # image-tags.env is the one file in generated/ that describes THIS host's
  # loaded images rather than the server. The archive's copy can name tags that
  # were never downloaded here, and resolve_postgres_image_tag prefers that file
  # over scanning what is actually present -- so start-postgres.sh would then
  # ask docker for an image that does not exist. Re-derive it from local images.
  if [ -x runtime/scripts/detect-image-tags.sh ] || [ -f runtime/scripts/detect-image-tags.sh ]; then
    if bash runtime/scripts/detect-image-tags.sh >/dev/null 2>&1; then
      echo "Re-detected image tags from the images installed on this host."
    else
      echo "WARN Could not re-detect image tags; runtime/generated/image-tags.env still names the archive's." >&2
    fi
  fi
  # --keep-current-battlegroup asked import_db to keep THIS host's identity.
  # The archive's generated/battlegroup.env names the backup's and has just
  # overwritten ours, so the identity file would disagree with what was asked
  # for. Put the current one back.
  #
  # The database half is a no-op on a real dump: adapt_imported_battlegroup
  # rewrites occurrences of the old id across schema dune, and a real dune dump
  # contains none -- the identity lives in this file, not in a table.
  local keep_current=0
  for arg in "${battlegroup_args[@]}"; do
    [ "$arg" = "--keep-current-battlegroup" ] && keep_current=1
  done
  if [ "$keep_current" = "1" ] && [ -f "$safety_dir/generated/battlegroup.env" ]; then
    cp -a -- "$safety_dir/generated/battlegroup.env" runtime/generated/battlegroup.env
    echo "Kept this host's Battlegroup identity in runtime/generated/battlegroup.env."
  fi
  # Same reasoning, for the audit log: the wholesale generated/ extract just
  # landed the archive's copy (the "adopt" outcome), so "keep current" means
  # actively putting this host's own back from the safety copy taken above.
  if { [ "$RESTORE_SYSTEM_AUDIT_LOG_ACTION" = "keep-current" ] \
      || { [ "$archive_has_audit_log" != "1" ] && [ "$host_has_audit_log" = "1" ]; }; } \
      && [ -f "$safety_dir/generated/web-admin-audit.jsonl" ]; then
    cp -a -- "$safety_dir/generated/web-admin-audit.jsonl" runtime/generated/web-admin-audit.jsonl
    echo "Kept this host's own admin audit history in runtime/generated/web-admin-audit.jsonl."
  fi
  if ! tar -C "$stage_dir/tree/secrets" -cf - . | tar -C runtime/secrets -xf -; then
    echo "Could not restore runtime/secrets/. Previous state is in: $safety_dir" >&2
    restore_system_cleanup
    return 1
  fi
  chmod 700 runtime/secrets 2>/dev/null || true
  find runtime/secrets -type f -exec chmod 600 {} + 2>/dev/null || true

  restore_system_cleanup
  prune_restore_safety_copies
  write_buyback_restore_state ready

  echo
  echo "System backup restored."
  echo "  replaced state saved in: $safety_dir"
  echo
  echo "Dune services are stopped. Start them to bring the restored configuration up:"
  echo "  dune start"
  echo
  echo "Note: .env may now carry a different admin console password and different"
  echo "database credentials than the ones this session has been using."
}

list_system_backups() {
  local out_dir="${1:-$SYSTEM_BACKUP_DIR_DEFAULT}"

  echo "=== System backups (encrypted) ==="
  if [ -d "$out_dir" ]; then
    find "$out_dir" -maxdepth 1 -type f -name '*.tar.gz.enc' -printf '%TY-%Tm-%Td %TH:%TM:%TS  %p\n' 2>/dev/null | sed -E 's/([0-9]{2}:[0-9]{2}:[0-9]{2})\.[0-9]+/\1/' | sort || true
  else
    echo "No system backup directory found: $out_dir"
  fi
}

# Mirrors valid_backup_basename for encrypted system archives. Anchored, and
# deliberately rejects the *.partial.* staging names a run in flight uses.
valid_system_backup_basename() {
  # Bash's own =~ rather than grep -Eq: grep is line-oriented, so a multi-line
  # argument matched if ANY of its lines did. =~ anchors the whole string.
  [[ "${1:-}" =~ ^dune-system-[0-9]{8}-[0-9]{6}-[0-9]+-[0-9]+\.tar\.gz\.enc$ ]]
}

iter_valid_system_backup_names() {
  local out_dir="${1:-$SYSTEM_BACKUP_DIR_DEFAULT}"
  [ -d "$out_dir" ] || return 0
  local path name
  # NUL-delimited: a filename containing a newline would otherwise split into
  # two candidates, one of which could pass validation and be deleted.
  while IFS= read -r -d '' path; do
    name="$(basename "$path")"
    valid_system_backup_basename "$name" || continue
    printf '%s
' "$name"
  done < <(find "$out_dir" -maxdepth 1 -type f -name '*.tar.gz.enc' -print0 2>/dev/null)
}

# The ONLY place system-backup files are removed, so the set of files that
# belong to one archive is defined once. An archive is the .tar.gz.enc plus its
# .yaml sidecar; leaving the sidecar behind would strand metadata describing an
# archive that no longer exists.
delete_system_backup_files_for_name() {
  local name="$1"
  local out_dir="${2:-$SYSTEM_BACKUP_DIR_DEFAULT}"
  valid_system_backup_basename "$name" || { echo "Not a valid system backup name: $name" >&2; return 1; }
  local file="$out_dir/$name"
  command rm -f -- "$file"
  [ -f "$file.yaml" ] && command rm -f -- "$file.yaml"
  # Check the postcondition rather than rm's exit status: a read-only mount or
  # an immutable attribute leaves the file in place, and reporting a delete
  # that did not happen is worse than reporting the failure.
  if [ -e "$file" ] || [ -e "$file.yaml" ]; then
    echo "System backup could not be removed: $file" >&2
    return 1
  fi
  return 0
}

# Keeps the newest $keep archives and removes the rest. Never called unless
# DUNE_SYSTEM_BACKUP_KEEP is set to a positive integer -- an archive is the only
# copy of the credentials inside it, so silent pruning is opt-in, not default.
# Keeps the newest $keep restore-<timestamp>/ safety copies under
# runtime/backups/ and removes the rest. Each one is a plaintext .env plus
# every secret, made right before a restore overwrote them, so letting them
# accumulate forever is a slow credential leak with no offsetting benefit
# once the restore it backs up is confirmed good.
prune_restore_safety_copies() {
  local base_dir="${1:-runtime/backups}"
  local keep="${2:-$RESTORE_SAFETY_KEEP_DEFAULT}"
  local removed=0
  local index=0
  local dir

  validate_positive_integer "$keep" || return 0
  [ -d "$base_dir" ] || return 0

  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    index=$((index + 1))
    [ "$index" -gt "$keep" ] || continue
    rm -rf -- "$dir" && removed=$((removed + 1))
  done < <(find "$base_dir" -maxdepth 1 -type d -name 'restore-*' 2>/dev/null | sort -r)

  [ "$removed" -eq 0 ] || echo "Removed $removed old restore safety cop$([ "$removed" -eq 1 ] && echo y || echo ies), keeping the newest $keep."
}

prune_system_backups() {
  local out_dir="${1:-$SYSTEM_BACKUP_DIR_DEFAULT}"
  local keep="${2:-$SYSTEM_BACKUP_KEEP_DEFAULT}"
  local removed=0
  local index=0
  local name

  validate_positive_integer "$keep" || return 0
  [ -d "$out_dir" ] || return 0

  while IFS= read -r name; do
    [ -n "$name" ] || continue
    index=$((index + 1))
    [ "$index" -gt "$keep" ] || continue
    if delete_system_backup_files_for_name "$name" "$out_dir" >/dev/null 2>&1; then
      removed=$((removed + 1))
    fi
  done < <(iter_valid_system_backup_names "$out_dir" | sort -r)

  [ "$removed" -eq 0 ] || echo "Pruned $removed old system backup(s), keeping the newest $keep."
}

delete_all_system_backups() {
  local out_dir="${1:-$SYSTEM_BACKUP_DIR_DEFAULT}"
  local names count answer
  local deleted=0

  if [ ! -d "$out_dir" ]; then
    echo "No system backup directory found: $out_dir"
    return 0
  fi

  names="$(iter_valid_system_backup_names "$out_dir" | sort || true)"
  count="$(printf '%s
' "$names" | sed '/^$/d' | wc -l | tr -d '[:space:]')"

  if [ "${count:-0}" -eq 0 ]; then
    echo "No system backups found in: $out_dir"
    return 0
  fi

  echo "System backup directory: $out_dir"
  echo "System backups found: $count"
  echo "These archives are the only copy of the credentials they contain."
  if [ "${DUNE_DB_ASSUME_YES:-0}" != "1" ]; then
    read -r -p "Delete ALL system backups? Type DELETE to confirm: " answer
    if [ "$answer" != "DELETE" ]; then
      echo "Delete cancelled."
      exit 1
    fi
  fi

  local failed=0
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    if delete_system_backup_files_for_name "$name" "$out_dir"; then
      deleted=$((deleted + 1))
    else
      failed=$((failed + 1))
    fi
  done <<< "$names"

  echo "Deleted $deleted system backups."
  if [ "$failed" -gt 0 ]; then
    echo "$failed system backup(s) could not be removed." >&2
    return 1
  fi
}

delete_system_backup() {
  local target="${1:-}"
  local out_dir="$SYSTEM_BACKUP_DIR_DEFAULT"
  local name answer
  local -a names=()

  if [ "$target" = "--all" ]; then
    delete_all_system_backups "$out_dir"
    return
  fi

  [ "$#" -gt 0 ] || { echo "Missing system backup name." >&2; exit 2; }
  for target in "$@"; do
    name="$(basename "$target")"
    valid_system_backup_basename "$name" || { echo "Not a valid system backup file: $target" >&2; exit 1; }
    [ -f "$out_dir/$name" ] || { echo "System backup does not exist: $out_dir/$name" >&2; exit 1; }
    if [[ " ${names[*]} " != *" $name "* ]]; then names+=("$name"); fi
  done

  if [ "${DUNE_DB_ASSUME_YES:-0}" != "1" ]; then
    read -r -p "Delete ${#names[@]} selected system backup(s)? [y/N]: " answer
    case "$answer" in
      y|Y|yes|YES) ;;
      *) echo "Delete cancelled."; exit 1 ;;
    esac
  fi

  local removed=0
  for name in "${names[@]}"; do
    if delete_system_backup_files_for_name "$name" "$out_dir"; then
      removed=$((removed + 1))
      echo "Deleted system backup: $name"
    fi
  done
  echo "Deleted $removed selected system backup(s)."
  if [ "$removed" -ne "${#names[@]}" ]; then
    echo "$(( ${#names[@]} - removed )) system backup(s) could not be removed." >&2
    return 1
  fi
}

list_backups() {
  local out_dir="${1:-$BACKUP_DIR_DEFAULT}"

  echo "=== Database backups ==="
  if [ -d "$out_dir" ]; then
    while IFS= read -r name; do
      [ -n "$name" ] || continue
      find "$out_dir/$name" -maxdepth 0 -type f -printf '%TY-%Tm-%Td %TH:%TM:%TS  %p\n' 2>/dev/null | sed -E 's/([0-9]{2}:[0-9]{2}:[0-9]{2})\.[0-9]+/\1/' || true
    done < <(iter_valid_backup_names "$out_dir" | sort)
  else
    echo "No backup directory found: $out_dir"
  fi
}

delete_backup() {
  local target="${1:-}"
  local name
  local file
  local answer
  local -a names=()

  if [ "$target" = "--all" ]; then
    delete_all_backups
    return
  fi

  [ "$#" -gt 0 ] || { echo "Missing backup name." >&2; exit 2; }
  for target in "$@"; do
    name="$(resolve_backup_name "$target" "$BACKUP_DIR_DEFAULT")" || exit 1
    file="$(backup_path_for_name "$name" "$BACKUP_DIR_DEFAULT")"
    [ -f "$file" ] || { echo "Backup file does not exist: $file"; exit 1; }
    if [[ " ${names[*]} " != *" $name "* ]]; then names+=("$name"); fi
  done

  if [ "${DUNE_DB_ASSUME_YES:-0}" != "1" ]; then
    read -r -p "Delete ${#names[@]} selected backup(s)? [y/N]: " answer
    case "$answer" in
      y|Y|yes|YES) ;;
      *) echo "Delete cancelled."; exit 1 ;;
    esac
  fi

  for name in "${names[@]}"; do
    delete_backup_files_for_name "$name" "$BACKUP_DIR_DEFAULT"
    echo "Deleted backup: $name"
  done
  echo "Deleted ${#names[@]} selected database backup(s)."
}

delete_all_backups() {
  local backup_dir="$BACKUP_DIR_DEFAULT"
  local names
  local count
  local deleted=0

  if [ ! -d "$backup_dir" ]; then
    echo "No backup directory found: $backup_dir"
    return 0
  fi

  names="$(iter_valid_backup_names "$backup_dir" | sort || true)"
  count="$(printf '%s\n' "$names" | sed '/^$/d' | wc -l | tr -d '[:space:]')"

  if [ "${count:-0}" -eq 0 ]; then
    echo "No database backups found in: $backup_dir"
    return 0
  fi

  echo "Backup directory: $backup_dir"
  echo "Database backups found: $count"
  if [ "${DUNE_DB_ASSUME_YES:-0}" != "1" ]; then
    read -r -p "Delete ALL database backups? Type DELETE to confirm: " answer
    if [ "$answer" != "DELETE" ]; then
      echo "Delete cancelled."
      exit 1
    fi
  fi

  while IFS= read -r name; do
    [ -n "$name" ] || continue
    delete_backup_files_for_name "$name" "$backup_dir"
    deleted=$((deleted + 1))
  done <<< "$names"

  echo "Deleted $deleted database backups."
}

# How many Market Bot backups survive a prune. Market Bot backups are matched
# by the sidecar's backup_origin (market-bot-seed / market-bot-buyback /
# market-bot-unseed), not the filename, so unlabeled backups written by older
# releases are cleaned up too.
MARKET_BOT_BACKUP_KEEP="${DUNE_MARKET_BOT_BACKUP_KEEP:-5}"
VEHICLE_DELETE_BACKUP_KEEP="${DUNE_VEHICLE_DELETE_BACKUP_KEEP:-10}"
BASE_DELETE_BACKUP_KEEP="${DUNE_BASE_DELETE_BACKUP_KEEP:-10}"
INSTANT_BUYBACK_BACKUP_KEEP="${DUNE_INSTANT_BUYBACK_BACKUP_KEEP:-5}"

backup_origin_value() {
  local backup_file="$1"
  local origin=""

  origin="$(backup_metadata_value "$backup_file" backup_origin || true)"
  [ -n "$origin" ] || origin="$(backup_metadata_value "$backup_file" origin || true)"
  printf '%s' "$origin"
}

backup_is_market_bot() {
  case "$(backup_origin_value "$1" | tr '[:upper:]' '[:lower:]')" in
    market-bot-*) return 0 ;;
    *) return 1 ;;
  esac
}

backup_is_instant_buyback() {
  [ "$(backup_origin_value "$1" | tr '[:upper:]' '[:lower:]')" = "instant-buyback" ]
}

backup_is_vehicle_delete() {
  case "$(backup_origin_value "$1" | tr '[:upper:]' '[:lower:]' | tr '_' '-')" in
    vehicle-delete) return 0 ;;
    *) return 1 ;;
  esac
}

backup_is_base_delete() {
  case "$(backup_origin_value "$1" | tr '[:upper:]' '[:lower:]' | tr '_' '-')" in
    base-delete) return 0 ;;
    *) return 1 ;;
  esac
}

prune_vehicle_delete_backups() {
  local backup_dir="${1:-$BACKUP_DIR_DEFAULT}"
  local keep="${2:-$VEHICLE_DELETE_BACKUP_KEEP}"
  local removed=0
  local index=0
  local name

  validate_positive_integer "$keep" || return 0
  [ -d "$backup_dir" ] || return 0

  while IFS= read -r name; do
    [ -n "$name" ] || continue
    index=$((index + 1))
    [ "$index" -gt "$keep" ] || continue
    if delete_backup_files_for_name "$name" "$backup_dir" >/dev/null; then
      removed=$((removed + 1))
    fi
  done < <(
    iter_valid_backup_names "$backup_dir" \
      | while IFS= read -r candidate; do
          [ -n "$candidate" ] || continue
          backup_is_vehicle_delete "$(backup_path_for_name "$candidate" "$backup_dir")" || continue
          printf '%s\t%s\n' "$(backup_timestamp_from_name "$candidate")" "$candidate"
        done \
      | sort -r \
      | cut -f2-
  )

  if [ "$removed" -gt 0 ]; then
    echo "Pruned $removed Vehicle Delete backup(s); the newest $keep are kept."
  fi
}

# The base-delete twin. A queued base delete takes one of these before every
# apply attempt, and a base that cannot be deleted (picked up into a backup,
# say) retries until the 7-day age limit -- so without a count cap this origin
# alone can mint hundreds of full-database dumps for a single queued request.
prune_base_delete_backups() {
  local backup_dir="${1:-$BACKUP_DIR_DEFAULT}"
  local keep="${2:-$BASE_DELETE_BACKUP_KEEP}"
  local removed=0
  local index=0
  local name

  validate_positive_integer "$keep" || return 0
  [ -d "$backup_dir" ] || return 0

  while IFS= read -r name; do
    [ -n "$name" ] || continue
    index=$((index + 1))
    [ "$index" -gt "$keep" ] || continue
    if delete_backup_files_for_name "$name" "$backup_dir" >/dev/null; then
      removed=$((removed + 1))
    fi
  done < <(
    iter_valid_backup_names "$backup_dir"       | while IFS= read -r candidate; do
          [ -n "$candidate" ] || continue
          backup_is_base_delete "$(backup_path_for_name "$candidate" "$backup_dir")" || continue
          printf '%s	%s
' "$(backup_timestamp_from_name "$candidate")" "$candidate"
        done       | sort -r       | cut -f2-
  )

  if [ "$removed" -gt 0 ]; then
    echo "Pruned $removed Base Delete backup(s); the newest $keep are kept."
  fi
}

# Keep only the newest $keep Market Bot backups (by the timestamp embedded in
# the backup name, which is stable even if file mtimes were touched). Runs
# after every successful Market Bot backup; count-based rather than age-based
# because unattended seed/buyback schedules mint backups indefinitely.
prune_market_bot_backups() {
  local backup_dir="${1:-$BACKUP_DIR_DEFAULT}"
  local keep="${2:-$MARKET_BOT_BACKUP_KEEP}"
  local matches="${3:-backup_is_market_bot}"
  local label="${4:-Market Bot}"
  local removed=0
  local index=0
  local name

  validate_positive_integer "$keep" || return 0
  [ -d "$backup_dir" ] || return 0

  while IFS= read -r name; do
    [ -n "$name" ] || continue
    index=$((index + 1))
    [ "$index" -gt "$keep" ] || continue
    if delete_backup_files_for_name "$name" "$backup_dir" >/dev/null; then
      removed=$((removed + 1))
    fi
  done < <(
    iter_valid_backup_names "$backup_dir" \
      | while IFS= read -r candidate; do
          [ -n "$candidate" ] || continue
          "$matches" "$(backup_path_for_name "$candidate" "$backup_dir")" || continue
          printf '%s\t%s\n' "$(backup_timestamp_from_name "$candidate")" "$candidate"
        done \
      | sort -r \
      | cut -f2-
  )

  if [ "$removed" -gt 0 ]; then
    echo "Pruned $removed $label backup(s); the newest $keep are kept."
  fi
}

# Taken only when an admin turns Instant Buyback on. Counted apart from the
# scheduled Market Bot backups, which would otherwise push it out within hours.
prune_instant_buyback_backups() {
  prune_market_bot_backups "${1:-$BACKUP_DIR_DEFAULT}" "$INSTANT_BUYBACK_BACKUP_KEEP" backup_is_instant_buyback "Instant Buyback"
}

prune_old_db_backups() {
  local backup_dir="${1:-$BACKUP_DIR_DEFAULT}"
  local days="${2:-0}"
  local minutes
  local removed=0
  local file

  if ! validate_positive_integer "$days" || [ "$days" -le 0 ]; then
    echo "Auto backup retention is off. Old backups were not deleted."
    return 0
  fi

  if [ ! -d "$backup_dir" ]; then
    return 0
  fi

  minutes=$((days * 24 * 60))

  while IFS= read -r name; do
    [ -n "$name" ] || continue
    file="$(backup_path_for_name "$name" "$backup_dir")"
    backup_is_automatic "$file" || continue
    if find "$file" -maxdepth 0 -type f -mmin +"$minutes" -print -quit 2>/dev/null | grep -q .; then
      delete_backup_files_for_name "$name" "$backup_dir"
      removed=$((removed + 1))
    fi
  done < <(iter_valid_backup_names "$backup_dir")

  if [ "$removed" -gt 0 ]; then
    echo "Removed $removed automatic database backups older than $days days."
  else
    echo "No automatic database backups older than $days days were removed."
  fi
}

status_db() {
  require_postgres

  echo "=== Database status ==="
  docker exec dune-postgres psql -U dune -d dune -c "
select current_database() as database, current_user as user;
"
  docker exec dune-postgres psql -U dune -d dune -c "
select count(*) as world_partition_rows from world_partition;
"
}

health_db() {
  require_postgres

  echo "=== Database health ==="
  docker exec dune-postgres psql -U postgres -d dune -v ON_ERROR_STOP=1 -P pager=off -c "
with required_columns as (
  select 'dune'::text as table_schema, 'world_partition'::text as table_name, 'partition_id'::text as column_name
  union all select 'dune', 'world_partition', 'map'
  union all select 'dune', 'world_partition', 'dimension_index'
  union all select 'dune', 'world_partition', 'server_id'
  union all select 'dune', 'world_partition', 'blocked'
  union all select 'dune', 'world_partition', 'label'
),
column_health as (
  select
    rc.table_schema,
    rc.table_name,
    rc.column_name,
    exists (
      select 1
      from information_schema.columns c
      where c.table_schema = rc.table_schema
        and c.table_name = rc.table_name
        and c.column_name = rc.column_name
    ) as present
  from required_columns rc
),
summary as (
  select
    exists (
      select 1
      from information_schema.tables
      where table_schema = 'dune'
        and table_name = 'world_partition'
    ) as world_partition_exists,
    coalesce((select count(*) from dune.world_partition), 0) as world_partition_rows,
    coalesce((select count(*) from dune.world_partition where partition_id is null), 0) as null_partition_id_rows,
    coalesce((select count(*) from dune.world_partition where map is null or btrim(map) = ''), 0) as blank_map_rows,
    coalesce((select count(*) from dune.world_partition where dimension_index is null), 0) as null_dimension_rows,
    coalesce((select count(*) from dune.world_partition where partition_definition is null), 0) as null_partition_definition_rows,
    coalesce((
      select count(*)
      from (
        select partition_id
        from dune.world_partition
        group by partition_id
        having count(*) > 1
      ) dup
    ), 0) as duplicate_partition_ids,
    coalesce((
      select count(*)
      from (
        select map, dimension_index
        from dune.world_partition
        group by map, dimension_index
        having count(*) > 1
      ) dup
    ), 0) as duplicate_map_dimension_rows
),
overall as (
  select
    case
      when not summary.world_partition_exists then 'UNHEALTHY'
      when exists (select 1 from column_health where not present) then 'UNHEALTHY'
      when summary.world_partition_rows <= 0 then 'UNHEALTHY'
      when summary.null_partition_id_rows > 0 then 'UNHEALTHY'
      when summary.blank_map_rows > 0 then 'UNHEALTHY'
      when summary.null_dimension_rows > 0 then 'UNHEALTHY'
      when summary.null_partition_definition_rows > 0 then 'UNHEALTHY'
      when summary.duplicate_partition_ids > 0 then 'UNHEALTHY'
      when summary.duplicate_map_dimension_rows > 0 then 'UNHEALTHY'
      else 'HEALTHY'
    end as database_health
  from summary
)
select 'database_health' as check_name, database_health as result
from overall
union all
select 'world_partition_table', case when world_partition_exists then 'present' else 'missing' end
from summary
union all
select 'world_partition_rows', world_partition_rows::text
from summary
union all
select 'missing_required_columns', count(*)::text
from column_health
where not present
union all
select 'missing_column ' || column_name, 'missing'
from column_health
where not present
union all
select 'null_partition_id_rows', null_partition_id_rows::text
from summary
union all
select 'blank_map_rows', blank_map_rows::text
from summary
union all
select 'null_dimension_rows', null_dimension_rows::text
from summary
union all
select 'null_partition_definition_rows', null_partition_definition_rows::text
from summary
union all
select 'duplicate_partition_ids', duplicate_partition_ids::text
from summary
union all
select 'duplicate_map_dimension_rows', duplicate_map_dimension_rows::text
from summary
order by check_name;
"
}

stop_db_dependents() {
  echo "Stopping services that depend on the database..."
  local game_container
  while IFS= read -r game_container; do
    dune_container_removal_hook "$game_container" db-stop-dependents
  done < <(docker ps --format '{{.Names}}' | grep '^dune-server-' || true)
  docker ps --format '{{.Names}}' | grep '^dune-server-' | xargs -r docker rm -f || true
  docker rm -f dune-server-gateway dune-director dune-text-router 2>/dev/null || true
  # It reads the database every few seconds and could reconnect before the drop. start-all.sh brings
  # it back with the voice relay.
  docker stop dune-voice-presence >/dev/null 2>&1 || true
}

recreate_dune_database() {
  echo "Recreating dune database..."
  docker exec dune-postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "
select pg_terminate_backend(pid)
from pg_stat_activity
where datname = 'dune'
  and pid <> pg_backend_pid();
"
  docker exec dune-postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "drop database if exists dune;"
  docker exec dune-postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "create database dune owner dune;"
}

capture_current_account_identities() {
  local snapshot
  snapshot="runtime/generated/pre-restore-account-identities-$(date +%Y%m%d-%H%M%S).tsv"
  mkdir -p "$(dirname "$snapshot")"

  docker exec dune-postgres psql -U postgres -d dune -At -F $'\t' -c "
    select
      coalesce(e.\"user\", ''),
      coalesce(e.platform_id, ''),
      coalesce(e.platform_name, ''),
      coalesce(dune.decrypt_user_data(e.encrypted_funcom_id), '')
    from dune.encrypted_accounts e
    where coalesce(e.\"user\", '') <> ''
      and coalesce(e.platform_id, '') <> ''
    order by e.platform_id, e.id;
  " > "$snapshot"
  chmod 600 "$snapshot" 2>/dev/null || true

  if [ -s "$snapshot" ]; then
    echo "Captured current Docker account identities for automatic restore relink: $snapshot" >&2
    printf '%s' "$snapshot"
  else
    rm -f "$snapshot"
    echo "No current Docker account identities found for automatic restore relink." >&2
    printf ''
  fi
}

adopt_backup_battlegroup_id() {
  local backup_file="$1"
  local backup_battlegroup_id=""
  local current_id=""
  local server_title=""
  local server_region=""
  local server_ip=""
  local server_ip_mode=""
  local ts

  backup_battlegroup_id="$(backup_metadata_value "$backup_file" imported_from_battlegroup_id || true)"
  [ -n "$backup_battlegroup_id" ] || backup_battlegroup_id="$(backup_metadata_value "$backup_file" battlegroup_id || true)"
  current_id="$(current_battlegroup_id)"

  if [ -z "$backup_battlegroup_id" ] || [ "$backup_battlegroup_id" = "unknown" ]; then
    echo "Adopt backup battlegroup: backup metadata has no usable battlegroup ID."
    return 0
  fi
  if [ -z "$current_id" ] || [ "$current_id" = "unknown" ]; then
    echo "Adopt backup battlegroup: current Docker battlegroup ID is not available."
    return 0
  fi
  if [ "$backup_battlegroup_id" = "$current_id" ]; then
    echo "Adopt backup battlegroup: Docker already uses $backup_battlegroup_id."
    return 0
  fi

  mkdir -p runtime/generated
  ts="$(date -Iseconds)"
  {
    printf 'PREVIOUS_BATTLEGROUP_ID=%q\n' "$current_id"
    printf 'ADOPTED_BATTLEGROUP_ID=%q\n' "$backup_battlegroup_id"
    printf 'ADOPTED_AT=%q\n' "$ts"
    printf 'BACKUP_FILE=%q\n' "$(basename "$backup_file")"
  } > "$BATTLEGROUP_RESTORE_FILE"
  chmod 664 "$BATTLEGROUP_RESTORE_FILE" 2>/dev/null || true

  server_title="$(config_value runtime/generated/battlegroup.env SERVER_TITLE || true)"
  server_region="$(config_value runtime/generated/battlegroup.env SERVER_REGION || true)"
  server_ip="$(config_value runtime/generated/battlegroup.env SERVER_IP || true)"
  server_ip_mode="$(config_value runtime/generated/battlegroup.env SERVER_IP_MODE || true)"

  set_env_file_value runtime/generated/battlegroup.env BATTLEGROUP_ID "$backup_battlegroup_id" 664
  [ -z "$server_title" ] || set_env_file_value runtime/generated/battlegroup.env SERVER_TITLE "$server_title" 664 quoted
  [ -z "$server_region" ] || set_env_file_value runtime/generated/battlegroup.env SERVER_REGION "$server_region" 664 quoted
  [ -z "$server_ip" ] || set_env_file_value runtime/generated/battlegroup.env SERVER_IP "$server_ip" 664
  [ -z "$server_ip_mode" ] || set_env_file_value runtime/generated/battlegroup.env SERVER_IP_MODE "$server_ip_mode" 664

  echo "Adopt backup battlegroup: $current_id -> $backup_battlegroup_id"
  echo "Battlegroup rollback point saved: $BATTLEGROUP_RESTORE_FILE"
}

auto_relink_restored_accounts() {
  local snapshot="${1:-}"
  local container_snapshot="/tmp/dune-pre-restore-account-identities.tsv"

  if [ -z "$snapshot" ] || [ ! -s "$snapshot" ]; then
    echo "Automatic account relink: no pre-restore Docker identities were captured."
    return 0
  fi

  echo "Automatic account relink: matching restored accounts by Steam ID, then Funcom display ID."
  docker cp "$snapshot" "dune-postgres:$container_snapshot"
  docker exec dune-postgres psql -U postgres -d dune -v ON_ERROR_STOP=1 <<SQL
create temp table current_docker_identity (
  current_user text,
  platform_id text,
  platform_name text,
  funcom_id text
) on commit drop;
\\copy current_docker_identity from '$container_snapshot' with (format text, delimiter E'\\t', null '')

create temp table unique_current_platform as
select min(current_user) as current_user, platform_id, min(platform_name) as platform_name, min(funcom_id) as funcom_id
from current_docker_identity
where coalesce(current_user, '') <> ''
  and coalesce(platform_id, '') <> ''
group by platform_id
having count(distinct current_user) = 1;

create temp table unique_current_funcom as
select min(current_user) as current_user, lower(funcom_id) as funcom_key, min(platform_name) as platform_name, min(funcom_id) as funcom_id
from current_docker_identity
where coalesce(current_user, '') <> ''
  and coalesce(funcom_id, '') <> ''
group by lower(funcom_id)
having count(distinct current_user) = 1;

create temp table account_relink_candidates (
  id bigint,
  old_user text,
  new_user text,
  platform_id text,
  new_platform_name text,
  new_funcom_id text,
  match_type text
) on commit drop;

insert into account_relink_candidates
select
  e.id,
  e."user" as old_user,
  c.current_user as new_user,
  e.platform_id,
  c.platform_name as new_platform_name,
  c.funcom_id as new_funcom_id,
  'steam_id' as match_type
from dune.encrypted_accounts e
join unique_current_platform c on c.platform_id = e.platform_id
where coalesce(e."user", '') <> ''
  and e."user" <> c.current_user;

insert into account_relink_candidates
select
  e.id,
  e."user" as old_user,
  c.current_user as new_user,
  e.platform_id,
  c.platform_name as new_platform_name,
  c.funcom_id as new_funcom_id,
  'funcom_display_id' as match_type
from dune.encrypted_accounts e
join unique_current_funcom c on c.funcom_key = lower(dune.decrypt_user_data(e.encrypted_funcom_id))
where coalesce(e."user", '') <> ''
  and e."user" <> c.current_user
  and not exists (
    select 1
    from account_relink_candidates existing
    where existing.id = e.id
  );

do \$\$
declare
  conflict_count integer;
  relink_count integer;
begin
  select count(*)
  into conflict_count
  from account_relink_candidates c
  where exists (
    select 1
    from dune.encrypted_accounts e2
    where e2."user" = c.new_user
      and e2.id <> c.id
  );

  if conflict_count > 0 then
    raise notice 'Automatic account relink skipped % account(s) because the target current FLS ID already exists in the restored database.', conflict_count;
  end if;

  for conflict_count in
    select count(*) from account_relink_candidates where match_type = 'steam_id'
  loop
    raise notice 'Automatic account relink Steam ID matches=%', conflict_count;
  end loop;

  for conflict_count in
    select count(*) from account_relink_candidates where match_type = 'funcom_display_id'
  loop
    raise notice 'Automatic account relink Funcom display ID fallback matches=%', conflict_count;
  end loop;

  update dune.encrypted_accounts e
  set
    "user" = c.new_user,
    encrypted_funcom_id = case
      when coalesce(c.new_funcom_id, '') <> '' then dune.encrypt_user_data(c.new_funcom_id)
      else e.encrypted_funcom_id
    end,
    platform_name = coalesce(nullif(c.new_platform_name, ''), e.platform_name)
  from account_relink_candidates c
  where e.id = c.id
    and not exists (
      select 1
      from dune.encrypted_accounts e2
      where e2."user" = c.new_user
        and e2.id <> c.id
    );

  get diagnostics relink_count = row_count;
  raise notice 'Automatic account relink complete. Relinked accounts=%', relink_count;
end
\$\$;
SQL
  docker exec dune-postgres rm -f "$container_snapshot" >/dev/null 2>&1 || true
}

detect_funcom_token_battlegroup_mismatch() {
  local logs=""
  local attempt
  local auth_pattern='ACCESS_DENIED|AccessDenied|access denied|Invalid Authorization to manage SelfHosted Battlegroup|invalid authorization|Unauthorized|HTTP[^[:cntrl:]]*(401|403)|status[^[:cntrl:]]*(401|403)|statusCode[^[:cntrl:]]*(401|403)|response[^[:cntrl:]]*(401|403)|code[^[:cntrl:]]*(401|403)'
  local funcom_context_pattern='Battlegroup|SelfHosted|Funcom|FuncomLiveServices'
  local previous_battlegroup=""
  local adopted_battlegroup=""
  local token=""
  local token_host=""
  local adopted_host=""

  previous_battlegroup="$(config_value "$BATTLEGROUP_RESTORE_FILE" PREVIOUS_BATTLEGROUP_ID 2>/dev/null || true)"
  adopted_battlegroup="$(config_value "$BATTLEGROUP_RESTORE_FILE" ADOPTED_BATTLEGROUP_ID 2>/dev/null || true)"
  if [ -n "$previous_battlegroup" ] && [ -n "$adopted_battlegroup" ] && [ "$previous_battlegroup" != "$adopted_battlegroup" ]; then
    token="$(tr -d '\r\n' < runtime/secrets/funcom-token.txt 2>/dev/null || true)"
    token_host="$(token_payload_value "$token" HostId 2>/dev/null || true)"
    adopted_host="$(battlegroup_host_id "$adopted_battlegroup" 2>/dev/null || true)"

    if [ -n "$token_host" ] && [ -n "$adopted_host" ] && [ "$(printf '%s' "$token_host" | tr '[:upper:]' '[:lower:]')" != "$(printf '%s' "$adopted_host" | tr '[:upper:]' '[:lower:]')" ]; then
      echo "Attention Required: Funcom token mismatch detected."
      echo "Current token HostId: $token_host"
      echo "Restored Battlegroup ID: $adopted_battlegroup"
      echo "Please update your Funcom token to the one used by the restored Battlegroup ID from Server Controls."
      return 1
    fi

    echo "Notice: Restored backup adopted a different Battlegroup ID."
    echo "Previous Docker Battlegroup ID: $previous_battlegroup"
    echo "Restored Battlegroup ID: $adopted_battlegroup"
    echo "Current token HostId matches the restored Battlegroup prefix. Continuing unless Funcom returns an authorization error."
  fi

  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
    logs="$(
      {
        docker logs --since 10m dune-director 2>&1 || true
        docker logs --since 10m dune-server-gateway 2>&1 || true
      }
    )"

    if grep -Eiq "$auth_pattern" <<< "$logs" && grep -Eiq "$funcom_context_pattern" <<< "$logs"; then
      echo "Funcom authorization log match:"
      grep -Ei "$auth_pattern|$funcom_context_pattern" <<< "$logs" | tail -20 || true
      echo "Attention Required: Funcom token mismatch detected. Please update your token to match the one used with the previous Battlegroup ID from the Server Controls."
      return 1
    fi

    [ "$attempt" -eq 12 ] || sleep 10
  done

  return 0
}

# A failed or interrupted restore must block Instant Buyback even after the
# normal maintenance trap runs and the Console restarts. Keep the marker out
# of generated/ (replaced by restore-system). The unique suffix also rejects
# requests that started against a previous copy of the database.
write_buyback_restore_state() {
  local marker="runtime/backups/.instant-buyback-restore" tmp
  tmp="$(mktemp "$marker.XXXXXXXXXXXX")"
  printf '%s %s\n' "$1" "${tmp##*.}" > "$tmp"
  chmod 644 "$tmp"
  mv -fT -- "$tmp" "$marker"
}

# Older backups have no spending record. They already require reactivation.
pause_instant_buyback_after_restore() {
  docker exec dune-postgres psql -U postgres -d dune -v ON_ERROR_STOP=1 -q -c '
do $$ begin
  if to_regclass($q$console_instant_buyback.guard$q$) is not null then
    update console_instant_buyback.guard set paused_at = clock_timestamp(), pause_reason = $q$restore$q$;
    if not found then
      raise exception $q$Missing Instant Buyback guard row$q$;
    end if;
  end if;
end $$;' >/dev/null
}

import_db() {
  local backup_file="${1:-}"
  local backup_name
  local restore_after
  local identity_snapshot=""
  local tmp_file
  local ext
  local create_safety_backup=1
  shift || true
  local transfer_args=()
  local transfer_plan=""
  local transfer_file=""
  local battlegroup_action=""
  local arg

  while [ "$#" -gt 0 ]; do
    arg="$1"
    case "$arg" in
      --transfer)
        [ -n "${2:-}" ] || { echo "Missing value for --transfer OLD=NEW"; exit 2; }
        transfer_args+=("${2}")
        shift 2
        ;;
      --transfer-file)
        [ -n "${2:-}" ] || { echo "Missing value for --transfer-file"; exit 2; }
        transfer_file="$2"
        shift 2
        ;;
      --adopt-backup-battlegroup)
        [ -z "$battlegroup_action" ] || { echo "Choose only one Battlegroup identity option."; exit 2; }
        battlegroup_action="adopt-backup"
        shift
        ;;
      --keep-current-battlegroup)
        [ -z "$battlegroup_action" ] || { echo "Choose only one Battlegroup identity option."; exit 2; }
        battlegroup_action="keep-current"
        shift
        ;;
      --no-safety-backup)
        create_safety_backup=0
        shift
        ;;
      *)
        echo "Unknown import/restore option: $arg"
        exit 2
        ;;
    esac
  done

  if [ -z "$backup_file" ]; then
    usage
    exit 2
  fi

  case "$backup_file" in
    */*) ;;
    *)
      backup_name="$(resolve_backup_name "$backup_file" "$BACKUP_DIR_DEFAULT")" || exit 1
      backup_file="$(backup_path_for_name "$backup_name" "$BACKUP_DIR_DEFAULT")"
      ;;
  esac

  if [ ! -f "$backup_file" ]; then
    echo "Backup file not found: $backup_file"
    exit 1
  fi

  case "$backup_file" in
    *.backup|*.dump|*.sql) ;;
    *)
      echo "Unsupported backup format: $backup_file"
      exit 1
      ;;
  esac

  ensure_postgres_running || exit 1

  case "$backup_file" in
    *.backup|*.dump)
      echo "Validating database backup before restore..."
      if ! validate_custom_backup_file "$backup_file"; then
        echo "Restore aborted before any database changes were made." >&2
        exit 1
      fi
      ;;
  esac

  choose_import_battlegroup_action "$backup_file" "$battlegroup_action" || exit 1

  identity_snapshot="$(capture_current_account_identities)"

  # A pre-import backup protects data this import is about to replace. On a host
  # whose database is still empty there is none, and backup_db cannot even
  # produce one: its validation requires dune.world_partition, which does not
  # exist yet, so the import would fail on the safety net rather than on
  # anything being wrong. Gated on zero tables, not on the validation failing,
  # so a populated database that fails validation still stops the import.
  if [ "$create_safety_backup" = "1" ] && [ "$(dune_schema_table_count)" = "0" ]; then
    echo "No pre-import safety backup: this database has no tables yet, so there is nothing to protect."
    create_safety_backup=0
  fi

  echo "WARNING: importing a database backup replaces current battlegroup database state."
  if [ "$create_safety_backup" = "1" ]; then
    echo "A pre-import backup will be created first."
  else
    echo "No pre-import safety backup will be created."
  fi
  echo "Do not create new characters after restore/import until character data is verified."
  echo "Character transfer is only for players whose FLS/Funcom account changed."
  if [ "${DUNE_DB_ASSUME_YES:-0}" != "1" ]; then
    read -r -p "Continue with import? [y/N]: " answer
    case "$answer" in
      y|Y|yes|YES) ;;
      *) echo "Import cancelled."; exit 1 ;;
    esac
  fi

  if [ "$create_safety_backup" = "1" ]; then
    DB_BACKUP_ORIGIN=restore-safety backup_db "$BACKUP_DIR_DEFAULT"
  fi
  if [ "$IMPORT_BATTLEGROUP_ACTION" = "adopt-backup" ]; then
    adopt_backup_battlegroup_id "$backup_file"
  fi

  # The Console remains online when it launches a restore so the browser can
  # report task progress. Pause its database pool before the current database
  # is dropped; otherwise a periodic Console/addon migration can recreate an
  # archived trigger while pg_restore is still replaying the same object.
  begin_db_restore_maintenance
  write_buyback_restore_state pending
  stop_db_dependents
  recreate_dune_database

  ext="${backup_file##*.}"
  tmp_file="/tmp/dune-db-import-$(date +%Y%m%d-%H%M%S).$ext"
  docker cp "$backup_file" "dune-postgres:$tmp_file"

  echo "Restoring database..."
  local restore_status=0
  case "$backup_file" in
    *.backup|*.dump)
      docker exec dune-postgres pg_restore -U postgres -d dune "$tmp_file" || restore_status=$?
      ;;
    *.sql)
      docker exec dune-postgres psql -U postgres -d dune -v ON_ERROR_STOP=1 -f "$tmp_file" || restore_status=$?
      ;;
    *)
      docker exec dune-postgres rm -f "$tmp_file" >/dev/null 2>&1 || true
      echo "Unsupported backup format: $backup_file"
      exit 1
      ;;
  esac
  docker exec dune-postgres rm -f "$tmp_file" >/dev/null 2>&1 || true

  [ "$restore_status" -eq 0 ] || exit "$restore_status"
  if ! pause_instant_buyback_after_restore; then
    echo "Could not pause Instant Buyback in the restored database. Purchases remain blocked. Correct the database error and retry the restore." >&2
    exit 1
  fi

  adapt_imported_battlegroup "$backup_file"
  auto_relink_restored_accounts "$identity_snapshot"

  echo "Database import finished."

  if [ "${#transfer_args[@]}" -gt 0 ] || [ -n "$transfer_file" ]; then
    mkdir -p runtime/generated
    transfer_plan="runtime/generated/import-transfer-plan-$(date +%Y%m%d-%H%M%S).tsv"
    : > "$transfer_plan"
    for pair in "${transfer_args[@]}"; do
      case "$pair" in
        *=*) printf '%s\t%s\t%s\n' "${pair%%=*}" "${pair#*=}" "restore/import --transfer" >> "$transfer_plan" ;;
        *) echo "Invalid --transfer value, expected OLD=NEW: $pair"; exit 2 ;;
      esac
    done
    if [ -n "$transfer_file" ]; then
      if [ ! -f "$transfer_file" ]; then
        echo "Transfer file not found: $transfer_file"
        exit 1
      fi
      cat "$transfer_file" >> "$transfer_plan"
    fi
    echo
    echo "Applying post-import character transfer plan..."
    DUNE_DB_ASSUME_YES=1 runtime/scripts/db.sh transfer --file "$transfer_plan" --yes --no-backup || {
      echo "Post-import transfer plan did not fully apply."
      echo "Missing new-account rows, if any, were saved to: $PENDING_TRANSFER_FILE"
    }
  fi

  if [ "${DUNE_DB_SKIP_RESTART:-0}" = "1" ]; then
    # restore-system replaces .env and the secrets after this returns and then
    # hands the start to the operator. Starting here would bring the stack up
    # on the configuration that is about to be replaced.
    echo "Services remain stopped for the caller to start."
  elif [ "${DUNE_DB_ASSUME_YES:-0}" = "1" ]; then
    echo "Restarting Dune stack..."
    runtime/scripts/start-all.sh
    echo "Dune stack restart completed."
    detect_funcom_token_battlegroup_mismatch
  else
    read -r -p "Restart Dune stack now? [y/N]: " restore_after
    case "$restore_after" in
      y|Y|yes|YES) runtime/scripts/start-all.sh; echo "Dune stack restart completed."; detect_funcom_token_battlegroup_mismatch ;;
      *) echo "Services remain stopped. Start them with: dune start" ;;
    esac
  fi

  if [ "${DUNE_DB_SKIP_RESTART:-0}" != "1" ]; then
    write_buyback_restore_state ready
  fi
  end_db_restore_maintenance
}

adapt_imported_battlegroup() {
  local backup_file="$1"
  local old_battlegroup_id=""
  local new_battlegroup_id=""

  old_battlegroup_id="$(backup_metadata_value "$backup_file" imported_from_battlegroup_id || true)"
  [ -n "$old_battlegroup_id" ] || old_battlegroup_id="$(backup_metadata_value "$backup_file" battlegroup_id || true)"
  new_battlegroup_id="$(current_battlegroup_id)"

  if [ -z "$old_battlegroup_id" ] || [ "$old_battlegroup_id" = "unknown" ]; then
    echo "Battlegroup remap: no source battlegroup ID found in backup metadata."
    return 0
  fi
  if [ -z "$new_battlegroup_id" ] || [ "$new_battlegroup_id" = "unknown" ]; then
    echo "Battlegroup remap: current Docker battlegroup ID is not available."
    return 0
  fi
  if [ "$old_battlegroup_id" = "$new_battlegroup_id" ]; then
    echo "Battlegroup remap: backup already matches Docker battlegroup ID."
    return 0
  fi

  echo "Battlegroup remap: $old_battlegroup_id -> $new_battlegroup_id"
  docker exec dune-postgres psql -U postgres -d dune -v ON_ERROR_STOP=1 \
    -v old_battlegroup_id="$old_battlegroup_id" \
    -v new_battlegroup_id="$new_battlegroup_id" <<'SQL'
select set_config('dune.old_battlegroup_id', :'old_battlegroup_id', false);
select set_config('dune.new_battlegroup_id', :'new_battlegroup_id', false);
do $$
declare
  r record;
  affected bigint;
  total bigint := 0;
  old_id text := current_setting('dune.old_battlegroup_id', true);
  new_id text := current_setting('dune.new_battlegroup_id', true);
begin
  old_id := coalesce(old_id, '');
  new_id := coalesce(new_id, '');
  if old_id = '' or new_id = '' or old_id = new_id then
    raise notice 'Battlegroup remap skipped.';
    return;
  end if;

  for r in
    select table_schema, table_name, column_name, data_type
    from information_schema.columns
    where table_schema = 'dune'
      and data_type in ('text', 'character varying', 'character', 'json', 'jsonb')
    order by table_name, ordinal_position
  loop
    if r.data_type in ('json', 'jsonb') then
      execute format(
        'update %I.%I set %I = replace(%I::text, %L, %L)::%s where %I::text like %L',
        r.table_schema, r.table_name, r.column_name,
        r.column_name, old_id, new_id, r.data_type,
        r.column_name, '%' || old_id || '%'
      );
    else
      execute format(
        'update %I.%I set %I = replace(%I, %L, %L) where %I like %L',
        r.table_schema, r.table_name, r.column_name,
        r.column_name, old_id, new_id,
        r.column_name, '%' || old_id || '%'
      );
    end if;
    get diagnostics affected = row_count;
    if affected > 0 then
      total := total + affected;
      raise notice 'Battlegroup remap updated %.%.% rows=%', r.table_schema, r.table_name, r.column_name, affected;
    end if;
  end loop;

  raise notice 'Battlegroup remap complete. Updated rows=%', total;
end $$;
SQL
}

transfer_function_check() {
  local missing
  missing="$(docker exec dune-postgres psql -U postgres -d dune -At -c "
    with required(schema_name, function_name, args) as (
      values
        ('dune','set_account_as_takeoverable','text,text'),
        ('dune','can_takeover_account','text'),
        ('dune','takeover_account','text,text')
    )
    select string_agg(function_name || '(' || args || ')', ', ')
    from required r
    where to_regprocedure(r.schema_name || '.' || r.function_name || '(' || r.args || ')') is null;
  " | tr -d '\r')"
  if [ -n "$missing" ]; then
    echo "Missing required DB transfer function(s): $missing"
    exit 1
  fi
}

fls_exists() {
  local fls="$1"
  [ "$(docker exec dune-postgres psql -U postgres -d dune -At -c "
    select count(*)
    from dune.encrypted_accounts
    where "user" = '${fls//\'/\'\'}';
  " | tr -d '[:space:]')" != "0" ]
}

fls_character_count() {
  local fls="$1"
  docker exec dune-postgres psql -U postgres -d dune -At -c "
    select count(*)
    from dune.encrypted_accounts e
    left join dune.player_state ps on ps.account_id = e.id
    left join dune.encrypted_player_state eps on eps.account_id = e.id
    left join dune.actors a on a.owner_account_id = e.id and a.class ilike '%PlayerCharacter%'
    where e."user" = '${fls//\'/\'\'}'
      and (ps.account_id is not null or eps.account_id is not null or a.id is not null);
  " 2>/dev/null | tr -d '[:space:]' || echo "unknown"
}

append_pending_transfer() {
  local old="$1"
  local new="$2"
  local note="${3:-missing new account row}"
  mkdir -p "$(dirname "$PENDING_TRANSFER_FILE")"
  if [ ! -f "$PENDING_TRANSFER_FILE" ] || ! awk -F '\t' -v old="$old" -v new="$new" '$1 == old && $2 == new { found=1 } END { exit(found ? 0 : 1) }' "$PENDING_TRANSFER_FILE"; then
    printf '%s\t%s\t%s\n' "$old" "$new" "$note" >> "$PENDING_TRANSFER_FILE"
  fi
}

transfer_sql_apply() {
  local old="$1"
  local new="$2"
  docker exec dune-postgres psql -U postgres -d dune -v ON_ERROR_STOP=1 -c "
begin;
select dune.set_account_as_takeoverable('${old//\'/\'\'}', '${new//\'/\'\'}');
do \$\$
begin
  if not dune.can_takeover_account('${new//\'/\'\'}') then
    raise exception 'can_takeover_account returned false';
  end if;
end
\$\$;
select dune.takeover_account('${old//\'/\'\'}', '${new//\'/\'\'}');
do \$\$
begin
  if not exists (
    select 1
    from dune.encrypted_accounts e
    left join dune.player_state ps on ps.account_id = e.id
    left join dune.actors a on a.owner_account_id = e.id and a.class ilike '%PlayerCharacter%'
    where e."user" = '${new//\'/\'\'}'
      and (ps.account_id is not null or a.id is not null)
  ) then
    raise exception 'post-transfer character lookup for new FLS failed';
  end if;
end
\$\$;
commit;
"
}

load_transfer_plan() {
  local file="$1"
  python3 - "$file" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
    line = raw.strip()
    if not line or line.startswith("#"):
        continue
    parts = raw.split("\t")
    if len(parts) < 2 or not parts[0].strip() or not parts[1].strip():
        print(f"ERROR\t{lineno}\tInvalid transfer line: expected old_fls_id<TAB>new_fls_id<TAB>optional_note")
        continue
    note = parts[2].strip() if len(parts) > 2 else ""
    print(f"ROW\t{lineno}\t{parts[0].strip()}\t{parts[1].strip()}\t{note}")
PY
}

run_transfer_plan() {
  local plan_file="$1"
  local dry_run="$2"
  local assume_yes="$3"
  local no_backup="$4"
  local applied=0 skipped=0 failed=0 pending=0 line kind lineno old new note chars
  local rows

  require_postgres
  transfer_function_check
  rows="$(load_transfer_plan "$plan_file")"
  if printf '%s\n' "$rows" | grep -q '^ERROR'; then
    printf '%s\n' "$rows" | sed 's/^ERROR\t/Line /'
    exit 1
  fi
  if [ -z "$(printf '%s\n' "$rows" | sed '/^$/d')" ]; then
    echo "Transfer plan is empty."
    return 0
  fi

  if [ "$dry_run" != "1" ] && [ "$no_backup" != "1" ]; then
    backup_db "$BACKUP_DIR_DEFAULT"
  elif [ "$dry_run" != "1" ] && [ "$no_backup" = "1" ]; then
    echo "WARNING: --no-backup disables the default pre-transfer database backup."
    if [ "$assume_yes" != "1" ]; then
      read -r -p "Type NO BACKUP to continue: " chars
      [ "$chars" = "NO BACKUP" ] || { echo "Transfer cancelled."; exit 1; }
    fi
  fi

  while IFS=$'\t' read -r kind lineno old new note; do
    [ "$kind" = "ROW" ] || continue
    echo
    echo "Transfer line $lineno: $(redact_fls "$old") -> $(redact_fls "$new") ${note:+($note)}"

    if ! fls_exists "$old"; then
      echo "SKIP old FLS does not exist after restore/import."
      skipped=$((skipped + 1))
      continue
    fi
    if ! fls_exists "$new"; then
      echo "PENDING new FLS row does not exist. Have the new account log in once, then run: dune db transfer apply-pending"
      append_pending_transfer "$old" "$new" "new account must log in once"
      pending=$((pending + 1))
      continue
    fi

    char_count="$(fls_character_count "$new")"
    if [ "$char_count" != "0" ]; then
      echo "WARNING: new account appears non-empty (character/state rows: $char_count)."
      if [ "$assume_yes" != "1" ] && [ "$dry_run" != "1" ]; then
        read -r -p "Continue this identity-changing transfer? [y/N]: " answer
        case "$answer" in y|Y|yes|YES) ;; *) echo "Transfer cancelled."; failed=$((failed + 1)); break ;; esac
      fi
    fi

    if [ "$dry_run" = "1" ]; then
      echo "DRY RUN would call set_account_as_takeoverable, can_takeover_account, takeover_account."
      skipped=$((skipped + 1))
      continue
    fi

    if [ "$assume_yes" != "1" ]; then
      read -r -p "Apply transfer $(redact_fls "$old") -> $(redact_fls "$new")? [y/N]: " answer
      case "$answer" in y|Y|yes|YES) ;; *) echo "Transfer cancelled."; failed=$((failed + 1)); break ;; esac
    fi

    if transfer_sql_apply "$old" "$new"; then
      echo "APPLIED transfer $(redact_fls "$old") -> $(redact_fls "$new")"
      applied=$((applied + 1))
    else
      echo "FAILED transfer on line $lineno. Stopping."
      failed=$((failed + 1))
      break
    fi
  done <<< "$rows"

  echo
  echo "Transfer summary: applied=$applied skipped=$skipped failed=$failed pending=$pending"
  [ "$failed" -eq 0 ] && [ "$pending" -eq 0 ]
}

transfer_command() {
  local dry_run=0 assume_yes="${DUNE_DB_ASSUME_YES:-0}" no_backup=0 file="" sub="${1:-}"
  local plan

  case "$sub" in
    pending)
      if [ -s "$PENDING_TRANSFER_FILE" ]; then
        while IFS=$'\t' read -r old new note; do
          [ -n "${old:-}" ] || continue
          printf '%s\t%s\t%s\n' "$(redact_fls "$old")" "$(redact_fls "$new")" "$note"
        done < "$PENDING_TRANSFER_FILE"
      else
        echo "No pending character transfers."
      fi
      return 0
      ;;
    apply-pending)
      [ -s "$PENDING_TRANSFER_FILE" ] || { echo "No pending character transfers."; return 0; }
      if run_transfer_plan "$PENDING_TRANSFER_FILE" 0 "$assume_yes" 0; then
        rm -f "$PENDING_TRANSFER_FILE"
        echo "All pending transfers applied; pending file cleared."
        return 0
      fi
      return 1
      ;;
    clear-pending)
      if [ "$assume_yes" != "1" ]; then
        read -r -p "Clear pending transfer file? [y/N]: " answer
        case "$answer" in y|Y|yes|YES) ;; *) echo "Cancelled."; return 1 ;; esac
      fi
      rm -f "$PENDING_TRANSFER_FILE"
      echo "Pending transfer file cleared."
      return 0
      ;;
  esac

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dry-run) dry_run=1; shift ;;
      --yes|-y) assume_yes=1; shift ;;
      --no-backup) no_backup=1; shift ;;
      --file)
        [ -n "${2:-}" ] || { echo "Missing --file path."; exit 2; }
        file="$2"; shift 2
        ;;
      --*) echo "Unknown transfer option: $1"; exit 2 ;;
      *) break ;;
    esac
  done

  if [ -n "$file" ]; then
    [ -f "$file" ] || { echo "Transfer plan file not found: $file"; exit 1; }
    run_transfer_plan "$file" "$dry_run" "$assume_yes" "$no_backup"
    return $?
  fi

  if [ "$#" -ne 2 ]; then
    echo "Usage: dune db transfer [--dry-run] [--yes] OLD_FLS_ID NEW_FLS_ID"
    exit 2
  fi
  mkdir -p runtime/generated
  plan="runtime/generated/transfer-plan-single-$$.tsv"
  printf '%s\t%s\tmanual\n' "$1" "$2" > "$plan"
  run_transfer_plan "$plan" "$dry_run" "$assume_yes" "$no_backup"
  rm -f "$plan"
}

validate_positive_integer() {
  local value="$1"
  printf '%s' "$value" | grep -Eq '^[1-9][0-9]*$'
}

can_manage_systemd_units() {
  [ -d /etc/systemd/system ] && [ -w /etc/systemd/system ]
}

docker_helper_image() {
  printf '%s' "${DUNE_SYSTEMD_HELPER_IMAGE:-redblink-dune-docker-console:dev}"
}

can_manage_host_systemd_with_docker() {
  command -v docker >/dev/null 2>&1 || return 1
  [ -S /var/run/docker.sock ] || return 1
  docker image inspect "$(docker_helper_image)" >/dev/null 2>&1 || return 1
}

load_auto_state() {
  DB_AUTO_BACKUP_ENABLED="${DB_AUTO_BACKUP_ENABLED:-0}"
  DB_AUTO_BACKUP_TIME="${DB_AUTO_BACKUP_TIME:-05:00}"
  DB_AUTO_BACKUP_INTERVAL_HOURS="${DB_AUTO_BACKUP_INTERVAL_HOURS:-24}"
  DB_AUTO_BACKUP_RETENTION_DAYS="${DB_AUTO_BACKUP_RETENTION_DAYS:-0}"
  DB_AUTO_BACKUP_DIR="${DB_AUTO_BACKUP_DIR:-$BACKUP_DIR_DEFAULT}"

  if [ -r "$AUTO_STATE_FILE" ]; then
    # shellcheck disable=SC1090
    . runtime/scripts/read-settings.sh "$AUTO_STATE_FILE"
  fi

  DB_AUTO_BACKUP_ENABLED="${DB_AUTO_BACKUP_ENABLED:-0}"
  DB_AUTO_BACKUP_TIME="${DB_AUTO_BACKUP_TIME:-05:00}"
  DB_AUTO_BACKUP_INTERVAL_HOURS="${DB_AUTO_BACKUP_INTERVAL_HOURS:-24}"
  DB_AUTO_BACKUP_RETENTION_DAYS="${DB_AUTO_BACKUP_RETENTION_DAYS:-0}"
  DB_AUTO_BACKUP_DIR="${DB_AUTO_BACKUP_DIR:-$BACKUP_DIR_DEFAULT}"
}

write_auto_state() {
  local enabled="$1"
  local backup_time="$2"
  local retention_days="${3:-0}"
  local interval_hours="${4:-24}"
  local tmp_file

  mkdir -p runtime/generated
  tmp_file="${AUTO_STATE_FILE}.tmp.$$"
  cat > "$tmp_file" <<EOF
DB_AUTO_BACKUP_ENABLED=$enabled
DB_AUTO_BACKUP_TIME=$backup_time
DB_AUTO_BACKUP_INTERVAL_HOURS=$interval_hours
DB_AUTO_BACKUP_RETENTION_DAYS=$retention_days
DB_AUTO_BACKUP_DIR=$BACKUP_DIR_DEFAULT
EOF
  chmod 644 "$tmp_file" 2>/dev/null || true
  mv -f "$tmp_file" "$AUTO_STATE_FILE"
}

validate_backup_time() {
  local backup_time="$1"
  printf '%s' "$backup_time" | grep -Eq '^([01][0-9]|2[0-3]):[0-5][0-9]$'
}

validate_interval_hours() {
  local interval_hours="$1"
  printf '%s' "$interval_hours" | grep -Eq '^[0-9]+$' && [ "$interval_hours" -ge 1 ] && [ "$interval_hours" -le 168 ]
}

write_auto_units_to() {
  local backup_time="$1"
  local systemd_dir="$2"
  local exec_root="$3"
  local interval_hours="${4:-24}"

  mkdir -p "$systemd_dir"
  cat > "$systemd_dir/dune-awakening-db-backup.service" <<EOF
[Unit]
Description=Dune Awakening battlegroup database backup
Wants=docker.service
After=network-online.target docker.service

[Service]
Type=oneshot
WorkingDirectory=$exec_root
Environment=DB_BACKUP_PRUNE_AFTER_SUCCESS=1
Environment=DB_BACKUP_ORIGIN=automatic
EnvironmentFile=$exec_root/runtime/generated/db-backup.env
ExecStart=$exec_root/runtime/scripts/dune db backup
EOF

  cat > "$systemd_dir/dune-awakening-db-backup.timer" <<EOF
[Unit]
Description=Run Dune Awakening battlegroup database backup

[Timer]
OnCalendar=*-*-* ${backup_time}:00
EOF
  if [ "$interval_hours" != "24" ]; then
    cat >> "$systemd_dir/dune-awakening-db-backup.timer" <<EOF
OnUnitActiveSec=${interval_hours}h
EOF
  fi
  cat >> "$systemd_dir/dune-awakening-db-backup.timer" <<EOF
Persistent=true
Unit=dune-awakening-db-backup.service

[Install]
WantedBy=timers.target
EOF
}

install_auto_units_via_docker_host() {
  local backup_time="$1"
  local interval_hours="${2:-24}"
  local image
  image="$(docker_helper_image)"

  can_manage_host_systemd_with_docker || return 1
  docker run --rm --user 0:0 --privileged --pid=host --network=host \
    -e DB_AUTO_BACKUP_TIME="$backup_time" \
    -e DB_AUTO_BACKUP_INTERVAL_HOURS="$interval_hours" \
    -e DUNE_HOST_REPO_ROOT="$HOST_ROOT_DIR" \
    -v /:/host \
    --entrypoint bash \
    "$image" -lc '
      set -euo pipefail
      systemd_dir=/host/etc/systemd/system
      mkdir -p "$systemd_dir"
      cat > "$systemd_dir/dune-awakening-db-backup.service" <<EOF
[Unit]
Description=Dune Awakening battlegroup database backup
Wants=docker.service
After=network-online.target docker.service

[Service]
Type=oneshot
WorkingDirectory=${DUNE_HOST_REPO_ROOT}
Environment=DB_BACKUP_PRUNE_AFTER_SUCCESS=1
Environment=DB_BACKUP_ORIGIN=automatic
EnvironmentFile=${DUNE_HOST_REPO_ROOT}/runtime/generated/db-backup.env
ExecStart=${DUNE_HOST_REPO_ROOT}/runtime/scripts/dune db backup
EOF
      cat > "$systemd_dir/dune-awakening-db-backup.timer" <<EOF
[Unit]
Description=Run Dune Awakening battlegroup database backup

[Timer]
OnCalendar=*-*-* ${DB_AUTO_BACKUP_TIME}:00
EOF
      if [ "${DB_AUTO_BACKUP_INTERVAL_HOURS}" != "24" ]; then
        cat >> "$systemd_dir/dune-awakening-db-backup.timer" <<EOF
OnUnitActiveSec=${DB_AUTO_BACKUP_INTERVAL_HOURS}h
EOF
      fi
      cat >> "$systemd_dir/dune-awakening-db-backup.timer" <<EOF
Persistent=true
Unit=dune-awakening-db-backup.service

[Install]
WantedBy=timers.target
EOF
      chroot /host /bin/systemctl daemon-reload
      chroot /host /bin/systemctl enable --now dune-awakening-db-backup.timer
    '
}

disable_auto_units_via_docker_host() {
  local image
  image="$(docker_helper_image)"

  can_manage_host_systemd_with_docker || return 1
  docker run --rm --user 0:0 --privileged --pid=host --network=host \
    -v /:/host \
    --entrypoint bash \
    "$image" -lc '
      set -euo pipefail
      chroot /host /bin/systemctl disable --now dune-awakening-db-backup.timer >/dev/null 2>&1 || true
      rm -f /host/etc/systemd/system/dune-awakening-db-backup.service /host/etc/systemd/system/dune-awakening-db-backup.timer
      chroot /host /bin/systemctl daemon-reload
    '
}

show_auto_timer_status_via_docker_host() {
  local image
  image="$(docker_helper_image)"

  can_manage_host_systemd_with_docker || return 1
  docker run --rm --user 0:0 --privileged --pid=host --network=host \
    -v /:/host \
    --entrypoint bash \
    "$image" -lc '
      set -euo pipefail
      if chroot /host /bin/systemctl list-unit-files dune-awakening-db-backup.timer --no-legend --no-pager 2>/dev/null | grep -q "^dune-awakening-db-backup.timer"; then
        timer_enabled="$(chroot /host /bin/systemctl is-enabled dune-awakening-db-backup.timer 2>/dev/null || true)"
        [ -n "$timer_enabled" ] && echo "Systemd timer:   $timer_enabled"
        chroot /host /bin/systemctl list-timers --all dune-awakening-db-backup.timer --no-pager || true
      else
        echo "Systemd timer:   not installed"
      fi
    '
}

auto_backup_enable() {
  local backup_time="${1:-}"
  local retention_days="${2:-}"
  local interval_hours="${3:-}"

  if [ -z "$backup_time" ]; then
    echo "Missing backup time."
    echo "Usage: dune db auto enable <HH:MM>"
    exit 2
  fi

  if ! validate_backup_time "$backup_time"; then
    echo "Invalid backup time: $backup_time"
    echo "Use 24-hour local server time, for example:"
    echo "  dune db auto enable 05:00"
    exit 1
  fi

  load_auto_state

  if [ -n "$retention_days" ]; then
    if [ "$retention_days" != "0" ] && ! validate_positive_integer "$retention_days"; then
      echo "Invalid retention days: $retention_days"
      echo "Use a positive integer number of days, for example:"
      echo "  dune db auto enable 05:00 14"
      echo "Use 0 to disable retention:"
      echo "  dune db auto enable 05:00 0 12"
      exit 1
    fi
  else
    retention_days="${DB_AUTO_BACKUP_RETENTION_DAYS:-0}"
  fi

  if [ -n "$interval_hours" ]; then
    if ! validate_interval_hours "$interval_hours"; then
      echo "Invalid interval hours: $interval_hours"
      echo "Use a whole number from 1 to 168, for example:"
      echo "  dune db auto enable 05:00 14 12"
      exit 1
    fi
  else
    interval_hours="${DB_AUTO_BACKUP_INTERVAL_HOURS:-24}"
  fi

  write_auto_state 1 "$backup_time" "$retention_days" "$interval_hours"

  if ! command -v systemctl >/dev/null 2>&1; then
    if install_auto_units_via_docker_host "$backup_time" "$interval_hours"; then
      echo "Auto DB backups enabled."
      echo "Backup time: $backup_time"
      echo "Interval: every $interval_hours hours"
      echo "Timer: dune-awakening-db-backup.timer"
      return 0
    fi
    echo "Auto DB backup preference saved, but systemctl was not found."
    echo "Saved: $AUTO_STATE_FILE"
    return 0
  fi

  if ! can_manage_systemd_units; then
    if install_auto_units_via_docker_host "$backup_time" "$interval_hours"; then
      echo "Auto DB backups enabled."
      echo "Backup time: $backup_time"
      echo "Interval: every $interval_hours hours"
      echo "Timer: dune-awakening-db-backup.timer"
      return 0
    fi
    echo "Auto DB backup preference saved, but this user cannot install systemd units."
    echo "Saved: $AUTO_STATE_FILE"
    echo "To install the timer, run this command with sudo/root:"
    echo "  runtime/scripts/dune db auto enable $backup_time $retention_days $interval_hours"
    return 0
  fi

  write_auto_units_to "$backup_time" "/etc/systemd/system" "$ROOT_DIR" "$interval_hours"

  systemctl daemon-reload
  systemctl enable --now dune-awakening-db-backup.timer

  echo "Auto DB backups enabled."
  echo "Backup time: $backup_time"
  echo "Interval: every $interval_hours hours"
  if [ "${retention_days:-0}" -gt 0 ] 2>/dev/null; then
    echo "Retention: keep backups from the last $retention_days days"
  else
    echo "Retention: off"
  fi
  echo "Timer: dune-awakening-db-backup.timer"
}

auto_backup_disable() {
  local backup_time
  local retention_days
  local interval_hours

  load_auto_state
  backup_time="${DB_AUTO_BACKUP_TIME:-05:00}"
  retention_days="${DB_AUTO_BACKUP_RETENTION_DAYS:-0}"
  interval_hours="${DB_AUTO_BACKUP_INTERVAL_HOURS:-24}"

  write_auto_state 0 "$backup_time" "$retention_days" "$interval_hours"

  if command -v systemctl >/dev/null 2>&1 && can_manage_systemd_units; then
    systemctl disable --now dune-awakening-db-backup.timer >/dev/null 2>&1 || true
    rm -f "$AUTO_SERVICE_FILE" "$AUTO_TIMER_FILE"
    systemctl daemon-reload
  elif can_manage_host_systemd_with_docker; then
    disable_auto_units_via_docker_host
  fi

  echo "Auto DB backups disabled."
}

auto_backup_status() {
  load_auto_state

  echo "=== Automatic database backups ==="
  if [ "${DB_AUTO_BACKUP_ENABLED:-0}" = "1" ]; then
    echo "Enabled:          true"
  else
    echo "Enabled:          false"
  fi
  echo "Backup time:      ${DB_AUTO_BACKUP_TIME:-05:00}"
  echo "Interval hours:   ${DB_AUTO_BACKUP_INTERVAL_HOURS:-24}"
  if [ "${DB_AUTO_BACKUP_RETENTION_DAYS:-0}" -gt 0 ] 2>/dev/null; then
    echo "Retention:        ${DB_AUTO_BACKUP_RETENTION_DAYS} days"
  else
    echo "Retention:        off"
  fi
  echo "Backup directory: ${DB_AUTO_BACKUP_DIR:-$BACKUP_DIR_DEFAULT}"

  if command -v systemctl >/dev/null 2>&1; then
    echo
    if systemctl list-unit-files dune-awakening-db-backup.timer --no-legend --no-pager 2>/dev/null | grep -q '^dune-awakening-db-backup.timer'; then
      timer_enabled="$(systemctl is-enabled dune-awakening-db-backup.timer 2>/dev/null || true)"
      [ -n "$timer_enabled" ] && echo "Systemd timer:   $timer_enabled"
      systemctl list-timers --all dune-awakening-db-backup.timer --no-pager || true
    else
      echo "Systemd timer:   not installed"
    fi
  else
    echo
    show_auto_timer_status_via_docker_host || echo "Systemd timer:   not installed"
  fi

  echo
  echo "=== Recent database backups ==="
  if [ -d "${DB_AUTO_BACKUP_DIR:-$BACKUP_DIR_DEFAULT}" ]; then
    find "${DB_AUTO_BACKUP_DIR:-$BACKUP_DIR_DEFAULT}" -maxdepth 1 -type f \( -name 'dune-db-*.dump' -o -name 'dune-db-*.sql' -o -name '*.backup' \) -printf '%TY-%Tm-%Td %TH:%TM  %p\n' | sort | tail -n 5 || true
  else
    echo "No backup directory found: ${DB_AUTO_BACKUP_DIR:-$BACKUP_DIR_DEFAULT}"
  fi
}

auto_backup_retention() {
  local value="${1:-}"

  load_auto_state

  case "$value" in
    "")
      echo "Missing retention value."
      echo "Usage: dune db auto retention <days>"
      echo "       dune db auto retention off"
      exit 2
      ;;
    off|OFF|0)
      write_auto_state "${DB_AUTO_BACKUP_ENABLED:-0}" "${DB_AUTO_BACKUP_TIME:-05:00}" 0 "${DB_AUTO_BACKUP_INTERVAL_HOURS:-24}"
      echo "Auto backup retention disabled. Old backups will not be deleted automatically."
      ;;
    *)
      if ! validate_positive_integer "$value"; then
        echo "Invalid retention days: $value"
        echo "Use a positive integer number of days, or: dune db auto retention off"
        exit 1
      fi
      write_auto_state "${DB_AUTO_BACKUP_ENABLED:-0}" "${DB_AUTO_BACKUP_TIME:-05:00}" "$value" "${DB_AUTO_BACKUP_INTERVAL_HOURS:-24}"
      echo "Auto backup retention set to $value days."
      ;;
  esac
}

handle_auto_backup() {
  local sub="${1:-status}"

  case "$sub" in
    enable|on)
      auto_backup_enable "${2:-}" "${3:-}" "${4:-}"
      ;;
    disable|off)
      auto_backup_disable
      ;;
    status)
      auto_backup_status
      ;;
    retention)
      auto_backup_retention "${2:-}"
      ;;
    *)
      echo "Unknown DB auto-backup command: $sub"
      echo "Usage:"
      echo "  dune db auto enable <HH:MM>"
      echo "  dune db auto disable"
      echo "  dune db auto status"
      echo "  dune db auto retention <days>"
      echo "  dune db auto retention off"
      exit 2
      ;;
  esac
}

# --- System backup lock -----------------------------------------------------
# One system backup or restore at a time. A scheduled run that fired during a
# restore would otherwise dump a database that is being replaced. The fd stays
# open for the rest of this process, so the lock is released when it exits.
# 75 is EX_TEMPFAIL: system_auto_run turns it into a logged skip.
# Beside the archive directory, not in it, so that directory only ever holds
# archives and their sidecars; and outside runtime/generated, which is archived.
SYSTEM_BACKUP_LOCK_FILE="runtime/backups/.system-backup.lock"
SYSTEM_BACKUP_LOCK_FD=""
# Plain imports and full restores both replace the database and its guard.
acquire_restore_lock() {
  if ! command -v flock >/dev/null 2>&1; then
    echo "Database restore requires flock. Install util-linux and try again." >&2
    exit 1
  fi
  acquire_system_backup_lock
}

acquire_system_backup_lock() {
  if ! command -v flock >/dev/null 2>&1; then
    echo "Warning: flock is not installed; concurrent system backups and restores are not prevented." >&2
    return 0
  fi
  mkdir -p "$(dirname "$SYSTEM_BACKUP_LOCK_FILE")"
  exec {SYSTEM_BACKUP_LOCK_FD}>>"$SYSTEM_BACKUP_LOCK_FILE"
  chmod 600 "$SYSTEM_BACKUP_LOCK_FILE"
  if [ "$(id -u)" = "0" ]; then
    # Root maintenance must not leave a lock the non-root Console cannot open.
    # shellcheck source=runtime/scripts/host-file-ownership.sh
    source runtime/scripts/host-file-ownership.sh
    dune_set_host_path_owner "$(dirname "$SYSTEM_BACKUP_LOCK_FILE")"
    dune_set_host_path_owner "$SYSTEM_BACKUP_LOCK_FILE"
  fi
  if ! flock -n "$SYSTEM_BACKUP_LOCK_FD"; then
    echo "Another system backup or restore is in progress. Try again when it finishes." >&2
    return 75
  fi
}

# Keeps the newest $keep archives whose sidecar says automatic. Manual, imported
# and sidecar-less archives are never candidates: each may be the only copy of
# the credentials inside it.
prune_automatic_system_backups() {
  local out_dir="${1:-$SYSTEM_BACKUP_DIR_DEFAULT}"
  local keep="${2:-}"
  local removed=0
  local index=0
  local name

  validate_positive_integer "$keep" || return 0
  [ -d "$out_dir" ] || return 0

  while IFS= read -r name; do
    [ -n "$name" ] || continue
    backup_is_automatic "$out_dir/$name" || continue
    index=$((index + 1))
    [ "$index" -gt "$keep" ] || continue
    if delete_system_backup_files_for_name "$name" "$out_dir" >/dev/null 2>&1; then
      removed=$((removed + 1))
    fi
  done < <(iter_valid_system_backup_names "$out_dir" | sort -r)

  [ "$removed" -eq 0 ] || echo "Pruned $removed scheduled system backup(s), keeping the newest $keep."
}

# --- Scheduled system backups ---------------------------------------------
SYSTEM_AUTO_LAST_RUN_FILE="runtime/generated/system-backup-auto-last.env"

load_system_auto_state() {
  SYSTEM_AUTO_ENABLED=0
  SYSTEM_AUTO_TIME="04:30"
  SYSTEM_AUTO_INTERVAL_HOURS=24
  SYSTEM_AUTO_KEEP=7
  SYSTEM_AUTO_INCLUDE_DIAGNOSTIC_LOGS=0
  SYSTEM_AUTO_MODE=""
  SYSTEM_AUTO_ANCHOR_EPOCH=0
  if [ -r "$SYSTEM_AUTO_STATE_FILE" ]; then
    # shellcheck disable=SC1090
    . runtime/scripts/read-settings.sh "$SYSTEM_AUTO_STATE_FILE"
  fi
  validate_backup_time "$SYSTEM_AUTO_TIME" || SYSTEM_AUTO_TIME="04:30"
  validate_interval_hours "$SYSTEM_AUTO_INTERVAL_HOURS" || SYSTEM_AUTO_INTERVAL_HOURS=24
  validate_system_auto_keep "$SYSTEM_AUTO_KEEP" || SYSTEM_AUTO_KEEP=7
  [[ "$SYSTEM_AUTO_INCLUDE_DIAGNOSTIC_LOGS" =~ ^[01]$ ]] || SYSTEM_AUTO_INCLUDE_DIAGNOSTIC_LOGS=0
  if ! [[ "$SYSTEM_AUTO_ANCHOR_EPOCH" =~ ^[1-9][0-9]{0,10}$ ]]; then
    SYSTEM_AUTO_ANCHOR_EPOCH="$(system_auto_initial_epoch "$SYSTEM_AUTO_TIME")"
  fi
}

# First run in local server time; retain this anchor across hourly timer wakes
# and reboots. Non-daily intervals advance by elapsed hours, not calendar days.
system_auto_initial_epoch() {
  local clock="$1" now="${2:-$(date +%s)}" today first attempt
  today="$(date -d "@$now" +%F)"
  for attempt in 1 2 3; do
    # Match systemd's local calendar: skip a clock time that does not exist
    # during the spring-forward gap, rather than normalizing it to a new hour.
    if first="$(date -d "$today $clock" +%s 2>/dev/null)" \
      && [ "$(date -d "@$first" '+%F %H:%M')" = "$today $clock" ] \
      && [ "$first" -ge "$now" ]; then
      printf '%s\n' "$first"
      return 0
    fi
    today="$(date -d "$today 12:00 tomorrow" +%F)" || return 1
  done
  return 1
}

system_auto_next_epoch() {
  local anchor="$1" last="$2" hours="$3" period
  if [ "$last" -lt "$anchor" ]; then
    printf '%s\n' "$anchor"
  elif [ "$hours" -eq 24 ]; then
    # A daily local-clock schedule must keep its clock time across DST.
    system_auto_initial_epoch "$(date -d "@$anchor" +%H:%M)" "$((last + 1))"
  else
    period=$((10#$hours * 3600))
    printf '%s\n' "$((anchor + ((last - anchor) / period + 1) * period))"
  fi
}

load_system_auto_last_run() {
  SYSTEM_AUTO_LAST_RUN_AT=""
  SYSTEM_AUTO_LAST_RUN_EPOCH=0
  SYSTEM_AUTO_LAST_RESULT=""
  SYSTEM_AUTO_LAST_MESSAGE=""
  SYSTEM_AUTO_LAST_ARCHIVE=""
  # shellcheck disable=SC1090
  [ ! -r "$SYSTEM_AUTO_LAST_RUN_FILE" ] || . runtime/scripts/read-settings.sh "$SYSTEM_AUTO_LAST_RUN_FILE"
  [[ "$SYSTEM_AUTO_LAST_RUN_EPOCH" =~ ^[0-9]{1,11}$ ]] || SYSTEM_AUTO_LAST_RUN_EPOCH=0
}

# ExecCondition does this inexpensive host-only check before starting a Docker
# helper. A daily calendar plus OnUnitActiveSec is an OR, so it cannot express
# intervals such as 36 or 168 hours: the daily trigger would run too soon.
system_auto_due() {
  load_system_auto_state
  [ "$SYSTEM_AUTO_ENABLED" = "1" ] || return 1
  load_system_auto_last_run
  local next
  next="$(system_auto_next_epoch "$SYSTEM_AUTO_ANCHOR_EPOCH" "$SYSTEM_AUTO_LAST_RUN_EPOCH" "$SYSTEM_AUTO_INTERVAL_HOURS")"
  [ "$(date +%s)" -ge "$next" ]
}

write_system_auto_state() {
  local tmp_file
  mkdir -p runtime/generated
  tmp_file="${SYSTEM_AUTO_STATE_FILE}.tmp.$$"
  cat > "$tmp_file" <<EOF
SYSTEM_AUTO_ENABLED=$1
SYSTEM_AUTO_TIME=$2
SYSTEM_AUTO_INTERVAL_HOURS=$3
SYSTEM_AUTO_KEEP=$4
SYSTEM_AUTO_MODE=$5
SYSTEM_AUTO_ANCHOR_EPOCH=${6:-$(system_auto_initial_epoch "$2")}
SYSTEM_AUTO_INCLUDE_DIAGNOSTIC_LOGS=$7
EOF
  chmod 644 "$tmp_file" 2>/dev/null || true
  mv -f "$tmp_file" "$SYSTEM_AUTO_STATE_FILE"
}

validate_system_auto_keep() {
  validate_positive_integer "$1" && [ "$1" -le 365 ]
}

# Single-line values only: the file is sourced by status.
record_system_auto_run() {
  local result="$1"
  local message="${2:-}"
  local archive="${3:-}"
  local tmp_file
  mkdir -p runtime/generated
  tmp_file="${SYSTEM_AUTO_LAST_RUN_FILE}.tmp.$$"
  {
    printf 'SYSTEM_AUTO_LAST_RUN_AT=%q\n' "$(date -Iseconds)"
    printf 'SYSTEM_AUTO_LAST_RUN_EPOCH=%s\n' "$(date +%s)"
    printf 'SYSTEM_AUTO_LAST_RESULT=%q\n' "$result"
    printf 'SYSTEM_AUTO_LAST_MESSAGE=%q\n' "$(printf '%s' "$message" | tr '\n' ' ')"
    printf 'SYSTEM_AUTO_LAST_ARCHIVE=%q\n' "$archive"
  } > "$tmp_file"
  chmod 644 "$tmp_file" 2>/dev/null || true
  mv -f "$tmp_file" "$SYSTEM_AUTO_LAST_RUN_FILE"
}

system_auto_service_text() {
  local mode="$1"
  local host_root="$2"
  local uid="$3"
  local gid="$4"
  local socket_gid="$5"
  local image="$6"

  printf '%s\n' \
    "[Unit]" \
    "Description=Dune Awakening scheduled system backup" \
    "Wants=docker.service" \
    "After=network-online.target docker.service" \
    "" \
    "[Service]" \
    "Type=oneshot" \
    "WorkingDirectory=$host_root" \
    "ExecCondition=/usr/bin/env bash $host_root/runtime/scripts/db.sh auto-system due"
  if [ "$mode" = "image" ]; then
    # The console image, not host gpg: the archive format needs GnuPG 2.3+,
    # which older host distributions do not ship. Same container shape as
    # schedule-deferred-reconcile.sh. A leftover container can only exist
    # after a crash, since a oneshot unit never starts twice concurrently.
    # /etc/localtime: archive names carry a local timestamp that pruning sorts
    # on, so the container must use the host's clock, not UTC.
    printf '%s\n' \
      "ExecStartPre=-/usr/bin/env docker rm -f dune-system-backup" \
      "ExecStart=/usr/bin/env docker run --rm --name dune-system-backup --network host --user $uid:$gid --group-add $socket_gid -v $host_root:/repo -v /var/run/docker.sock:/var/run/docker.sock -v /etc/localtime:/etc/localtime:ro -w /repo -e HOME=/tmp/dune-system-backup-home -e DUNE_HOST_REPO_ROOT=$host_root -e DUNE_CONTAINER_REPO_ROOT=/repo -e DUNE_DOCKER_DIR=/repo -e DUNE_HOST_UID=$uid -e DUNE_HOST_GID=$gid -e DOCKER_SOCKET_GID=$socket_gid --entrypoint bash $image -lc \"runtime/scripts/dune db auto-system run\""
  else
    # As the checkout owner, like restart-schedule.sh, so archives and state
    # are not left root-owned for the console to trip over.
    if [ "$uid" != "0" ]; then
      printf '%s\n' "User=$uid" "Group=$gid"
    fi
    printf '%s\n' "ExecStart=$host_root/runtime/scripts/dune db auto-system run"
  fi
}

system_auto_timer_text() {
  local backup_time="$1"
  local interval_hours="$2"

  printf '%s\n' \
    "[Unit]" \
    "Description=Run Dune Awakening scheduled system backup" \
    "" \
    "[Timer]"
  if [ "$interval_hours" = "24" ]; then
    printf '%s\n' "OnCalendar=*-*-* ${backup_time}:00"
  else
    # The condition checks the persisted anchor/last run, including after a
    # missed wake or reboot. Skipped conditions never start the backup helper.
    printf '%s\n' "OnCalendar=*-*-* *:${backup_time#*:}:00"
  fi
  printf '%s\n' \
    "Persistent=true" \
    "Unit=$SYSTEM_AUTO_UNIT.service" \
    "" \
    "[Install]" \
    "WantedBy=timers.target"
}

# Prints "image" when the console image can run the backup, "host" when only
# this host's own gpg can, and fails when neither can produce an archive.
system_auto_execution_mode() {
  if command -v docker >/dev/null 2>&1 && docker image inspect "$(docker_helper_image)" >/dev/null 2>&1; then
    echo image
    return 0
  fi
  if system_backup_encryption_available; then
    echo host
    return 0
  fi
  return 1
}

system_auto_units() {
  local mode="$1"
  local backup_time="$2"
  local interval_hours="$3"
  # The checkout owner, not the caller: `sudo dune db auto-system enable` would
  # otherwise bake uid 0 into the unit.
  local uid="${DUNE_HOST_UID:-$(stat -c '%u' . 2>/dev/null || id -u)}"
  local gid="${DUNE_HOST_GID:-$(stat -c '%g' . 2>/dev/null || id -g)}"
  local socket_gid="${DOCKER_SOCKET_GID:-$(stat -c '%g' /var/run/docker.sock 2>/dev/null || echo 0)}"

  SYSTEM_AUTO_SERVICE_TEXT="$(system_auto_service_text "$mode" "$HOST_ROOT_DIR" "$uid" "$gid" "$socket_gid" "$(docker_helper_image)")"
  SYSTEM_AUTO_TIMER_TEXT="$(system_auto_timer_text "$backup_time" "$interval_hours")"
}

install_system_auto_units() {
  if command -v systemctl >/dev/null 2>&1 && can_manage_systemd_units; then
    printf '%s\n' "$SYSTEM_AUTO_SERVICE_TEXT" > "/etc/systemd/system/$SYSTEM_AUTO_UNIT.service"
    printf '%s\n' "$SYSTEM_AUTO_TIMER_TEXT" > "/etc/systemd/system/$SYSTEM_AUTO_UNIT.timer"
    systemctl daemon-reload
    systemctl enable --now "$SYSTEM_AUTO_UNIT.timer"
    return
  fi
  can_manage_host_systemd_with_docker || return 1
  docker run --rm --user 0:0 --privileged --pid=host --network=host \
    -e "UNIT_NAME=$SYSTEM_AUTO_UNIT" \
    -e "SERVICE_TEXT=$SYSTEM_AUTO_SERVICE_TEXT" \
    -e "TIMER_TEXT=$SYSTEM_AUTO_TIMER_TEXT" \
    -v /:/host \
    --entrypoint bash \
    "$(docker_helper_image)" -lc '
      set -euo pipefail
      d=/host/etc/systemd/system
      mkdir -p "$d"
      printf "%s\n" "$SERVICE_TEXT" > "$d/$UNIT_NAME.service"
      printf "%s\n" "$TIMER_TEXT" > "$d/$UNIT_NAME.timer"
      chroot /host /bin/systemctl daemon-reload
      chroot /host /bin/systemctl enable --now "$UNIT_NAME.timer"
    '
}

remove_system_auto_units() {
  if command -v systemctl >/dev/null 2>&1 && can_manage_systemd_units; then
    systemctl disable --now "$SYSTEM_AUTO_UNIT.timer" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/$SYSTEM_AUTO_UNIT.service" "/etc/systemd/system/$SYSTEM_AUTO_UNIT.timer"
    systemctl daemon-reload
    return
  fi
  can_manage_host_systemd_with_docker || return 1
  docker run --rm --user 0:0 --privileged --pid=host --network=host \
    -e "UNIT_NAME=$SYSTEM_AUTO_UNIT" \
    -v /:/host \
    --entrypoint bash \
    "$(docker_helper_image)" -lc '
      set -euo pipefail
      chroot /host /bin/systemctl disable --now "$UNIT_NAME.timer" >/dev/null 2>&1 || true
      rm -f "/host/etc/systemd/system/$UNIT_NAME.service" "/host/etc/systemd/system/$UNIT_NAME.timer"
      chroot /host /bin/systemctl daemon-reload
    '
}

# Prints the "Systemd timer:" and "Next run:" status lines.
system_auto_timer_info() {
  local next_epoch next_text
  next_epoch="$(system_auto_next_epoch "$SYSTEM_AUTO_ANCHOR_EPOCH" "$SYSTEM_AUTO_LAST_RUN_EPOCH" "$SYSTEM_AUTO_INTERVAL_HOURS")"
  next_text="$(date -d "@$next_epoch" '+%Y-%m-%d %H:%M:%S %Z')"
  local script='
    if systemctl list-unit-files "$UNIT_NAME.timer" --no-legend --no-pager 2>/dev/null | grep -q "^$UNIT_NAME.timer"; then
      echo "Systemd timer:    $(systemctl is-enabled "$UNIT_NAME.timer" 2>/dev/null || echo unknown)"
      echo "Next run:         ${NEXT_RUN_TEXT:-unknown}"
    else
      echo "Systemd timer:    not installed"
      echo "Next run:         -"
    fi
  '
  if command -v systemctl >/dev/null 2>&1; then
    UNIT_NAME="$SYSTEM_AUTO_UNIT" NEXT_RUN_TEXT="$next_text" bash -c "$script"
    return
  fi
  if can_manage_host_systemd_with_docker; then
    docker run --rm --user 0:0 --privileged --pid=host --network=host \
      -e "UNIT_NAME=$SYSTEM_AUTO_UNIT" -e "NEXT_RUN_TEXT=$next_text" -e "SCRIPT=$script" -v /:/host \
      --entrypoint bash "$(docker_helper_image)" -lc 'chroot /host /usr/bin/env UNIT_NAME="$UNIT_NAME" NEXT_RUN_TEXT="$NEXT_RUN_TEXT" bash -c "$SCRIPT"' && return
  fi
  echo "Systemd timer:    unknown"
  echo "Next run:         -"
}

system_auto_enable() {
  local backup_time="${1:-}"
  local interval_hours="${2:-}"
  local keep="${3:-}"
  local include_diagnostics="${4:-}"
  local mode anchor

  load_system_auto_state
  [ -n "$backup_time" ] || { echo "Usage: dune db auto-system enable <HH:MM> [interval-hours] [keep] [include-diagnostic-logs: 0|1]" >&2; exit 2; }
  if ! validate_backup_time "$backup_time"; then
    echo "Invalid backup time: $backup_time (use 24-hour HH:MM)" >&2
    exit 1
  fi
  interval_hours="${interval_hours:-$SYSTEM_AUTO_INTERVAL_HOURS}"
  if ! validate_interval_hours "$interval_hours"; then
    echo "Invalid interval hours: $interval_hours (use 1 to 168)" >&2
    exit 1
  fi
  keep="${keep:-$SYSTEM_AUTO_KEEP}"
  if ! validate_system_auto_keep "$keep"; then
    echo "Invalid keep count: $keep (use 1 to 365)" >&2
    exit 1
  fi
  include_diagnostics="${include_diagnostics:-$SYSTEM_AUTO_INCLUDE_DIAGNOSTIC_LOGS}"
  if ! [[ "$include_diagnostics" =~ ^[01]$ ]]; then
    echo "Include diagnostic logs must be 0 or 1." >&2
    exit 1
  fi
  if [ ! -f "$SYSTEM_BACKUP_PASSPHRASE_FILE_DEFAULT" ]; then
    echo "Save a passphrase first: dune db auto-system passphrase set" >&2
    exit 1
  fi
  if ! mode="$(system_auto_execution_mode)"; then
    echo "Scheduled system backups were not enabled: neither the console image ($(docker_helper_image))" >&2
    echo "nor this host's gpg can write the authenticated archive format (GnuPG 2.3+ required)." >&2
    exit 1
  fi

  system_auto_units "$mode" "$backup_time" "$interval_hours"
  anchor="$SYSTEM_AUTO_ANCHOR_EPOCH"
  if [ "$SYSTEM_AUTO_ENABLED" != "1" ] || [ "$SYSTEM_AUTO_TIME" != "$backup_time" ] || [ "$SYSTEM_AUTO_INTERVAL_HOURS" != "$interval_hours" ]; then
    anchor="$(system_auto_initial_epoch "$backup_time")"
  fi
  write_system_auto_state 1 "$backup_time" "$interval_hours" "$keep" "$mode" "$anchor" "$include_diagnostics"
  if ! install_system_auto_units; then
    write_system_auto_state 0 "$backup_time" "$interval_hours" "$keep" "$mode" "$anchor" "$include_diagnostics"
    echo "Scheduled system backups were not enabled: the systemd timer could not be installed." >&2
    echo "Run this command as root on the host, or from the console with the Docker socket available." >&2
    exit 1
  fi

  echo "Scheduled system backups enabled."
  echo "Backup time: $backup_time"
  echo "Interval: every $interval_hours hours"
  echo "Keep: newest $keep scheduled archives"
  echo "Timer: $SYSTEM_AUTO_UNIT.timer"
}

# Optional policy settings are saved with the schedule off, so the console's
# Save Settings while disabled keeps what was typed.
system_auto_disable() {
  local backup_time="${1:-}"
  local interval_hours="${2:-}"
  local keep="${3:-}"
  local include_diagnostics="${4:-}"

  load_system_auto_state
  backup_time="${backup_time:-$SYSTEM_AUTO_TIME}"
  interval_hours="${interval_hours:-$SYSTEM_AUTO_INTERVAL_HOURS}"
  keep="${keep:-$SYSTEM_AUTO_KEEP}"
  include_diagnostics="${include_diagnostics:-$SYSTEM_AUTO_INCLUDE_DIAGNOSTIC_LOGS}"
  if ! validate_backup_time "$backup_time" || ! validate_interval_hours "$interval_hours" || ! validate_system_auto_keep "$keep"; then
    echo "Invalid schedule: time $backup_time, interval $interval_hours, keep $keep" >&2
    exit 1
  fi
  if ! [[ "$include_diagnostics" =~ ^[01]$ ]]; then
    echo "Include diagnostic logs must be 0 or 1." >&2
    exit 1
  fi
  write_system_auto_state 0 "$backup_time" "$interval_hours" "$keep" "$SYSTEM_AUTO_MODE" "" "$include_diagnostics"
  if ! remove_system_auto_units; then
    echo "Scheduled system backups are disabled, but the timer could not be removed from this context." >&2
    echo "A run that still fires exits without backing up. Remove it as root:" >&2
    echo "  systemctl disable --now $SYSTEM_AUTO_UNIT.timer" >&2
    exit 1
  fi
  echo "Scheduled system backups disabled."
}

system_auto_status() {
  local saved_at
  load_system_auto_state
  load_system_auto_last_run

  echo "=== Scheduled system backups ==="
  if [ "$SYSTEM_AUTO_ENABLED" = "1" ]; then echo "Enabled:          true"; else echo "Enabled:          false"; fi
  echo "Backup time:      $SYSTEM_AUTO_TIME"
  echo "Interval hours:   $SYSTEM_AUTO_INTERVAL_HOURS"
  echo "Keep:             $SYSTEM_AUTO_KEEP"
  echo "Include diagnostic logs: $SYSTEM_AUTO_INCLUDE_DIAGNOSTIC_LOGS"
  if [ -f "$SYSTEM_BACKUP_PASSPHRASE_FILE_DEFAULT" ]; then
    echo "Passphrase:       saved"
    saved_at="$(saved_system_backup_passphrase_set_at || true)"
    echo "Passphrase set:   ${saved_at:-unknown}"
  else
    echo "Passphrase:       not saved"
  fi
  echo "Execution:        ${SYSTEM_AUTO_MODE:-unknown}"
  system_auto_timer_info
  echo "Last run:         ${SYSTEM_AUTO_LAST_RUN_AT:-never}"
  echo "Last result:      ${SYSTEM_AUTO_LAST_RESULT:-none}"
  [ -z "$SYSTEM_AUTO_LAST_MESSAGE" ] || echo "Last message:     $SYSTEM_AUTO_LAST_MESSAGE"
  [ -z "$SYSTEM_AUTO_LAST_ARCHIVE" ] || echo "Last archive:     $SYSTEM_AUTO_LAST_ARCHIVE"
}

system_auto_run() {
  local rc=0
  local archive=""

  load_system_auto_state
  if [ "$SYSTEM_AUTO_ENABLED" != "1" ]; then
    echo "Scheduled system backups are disabled; nothing to do."
    return 0
  fi
  if [ -e "$DB_RESTORE_MAINTENANCE_FILE" ]; then
    record_system_auto_run skipped "A database restore was in progress."
    echo "Skipped: a database restore is in progress."
    return 0
  fi
  if [ ! -f "$SYSTEM_BACKUP_PASSPHRASE_FILE_DEFAULT" ]; then
    record_system_auto_run failed "No saved passphrase."
    echo "Scheduled system backup failed: no saved passphrase. Save one from the console or with: dune db auto-system passphrase set" >&2
    return 1
  fi
  acquire_system_backup_lock || rc=$?
  if [ "$rc" -eq 75 ]; then
    record_system_auto_run skipped "Another system backup or restore was in progress."
    echo "Skipped: another system backup or restore is in progress."
    return 0
  fi
  [ "$rc" -eq 0 ] || return "$rc"

  record_system_auto_run running ""
  # A subshell, because backup_system can `exit` (e.g. Postgres will not start)
  # and the outcome must still be recorded.
  rc=0
  (
    # Never DUNE_SYSTEM_BACKUP_KEEP's prune here: it counts every archive, so an
    # hourly schedule would delete the manual ones. Only the automatic-only
    # prune below runs for a scheduled backup.
    SYSTEM_BACKUP_KEEP_DEFAULT=0
    DB_BACKUP_ORIGIN=automatic \
    DUNE_SYSTEM_BACKUP_INCLUDE_DIAGNOSTIC_LOGS="$SYSTEM_AUTO_INCLUDE_DIAGNOSTIC_LOGS" \
    DUNE_SYSTEM_BACKUP_PASSPHRASE="" \
    DUNE_SYSTEM_BACKUP_PASSPHRASE_FILE="$SYSTEM_BACKUP_PASSPHRASE_FILE_DEFAULT" \
      backup_system "$SYSTEM_BACKUP_DIR_DEFAULT" </dev/null
  ) || rc=$?
  if [ "$rc" -ne 0 ]; then
    record_system_auto_run failed "The system backup exited with status $rc; see the journal for $SYSTEM_AUTO_UNIT.service."
    return "$rc"
  fi
  archive="$(iter_valid_system_backup_names "$SYSTEM_BACKUP_DIR_DEFAULT" | sort -r | head -n 1)"
  prune_automatic_system_backups "$SYSTEM_BACKUP_DIR_DEFAULT" "$SYSTEM_AUTO_KEEP"
  record_system_auto_run success "" "$archive"
}

validate_system_backup_passphrase_strength() {
  local value="$1"
  local distinct
  if [ "${#value}" -lt 12 ] || [ "${#value}" -gt 1024 ]; then
    echo "The passphrase must be 12 to 1024 characters." >&2
    return 1
  fi
  case "$value" in
    *$'\n'*|*$'\r'*) echo "The passphrase cannot contain line breaks." >&2; return 1 ;;
  esac
  distinct="$(printf '%s' "$value" | fold -w1 | sort -u | wc -l | tr -d '[:space:]')"
  if [ "$distinct" -lt 5 ]; then
    echo "The passphrase must use at least 5 different characters." >&2
    return 1
  fi
}

system_auto_passphrase_set() {
  local first=""
  local second=""
  local tmp_file
  local meta_tmp

  if [ -t 0 ]; then
    read -r -s -p "Passphrase for scheduled system backups: " first
    echo >&2
    read -r -s -p "Confirm passphrase: " second
    echo >&2
    if [ "$first" != "$second" ]; then
      echo "Passphrases did not match. Nothing was saved." >&2
      return 1
    fi
  else
    IFS= read -r first || true
  fi
  validate_system_backup_passphrase_strength "$first" || return 1
  # Not while a backup is mid-run: it has already read the old passphrase.
  acquire_system_backup_lock || return $?

  (
    umask 077
    mkdir -p "$SYSTEM_BACKUP_PASSPHRASE_DIR"
    chmod 700 "$SYSTEM_BACKUP_PASSPHRASE_DIR"
    tmp_file="$(mktemp "$SYSTEM_BACKUP_PASSPHRASE_DIR/.passphrase.XXXXXX")"
    printf '%s' "$first" > "$tmp_file"
    chmod 600 "$tmp_file"
    mv -f -- "$tmp_file" "$SYSTEM_BACKUP_PASSPHRASE_FILE_DEFAULT"
    meta_tmp="$(mktemp "$SYSTEM_BACKUP_PASSPHRASE_DIR/.passphrase-meta.XXXXXX")"
    printf '{"savedAt":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$meta_tmp"
    chmod 600 "$meta_tmp"
    mv -f -- "$meta_tmp" "$SYSTEM_BACKUP_PASSPHRASE_META_DEFAULT"
    # `sudo dune db auto-system ...` is the likely way in; a root-owned key is
    # unreadable to the console and to the timer, which run as the checkout owner.
    if [ "$(id -u)" = "0" ]; then
      chown "$(stat -c '%u:%g' .)" "$SYSTEM_BACKUP_PASSPHRASE_DIR" \
        "$SYSTEM_BACKUP_PASSPHRASE_FILE_DEFAULT" "$SYSTEM_BACKUP_PASSPHRASE_META_DEFAULT"
    fi
  )
  echo "Passphrase saved for scheduled system backups."
  echo "Archives made from now on need this passphrase; older ones still need the one they were made with."
}

system_auto_passphrase_remove() {
  load_system_auto_state
  if [ "$SYSTEM_AUTO_ENABLED" = "1" ]; then
    echo "Disable scheduled system backups before removing the saved passphrase." >&2
    return 1
  fi
  acquire_system_backup_lock || return $?
  rm -f -- "$SYSTEM_BACKUP_PASSPHRASE_FILE_DEFAULT" "$SYSTEM_BACKUP_PASSPHRASE_META_DEFAULT"
  echo "Saved passphrase removed."
}

handle_system_auto_backup() {
  local sub="${1:-status}"
  case "$sub" in
    enable|on) system_auto_enable "${2:-}" "${3:-}" "${4:-}" "${5:-}" ;;
    disable|off) system_auto_disable "${2:-}" "${3:-}" "${4:-}" "${5:-}" ;;
    status) system_auto_status ;;
    run) system_auto_run ;;
    due) system_auto_due ;;
    units)
      # Prints what enable would install, for a manual install or a review.
      load_system_auto_state
      system_auto_units "$(system_auto_execution_mode || echo host)" "${2:-$SYSTEM_AUTO_TIME}" "${3:-$SYSTEM_AUTO_INTERVAL_HOURS}"
      printf '# %s.service\n%s\n\n# %s.timer\n%s\n' "$SYSTEM_AUTO_UNIT" "$SYSTEM_AUTO_SERVICE_TEXT" "$SYSTEM_AUTO_UNIT" "$SYSTEM_AUTO_TIMER_TEXT"
      ;;
    passphrase)
      case "${2:-}" in
        set) system_auto_passphrase_set ;;
        remove) system_auto_passphrase_remove ;;
        *) echo "Usage: dune db auto-system passphrase set|remove" >&2; exit 2 ;;
      esac
      ;;
    *)
      echo "Unknown scheduled system backup command: $sub" >&2
      echo "Usage: dune db auto-system enable <HH:MM> [interval-hours] [keep] | disable | status | run | units | passphrase set|remove" >&2
      exit 2
      ;;
  esac
}

system_restore_args_are_dry_run() {
  local arg
  for arg in "$@"; do
    [ "$arg" != "--dry-run" ] || return 0
  done
  return 1
}

cmd="${1:-help}"

case "$cmd" in
  backup)
    backup_db "${2:-$BACKUP_DIR_DEFAULT}"
    ;;
  backup-system)
    acquire_system_backup_lock || exit $?
    backup_system "${2:-$SYSTEM_BACKUP_DIR_DEFAULT}"
    ;;
  list)
    list_backups "${2:-$BACKUP_DIR_DEFAULT}"
    ;;
  list-system)
    list_system_backups "${2:-$SYSTEM_BACKUP_DIR_DEFAULT}"
    ;;
  restore-system)
    # A preview only decrypts into a private staging dir, so it can run beside
    # a backup; an apply cannot.
    if ! system_restore_args_are_dry_run "${@:3}"; then
      acquire_restore_lock
    fi
    restore_system "${2:-}" "${@:3}"
    ;;
  delete-system)
    shift || true
    delete_system_backup "$@"
    ;;
  status)
    status_db
    ;;
  health)
    health_db
    ;;
  import|restore)
    acquire_restore_lock
    shift || true
    import_db "$@"
    ;;
  transfer)
    shift || true
    transfer_command "$@"
    ;;
  delete)
    shift || true
    delete_backup "$@"
    ;;
  auto)
    handle_auto_backup "${2:-status}" "${3:-}" "${4:-}" "${5:-}"
    ;;
  auto-system)
    handle_system_auto_backup "${2:-status}" "${3:-}" "${4:-}" "${5:-}" "${6:-}"
    ;;
  help|--help|-h)
    usage
    ;;
  *)
    echo "Unknown db command: $cmd"
    usage
    exit 2
    ;;
esac
