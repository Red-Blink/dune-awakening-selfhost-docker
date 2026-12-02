#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

[ -f .env ] && . ./.env
# shellcheck disable=SC1091
source runtime/scripts/memory-swap-common.sh

CATALOG="runtime/generated/partition-catalog.json"
SERVER_CATALOG="runtime/generated/server-catalog.json"

generate_partition_catalog_from_server_catalog() {
  [ -s "$SERVER_CATALOG" ] || return 1

  mkdir -p runtime/generated
  python3 - "$SERVER_CATALOG" "$CATALOG" <<'PY'
import json
import sys
from pathlib import Path

server_path = Path(sys.argv[1])
catalog_path = Path(sys.argv[2])
servers = json.loads(server_path.read_text())
rows = []

for server in servers:
    map_name = str(server.get("map", ""))
    raw = server.get("raw", {}) or {}
    partitions = raw.get("partitions") or []
    for dim, partition_id in enumerate(partitions):
        try:
            rows.append({
                "id": int(partition_id),
                "map": map_name,
                "dimension": dim,
                "label": "",
                "disable": False,
            })
        except (TypeError, ValueError):
            continue

catalog_path.write_text(json.dumps(rows, indent=2) + "\n")
PY
}

usage() {
  cat <<'EOF'
Usage:
  dune memory status
  dune memory list-maps
  dune memory set <map-name> <memory>
  dune memory unset <map-name>
  dune memory set partition:<partition-id> <memory>
  dune memory unset partition:<partition-id>
  dune memory set default <memory>
  dune memory unset default

Memory values use Docker formats such as 512m, 4096m, 2.50g, 4g, 8g, 12g, or 16g.
Map names come from the generated world partition catalog.
EOF
}

normalize_key() {
  local name="$1"
  case "${name,,}" in
    survival|survival-1|survival_1) echo "SURVIVAL_1" ;;
    overmap) echo "OVERMAP" ;;
    default) echo "DEFAULT" ;;
    *) printf '%s' "$name" | tr '[:lower:]' '[:upper:]' | sed 's/[^A-Z0-9]/_/g; s/__*/_/g; s/^_//; s/_$//' ;;
  esac
}

validate_memory() {
  printf '%s' "$1" | grep -Eq '^([1-9][0-9]*([.][0-9]+)?|0[.][0-9]*[1-9][0-9]*)[mMgG]$'
}

env_key_for() {
  local name="$1"
  if [[ "$name" =~ ^partition:([0-9]+)$ ]]; then
    echo "DUNE_MEMORY_PARTITION_${BASH_REMATCH[1]}"
    return
  fi
  echo "DUNE_MEMORY_$(normalize_key "$name")"
}

partition_id_for_target() {
  local target="$1"
  if [[ "$target" =~ ^partition:([0-9]+)$ ]]; then
    echo "${BASH_REMATCH[1]}"
    return 0
  fi
  return 1
}

env_value() {
  local key="$1"

  [ -f .env ] || return 1
  awk -F= -v key="$key" '$1 == key { print $2; exit }' .env
}

set_env_raw() {
  local key="$1"
  local value="$2"
  local tmp

  touch .env
  tmp="$(mktemp)"

  awk -F= -v key="$key" -v value="$value" '
    BEGIN { found = 0 }
    $1 == key {
      print key "=" value
      found = 1
      next
    }
    { print }
    END {
      if (!found) print key "=" value
    }
  ' .env > "$tmp"

  mv "$tmp" .env
  chmod 644 .env
}

unset_env_raw() {
  local key="$1"
  local tmp

  [ -f .env ] || return 0
  tmp="$(mktemp)"
  awk -F= -v key="$key" '$1 != key { print }' .env > "$tmp"
  mv "$tmp" .env
  chmod 644 .env
}

require_catalog() {
  if [ ! -s "$CATALOG" ] && [ -s "$SERVER_CATALOG" ]; then
    generate_partition_catalog_from_server_catalog || true
  fi

  if [ ! -s "$CATALOG" ] && [ ! -s "$SERVER_CATALOG" ]; then
    echo "Map catalog not found. Run dune init first, or regenerate world partitions."
    echo "Expected one of:"
    echo "  $CATALOG"
    echo "  $SERVER_CATALOG"
    exit 1
  fi
}

canonical_map() {
  local target="$1"

  case "${target,,}" in
    survival|survival-1|survival_1) echo "Survival_1"; return 0 ;;
    overmap) echo "Overmap"; return 0 ;;
  esac

  require_catalog
  python3 - "$CATALOG" "$target" <<'PY'
import json
import sys
from pathlib import Path

