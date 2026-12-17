#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

# POSTGRES_PORT and DUNE_PSQL_TRANSPORT from here configure the Postgres seam.
[ -f .env ] && . runtime/scripts/read-settings.sh .env

# shellcheck source=runtime/scripts/lib/postgres.sh
source runtime/scripts/lib/postgres.sh

PID_FILE="runtime/generated/network-server-state-overrides.pid"
LOG_FILE="runtime/generated/network-server-state-overrides.log"
LOG_POINTER_FILE="runtime/generated/network-server-state-overrides-current.log"
TEXT_ROUTER_LOG="runtime/text-router/director-current.log"
MAP_MODES_FILE="${DUNE_MAP_MODES_FILE:-runtime/generated/map-runtime-modes.json}"
RMQ_TIMEOUT_SECONDS="${DUNE_NETWORK_STATE_OVERRIDE_RMQ_TIMEOUT_SECONDS:-8}"
RMQ_BINDING_CLEANUP_TIMEOUT_SECONDS="${DUNE_NETWORK_STATE_OVERRIDE_BINDING_CLEANUP_TIMEOUT_SECONDS:-2}"
STOP_RESTORE_TIMEOUT_SECONDS="${DUNE_NETWORK_STATE_OVERRIDE_STOP_RESTORE_TIMEOUT_SECONDS:-20}"
PRIORITY_MAP_TIMEOUT_SECONDS="${DUNE_NETWORK_STATE_OVERRIDE_PRIORITY_MAP_TIMEOUT_SECONDS:-8}"
BACKGROUND_MAP_TIMEOUT_SECONDS="${DUNE_NETWORK_STATE_OVERRIDE_BACKGROUND_MAP_TIMEOUT_SECONDS:-3}"
PRIORITY_MAPS="${DUNE_NETWORK_STATE_OVERRIDE_PRIORITY_MAPS:-Survival_1 Overmap DeepDesert_1}"
PUBLISH_ALL_ACTIVE_MAPS="${DUNE_NETWORK_STATE_OVERRIDE_ALL_ACTIVE_MAPS:-1}"
PUBLISH_INTERVAL_SECONDS="${DUNE_NETWORK_STATE_OVERRIDE_INTERVAL_SECONDS:-5}"
RMQ_USER=""
RMQ_PASSWORD=""

SOURCE_EXCHANGE="completions"
FILTER_EXCHANGE="networkServerStateFiltered"
SOURCE_FILTER_PREFIX="networkStateOverrideSource_"
SINK_QUEUE_PREFIX="serverStateSink_"
EXCLUDED_MAPS_RE="^$"

stop_loop_processes() {
  local pid
  clear_stale_pidfile
  if [ -f "$PID_FILE" ]; then
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$pid" ]; then
      kill -- "-$pid" 2>/dev/null || true
      kill "$pid" 2>/dev/null || true
    fi
  fi
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    kill -- "-$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
  done < <(loop_pids)
  sleep 1
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    kill -9 -- "-$pid" 2>/dev/null || true
    kill -9 "$pid" 2>/dev/null || true
  done < <(loop_pids)
  rm -f "$PID_FILE"
}

stop_loop_and_restore_routes() {
  stop_loop_processes
  timeout --kill-after=2s "${STOP_RESTORE_TIMEOUT_SECONDS}s" "$0" restore-routes || true
}

disabled_notice() {
  echo "Network server-state rewriter is retired; using game container EXTERNAL_ADDRESS_OVERRIDE instead."
}

loop_pids() {
  ps -eo pid=,args= 2>/dev/null \
    | awk -v self="$$" '$1 != self && $0 ~ /(^|[[:space:]])bash[[:space:]].*publish-network-server-state-overrides[.]sh[[:space:]]+loop([[:space:]]|$)/ { print $1 }' \
    || true
}

loop_running() {
  [ -n "$(loop_pids)" ]
}

write_live_pidfile() {
  mkdir -p "$(dirname "$PID_FILE")"
  printf '%s\n' "$$" >"$PID_FILE"
}

