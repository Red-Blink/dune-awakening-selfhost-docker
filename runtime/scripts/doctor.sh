#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
ROOT_DIR="$(pwd)"
HOST_ROOT_DIR="${DUNE_HOST_REPO_ROOT:-$ROOT_DIR}"
[ -f .env ] && . runtime/scripts/read-settings.sh .env
[ -r runtime/generated/battlegroup.env ] && . runtime/scripts/read-settings.sh runtime/generated/battlegroup.env
source runtime/scripts/runtime-env.sh
source runtime/scripts/fls-signals.sh

fail=0
warn=0

ok() {
  echo "OK   $*"
}

warn_msg() {
  echo "WARN $*"
  warn=1
}

info_msg() {
  echo "INFO $*"
}

fail_msg() {
  echo "FAIL $*"
  fail=1
}

same_checkout() {
  [[ "$1" == "$2" || "$1" -ef "$2" ]]
}

check_installation_paths() {
  local expected console_root launcher target cli_root="" mismatch=0
  expected="$(pwd -P)"
  # In the Console /repo is a bind mount. The host launcher and host
  # filesystem paths are only meaningful outside that container.
  if [ -f /.dockerenv ] && [ "$expected" = /repo ]; then
    expected="$HOST_ROOT_DIR"
  else
    if ! same_checkout "$expected" "$HOST_ROOT_DIR"; then
      warn_msg "DUNE_HOST_REPO_ROOT points to a different checkout: $HOST_ROOT_DIR"
      mismatch=1
    fi
    launcher="$(type -P dune || true)"
    if [ -n "$launcher" ] && [ -f "$launcher" ] && [ -r "$launcher" ]; then
      # Read the default written by install-command.sh. Never source or run
      # a launcher found on PATH, and ignore unrecognized third-party wrappers.
      target="$(readlink -f "$launcher" || true)"
      case "$target" in
        */runtime/scripts/dune) cli_root="${target%/runtime/scripts/dune}" ;;
        *)
          # shellcheck disable=SC2016
          cli_root="$(head -n 12 "$launcher" | sed -n 's|^LAB_DIR="${DUNE_DOCKER_DIR:-\(/.*\)}"$|\1|p' || true)"
          ;;
      esac
    fi
    if [ -n "$cli_root" ] && ! same_checkout "$expected" "$cli_root"; then
      warn_msg "The installed dune command defaults to a different checkout: $cli_root"
      mismatch=1
    fi
  fi
  console_root="$(docker inspect --format '{{if .State.Running}}{{range .Mounts}}{{if eq .Destination "/repo"}}{{.Source}}{{end}}{{end}}{{end}}' redblink-dune-docker-console 2>/dev/null || true)"
  if [[ "$console_root" = /* ]] && ! same_checkout "$expected" "$console_root"; then
    warn_msg "The running Console uses a different checkout: $console_root"
    echo "     Drive reports the filesystem containing that folder."
    mismatch=1
  fi
  if [ "$mismatch" = 1 ]; then
    echo "     Possible mixed installation. Doctor is checking: $expected"
    echo "     Confirm the intended installation and its backups before changing either folder."
    echo "     Run ./runtime/scripts/dune doctor from the intended folder to check its timers."
  fi
}

check_docker_storage() {
  local report
  report="$(runtime/scripts/storage.sh diagnostics 2>/dev/null)" || { warn_msg "Docker storage usage could not be inspected"; return; }
  printf '%s\n' "$report"
  if grep -q '^WARN ' <<<"$report"; then warn=1; fi
}

tcp_socket_listening() {
  local port="$1"
  local sockets
  sockets="$(ss -lntp 2>/dev/null || true)"
  grep -q ":$port " <<<"$sockets"
}

udp_socket_listening() {
  local port="$1"
  local sockets
  sockets="$(ss -lnup 2>/dev/null || true)"
  grep -q ":$port " <<<"$sockets"
}

is_running() {
  local name="$1"
  docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$name"
}

check_file() {
  local file="$1"
  local label="$2"
  local hint="$3"

  if [ -s "$file" ]; then
    ok "$label"
  else
    fail_msg "$label missing"
    echo "     $hint"
  fi
}

check_tcp() {
  local port="$1"
  local label="$2"

  if tcp_socket_listening "$port"; then
    ok "$label listening on TCP $port"
  else
    fail_msg "$label not listening on TCP $port"
  fi
}

check_udp() {
  local port="$1"
  local label="$2"

  if udp_socket_listening "$port"; then
    ok "$label listening on UDP $port"
  else
    fail_msg "$label not listening on UDP $port"
  fi
}

is_wsl_host() {
  grep -qiE 'microsoft|wsl' /proc/sys/kernel/osrelease 2>/dev/null
}

check_game_container_pinning() {
  local container
  local cpuset
  local found=0

  command -v docker >/dev/null 2>&1 || return 0

  while IFS= read -r container; do
    [ -n "$container" ] || continue
    [ "$container" = "dune-server-gateway" ] && continue
    cpuset="$(docker inspect -f '{{.HostConfig.CpusetCpus}}' "$container" 2>/dev/null || true)"
    if [ -n "$cpuset" ] && [ "$cpuset" != "<no value>" ]; then
      warn_msg "Game container CPU pinning detected: $container cpuset=$cpuset"
      found=1
    fi
  done < <(docker ps --format '{{.Names}}' 2>/dev/null | grep -E '^dune-server-' || true)

  if [ "$found" -eq 0 ]; then
    ok "No active game container CPU pinning detected"
  fi
}

check_deepdesert_mode() {
  local mode

  [ -x runtime/scripts/map-modes.sh ] || return 0
  mode="$(runtime/scripts/map-modes.sh mode DeepDesert_1 2>/dev/null | awk 'NF { print $NF; exit }' || true)"

  if [ "$mode" = "always-on" ]; then
    info_msg "DeepDesert_1 is always-on; ensure the host has enough dedicated headroom for vehicle timing"
  elif [ -n "$mode" ]; then
    ok "DeepDesert_1 map mode: $mode"
  fi
}

check_always_on_memory_safety() {
  local configured recommended total available swap_free reserve
  local status blocked_rows line map available_gib required_gib requested_gib reserve_gib

  if [ ! -x runtime/scripts/host-memory-safety.sh ]; then
    warn_msg "Always-on host-memory safety helper is missing"
    return
  fi

  status="$(runtime/scripts/host-memory-safety.sh status 2>/dev/null || true)"
  if [ -z "$status" ]; then
    warn_msg "Host memory could not be inspected for always-on startup safety"
    return
  fi
  total="$(awk -F= '$1 == "total_gib" { print $2 }' <<<"$status")"
  available="$(awk -F= '$1 == "available_gib" { print $2 }' <<<"$status")"
  swap_free="$(awk -F= '$1 == "swap_free_gib" { print $2 }' <<<"$status")"
  reserve="$(awk -F= '$1 == "reserve_gib" { print $2 }' <<<"$status")"
  recommended="$(awk -F= '$1 == "recommended_parallelism" { print $2 }' <<<"$status")"
  configured="${DUNE_ALWAYS_ON_STARTUP_PARALLELISM:-1}"
  [[ "$configured" =~ ^[1-9][0-9]*$ ]] || configured=1

  if [ "${DUNE_ALWAYS_ON_HOST_MEMORY_SAFETY:-1}" = "0" ]; then
    if [ "$configured" -gt "${recommended:-1}" ]; then
      warn_msg "Always-on host-memory startup protection is disabled while startup parallelism $configured exceeds this host's safe value ${recommended:-1}"
      echo "     Reduce DUNE_ALWAYS_ON_STARTUP_PARALLELISM to ${recommended:-1}, or remove DUNE_ALWAYS_ON_HOST_MEMORY_SAFETY=0 to restore automatic protection. Host: ${total:-?} GiB RAM, ${available:-?} GiB available, ${swap_free:-?} GiB swap free, ${reserve:-?} GiB protected reserve."
    else
      info_msg "Always-on host-memory startup protection is disabled by configuration; startup parallelism $configured is within this host's safe value ${recommended:-1}"
    fi
  elif [ "$configured" -gt "${recommended:-1}" ]; then
    warn_msg "Always-on startup parallelism $configured exceeds this host's safe value ${recommended:-1}"
    echo "     Runtime startup is automatically limited to ${recommended:-1}. Host: ${total:-?} GiB RAM, ${available:-?} GiB available, ${swap_free:-?} GiB swap free, ${reserve:-?} GiB protected reserve."
  else
    ok "Always-on host-memory protection active (parallelism $configured/${recommended:-1}, reserve ${reserve:-?} GiB)"
  fi

  is_running dune-postgres || return
  blocked_rows="$(runtime/scripts/map-modes.sh list 2>/dev/null | grep 'Block: host-memory' || true)"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    map="$(awk '{ print $1 }' <<<"$line")"
    available_gib="$(sed -n 's/.*Block: host-memory available=\([0-9][0-9]*\)GiB.*/\1/p' <<<"$line")"
    required_gib="$(sed -n 's/.* required=\([0-9][0-9]*\)GiB.*/\1/p' <<<"$line")"
    requested_gib="$(sed -n 's/.* requested=\([0-9][0-9]*\)GiB.*/\1/p' <<<"$line")"
    reserve_gib="$(sed -n 's/.* reserve=\([0-9][0-9]*\)GiB.*/\1/p' <<<"$line")"
    warn_msg "Always-on map $map is queued by physical-memory safety (${available_gib:-?} GiB available; ${required_gib:-?} GiB required)"
    echo "     The map needs ${requested_gib:-?} GiB plus a ${reserve_gib:-?} GiB host safety reserve. Swap is emergency headroom and is not used as startup capacity."
  done <<<"$blocked_rows"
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

check_project_systemd_timers() {
  local timer service label load_state active_state enabled_state working_directory exec_start
  local installed=0 healthy=0
  local auto_update_enabled auto_interval auto_apply auto_notify auto_notify_minutes auto_wait_empty auto_max_wait

  if ! command -v systemctl >/dev/null 2>&1; then
    local auto_status warnings
    auto_status="$(runtime/scripts/update.sh auto status 2>/dev/null || true)"
    warnings="$(grep '^WARN ' <<<"$auto_status" || true)"
    if [ -n "$warnings" ]; then
      while IFS= read -r warning; do
        [ -n "$warning" ] && warn_msg "${warning#WARN }"
      done <<<"$warnings"
    else
      info_msg "Host systemd timer paths cannot be inspected from the Console container; run 'dune doctor' in the host checkout for the complete timer check"
    fi
    return
  fi

  auto_update_enabled="$(config_value runtime/generated/update-auto.env DUNE_AUTO_UPDATE_ENABLED || true)"
  auto_interval="$(config_value runtime/generated/update-auto.env DUNE_AUTO_UPDATE_INTERVAL_MINUTES || true)"
  auto_apply="$(config_value runtime/generated/update-auto.env DUNE_AUTO_UPDATE_APPLY_ENABLED || true)"
  auto_notify="$(config_value runtime/generated/update-auto.env DUNE_AUTO_UPDATE_NOTIFY_ENABLED || true)"
  auto_notify_minutes="$(config_value runtime/generated/update-auto.env DUNE_AUTO_UPDATE_NOTIFY_MINUTES || true)"
  auto_wait_empty="$(config_value runtime/generated/update-auto.env DUNE_AUTO_UPDATE_WAIT_EMPTY || true)"
  auto_max_wait="$(config_value runtime/generated/update-auto.env DUNE_AUTO_UPDATE_MAX_WAIT_MINUTES || true)"
  while IFS='|' read -r timer service label; do
    load_state="$(systemctl show "$timer" --property=LoadState --value 2>/dev/null || true)"
    if [ -z "$load_state" ] || [ "$load_state" = "not-found" ]; then
      continue
    fi
    installed=$((installed + 1))
    active_state="$(systemctl is-active "$timer" 2>/dev/null || true)"
    enabled_state="$(systemctl is-enabled "$timer" 2>/dev/null || true)"
    working_directory="$(systemctl show "$service" --property=WorkingDirectory --value 2>/dev/null || true)"
    exec_start="$(systemctl show "$service" --property=ExecStart --value 2>/dev/null || true)"

    if [ "$timer" = "dune-awakening-auto-update.timer" ] \
      && [ "$active_state" = "active" ] \
      && [ "${auto_update_enabled:-0}" != "1" ]; then
      warn_msg "$label timer is active while the saved preference is disabled"
      echo "     Run: dune update auto disable"
    fi

    if [ -z "$working_directory" ] || ! same_checkout "$working_directory" "$HOST_ROOT_DIR"; then
      warn_msg "$label timer points to a different checkout: ${working_directory:-unset}"
      echo "     Expected: $HOST_ROOT_DIR"
      continue
    fi
    if [ ! -d "$working_directory" ]; then
      warn_msg "$label timer points to a missing directory: $working_directory"
      continue
    fi
    if [ "$timer" = "dune-awakening-auto-update.timer" ]; then
      case "$exec_start" in
        *"$HOST_ROOT_DIR/runtime/scripts/update.sh"*"auto run"*|*"$working_directory/runtime/scripts/update.sh"*"auto run"*) ;;
        *"$HOST_ROOT_DIR/runtime/scripts/dune"*"update --yes"*|*"$working_directory/runtime/scripts/dune"*"update --yes"*)
          warn_msg "$label timer uses the legacy update command from the current checkout"
          echo "     Repair: dune update auto enable ${auto_interval:-60} ${auto_apply:-1} ${auto_notify:-1} ${auto_notify_minutes:-15,10,5,1} ${auto_wait_empty:-0} ${auto_max_wait:-360}"
          continue
          ;;
        *"$HOST_ROOT_DIR/"*)
          warn_msg "$label timer does not use the current auto-update policy runner"
          echo "     Expected: $HOST_ROOT_DIR/runtime/scripts/update.sh auto run"
          continue
          ;;
        *)
          warn_msg "$label timer ExecStart points outside the current checkout"
          echo "     Expected path below: $HOST_ROOT_DIR"
          continue
          ;;
      esac
    else
      case "$exec_start" in
        *"$HOST_ROOT_DIR/"*|*"$working_directory/"*) ;;
        *)
          warn_msg "$label timer ExecStart points outside the current checkout"
          echo "     Expected path below: $HOST_ROOT_DIR"
          continue
          ;;
      esac
    fi
    healthy=$((healthy + 1))
    ok "$label timer uses the current checkout ($active_state/$enabled_state)"
  done <<'EOF'
