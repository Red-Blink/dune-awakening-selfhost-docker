#!/usr/bin/env bash

# Loaded by the launcher and both allocation paths. Never touch a live or
# starting container just because its database heartbeat is missing.
# shellcheck source=runtime/scripts/lib/game-presence.sh
source runtime/scripts/lib/game-presence.sh

# A READY line is emitted once. A busy map can outlive its entire log.
# Retain evidence for this exact process and binding, never across a restart.
# The autoscaler may seed the cache but must still see a *recent* signal to
# republish state. Only the startup concurrency gate can use older evidence.
dune_map_warmed() {
  local container="$1" partition_id="$2" server_id="$3" mode="${4:-gate}"
  local info id started running file key tmp result now last cached
  local -a window=(--tail 4000)
  [[ "$partition_id" =~ ^[1-9][0-9]*$ && -n "$server_id" ]] || return 1
  info="$(timeout --kill-after=2s 8s docker inspect -f '{{.Id}}|{{.State.StartedAt}}|{{.State.Running}}' "$container" 2>/dev/null)" || return 1
  IFS='|' read -r id started running <<< "$info"
  [ "$running" = true ] && [ -n "$id" ] && [ -n "$started" ] || return 1
  file="runtime/generated/map-warmed-$partition_id"
  key="$id|$started|$partition_id|$server_id"
  cached="$(cat "$file" 2>/dev/null || true)"
  if [ "$mode" = recent ]; then
    window=(--since 10m --tail 220)
  elif [ "$cached" = "$key" ]; then
    return 0
  fi

  # Filter Docker timestamps locally. Retained logs may span process restarts.
  result="$(timeout --kill-after=2s 12s docker logs --timestamps "${window[@]}" "$id" 2>&1 \
    | python3 runtime/scripts/filter-container-logs.py "$started" \
    | awk -v identity="partition $partition_id, server $server_id," '
      index($0, "Server farm is READY") && index($0, identity) { found=1 }
      END { print found ? "ready" : NR }
    ')" || return 1
  if [ "$result" != ready ]; then
    [ "$mode" = gate ] && [ "$result" -ge 4000 ] || return 1
    # Cold lookup on an already busy map. Stream until the first match and
    # bound retries on noisy servers that have genuinely not finished loading.
    now="$(date +%s)"
    last="${cached%%|*}"
    if [[ "$last" =~ ^[0-9]+$ && "$cached" = "$last|$key" ]] && (( now >= last && now - last < 60 )); then
      return 1
    fi
    if ! awk -v identity="partition $partition_id, server $server_id," '
      index($0, "Server farm is READY") && index($0, identity) { found=1; exit }
      END { exit !found }
    ' < <(timeout --kill-after=2s 12s docker logs --since "$started" --timestamps "$id" 2>&1 \
      | python3 runtime/scripts/filter-container-logs.py "$started" 2>/dev/null); then
      key="$now|$key"
    else
      result=ready
    fi
  fi
  if [ "$cached" != "$key" ] && tmp="$(mktemp "$file.XXXXXX")"; then
    { printf '%s\n' "$key" > "$tmp" && mv -f "$tmp" "$file"; } || rm -f "$tmp"
  fi
  [ "$result" = ready ]
}

dune_partition_container_absent() {
  local map="$1" partition="$2" name state
  [[ "$map" =~ ^[A-Za-z0-9_]+$ && "$partition" =~ ^[1-9][0-9]*$ ]] || return 1
  name="$(printf '%s' "$map-$partition" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/-/g; s/--*/-/g; s/^-//')"
  state="$(timeout --kill-after=2s 8s docker ps -a --filter "name=^/dune-server-${name}$" --format '{{.State}}')" || return 1
  case "$state" in ""|exited|dead) return 0 ;; *) return 1 ;; esac
}

# Caller holds the same per-partition lock as spawn-server.sh. Check the
# expected binding again in the UPDATE. Do not delete a farm row by an old
# server ID. Normal launcher cleanup handles unreferenced inactive rows.
dune_release_dead_assignment() {
  local map="$1" partition="$2" expected="$3" players released
  [ -n "$expected" ] || return 1
  dune_partition_container_absent "$map" "$partition" || return 1
  players="$(dune_game_player_count_sql "${DUNE_AUTOSCALER_IDLE_SECONDS:-300}")" || return 1
  released="$(DUNE_PSQL_TIMEOUT_SECONDS=10 dune_psql -X -qAt -v ON_ERROR_STOP=1 -c "
    begin;
    set local lock_timeout = '2s';
    update dune.world_partition wp
    set server_id = null
    where wp.partition_id = $partition and wp.map = '$map'
      and wp.server_id = '${expected//\'/\'\'}' and wp.blocked is false
      and not exists (
        select 1 from dune.world_partition other
        where other.server_id = wp.server_id and other.partition_id <> wp.partition_id
      )
      and not exists (
        select 1 from dune.farm_state current_server
        where current_server.server_id = wp.server_id
          and (current_server.map is distinct from wp.map or current_server.alive is not false
            or current_server.ready is not false or current_server.connected_players is distinct from 0)
      )
      and (select ($players) from (select wp.server_id) fs) = 0
    returning wp.partition_id;
    commit;
  ")" || return 1
  [ "$released" = "$partition" ] || return 1
  echo "REPAIR inactive assignment map=$map partition=$partition" >&2
}

dune_recover_partition() (
  local map="$1" partition="$2" expected="$3"
  case "$map" in Survival_1|Overmap) return 1 ;; esac
  [[ "$partition" =~ ^[1-9][0-9]*$ ]] || return 1
  exec 7>>"runtime/generated/spawn-partition-${partition}.lock" || return 1
  flock -n 7 || return 1
  dune_release_dead_assignment "$map" "$partition" "$expected"
)

# Count each existing assignment as capacity unless it was safely released.
# A transient mismatch or a failed observation must never start a duplicate.
dune_reconcile_demand_assignments() {
  local map="$1" rows partition server candidate count=0
  [[ "$map" =~ ^[A-Za-z0-9_]+$ ]] || return 1
  rows="$(DUNE_PSQL_TIMEOUT_SECONDS=10 dune_psql -X -At -F '|' -v ON_ERROR_STOP=1 -c "
    select wp.partition_id, wp.server_id,
           wp.blocked is false and (fs.server_id is null or fs.alive is false)
    from dune.world_partition wp
    left join dune.farm_state fs on fs.server_id = wp.server_id
    where lower(wp.map) = lower('$map') and coalesce(wp.server_id,'') <> '';
  ")" || return 1
  while IFS='|' read -r partition server candidate; do
    [ -n "$partition" ] || continue
    if [ "$candidate" = t ] && dune_recover_partition "$map" "$partition" "$server"; then
      continue
    fi
    count=$((count + 1))
  done <<< "$rows"
  printf '%s\n' "$count"
}
