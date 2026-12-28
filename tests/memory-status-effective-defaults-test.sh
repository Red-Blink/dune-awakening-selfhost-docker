#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
test_root="$(mktemp -d)"
trap 'rm -rf "$test_root"' EXIT

(
  cd "$repo_root"
  source runtime/scripts/runtime-env.sh
  export DUNE_MEMORY_POLARCAP_1=6g DUNE_MEMORY_PARTITION_73=9g
  test "$(effective_memory_for_map PolarCap_1 73)" = "6g"
  test "$(effective_memory_for_map PolarCap_1 74)" = "6g"
  test "$(effective_memory_for_map DeepDesert_1 73)" = "9g"
)

mkdir -p "$test_root/project/runtime/scripts/lib" "$test_root/project/runtime/generated"
cp "$repo_root/runtime/scripts/read-settings.sh" "$test_root/project/runtime/scripts/"

# Exercise the Console's absolute host-helper invocation outside the checkout.
# Run the real functions against a private fixture, without root or host swap.
helper="$test_root/project/runtime/scripts/memory-swap-host.sh"
sed '/^require_root$/,$d' "$repo_root/runtime/scripts/memory-swap-host.sh" > "$helper"
cat >> "$helper" <<'EOF'
fixture="$1"
SWAP_DIR="$fixture/managed"
SWAP_FILE="$SWAP_DIR/swapfile"
STATE_FILE="$SWAP_DIR/memory-swap.env"
FSTAB="$1/fstab"
SYSCTL_FILE="$1/managed.conf"
active_swap() { return 1; }
sysctl() {
  case "$1" in
    -n) cat "$fixture/swappiness" ;;
    -w) printf '%s\n' "${2#vm.swappiness=}" > "$fixture/swappiness" ;;
    *) return 1 ;;
  esac
}
case "$2" in
  enable) enable_swap 0 "$3" ;;
  disable) disable_swap ;;
esac
EOF
(
  cd "$test_root"
  mkdir managed
  echo 60 > swappiness
  echo 'unrelated mount' > fstab
  bash "$helper" "$test_root" enable 10
  bash "$helper" "$test_root" enable 25
  grep -qx 'DUNE_MEMORY_SWAP_ORIGINAL_SWAPPINESS=60' managed/memory-swap.env
  test "$(cat swappiness)" = 25
  bash "$helper" "$test_root" disable
  test "$(cat swappiness)" = 60
  test "$(cat fstab)" = 'unrelated mount'

  mkdir -p managed
  touch managed/swapfile
  echo 'invalid saved state' > managed/memory-swap.env
  if bash "$helper" "$test_root" enable 20 2>error; then exit 1; fi
  grep -q "Invalid setting" error
  test -f managed/swapfile
  test "$(cat swappiness)" = 60
)

cp "$repo_root/runtime/scripts/memory.sh" "$test_root/project/runtime/scripts/memory.sh"
cp "$repo_root/runtime/scripts/memory-swap-common.sh" "$test_root/project/runtime/scripts/memory-swap-common.sh"
cat > "$test_root/project/runtime/scripts/runtime-env.sh" <<'EOF'
effective_memory_for_map() { printf '%s\n' "${DUNE_MEMORY_POLARCAP_1:-${DUNE_MEMORY_DEFAULT:-14g}}"; }
EOF

cat > "$test_root/project/runtime/generated/partition-catalog.json" <<'EOF'
[
  {"id": 1, "map": "Survival_1", "dimension": 0},
  {"id": 31, "map": "Survival_1", "dimension": 1},
  {"id": 2, "map": "Overmap", "dimension": 0},
  {"id": 8, "map": "DeepDesert_1", "dimension": 0},
  {"id": 30, "map": "CB_Dungeon_ThePit", "dimension": 0}
]
EOF

cat > "$test_root/project/runtime/generated/server-catalog.json" <<'EOF'
[
  {"map": "Survival_1", "resources": {"limits": {"memory": "12Gi"}}},
  {"map": "Overmap", "resources": {"limits": {"memory": "2Gi"}}},
  {"map": "DeepDesert_1", "resources": {"limits": {"memory": "15Gi"}}},
  {"map": "CB_Dungeon_ThePit", "resources": {"limits": {"memory": "2Gi"}}}
]
EOF