dune-awakening-auto-update.timer|dune-awakening-auto-update.service|Auto-update
dune-awakening-scheduled-restart.timer|dune-awakening-scheduled-restart.service|Scheduled restart
dune-awakening-scheduled-restart-warning.timer|dune-awakening-scheduled-restart-warning.service|Scheduled restart warning
dune-awakening-ip-change-restart.timer|dune-awakening-ip-change-restart.service|Public IP change restart
dune-awakening-db-backup.timer|dune-awakening-db-backup.service|Database backup
EOF

  if [ "$installed" -eq 0 ]; then
    ok "No project systemd timers installed"
  elif [ "$healthy" -eq "$installed" ]; then
    ok "All installed project systemd timer paths are valid"
  fi
}

echo "=== Dune doctor ==="
echo

echo "=== Host tools ==="
if command -v docker >/dev/null 2>&1; then
  ok "Docker command found"
  if docker info >/dev/null 2>&1; then
    ok "Docker daemon reachable"
  else
    fail_msg "Docker daemon is not reachable"
    echo "     Start Docker and make sure your user can access /var/run/docker.sock."
  fi
else
  fail_msg "Docker command not found"
  echo "     Install Docker Engine."
fi

if docker compose version >/dev/null 2>&1; then
  ok "Docker Compose available"
