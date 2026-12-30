#!/usr/bin/env bash
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
export TMPDIR="$fixture"
mkdir -p runtime/generated runtime/scripts
dune_set_host_path_owner() { :; }

# Actual reservation helpers and a mocked Docker registry. The second
# process must wait until the first has created its container.
source <(awk '/^release_port_reservation\(\)/{on=1} /^spawn_cleanup\(\)/{on=0} on' "$repo/runtime/scripts/spawn-server.sh")
PORT_RESERVATION_FILE="$fixture/ports.tsv"
docker() { cat "$fixture/containers" 2>/dev/null || true; }
(
  exec 9>>"$fixture/ports.lock"
  flock 9
  reserve_port_pair first 7781 7892
  touch "$fixture/reserved"
  sleep 0.15
  printf 'first\n' > "$fixture/containers"
) &
first=$!
while [ ! -e "$fixture/reserved" ]; do sleep 0.01; done
(
  exec 9>>"$fixture/ports.lock"
  flock 9
  cleanup_port_reservations
  reservation_has_port 7781
  reserve_port_pair second 7782 7893
) &
second=$!
wait "$first"; wait "$second"
reservation_has_port 7781
reservation_has_port 7782
python3 -B - "$repo/runtime/scripts/spawn-server.sh" <<'PY'
from pathlib import Path
import sys
s=Path(sys.argv[1]).read_text()
r=s.index('reserve_port_pair "$CONTAINER_NAME" "$GAME_PORT" "$IGW_PORT"')
d=s.index('docker run -d',r)
u=s.index('flock -u 9',r)
assert r < d < u
assert s.index('ensure_host_latency_tuned',s.index('FAKE_K8S_SERVICEACCOUNT_DIR=')) < r
PY
echo "Port reservations survive concurrent launch and unlock after Docker creation."

# Single-flight host tuning avoids launching repeated helpers, even on failure.
source <(awk '/^ensure_host_latency_tuned\(\)/{on=1} /^game_external_address_override_env_args\(\)/{on=0} on' "$repo/runtime/scripts/runtime-env.sh")
cat > runtime/scripts/host-latency-tune.sh <<'MOCK'
#!/usr/bin/env bash
echo run >> runs
sleep 0.15
exit "${MOCK_TUNE_RESULT:-0}"
MOCK
chmod +x runtime/scripts/host-latency-tune.sh
ensure_host_latency_tuned &
first=$!
ensure_host_latency_tuned &
second=$!
wait "$first"; wait "$second"
ensure_host_latency_tuned
[ "$(wc -l < runs)" -eq 1 ]
rm runtime/generated/host-latency-tune.stamp
MOCK_TUNE_RESULT=1 ensure_host_latency_tuned
ensure_host_latency_tuned
[ "$(wc -l < runs)" -eq 2 ]
echo "Host tuning is single-flight with an attempt cooldown."

# Verify the actual parent scheduler across multiple partitions and map
# names, deliberately exercise a child failure, and count running children.
source "$repo/runtime/scripts/lib/startup-jobs.sh"
source <(awk '/^wait_for_reconcile_job\(\)/{on=1} /^despawn_map\(\)/{on=0} on' "$repo/runtime/scripts/map-modes.sh")
RECONCILE_PARALLELISM=2
MAX_WARMING_SERVERS=2
MIN_SPAWN_INTERVAL_SECONDS=0
printf '0\n' > running
printf '0\n' > peak
spawn_gate_allows() { [ "$(startup_pending_memory)" -le 4 ]; }
reconcile_state_set() { :; }
cat > runtime/scripts/host-memory-safety.sh <<'MOCK'
#!/usr/bin/env bash
echo 4
MOCK
chmod +x runtime/scripts/host-memory-safety.sh
run_spawn_server() {
  local partition="$1" fd n p
  exec {fd}>>counter.lock
  flock "$fd"
  n=$(cat running); n=$((n+1)); echo "$n" > running
  p=$(cat peak); if [ "$n" -gt "$p" ]; then echo "$n" > peak; fi
  flock -u "$fd"
  sleep 0.10
  flock "$fd"
  n=$(cat running); echo "$((n-1))" > running
  echo "$partition" >> finished
  flock -u "$fd"
  exec {fd}>&-
  [ "$partition" != 12 ]
}
reconcile_map() {
  local map="$1"
  if [ "$map" = one ]; then
    schedule_reconcile_spawn "$map" 11
    schedule_reconcile_spawn "$map" 12
  else
    schedule_reconcile_spawn "$map" 21
    schedule_reconcile_spawn "$map" 22
  fi
}
reconcile_maps one two
[ "$(cat peak)" -eq 2 ]
[ "$(cat running)" -eq 0 ]
[ "$(wc -l < finished)" -eq 4 ]
[ "${#startup_job_pids[@]}" -eq 0 ]
[ "$(startup_pending_memory)" = 0 ]
echo "One bounded pool schedules four partitions across two maps, joins failed jobs, and releases memory."


