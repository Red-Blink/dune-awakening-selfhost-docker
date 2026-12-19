#!/usr/bin/env bash
# Journal of dynamic map instances being started and stopped (Landsraad,
# dungeons, story instances, Deep Desert, social hubs ...). spawn-server.sh and
# despawn-server.sh record here; the Console follows the file for webhook
# notifications. Restarts of whole services stay in restart-history.jsonl.
#
# Recording is best effort: callers run it with `|| true`, so a full disk or a
# missing python3 can never stop a map from starting or stopping.
set -euo pipefail

cd "$(dirname "$0")/../.."

HISTORY_FILE="${DUNE_MAP_INSTANCE_HISTORY_FILE:-runtime/generated/map-instance-history.jsonl}"
LOCK_FILE="${HISTORY_FILE}.lock"

usage() {
  echo "Usage: $0 record <started|stopped|start-failed> <map> <partition-id> <label> <source> <reason>" >&2
  exit 2
}

record() {
  [ "$#" -eq 6 ] || usage
  case "$1" in
    started|stopped|start-failed) ;;
    *) usage ;;
  esac
  mkdir -p "$(dirname "$HISTORY_FILE")"
  local writer=(python3 - "$HISTORY_FILE" "$@")
  if command -v flock >/dev/null 2>&1; then
    writer=(flock "$LOCK_FILE" "${writer[@]}")
  fi
  "${writer[@]}" <<'PY'
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

path = Path(sys.argv[1])
action, map_name, partition_id, label, source, reason = sys.argv[2:]

def clean(value, limit):
    return str(value).replace("\r", " ").replace("\n", " ").replace("\t", " ")[:limit]

at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
row = {
    "id": f"map-{os.getpid()}-{at}",
    "at": at,
    "action": action,
    "map": clean(map_name, 100) or "Unknown",
    "partitionId": clean(partition_id, 30),
    "label": clean(label, 160),
    "source": clean(source, 80) or "Runtime",
    "reason": clean(reason, 160),
}
with path.open("a", encoding="utf-8") as handle:
    handle.write(json.dumps(row, separators=(",", ":")) + "\n")
os.chmod(path, 0o600)
if path.stat().st_size > 2 * 1024 * 1024:
    lines = path.read_text(encoding="utf-8").splitlines()[-500:]
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    os.chmod(temp, 0o600)
    temp.replace(path)
PY
}

case "${1:-}" in
  record)
    shift
    record "$@"
    ;;
  *)
    usage
    ;;
esac