else
  fail_msg "Docker Compose is not available"
  echo "     Install Docker Compose v2."
fi

echo
echo "=== Docker storage ==="
if docker info >/dev/null 2>&1; then
  check_docker_storage
else
  warn_msg "Skipping Docker storage checks because the daemon is not reachable"
fi

echo
echo "=== Local files ==="
check_installation_paths
check_file .env ".env config" "Run: dune init"
check_file runtime/secrets/funcom-token.txt "Funcom token file" "Run: dune init, or place the token in runtime/secrets/funcom-token.txt"
check_file runtime/generated/battlegroup.env "Battlegroup config" "Run: dune init"
check_file runtime/generated/image-tags.env "Generated image tags" "Run: dune update install during init, or re-run dune init if this is a fresh install"
if runtime/scripts/battlegroup-identity.sh check >/dev/null 2>&1; then
  ok "Battlegroup ID matches the Funcom token"
else
  fail_msg "Battlegroup ID is missing, invalid, or does not match the Funcom token"
  echo "     Run: runtime/scripts/battlegroup-identity.sh ensure"
fi

echo
echo "=== Host automation ==="
check_project_systemd_timers

echo
echo "=== Containers ==="
for c in \
  dune-postgres \
  dune-rmq-admin \
  dune-rmq-game \
  dune-text-router \
  dune-director \
  dune-server-gateway \
  dune-server-survival-1 \
  dune-server-overmap
