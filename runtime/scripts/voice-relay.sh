#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

# shellcheck disable=SC1091
source runtime/scripts/host-file-ownership.sh

COMPOSE_FILE="docker-compose.voice-relay.yml"
ENV_FILE="runtime/generated/voice-relay.env"
# Touched whenever something the Director writes into [GmeSettings] changes (on/off, AppID,
# key), so the Console can tell from its mtime whether the Director needs a restart.
DIRECTOR_STAMP="runtime/generated/voice-relay.director-stamp"
APPKEY_FILE="runtime/secrets/gme-appkey.txt"
IDENTITY_FILE="runtime/secrets/voice-relay-identity.txt"
CONTAINER="dune-voice-relay"
PROJECT="dune-voice-relay"
IMAGE="dune-voice-relay:dev"
# The presence feed (runtime/voice-relay/feed.go): tells the relay who is online, kicked, banned or
# voice blocked. Voice works without it, so its failures only warn.
FEED="dune-voice-presence"
FEED_IMAGE="dune-voice-presence:dev"
PRESENCE_DIR="runtime/generated/voice-presence"
MODERATION_DIR="runtime/generated/voice-moderation"
KICKS_FILE="$MODERATION_DIR/kicks.tsv"
KICK_KEEP=604800 # the longest a voice token can last
DEFAULT_PORT=19790
DEFAULT_APPID=1000000001
DEFAULT_RANGE=10000
DEFAULT_BITRATE=24000
DEFAULT_TTL=24
# The signed voice-token library the Director loads instead of its own libAuthbuffer.so
# (runtime/voice-relay/authbuffer), and the hints it puts in each token (conf/token.conf, a
# directory mount so an atomic replace reaches the running Director).
AUTH_DIR="runtime/generated/voice-auth"
AUTH_LIB="$AUTH_DIR/libAuthbuffer.so"
AUTH_CONF_DIR="$AUTH_DIR/conf"
# What the installed library was built from, so a Director start only rebuilds after an update.
AUTH_SOURCE="$AUTH_DIR/source.sha256"
LOCK_FILE="runtime/generated/voice-relay.lock"
PROFILE_FILE="${DUNE_GAMEPLAY_PROFILE:-runtime/generated/gameplay-profile.ini}"
BATTLEYE_MESSAGE="BattlEye is not compatible with the Voice Relay: the voice client file can't load while BattlEye is on. Disable BattlEye (User Settings > Server Security, then restart the battlegroup) to use the Voice Relay."
EXIT_BATTLEYE=3

usage() {
  cat <<'EOF2'
Usage:
  voice-relay.sh enable [--port N] [--app-id N] [--max-range CM] [--bitrate BPS]
                        [--public-host HOST|auto] [--min-shim N|none] [--token-ttl HOURS]
                                    build the voice relay and start it (UDP, default 19790)
  voice-relay.sh configure [...]    change the same settings while it is on (a paused or stopped
                                    relay stays that way)
  voice-relay.sh disable            stop it and remove the container and image
  voice-relay.sh pause              turn voice off for players without a Director restart
  voice-relay.sh resume             turn it back on
  voice-relay.sh rotate-key         replace the GME AppKey (every issued voice token stops working)
  voice-relay.sh reconcile          start or stop it according to runtime/generated/voice-relay.env
                                    (run by start-all.sh: it starts with the battlegroup)
  voice-relay.sh stop               stop the container but keep it enabled (run by stop-all.sh)
  voice-relay.sh guard              stop it if BattlEye is on (run at every Director start)
  voice-relay.sh prepare            after an update, rebuild the token library and a running relay
                                    (run at every Director start)
  voice-relay.sh kicked FLS-ID|all  end a kicked player's voice now (run by "dune admin kick")
  voice-relay.sh battleye           print "on" or "off": the server's BattlEye setting
  voice-relay.sh status             state, health and the relay's identity fingerprint
  voice-relay.sh token-conf         rewrite the token hints file (run at every Director start)

The relay can't run while BattlEye is on (globally, or for any map or partition): players
would need BattlEye, and BattlEye blocks the voice client file. "enable" refuses (exit 3),
and "guard"/"reconcile" stop a running relay with a warning.

The relay forwards proximity voice between players who run the gme-voice-shim client
file. Enabling it also turns on signed GME voice tokens in the Director ([GmeSettings] and a
replacement libAuthbuffer.so); restart the Director afterwards ("dune restart director",
which restarts Survival_1) so it starts issuing them, and forward the UDP port to this host.
Port, range, bitrate, public host, minimum shim version and pause/resume reach players in
their next token without a Director restart; the token lifetime and AppID need one.
See docs/runtime/VOICE-RELAY.md.
EOF2
}