catalog = json.loads(Path(sys.argv[1]).read_text())
target = sys.argv[2].lower()

seen = []
for row in catalog:
    name = str(row.get("map", ""))
    if name and name not in seen:
        seen.append(name)

for name in seen:
    if name.lower() == target:
        print(name)
        raise SystemExit(0)

raise SystemExit(1)
PY
}

list_maps() {
  local mode="${1:-table}"

  require_catalog
  python3 - "$CATALOG" "$mode" ".env" <<'PY'
import json
import sys
from pathlib import Path

catalog = json.loads(Path(sys.argv[1]).read_text())
mode = sys.argv[2]
env_path = Path(sys.argv[3])

env = {}
if env_path.exists():
    for line in env_path.read_text().splitlines():
        if "=" in line and line.startswith("DUNE_MEMORY_"):
            key, value = line.split("=", 1)
            env[key] = value.strip().strip('"')

def env_key(name):
    key = "".join(ch if ch.isalnum() else "_" for ch in name.upper())
    while "__" in key:
        key = key.replace("__", "_")
    key = key.strip("_")
    return f"DUNE_MEMORY_{key}"

rows = []
seen = set()
for row in catalog:
    name = str(row.get("map", ""))
    if not name or name in seen:
        continue
    seen.add(name)
    partition = row.get("id", "")
    label = row.get("label") or "-"
    kind = "always-on" if name in {"Survival_1", "Overmap"} else "dynamic"
    memory = env.get(env_key(name), "default")
    rows.append((name, partition, label, kind, memory))

if mode == "--names":
    for name, _, _, _, _ in rows:
        print(name)
elif mode == "--numbered":
    print(f"{'#':>3}  {'MAP':<28} {'PARTITION':<10} {'LABEL':<18} {'TYPE':<10} MEMORY")
    for idx, (name, partition, label, kind, memory) in enumerate(rows, 1):
        print(f"{idx:>3}  {name:<28} {str(partition):<10} {label:<18} {kind:<10} {memory}")
else:
    print(f"{'MAP':<28} {'PARTITION':<10} {'LABEL':<18} {'TYPE':<10} MEMORY")
    for name, partition, label, kind, memory in rows:
        print(f"{name:<28} {str(partition):<10} {label:<18} {kind:<10} {memory}")
PY
}

safe_container_fragment() {
  echo "$1" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/-/g; s/--*/-/g; s/^-//; s/-$//'
}

running_info_for_map() {
  local map="$1"
  local safe
  local container

  case "$map" in
    Survival_1)
      if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx dune-server-survival-1; then
        echo "always|dune-server-survival-1|1"
      fi
      return
      ;;
    Overmap)
      if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx dune-server-overmap; then
        echo "always|dune-server-overmap|2"
      fi
      return
      ;;
  esac

  safe="$(safe_container_fragment "$map")"
  container="$(docker ps --format '{{.Names}}' 2>/dev/null | grep -E "^dune-server-${safe}-[0-9]+$" | head -n1 || true)"
  if [ -n "$container" ] && [[ "$container" =~ -([0-9]+)$ ]]; then
    echo "dynamic|$container|${BASH_REMATCH[1]}"
  fi
}

running_info_for_partition() {
  local partition="$1"
  local container
  if [ "$partition" = "1" ]; then
    if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx dune-server-survival-1; then
      echo "always|dune-server-survival-1|1"
    fi
    return
  fi
  container="$(docker ps --format '{{.Names}}' 2>/dev/null | grep -E "^dune-server-.*-${partition}$" | head -n1 || true)"
  if [ -n "$container" ]; then
    echo "dynamic|$container|$partition"
  fi
}

restart_map_if_running() {
  local map="$1"
  local info kind container partition

  if [ "${DUNE_MEMORY_SKIP_RESTART:-0}" = "1" ]; then
    return 0
  fi

  info="$(running_info_for_map "$map" || true)"
  [ -n "$info" ] || return 0

  IFS='|' read -r kind container partition <<< "$info"

  echo
  echo "$map is currently running."
  echo "The relevant map container will restart now so the memory change can apply."

  case "$map" in
    Survival_1) runtime/scripts/dune restart survival ;;
    Overmap) runtime/scripts/dune restart overmap ;;
    *)
      runtime/scripts/despawn-server.sh "$partition"
      runtime/scripts/spawn-server.sh "$partition"
      ;;
  esac
}