clear_stale_pidfile() {
  [ -f "$PID_FILE" ] || return 0
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$PID_FILE"
  fi
}

print_status() {
  clear_stale_pidfile
  if [ -f "$PID_FILE" ]; then
    printf 'legacy-running pid=%s log=%s\n' "$(cat "$PID_FILE" 2>/dev/null || true)" "$(cat "$LOG_POINTER_FILE" 2>/dev/null || printf '%s' "$LOG_FILE")"
  elif loop_running; then
    printf 'legacy-orphan-running pid=%s log=%s\n' "$(loop_pids | tr '\n' ',' | sed 's/,$//')" "$(cat "$LOG_POINTER_FILE" 2>/dev/null || printf '%s' "$LOG_FILE")"
  else
    printf 'retired stopped\n'
  fi
}

prepare_runtime_generated_files() {
  local current_log
  mkdir -p runtime/generated

  current_log="$LOG_FILE"
  if [ -e "$current_log" ] && [ ! -w "$current_log" ]; then
    current_log="runtime/generated/network-server-state-overrides-$$.log"
  fi
  : >"$current_log"

  LOG_FILE="$current_log"
  if [ -e "$LOG_POINTER_FILE" ] && [ ! -w "$LOG_POINTER_FILE" ]; then
    rm -f "$LOG_POINTER_FILE" 2>/dev/null || true
  fi
  printf '%s\n' "$LOG_FILE" >"$LOG_POINTER_FILE" 2>/dev/null || true
}

ensure_text_router_log() {
  local tail_lines
  mkdir -p runtime/text-router
  tail_lines="${DUNE_TEXT_ROUTER_LOG_TAIL_LINES:-4000}"
  case "$tail_lines" in ''|*[!0-9]*) tail_lines=4000 ;; esac
  docker exec dune-text-router sh -lc '
    log="$(find /Tools/Battlegroups/TextRouter/TextRouter/logs -maxdepth 1 -type f -name "director*.log" | sort | tail -n 1)"
    [ -n "$log" ] || exit 1
    tail -n "$1" "$log"
  ' sh "$tail_lines" > "$TEXT_ROUTER_LOG"
}

load_rmq_admin_creds() {
  ensure_text_router_log
  python3 - <<'PY'
from pathlib import Path
import re
import subprocess
import sys

log_path = Path("runtime/text-router/director-current.log")
patterns = [
    re.compile(r'Generated new admin credentials:\s*(bgd\.[^/\s]+\.admin)\s*/\s*([A-Za-z0-9+/=]+)'),
    re.compile(r'(bgd\.[^/\s]+\.admin)/([A-Za-z0-9+/=]+) => allow administrator'),
]
text = log_path.read_text(errors="ignore") if log_path.exists() else ""
matches = []
for pattern in patterns:
    matches = pattern.findall(text)
    if matches:
        break
if not matches:
    logs = []
    for container in ("dune-director", "dune-text-router"):
        try:
            logs.append(subprocess.check_output(
                ["docker", "logs", container],
                text=True,
                stderr=subprocess.STDOUT,
            ))
        except Exception:
            pass
    text = "\n".join(logs)
    for pattern in patterns:
        matches = pattern.findall(text)
        if matches:
            break
if not matches:
    sys.exit(1)

username, password = matches[-1]
print(username)
print(password)
PY
}

rmq_admin() {
  if [ -z "$RMQ_USER" ] || [ -z "$RMQ_PASSWORD" ]; then
    mapfile -t rmq_creds < <(load_rmq_admin_creds)
    [ "${#rmq_creds[@]}" -ge 2 ] || return 1
    RMQ_USER="${rmq_creds[0]}"
    RMQ_PASSWORD="${rmq_creds[1]}"
  fi
  timeout --kill-after=2s "${RMQ_TIMEOUT_SECONDS}s" docker exec dune-rmq-admin rabbitmqadmin -q -u "$RMQ_USER" -p "$RMQ_PASSWORD" "$@"
}