load_env() {
  DUNE_VOICE_RELAY_ENABLED=false
  VOICE_RELAY_PORT="$DEFAULT_PORT"
  VOICE_RELAY_APPID="$DEFAULT_APPID"
  VOICE_RELAY_MAX_RANGE="$DEFAULT_RANGE"
  VOICE_RELAY_LOG_PINGS=0
  VOICE_RELAY_STOPPED_REASON=""
  VOICE_RELAY_BITRATE="$DEFAULT_BITRATE"
  VOICE_RELAY_PUBLIC_HOST=""
  VOICE_MIN_SHIM_VERSION=""
  VOICE_TOKEN_TTL_HOURS="$DEFAULT_TTL"
  VOICE_RELAY_PAUSED=false
  [ -r "$ENV_FILE" ] || return 0
  # Read as data, not sourced: only known keys, and only values of the expected shape.
  local key value
  while IFS='=' read -r key value || [ -n "$key" ]; do
    case "$key" in
      DUNE_VOICE_RELAY_ENABLED) [ "$value" = "true" ] && DUNE_VOICE_RELAY_ENABLED=true ;;
      VOICE_RELAY_PAUSED) [ "$value" = "true" ] && VOICE_RELAY_PAUSED=true ;;
      VOICE_RELAY_PORT|VOICE_RELAY_APPID|VOICE_RELAY_MAX_RANGE|VOICE_RELAY_LOG_PINGS|VOICE_RELAY_BITRATE|VOICE_MIN_SHIM_VERSION|VOICE_TOKEN_TTL_HOURS)
        case "$value" in ''|*[!0-9]*) ;; *) [ "${#value}" -le 10 ] && printf -v "$key" '%s' "$value" ;; esac ;;
      VOICE_RELAY_PUBLIC_HOST) valid_host "$value" && VOICE_RELAY_PUBLIC_HOST="$value" ;;
      VOICE_RELAY_STOPPED_REASON) [ "$value" = "battleye" ] && VOICE_RELAY_STOPPED_REASON=battleye ;;
    esac
  done <"$ENV_FILE"
  return 0
}

# A hostname or IPv4 address for the token's relay-host hint (authbuffer.c accepts the same).
valid_host() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$ ]]
}

# Serialises changes between the CLI, the Console, install.sh and the Director start, so two of
# them never rewrite the env file or run compose at the same time. Skipped where flock is absent.
# Opened read-only, and owned by the installation owner even when root creates it, so a run as
# root never locks the owner out. Polled: busybox's flock has no timeout.
take_lock() {
  local limit="$1" waited=0
  command -v flock >/dev/null 2>&1 || return 0
  mkdir -p runtime/generated
  if [ -L "$LOCK_FILE" ]; then
    echo "$LOCK_FILE is a symbolic link; refusing to use it." >&2
    exit 1
  fi
  [ -e "$LOCK_FILE" ] || (umask 022 && : >>"$LOCK_FILE")
  preserve_host_owner "$LOCK_FILE"
  exec 9<"$LOCK_FILE"
  while ! flock -n 9; do
    [ "$waited" -lt "$limit" ] || return 1
    sleep 1
    waited=$((waited + 1))
  done
}

# The installation owner when run as root (the relay and its secret files use it), else the caller.
host_ids() {
  local owner
  if [ "$(id -u)" != "0" ]; then
    DUNE_HOST_UID="$(id -u)"
    DUNE_HOST_GID="$(id -g)"
  elif ! [[ "${DUNE_HOST_UID:-}" =~ ^[0-9]+$ && "${DUNE_HOST_GID:-}" =~ ^[0-9]+$ ]]; then
    owner="$(dune_resolve_host_owner)"
    DUNE_HOST_UID="${owner%%:*}"
    DUNE_HOST_GID="${owner#*:}"
  fi
}

preserve_host_owner() {
  [ "$(id -u)" = "0" ] || return 0
  host_ids
  chown -h "$DUNE_HOST_UID:$DUNE_HOST_GID" "$1"
}