do
  if is_running "$c"; then
    ok "container $c"
  else
    fail_msg "container $c is not running"
    echo "     Try: dune start"
  fi
done

echo
echo "=== Ports ==="
postgres_port="$(resolve_postgres_port)"
rmq_admin_port="$(resolve_rmq_admin_port)"
rmq_game_port="$(resolve_rmq_game_port)"
rmq_game_http_port="$(resolve_rmq_game_http_port)"
text_router_port="$(resolve_text_router_port)"
director_port="$(resolve_director_port)"
check_tcp "$postgres_port" "Postgres"
check_tcp "$rmq_admin_port" "RabbitMQ admin"
check_tcp "$rmq_game_port" "RabbitMQ game"
check_tcp "$rmq_game_http_port" "RabbitMQ game HTTP"
check_tcp "$text_router_port" "TextRouter"
check_tcp "$director_port" "Director"
client_port_base="$(resolve_client_port_base)"
igw_port_base="$(resolve_igw_port_base)"
check_udp "$client_port_base" "Overmap clients"
check_udp "$((client_port_base + 1))" "Survival_1 clients"
check_udp "$igw_port_base" "Survival_1 server-to-server"
check_udp "$((igw_port_base + 1))" "Overmap server-to-server"

echo
echo "=== Host latency and vehicle timing ==="
if is_wsl_host; then
  warn_msg "WSL2 host detected"
  echo "     Fast vehicle movement can be more sensitive to WSL2 scheduling/network jitter; a full Linux VM or native Linux is preferred for busy servers."
