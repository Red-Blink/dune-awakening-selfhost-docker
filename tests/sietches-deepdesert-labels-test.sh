#!/usr/bin/env bash
set -euo pipefail

# Issue #1386. dune.update_partition_labels(true) rewrites the label of EVERY
# row in dune.world_partition, and dune.determine_partition_label() answers
# "DeepDesert_<dimension>" for Deep Desert rows, so any relabel resets the
# PvE / PvP labels that normalize_deepdesert_labels put there. sietches.sh used
# to re-normalize only when the map it had just changed was DeepDesert_1, which
# left Deep Desert on DeepDesert_0 / DeepDesert_1 after a Hagga Basin, dungeon
# or other map gained or lost a partition.
#
# This runs the real functions from sietches.sh against a stubbed `docker` (the
# psql seam's exec leg) and records every statement, then checks that each
# relabel is followed by the Deep Desert normalization transaction. The label
# SQL itself was exercised against a restored production-shaped database when
# the issue was reproduced; here only the call order is under test.

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
test_root="$(mktemp -d)"
trap 'rm -rf "$test_root"' EXIT

fail() {
  echo "FAIL: $*" >&2
  if [ -n "${2:-}" ] && [ -f "${2:-}" ]; then
    echo "---- recorded statements ----" >&2
    cat "$2" >&2
  fi
  exit 1
}

proj="$test_root/project"
bin_dir="$test_root/bin"
mkdir -p "$proj/runtime/scripts" "$proj/runtime/generated" "$bin_dir"

cp -R "$repo_root/runtime/scripts/lib" "$proj/runtime/scripts/lib"
cp "$repo_root/runtime/scripts/sietch-name.sh" "$repo_root/runtime/scripts/host-file-ownership.sh" \
  "$proj/runtime/scripts/"

# Everything above the command dispatcher is function definitions; sourcing that
# part lets the test call ensure_map_partitions and friends directly.
grep -q '^cmd="${1:-list}"$' "$repo_root/runtime/scripts/sietches.sh" \
  || fail "sietches.sh no longer has the 'cmd=\"\${1:-list}\"' dispatcher marker this test splits on"
awk '/^cmd="\$\{1:-list\}"$/ { exit } { print }' "$repo_root/runtime/scripts/sietches.sh" \
  > "$proj/runtime/scripts/sietches-lib.sh"

# usersettings.py: first id is the PvE dimension, every other one PvP.
cat > "$proj/runtime/scripts/usersettings.py" <<'PY'
import json
import sys

if sys.argv[1:2] == ["partition-combat-states"]:
    ids = sys.argv[3:]
    print(json.dumps({
        "map": sys.argv[2],
        "partitions": [
            {"partitionId": int(item), "configuredState": "PVE" if index == 0 else "PVP"}
            for index, item in enumerate(ids)
        ],
    }))
PY

cat > "$proj/runtime/scripts/driver.sh" <<'DRIVER'
#!/usr/bin/env bash
set -euo pipefail
# $0 is this file, so the `cd "$(dirname "$0")/../.."` inside the sourced
# script lands in the project root.
source "$(dirname "$0")/sietches-lib.sh"
# Plumbing that is not under test and needs a real game stack.
ensure_config() { :; }
sync_sietch_config_from_db() { :; }
sync_partition_catalog_from_db() { :; }
sync_survival_sietch_topology_state() { :; }
relocate_survival_port_conflicts() { :; }
wait_for_survival_topology_settle() { :; }
refresh_survival_topology_publication() { :; }
"$@"
DRIVER
chmod +x "$proj/runtime/scripts/driver.sh"

cat > "$proj/runtime/generated/sietch-config.json" <<'JSON'
{"maps":{"Survival_1":{"active_dimensions":1,"active_dimensions_explicit":true}},"partitions":{}}
JSON

# `docker ps` lists dune-postgres; `docker exec dune-postgres psql ... SQL`
# records the statement on one line and answers the lookups the functions make.
cat > "$bin_dir/docker" <<'STUB'
#!/usr/bin/env bash
case "${1:-}" in
  ps)
    printf '%s\n' dune-postgres
    exit 0
    ;;
  exec)
    sql="${*: -1}"
    flat="$(printf '%s' "$sql" | tr '\n' ' ' | tr -s ' ')"
    printf 'SQL: %s\n' "$flat" >> "$STUB_LOG"
    case "$flat" in
      *"where map = 'DeepDesert_1'"*)
        printf '%s\n' $STUB_DD_IDS
        ;;
      *"max(dimension_index)"*)
        printf '2\n'
        ;;
      *"coalesce(map, '')"*"coalesce(dimension_index, 0)"*)
        printf 'CB_Overland_S_07|0\n'
        ;;
      *"select count(*) from dune.world_partition where lower(map)"*"server_id"*)
        printf '0\n'
        ;;
      *"select count(*) from dune.world_partition where lower(map)"*)
        printf '%s\n' "$STUB_PARTITION_COUNT"
        ;;
      *"select count(*) from ranked"*)
        printf '1\n'
        ;;
      *"select partition_id from dune.world_partition where lower(map)"*)
        printf '1\n'
        ;;
    esac
    exit 0
    ;;