touch_director_stamp() {
  : >"$DIRECTOR_STAMP"
  preserve_host_owner "$DIRECTOR_STAMP"
}

write_env() {
  local enabled="$1" tmp old=""
  mkdir -p runtime/generated
  if [ -r "$ENV_FILE" ]; then
    old="$(sed -n 's/^DUNE_VOICE_RELAY_ENABLED=//p;s/^VOICE_RELAY_APPID=//p;s/^VOICE_TOKEN_TTL_HOURS=//p' "$ENV_FILE" | tr '\n' ' ')"
  fi
  # mktemp: a new 0600 file with an unpredictable name, never a planted link.
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
  {
    printf 'DUNE_VOICE_RELAY_ENABLED=%s\nVOICE_RELAY_PORT=%s\nVOICE_RELAY_APPID=%s\n' \
      "$enabled" "$VOICE_RELAY_PORT" "$VOICE_RELAY_APPID"
    printf 'VOICE_TOKEN_TTL_HOURS=%s\nVOICE_RELAY_MAX_RANGE=%s\nVOICE_RELAY_LOG_PINGS=%s\n' \
      "$VOICE_TOKEN_TTL_HOURS" "$VOICE_RELAY_MAX_RANGE" "$VOICE_RELAY_LOG_PINGS"
    printf 'VOICE_RELAY_STOPPED_REASON=%s\nVOICE_RELAY_BITRATE=%s\nVOICE_RELAY_PUBLIC_HOST=%s\n' \
      "$VOICE_RELAY_STOPPED_REASON" "$VOICE_RELAY_BITRATE" "$VOICE_RELAY_PUBLIC_HOST"
    printf 'VOICE_MIN_SHIM_VERSION=%s\nVOICE_RELAY_PAUSED=%s\n' "$VOICE_MIN_SHIM_VERSION" "$VOICE_RELAY_PAUSED"
  } >"$tmp"
  chmod 600 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$ENV_FILE"
  preserve_host_owner "$ENV_FILE"
  # The Director reads the AppID and token lifetime at start; the rest reaches it through token.conf.
  if [ "$old" != "$enabled $VOICE_RELAY_APPID $VOICE_TOKEN_TTL_HOURS " ]; then touch_director_stamp; fi
  write_token_conf "$enabled"
}

# The per-token hints authbuffer.c reads on every token it issues: no secret, so 0644.
write_token_conf() {
  local enabled="${1:-$DUNE_VOICE_RELAY_ENABLED}" on=1 tmp
  if [ "$enabled" != "true" ] || [ "$VOICE_RELAY_PAUSED" = "true" ]; then on=0; fi
  refuse_symlink "$AUTH_DIR"
  refuse_symlink "$AUTH_CONF_DIR"
  mkdir -p "$AUTH_CONF_DIR"
  refuse_symlink "$AUTH_CONF_DIR/token.conf"
  tmp="$(mktemp "$AUTH_CONF_DIR/token.conf.XXXXXX")"
  {
    printf 'port=%s\nmax_range=%s\nbitrate=%s\nenabled=%s\n' \
      "$VOICE_RELAY_PORT" "$VOICE_RELAY_MAX_RANGE" "$VOICE_RELAY_BITRATE" "$on"
    if [ -n "$VOICE_RELAY_PUBLIC_HOST" ]; then printf 'host=%s\n' "$VOICE_RELAY_PUBLIC_HOST"; fi
    if [ -n "$VOICE_MIN_SHIM_VERSION" ]; then printf 'min_shim=%s\n' "$VOICE_MIN_SHIM_VERSION"; fi
  } >"$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$AUTH_CONF_DIR/token.conf"
  chmod 755 "$AUTH_DIR" "$AUTH_CONF_DIR"
  preserve_host_owner "$AUTH_DIR"
  preserve_host_owner "$AUTH_CONF_DIR"
  preserve_host_owner "$AUTH_CONF_DIR/token.conf"
}