# Observed warming servers and jobs held by the parent must each count
# exactly once, including a live container with no assignment yet.
ln -s "$repo/runtime/scripts/lib" runtime/scripts/lib
ln -s "$repo/runtime/scripts/filter-container-logs.py" runtime/scripts/
source runtime/scripts/lib/map-allocation.sh
source <(awk '/^warming_always_on_count\(\)/{on=1} /^run_spawn_server\(\)/{on=0} on' "$repo/runtime/scripts/map-modes.sh")
dune_psql() { printf '%s\n' 'DeepDesert_1|11|pending' 'DeepDesert_1|12|' 'DeepDesert_1|13|ready' 'DeepDesert_1|14|dead'; }
container_name_for_map_partition() { printf '%s\n' "$1-$2"; }
docker() { printf '%s\n' DeepDesert_1-11 DeepDesert_1-12 DeepDesert_1-13; }
timeout() {
  if [[ "$*" == *"docker ps "* ]]; then
    docker ps
  elif [ "${*: -1}" = "DeepDesert_1-13" ]; then
    echo "test-id|2026-01-01T00:00:00Z|true"
  elif [ "${*: -1}" = test-id ]; then
    echo "2026-01-01T00:00:01Z Server farm is READY partition 13, server ready,"
  fi
}
startup_job_partitions=(11)
[ "$(warming_always_on_count)" -eq 1 ]
startup_job_partitions=()
echo "Warming count includes unassigned containers and avoids double-counting reserved jobs."

# A missing direct capability launches a single helper with the exact
# same idempotent operations; successful direct tuning launches none.
source <(awk '/^tuning_script\(\)/{on=1} /^main "\$@"/{on=0} on' "$repo/runtime/scripts/host-latency-tune.sh")
detect_default_iface() { echo fixture0; }
HELPER_IMAGE=fixture-image
sh() { cat > direct-script; return "${MOCK_DIRECT_RESULT:-0}"; }
docker() { cat > helper-script; echo helper >> helper-runs; }
main
[ ! -e helper-runs ]
MOCK_DIRECT_RESULT=1 main
[ "$(wc -l < helper-runs)" -eq 1 ]
cmp direct-script helper-script
echo "One bundled helper is used only when direct tuning cannot complete."


# Child launch processes cannot keep the parent's shared scheduler lock alive.
exec 8>>parent-launch.lock
flock 8
STARTUP_POOL_LOCK_FD=8
startup_start_job 30 4 bash -c 'test ! -e /proc/self/fd/8'
startup_wait_job
[ "$startup_finished_status" -eq 0 ]
if flock -n parent-launch.lock -c true; then
  echo "Parent lock was unexpectedly released" >&2
  exit 1
fi
exec 8>&-
unset STARTUP_POOL_LOCK_FD
flock -n parent-launch.lock -c true
echo "Launch children do not inherit or leave behind the scheduler lock."

# Director may proceed sooner only after the fresh process announces its web
# host listening and application startup. Missing markers, Docker failure,
# or a restarted Director retain the existing wait.
(
  source <(awk '/^wait_for_director_startup\(\)/{on=1} on{print} on && /^}/{exit}' "$repo/runtime/scripts/start-director.sh")
  timeout() { shift; "$@"; }
  docker() {
    case "$1" in
      logs)
        [ "$mock_logs" != unavailable ] || return 1
        printf 'Now listening on: http://0.0.0.0:11717\n'
        if [ "$mock_logs" = complete ]; then
          printf 'Application started. Press Ctrl+C to shut down.\n'
        fi
        ;;
      inspect) printf '%s\n' "$mock_state" ;;
    esac
  }
  sleep() { waits=$((waits + 1)); SECONDS=$((SECONDS + 1)); }
  mock_logs=complete
  mock_state='true 0'
  waits=0
  wait_for_director_startup
  [ "$waits" -eq 0 ]
  for case in partial unavailable restarted stopped; do
    mock_logs=complete
    mock_state='true 0'
    case "$case" in
      partial) mock_logs=partial ;;
      unavailable) mock_logs=unavailable ;;
      restarted) mock_state='true 1' ;;
      stopped) mock_state='false 0' ;;
    esac
    waits=0
    SECONDS=0
    wait_for_director_startup
    [ "$waits" -ge 11 ] && [ "$waits" -le 12 ]
  done
)
echo "Director delay exits early only for the fresh, listening web host."