else
  ok "Host is not detected as WSL2"
fi
check_game_container_pinning
check_deepdesert_mode
check_always_on_memory_safety

echo
echo "=== Steam server files ==="
app_id="$(config_value .env STEAM_APP_ID || true)"
app_id="${app_id:-${STEAM_APP_ID:-4754530}}"
orchestrator_container="$(dune_compose_running_service_container "$DUNE_COMPOSE_PROJECT_NAME" orchestrator 2>/dev/null || true)"
if [ -n "$orchestrator_container" ] && is_running "$orchestrator_container"; then
  if docker compose exec -T orchestrator test -f "/srv/dune/server/steamapps/appmanifest_${app_id}.acf" 2>/dev/null; then
    ok "Steam appmanifest found for app $app_id"
  else
    fail_msg "Steam appmanifest not found for app $app_id"
    echo "     Run first-time setup: dune init"
  fi
else
  warn_msg "The orchestrator service is not running; cannot inspect Steam appmanifest"
fi

echo
echo "=== Database ==="
if is_running dune-postgres; then
  if docker exec dune-postgres pg_isready -U postgres -d dune >/dev/null 2>&1; then
    ok "Postgres reachable"
  else
    fail_msg "Postgres is running but not ready"
  fi

  partition_count="$(docker exec dune-postgres psql -U dune -d dune -Atc "select count(*) from world_partition;" 2>/dev/null | tr -d '[:space:]' || true)"
  if [ "${partition_count:-0}" -gt 0 ] 2>/dev/null; then
    ok "world_partition rows: $partition_count"
  else
    fail_msg "world_partition has no rows"
    echo "     Fresh init should apply canonical world partitions."
  fi