# Copies the library out of the freshly built relay image (no buildx needed). A changed
# library only reaches the Director when it restarts, so the stamp asks for one.
install_authbuffer() {
  local cid tmp
  refuse_symlink "$AUTH_DIR"
  refuse_symlink "$AUTH_LIB"
  mkdir -p "$AUTH_DIR"
  tmp="$(mktemp "$AUTH_LIB.XXXXXX")"
  cid="$(docker create "$IMAGE" -healthcheck)"
  if ! docker cp "$cid:/usr/local/lib/dune-voice/libAuthbuffer.so" "$tmp" >/dev/null; then
    docker rm "$cid" >/dev/null 2>&1 || true
    rm -f "$tmp"
    echo "Could not copy the voice token library out of $IMAGE." >&2
    exit 1
  fi
  docker rm "$cid" >/dev/null 2>&1 || true
  if [ ! -s "$tmp" ]; then
    rm -f "$tmp"
    echo "The voice token library in $IMAGE is empty." >&2
    exit 1
  fi
  chmod 644 "$tmp"
  if [ -f "$AUTH_LIB" ] && cmp -s "$tmp" "$AUTH_LIB"; then
    rm -f "$tmp"
  else
    mv -f "$tmp" "$AUTH_LIB"
    touch_director_stamp
  fi
  chmod 755 "$AUTH_DIR"
  preserve_host_owner "$AUTH_DIR"
  preserve_host_owner "$AUTH_LIB"
}

# BattlEye on anywhere (global, a map or a partition override) in the gameplay profile. The
# stack passes no BattlEye launch argument, so this setting is the only switch.
battleye_on() {
  [ -r "$PROFILE_FILE" ] &&
    grep -Eiq '^[[:space:]]*BattlEye\.Enabled[[:space:]]*=[[:space:]]*"?(true|1)"?[[:space:]]*([;#].*)?$' "$PROFILE_FILE"
}

# Stops a running relay because BattlEye is on, and records why, so status and the Console can
# say so. Turning it back on is refused until BattlEye is off.
stop_for_battleye() {
  load_env
  [ "$DUNE_VOICE_RELAY_ENABLED" = "true" ] || return 0
  VOICE_RELAY_STOPPED_REASON=battleye
  write_env false
  stop_relay
  echo "Warning: the Voice Relay was stopped. $BATTLEYE_MESSAGE" >&2
}

# A secret file must be a plain file: as root, chmod/chown would follow a planted symlink.
refuse_symlink() {
  if [ -L "$1" ]; then
    echo "$1 is a symbolic link; refusing to use it as a secret." >&2
    exit 1
  fi
}

# 16 characters from [A-Za-z0-9] (about 95 bits), the length GME requires.
new_appkey() {
  local key=""
  while [ "${#key}" -lt 16 ]; do
    key="$key$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9')"
  done
  printf '%s' "${key:0:16}"
}

# The GME AppKey, shared by the Director (signs voice tokens) and the relay (checks them).
# Created once; kept across disable/enable so issued tokens stay valid.
ensure_appkey() {
  refuse_symlink "$APPKEY_FILE"
  if [ ! -s "$APPKEY_FILE" ]; then
    mkdir -p "$(dirname "$APPKEY_FILE")"
    (umask 077 && new_appkey >"$APPKEY_FILE")
  fi
  chmod 600 "$APPKEY_FILE"
  preserve_host_owner "$APPKEY_FILE"
  if [ "$(tr -d '\r\n' <"$APPKEY_FILE" | wc -c)" -ne 16 ]; then
    echo "$APPKEY_FILE must hold exactly 16 characters." >&2
    exit 1
  fi
}

# The relay's long-term X25519 key. Clients pin it, so it is never rotated automatically.
ensure_identity() {
  refuse_symlink "$IDENTITY_FILE"
  if [ ! -s "$IDENTITY_FILE" ]; then
    mkdir -p "$(dirname "$IDENTITY_FILE")"
    (umask 077 && openssl rand -hex 32 >"$IDENTITY_FILE")
  fi
  chmod 600 "$IDENTITY_FILE"
  preserve_host_owner "$IDENTITY_FILE"
}

check_number() {
  local name="$1" value="$2" lo="$3" hi="$4"
  case "$value" in ''|*[!0-9]*) echo "$name must be a number." >&2; exit 2 ;; esac
  if [ "${#value}" -gt 10 ] || [ "$value" -lt "$lo" ] || [ "$value" -gt "$hi" ]; then
    echo "$name must be between $lo and $hi." >&2
    exit 2
  fi
}

