#!/usr/bin/env bash

# Resolution of the stack's configurable host ports.
#
# These live in their own library because two very different classes of script
# need them. runtime-env.sh -- which sources this file -- is the heavyweight
# entrypoint helper that also pulls in Compose project naming, secrets and
# host-file ownership; the hot-path scripts (autoscaler.sh, deepdesert.sh,
# despawn-server.sh, ...) deliberately do not source it and must still be able
# to work out which port Postgres is published on.

# Validate one port-valued environment variable, falling back to the shipped
# default when it is unset or empty. An out-of-range value is a configuration
# error and is reported rather than silently replaced, so a typo in .env cannot
# quietly point the stack at the wrong port.
port_env_value() {
  local key="$1"
  local default_value="$2"
  local value="${!key:-$default_value}"

  if printf '%s' "$value" | grep -Eq '^[0-9]+$' && [ "$value" -ge 1 ] && [ "$value" -le 65535 ]; then
    printf '%s' "$value"
    return 0
  fi

  printf '%s\n' "Invalid $key=$value; expected TCP/UDP port 1-65535." >&2
  return 1
}

resolve_postgres_port() { port_env_value POSTGRES_PORT 15432; }
resolve_rmq_admin_port() { port_env_value RMQ_ADMIN_PORT 32573; }
resolve_rmq_admin_http_port() { port_env_value RMQ_ADMIN_HTTP_PORT 32574; }
resolve_rmq_game_port() { port_env_value RMQ_GAME_PORT 31982; }
resolve_rmq_game_http_port() { port_env_value RMQ_GAME_HTTP_PORT 31983; }
# The loopback-only mirror of the same management endpoint. start-rabbitmq.sh
# publishes both: RMQ_GAME_HTTP_PORT so an operator can reach the UI from
# outside, and this one so host-side callers have an address that does not
# change when the public port is remapped. lib/rabbitmq.sh polls this one.
resolve_rmq_game_local_http_port() { port_env_value RMQ_GAME_LOCAL_HTTP_PORT 15672; }
resolve_text_router_port() { port_env_value TEXT_ROUTER_PORT 5059; }
resolve_director_port() { port_env_value DIRECTOR_PORT 11717; }

# 64 slots per pool (including the core map ports). A custom pair of bases can
# have less room; never overlap the two pools or exceed the UDP port boundary.
WORLD_PORT_POOL_MAX_OFFSET=63

world_port_pool_offset() {
  local client="$1" igw="$2" gap high offset="$WORLD_PORT_POOL_MAX_OFFSET"
  if ! [[ "$client" =~ ^[0-9]+$ && "$igw" =~ ^[0-9]+$ ]]; then
    echo "Invalid game or IGW port base." >&2
    return 1
  fi
  if [ "$client" -lt 1 ] || [ "$igw" -lt 1 ] || [ "$client" -ge 65535 ] || [ "$igw" -ge 65535 ]; then
    echo "Game and IGW port bases must leave room for at least two UDP ports." >&2
    return 1
  fi
  if [ "$client" -gt "$igw" ]; then
    high="$client"
    gap=$((client - igw))
  else
    high="$igw"
    gap=$((igw - client))
  fi
  [ "$offset" -lt "$gap" ] || offset=$((gap - 1))
  [ "$offset" -le "$((65535 - high))" ] || offset=$((65535 - high))
  if [ "$offset" -lt 1 ]; then
    echo "Game and IGW port ranges need at least two non-overlapping UDP ports." >&2
    return 1
  fi
  printf '%s\n' "$offset"
}
