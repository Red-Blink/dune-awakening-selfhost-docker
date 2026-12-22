#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

# shellcheck disable=SC1091
. runtime/scripts/compose-project.sh
. runtime/scripts/lib/console-leftovers.sh
MAIN_PROJECT_NAME="$(dune_resolve_compose_project_name "$(pwd -P)")"
export DUNE_COMPOSE_PROJECT_NAME="$MAIN_PROJECT_NAME"

WEB_COMPOSE="docker-compose.web.yml"
WEB_SERVICE="redblink-dune-docker-console"
PROJECT_NAME="${DUNE_WEB_COMPOSE_PROJECT_NAME:-dune-awakening-selfhost-docker}"
HOST_ROOT="${DUNE_HOST_REPO_ROOT:-$(pwd -P)}"

usage() {
  cat <<'EOF'
Usage:
  dune console restart
  dune console reload
  dune console status

Commands:
  restart   Rebuild and restart the Dune Docker Console safely.
  reload    Recreate the Console container without rebuilding the image, so it
            picks up a changed .env. Seconds rather than minutes.
            Both stop any leftover rollback copy of the Console (it would take
            the web port) and check that the new build is the one answering.
  status    Show the Dune Docker Console container and URL.
EOF
}

detect_web_console_ip() {
  local ip=""
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i=1; i<=NF; i++) if ($i == "src") { print $(i + 1); exit } }' || true)"
  fi
  if [ -z "$ip" ] && command -v hostname >/dev/null 2>&1; then
    ip="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -Ev '^(127\.|169\.254\.|172\.17\.|172\.18\.|172\.19\.|172\.2[0-9]\.|172\.3[0-1]\.)' | head -n1 || true)"
  fi
  printf '%s' "${ip:-127.0.0.1}"
}

# Prints 1 when no port is named anywhere, so web_console_port is only the 8088 default.
web_console_port_guessed() {
  local port="${ADMIN_WEB_PORT:-${ADMIN_BIND_PORT:-}}"
  if [ -z "$port" ] && [ -f .env ]; then
    port="$(awk -F= '/^(ADMIN_BIND_PORT|ADMIN_WEB_PORT)=/ {print $2; exit}' .env | tr -d '[:space:]"'\''' || true)"
  fi
  if [ -n "$port" ]; then printf 0; else printf 1; fi
}

web_console_port() {
  local port="${ADMIN_WEB_PORT:-${ADMIN_BIND_PORT:-}}"
  if [ -z "$port" ] && [ -f .env ]; then
    port="$(awk -F= '/^(ADMIN_BIND_PORT|ADMIN_WEB_PORT)=/ {print $2; exit}' .env | tr -d '[:space:]"'\''' || true)"
  fi
  printf '%s' "${port:-8088}"
}

print_url() {
  echo "Open Dune Docker Console in your browser:"
  echo "  http://$(detect_web_console_ip):$(web_console_port)"
}

persist_env_value() {
  local key="$1"
  local value="$2"
  local env_file=".env"
  local tmp_file

  touch "$env_file"
  tmp_file="$(mktemp)"
  awk -v key="$key" -v value="$value" '
    BEGIN { found = 0 }
    $0 ~ "^" key "=" {
      print key "=" value
      found = 1
      next
    }
    { print }
    END {
      if (!found) {
        print key "=" value
      }
    }
  ' "$env_file" >"$tmp_file"
  mv "$tmp_file" "$env_file"
}

prepare_docker_socket_gid() {
  if [ -z "${DOCKER_SOCKET_GID:-}" ] && [ -S /var/run/docker.sock ] && command -v stat >/dev/null 2>&1; then
    DOCKER_SOCKET_GID="$(stat -c '%g' /var/run/docker.sock 2>/dev/null || true)"
  fi
  export DOCKER_SOCKET_GID="${DOCKER_SOCKET_GID:-0}"
  persist_env_value DOCKER_SOCKET_GID "$DOCKER_SOCKET_GID"
}

prepare_host_user_ids() {
  export DUNE_HOST_UID="${DUNE_HOST_UID:-$(id -u)}"
  export DUNE_HOST_GID="${DUNE_HOST_GID:-$(id -g)}"
}

require_compose() {
  if [ ! -f "$WEB_COMPOSE" ]; then
    echo "Missing $WEB_COMPOSE. Run this from the repo root."
    exit 1
  fi
  if ! command -v docker >/dev/null 2>&1; then
    echo "Docker is not available."
    exit 1
  fi
}

# Fails (exit 1) when a build other than the one just started answers the web port, the
# same rule self-update.sh applies (console_finish_verify): when no web port is configured
# the port is only the 8088 default, and a mismatch there is a warning, not a failure.
# $1 is 1 when the image was just rebuilt: then an answer that cannot confirm its build
# is a failure too (an older build is still serving). Without a rebuild (reload) it only
# warns. A Console that does not answer in time only warns: nothing is being served
# silently, and a slow host should not turn a good restart into a failure.
verify_answering_build() {
  local known=1
  [ "$(web_console_port_guessed)" = 1 ] && known=0
  console_finish_verify "$WEB_SERVICE" "$(web_console_port)" "$known" "$(detect_web_console_ip)" "${1:-0}" || exit 1
}

