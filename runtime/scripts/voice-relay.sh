#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

COMPOSE_FILE="docker-compose.voice-relay.yml"
ENV_FILE="runtime/generated/voice-relay.env"
APPKEY_FILE="runtime/secrets/gme-appkey.txt"
CONTAINER="dune-voice-relay"
PROJECT="dune-voice-relay"
IMAGE="dune-voice-relay:dev"
DEFAULT_PORT=19790

usage() {
  cat <<'EOF2'
Usage:
  voice-relay.sh enable [--port N]  build the voice relay and start it (UDP, default 19790)
  voice-relay.sh disable            stop it and remove the container and image
  voice-relay.sh reconcile          start or stop it according to runtime/generated/voice-relay.env
  voice-relay.sh status

The relay forwards proximity voice between players who run the gme-voice-shim client
file. Enabling it also turns on GME voice tokens in the Director ([GmeSettings]); restart
the Director afterwards ("dune restart director", which restarts Survival_1) so it starts
issuing them, and forward the UDP port to this host. See docs/runtime/VOICE-RELAY.md.
EOF2
}

load_env() {
  DUNE_VOICE_RELAY_ENABLED=false
  VOICE_RELAY_PORT="$DEFAULT_PORT"
  if [ -r "$ENV_FILE" ]; then
    # shellcheck disable=SC1090
    . "$ENV_FILE"
  fi
}

host_ids() {
  if [ "$(id -u)" = "0" ] && [[ "${DUNE_HOST_UID:-}" =~ ^[0-9]+$ ]] && [[ "${DUNE_HOST_GID:-}" =~ ^[0-9]+$ ]]; then
    return
  fi
  DUNE_HOST_UID="$(id -u)"
  DUNE_HOST_GID="$(id -g)"
}

preserve_host_owner() {
  if [ "$(id -u)" = "0" ] && [[ "${DUNE_HOST_UID:-}" =~ ^[0-9]+$ ]] && [[ "${DUNE_HOST_GID:-}" =~ ^[0-9]+$ ]]; then
    chown "$DUNE_HOST_UID:$DUNE_HOST_GID" "$1"
  fi
}

write_env() {
  local enabled="$1" port="$2" tmp
  mkdir -p runtime/generated
  tmp="${ENV_FILE}.tmp-$$"
  printf 'DUNE_VOICE_RELAY_ENABLED=%s\nVOICE_RELAY_PORT=%s\n' "$enabled" "$port" >"$tmp"
  chmod 600 "$tmp" 2>/dev/null || true
  mv "$tmp" "$ENV_FILE"
  preserve_host_owner "$ENV_FILE"
}

# The GME AppKey: exactly 16 characters, shared by the Director (signs voice tokens) and the
# relay (checks them). Created once; kept across disable/enable so issued tokens stay valid.
ensure_appkey() {
  if [ ! -s "$APPKEY_FILE" ]; then
    mkdir -p "$(dirname "$APPKEY_FILE")"
    (umask 077 && openssl rand -hex 8 >"$APPKEY_FILE")
  fi
  chmod 600 "$APPKEY_FILE"
  preserve_host_owner "$APPKEY_FILE"
  if [ "$(tr -d '\r\n' <"$APPKEY_FILE" | wc -c)" -ne 16 ]; then
    echo "$APPKEY_FILE must hold exactly 16 characters." >&2
    exit 1
  fi
}

# Refuse a port the game servers use (client and server-to-server ranges: base..base+33)
# or that something else already listens on.
check_port() {
  local port="$1" client igw
  case "$port" in ''|*[!0-9]*) echo "Port must be a number." >&2; exit 2 ;; esac
  if [ "$port" -lt 1024 ] || [ "$port" -gt 65535 ]; then
    echo "Port must be between 1024 and 65535." >&2
    exit 2
  fi
  # shellcheck disable=SC1091
  [ -f .env ] && . ./.env
  # shellcheck disable=SC1091
  source runtime/scripts/runtime-env.sh
  client="$(resolve_client_port_base 2>/dev/null || true)"
  igw="$(resolve_igw_port_base 2>/dev/null || true)"
  case "$client" in ''|*[!0-9]*) client=7777 ;; esac
  case "$igw" in ''|*[!0-9]*) igw=7888 ;; esac
  if { [ "$port" -ge "$client" ] && [ "$port" -le $((client + 33)) ]; } ||
     { [ "$port" -ge "$igw" ] && [ "$port" -le $((igw + 33)) ]; }; then
    echo "UDP $port is inside the game server port ranges ($client-$((client + 33)), $igw-$((igw + 33)))." >&2
    exit 2
  fi
  if ! docker ps --format '{{.Names}}' | grep -qx "$CONTAINER" &&
     command -v ss >/dev/null 2>&1 && ss -Huln | awk '{print $4}' | grep -q ":${port}\$"; then
    echo "UDP $port is already in use on this host." >&2
    exit 2
  fi
}

