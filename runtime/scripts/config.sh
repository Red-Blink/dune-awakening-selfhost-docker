#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

usage() {
  cat <<'EOF'
Usage:
  dune config title
  dune config title "New Server Name" [--yes] [--no-restart]
  dune config local-ips
  dune config server-settings [--title "New Server Name"] [--mode public|local] [--local-ip auto|IPv4] [--yes] [--no-restart]
EOF
}

. runtime/scripts/runtime-env.sh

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

value_is_known() {
  local value="${1:-}"
  [ -n "$value" ] && [ "$value" != "unknown" ]
}

is_running() {
  local name="$1"
  docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$name"
}

container_env_value() {
  local container="$1"
  local key="$2"

  if ! is_running "$container"; then
    return 1
  fi

  docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" 2>/dev/null \
    | awk -F= -v key="$key" '$1 == key { print substr($0, length(key) + 2); exit }'
}

current_server_title() {
  local title=""

  for title in \
    "$(config_value .env SERVER_TITLE 2>/dev/null || true)" \
    "$(container_env_value dune-director BATTLEGROUP_TITLE 2>/dev/null || true)" \
    "$(container_env_value dune-server-gateway gateway_display_name 2>/dev/null || true)"
  do
    if value_is_known "$title"; then
      printf '%s' "$title"
      return 0
    fi
  done

  printf '%s' "unknown"
}

set_env_value() {
  local key="$1"
  local value="$2"

  set_env_file_value .env "$key" "$value" 644 quoted
}

set_generated_env_value() {
  local key="$1"
  local value="$2"

  [ -f runtime/generated/battlegroup.env ] || return 0
  set_env_file_value runtime/generated/battlegroup.env "$key" "$value" 664 quoted
}

normalize_server_mode() {
  local mode
  mode="$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]')"
  case "$mode" in
    public|local)
      printf '%s' "$mode"
      ;;
    *)
      echo "Server mode must be public or local." >&2
      return 1
      ;;
  esac
}

detect_server_ip_for_mode() {
  local mode="$1"
  local ip=""

  case "$mode" in
    local)
      ip="$(detect_local_ip 2>/dev/null || true)"
      ;;
    public)
      ip="$(detect_public_ip 2>/dev/null || true)"
      ;;
  esac

  if ! is_ipv4 "$ip"; then
    echo "Could not detect a ${mode} server IP." >&2
    return 1
  fi

  printf '%s' "$ip"
}

save_server_mode() {
  local mode="$1"
  local ip="$2"

  set_env_value SERVER_IP_MODE "$mode"
  set_env_value SERVER_IP "$ip"
  set_generated_env_value SERVER_IP_MODE "$mode"
  set_generated_env_value SERVER_IP "$ip"
  echo "Updated server mode: $mode"
  echo "Updated server IP: $ip"
}

restart_running_publish_services() {
  local restarted=0

  echo
  if is_running dune-director; then
    echo "Restarting director so the updated server settings can be published..."
    runtime/scripts/dune restart director
    restarted=1
  fi
  if is_running dune-server-gateway; then
    echo "Restarting gateway so the updated server settings can be published..."
    runtime/scripts/dune restart gateway
    restarted=1
  fi
  if [ "$restarted" = "0" ]; then
    echo "Director and Gateway are stopped, so no services were restarted."
    echo "The saved settings will apply the next time the server starts."
  fi
}

restart_running_game_services() {
  local restarted=0

  echo
  if is_running dune-server-survival-1; then
    echo "Restarting Survival_1 so the updated network addresses can be used..."
    runtime/scripts/dune restart survival
    restarted=1
  fi
  if is_running dune-server-overmap; then
    echo "Restarting Overmap so the updated network addresses can be used..."
    runtime/scripts/dune restart overmap
    restarted=1
  fi
  if [ "$restarted" = "0" ]; then
    echo "Survival_1 and Overmap are stopped, so no game servers were restarted."
    echo "The saved network settings will apply the next time the server starts."
  fi
}

restart_running_network_services() {
  restart_running_publish_services
  restart_running_game_services
  runtime/scripts/network-addresses.sh reconcile || true
}

cmd="${1:-help}"

case "$cmd" in
  local-ips)
    printf 'selected\t%s\n' "$(selected_local_ip)"
    local_ip_candidates
    ;;
  title)
    shift || true
    assume_yes=0
    restart_services=1
    title_parts=()

    while [ "$#" -gt 0 ]; do
      case "$1" in
        --yes|-y)
          assume_yes=1
          ;;
        --no-restart)
          restart_services=0
          ;;
        *)
          title_parts+=("$1")
          ;;
      esac
      shift
    done

    if [ "${#title_parts[@]}" -eq 0 ]; then
      echo "Current server title: $(current_server_title)"
      exit 0
    fi

    new_title="${title_parts[*]}"
    if [ -z "$new_title" ]; then
      echo "Server title cannot be empty."
      exit 1
    fi

    cat <<EOF
Changing the server title updates the service(s) that publish the server
name to the in-game server browser if they are already running.

New title: $new_title

Stopped services will stay stopped.
EOF

    if [ "$restart_services" = "0" ]; then
      cat <<'EOF'

--no-restart was provided. The title will be saved, but no services will restart.
To apply it later, run:
  dune restart director
  dune restart gateway
