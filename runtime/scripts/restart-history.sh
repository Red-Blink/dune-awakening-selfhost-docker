#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

HISTORY_FILE="${DUNE_RESTART_HISTORY_FILE:-runtime/generated/restart-history.jsonl}"
LOCK_FILE="${HISTORY_FILE}.lock"

write_history() {
  mkdir -p "$(dirname "$HISTORY_FILE")"
  flock -w 5 "$LOCK_FILE" python3 - "$HISTORY_FILE" "$@" <<'PY'
import json
import os
import sys
from pathlib import Path

MAX_ROWS = 5000
path = Path(sys.argv[1])
action, *args = sys.argv[2:]

if action == "clear":
    path.unlink(missing_ok=True)
    path.with_name(f"{path.name}.tmp").unlink(missing_ok=True)
    for temp in path.parent.glob(f"{path.name}.tmp-*"):
        if temp.name.removeprefix(f"{path.name}.tmp-").isdigit():
            temp.unlink(missing_ok=True)
    sys.exit(0)

def clean(value, limit):
    return str(value).replace("\r", " ").replace("\n", " ").replace("\t", " ")[:limit]

if action == "record":
    scope, target, source, reason, result, started_at, finished_at, duration = args
    row = {
        "id": f"runtime-{os.getpid()}-{finished_at}",
        "startedAt": clean(started_at, 40),
        "finishedAt": clean(finished_at, 40),
        "durationSeconds": max(0, min(86400, int(duration))),
        "scope": scope if scope in {"battlegroup", "map", "service"} else "service",
        "target": clean(target, 160) or "Unknown",
        "map": "",
        "partitionId": "",
        "source": clean(source, 80) or "Runtime",
        "reason": clean(reason, 160) or "Restart",
        "result": "Succeeded" if result == "Succeeded" else "Failed",
    }
else:
    row = json.loads(args[0])
with path.open("a", encoding="utf-8") as handle:
    handle.write(json.dumps(row, separators=(",", ":")) + "\n")
os.chmod(path, 0o600)
# The restart has a result now, so it is no longer in progress (restart-progress.sh).
# A restart that was refused because another one is running leaves that one's file alone.
if row.get("scope") == "battlegroup":
    progress = path.with_name("restart-progress.json")
    try:
        if json.loads(progress.read_text(encoding="utf-8")).get("startedAt") == row.get("startedAt"):
            progress.unlink()
    except (OSError, ValueError, AttributeError):
        pass
with path.open(encoding="utf-8") as handle:
    lines = handle.readlines()
if len(lines) > MAX_ROWS:
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text("".join(lines[-MAX_ROWS:]), encoding="utf-8")
    os.chmod(temp, 0o600)
    temp.replace(path)
PY
}

case "${1:-}" in
  record)
    [ "$#" -eq 9 ] || { echo "Usage: $0 record <scope> <target> <source> <reason> <result> <started-at> <finished-at> <duration-seconds>" >&2; exit 2; }
    write_history "$@"
    ;;
  append|clear)
    expected=1
    if [ "$1" = "append" ]; then expected=2; fi
    [ "$#" -eq "$expected" ] || { echo "Invalid arguments for $1." >&2; exit 2; }
    write_history "$@"
    ;;
  *)
    echo "Usage: $0 record <scope> <target> <source> <reason> <result> <started-at> <finished-at> <duration-seconds>" >&2
    exit 2
    ;;
esac