output="$(cd "$test_root/project" && bash runtime/scripts/memory.sh status)"

grep -Eq '^Survival_1[[:space:]]+16g default$' <<<"$output"
grep -Eq '^Overmap[[:space:]]+3g default$' <<<"$output"
grep -Eq '^DeepDesert_1[[:space:]]+16g default$' <<<"$output"
grep -Eq '^CB_Dungeon_ThePit[[:space:]]+2Gi default$' <<<"$output"
grep -Eq '^Survival_1:1[[:space:]]+16g default$' <<<"$output"
grep -Eq '^Survival_1:31[[:space:]]+16g default$' <<<"$output"

cat > "$test_root/project/.env" <<'EOF'
DUNE_MEMORY_DEFAULT=4g
DUNE_MEMORY_SURVIVAL_1=14g
DUNE_MEMORY_PARTITION_1=12g
EOF

output="$(cd "$test_root/project" && bash runtime/scripts/memory.sh status)"

grep -Eq '^Survival_1[[:space:]]+14g$' <<<"$output"
grep -Eq '^Survival_1:1[[:space:]]+12g$' <<<"$output"
grep -Eq '^Survival_1:31[[:space:]]+14g$' <<<"$output"
grep -Eq '^Overmap[[:space:]]+3g default$' <<<"$output"
grep -Eq '^DeepDesert_1[[:space:]]+4g$' <<<"$output"
grep -Eq '^CB_Dungeon_ThePit[[:space:]]+4g$' <<<"$output"

echo "memory status reports effective launcher defaults and preserves override precedence"

mkdir -p "$test_root/bin"
cat > "$test_root/bin/docker" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  ps) printf '%s\n' dune-server-polarcap-1-69 dune-server-polarcap-1-71 dune-server-polarcap-1-73 dune-server-survival-1 ;;
  update) printf '%s\n' "$*" >> "$DOCKER_TEST_LOG" ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$test_root/bin/docker"
export PATH="$test_root/bin:$PATH" DOCKER_TEST_LOG="$test_root/docker.log"
cat > "$test_root/project/runtime/generated/partition-catalog.json" <<'EOF'
[{"id": 69, "map": "PolarCap_1", "dimension": 0}, {"id": 73, "map": "PolarCap_1", "dimension": 2}, {"id": 74, "map": "PolarCap_1", "dimension": 3}]
EOF
echo 'DUNE_MEMORY_PARTITION_73=9g' >> "$test_root/project/.env"
(cd "$test_root/project" && DUNE_MEMORY_ASSUME_YES=1 bash runtime/scripts/memory.sh set PolarCap_1 6g)
grep -Eq '^update --memory 6g .* dune-server-polarcap-1-69$' "$DOCKER_TEST_LOG"
grep -Eq '^update --memory 6g .* dune-server-polarcap-1-71$' "$DOCKER_TEST_LOG"
grep -Eq '^update --memory 6g .* dune-server-polarcap-1-73$' "$DOCKER_TEST_LOG"
test "$(wc -l < "$DOCKER_TEST_LOG")" -eq 3
grep -qx 'DUNE_MEMORY_PARTITION_73=9g' "$test_root/project/.env"
output="$(cd "$test_root/project" && bash runtime/scripts/memory.sh status)"
grep -Eq '^PolarCap_1[[:space:]]+6g$' <<<"$output"
! grep -q '^PolarCap_1:' <<<"$output"
for partition in 73 74; do
  if output="$(cd "$test_root/project" && DUNE_MEMORY_ASSUME_YES=1 bash runtime/scripts/memory.sh set "partition:$partition" 8g 2>&1)"; then
    echo "Polar Sink partition $partition unexpectedly accepted a separate limit." >&2
    exit 1
  fi
  grep -q 'Set the limit for PolarCap_1' <<<"$output"
done
test "$(wc -l < "$DOCKER_TEST_LOG")" -eq 3
(cd "$test_root/project" && DUNE_MEMORY_ASSUME_YES=1 bash runtime/scripts/memory.sh unset partition:73)
grep -Eq '^update --memory 6g .* dune-server-polarcap-1-73$' "$DOCKER_TEST_LOG"
! grep -q '^DUNE_MEMORY_PARTITION_73=' "$test_root/project/.env"