else
  fail_msg "Cannot check database because dune-postgres is not running"
fi

# Two containers run the publisher loops that query the database thousands of
# times an hour, and each only takes the cheap TCP path when its image ships a
# psql client and nothing has pinned the transport. Otherwise it falls back to a
# docker exec per statement, which is what used to bury the container engine's
# own state database in writes. The console image shipped without a client for
# months and nothing reported it, which is why this is checked per container and
# per seam rather than once.
#
# Ask the seams themselves rather than inferring the answer from the client's
# presence: DUNE_PSQL_TRANSPORT can pin the exec path on an image that has a
# client, and a check that guessed would report the opposite of what runs. Both
# seams are asked because a container can resolve TCP in shell and exec in
# Python -- the module reads its settings from the environment, so a publisher
# that reads .env without exporting them leaves its python3 child blind.
#
# Each probe reproduces its publisher's prologue, .env and the export included,
# because that is how the publishers are configured. docker-compose.web.yml
# hands the console POSTGRES_PORT but not DUNE_PSQL_TRANSPORT, and the
# orchestrator containers get both only because their launchers pass them with
# -e; in every case the scripts themselves read the file. A probe that skipped
# it would report the default while the loops ran on whatever was configured.
report_seam_transport() {
  local container="$1"
  local label="$2"
  local unpin_hint="$3"
  local rebuild_hint="$4"
  local seam transport

  for seam in shell python; do
    case "$seam" in
      shell)
        transport="$(docker exec "$container" bash -c \
          '[ -f .env ] && . runtime/scripts/read-settings.sh .env; source runtime/scripts/lib/postgres.sh && dune_psql_init && printf "%s" "$DUNE_PSQL_TRANSPORT"' \
          2>/dev/null || true)"
        ;;
      python)
        transport="$(docker exec "$container" bash -c \
          '[ -f .env ] && . runtime/scripts/read-settings.sh .env; export POSTGRES_PORT DUNE_PSQL_TRANSPORT PYTHONPATH=runtime/scripts; python3 -c "import sys, dune_psql; sys.stdout.write(dune_psql.resolved_transport())"' \
          2>/dev/null || true)"
        ;;
    esac

    case "$transport" in
      tcp)
        ok "$label reaches Postgres over TCP from $seam"
        ;;
      exec)
        warn_msg "$label reaches Postgres through a container exec per query from $seam"
        if docker exec "$container" bash -c 'type -P psql' >/dev/null 2>&1; then
          echo "     The image has a psql client, so DUNE_PSQL_TRANSPORT is pinning this."
          echo "     Drop it from .env and restart:"
          echo "     $unpin_hint"
        else
          echo "     Rebuild the image so it ships a psql client:"
          echo "     $rebuild_hint"
        fi
        ;;
      *)
        warn_msg "Could not determine how $label reaches Postgres from $seam"
        ;;
    esac
  done
}

if is_running dune-autoscaler; then
  report_seam_transport dune-autoscaler "Autoscaler" \
    "dune autoscaler restart" \
    "docker compose build orchestrator && dune autoscaler restart"
fi

# `dune console restart` rebuilds the image; `reload` only recreates the
# container, which is all an .env change needs and takes seconds rather than
# minutes.
if is_running redblink-dune-docker-console; then
  report_seam_transport redblink-dune-docker-console "Console" \
    "dune console reload" \
    "dune console restart"
fi

echo
echo "=== Sietch state ==="
if is_running dune-postgres; then
  if runtime/scripts/sietches.sh validate >/tmp/dune-doctor-sietch.out 2>/tmp/dune-doctor-sietch.err; then
    ok "Sietch generated state matches current world partitions"
  else
    fail_msg "Sietch generated state validation failed"
    sed 's/^/     /' /tmp/dune-doctor-sietch.out 2>/dev/null || true
    sed 's/^/     /' /tmp/dune-doctor-sietch.err 2>/dev/null || true
  fi
  rm -f /tmp/dune-doctor-sietch.out /tmp/dune-doctor-sietch.err
else
  warn_msg "Skipping Sietch state validation because dune-postgres is not running"
fi