esac
exit 0
STUB
chmod +x "$bin_dir/docker"

# Run one function of sietches.sh; $1 is the case name, the rest is the call.
run_case() {
  local name="$1"
  shift
  export STUB_LOG="$test_root/$name.log"
  : > "$STUB_LOG"
  CASE_STATUS=0
  (
    cd "$proj"
    PATH="$bin_dir:$PATH" DUNE_PSQL_TRANSPORT=exec \
      bash runtime/scripts/driver.sh "$@"
  ) > "$test_root/$name.out" 2>&1 || CASE_STATUS=$?
  CASE_LOG="$STUB_LOG"
}

# Line number of the last statement in the log matching a fixed string.
last_line() {
  { grep -nF -- "$2" "$1" || true; } | tail -n 1 | cut -d: -f1
}

assert_relabel_then_normalize() {
  local name="$1" relabel normalize
  [ "$CASE_STATUS" -eq 0 ] || fail "$name: sietches.sh function exited $CASE_STATUS: $(cat "$test_root/$name.out")" "$CASE_LOG"
  relabel="$(last_line "$CASE_LOG" 'update_partition_labels(true)')"
  [ -n "$relabel" ] || fail "$name: the relabel statement never ran, so the case proves nothing" "$CASE_LOG"
  normalize="$(last_line "$CASE_LOG" 'DualDeepDesert_')"
  [ -n "$normalize" ] || fail "$name: Deep Desert labels were not re-normalized after the relabel (#1386)" "$CASE_LOG"
  [ "$normalize" -gt "$relabel" ] \
    || fail "$name: Deep Desert normalization ran before the relabel, so the relabel still wins (#1386)" "$CASE_LOG"
  grep -qF "(8,'PvE'),(36,'PvP')" "$CASE_LOG" \
    || fail "$name: normalization did not assign the configured PvE/PvP labels" "$CASE_LOG"
}

# --- Case 1: another map gains a partition (insert path) -----------------

export STUB_DD_IDS="8 36" STUB_PARTITION_COUNT=2
run_case add-other-map ensure_map_partitions Survival_1 3
assert_relabel_then_normalize add-other-map
echo "PASS sietches-add-partition-renormalizes-deepdesert-after-other-map"

# --- Case 2: Deep Desert itself gains one (behaviour that already worked) -

run_case add-deepdesert ensure_map_partitions DeepDesert_1 3
assert_relabel_then_normalize add-deepdesert
echo "PASS sietches-add-partition-renormalizes-deepdesert-after-deepdesert"

# --- Case 3: another map loses a partition (remove path) -----------------

run_case remove-other-map reconcile_map_dimensions Survival_1
assert_relabel_then_normalize remove-other-map
echo "PASS sietches-remove-partition-renormalizes-deepdesert-after-other-map"

# --- Case 4: a single partition label is reset ---------------------------

run_case reset-label reset_partition_label_if_possible 28
assert_relabel_then_normalize reset-label
echo "PASS sietches-label-reset-renormalizes-deepdesert"

# --- Case 5: fewer than two Deep Desert partitions stays a no-op ---------

export STUB_DD_IDS="8"
run_case single-deepdesert ensure_map_partitions Survival_1 3
[ "$CASE_STATUS" -eq 0 ] || fail "single-deepdesert: exited $CASE_STATUS: $(cat "$test_root/single-deepdesert.out")" "$CASE_LOG"
[ -n "$(last_line "$CASE_LOG" 'update_partition_labels(true)')" ] \
  || fail "single-deepdesert: the relabel statement never ran" "$CASE_LOG"
if grep -qF 'DualDeepDesert_' "$CASE_LOG"; then
  fail "single-deepdesert: normalization rewrote labels with fewer than two Deep Desert partitions" "$CASE_LOG"
fi
echo "PASS sietches-normalization-is-a-noop-below-two-deepdesert-partitions"

echo "PASS: Deep Desert labels are re-normalized after every partition relabel (#1386)"