EOF
    fi

    echo
    if [ "$assume_yes" != "1" ]; then
      read -r -p "Continue? [y/N]: " answer
      case "$answer" in
        y|Y|yes|YES) ;;
        *) echo "Cancelled. No changes were made."; exit 1 ;;
      esac
    fi

    set_env_value SERVER_TITLE "$new_title"
    set_generated_env_value SERVER_TITLE "$new_title"
    echo "Updated server title: $new_title"

    # Director and Gateway both publish battlegroup metadata. Restart only the
    # services that are already running so config saves do not start a stopped stack.
    if [ "$restart_services" = "1" ]; then
      restart_running_publish_services
    fi

    echo
    echo "Title change complete."
    ;;
  server-settings)
    shift || true
    assume_yes=0
    restart_services=1
    new_title=""
    new_mode=""
    local_ip=""

    while [ "$#" -gt 0 ]; do
      case "$1" in
        --title)
          shift || true
          new_title="${1:-}"
          ;;
        --mode)
          shift || true
          new_mode="$(normalize_server_mode "${1:-}")"
          ;;
        --local-ip)
          shift || true
          local_ip="${1:-}"
          if [ -z "$local_ip" ]; then
            echo "Select Automatic or an assigned local IPv4 address." >&2
            exit 1
          fi
          ;;
        --yes|-y)
          assume_yes=1
          ;;
        --no-restart)
          restart_services=0
          ;;
        *)
          echo "Unknown server settings option: $1"
          usage
          exit 2
          ;;
      esac
      shift || true
    done

    if [ -z "$new_title" ] && [ -z "$new_mode" ]; then
      echo "No server settings were provided."
      exit 1
    fi
    if [ -n "$new_title" ]; then
      if [ "${#new_title}" -gt 80 ]; then
        echo "Server title must be 80 characters or fewer."
        exit 1
      fi
      case "$new_title" in
        *$'\n'*|*$'\r'*)
          echo "Server title cannot contain line breaks."
          exit 1
          ;;
      esac
    fi

    detected_ip=""
    if [ -n "$local_ip" ] && [ "$new_mode" != local ]; then
      echo "Local IP requires Local mode." >&2
      exit 1
    fi
    if [ -n "$local_ip" ] && [ "$local_ip" != auto ]; then
      if ! local_ip_available "$local_ip"; then
        echo "Selected Local IP is unavailable. Refresh the list and choose an active address." >&2
        exit 1
      fi
      detected_ip="$local_ip"
    elif [ -n "$new_mode" ]; then
      detected_ip="$(detect_server_ip_for_mode "$new_mode")"
    fi

    if [ "$restart_services" = "1" ]; then
      if [ -n "$new_mode" ]; then
        echo "Changing network mode restarts Director, Gateway, Survival_1, and Overmap if running. Players on affected maps will disconnect. The change can take several minutes."
      else
        echo "Changing the title restarts Director and Gateway if running. Restarting Director also restarts a running Survival_1 and disconnects its players."
      fi
    fi
    [ -n "$new_title" ] && echo "New title: $new_title"
    if [ -n "$new_mode" ]; then
      echo "New mode:  $new_mode"
      echo "New IP:    $detected_ip"
    fi

    cat <<'EOF'

Stopped services will stay stopped.
EOF

    if [ "$restart_services" = "0" ]; then
      cat <<'EOF'

--no-restart was provided. The settings will be saved, but no services will restart.
To apply them later, run:
  dune restart director
  dune restart gateway
EOF
      if [ -n "$new_mode" ]; then
        echo "Apply the network change to running game maps with dune restart survival and dune restart overmap."
      fi
    fi

    echo
    if [ "$assume_yes" != "1" ]; then
      read -r -p "Continue? [y/N]: " answer
      case "$answer" in
        y|Y|yes|YES) ;;
        *) echo "Cancelled. No changes were made."; exit 1 ;;
      esac
    fi

    # Game containers can recreate UserSettings as their internal UID. Repair
    # the host-managed paths before changing any values, so a Console user with
    # a different host UID can materialize the settings needed by map restarts.
    # Doing this before the writes also prevents a permissions failure from
    # leaving a partially applied server mode or title.
    if [ "$restart_services" = "1" ] && [ -x runtime/scripts/repair-host-runtime-permissions.sh ]; then
      runtime/scripts/repair-host-runtime-permissions.sh
      export DUNE_RUNTIME_PERMISSIONS_REPAIRED=1
    fi

    if [ -n "$local_ip" ] && [ "$local_ip" != auto ] && ! local_ip_available "$local_ip"; then
      echo "Selected Local IP is no longer available. No settings were changed." >&2
      exit 1
    fi
    if [ -n "$new_title" ]; then
      set_env_value SERVER_TITLE "$new_title"
      set_generated_env_value SERVER_TITLE "$new_title"
      echo "Updated server title: $new_title"
    fi
    if [ -n "$new_mode" ]; then
      save_server_mode "$new_mode" "$detected_ip"
      # Keep operator-managed SERVER_BIND_IP intact when switching back.
      if [ -n "$local_ip" ] && [ "$local_ip" != auto ]; then
        set_env_value DUNE_LOCAL_IP_MODE manual
      elif [ -n "$(config_value .env DUNE_LOCAL_IP_MODE || true)" ]; then
        set_env_value DUNE_LOCAL_IP_MODE auto
      fi
      runtime/scripts/network-addresses.sh reconcile || true
      runtime/scripts/local-loopback-optimize.sh || true
    fi

    if [ "$restart_services" = "1" ]; then
      if [ -n "$new_mode" ]; then
        restart_running_network_services
      else
        restart_running_publish_services
      fi
    fi

    echo
    echo "Server settings change complete."
    ;;
  help|--help|-h)
    usage
    ;;
  *)
    echo "Unknown config command: $cmd"
    usage
    exit 2
    ;;
esac
