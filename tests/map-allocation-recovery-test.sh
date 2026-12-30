#!/usr/bin/env bash
# Exercise the real queue decisions against an isolated PostgreSQL database.
# Only the test harness may talk to Docker. No game services, host paths or ports.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
db=""
cleanup() {
  if [ -n "$db" ]; then command docker rm -fv "$db" >/dev/null; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
cd "$tmp"
mkdir -p runtime/scripts runtime/generated
db="$(command docker run -d --network none --memory 384m --cpus 1 \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_USER=postgres -e POSTGRES_DB=postgres \
  "${DUNE_TEST_POSTGRES_IMAGE:-postgres:17-alpine}" postgres -c listen_addresses=)"
dune_psql() { command docker exec "$db" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql_value() { dune_psql -Atc "$1"; }
for _ in {1..60}; do
  # The temporary init server must have exited before creating the fixture.
  if [ "$(command docker exec "$db" cat /proc/1/comm 2>/dev/null || true)" = postgres ] &&
    psql_value 'select 1' >/dev/null 2>&1; then break; fi
  sleep 1
done
psql_value "
  create schema dune;
  create table dune.world_partition(partition_id bigint primary key, map text, server_id text,
    blocked boolean default false, dimension_index int default 0, label text);
  create table dune.farm_state(server_id text primary key, map text, alive boolean, ready boolean, connected_players int);
  create table dune.player_state(server_id text, player_pawn_id bigint, previous_server_partition_id bigint,
    online_status text, reconnect_grace_period_end timestamp, last_avatar_activity timestamptz);
  create table dune.actors(id bigint primary key, partition_id bigint);
  insert into dune.world_partition values (17,'SH_Arrakeen','old'),(18,'SH_HarkoVillage',null);
  insert into dune.farm_state values ('old','SH_Arrakeen',false,false,0);
" >/dev/null
# Functions are sourced without running the daemon, launcher or CLI entry point.
function_from() { sed -n "/^$2() {/,/^}/p" "$repo/runtime/scripts/$1.sh"; }
ln -s "$repo/runtime/scripts/lib" runtime/scripts/lib
ln -s "$repo/runtime/scripts/filter-container-logs.py" runtime/scripts/
source runtime/scripts/lib/map-allocation.sh
{
  for f in handle_demand container_count_for_map; do function_from autoscaler "$f"; done
  for f in warming_always_on_count spawn_gate_allows reconcile_map container_name_for_map_partition schedule_reconcile_spawn run_spawn_server; do
    function_from map-modes "$f"
  done
  function_from spawn-server clear_dead_partition_assignment
  function_from spawn-server partition_available_for_spawn
} > decisions.sh
source ./decisions.sh
map_is_always_on() { return 1; }
map_exists() { return 0; }
map_is_disabled() { return 1; }
remember_map_demand() { :; }
map_uses_dedicated_scaling() { echo 0; }
max_dimensions_for_map() { echo 1; }
require_postgres() { :; }
startup_pending_memory() { echo 0; }
recent_spawn_blocking() { return 1; }
# Globals consumed by the production functions extracted into decisions.sh.
declare -a startup_job_pids=() startup_job_partitions=()
export MAX_WARMING_SERVERS=1 MAX_SPAWNS_PER_RECONCILE=1
export RECONCILE_PARALLELISM=1
reconcile_state_set() { :; }
printf '#!/bin/sh\necho "$1" >> launches\n' >runtime/scripts/spawn-server.sh
printf '#!/bin/sh\nexit 0\n' >runtime/scripts/host-memory-safety.sh
printf '#!/bin/sh\nexit 1\n' >runtime/scripts/map-modes.sh
chmod +x runtime/scripts/*.sh
mock_container=dune-server-sh-arrakeen-17
mock_state=""
mock_generation=first
mock_started=2026-01-01T00:00:00Z
mock_marker=old
mock_noise=10
docker() {
  case "$1" in
    ps)
      [ "$mock_state" != broken ] || return 1
      if [[ "$*" == *".State"* ]]; then
        if [ -n "$mock_state" ]; then echo "$mock_state"; fi
      elif [ "$mock_state" = running ]; then echo "$mock_container"; fi
      ;;
    inspect) echo "$mock_generation|$mock_started|true" ;;
    logs)
      [ "${*: -1}" = "$mock_generation" ] || return 1
      echo read >> log-reads
      echo "2025-12-31T23:59:59Z Server farm is READY partition 17, server old,"
      if [[ "$*" != *"--tail"* ]] || [ "$mock_noise" -lt 4000 ]; then
        if [ -n "$mock_marker" ]; then echo "$mock_started Server farm is READY partition 17, server $mock_marker,"; fi
      fi
      awk -v n="$mock_noise" 'BEGIN { for(i=0;i<n;i++) print "2026-01-04T00:00:00Z traffic" }'
      ;;
    *) return 1 ;;
  esac
}
timeout() { while [ "$#" -gt 0 ] && [ "$1" != docker ]; do shift; done; [ "$#" -gt 0 ] && "$@"; }
assignment() { psql_value "select coalesce(server_id,'free') from dune.world_partition where partition_id=17"; }
demand() { handle_demand SH_Arrakeen 1; }
assert_held() {
  : > launches
  demand
  [ ! -s launches ] && [ "$(assignment)" = old ] || { echo "Unexpected release ($1)" >&2; exit 1; }
}
for mock_state in running paused restarting created broken; do assert_held "$mock_state"; done
mock_state=""
(
  exec 7>runtime/generated/spawn-partition-17.lock
  flock -n 7
  assert_held locked
)
psql_value "update dune.world_partition set blocked=true where partition_id=17" >/dev/null
assert_held blocked
psql_value "update dune.world_partition set blocked=false; update dune.farm_state set alive=true" >/dev/null
assert_held alive
psql_value "update dune.farm_state set alive=false,connected_players=1" >/dev/null
assert_held connected
psql_value "update dune.farm_state set connected_players=0; insert into dune.player_state values ('old',null,null,'Online',null,null)" >/dev/null
assert_held online
psql_value "update dune.player_state set online_status='Offline', reconnect_grace_period_end=now()+interval '5 minutes'" >/dev/null
assert_held reconnect
psql_value "update dune.player_state set server_id=null, reconnect_grace_period_end=null, last_avatar_activity=now(), player_pawn_id=44;
  insert into dune.actors values (44,17)" >/dev/null
assert_held recent-pawn
psql_value "truncate dune.actors; update dune.player_state set previous_server_partition_id=17" >/dev/null
assert_held recent-return
psql_value "truncate dune.player_state; update dune.world_partition set server_id='old' where partition_id=18" >/dev/null
assert_held duplicate-binding
psql_value "update dune.world_partition set server_id=null where partition_id=18; update dune.farm_state set ready=true" >/dev/null
assert_held ready
psql_value "update dune.farm_state set ready=false,alive=null" >/dev/null
assert_held unknown-liveness
psql_value "update dune.farm_state set alive=false,ready=null" >/dev/null
assert_held unknown-readiness
psql_value "update dune.farm_state set ready=false" >/dev/null
(
  dune_psql() { return 1; }
  : > launches
  demand
  [ ! -s launches ]
)
: > launches
demand
[ "$(assignment)" = free ] && [ "$(cat launches)" = SH_Arrakeen ] || { echo 'Stale assignment blocked demand' >&2; exit 1; }
echo 'Dynamic allocation recovered, active and uncertain cases held.'
mock_state=running
demand
[ "$(wc -l < launches)" = 1 ]
mock_state=""
psql_value "update dune.world_partition set server_id='old' where partition_id=17; truncate dune.farm_state" >/dev/null
: > launches
reconcile_map SH_Arrakeen
[ "$(assignment)" = free ] && [ "$(cat launches)" = 17 ] || exit 1
echo 'Always On recovered an orphaned assignment.'
psql_value "update dune.world_partition set server_id='old' where partition_id=17; insert into dune.farm_state values ('old','SH_Arrakeen',false,false,0)" >/dev/null
MAP_NAME=SH_Arrakeen
mock_state=running
if clear_dead_partition_assignment 17 old; then echo 'Manual start replaced a running map' >&2; exit 1; fi
mock_state=exited
if clear_dead_partition_assignment 17 wrong; then echo 'Changed assignment was accepted' >&2; exit 1; fi
if partition_available_for_spawn 17 "$MAP_NAME"; then echo 'Assigned map accepted' >&2; exit 1; fi
clear_dead_partition_assignment 17 old
[ "$(assignment)" = free ]
partition_available_for_spawn 17 "$MAP_NAME"
for mock_state in running paused restarting created broken; do
  if partition_available_for_spawn 17 "$MAP_NAME"; then echo "Unsafe start ($mock_state)" >&2; exit 1; fi
done
echo 'Manual recovery respected process and assignment identity.'
# Run the launcher's real target selection, flock and guard sequence, stopping
# before port allocation, game configuration or any container replacement.
sed -n '/^if \[\[ "$TARGET" =~/,/^safe_name=/{ /^safe_name=/!p; }' "$repo/runtime/scripts/spawn-server.sh" > selection.sh
grep -Fq 'partition_available_for_spawn' selection.sh
resolve_game_server_image() { echo fixture; }
manual_start() (
  export TARGET="$1" FORCE=0
  source ./selection.sh
  echo "$PARTITION_ID" >> launches
)
psql_value "insert into dune.world_partition values (15,'SH_Arrakeen','busy',false),(16,'SH_Arrakeen',null,true);
  insert into dune.farm_state values ('busy','SH_Arrakeen',true,true,1);
  update dune.world_partition set server_id='old' where partition_id=17" >/dev/null
: > launches
mock_state=exited
manual_start SH_Arrakeen
[ "$(cat launches)" = 17 ] && [ "$(assignment)" = free ] || exit 1
if manual_start 16; then echo 'Manual start picked blocked partition' >&2; exit 1; fi
mock_state=running
if manual_start 17; then echo 'Manual start replaced an unbound container' >&2; exit 1; fi
mock_state=""
manual_start 17
[ "$(wc -l < launches)" = 2 ]
echo 'Manual launch by name and partition selected the available map.'
psql_value "update dune.world_partition set server_id='old' where partition_id=17; update dune.farm_state set alive=true" >/dev/null
mock_state=running
: > log-reads
: > launches
reconcile_map SH_HarkoVillage
[ "$(cat launches)" = 18 ]
mock_noise=4500
mock_marker=""
reconcile_map SH_HarkoVillage
[ "$(wc -l < launches)" = 2 ]
[ "$(wc -l < log-reads)" = 1 ]
startup_job_pids=(99)
startup_job_partitions=(17)
if spawn_gate_allows SH_HarkoVillage 18; then echo 'Pending job skipped' >&2; exit 1; fi
[ "${startup_job_pids[0]}" = 99 ] && [ "${startup_job_partitions[0]}" = 17 ] || exit 1
unset 'startup_job_pids[0]' 'startup_job_partitions[0]'
mock_started=2026-01-03T00:00:00Z
if spawn_gate_allows SH_HarkoVillage 18; then echo 'Restart reused stale readiness' >&2; exit 1; fi
mock_noise=5
mock_marker=other
if spawn_gate_allows SH_HarkoVillage 18; then echo 'Wrong server matched' >&2; exit 1; fi
mock_marker=old
spawn_gate_allows SH_HarkoVillage 18
mock_generation=second
mock_marker=""
if spawn_gate_allows SH_HarkoVillage 18; then echo 'Replacement reused stale readiness' >&2; exit 1; fi
mock_marker=old
mock_noise=4500
spawn_gate_allows SH_HarkoVillage 18
before="$(wc -l < log-reads)"
for _ in {1..5}; do spawn_gate_allows SH_HarkoVillage 18; done
[ "$(wc -l < log-reads)" = "$before" ]
mock_marker=""
if dune_map_warmed "$mock_container" 17 old recent; then echo 'Cached signal used as recent' >&2; exit 1; fi
if dune_map_warmed "$mock_container" 17 new; then echo 'Other binding reused readiness' >&2; exit 1; fi
mock_noise=1
mock_generation=third
mock_marker=old
dune_map_warmed "$mock_container" 17 old recent
mock_marker=""
spawn_gate_allows SH_HarkoVillage 18
echo 'Readiness survives log rollover and expires on restart and recreation.'
