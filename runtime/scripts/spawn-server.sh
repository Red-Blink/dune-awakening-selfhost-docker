#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

# shellcheck source=runtime/scripts/lib/postgres.sh
source runtime/scripts/lib/postgres.sh

usage() {
  cat <<'EOF'
Usage:
  dune spawn <map-name|partition-id> [--force]

Examples:
  dune spawn DeepDesert_1
  dune spawn SH_Arrakeen
  dune spawn 30

Notes:
  - Picks the first unassigned partition for a map.
  - Dynamic ports are derived from the configured UserEngine Port and IGWPort values.
EOF
}

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ] || [ $# -lt 1 ]; then
  usage
  exit 0
fi

TARGET="$1"
FORCE=0
if [ "${2:-}" = "--force" ]; then
  FORCE=1
elif [ -n "${2:-}" ]; then
  usage
  exit 2
fi

[ -f .env ] && . runtime/scripts/read-settings.sh .env
[ -r runtime/generated/battlegroup.env ] && . runtime/scripts/read-settings.sh runtime/generated/battlegroup.env
[ -r runtime/generated/image-tags.env ] && . runtime/scripts/read-settings.sh runtime/generated/image-tags.env
source runtime/scripts/host-paths.sh
source runtime/scripts/runtime-env.sh
source runtime/scripts/image-tags.sh
source runtime/scripts/sietch-login-password-args.sh
source runtime/scripts/fake-k8s-serviceaccount.sh
# shellcheck source=runtime/scripts/lib/game-container.sh
source runtime/scripts/lib/game-container.sh
# shellcheck source=runtime/scripts/lib/map-allocation.sh
source runtime/scripts/lib/map-allocation.sh


TOKEN_FILE="runtime/secrets/funcom-token.txt"
RMQ_SECRET_FILE="runtime/secrets/rmq-http-token-auth-secret.txt"
FLS_APIKEY_FILE="runtime/secrets/fls-apikey.txt"

for f in "$TOKEN_FILE" "$RMQ_SECRET_FILE" "$FLS_APIKEY_FILE"; do
  if [ ! -f "$f" ]; then
    echo "Missing required secret file: $f"
    exit 1
  fi
done

FUNCOM_TOKEN="$(tr -d '\r\n' < "$TOKEN_FILE")"
RMQ_HTTP_TOKEN_AUTH_SECRET="$(tr -d '\r\n' < "$RMQ_SECRET_FILE")"
FLS_APIKEY="$(tr -d '\r\n' < "$FLS_APIKEY_FILE")"

SERVER_LOGIN_PASSWORD_SECRET="$(resolve_server_login_password_secret)"
USERNAME_SERVER_LOGIN_SECRET="$(resolve_username_server_login_secret)"
LOGIN_PASSWORD_SKEW_SECONDS="$(resolve_login_password_skew_seconds)"

SERVER_TITLE="$(resolve_server_title)"
SERVER_REGION="$(resolve_server_region)"
SERVER_IP="$(resolve_server_ip)"
BATTLEGROUP_ID="$(resolve_battlegroup_id)"
DUNE_DB_PASSWORD="${DUNE_DB_PASSWORD:-dune}"
CLIENT_PORT_BASE="$(resolve_client_port_base)"
IGW_PORT_BASE="$(resolve_igw_port_base)"
POSTGRES_PORT="$(resolve_postgres_port)"
RMQ_ADMIN_PORT="$(resolve_rmq_admin_port)"
RMQ_GAME_PORT="$(resolve_rmq_game_port)"
DIRECTOR_PORT="$(resolve_director_port)"
MULTIHOME_IP="$(resolve_bind_ip)"
RMQ_GAME_HOST="$(resolve_rmq_game_host)"
RMQ_ADMIN_HOST="$(resolve_rmq_admin_host)"
mapfile -t GAME_EXTERNAL_ADDRESS_ENV < <(game_external_address_override_env_args)
validate_game_external_address_override_env_args "${GAME_EXTERNAL_ADDRESS_ENV[@]}"
PORT_RESERVATION_FILE="runtime/generated/spawn-port-reservations.tsv"
PORT_LOCK_FILE="runtime/generated/spawn-port-reservations.lock"
SPAWN_SUCCESS=0
PORTS_RESERVED=0
PORT_LOCK_HELD=0
PORT_RESERVATIONS_CLEANED=0

if ! docker ps --format '{{.Names}}' | grep -qx dune-postgres; then
  echo "dune-postgres is not running."
  exit 1
fi

container_name_for_map_partition() {
  local map="$1"
  local partition_id="$2"
  local safe_name

  safe_name="$(echo "$map-$partition_id" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/-/g; s/--*/-/g; s/^-//; s/-$//')"
  printf 'dune-server-%s\n' "$safe_name"
}

rebuild_port_reservation_file() {
  local output_path="$1"
  local rows partition_id map game_port igw_port container_name

  : >"$output_path"
  rows="$(dune_psql -At -F '|' -c "
    select
      wp.partition_id,
      wp.map,
      coalesce(fs.game_port::text, ''),
      coalesce(fs.igw_port::text, '')
    from dune.world_partition wp
    left join dune.farm_state fs on fs.server_id = wp.server_id
    where coalesce(wp.server_id, '') <> ''
      and coalesce(fs.game_port::text, '') <> ''
      and coalesce(fs.igw_port::text, '') <> ''
    order by wp.partition_id;
  " 2>/dev/null || true)"

  [ -n "$rows" ] || return 0

  while IFS='|' read -r partition_id map game_port igw_port; do
    [ -n "${partition_id:-}" ] || continue
    [ -n "${map:-}" ] || continue
    [ -n "${game_port:-}" ] || continue
    [ -n "${igw_port:-}" ] || continue
    container_name="$(container_name_for_map_partition "$map" "$partition_id")"
    printf '%s\t%s\t%s\n' "$container_name" "$game_port" "$igw_port" >>"$output_path"
  done <<< "$rows"
}

ensure_runtime_state_file() {
  local path="$1"
  local label="$2"
  local dir base tmp

  dir="$(dirname "$path")"
  base="$(basename "$path")"
  mkdir -p "$dir"

  if [ ! -e "$path" ]; then
    umask 0002
    : >"$path"
    chmod 664 "$path" 2>/dev/null || true
    return 0
  fi

  if [ -r "$path" ] && [ -w "$path" ]; then
    chmod 664 "$path" 2>/dev/null || true
    return 0
  fi

  tmp="$(mktemp "$dir/.${base}.tmp.XXXXXX")"
  chmod 664 "$tmp" 2>/dev/null || true

  if [ -r "$path" ]; then
    cat "$path" >"$tmp"
  else
    rebuild_port_reservation_file "$tmp"
  fi

  mv -f "$tmp" "$path"
  chmod 664 "$path" 2>/dev/null || true
}

release_port_reservation() {
  local container_name="$1"
  local tmp

  [ -f "$PORT_RESERVATION_FILE" ] || return 0
  tmp="$(mktemp "$(dirname "$PORT_RESERVATION_FILE")/.spawn-ports.XXXXXX")"
  awk -F '\t' -v target="$container_name" '$1 != target { print }' "$PORT_RESERVATION_FILE" >"$tmp"
  dune_set_host_path_owner "$tmp"
  mv "$tmp" "$PORT_RESERVATION_FILE"
}

cleanup_port_reservations() {
  local tmp line container_name containers

  mkdir -p runtime/generated
  [ -f "$PORT_RESERVATION_FILE" ] || return 0

  containers="$(docker ps -a --format '{{.Names}}')"
  tmp="$(mktemp "$(dirname "$PORT_RESERVATION_FILE")/.spawn-ports.XXXXXX")"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    container_name="$(printf '%s' "$line" | cut -f1)"
    if printf '%s\n' "$containers" | grep -Fxq "$container_name"; then
      printf '%s\n' "$line" >>"$tmp"
    fi
  done <"$PORT_RESERVATION_FILE"
  dune_set_host_path_owner "$tmp"
  mv "$tmp" "$PORT_RESERVATION_FILE"
  PORT_RESERVATIONS_CLEANED=1
}

reservation_has_port() {
  local port="$1"

  [ -f "$PORT_RESERVATION_FILE" ] || return 1
  awk -F '\t' -v target="$port" '
    $2 == target || $3 == target { found = 1; exit }
    END { exit(found ? 0 : 1) }
  ' "$PORT_RESERVATION_FILE"
}

reserve_port_pair() {
  local container_name="$1"
  local game_port="$2"
  local igw_port="$3"

  mkdir -p runtime/generated
  release_port_reservation "$container_name"
  printf '%s\t%s\t%s\n' "$container_name" "$game_port" "$igw_port" >>"$PORT_RESERVATION_FILE"
  PORTS_RESERVED=1
}

spawn_cleanup() {
  local rc=$?
  # A start that got as far as `docker run` and then failed is worth knowing
  # about (webhooks report it); earlier refusals (disabled map, busy lock) are not.
  if [ "$SPAWN_SUCCESS" -ne 1 ] && [ "${DOCKER_RUN_ATTEMPTED:-0}" = "1" ] && [ "$rc" -ne 0 ]; then
    runtime/scripts/map-instance-history.sh record start-failed "${MAP_NAME:-}" "${PARTITION_ID:-}" "${LABEL:-}" \
      "${DUNE_MAP_EVENT_SOURCE:-Runtime}" "Start failed (exit $rc)" >/dev/null 2>&1 || true
  fi
  if [ "$SPAWN_SUCCESS" -eq 1 ] || [ "$PORTS_RESERVED" -eq 0 ]; then
    return 0
  fi
  [ -n "${CONTAINER_NAME:-}" ] || return 0
  # Every reservation mutation uses the same lock, including a failed start
  # after the initial allocation lock was released.
  if [ "$PORT_LOCK_HELD" -eq 0 ]; then
    exec 9>>"$PORT_LOCK_FILE"
    flock 9
  fi
  local containers
  if containers="$(docker ps -a --format '{{.Names}}')"; then
    if ! grep -Fxq "$CONTAINER_NAME" <<<"$containers"; then
      release_port_reservation "$CONTAINER_NAME"
    fi
  fi
  flock -u 9 || true
  exec 9>&-
  PORT_LOCK_HELD=0
}

trap spawn_cleanup EXIT

purge_stale_farm_rows_for_map() {
  local map="$1"
  local safe_map
  safe_map="${map//\'/\'\'}"

  dune_psql -v ON_ERROR_STOP=1 -c "
begin;
delete from dune.farm_state fs
where fs.map = '$safe_map'
  and coalesce(fs.alive, false) = false
  and fs.server_id not in (
    select server_id
    from dune.world_partition
    where server_id is not null
  );
commit;
" >/dev/null
}

clear_dead_partition_assignment() {
  dune_release_dead_assignment "$MAP_NAME" "$1" "$2"
}

# Selection happens before the partition lock. A competing launch can finish
# before we get the lock, or be running without having bound a server ID yet.
partition_available_for_spawn() {
  local partition="$1" map="$2" available
  dune_partition_container_absent "$map" "$partition" || return 1
  available="$(DUNE_PSQL_TIMEOUT_SECONDS=10 psql_value "
    select partition_id from dune.world_partition
    where partition_id = $partition and map = '$map'
      and blocked is false and coalesce(server_id, '') = '';
  ")" || return 1
  [ "$available" = "$partition" ]
}

bind_partition_to_live_server() {
  local partition_id="$1"
  local map_name="$2"
  local game_port="$3"
  local igw_port="$4"
  local tries="${5:-30}"
  local sleep_seconds="${6:-2}"
  local live_server_id="" i

  [ -n "$partition_id" ] || return 1
  [ -n "$map_name" ] || return 1
  [ -n "$game_port" ] || return 1
  [ -n "$igw_port" ] || return 1

  for i in $(seq 1 "$tries"); do
    live_server_id="$(psql_value "
      select coalesce(server_id, '')
      from dune.farm_state
      where map = '${map_name//\'/\'\'}'
        and game_port = $game_port
        and igw_port = $igw_port
        and coalesce(alive, false) = true
      order by ready desc, server_id
      limit 1;
    " | tr -d '\r[:space:]')"

    if [ -n "$live_server_id" ]; then
      if live_server_id="$(dune_psql -Atq -v ON_ERROR_STOP=1 -c "
begin;
set local lock_timeout = '5s';
lock table dune.world_partition in share row exclusive mode;
update dune.world_partition wp
set server_id = '$live_server_id'
where wp.partition_id = $partition_id
  and wp.map = '${map_name//\'/\'\'}'
  and (coalesce(wp.server_id, '') = '' or wp.server_id = '$live_server_id')
  and not exists (
    select 1 from dune.world_partition assigned
    where assigned.server_id = '$live_server_id'
      and assigned.map = wp.map
      and assigned.partition_id <> wp.partition_id
  )
returning wp.server_id;
commit;
" )" && [ -n "$live_server_id" ]; then
        printf '%s' "$live_server_id"
        return 0
      fi
    fi

    sleep "$sleep_seconds"
  done

  return 1
}

if [[ "$TARGET" =~ ^[0-9]+$ ]]; then
  ROW="$(psql_value "
    select partition_id || '|' || map || '|' || dimension_index || '|' || coalesce(label,'') || '|' || coalesce(server_id,'')
    from dune.world_partition
    where partition_id = $TARGET
    limit 1;
  ")"
else
  SAFE_TARGET="${TARGET//\'/\'\'}"
  ROW="$(psql_value "
    select partition_id || '|' || map || '|' || dimension_index || '|' || coalesce(label,'') || '|' || coalesce(server_id,'')
    from dune.world_partition
    where lower(map) = lower('$SAFE_TARGET')
      and coalesce(server_id,'') = ''
      and blocked = false
    order by partition_id
    limit 1;
  ")"

  if [ -z "$ROW" ]; then
    ROW="$(psql_value "
      select partition_id || '|' || map || '|' || dimension_index || '|' || coalesce(label,'') || '|' || coalesce(server_id,'')
      from dune.world_partition wp
      where lower(map) = lower('$SAFE_TARGET') and blocked is false
        and not exists (
          select 1 from dune.farm_state fs
          where fs.server_id = wp.server_id and fs.alive is not false
        )
      order by partition_id
      limit 1;
    ")"
  fi
fi

if [ -z "$ROW" ]; then
  echo "No available map or partition found for: $TARGET"
  exit 1
fi

IFS='|' read -r PARTITION_ID MAP_NAME DIMENSION_INDEX LABEL ASSIGNED_SERVER <<< "$ROW"
if [ -f runtime/generated/experimental-tanks.json ]; then
  python3 runtime/scripts/experimental_tanks.py launch-guard "$MAP_NAME"
fi
IMAGE="$(resolve_game_server_image "$MAP_NAME")"

mkdir -p runtime/generated
PARTITION_SPAWN_LOCK_FILE="runtime/generated/spawn-partition-${PARTITION_ID}.lock"
exec 7>"$PARTITION_SPAWN_LOCK_FILE"
if ! flock -n 7; then
  echo "Spawn already in progress for partition $PARTITION_ID ($MAP_NAME / $LABEL)."
  exit 0
fi

if [ "$FORCE" != "1" ] && runtime/scripts/map-modes.sh is-disabled "$MAP_NAME" >/dev/null 2>&1; then
  echo "Refusing to spawn disabled map: $MAP_NAME"
  echo "Set the map mode to Dynamic, Overmap Active, or Always On first."
  exit 1
fi

if [ -n "$ASSIGNED_SERVER" ]; then
  if clear_dead_partition_assignment "$PARTITION_ID" "$ASSIGNED_SERVER"; then
    ASSIGNED_SERVER=""
  else
    echo "Partition $PARTITION_ID ($MAP_NAME / $LABEL) is already assigned to server: $ASSIGNED_SERVER"
    exit 1
  fi
fi

if [ "$FORCE" != 1 ] && ! partition_available_for_spawn "$PARTITION_ID" "$MAP_NAME"; then
  echo "Partition $PARTITION_ID is blocked, already in use, or could not be verified." >&2
  exit 1
fi

safe_name="$(echo "$MAP_NAME-$PARTITION_ID" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/-/g; s/--*/-/g; s/^-//; s/-$//')"
CONTAINER_NAME="dune-server-${safe_name}"

FAKE_K8S_SERVICEACCOUNT_DIR="$(fake_k8s_serviceaccount_dir "$safe_name")"

MEMORY="$(effective_memory_for_map "$MAP_NAME" "$PARTITION_ID")"
mapfile -t SIETCH_RUNTIME_ARGS < <(runtime/scripts/sietches.sh runtime-args "$MAP_NAME" "$PARTITION_ID" 2>/dev/null || true)
mapfile -t LOG_RUNTIME_ARGS < <(full_stdout_log_args)

# GHSA-fc89-h24v-6j3x (issue #252): move ServerLoginPassword/ServerPassword
# from docker run positional arguments to environment variables -- see
# sietch-login-password-args.sh for the full rationale and the shared
# implementation used identically by all three launcher scripts.
declare -a SIETCH_LOGIN_PASSWORD_ARGS
declare -a SIETCH_RUNTIME_ARGS_FILTERED
sietch_login_password_docker_args SIETCH_RUNTIME_ARGS SIETCH_LOGIN_PASSWORD_ARGS SIETCH_RUNTIME_ARGS_FILTERED
SIETCH_RUNTIME_ARGS=("${SIETCH_RUNTIME_ARGS_FILTERED[@]}")

if [ "$MAP_NAME" = "Survival_1" ]; then
  if [ "$DIMENSION_INDEX" -eq 0 ]; then
    SERVER_INDEX=1
  else
    SERVER_INDEX="$((DIMENSION_INDEX + 2))"
  fi
else
  SERVER_INDEX="$PARTITION_ID"
fi


port_is_free() {
  local port="$1"
  local db_in_use

  if [ "$PORT_RESERVATIONS_CLEANED" -eq 0 ]; then
    cleanup_port_reservations
  fi

  db_in_use="$(psql_value "
    select count(*)
    from dune.farm_state
    where coalesce(alive, false) = true
      and (
        game_port = $port
        or igw_port = $port
      );
  " | tr -d '[:space:]')"

  if [ "${db_in_use:-0}" != "0" ]; then
    return 1
  fi

  if reservation_has_port "$port"; then
    return 1
  fi

  local sockets
  sockets="$(ss -lnup 2>/dev/null || true)"
  ! grep -q ":$port " <<<"$sockets"
}

pick_port() {
  local start="$1"
  local end="$2"
  local p
  for p in $(seq "$start" "$end"); do
    if port_is_free "$p"; then
      echo "$p"
      return 0
    fi
  done
  return 1
}

survival_reserved_dimensions() {
  python3 <<'PY'
import json
from pathlib import Path

config_path = Path("runtime/generated/sietch-config.json")
count = 1

if config_path.exists():
    try:
        config = json.loads(config_path.read_text())
        count = int(config.get("maps", {}).get("Survival_1", {}).get("max_dimensions") or 1)
    except Exception:
        count = 1

if count < 1:
    count = 1

print(count)
PY
}

mkdir -p runtime/game/artifacts
mkdir -p runtime/container
purge_stale_farm_rows_for_map "$MAP_NAME"
runtime/scripts/network-addresses.sh reconcile >/dev/null 2>&1 || true
prepare_fake_k8s_serviceaccount "$FAKE_K8S_SERVICEACCOUNT_DIR" "funcom-seabass-$BATTLEGROUP_ID"
ensure_host_latency_tuned
mapfile -t MEMORY_SWAP_ARGS < <(memory_swap_docker_args "$MEMORY")
mapfile -t GAME_CONTAINER_SECURITY_ARGS < <(game_container_security_args)
GAME_SECRET_ENV_FILE="$(prepare_game_container_secret_file "$safe_name")"

# Reserve only after the independent preparation work, and retain the lock
# until Docker has created the container visible to reservation cleanup.
ensure_runtime_state_file "$PORT_LOCK_FILE" "spawn port reservation lock"
exec 9>>"$PORT_LOCK_FILE"
flock 9
PORT_LOCK_HELD=1
ensure_runtime_state_file "$PORT_RESERVATION_FILE" "spawn port reservation state"
cleanup_port_reservations
release_port_reservation "$CONTAINER_NAME"

PORT_POOL_OFFSET="$(world_port_pool_offset "$CLIENT_PORT_BASE" "$IGW_PORT_BASE")" || exit 1
if [ "$MAP_NAME" = "Survival_1" ]; then
  GAME_PORT="$((CLIENT_PORT_BASE + 1 + DIMENSION_INDEX))"
  if [ "$DIMENSION_INDEX" -eq 0 ]; then
    IGW_PORT="$IGW_PORT_BASE"
  else
    IGW_PORT="$((IGW_PORT_BASE + 1 + DIMENSION_INDEX))"
  fi

  if [ "$GAME_PORT" -gt "$((CLIENT_PORT_BASE + PORT_POOL_OFFSET))" ] || [ "$IGW_PORT" -gt "$((IGW_PORT_BASE + PORT_POOL_OFFSET))" ]; then
    echo "The configured game and IGW port ranges are too small for this Survival_1 dimension."
    exit 1
  fi
  if ! port_is_free "$GAME_PORT" || ! port_is_free "$IGW_PORT"; then
    echo "Required Survival_1 dynamic UDP ports are already in use."
    echo "Expected game port: $GAME_PORT"
    echo "Expected igw port:  $IGW_PORT"
    exit 1
  fi
else
  RESERVED_SURVIVAL_DIMS="$(survival_reserved_dimensions)"
  game_start="$((CLIENT_PORT_BASE + 1 + RESERVED_SURVIVAL_DIMS))"
  game_end="$((CLIENT_PORT_BASE + PORT_POOL_OFFSET))"
  igw_start="$((IGW_PORT_BASE + 1 + RESERVED_SURVIVAL_DIMS))"
  igw_end="$((IGW_PORT_BASE + PORT_POOL_OFFSET))"
  GAME_PORT="$(pick_port "$game_start" "$game_end" || true)"
  IGW_PORT="$(pick_port "$igw_start" "$igw_end" || true)"

  if [ -z "$GAME_PORT" ] || [ -z "$IGW_PORT" ]; then
    echo "Could not find free UDP ports."
    echo "Game port range checked: ${game_start}-${game_end}"
    echo "IGW port range checked: ${igw_start}-${igw_end}"
    echo "Each running map needs one free game UDP port and one free IGW UDP port. Check the port allocation and configured network ranges."
    exit 1
  fi
fi

reserve_port_pair "$CONTAINER_NAME" "$GAME_PORT" "$IGW_PORT"

echo "Spawning dedicated server:"
echo "  map:        $MAP_NAME"
echo "  partition:  $PARTITION_ID"
echo "  dimension:  $DIMENSION_INDEX"
echo "  label:      $LABEL"
echo "  memory:     $MEMORY"
echo "  server idx: $SERVER_INDEX"
echo "  game port:  $GAME_PORT"
echo "  igw port:   $IGW_PORT"
echo "  container:  $CONTAINER_NAME"
echo

remove_existing_game_container "$CONTAINER_NAME"
runtime/scripts/repair-map-settings-permissions.sh "$safe_name"
python3 runtime/scripts/usersettings.py materialize "$MAP_NAME" "$PWD/runtime/game/$safe_name/Saved" "$PARTITION_ID"

DOCKER_RUN_ATTEMPTED=1
docker run -d \
  "${DUNE_DOCKER_LOG_ARGS[@]}" \
  --name "$CONTAINER_NAME" \
  --network host \
  --restart unless-stopped \
  "${GAME_CONTAINER_SECURITY_ARGS[@]}" \
  --memory "$MEMORY" \
  "${MEMORY_SWAP_ARGS[@]}" \
  --memory-reservation "$MEMORY" \
  -v "$(host_path "$PWD/runtime/game/$safe_name/Saved"):/home/dune/server/DuneSandbox/Saved" \
  -v "$(host_path "$PWD/runtime/game/artifacts"):/home/dune/artifacts" \
  -v "$(host_path "$PWD/runtime/container"):/opt/dune-local:ro" \
  -v "$(host_path "$FAKE_K8S_SERVICEACCOUNT_DIR"):/run/secrets/kubernetes.io/serviceaccount:ro" \
  -v "$(host_path "$GAME_SECRET_ENV_FILE"):/run/secrets/dune-game-env:ro" \
  -e "POD_UID=docker-$safe_name" \
  -e "POD_NAME=${BATTLEGROUP_ID}-sg-${safe_name}-pod-${PARTITION_ID}" \
  -e "POD_IP=$MULTIHOME_IP" \
  "${GAME_EXTERNAL_ADDRESS_ENV[@]}" \
  -e "NODE_NAME=$(hostname)" \
  -e "SERVER_INDEX=$SERVER_INDEX" \
  -e "FARM_NAME=$BATTLEGROUP_ID" \
  -e "BATTLEGROUP_NAME=$BATTLEGROUP_ID" \
  -e "BATTLEGROUP=$BATTLEGROUP_ID" \
  -e "BATTLEGROUP_DISPLAY_NAME=$BATTLEGROUP_ID" \
  -e "BATTLEGROUP_TITLE=$SERVER_TITLE" \
  -e "DUNE_ENABLE_CONTAINER_SSH=${DUNE_ENABLE_CONTAINER_SSH:-1}" \
  -e "FC_CRASHREPORTER_LOGS=/home/dune/server/DuneSandbox/Saved/CrashReporterLogs" \
  -e "FuncomLiveServices__RmqTlsEnabled=true" \
  "${SIETCH_LOGIN_PASSWORD_ARGS[@]}" \
  "$IMAGE" \
  /opt/dune-local/run-server.sh \
  "$MAP_NAME" \
  "-FarmRegion=$SERVER_REGION" \
  "-ini:engine:[FuncomLiveServices]:ServiceAuthToken=$FUNCOM_TOKEN" \
  -RMQGameTlsEnabled=true \
  "ServerName=$BATTLEGROUP_ID" \
  "-MultiHome=$MULTIHOME_IP" \
  -DatabaseName=dune \
  "-DatabaseHost=127.0.0.1:${POSTGRES_PORT}" \
  -DatabaseUser=dune \
  "-DatabasePassword=$DUNE_DB_PASSWORD" \
  "-PartitionIndex=$PARTITION_ID" \
  "-ini:engine:[URL]:Port=$GAME_PORT" \
  "-ini:engine:[URL]:IGWPort=$IGW_PORT" \
  "-battlegroup-director-url=127.0.0.1:${DIRECTOR_PORT}" \
  "--RMQGameHostname=$RMQ_GAME_HOST" \
  "--RMQGamePort=${RMQ_GAME_PORT}" \
  "--RMQAdminHostname=$RMQ_ADMIN_HOST" \
  "--RMQAdminPort=${RMQ_ADMIN_PORT}" \
  "${SIETCH_RUNTIME_ARGS[@]}" \
  "${LOG_RUNTIME_ARGS[@]}"

flock -u 9 || true
exec 9>&-
PORT_LOCK_HELD=0

prune_legacy_fake_k8s_serviceaccounts

sleep 1

docker ps --filter "name=$CONTAINER_NAME" --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"

echo
echo "Watch logs with:"
echo "  docker logs -f $CONTAINER_NAME"

if live_server_id="$(bind_partition_to_live_server "$PARTITION_ID" "$MAP_NAME" "$GAME_PORT" "$IGW_PORT" 34 1)"; then
  echo "Bound partition $PARTITION_ID to warming server_id: $live_server_id"
fi
runtime/scripts/network-addresses.sh reconcile >/dev/null 2>&1 || true

if [ "$MAP_NAME" = "Survival_1" ]; then
  runtime/scripts/sietches.sh sync >/dev/null 2>&1 || true
  runtime/scripts/publish-sietch-overrides.sh once >/dev/null 2>&1 || true
fi

if [ "$MAP_NAME" = "DeepDesert_1" ] && [ -x runtime/scripts/publish-deepdesert-state.sh ]; then
  runtime/scripts/publish-deepdesert-state.sh once >/dev/null 2>&1 || true
  runtime/scripts/publish-deepdesert-overrides.sh once >/dev/null 2>&1 || true
fi

if [ "$MAP_NAME" != "Survival_1" ]; then
  if [ "${DUNE_SYNC_NETWORK_STATE_AFTER_SPAWN:-0}" = "1" ]; then
    runtime/scripts/publish-network-server-state-overrides.sh map "$MAP_NAME" >/dev/null 2>&1 || true
  elif pgrep -f "publish-network-server-state-overrides.sh loop" >/dev/null 2>&1; then
    timeout 20 runtime/scripts/publish-network-server-state-overrides.sh map "$MAP_NAME" >/dev/null 2>&1 || true
  else
    (
      trap - EXIT
      attempts="${DUNE_DYNAMIC_MAP_STATE_PUBLISH_ATTEMPTS:-12}"
      interval="${DUNE_DYNAMIC_MAP_STATE_PUBLISH_INTERVAL_SECONDS:-10}"
      ready_seen=0

      for attempt in $(seq 1 "$attempts"); do
        timeout 20 runtime/scripts/publish-network-server-state-overrides.sh map "$MAP_NAME" >/dev/null 2>&1 || true

        if [ "$ready_seen" = "1" ]; then
          break
        fi

        if dune_psql -Atc "
          select exists (
            select 1
            from dune.world_partition wp
            join dune.farm_state fs on fs.server_id = wp.server_id
            where wp.map = '${MAP_NAME//\'/\'\'}'
              and coalesce(wp.server_id, '') <> ''
              and fs.ready = true
              and fs.alive = true
          );
        " 2>/dev/null | grep -qx t; then
          ready_seen=1
        fi

        sleep "$interval"
      done
    ) >/dev/null 2>&1 &
  fi
fi

SPAWN_SUCCESS=1
# Journal for Console webhooks. DUNE_MAP_EVENT_SOURCE says who asked
# (Autoscaler, Console); a bare `dune spawn` from a shell is "Runtime".
runtime/scripts/map-instance-history.sh record started "$MAP_NAME" "$PARTITION_ID" "$LABEL" \
  "${DUNE_MAP_EVENT_SOURCE:-Runtime}" "${DUNE_MAP_EVENT_REASON:-}" >/dev/null 2>&1 || true
