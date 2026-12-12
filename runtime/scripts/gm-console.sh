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
# Relaying GM commands to players is handled by the console API itself
# (console/api/src/gmRelay.js), not by this script.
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

# Operator-populated client payload + generated download archive.
CLIENT_DIR="runtime/gm-console/client-files"
CLIENT_ZIP="runtime/generated/gm-console-client-files.zip"

# ----------------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------------
json_escape() { python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$1"; }

fail_json() {
  printf '{"ok":false,"error":%s}\n' "$(json_escape "$1")"
  exit 0
}

is_valid_fls() { printf '%s' "$1" | grep -Eiq '^[0-9A-Fa-f]{16}$'; }

normalize_fls() { printf '%s' "$1" | tr '[:lower:]' '[:upper:]' | tr -d '[:space:]'; }

postgres_running() { docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$POSTGRES_CONTAINER"; }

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
  if [ -f "$RUN_SERVER_SH" ] && grep -q "libdune_fls_gm_gate.so" "$RUN_SERVER_SH"; then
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
  # Confirm the preload is actually loaded by the live survival process.
  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$SURVIVAL_CONTAINER"; then
    local probe
    # Scan every DuneSandboxServer process for the preload rather than trusting
    # a single pid file: the launch wrapper chain means server_pid may point at
    # a helper that did not inherit LD_PRELOAD even while the game binary has it.
    probe="$(docker exec "$SURVIVAL_CONTAINER" sh -c '
      found=notloaded
      for c in /proc/[0-9]*/cmdline; do
        tr "\0" " " < "$c" 2>/dev/null | grep -q "DuneSandboxServer" || continue
        pid="$(printf "%s" "$c" | cut -d/ -f3)"
        if tr "\0" "\n" < "/proc/$pid/environ" 2>/dev/null | grep -Fq "libdune_fls_gm_gate.so"; then
          found=loaded; break
        fi
      done
      echo "$found"' 2>/dev/null || echo unknown)"
    live_loaded="$probe"
  fi
  local active=false
  { [ "$so_present" = true ] && [ "$ld_preload_line" = true ] && [ "$live_loaded" = "loaded" ]; } && active=true
  python3 - "$so_present" "$ld_preload_line" "$live_loaded" "$build_id" "$wl_count" "$vault" "$active" <<'PY'
import json, sys
so, ld, live, build, wl, vault, active = sys.argv[1:8]
print(json.dumps({
  "ok": True,
  "installed": so == "true",
  "preloadConfigured": ld == "true",
  "liveLoaded": live,            # loaded | notloaded | unknown
  "active": active == "true",
  "buildId": build or None,
  "whitelistCount": int(wl),
  "vaultPresent": vault == "true",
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
  whitelist_entries | grep -qx "$FLS" && whitelisted=true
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
  python3 - "$CLIENT_DIR" "$CLIENT_ZIP" <<'PY'
import json, os, sys
src, zip_path = sys.argv[1], sys.argv[2]
staged = os.path.isdir(src)
count = 0; total = 0; newest = 0.0
if staged:
    for root, _dirs, files in os.walk(src):
        for f in files:
            p = os.path.join(root, f)
            try:
                st = os.stat(p); count += 1; total += st.st_size; newest = max(newest, st.st_mtime)
            except OSError:
                pass
zip_ready = os.path.isfile(zip_path) and (not staged or os.stat(zip_path).st_mtime >= newest)
zip_bytes = os.path.getsize(zip_path) if os.path.isfile(zip_path) else 0
print(json.dumps({"ok": True, "staged": staged and count > 0, "fileCount": count,
  "bytes": total, "zipReady": zip_ready, "zipBytes": zip_bytes}, separators=(",", ":")))
PY
}

# ----------------------------------------------------------------------------
# pack: (re)build the client download archive from the staged payload.
# Rebuilds only when the source is newer than the archive. Pure python3 zipfile
# (the console image has no `zip` binary). Prints JSON with path + size.
#
# With GM_RELAY_INI in the environment (the console sets it per download: the
# address the package was downloaded from + that player's relay token), the
# archive gets that file as ue4ss/Mods/DuneDevModMenu/gm-relay.ini. One archive
# is kept per distinct ini (a hash in the name), so downloads through different
# addresses never share one; a gm-relay.ini staged in the payload is ignored.
# ----------------------------------------------------------------------------
cmd_pack() {
  [ -d "$CLIENT_DIR" ] || fail_json "No client payload is staged at $CLIENT_DIR."
  mkdir -p "$(dirname "$CLIENT_ZIP")"
  python3 - "$CLIENT_DIR" "$CLIENT_ZIP" <<'PY'
import glob, hashlib, json, os, sys, time, zipfile
src, out = sys.argv[1], sys.argv[2]
ini = os.environ.get("GM_RELAY_INI", "")
INI_ARC = "ue4ss/Mods/DuneDevModMenu/gm-relay.ini"
newest = 0.0; files = []
for root, _dirs, fnames in os.walk(src):
    for f in fnames:
        p = os.path.join(root, f)
        if os.path.relpath(p, src).replace(os.sep, "/") == INI_ARC or f.startswith(".gitignore"):
            continue
        try:
            newest = max(newest, os.stat(p).st_mtime); files.append(p)
        except OSError:
            pass
if not files:
    print(json.dumps({"ok": False, "error": "Client payload directory is empty."}, separators=(",", ":"))); sys.exit(0)
if ini:
    digest = hashlib.sha256(ini.encode("utf-8")).hexdigest()[:16]
    base, ext = os.path.splitext(out)
    out = f"{base}-{digest}{ext}"
    # Drop per-address archives nobody downloaded for a week.
    for old in glob.glob(f"{base}-*{ext}"):
        try:
            if old != out and time.time() - os.stat(old).st_mtime > 7 * 86400:
                os.remove(old)
        except OSError:
            pass
if os.path.isfile(out) and os.stat(out).st_mtime >= newest:
    print(json.dumps({"ok": True, "rebuilt": False, "path": out, "bytes": os.path.getsize(out), "fileCount": len(files), "relayConfig": bool(ini)}, separators=(",", ":"))); sys.exit(0)
tmp = out + ".tmp"
with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
    for p in sorted(files):
        z.write(p, os.path.relpath(p, src))
    if ini:
        z.writestr(INI_ARC, ini)
os.chmod(tmp, 0o600)
os.replace(tmp, out)
print(json.dumps({"ok": True, "rebuilt": True, "path": out, "bytes": os.path.getsize(out), "fileCount": len(files), "relayConfig": bool(ini)}, separators=(",", ":")))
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