restart_partition_if_running() {
  local partition="$1"
  local info kind container ignored

  if [ "${DUNE_MEMORY_SKIP_RESTART:-0}" = "1" ]; then
    return 0
  fi

  info="$(running_info_for_partition "$partition" || true)"
  [ -n "$info" ] || return 0
  IFS='|' read -r kind container ignored <<< "$info"

  echo
  echo "Partition $partition is currently running."
  echo "The relevant map container will restart now so the memory change can apply."

  if [ "$partition" = "1" ]; then
    runtime/scripts/dune restart survival
  else
    runtime/scripts/despawn-server.sh "$partition"
    runtime/scripts/spawn-server.sh "$partition"
  fi
}

apply_live_memory_to_container() {
  local container="$1"
  local memory="$2"

  [ -n "$container" ] || return 0
  echo "Applying live memory limit ${memory} to ${container}."
  docker update --memory "$memory" --memory-swap "$(memory_swap_total_for_limit "$memory")" --memory-reservation "$memory" "$container" >/dev/null
}

apply_polar_default_to_running_worlds() {
  local memory="$1" containers container partition failed=0
  containers="$(docker ps --format '{{.Names}}')" || return 1
  while IFS= read -r container; do
    [[ "$container" =~ ^dune-server-polarcap-1-([0-9]+)$ ]] || continue
    partition="${BASH_REMATCH[1]}"
    [ -z "$(env_value "DUNE_MEMORY_PARTITION_$partition" || true)" ] || continue
    apply_live_memory_to_container "$container" "$memory" || failed=1
  done <<< "$containers"
  return "$failed"
}

polar_default_memory_without_override() (
  unset DUNE_MEMORY_POLARCAP_1
  # shellcheck source=runtime/scripts/runtime-env.sh
  source runtime/scripts/runtime-env.sh
  effective_memory_for_map PolarCap_1
)

apply_live_memory_to_map_if_running() {
  local map="$1"
  local memory="$2"
  local info kind container partition

  info="$(running_info_for_map "$map" || true)"
  [ -n "$info" ] || return 0
  IFS='|' read -r kind container partition <<< "$info"
  apply_live_memory_to_container "$container" "$memory"
}

apply_live_memory_to_partition_if_running() {
  local partition="$1"
  local memory="$2"
  local info kind container ignored

  info="$(running_info_for_partition "$partition" || true)"
  [ -n "$info" ] || return 0
  IFS='|' read -r kind container ignored <<< "$info"
  apply_live_memory_to_container "$container" "$memory"
}

