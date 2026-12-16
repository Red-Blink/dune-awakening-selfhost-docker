#!/usr/bin/env bash
# =============================================================================
# dune gm-console -- GM Ingame Console experimental feature (community add-on)
# =============================================================================
# Thin, read-mostly control surface for the optional FLS-gated GM/Mod-testing
# system (libdune_fls_gm_gate.so + UE4SS client overlay). It never ships or
# executes raw cheat strings from this file; it only:
#   * reports whether the system is installed and active   (status)
#   * manages the authoritative FLS whitelist with a server-side name check
#     so admins never add the wrong account                 (whitelist ...)
#   * resolves a single FLS id to its character/online state (player-lookup)
#   * stages and packs the downloadable client package     (client-status, pack)
#
#
# All output is JSON on stdout (one object) so the Node API can parse it.
# Nothing here restarts the game or writes game state directly.
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/../.."

POSTGRES_CONTAINER="dune-postgres"
SURVIVAL_CONTAINER="${DUNE_GM_SURVIVAL_CONTAINER:-dune-server-survival-1}"
RUNTIME_DIR="runtime/container"
WHITELIST_FILE="$RUNTIME_DIR/fls-gm-whitelist.txt"
SO_FILE="$RUNTIME_DIR/libdune_fls_gm_gate.so"
OFFSETS_FILE="$RUNTIME_DIR/offsets.conf"
RUN_SERVER_SH="$RUNTIME_DIR/run-server.sh"
VAULT_DIR="/opt/dune-fls-gm-gate"
# Written every minute by the safeguard's hook health check (install-safeguard.sh).
HEALTH_FILE="runtime/generated/fls-gm-gate-health.json"

# Operator-populated client payload + generated download archive.
CLIENT_DIR="runtime/gm-console/client-files"
CLIENT_ZIP="runtime/generated/gm-console-client-files.zip"
CLIENT_SETUP_DOC="runtime/gm-console/CLIENT-SETUP-EN.md"