echo
echo "=== RabbitMQ and service signals ==="
if is_running dune-rmq-game && docker exec dune-rmq-game rabbitmq-diagnostics -q ping >/dev/null 2>&1; then
  ok "RabbitMQ game reachable"
else
  fail_msg "RabbitMQ game is not reachable"
fi

director_logs=""
if is_running dune-director; then
  director_logs="$(director_fls_recent_logs)"
fi
case "$(director_fls_log_state "$director_logs")" in
  OK) ok "Director heartbeat to Funcom/FLS" ;;
  INACTIVE)
    warn_msg "Director FLS reports battlegroup inactive (Status 20)"
    echo "     Local population reports cannot confirm a server listing. If this persists,"
    echo "     send Funcom Support the battlegroup ID, region and UTC error time. Never send the token."
    ;;
  *)
    warn_msg "Director heartbeat not seen in recent logs"
    echo "     If the stack just started, wait a few minutes and run: dune ready"
    ;;
esac

gateway_logs="$(docker logs --tail 5000 dune-server-gateway 2>&1 || true)"
if grep -Eq 'Monitoring for servers going up or down|Starting gateway for battlegroup' <<<"$gateway_logs"; then
  ok "Gateway DB monitoring"
elif is_running dune-server-gateway; then
  info_msg "Gateway is running, but its DB-monitoring startup message is no longer present in retained logs"
  echo "     Use 'dune ready' for the live Gateway readiness check."
else
  warn_msg "Gateway DB monitoring cannot be confirmed because dune-server-gateway is not running"
fi

echo
echo "=== Hosting mode hints ==="
mode="$(config_value .env SERVER_IP_MODE || true)"
mode="${mode:-$(config_value runtime/generated/battlegroup.env SERVER_IP_MODE || true)}"
mode="${mode:-${SERVER_IP_MODE:-}}"
server_ip="$(config_value .env SERVER_IP || true)"
server_ip="${server_ip:-$(config_value runtime/generated/battlegroup.env SERVER_IP || true)}"
server_ip="${server_ip:-${SERVER_IP:-unknown}}"
if [ -z "$mode" ] || [ "$mode" = "unknown" ]; then
  if printf '%s' "$server_ip" | grep -Eq '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)'; then
    mode="local"
  elif [ "$server_ip" != "unknown" ] && [ -n "$server_ip" ]; then
    mode="public"
  else
    mode="unknown"
  fi
fi
case "$mode" in
  public)
    ok "Hosting mode: public"
    echo "     Make sure your firewall/router allows TCP ${rmq_game_port}, TCP ${rmq_game_http_port}, and the configured UDP game ranges."
    ;;
  local)
    ok "Hosting mode: local/LAN"
    echo "     Only players on the same local network should be expected to connect."
    ;;
  *)
    warn_msg "Hosting mode is unknown"
    echo "     Check SERVER_IP_MODE in .env."
    ;;
esac

advertised_ip="$(resolve_advertised_ip)"
bind_ip="$(resolve_bind_ip)"
nonlocal_bind="$(read_ipv4_ip_nonlocal_bind 2>/dev/null || true)"
if [ "$mode" = "public" ] \
  && is_ipv4 "$advertised_ip" \
  && is_ipv4 "$bind_ip" \
  && is_private_ipv4 "$bind_ip" \
  && [ "$advertised_ip" != "$bind_ip" ] \
  && [ "$nonlocal_bind" = "1" ]; then
  warn_msg "Public IP bind risk detected: net.ipv4.ip_nonlocal_bind=1 with SERVER_IP=$advertised_ip and SERVER_BIND_IP=$bind_ip"
  echo "     In NAT/double NAT, game sockets must bind to SERVER_BIND_IP while advertising SERVER_IP."
  echo "     Run: dune network fix"
fi

echo
if [ "$fail" -eq 0 ] && [ "$warn" -eq 0 ]; then
  echo "DOCTOR: no obvious issues found."
  exit 0
elif [ "$fail" -eq 0 ]; then
  echo "DOCTOR: warnings found. Review WARN lines above."
  exit 0
else
  echo "DOCTOR: issues found. Review FAIL lines above."
  exit 1
fi