show_status() {
  local default_memory

  default_memory="$(env_value DUNE_MEMORY_DEFAULT || true)"

  echo "=== Memory configuration ==="
  echo "Default memory: ${default_memory:-built-in per-map defaults, or server catalog for other dynamic maps}"
  echo

  if [ -s "$CATALOG" ]; then
    local polar_partitions=""
    if grep -Eq '^DUNE_MEMORY_PARTITION_[0-9]+=' .env 2>/dev/null; then
      polar_partitions="$(source runtime/scripts/lib/postgres.sh && dune_psql -At -c "select partition_id from dune.world_partition where map='PolarCap_1';")" 2>/dev/null || polar_partitions=""
    fi
    python3 - "$CATALOG" "$SERVER_CATALOG" ".env" "$polar_partitions" <<'PY'
import json
import re
import sys
from pathlib import Path

catalog = json.loads(Path(sys.argv[1]).read_text())
server_catalog_path = Path(sys.argv[2])
env_path = Path(sys.argv[3])
env = {}
if env_path.exists():
    for raw in env_path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        env[key.strip()] = value.strip()

def env_key(name: str) -> str:
    lowered = name.lower()
    if lowered in {"survival", "survival-1", "survival_1"}:
        return "DUNE_MEMORY_SURVIVAL_1"
    if lowered == "overmap":
        return "DUNE_MEMORY_OVERMAP"
    normalized = re.sub(r"[^A-Z0-9]+", "_", name.upper()).strip("_")
    return f"DUNE_MEMORY_{normalized}"

server_catalog = []
if server_catalog_path.exists():
    try:
        server_catalog = json.loads(server_catalog_path.read_text())
    except Exception:
        server_catalog = []

server_by_map = {}
for row in server_catalog:
    name = str(row.get("map", "")).strip()
    if name and name not in server_by_map:
        server_by_map[name] = row

rows = []
seen = set()
global_default = env.get("DUNE_MEMORY_DEFAULT", "")
project_dynamic_defaults = {
    "DeepDesert_1": "16g default",
    "DLC_Story_LostHarvest_EcolabA": "2g default",
    "DLC_Story_LostHarvest_EcolabB": "2g default",
    "DLC_Story_LostHarvest_ForgottenLab": "2g default",
}
core_defaults = {
    "Survival_1": "16g default",
    "Overmap": "3g default",
}
partition_rows = []
for row in catalog:
    name = str(row.get("map", ""))
    if not name or name in seen:
        if name:
            partition_rows.append(row)
        continue
    seen.add(name)
    partition_rows.append(row)
    override = env.get(env_key(name), "")
    catalog_memory = str(
        server_by_map.get(name, {}).get("resources", {}).get("limits", {}).get("memory", "")
    ).strip()

    if override:
        display = override
    elif name in core_defaults:
        # The always-on launchers use project safety defaults unless the map
        # has an explicit override. Catalog recommendations are informational
        # and must not be presented as the effective Docker limit.
        display = core_defaults[name]
    elif global_default:
        display = global_default
    elif name in project_dynamic_defaults:
        display = project_dynamic_defaults[name]
    elif catalog_memory:
        display = f"{catalog_memory} default"
    else:
        display = "3g default"

    rows.append((name, display))

known_polar_ids = {str(row.get("id")) for row in partition_rows if row.get("map") == "PolarCap_1"}
partition_rows.extend({"map": "PolarCap_1", "id": int(partition)} for partition in sys.argv[4].splitlines()
                      if partition.isdecimal() and partition not in known_polar_ids)

print(f"{'MAP':<28} MEMORY")
for name, display in rows:
    print(f"{name:<28} {display}")
for row in sorted(partition_rows, key=lambda item: (str(item.get("map", "")), int(item.get("dimension") or 0), int(item.get("id") or 0))):
    name = str(row.get("map", ""))
    partition_id = str(row.get("id") or "").strip()
    if not name or not partition_id:
        continue
    override = env.get(f"DUNE_MEMORY_PARTITION_{partition_id}", "")
    if name != "Survival_1" and not override:
        continue
    parent = env.get("DUNE_MEMORY_SURVIVAL_1", "")
    if name != "Survival_1":
        parent = env.get(env_key(name), "")
    if name == "Survival_1" and partition_id == "1":
        # The primary always-on Sietch launcher does not consume the global
        # dynamic-map default. Match its real partition/map/project order.
        display = override or parent or "16g default"
    else:
        display = override or parent or global_default or ("16g default" if name in {"Survival_1", "DeepDesert_1"} else "3g default")
    print(f"{(name + ':' + partition_id):<28} {display}")
PY
  else
    echo "Map catalog not found. Run dune memory list-maps after init."
    echo
    echo "Configured overrides:"
    if [ -f .env ]; then
      grep '^DUNE_MEMORY_' .env || echo "No custom memory settings configured."
    else
      echo ".env not found."
    fi
  fi
}

confirm_set() {
  local map="$1"
  local memory="$2"

  if [ "$map" = "default" ]; then
    cat <<EOF
Set default memory to $memory?

This affects future spawned/restarted maps that do not have a map-specific override.
Running maps will not be restarted automatically for default memory changes.
EOF
  elif [ "$map" = "PolarCap_1" ]; then
    printf 'Set the default memory per Polar Sink world to %s? Running worlds without an override will be updated live.\n' "$memory"
  elif [ "${DUNE_MEMORY_SKIP_RESTART:-0}" = "1" ]; then
    printf 'Set memory for %s to %s? The limit will be updated live.\n' "$map" "$memory"
  else
    cat <<EOF
Set memory for $map to $memory?

This will update the memory setting for $map.
If $map is currently running, it must restart for the new memory limit to apply.
EOF
  fi

  echo
  if [ "${DUNE_MEMORY_ASSUME_YES:-0}" = "1" ]; then
    return 0
  fi
  read -r -p "Continue? [y/N]: " answer
  case "$answer" in
    y|Y|yes|YES) return 0 ;;
    *) echo "Cancelled. No changes were made."; return 1 ;;
  esac
}

confirm_unset() {
  local map="$1"
  local apply_live="${2:-0}"

  if [ "$map" = "default" ]; then
    cat <<'EOF'
Remove default memory setting?

Removing the default memory setting affects future spawned/restarted maps.
Running maps will not be restarted automatically for default memory removal.
EOF
  elif [ "$apply_live" = "1" ] || [ "$map" = "PolarCap_1" ]; then
    printf 'Remove memory override for %s? Affected running worlds will use the inherited limit immediately.\n' "$map"
  else
    cat <<EOF
Remove memory override for $map?

This will remove the custom memory setting for $map.
If $map is currently running, it must restart for the change to apply.
EOF
  fi

  echo
  if [ "${DUNE_MEMORY_ASSUME_YES:-0}" = "1" ]; then
    return 0
  fi
  read -r -p "Continue? [y/N]: " answer
  case "$answer" in
    y|Y|yes|YES) return 0 ;;
    *) echo "Cancelled. No changes were made."; return 1 ;;
  esac
}