# ----------------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------------
json_escape() { python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$1"; }

fail_json() {
  printf '{"ok":false,"error":%s}\n' "$(json_escape "$1")"
  exit 0
}

is_valid_fls() { [[ "$1" =~ ^[0-9A-Fa-f]{16}$ ]]; }

normalize_fls() { printf '%s' "$1" | tr '[:lower:]' '[:upper:]' | tr -d '[:space:]'; }

postgres_running() { grep -qx "$POSTGRES_CONTAINER" <<< "$(docker ps --format '{{.Names}}' 2>/dev/null)"; }

# Validates and normalizes an FLS id argument into $FLS, or fails the command.
require_fls() {
  [ -n "${1:-}" ] || fail_json "FLS id is required."
  FLS="$(normalize_fls "$1")"
  is_valid_fls "$FLS" || fail_json "FLS id must be 16 hexadecimal characters."
}

# Resolves FLS ids (validated hex, one per argument) to character name + online
# status via the local player tables (same join admin-tools uses), in a single
# query. Prints "fls<US>name<US>status" (US = 0x1f, never part of a name) for every id that has an account; returns 2
# when the database is not reachable.
players_for_fls() {
  [ "$#" -gt 0 ] || return 0
  postgres_running || return 2
  local values="" fls
  for fls in "$@"; do values+="${values:+,}('${fls}')"; done
  docker exec "$POSTGRES_CONTAINER" psql -U postgres -d dune -At -F $'\x1f' -c "
    with wanted(fls) as (values ${values}),
    matched as (
      select w.fls, a.id
      from wanted w
      join dune.accounts a
        on lower(coalesce(a.\"user\", '')) = lower(w.fls)
        or lower(coalesce(a.funcom_id, '')) = lower(w.fls)
      union
      select w.fls, e.id
      from wanted w
      join dune.encrypted_accounts e
        on lower(convert_from(e.encrypted_funcom_id, 'UTF8')) = lower(w.fls)
    )
    select distinct on (m.fls)
      m.fls,
      coalesce(nullif(ps.character_name, ''), ''),
      coalesce(ps.online_status::text, 'Unknown')
    from matched m
    left join dune.player_state ps on ps.account_id = m.id
    order by m.fls, ps.online_status desc nulls last;
  " 2>/dev/null | tr -d '\r' || true
}

# Prints one JSON object per requested id: {fls, found, name, online} plus the
# extra key=value pairs given after "--" (true/false become booleans). With
# LIST=1 the objects are printed as {"ok":true,"entries":[...]}.
players_json() {
  python3 -c '
import json, sys
args = sys.argv[1:]
cut = args.index("--") if "--" in args else len(args)
ids, extra = args[:cut], args[cut + 1:]
rows = {}
for line in sys.stdin.read().splitlines():
    parts = line.split("\x1f")
    if len(parts) == 3: rows[parts[0].upper()] = parts
def val(v): return {"true": True, "false": False}.get(v, v)
out = []
for fls in ids:
    row = rows.get(fls)
    obj = {"fls": fls, "found": row is not None, "name": (row[1] or None) if row else None,
           "online": row[2] if row else "Unknown"}
    for kv in extra:
        k, _, v = kv.partition("="); obj[k] = val(v)
    out.append(obj)
if __import__("os").environ.get("LIST") == "1":
    print(json.dumps({"ok": True, "entries": out}, separators=(",", ":")))
else:
    print(json.dumps(out[0], separators=(",", ":")))
' "$@"
}

# ----------------------------------------------------------------------------
# status: is the system installed and currently active?
# ----------------------------------------------------------------------------
cmd_status() {
  local so_present=false ld_preload_line=false live_loaded=unknown build_id="" wl_count=0 vault=false
  [ -s "$SO_FILE" ] && so_present=true
  [ -d "$VAULT_DIR" ] && vault=true
  # run-server.sh always carries the guarded line; it only loads something once
  # the .so is staged.
  if [ "$so_present" = true ] && [ -f "$RUN_SERVER_SH" ] && grep -q "libdune_fls_gm_gate.so" "$RUN_SERVER_SH"; then
    ld_preload_line=true
  fi
  if [ -f "$OFFSETS_FILE" ]; then
    build_id="$(grep -E '^build_name=' "$OFFSETS_FILE" 2>/dev/null | head -n1 | cut -d= -f2 | tr -d '[:space:]' || true)"
  fi
  if [ -s "$WHITELIST_FILE" ]; then
    # grep -c already prints 0 when nothing matches (and then exits 1).
    wl_count="$(grep -Ec '^[[:space:]]*[0-9A-Fa-f]{16}[[:space:]]*$' "$WHITELIST_FILE" 2>/dev/null || true)"
    wl_count="${wl_count:-0}"
  fi
  # Confirm the preload is actually loaded by the live game processes, on every
  # running map (each map server loads it at its own start).
  probe_map() {
    # Scan every DuneSandboxServer process for the preload rather than trusting
    # a single pid file: the launch wrapper chain means server_pid may point at
    # a helper that did not inherit LD_PRELOAD even while the game binary has it.
    docker exec "$1" sh -c '
      found=none
      for c in /proc/[0-9]*/cmdline; do
        tr "\0" " " < "$c" 2>/dev/null | grep -q "DuneSandboxServer" || continue
        found=notloaded
        pid="$(printf "%s" "$c" | cut -d/ -f3)"
        if tr "\0" "\n" < "/proc/$pid/environ" 2>/dev/null | grep -Fq "libdune_fls_gm_gate.so"; then
          found=loaded; break
        fi
      done
      echo "$found"' 2>/dev/null || echo unknown
  }
  local maps_without="" probe_dir probe map result
  probe_dir="$(mktemp -d)"
  if [ "$so_present" = true ]; then
    # The gateway runs the server binary too but hosts no players.
    for map in $(docker ps --format '{{.Names}}' 2>/dev/null | grep -E '^dune-server-[A-Za-z0-9-]+$' | grep -vx 'dune-server-gateway' || true); do
      probe_map "$map" > "$probe_dir/$map" &
    done
    wait
    for probe in "$probe_dir"/*; do
      [ -e "$probe" ] || continue
      map="${probe##*/}"
      result="$(cat "$probe")"
      # "none": no game server process in this container (e.g. the gateway).
      [ "$map" = "$SURVIVAL_CONTAINER" ] && live_loaded="$([ "$result" = none ] && echo notloaded || echo "$result")"
      [ "$result" = notloaded ] && maps_without="${maps_without}${maps_without:+,}${map#dune-server-}"
    done
  fi
  rm -rf "$probe_dir"
  local active=false
  { [ "$so_present" = true ] && [ "$ld_preload_line" = true ] && [ "$live_loaded" = "loaded" ]; } && active=true
  python3 - "$so_present" "$ld_preload_line" "$live_loaded" "$build_id" "$wl_count" "$vault" "$active" "$maps_without" "$HEALTH_FILE" <<'PY'
import json, sys
from datetime import datetime, timezone
so, ld, live, build, wl, vault, active, without, health_file = sys.argv[1:10]

# The check runs every minute; an older result means the safeguard stopped.
STALE_AFTER_S = 600

def hook_health(path):
    """Summary of the safeguard's last hook health check, or None without one."""
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        return {"overall": "UNKNOWN", "checkedAt": None, "maps": []}
    try:
        checked = datetime.fromisoformat(data["checkedAt"])
        stale = (datetime.now(timezone.utc) - checked).total_seconds() > STALE_AFTER_S
        return {
            "overall": "STALE" if stale else data["overall"],
            "checkedAt": data.get("checkedAt"),
            "maps": [{
                "map": name.removeprefix("dune-server-"),
                "state": e["state"],
                "buildId": e.get("buildId"),
                "reason": e.get("reason") or "",
                "nextStep": e.get("nextStep"),
            } for name, e in sorted(data["servers"].items())],
        }
    except (ValueError, KeyError, TypeError, AttributeError):
        return {"overall": "UNKNOWN", "checkedAt": None, "maps": []}

health = hook_health(health_file)
live_builds = sorted({m["buildId"] for m in (health or {}).get("maps", []) if m["buildId"]})
print(json.dumps({
  "ok": True,
  "installed": so == "true",
  "preloadConfigured": ld == "true",
  "liveLoaded": live,            # loaded | notloaded | unknown
  "active": active == "true",
  # The build the running map servers report; offsets.conf can still hold an older one.
  "buildId": ",".join(live_builds) or build or None,
  "whitelistCount": int(wl),
  "vaultPresent": vault == "true",
  # Running maps whose game process has not loaded the gate (not restarted
  # since it was staged); GM commands there are refused.
  "mapsWithoutGate": [m for m in without.split(",") if m],
  # Did each map server find its vtable slots after its last start?
  "hookHealth": health,
}, separators=(",", ":")))
PY
}

# ----------------------------------------------------------------------------
# player-lookup <fls>: does this account exist on the server? what name?
# ----------------------------------------------------------------------------
cmd_player_lookup() {
  require_fls "${1:-}"
  local rows rc=0
  rows="$(players_for_fls "$FLS")" || rc=$?
  [ "$rc" -eq 2 ] && fail_json "The player database is not reachable right now."
  local whitelisted=false
  grep -qx "$FLS" <<< "$(whitelist_entries)" && whitelisted=true
  printf '%s\n' "$rows" | players_json "$FLS" -- ok=true "whitelisted=$whitelisted"
}

# ----------------------------------------------------------------------------
# whitelist list|add|remove
# ----------------------------------------------------------------------------
whitelist_entries() {
  [ -s "$WHITELIST_FILE" ] || return 0
  grep -Ei '^[[:space:]]*[0-9A-Fa-f]{16}[[:space:]]*$' "$WHITELIST_FILE" | tr -d '[:space:]' | tr '[:lower:]' '[:upper:]' | sort -u
}

cmd_whitelist_list() {
  local -a ids=()
  mapfile -t ids < <(whitelist_entries || true)
  if [ "${#ids[@]}" -eq 0 ]; then printf '{"ok":true,"entries":[]}\n'; return 0; fi
  # Without the database the ids are still listed (found=false).
  local rows
  rows="$(players_for_fls "${ids[@]}")" || true
  printf '%s\n' "$rows" | LIST=1 players_json "${ids[@]}"
}

append_to_whitelist() {
  local fls="$1"
  [ -f "$WHITELIST_FILE" ] || { mkdir -p "$RUNTIME_DIR"; : > "$WHITELIST_FILE"; }
  grep -qi "^[[:space:]]*${fls}[[:space:]]*$" "$WHITELIST_FILE" && return 0
  printf '%s\n' "$fls" >> "$WHITELIST_FILE"
  # Best-effort mirror into the persistent vault so a stack reset keeps it.
  if [ -d "$VAULT_DIR" ] && [ -w "$VAULT_DIR" ] && [ -f "$VAULT_DIR/fls-gm-whitelist.txt" ]; then
    grep -qi "^[[:space:]]*${fls}[[:space:]]*$" "$VAULT_DIR/fls-gm-whitelist.txt" 2>/dev/null \
      || printf '%s\n' "$fls" >> "$VAULT_DIR/fls-gm-whitelist.txt" 2>/dev/null || true
  fi
}

cmd_whitelist_add() {
  local require_found="${2:-1}"
  require_fls "${1:-}"
  local rows rc=0
  rows="$(players_for_fls "$FLS")" || rc=$?
  if [ "$rc" -eq 2 ] && [ "$require_found" = "1" ]; then fail_json "The player database is not reachable right now."; fi
  if [ -z "$rows" ] && [ "$require_found" = "1" ]; then
    printf '{"ok":false,"found":false,"fls":"%s","error":"No account with this FLS id has ever joined this server. Add it anyway with force if you are sure."}\n' "$FLS"
    exit 0
  fi
  append_to_whitelist "$FLS"
  printf '%s\n' "$rows" | players_json "$FLS" -- ok=true added=true
}

cmd_whitelist_remove() {
  require_fls "${1:-}"
  local fls="$FLS"
  [ -f "$WHITELIST_FILE" ] || fail_json "No whitelist file is present yet."
  local tmp; tmp="$(mktemp)"
  grep -vi "^[[:space:]]*${fls}[[:space:]]*$" "$WHITELIST_FILE" > "$tmp" || true
  cat "$tmp" > "$WHITELIST_FILE"; rm -f "$tmp"
  if [ -f "$VAULT_DIR/fls-gm-whitelist.txt" ] && [ -w "$VAULT_DIR/fls-gm-whitelist.txt" ]; then
    tmp="$(mktemp)"; grep -vi "^[[:space:]]*${fls}[[:space:]]*$" "$VAULT_DIR/fls-gm-whitelist.txt" > "$tmp" 2>/dev/null || true
    cat "$tmp" > "$VAULT_DIR/fls-gm-whitelist.txt" 2>/dev/null || true; rm -f "$tmp"
  fi
  printf '{"ok":true,"removed":true,"fls":%s}\n' "$(json_escape "$fls")"
}

# ----------------------------------------------------------------------------
# client-status: is the downloadable client payload staged, and how big?
# ----------------------------------------------------------------------------
cmd_client_status() {
  python3 - "$CLIENT_DIR" <<'PY'
import json, os, sys
src = sys.argv[1]
count = 0; total = 0
for root, _dirs, files in os.walk(src):
    for f in files:
        if f.startswith(".gitignore") or f == "DuneGmRelay.dll":
            continue
        try:
            total += os.stat(os.path.join(root, f)).st_size; count += 1
        except OSError:
            pass
print(json.dumps({"ok": True, "staged": count > 0, "fileCount": count, "bytes": total}, separators=(",", ":")))
PY
}

# ----------------------------------------------------------------------------
# pack: (re)build the client download archive from the staged payload plus the
# setup notes. Rebuilds when anything in it changed. Pure python3 zipfile
# (the console image has no `zip` binary). Prints JSON with path + size.
# ----------------------------------------------------------------------------
cmd_pack() {
  [ -d "$CLIENT_DIR" ] || fail_json "No client payload is staged at $CLIENT_DIR."
  mkdir -p "$(dirname "$CLIENT_ZIP")"
  python3 - "$CLIENT_DIR" "$CLIENT_ZIP" "$CLIENT_SETUP_DOC" <<'PY'
import hashlib, json, os, sys, zipfile
src, out, notes = sys.argv[1], sys.argv[2], sys.argv[3]
files = []
for root, _dirs, fnames in os.walk(src):
    for f in fnames:
        # DuneGmRelay.dll belonged to the removed command relay; payloads staged
        # before its removal may still contain it.
        if f.startswith(".gitignore") or f == "DuneGmRelay.dll":
            continue
        files.append(os.path.join(root, f))
files.sort()
if not files:
    print(json.dumps({"ok": False, "error": "Client payload directory is empty."}, separators=(",", ":"))); sys.exit(0)
# The setup notes ride along at the ZIP's root, unless the payload has its own.
notes_arc = os.path.basename(notes)
if not os.path.isfile(notes) or any(os.path.relpath(p, src) == notes_arc for p in files):
    notes = None
# Fingerprint of everything that goes into the ZIP (names, sizes, mtimes, and
# the notes' content): any added, removed or changed file rebuilds it.
digest = hashlib.sha256()
for p in files:
    st = os.stat(p)
    digest.update(f"{os.path.relpath(p, src)}\0{st.st_size}\0{st.st_mtime_ns}\n".encode())
if notes:
    with open(notes, "rb") as fh:
        digest.update(b"notes\0" + hashlib.sha256(fh.read()).digest())
fingerprint = digest.hexdigest()
stamp = out + ".fingerprint"
try:
    current = open(stamp).read().strip() if os.path.isfile(out) else ""
except OSError:
    current = ""
result = {"ok": True, "path": out, "fileCount": len(files) + (1 if notes else 0)}
if current == fingerprint:
    print(json.dumps({**result, "rebuilt": False, "bytes": os.path.getsize(out)}, separators=(",", ":"))); sys.exit(0)
tmp = out + ".tmp"
with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
    for p in files:
        z.write(p, os.path.relpath(p, src))
    if notes:
        z.write(notes, notes_arc)
os.chmod(tmp, 0o600)
os.replace(tmp, out)
with open(stamp, "w") as fh:
    fh.write(fingerprint + "\n")
print(json.dumps({**result, "rebuilt": True, "bytes": os.path.getsize(out)}, separators=(",", ":")))
PY
}

# ----------------------------------------------------------------------------
# dispatch
# ----------------------------------------------------------------------------
sub="${1:-help}"; shift || true
case "$sub" in
  status)             cmd_status "$@" ;;
  player-lookup)      cmd_player_lookup "$@" ;;
  whitelist-list)     cmd_whitelist_list "$@" ;;
  whitelist-add)      cmd_whitelist_add "$@" ;;
  whitelist-add-force) cmd_whitelist_add "${1:-}" 0 ;;
  whitelist-remove)   cmd_whitelist_remove "$@" ;;
  client-status)      cmd_client_status "$@" ;;
  pack)               cmd_pack "$@" ;;
  help|--help|-h)
    cat <<'EOF'
dune gm-console <command>
  status                         Report install / active state as JSON
  player-lookup <fls>            Resolve an FLS id to its server character
  whitelist-list                 List whitelisted FLS ids with server names
  whitelist-add <fls>            Add an FLS id (must exist on the server)
  whitelist-add-force <fls>      Add an FLS id even if it never joined
  whitelist-remove <fls>         Remove an FLS id from the whitelist
  client-status                  Report whether the client download is staged
  pack                           (Re)build the client download archive
EOF
    ;;
  *) fail_json "Unknown gm-console command: $sub" ;;
esac