restart_console() {
  local previous_image_id current_image_id
  require_compose
  dune_persist_compose_project_name "$(pwd -P)" "$MAIN_PROJECT_NAME"
  prepare_docker_socket_gid
  prepare_host_user_ids
  # Resolves the hosted-bot wizard's Discord OAuth client secret on the
  # HOST, before docker
  # compose starts the console -- see console-secrets-env.sh's own
  # comment on export_discord_hosted_bot_oauth_client_secret() for why
  # this can't happen container-side, and why self-update.sh's own
  # console-recreation paths need the identical call.
  if [ -f runtime/scripts/lib/console-secrets-env.sh ]; then
    # shellcheck disable=SC1091
    . runtime/scripts/lib/console-secrets-env.sh
    export_discord_hosted_bot_oauth_client_secret
  fi
  export ADMIN_BIND_PORT="${ADMIN_WEB_PORT:-${ADMIN_BIND_PORT:-}}"
  mkdir -p runtime/generated
  previous_image_id="$(docker image inspect --format '{{.Id}}' redblink-dune-docker-console:dev 2>/dev/null || true)"
  echo "Rebuilding Dune Docker Console..."
  COMPOSE_PROJECT_NAME="$PROJECT_NAME" DUNE_COMPOSE_PROJECT_NAME="$MAIN_PROJECT_NAME" DUNE_HOST_REPO_ROOT="$HOST_ROOT" docker compose -f "$WEB_COMPOSE" build "$WEB_SERVICE"
  if [ -x runtime/scripts/start-coriolis-coordinator.sh ]; then
    # A recovery may be executing inside the coordinator. A Console rebuild
    # must reuse it, not kill that recovery by replacing its container.
    runtime/scripts/start-coriolis-coordinator.sh --if-stack-running || {
      echo "Warning: the Coriolis Coordinator could not be started after the Console deployment." >&2
    }
  fi
  echo "Replacing Dune Docker Console container..."
  console_quiesce_leftovers "$WEB_SERVICE" "$(web_console_port)" "$PROJECT_NAME" || exit 1
  docker rm -f "$WEB_SERVICE" >/dev/null 2>&1 || true
  COMPOSE_PROJECT_NAME="$PROJECT_NAME" DUNE_COMPOSE_PROJECT_NAME="$MAIN_PROJECT_NAME" DUNE_HOST_REPO_ROOT="$HOST_ROOT" docker compose -f "$WEB_COMPOSE" up -d "$WEB_SERVICE"
  if [ -x runtime/scripts/tls-front.sh ]; then runtime/scripts/tls-front.sh reconcile; fi
  verify_answering_build 1
  current_image_id="$(docker image inspect --format '{{.Id}}' redblink-dune-docker-console:dev 2>/dev/null || true)"
  if [ -n "$previous_image_id" ] && [ "$previous_image_id" != "$current_image_id" ]; then
    docker image rm "$previous_image_id" >/dev/null 2>&1 || true
  fi
  echo "Dune Docker Console restarted."
  print_url
}

# Recreates the container without rebuilding the image. The console reads .env
# at startup and Docker fixes a container's environment at creation, so a
# restored configuration needs a new container -- but not a new image, which is
# what restart_console spends minutes producing. Nothing here touches the image.
reload_console() {
  require_compose
  dune_persist_compose_project_name "$(pwd -P)" "$MAIN_PROJECT_NAME"
  prepare_docker_socket_gid
  prepare_host_user_ids
  # Same step as restart_console(). It runs before the container is removed, so a
  # migrated secret that cannot be read stops the reload with the Console running.
  if [ -f runtime/scripts/lib/console-secrets-env.sh ]; then
    # shellcheck disable=SC1091
    . runtime/scripts/lib/console-secrets-env.sh
    export_discord_hosted_bot_oauth_client_secret
  fi
  export ADMIN_BIND_PORT="${ADMIN_WEB_PORT:-${ADMIN_BIND_PORT:-}}"
  mkdir -p runtime/generated
  echo "Recreating the Dune Docker Console container..."
  console_quiesce_leftovers "$WEB_SERVICE" "$(web_console_port)" "$PROJECT_NAME" || exit 1
  docker rm -f "$WEB_SERVICE" >/dev/null 2>&1 || true
  COMPOSE_PROJECT_NAME="$PROJECT_NAME" DUNE_COMPOSE_PROJECT_NAME="$MAIN_PROJECT_NAME" DUNE_HOST_REPO_ROOT="$HOST_ROOT" docker compose -f "$WEB_COMPOSE" up -d "$WEB_SERVICE"
  if [ -x runtime/scripts/tls-front.sh ]; then runtime/scripts/tls-front.sh reconcile; fi
  verify_answering_build
  echo "Dune Docker Console reloaded."
  print_url
}

status_console() {
  local others
  require_compose
  docker ps -a --filter "name=^/${WEB_SERVICE}$" --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
  others="$(console_other_containers "$WEB_SERVICE" "$(web_console_port)" "$PROJECT_NAME")" || { echo "Could not list containers to look for a leftover Console copy ('docker ps' failed)." >&2; others=""; }
  printf '%s\n' "$others" | awk -F'|' 'NF >= 4 && ($4 != "no" || $2 == "running" || $2 == "restarting") { printf "Other Console container: %s (%s, image %s); it can take the web port from the live Console. Run dune console reload to stop it.\n", $1, $2, $3 }'
  print_url
}

cmd="${1:-help}"
case "$cmd" in
  restart|rebuild)
    restart_console
    ;;
  reload|recreate)
    reload_console
    ;;
  status|url)
    status_console
    ;;
  help|--help|-h)
    usage
    ;;
  *)
    echo "Unknown console command: $cmd"
    usage
    exit 1
    ;;
esac