set_memory() {
  local target="$1"
  local memory="$2"
  local map
  local key
  local partition

  if ! validate_memory "$memory"; then
    echo "Invalid memory value: $memory"
    echo "Use values like 512m, 4096m, 4g, 8g, 12g, or 16g."
    exit 1
  fi

  if [ "${target,,}" = "default" ]; then
    confirm_set default "$memory" || exit 1
    set_env_raw DUNE_MEMORY_DEFAULT "$memory"
    echo "Set DUNE_MEMORY_DEFAULT=$memory"
    echo "New default applies to future spawned/restarted maps."
    return
  fi

  partition="$(partition_id_for_target "$target" || true)"
  if [ -n "$partition" ]; then
    confirm_set "partition $partition" "$memory" || exit 1
    key="$(env_key_for "$target")"
    set_env_raw "$key" "$memory"
    echo "Set $key=$memory"
    if [ "${DUNE_MEMORY_SKIP_RESTART:-0}" = "1" ]; then
      apply_live_memory_to_partition_if_running "$partition" "$memory"
    else
      restart_partition_if_running "$partition"
    fi
    return
  fi

  map="$(canonical_map "$target" || true)"
  if [ -z "$map" ]; then
    echo "Unknown map: $target"
    echo "Run: dune memory list-maps"
    exit 1
  fi

  confirm_set "$map" "$memory" || exit 1
  key="$(env_key_for "$map")"
  set_env_raw "$key" "$memory"
  if [ "$map" = "Survival_1" ]; then
    unset_env_raw DUNE_MEMORY_PARTITION_1
  fi
  echo "Set $key=$memory"
  if [ "$map" = "PolarCap_1" ]; then
    apply_polar_default_to_running_worlds "$memory"
  elif [ "${DUNE_MEMORY_SKIP_RESTART:-0}" = "1" ]; then
    apply_live_memory_to_map_if_running "$map" "$memory"
  else
    restart_map_if_running "$map"
  fi
}

unset_memory() {
  local target="$1"
  local map
  local key
  local partition info container default_memory apply_live=0

  if [ "${target,,}" = "default" ]; then
    confirm_unset default || exit 1
    unset_env_raw DUNE_MEMORY_DEFAULT
    echo "Removed DUNE_MEMORY_DEFAULT"
    echo "New default behavior applies to future spawned/restarted maps."
    return
  fi

  partition="$(partition_id_for_target "$target" || true)"
  if [ -n "$partition" ]; then
    info="$(running_info_for_partition "$partition" || true)"
    IFS='|' read -r _ container _ <<< "$info"
    if [ "$container" = "dune-server-polarcap-1-$partition" ]; then
      apply_live=1
    fi
    confirm_unset "partition $partition" "$apply_live" || exit 1
    key="$(env_key_for "$target")"
    unset_env_raw "$key"
    echo "Removed $key"
    if [ "$apply_live" = "1" ]; then
      default_memory="$(source runtime/scripts/runtime-env.sh; effective_memory_for_map PolarCap_1)" || return 1
      apply_live_memory_to_container "$container" "$default_memory"
    else
      restart_partition_if_running "$partition"
    fi
    return
  fi

  map="$(canonical_map "$target" || true)"
  if [ -z "$map" ]; then
    echo "Unknown map: $target"
    echo "Run: dune memory list-maps"
    exit 1
  fi

  confirm_unset "$map" || exit 1
  key="$(env_key_for "$map")"
  unset_env_raw "$key"
  echo "Removed $key"
  if [ "$map" = "PolarCap_1" ]; then
    default_memory="$(polar_default_memory_without_override)" || return 1
    apply_polar_default_to_running_worlds "$default_memory"
  else
    restart_map_if_running "$map"
  fi
}

cmd="${1:-status}"

case "$cmd" in
  status)
    show_status
    ;;
  list-maps)
    list_maps "${2:-table}"
    ;;
  set)
    if [ "$#" -ne 3 ]; then
      usage
      exit 2
    fi
    set_memory "$2" "$3"
    ;;
  set-no-restart)
    if [ "$#" -ne 3 ]; then
      usage
      exit 2
    fi
    DUNE_MEMORY_SKIP_RESTART=1 set_memory "$2" "$3"
    ;;
  unset)
    if [ "$#" -ne 2 ]; then
      usage
      exit 2
    fi
    unset_memory "$2"
    ;;
  help|--help|-h)
    usage
    ;;
  *)
    echo "Unknown memory command: $cmd"
    usage
    exit 2
    ;;
esac