# Refuse a port the game servers use (client and server-to-server ranges: base..base+33)
# or that something else already listens on.
check_port() {
  local port="$1" current="$VOICE_RELAY_PORT" client igw
  check_number "Port" "$port" 1024 65535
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
  # Its own port is in use while it runs; any other port must be free.
  if { [ "$port" != "$current" ] || ! docker ps --format '{{.Names}}' | grep -qx "$CONTAINER"; } &&
     command -v ss >/dev/null 2>&1 && ss -Huln | awk '{print $4}' | grep -q ":${port}\$"; then
    echo "UDP $port is already in use on this host." >&2
    exit 2
  fi
}

# Voice rooms are "<battlegroup ID without hyphens>_<n>_<map>"; the relay only accepts those.
room_prefix() {
  local bg=""
  if [ -r runtime/generated/battlegroup.env ]; then
    bg="$(sed -n 's/^BATTLEGROUP_ID=//p' runtime/generated/battlegroup.env | head -n 1 | tr -d "\"'\r-")"
  fi
  [ -n "$bg" ] && printf '%s_' "$bg"
  return 0
}

# The feed reads the game database as the game's own role; its connections are read-only. In
# subshells: .env must not change this script's settings.
feed_db_port() (
  set +eu
  # shellcheck disable=SC1091
  [ -f .env ] && . ./.env >/dev/null 2>&1
  # shellcheck disable=SC1091
  source runtime/scripts/runtime-env.sh
  resolve_postgres_port 2>/dev/null || echo 15432
)
feed_db_password() (
  set +eu
  # shellcheck disable=SC1091
  [ -f .env ] && . ./.env >/dev/null 2>&1
  printf '%s' "${DUNE_DB_PASSWORD:-dune}"
)

compose() {
  host_ids
  load_env
  VOICE_PRESENCE_DB_PORT="$(feed_db_port)" VOICE_PRESENCE_DB_PASSWORD="$(feed_db_password)" \
  DUNE_HOST_REPO_ROOT="${DUNE_HOST_REPO_ROOT:-$(pwd -P)}" \
  COMPOSE_PROJECT_NAME="$PROJECT" DUNE_HOST_UID="$DUNE_HOST_UID" DUNE_HOST_GID="$DUNE_HOST_GID" \
    VOICE_RELAY_PORT="$VOICE_RELAY_PORT" VOICE_RELAY_APPID="$VOICE_RELAY_APPID" \
    VOICE_RELAY_MAX_RANGE="$VOICE_RELAY_MAX_RANGE" VOICE_RELAY_LOG_PINGS="$VOICE_RELAY_LOG_PINGS" \
    VOICE_RELAY_ROOM_PREFIX="$(room_prefix)" docker compose -f "$COMPOSE_FILE" "$@"
}

source_digest() {
  find runtime/voice-relay -type f -print | LC_ALL=C sort | while IFS= read -r file; do sha256sum "$file"; done |
    sha256sum | cut -d' ' -f1
}

# Created here, as the installation owner: Docker would make a missing bind mount as root.
ensure_presence_dirs() {
  local dir
  for dir in "$PRESENCE_DIR" "$MODERATION_DIR"; do
    refuse_symlink "$dir"
    mkdir -p "$dir"
    chmod 700 "$dir"
    preserve_host_owner "$dir"
  done
}

start_feed() {
  ensure_presence_dirs
  compose up -d "$@" "$FEED" ||
    echo "Warning: the voice presence feed did not start, so kicks and voice blocks aren't enforced. See: docker logs $FEED" >&2
}

build_relay() {
  local digest tmp
  digest="$(source_digest)"
  compose build dune-voice-relay
  install_authbuffer
  if ! compose build "$FEED"; then
    echo "Warning: the voice presence feed could not be built; the next start tries again." >&2
    return 0
  fi
  refuse_symlink "$AUTH_SOURCE"
  tmp="$(mktemp "$AUTH_SOURCE.XXXXXX")"
  printf '%s\n' "$digest" >"$tmp"
  mv -f "$tmp" "$AUTH_SOURCE"
  preserve_host_owner "$AUTH_SOURCE"
}

start_relay() {
  ensure_appkey
  ensure_identity
  build_relay
  ensure_presence_dirs
  compose up -d --force-recreate dune-voice-relay
  start_feed --force-recreate
}

relay_exists() {
  docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER"
}