rmq_delete_binding_exact() {
  local source="$1" destination="$2" routing_key="$3"
  timeout --kill-after=1s "${RMQ_BINDING_CLEANUP_TIMEOUT_SECONDS}s" docker exec dune-rmq-admin rabbitmqctl eval "
Binding = {binding,
  {resource, <<\"/\">>, exchange, <<\"${source}\">>},
  <<\"${routing_key}\">>,
  {resource, <<\"/\">>, queue, <<\"${destination}\">>},
  []},
DeleteCallback = fun(_, _) -> ok end,
io:format(\"~p~n\", [rabbit_db_binding:delete(Binding, DeleteCallback)]).
" >/dev/null
}

server_state_maps() {
  dune_psql -Atc "
    select distinct map
    from (
      select map
      from dune.farm_state
      where coalesce(map, '') <> ''
      union
      select map
      from dune.world_partition
      where coalesce(map, '') <> ''
        and coalesce(server_id, '') <> ''
    ) active_maps
    where map !~ '${EXCLUDED_MAPS_RE}'
    order by map;
  " 2>/dev/null || true
}

# One invocation instead of one per candidate map. The old loop called
# `map-modes.sh is-always-on` for every always-on entry, and each of those is a
# docker exec into Postgres plus a python run -- and writes the state file,
# because is-always-on goes through ensure_state_file. `always-on-maps` applies
# the same effective-mode policy in a single read-only pass.
#
# Ordering changes from alphabetical to startup priority; priority_maps dedups
# with a first-seen awk and puts PRIORITY_MAPS ahead of these regardless, so the
# published set is unchanged.
configured_always_on_maps() {
  [ -s "$MAP_MODES_FILE" ] || return 0
  DUNE_MAP_MODES_FILE="$MAP_MODES_FILE" runtime/scripts/map-modes.sh always-on-maps 2>/dev/null |
    awk '$1 == "map" { print $2 }' || true
}

priority_maps() {
  {
    local map_name
    for map_name in $PRIORITY_MAPS; do
      printf '%s\n' "$map_name"
    done
    configured_always_on_maps
    if [ "$PUBLISH_ALL_ACTIVE_MAPS" = "1" ]; then
      server_state_maps
    fi
  } | sed '/^$/d' | awk '!seen[$0]++'
}

server_state_maps_ordered() {
  local maps map_name priority_map priority_map_list
  maps="$(server_state_maps)"
  priority_map_list="$(priority_maps | tr '\n' ' ')"
  while IFS= read -r priority_map; do
    [ -n "$priority_map" ] || continue
    printf '%s\n' "$maps" | grep -Fx "$priority_map" || true
  done < <(priority_maps)
  while IFS= read -r map_name; do
    [ -n "$map_name" ] || continue
    case " $priority_map_list " in
      *" $map_name "*) continue ;;
    esac
    printf '%s\n' "$map_name"
  done <<< "$maps"
}

ensure_route_for_map() {
  local map_name="$1"
  local routing_key="server_state.${map_name}"
  local source_queue="${SOURCE_FILTER_PREFIX}${map_name}"
  local sink_queue="${SINK_QUEUE_PREFIX}${map_name}"

  rmq_admin declare exchange name="$FILTER_EXCHANGE" type=direct durable=true >/dev/null
  rmq_admin declare queue name="$source_queue" durable=true >/dev/null
  rmq_admin purge queue name="$source_queue" >/dev/null || true
  rmq_admin declare binding \
    source="$SOURCE_EXCHANGE" \
    destination="$source_queue" \
    destination_type=queue \
    routing_key="$routing_key" >/dev/null
  rmq_admin declare binding \
    source="$FILTER_EXCHANGE" \
    destination="$sink_queue" \
    destination_type=queue \
    routing_key="$routing_key" >/dev/null
  rmq_delete_binding_exact "$SOURCE_EXCHANGE" "$sink_queue" "$routing_key" >/dev/null 2>&1 || true
}

restore_route_for_map() {
  local map_name="$1"
  local routing_key="server_state.${map_name}"
  local source_queue="${SOURCE_FILTER_PREFIX}${map_name}"
  local sink_queue="${SINK_QUEUE_PREFIX}${map_name}"

  rmq_admin declare binding \
    source="$SOURCE_EXCHANGE" \
    destination="$sink_queue" \
    destination_type=queue \
    routing_key="$routing_key" >/dev/null || true
  rmq_delete_binding_exact "$FILTER_EXCHANGE" "$sink_queue" "$routing_key" >/dev/null 2>&1 || true
  rmq_delete_binding_exact "$SOURCE_EXCHANGE" "$source_queue" "$routing_key" >/dev/null 2>&1 || true
}

ensure_routes() {
  local map_name
  while IFS= read -r map_name; do
    [ -n "$map_name" ] || continue
    ensure_route_for_map "$map_name" || true
  done < <(server_state_maps_ordered)
}

restore_routes() {
  local map_name
  while IFS= read -r map_name; do
    [ -n "$map_name" ] || continue
    restore_route_for_map "$map_name"
  done < <(server_state_maps_ordered)
}

publish_payload() {
  local map_name="$1"
  local payload="$2"
  rmq_admin publish \
    exchange="$FILTER_EXCHANGE" \
    routing_key="server_state.${map_name}" \
    properties='{"content_type":"Content","type":"server_state"}' \
    payload="$payload" >/dev/null
}

snapshot_payloads_for_map() {
  local map_name="$1"
  local rows

  rows="$(dune_psql -At -F $'\t' -c "
    select wp.partition_id,
           fs.server_id,
           coalesce(host(fs.game_addr), ''),
           coalesce(fs.game_port, 0),
           coalesce(fs.ready, false),
           coalesce(fs.alive, false),
           coalesce(wp.label, '')
    from dune.world_partition wp
    join dune.farm_state fs on fs.server_id = wp.server_id
    where wp.map = '${map_name//\'/\'\'}'
      and coalesce(wp.server_id, '') <> ''
      and coalesce(fs.server_id, '') <> ''
    order by wp.dimension_index, wp.partition_id;
  ")"

  MAP_NAME="$map_name" SNAPSHOT_ROWS="$rows" python3 - <<'PY'
import json
import os
import time

defaults = {
    "Difficulty": "Custom",
    "CoreSettings": {
        "serverDisplayName": "",
        "doubleDifficultyLoot": False,
    },
    "SurvivalSettings": {
        "hydrationEnabled": True,
        "sandstormEnabled": 1,
        "sandStormAutoSpawn": True,
        "sandStormCoriolisAutoSpawnEnabled": True,
        "sandStormTreasureEnabled": 1,
        "sandwormEnabled": 1,
        "sandwormSpawnType": None,
        "sandwormDangerZonesEnabled": True,
        "vehicleSandwormCollisionInteraction": False,
        "vehicleSandwormInvulnerabilitySecondsOnExit": 900,
        "vehicleSandwormInvulnerabilitySecondsOnServerRestart": 7200,
    },
    "CombatSettings": {
        "securityZonesForceEnablePvp": False,
        "areSecurityZonesEnabled": True,
        "shouldForceEnablePvpOnAllPartitions": False,
        "itemDeteriorationUpdateRate": 1,
        "vehicleDurabilityDamageMultiplier": 1,
        "inventoryDecayedMaxDurabilityThreshold": 0.2,
    },
    "HarvestingSettings": {
        "miningOutputMultiplier": 1,
        "vehicleMiningOutputMultiplier": 1,
        "securityZonesPvpResourceMultiplier": 2.5,
    },
    "PersistenceSettings": {
        "buildingBlueprintMaxExtensions": 4,
        "baseBackupMaxExtensions": 8,
    },
}

now = int(time.time())
for line in os.environ.get("SNAPSHOT_ROWS", "").splitlines():
    if not line.strip():
        continue
    partition_id, server_id, game_addr, game_port, ready, alive, label = line.split("\t", 6)
    if alive.lower() not in ("t", "true", "1"):
        continue
    is_ready = ready.lower() in ("t", "true", "1")
    payload = {
        "reportTimestamp": now,
        "partitionId": int(partition_id),
        "serverId": server_id,
        "ready": is_ready,
        "ip": game_addr,
        "port": int(game_port or "0"),
        "loginPassword": "",
        "displayName": "",
        "isStartingMap": not is_ready,
        "playerHardCapOverride": -1,
        "wauCapCurve": -1,
        "players": [],
        "serverGameplaySettings": json.loads(json.dumps(defaults)),
    }
    print(json.dumps(payload, separators=(",", ":")))
PY
}

forward_batch_for_map() {
  local map_name="$1"
  local source_queue="${SOURCE_FILTER_PREFIX}${map_name}"
  local messages endpoint_rows

  ensure_route_for_map "$map_name" >/dev/null 2>&1 || return 1
  messages="$(rmq_admin --format=raw_json get queue="$source_queue" count=20 ackmode=ack_requeue_false)"
  [[ "$messages" == \[* ]] || return 1
  [ "$messages" != "[]" ] || return 1

  endpoint_rows="$(dune_psql -At -F $'\t' -c "
    select coalesce(wp.partition_id::text, ''),
           fs.server_id,
           coalesce(host(fs.game_addr), ''),
           coalesce(fs.game_port, 0),
           coalesce(fs.ready, false),
           coalesce(fs.alive, false)
    from dune.farm_state fs
    left join dune.world_partition wp on wp.server_id = fs.server_id
    where fs.map = '${map_name//\'/\'\'}';
  ")"

  FILTER_MESSAGES="$messages" ENDPOINT_ROWS="$endpoint_rows" MAP_NAME="$map_name" python3 - <<'PY'
import json
import os
import time

messages = json.loads(os.environ["FILTER_MESSAGES"])
map_name = os.environ.get("MAP_NAME", "")
endpoints_by_partition = {}
endpoints_by_server = {}
for line in os.environ.get("ENDPOINT_ROWS", "").splitlines():
    if not line.strip():
        continue
    partition_id, server_id, game_addr, game_port, ready, alive = line.split("\t", 5)
    endpoint = (
        server_id,
        game_addr,
        game_port,
        ready.lower() in ("t", "true", "1"),
        alive.lower() in ("t", "true", "1"),
    )
    if partition_id:
        endpoints_by_partition[str(partition_id)] = endpoint
    if server_id:
        endpoints_by_server[server_id] = endpoint

latest_by_partition = {}

for message in messages:
    payload = json.loads(message["payload"])
    partition_id = str(payload.get("partitionId", ""))
    server_id = str(payload.get("serverId", ""))
    next_server_id, game_addr, game_port, db_ready, db_alive = endpoints_by_server.get(
        server_id,
        endpoints_by_partition.get(partition_id, ("", "", "0", False, False)),
    )
    if not db_alive:
        continue
    if next_server_id:
        payload["serverId"] = next_server_id
    if game_addr:
        payload["ip"] = game_addr
    if game_port and game_port != "0":
        payload["port"] = int(game_port)
    payload["ready"] = db_ready
    payload["isStartingMap"] = not db_ready
    payload["reportTimestamp"] = max(int(time.time()), int(payload.get("reportTimestamp", 0)))

    key = partition_id or server_id or json.dumps(payload, sort_keys=True)
    latest_by_partition[key] = payload

for payload in latest_by_partition.values():
    print(json.dumps(payload, separators=(",", ":")))
PY
}

forward_once() {
  local map_name rows any=1
  while IFS= read -r map_name; do
    [ -n "$map_name" ] || continue
    if rows="$(forward_batch_for_map "$map_name")"; then
      any=0
      while IFS= read -r payload; do
        [ -n "$payload" ] || continue
        publish_payload "$map_name" "$payload"
      done <<< "$rows"
    fi
  done < <(server_state_maps_ordered)
  return "$any"
}

server_state_maps_background() {
  local map_name priority_map_list
  priority_map_list="$(priority_maps | tr '\n' ' ')"
  while IFS= read -r map_name; do
    [ -n "$map_name" ] || continue
    case " $priority_map_list " in
      *" $map_name "*) continue ;;
    esac
    printf '%s\n' "$map_name"
  done < <(server_state_maps)
}

forward_map_once() {
  local map_name="$1"
  local rows

  [ -n "$map_name" ] || return 1
  rows="$(forward_batch_for_map "$map_name" || true)"
  if [ -z "$rows" ]; then
    rows="$(snapshot_payloads_for_map "$map_name" || true)"
  fi
  if [ -n "$rows" ]; then
    while IFS= read -r payload; do
      [ -n "$payload" ] || continue
      publish_payload "$map_name" "$payload"
    done <<< "$rows"
  fi
}

publish_snapshot_for_map() {
  local map_name="$1"
  local rows

  [ -n "$map_name" ] || return 1
  rows="$(snapshot_payloads_for_map "$map_name" || true)"
  [ -n "$rows" ] || return 1

  while IFS= read -r payload; do
    [ -n "$payload" ] || continue
    publish_payload "$map_name" "$payload"
  done <<< "$rows"
}

kick_priority_maps_once() {
  local map_name
  while IFS= read -r map_name; do
    [ -n "$map_name" ] || continue
    publish_snapshot_for_map "$map_name" || true
  done < <(priority_maps)
}

start_loop() {
  mkdir -p runtime/generated
  write_live_pidfile
  trap 'restore_routes >/dev/null 2>&1 || true; rm -f "$PID_FILE"' EXIT
  local route_refresh_at=0
  local background_maps="" background_index=1 background_count=0 background_map=""
  while IFS= read -r priority_map; do
    [ -n "$priority_map" ] || continue
    ensure_route_for_map "$priority_map" >>"$LOG_FILE" 2>&1 || true
  done < <(priority_maps)
  while true; do
    if [ "$(date +%s)" -ge "$route_refresh_at" ]; then
      ensure_routes >>"$LOG_FILE" 2>&1 || true
      background_maps="$(server_state_maps_background)"
      background_count="$(printf '%s\n' "$background_maps" | sed '/^$/d' | wc -l | tr -d '[:space:]')"
      [ "${background_count:-0}" -gt 0 ] || background_count=0
      [ "$background_index" -le "$background_count" ] || background_index=1
      route_refresh_at=$(( $(date +%s) + PUBLISH_INTERVAL_SECONDS ))
    fi

    kick_priority_maps_once >>"$LOG_FILE" 2>&1 || true

    if [ "$background_count" -gt 0 ]; then
      background_map="$(printf '%s\n' "$background_maps" | sed -n "${background_index}p")"
      if [ -n "$background_map" ]; then
        timeout --kill-after=1s "${BACKGROUND_MAP_TIMEOUT_SECONDS}s" "$0" map "$background_map" >>"$LOG_FILE" 2>&1 || true
      fi
      background_index=$(( background_index + 1 ))
      [ "$background_index" -le "$background_count" ] || background_index=1
    fi

    sleep "$PUBLISH_INTERVAL_SECONDS"
  done
}

case "${1:-start}" in
  once)
    disabled_notice
    ;;
  map)
    map_name="${2:-}"
    if [ -z "$map_name" ]; then
      echo "Usage: $0 map <map-name>"
      exit 2
    fi
    exit 0
    ;;
  start)
    stop_loop_and_restore_routes
    disabled_notice
    ;;
  loop)
    disabled_notice
    ;;
  stop)
    stop_loop_and_restore_routes
    ;;
  restore-routes)
    restore_routes || true
    ;;
  restart)
    stop_loop_and_restore_routes
    disabled_notice
    ;;
  status)
    print_status
    ;;
  *)
    echo "Usage: $0 [once|map <map-name>|start|stop|restart|status]"
    exit 2
    ;;
esac
