#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
source "$repo_root/runtime/scripts/fls-signals.sh"

expect_ready() {
  local name="$1"
  local logs="$2"

  if ! director_fls_logs_ready "$logs"; then
    printf 'Expected FLS logs to be ready: %s\n' "$name" >&2
    exit 1
  fi
}

expect_wait() {
  local name="$1"
  local logs="$2"

  if director_fls_logs_ready "$logs"; then
    printf 'Expected FLS logs to remain pending: %s\n' "$name" >&2
    exit 1
  fi
}

valid='Population declaration: {"BattlegroupMaxPlayerCapacity":60,"IsLocked":false}'
zero='Population declaration: {"BattlegroupMaxPlayerCapacity":0,"IsLocked":false}'
error='[ERR FLSAPI] HTTP Request Error: Response status code does not indicate success: 500'

expect_wait "heartbeat initiation only" "RMQ connection successful. Initiating heartbeat."
expect_wait "zero capacity" "$zero"
expect_wait "locked declaration invalidates older readiness" "$valid
$valid
Population declaration: {\"BattlegroupMaxPlayerCapacity\":60,\"IsLocked\":true}"
expect_wait "zero capacity invalidates older healthy declarations" "$valid
$valid
$zero"
expect_wait "heartbeat success cannot hide latest zero capacity" "$valid
$valid
$zero
Battlegroups_SendBattlegroupHeartbeat Request successful"
expect_wait "one recovery declaration remains unconfirmed" "$valid
$valid
$zero
$valid"
expect_ready "two recovery declarations restore readiness" "$valid
$valid
$zero
$valid
$valid"
expect_wait "one unconfirmed declaration" "$valid"
expect_wait "one declaration after an error" "$valid
$error
$valid"
expect_ready "two declarations after an error" "$valid
$error
$valid
$valid"
expect_ready "explicit request success" "Battlegroups_SendBattlegroupHeartbeat Request successful"
expect_wait "error after explicit success" "Battlegroups_SendBattlegroupHeartbeat Request successful
$error"

inactive="HTTP 500 / ErrorCode 500003 INVALID_DATA: Battlegroup 'example' in region 'Europe' is inactive - Status: 20"
heartbeat='Battlegroups_SendBattlegroupHeartbeat Request successful'
publication='Battlegroups_DeclarePopulationAndActivity Request successful'
capacity='Battlegroups_DeclareMaxPlayerCapacities Request successful'
expect_wait "rejection invalidates older healthy signals" "$heartbeat
$valid
$valid
$inactive"
expect_wait "capacity or local declarations do not override inactive FLS" "[ERR FLSAPI] HTTP Request Error: $inactive
$capacity
$valid
$valid"
[ "$(director_fls_log_state "$inactive
$error
GatewayDeclareFarmStatus request
UpdateRevision request
$valid
$valid")" = INACTIVE ]
expect_ready "new heartbeat accepted" "$inactive
$heartbeat"
expect_ready "new population accepted" "$inactive
$publication"
expect_wait "accepted heartbeat cannot unlock a locked map" "$inactive
$zero
$heartbeat"
expect_ready "other invalid data is not an inactive battlegroup" "$valid
$valid
HTTP 500 / ErrorCode 500003 INVALID_DATA: Something unrelated"
expect_ready "different status number" "$valid
$valid
${inactive/%20/200}"
expect_ready "unrelated status text" "$valid
$valid
Another service is inactive - Status: 20"
expect_wait "requests do not establish readiness" "GatewayDeclareFarmStatus request
UpdateRevision request"

# A prior process may have a rejection OR a success. Only the recent part
# of the current generation should reach the parser. Never use partial reads.
(
  start='2020-01-01T00:00:00.123456789Z'
  fake_cutoff='2026-12-25T12:00:00.000000000Z'
  date() {
    if [[ "$1" == +%s ]]; then echo 1798200900; else echo "$fake_cutoff"; fi
  }
  timeout() {
    shift 2
    case "$2" in
      inspect) echo "$start" ;;
      logs)
        [[ "$*" == "docker logs --tail 4000 --since $expected dune-director" ]] || return 1
        echo "$valid"
        echo "$valid"
        return "$read_status"
        ;;
      *) return 1 ;;
    esac
  }
  read_status=0
  expected="$fake_cutoff"
  expect_ready "bounded recent snapshot" "$(director_fls_recent_logs)"
  start="2026-12-25T12:10:00.123456789Z"
  expected="$start"
  expect_ready "current process only" "$(director_fls_recent_logs)"
  read_status=1
  expect_wait "read interrupted" "$(director_fls_recent_logs)"
  read_status=0
  start=""
  expect_wait "unknown process generation" "$(director_fls_recent_logs)"
)

echo "FLS readiness signals distinguish attempts, failures, and sustained publication"
