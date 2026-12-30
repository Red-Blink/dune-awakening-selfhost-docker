#!/usr/bin/env bash
# The phase a running battlegroup restart is in, for the live restart message
# of Discord webhooks (console/api/src/services/restartProgress.js).
#
#   begin <phase> <source> <reason> <started-at>   a restart starts
#   phase <phase>                                  it reached the next phase
#
# restart-history.sh removes the file when it journals that restart's result.
# `phase` does nothing without a running restart, so start-all.sh can report
# unconditionally. Best effort: callers use `|| true`; a restart never depends
# on it.
set -euo pipefail

cd "$(dirname "$0")/../.."

HISTORY_FILE="${DUNE_RESTART_HISTORY_FILE:-runtime/generated/restart-history.jsonl}"
PROGRESS_FILE="$(dirname "$HISTORY_FILE")/restart-progress.json"

usage() {
  echo "Usage: $0 begin <phase> <source> <reason> <started-at> | phase <phase>" >&2
  exit 2
}

valid_phase() {
  case "$1" in
    stopping|services|maps|finishing) ;;
    *) usage ;;
  esac
}

# Only plain characters, so the values need no JSON escaping.
clean() {
  printf '%s' "$1" | LC_ALL=C tr -cd 'A-Za-z0-9 ():._-' | cut -c1-160
}

write_progress() {
  local temp="$PROGRESS_FILE.$$.tmp"
  mkdir -p "$(dirname "$PROGRESS_FILE")"
  (umask 077 && cat > "$temp")
  mv -f "$temp" "$PROGRESS_FILE"
}

now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
case "${1:-}" in
  begin)
    [ "$#" -eq 5 ] || usage
    valid_phase "$2"
    # The Console begins before its commands take the lifecycle lock. If another
    # restart holds it, this one will be refused and must not replace its progress.
    lock_file="${DUNE_BATTLEGROUP_LIFECYCLE_LOCK_FILE:-runtime/generated/battlegroup-lifecycle.lock}"
    if [ "${DUNE_BATTLEGROUP_LIFECYCLE_LOCK_HELD:-0}" != "1" ] && [ -e "$lock_file" ] && ! flock -n "$lock_file" true; then
      exit 0
    fi
    printf '{"startedAt":"%s","updatedAt":"%s","phase":"%s","source":"%s","reason":"%s"}\n' \
      "$(clean "$5")" "$now" "$2" "$(clean "$3")" "$(clean "$4")" | write_progress
    ;;
  phase)
    [ "$#" -eq 2 ] || usage
    valid_phase "$2"
    [ -f "$PROGRESS_FILE" ] || exit 0
    # Left behind by a restart that was killed: a later plain start is not part of it.
    if [ -n "$(find "$PROGRESS_FILE" -mmin +120 2>/dev/null)" ]; then
      rm -f "$PROGRESS_FILE"
      exit 0
    fi
    sed -e "s/\"phase\":\"[a-z]*\"/\"phase\":\"$2\"/" -e "s/\"updatedAt\":\"[^\"]*\"/\"updatedAt\":\"$now\"/" "$PROGRESS_FILE" | write_progress
    ;;
  *)
    usage
    ;;
esac