# A settings change or a new key (re)starts the relay only where it is meant to run: it is already
# up, or the battlegroup is (the Director runs) and nothing forbids it.
relay_wanted() {
  [ "$DUNE_VOICE_RELAY_ENABLED" = "true" ] && [ "$VOICE_RELAY_PAUSED" != "true" ] || return 1
  relay_exists && return 0
  ! battleye_on && docker ps --format '{{.Names}}' | grep -qx dune-director
}

stop_relay() {
  if [ -f "$COMPOSE_FILE" ] && { relay_exists || docker ps -a --format '{{.Names}}' | grep -qx "$FEED"; }; then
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

# The running Director loads the signed-token library (start-director.sh mounts it).
director_signs_tokens() {
  docker inspect dune-director --format '{{range .Mounts}}{{println .Destination}}{{end}}' 2>/dev/null |
    grep -qx '/Tools/Battlegroups/Director/BattlegroupDirector/libAuthbuffer.so'
}

# live, stale (how old) or stopped, from the feed's container and its file's header.
presence_state() {
  local at="" age
  if ! docker ps --format '{{.Names}}' | grep -qx "$FEED"; then
    echo "stopped (kicks and voice blocks made now aren't enforced until it runs)"
    return
  fi
  [ ! -r "$PRESENCE_DIR/state.tsv" ] || at="$(sed -n '1s/^DVP1\t\([0-9]\{1,10\}\)$/\1/p' "$PRESENCE_DIR/state.tsv")"
  if [ -z "$at" ]; then
    echo "starting"
    return
  fi
  age=$(($(date +%s) - at))
  if [ "$age" -le 30 ]; then echo "live"; else echo "stale (last read the database ${age} s ago)"; fi
}

# Appends one line, so two kicks at once can't lose each other. Old ones are dropped under the lock.
record_kick() {
  local id="$1" locked="$2" now tmp
  ensure_presence_dirs
  refuse_symlink "$KICKS_FILE"
  now="$(date +%s)"
  [ -e "$KICKS_FILE" ] || (umask 077 && : >>"$KICKS_FILE")
  if [ "$locked" = "1" ] && [ "$(wc -l <"$KICKS_FILE")" -gt 500 ]; then
    tmp="$(mktemp "$KICKS_FILE.XXXXXX")"
    awk -F '\t' -v keep="$((now - KICK_KEEP))" 'NF == 2 && $2 >= keep' "$KICKS_FILE" >"$tmp"
    mv -f "$tmp" "$KICKS_FILE"
  fi
  printf '%s\t%s\n' "$id" "$now" >>"$KICKS_FILE"
  chmod 600 "$KICKS_FILE"
  preserve_host_owner "$KICKS_FILE"
}

status_relay() {
  load_env
  echo "Enabled: $DUNE_VOICE_RELAY_ENABLED (UDP $VOICE_RELAY_PORT, range $VOICE_RELAY_MAX_RANGE cm, bitrate $VOICE_RELAY_BITRATE)"
  if [ "$VOICE_RELAY_PAUSED" = "true" ]; then echo "Paused: yes (dune voice-relay resume)"; fi
  if docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER"; then
    docker inspect "$CONTAINER" --format 'Container: {{.State.Status}}{{if .State.Health}} ({{.State.Health.Status}}){{end}}'
    fp="$(docker exec "$CONTAINER" /usr/local/bin/dune-voice-relay -fingerprint 2>/dev/null || true)"
    [ -n "$fp" ] && echo "Identity: $fp (players can set relay_pin=$fp)"
  else
    echo "Container: not created"
  fi
  if director_has_gme && director_signs_tokens; then
    echo "Director: issues signed voice tokens (valid ${VOICE_TOKEN_TTL_HOURS} h)"
  elif director_has_gme; then
    echo "Director: issues unsigned voice tokens, which the relay refuses (restart it: dune restart director)"
  else
    echo "Director: voice tokens off$([ "$DUNE_VOICE_RELAY_ENABLED" = "true" ] && echo " (restart it: dune restart director)")"
  fi
  if [ "$DUNE_VOICE_RELAY_ENABLED" = "true" ] && relay_exists; then echo "Presence: $(presence_state)"; fi
  if battleye_on; then
    echo "BattlEye: on. $BATTLEYE_MESSAGE"
  fi
  if [ "$VOICE_RELAY_STOPPED_REASON" = "battleye" ]; then
    echo "Note: the relay was stopped because BattlEye was turned on."
  fi
}

case "${1:-status}" in
  guard|prepare|kicked)
    # Run at every Director start, or kick: nothing to do, and no lock to wait for, while the relay is off.
    load_env
    [ "$DUNE_VOICE_RELAY_ENABLED" = "true" ] || exit 0 ;;
