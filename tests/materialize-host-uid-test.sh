#!/usr/bin/env bash
# Exercise the real launch lock and both repair helpers with the game's numeric
# account and unrelated host accounts. No game containers or saves are involved.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd -P)"
image="${1:-dune-orchestrator:dev}"
caller_uid="$(id -u)"
caller_gid="$(id -g)"
docker_gid="$(stat -c %g /var/run/docker.sock)"
root="$(mktemp -d /tmp/dune-materialize-uid.XXXXXXXX)"
chmod 755 "$root"
helper() {
  docker run --rm --network none --user 0:0 --entrypoint bash -v "$root:/fixture" "$image" "$@"
}
cleanup() {
  helper -c 'chown -R "$1:$2" /fixture; chmod -R u+rwX /fixture' -- "$caller_uid" "$caller_gid" >/dev/null 2>&1 || true
  rm -rf -- "$root"
}
trap cleanup EXIT

for identity in 1000:1000 1001:65534 1002:1002 1002:2002 4242:31337; do
  uid="${identity%:*}"
  gid="${identity#*:}"
  name="uid-regression-$uid-$gid"
  fixture="$root/$name"
  map_dir="$fixture/runtime/game/$name"
  saved="$map_dir/Saved"
  lock="$map_dir/.Saved.dune-materialize.lock"
  mkdir -p "$fixture/runtime/scripts" "$fixture/runtime/generated" "$saved/UserSettings" "$saved/Config/LinuxServer"
  cp "$repo_root"/runtime/scripts/{usersettings.py,repair-map-settings-permissions.sh,host-file-ownership.sh,host-paths.sh,read-settings.sh} "$fixture/runtime/scripts/"
  touch "$fixture/runtime/generated/gameplay-profile.ini" "$saved/.dune-materialize.lock" "$saved/game-data.fixture"
  helper -c '
    set -e
    fixture="/fixture/$1"
    chown -R "$2:$3" "$fixture"
    saved="$fixture/runtime/game/$1/Saved"
    chown 1000:65534 "$saved/.dune-materialize.lock" "$saved/game-data.fixture"
    chmod 600 "$saved/.dune-materialize.lock" "$saved/game-data.fixture"
  ' -- "$name" "$uid" "$gid"

  materialize() {
    docker run --rm --network none --user "$identity" --entrypoint python3 \
      -v "$fixture:/repo" "$image" /repo/runtime/scripts/usersettings.py materialize Survival_1 "/repo/runtime/game/$name/Saved" 1
  }
  repair_map() {
    docker run --rm --network none --user "$identity" --group-add "$docker_gid" --entrypoint bash \
      -v /var/run/docker.sock:/var/run/docker.sock -v "$fixture:/repo" \
      -e DUNE_RUNTIME_REPO_ROOT=/repo -e "DUNE_RUNTIME_HOST_GAME_ROOT=$fixture/runtime/game" \
      -e "DUNE_RUNTIME_PERMISSION_HELPER_IMAGE=$image" "$image" /repo/runtime/scripts/repair-map-settings-permissions.sh "$name"
  }
  verify_lock() {
    test "$(stat -c '%u:%g:%a' "$lock")" = "$identity:600"
    test "$(stat -c %i "$lock")" = "$inode"
  }

  materialize
  inode="$(stat -c %i "$lock")"
  verify_lock
  # Match run-server.sh's recursive ownership reset of the bind-mounted Saved.
  helper -c 'chown -R 1000:65534 "/fixture/$1/runtime/game/$1/Saved"' -- "$name"
  verify_lock
  repair_map
  materialize
  verify_lock

  # The per-map fast path must notice a foreign lock even when its directories
  # are writable. The full repair must likewise recover the host lock.
  helper -c 'chown 0:0 "/fixture/$1/runtime/game/$1/.Saved.dune-materialize.lock"' -- "$name"
  repair_map
  verify_lock
  helper -c 'chown -R 1000:65534 "/fixture/$1/runtime/game/$1/Saved"; chown 0:0 "/fixture/$1/runtime/game/$1/.Saved.dune-materialize.lock"' -- "$name"
  DUNE_HOST_UID="$uid" DUNE_HOST_GID="$gid" DUNE_RUNTIME_REPO_ROOT="$fixture" \
    DUNE_RUNTIME_HOST_REPO_ROOT="$fixture" DUNE_RUNTIME_PERMISSION_HELPER_IMAGE="$image" \
    "$repo_root/runtime/scripts/repair-host-runtime-permissions.sh"
  materialize
  verify_lock
  test "$(stat -c '%u:%g:%a' "$saved/.dune-materialize.lock")" = '1000:65534:600'
  test "$(stat -c '%u:%g:%a' "$saved/game-data.fixture")" = '1000:65534:600'
  echo "PASS host UID:GID $identity — initial launch, game ownership change, per-map and full repair, repeat launch"
done