compose() {
  host_ids
  load_env
  COMPOSE_PROJECT_NAME="$PROJECT" DUNE_HOST_UID="$DUNE_HOST_UID" DUNE_HOST_GID="$DUNE_HOST_GID" \
    VOICE_RELAY_PORT="$VOICE_RELAY_PORT" docker compose -f "$COMPOSE_FILE" "$@"
}

start_relay() {
  compose build dune-voice-relay
  compose up -d --force-recreate
}

stop_relay() {
  if [ -f "$COMPOSE_FILE" ] && docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER"; then
    compose down --remove-orphans
  fi
}

# Seconds to wait for the container's health check (a PING to itself) to pass (default 30).
wait_for_relay() {
  local attempt=1 limit="${DUNE_VOICE_RELAY_WAIT_SECONDS:-30}" health
  case "$limit" in ''|*[!0-9]*) limit=30 ;; esac
  while [ "$attempt" -le "$limit" ]; do
    health="$(docker inspect "$CONTAINER" --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' 2>/dev/null || true)"
    [ "$health" = "healthy" ] && return 0
    if docker exec "$CONTAINER" /usr/local/bin/dune-voice-relay -healthcheck >/dev/null 2>&1; then return 0; fi
    sleep 1
    attempt=$((attempt + 1))
  done
  return 1
}

director_has_gme() {
  grep -q '^\[GmeSettings\]' runtime/director/config/director_config.ini 2>/dev/null
}

status_relay() {
  load_env
  echo "Enabled: $DUNE_VOICE_RELAY_ENABLED (UDP $VOICE_RELAY_PORT)"
  if docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER"; then
    docker inspect "$CONTAINER" --format 'Container: {{.State.Status}}{{if .State.Health}} ({{.State.Health.Status}}){{end}}'
  else
    echo "Container: not created"
  fi
  if director_has_gme; then
    echo "Director: issues voice tokens"
  else
    echo "Director: voice tokens off$([ "$DUNE_VOICE_RELAY_ENABLED" = "true" ] && echo " (restart it: dune restart director)")"
  fi
}

case "${1:-status}" in
  enable)
    shift
    load_env
    port="$VOICE_RELAY_PORT"
    while [ $# -gt 0 ]; do
      case "$1" in
        --port) port="${2:-}"; shift 2 ;;
        --port=*) port="${1#--port=}"; shift ;;
        *) usage >&2; exit 2 ;;
      esac
    done
    check_port "$port"
    ensure_appkey
    write_env true "$port"
    start_relay
    if ! wait_for_relay; then
      echo "The voice relay did not answer on UDP $port in time. $(status_relay)" >&2
      echo "Inspect it with: docker logs $CONTAINER" >&2
      exit 1
    fi
    status_relay
    if ! director_has_gme; then
      echo "Next: restart the Director so it issues voice tokens (dune restart director; restarts Survival_1)."
    fi
    echo "Forward UDP $port to this host for players outside your network."
    ;;
  disable)
    load_env
    write_env false "$VOICE_RELAY_PORT"
    stop_relay
    docker image rm "$IMAGE" >/dev/null 2>&1 || true
    echo "State: disabled"
    if director_has_gme; then
      echo "Restart the Director to stop issuing voice tokens (dune restart director)."
    fi
    ;;
  reconcile)
    load_env
    if [ "$DUNE_VOICE_RELAY_ENABLED" = "true" ]; then start_relay; else stop_relay; fi
    ;;
  status) status_relay ;;
  help|--help|-h) usage ;;
  *) usage >&2; exit 2 ;;
esac