esac

case "${1:-status}" in
  # A battlegroup or host shutdown must not wait for an image build.
  kicked) if take_lock 2; then kick_locked=1; else kick_locked=0; fi ;;
  stop) take_lock 10 || echo "Another voice relay change is still running; stopping anyway." >&2 ;;
  enable|configure|disable|pause|resume|rotate-key|reconcile|guard|prepare|token-conf)
    take_lock 900 || { echo "Another voice relay change is still running." >&2; exit 1; } ;;
esac

case "${1:-status}" in
  enable|configure)
    action="$1"
    shift
    load_env
    if [ "$action" = "configure" ] && [ "$DUNE_VOICE_RELAY_ENABLED" != "true" ]; then
      echo "The voice relay is not enabled." >&2
      exit 1
    fi
    port="$VOICE_RELAY_PORT"
    while [ $# -gt 0 ]; do
      case "$1" in
        --port) port="${2:-}"; shift 2 ;;
        --port=*) port="${1#--port=}"; shift ;;
        --app-id) VOICE_RELAY_APPID="${2:-}"; shift 2 ;;
        --app-id=*) VOICE_RELAY_APPID="${1#--app-id=}"; shift ;;
        --max-range) VOICE_RELAY_MAX_RANGE="${2:-}"; shift 2 ;;
        --max-range=*) VOICE_RELAY_MAX_RANGE="${1#--max-range=}"; shift ;;
        --bitrate) VOICE_RELAY_BITRATE="${2:-}"; shift 2 ;;
        --bitrate=*) VOICE_RELAY_BITRATE="${1#--bitrate=}"; shift ;;
        --public-host) public_host="${2:-}"; shift 2 ;;
        --public-host=*) public_host="${1#--public-host=}"; shift ;;
        --min-shim) min_shim="${2:-}"; shift 2 ;;
        --min-shim=*) min_shim="${1#--min-shim=}"; shift ;;
        --token-ttl) VOICE_TOKEN_TTL_HOURS="${2:-}"; shift 2 ;;
        --token-ttl=*) VOICE_TOKEN_TTL_HOURS="${1#--token-ttl=}"; shift ;;
        *) usage >&2; exit 2 ;;
      esac
    done
    if battleye_on; then
      echo "$BATTLEYE_MESSAGE" >&2
      exit "$EXIT_BATTLEYE"
    fi
    check_port "$port"
    check_number "App ID" "$VOICE_RELAY_APPID" 1 4294967295
    check_number "Max range" "$VOICE_RELAY_MAX_RANGE" 1000 50000
    check_number "Bitrate" "$VOICE_RELAY_BITRATE" 12000 64000
    check_number "Token lifetime (hours)" "$VOICE_TOKEN_TTL_HOURS" 1 168
    case "${public_host-unset}" in
      unset) ;;
      auto|'') VOICE_RELAY_PUBLIC_HOST="" ;;
      *) valid_host "$public_host" || { echo "Public host must be a hostname or IPv4 address." >&2; exit 2; }
         VOICE_RELAY_PUBLIC_HOST="$public_host" ;;
    esac
    case "${min_shim-unset}" in
      unset) ;;
      none|'') VOICE_MIN_SHIM_VERSION="" ;;
      *) check_number "Minimum shim version" "$min_shim" 1 65535; VOICE_MIN_SHIM_VERSION="$min_shim" ;;
    esac
    VOICE_RELAY_PORT="$port"
    VOICE_RELAY_STOPPED_REASON=""
    [ "$action" = "configure" ] || VOICE_RELAY_PAUSED=false
    write_env true
    if [ "$action" = "configure" ] && ! relay_wanted; then
      echo "Saved. The voice relay is not running; it uses the new settings when it starts."
      exit 0
    fi
    start_relay
    if ! wait_for_relay; then
      echo "The voice relay did not answer on UDP $port in time. $(status_relay)" >&2
      echo "Inspect it with: docker logs $CONTAINER" >&2
      exit 1
    fi
    status_relay
    if ! director_has_gme || ! director_signs_tokens; then
      echo "Next: restart the Director so it issues signed voice tokens (dune restart director; restarts Survival_1)."
    fi
    echo "Forward UDP $port to this host for players outside your network."
    ;;
  pause)
    load_env
    if [ "$DUNE_VOICE_RELAY_ENABLED" != "true" ]; then echo "The voice relay is not enabled." >&2; exit 1; fi
    VOICE_RELAY_PAUSED=true
    write_env true
    stop_relay
    echo "State: paused. New voice tokens tell players voice is off; no Director restart needed."
    ;;
  resume)
    load_env
    if [ "$DUNE_VOICE_RELAY_ENABLED" != "true" ]; then echo "The voice relay is not enabled." >&2; exit 1; fi
    if battleye_on; then
      echo "$BATTLEYE_MESSAGE" >&2
      exit "$EXIT_BATTLEYE"
    fi
    VOICE_RELAY_PAUSED=false
    write_env true
    start_relay
    wait_for_relay || { echo "The voice relay did not answer in time; see docker logs $CONTAINER" >&2; exit 1; }
    echo "State: running. Players get voice again with their next token (map change or relog)."
    ;;
  token-conf)
    load_env
    write_token_conf
    ;;
  disable)
    load_env
    VOICE_RELAY_STOPPED_REASON=""
    VOICE_RELAY_PAUSED=false
    write_env false
    stop_relay
    docker image rm "$IMAGE" "$FEED_IMAGE" >/dev/null 2>&1 || true
    echo "State: disabled"
    if director_has_gme; then
      echo "Restart the Director to stop issuing voice tokens (dune restart director)."
    fi
    ;;
  rotate-key)
    load_env
    refuse_symlink "$APPKEY_FILE"
    mkdir -p "$(dirname "$APPKEY_FILE")"
    tmp="$(mktemp "${APPKEY_FILE}.XXXXXX")"
    new_appkey >"$tmp"
    mv -f "$tmp" "$APPKEY_FILE"
    ensure_appkey
    mkdir -p runtime/generated
    touch_director_stamp
    echo "New GME AppKey written. Every voice token issued so far stops working."
    if relay_wanted; then
      start_relay >/dev/null
      wait_for_relay || { echo "The voice relay did not come back; see docker logs $CONTAINER" >&2; exit 1; }
    fi
    echo "Next: dune restart director (restarts Survival_1), so players get tokens for the new key."
    ;;
  reconcile)
    load_env
    if [ "$DUNE_VOICE_RELAY_ENABLED" = "true" ] && battleye_on; then
      stop_for_battleye
    elif [ "$DUNE_VOICE_RELAY_ENABLED" = "true" ] && [ "$VOICE_RELAY_PAUSED" = "true" ]; then
      write_token_conf
      stop_relay
    elif [ "$DUNE_VOICE_RELAY_ENABLED" = "true" ]; then
      write_token_conf
      start_relay
    else
      stop_relay
    fi
    ;;
  stop)
    stop_relay
    ;;
  guard)
    if battleye_on; then stop_for_battleye; fi
    ;;
  prepare)
    digest="$(source_digest)"
    if [ -s "$AUTH_LIB" ] && [ "$(cat "$AUTH_SOURCE" 2>/dev/null || true)" = "$digest" ]; then exit 0; fi
    ensure_appkey
    ensure_identity
    build_relay
    # A running relay moves to the new build with the library; a stopped one is started later.
    if relay_exists; then
      ensure_presence_dirs
      compose up -d dune-voice-relay
      start_feed
    fi
    ;;
  kicked)
    case "${2:-}" in
      all|'*') record_kick '*' "$kick_locked" ;;
      *)
        if ! [[ "${2:-}" =~ ^[A-Fa-f0-9]{15,64}$ ]]; then
          echo "A player's FLS ID, or all." >&2
          exit 2
        fi
        record_kick "$(printf '%s' "$2" | tr 'a-f' 'A-F')" "$kick_locked" ;;
    esac
    ;;
  battleye)
    if battleye_on; then echo on; else echo off; fi
    ;;
  status) status_relay ;;
  help|--help|-h) usage ;;
  *) usage >&2; exit 2 ;;
esac
