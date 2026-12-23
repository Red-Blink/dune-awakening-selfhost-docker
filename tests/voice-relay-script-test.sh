#!/usr/bin/env bash
# voice-relay.sh against a Docker mock: settings, the signed-token library and its hints file,
# pause/resume, BattlEye, the Director restart stamp, and the start-director mount block.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/runtime" "$work/bin" "$work/runtime/director/config" "$work/runtime/generated"
cp -R "$repo_root/runtime/scripts" "$work/runtime/"
cp -R "$repo_root/runtime/voice-relay" "$work/runtime/"
cp "$repo_root/docker-compose.voice-relay.yml" "$work/"

calls="$work/docker-calls"
: >"$calls"
cat >"$work/bin/docker" <<'MOCK'
#!/bin/sh
echo "docker $*" >>"$MOCK_CALLS"
case "$1" in
  ps)
    if [ -e "$MOCK_DIR/running" ]; then echo dune-voice-relay; fi
    if [ -e "$MOCK_DIR/feed" ]; then echo dune-voice-presence; fi
    if [ -e "$MOCK_DIR/director-up" ]; then echo dune-director; fi ;;
  inspect)
    case " $* " in
      *" dune-director "*) cat "$MOCK_DIR/director-mounts" 2>/dev/null ;;
      *Container:*) echo "Container: running (healthy)" ;;
      *) echo healthy ;;
    esac ;;
  exec)
    case " $* " in
      *" -fingerprint "*) echo 0123456789abcdef0123456789abcdef ;;
    esac ;;
  compose)
    case " $* " in
      *" build dune-voice-presence "*) [ ! -e "$MOCK_DIR/feed-build-fails" ] || exit 1 ;;
      *" up "*" dune-voice-presence "*)
        [ ! -e "$MOCK_DIR/feed-fails" ] || exit 1
        # Bind mounts must exist already: Docker would create them as root.
        [ -d runtime/generated/voice-presence ] && [ -d runtime/generated/voice-moderation ] || exit 9
        echo "pass=$VOICE_PRESENCE_DB_PASSWORD port=$VOICE_PRESENCE_DB_PORT" >"$MOCK_DIR/feed" ;;
      *" up "*) : >"$MOCK_DIR/running" ;;
      *" down "*) rm -f "$MOCK_DIR/running" "$MOCK_DIR/feed" ;;
    esac ;;
  create) echo mockcid ;;
  cp) printf 'LIB-%s' "$(cat "$MOCK_DIR/lib-version")" >"$3" ;;
esac
exit 0
MOCK
chmod +x "$work/bin/docker"
# Reports the ports listed in the mock file as listening.
cat >"$work/bin/ss" <<'MOCK'
#!/bin/sh
cat "$MOCK_DIR/listening" 2>/dev/null || true
MOCK
chmod +x "$work/bin/ss"
echo 1 >"$work/lib-version"
export MOCK_CALLS="$calls" MOCK_DIR="$work" PATH="$work/bin:$PATH"

vr() { (cd "$work" && bash runtime/scripts/voice-relay.sh "$@"); }
conf="$work/runtime/generated/voice-auth/conf/token.conf"
lib="$work/runtime/generated/voice-auth/libAuthbuffer.so"
env_file="$work/runtime/generated/voice-relay.env"
stamp="$work/runtime/generated/voice-relay.director-stamp"
age_stamp() { touch -t 200001010000 "$stamp"; }
stamp_touched() { [ "$(mtime "$stamp")" -gt 1000000000 ]; }

# Fresh install: disabled.
# (Status is captured first: with pipefail, grep -q closing the pipe early fails the pipeline.)
grep -Fq 'Enabled: false' <<<"$(vr status)" || fail "fresh status is not disabled"

# Enable: builds, installs the library, writes the hints, and asks for a Director restart.
out="$(vr enable)"
grep -Fq 'DUNE_VOICE_RELAY_ENABLED=true' "$env_file" || fail "enable did not persist the choice"
[ "$(mode "$env_file")" = 600 ] || fail "env file is not private"
grep -Fq 'compose -f docker-compose.voice-relay.yml build dune-voice-relay' "$calls" || fail "image was not built"
grep -Fq 'up -d --force-recreate' "$calls" || fail "relay was not started"
[ "$(cat "$lib")" = LIB-1 ] || fail "library not copied out of the image"
[ "$(mode "$lib")" = 644 ] && [ "$(mode "$conf")" = 644 ] || fail "library or hints file not world-readable"
[ "$(cat "$conf")" = "$(printf 'port=19790\nmax_range=10000\nbitrate=24000\nenabled=1')" ] || fail "token.conf: $(cat "$conf")"
grep -Fq 'Next: restart the Director so it issues signed voice tokens' <<<"$out" || fail "enable did not ask for a Director restart"
[ -e "$stamp" ] || fail "no Director restart stamp"

# Bitrate reaches the hints live; the token lifetime needs a Director restart.
age_stamp
vr enable --bitrate 32000 >/dev/null
grep -qx 'bitrate=32000' "$conf" || fail "bitrate not in token.conf"
if stamp_touched; then fail "a bitrate change asked for a Director restart"; fi
vr enable --token-ttl 12 >/dev/null
stamp_touched || fail "a token lifetime change did not ask for a Director restart"
grep -qx 'VOICE_TOKEN_TTL_HOURS=12' "$env_file" || fail "token lifetime not saved"

# A changed library asks for a restart; an unchanged one doesn't.
age_stamp
vr reconcile >/dev/null
if stamp_touched; then fail "the same library asked for a Director restart"; fi
echo 2 >"$work/lib-version"
vr reconcile >/dev/null
stamp_touched || fail "a new library did not ask for a Director restart"
[ "$(cat "$lib")" = LIB-2 ] || fail "new library not installed"

# Host and minimum version hints; auto/none clear them.
vr enable --public-host voice.example.net --min-shim 3 >/dev/null
grep -qx 'host=voice.example.net' "$conf" && grep -qx 'min_shim=3' "$conf" || fail "host/min_shim not written"
vr enable --public-host auto --min-shim none >/dev/null
if grep -q '^host=\|^min_shim=' "$conf"; then fail "auto/none did not clear the hints"; fi

# Bad values are refused (exit 2) and leave the settings alone.
for args in "--public-host bad_host!" "--token-ttl 200" "--bitrate 8000" "--min-shim 0" "--max-range 999"; do
  set +e
  # shellcheck disable=SC2086
  vr enable $args >/dev/null 2>&1
  rc=$?
  set -e
  [ "$rc" = 2 ] || fail "enable $args: exit $rc, want 2"
done
grep -qx 'VOICE_TOKEN_TTL_HOURS=12' "$env_file" || fail "a refused change rewrote the settings"

# Pause and resume: no Director restart, the hints say voice is off.
age_stamp
vr pause >/dev/null
grep -qx 'enabled=0' "$conf" || fail "pause did not turn the hint off"
[ ! -e "$work/running" ] || fail "pause left the relay running"
grep -Fq 'Paused: yes' <<<"$(vr status)" || fail "status does not show Paused"
: >"$calls"
vr reconcile >/dev/null
if grep -Fq ' up -d' "$calls"; then fail "reconcile started a paused relay"; fi
vr resume >/dev/null
grep -qx 'enabled=1' "$conf" || fail "resume did not turn the hint on"
[ -e "$work/running" ] || fail "resume did not start the relay"
if stamp_touched; then fail "pause/resume asked for a Director restart"; fi

# configure changes settings without resuming a paused relay; rotate-key doesn't start it either.
vr pause >/dev/null
: >"$calls"
out="$(vr configure --max-range 12000)"
grep -qx 'VOICE_RELAY_MAX_RANGE=12000' "$env_file" || fail "configure did not save the range"
grep -qx 'VOICE_RELAY_PAUSED=true' "$env_file" || fail "configure resumed a paused relay"
grep -qx 'enabled=0' "$conf" && grep -qx 'max_range=12000' "$conf" || fail "configure: wrong hints while paused"
grep -Fq 'when it starts' <<<"$out" || fail "configure did not say the relay stays stopped"
: >"$work/director-up"
vr rotate-key >/dev/null
[ ! -e "$work/running" ] || fail "rotate-key started a paused relay"
if grep -Fq ' up -d' "$calls"; then fail "a paused relay was started"; fi

# Not paused: configure and rotate-key follow the battlegroup (the Director), not just "enabled".
vr resume >/dev/null
vr stop
rm "$work/director-up"
vr configure --max-range 13000 >/dev/null
vr rotate-key >/dev/null
[ ! -e "$work/running" ] || fail "a settings change started the relay with the battlegroup stopped"
: >"$work/director-up"
vr configure --max-range 10000 >/dev/null
[ -e "$work/running" ] || fail "configure did not start the relay while the battlegroup runs"
vr stop
vr rotate-key >/dev/null
[ -e "$work/running" ] || fail "rotate-key did not start the relay while the battlegroup runs"
# BattlEye on: rotate-key doesn't bring a stopped relay back, but a running one gets the new key.
printf 'BattlEye.Enabled=True\n' >"$work/runtime/generated/gameplay-profile.ini"
: >"$calls"
vr rotate-key >/dev/null
grep -Fq 'up -d --force-recreate' "$calls" || fail "a running relay kept the old key"
vr stop
vr rotate-key >/dev/null
[ ! -e "$work/running" ] || fail "rotate-key started the relay with BattlEye on"
rm "$work/runtime/generated/gameplay-profile.ini"
vr enable >/dev/null

# A running relay may keep its own port, but not move to one something else uses.
printf 'UNCONN 0 0 0.0.0.0:19790 0.0.0.0:*\nUNCONN 0 0 0.0.0.0:19999 0.0.0.0:*\n' >"$work/listening"
vr configure --port 19790 >/dev/null || fail "configure refused the relay's own port"
set +e
vr configure --port 19999 >/dev/null 2>&1
rc=$?
set -e
[ "$rc" = 2 ] || fail "configure to a used port: exit $rc, want 2"
grep -qx 'VOICE_RELAY_PORT=19790' "$env_file" || fail "a refused port was saved"
[ -e "$work/running" ] || fail "a refused port stopped the relay"
rm "$work/listening"

# prepare (every Director start): nothing while the sources match the library, a rebuild and a
# recreate of a running relay after an update, and never a start.
: >"$calls"
vr prepare >/dev/null
if grep -Fq ' build ' "$calls"; then fail "prepare rebuilt an up-to-date library"; fi
echo "// update" >>"$work/runtime/voice-relay/version.go"
echo 3 >"$work/lib-version"
vr prepare >/dev/null
[ "$(cat "$lib")" = LIB-3 ] || fail "prepare did not install the updated library"
grep -Fq ' up -d' "$calls" || fail "prepare left a running relay on the old build"
vr stop
echo "// update" >>"$work/runtime/voice-relay/version.go"
: >"$calls"
vr prepare >/dev/null
grep -Fq ' build ' "$calls" || fail "prepare skipped an update while the relay is stopped"
if grep -Fq ' up -d' "$calls"; then fail "prepare started a stopped relay"; fi
vr enable >/dev/null

# The lock: readable by others, usable read-only, never waited on for long by stop.
lock="$work/runtime/generated/voice-relay.lock"
[ "$(mode "$lock")" = 644 ] || fail "lock file mode: $(mode "$lock")"
if [ "$(id -u)" = 0 ] && command -v setpriv >/dev/null 2>&1; then
  # The bug: root creates the lock first, then the owner's own runs fail.
  owned="$work/owned"
  mkdir -p "$owned"
  cp -R "$work/runtime" "$work/docker-compose.voice-relay.yml" "$owned/"
  rm -f "$owned/runtime/generated/voice-relay.lock"
  chmod 755 "$work"
  chown -R 1234:1234 "$owned"
  (cd "$owned" && bash runtime/scripts/voice-relay.sh reconcile >/dev/null)
  [ "$(stat -c %u "$owned/runtime/generated/voice-relay.lock")" = 1234 ] || fail "root kept the lock file"
  chown 0:0 "$owned/runtime/generated/voice-relay.lock"
  chmod 666 "$calls"
  (cd "$owned" && MOCK_DIR="$owned" setpriv --reuid 1234 --regid 1234 --clear-groups bash runtime/scripts/voice-relay.sh token-conf >/dev/null) ||
    fail "a root-owned lock locked the owner out"
  (cd "$owned" && env -u DUNE_HOST_UID -u DUNE_HOST_GID bash runtime/scripts/voice-relay.sh rotate-key >/dev/null)
  [ "$(stat -c %u "$owned/runtime/secrets/gme-appkey.txt")" = 1234 ] || fail "root kept the AppKey"
  [ "$(stat -c %u "$owned/runtime/generated/voice-auth/libAuthbuffer.so")" = 1234 ] || fail "root kept the library"
fi
if command -v flock >/dev/null 2>&1; then
  flock "$lock" sleep 25 &
  holder=$!
  sleep 1
  started="$(date +%s)"
  vr stop 2>/dev/null
  [ "$(($(date +%s) - started))" -lt 20 ] || fail "stop waited for a running change"
  [ ! -e "$work/running" ] || fail "stop left the relay running"
  kill "$holder" 2>/dev/null || true
  wait "$holder" 2>/dev/null || true
  vr enable >/dev/null
fi

# The presence feed runs with the relay, with the game database's settings.
presence="$work/runtime/generated/voice-presence"
moderation="$work/runtime/generated/voice-moderation"
grep -qx 'pass=dune port=15432' "$work/feed" || fail "feed settings: $(cat "$work/feed")"
[ "$(mode "$presence")" = 700 ] && [ "$(mode "$moderation")" = 700 ] || fail "presence directories aren't private"
# Quoted, with characters the shell and Compose treat specially.
printf "DUNE_DB_PASSWORD='p\$x \"y\"'\nPOSTGRES_PORT=15999\nVOICE_RELAY_PORT=1\n" >"$work/.env"
vr reconcile >/dev/null
grep -qxF 'pass=p$x "y" port=15999' "$work/feed" || fail "feed settings from .env: $(cat "$work/feed")"
rm "$work/.env"
vr reconcile >/dev/null
grep -Fq 'Presence: starting' <<<"$(vr status)" || fail "status before the first read"
printf 'DVP1\t%s\n' "$(date +%s)" >"$presence/state.tsv"
grep -Fxq 'Presence: live' <<<"$(vr status)" || fail "status doesn't show a live feed"
printf 'DVP1\t%s\n' "$(($(date +%s) - 100))" >"$presence/state.tsv"
grep -Fq 'Presence: stale (last read the database 10' <<<"$(vr status)" || fail "status doesn't show a stale feed"
rm "$work/feed"
grep -Fq 'Presence: stopped' <<<"$(vr status)" || fail "status doesn't show a stopped feed"
# Voice doesn't depend on it: a feed that can't be built or started only warns.
: >"$work/feed-fails"
out="$(vr enable 2>&1)" || fail "a feed failure stopped the relay"
grep -Fq "presence feed did not start" <<<"$out" || fail "no feed warning: $out"
rm "$work/feed-fails"
: >"$work/feed-build-fails"
echo "// update" >>"$work/runtime/voice-relay/version.go"
vr prepare >/dev/null 2>&1 || fail "a feed build failure stopped prepare"
rm "$work/feed-build-fails"
: >"$calls"
vr prepare >/dev/null
grep -Fq 'build dune-voice-presence' "$calls" || fail "a failed feed build isn't tried again"
[ -e "$work/feed" ] || fail "prepare left the feed stopped"
vr pause >/dev/null
[ ! -e "$work/feed" ] || fail "pause left the feed running"
vr resume >/dev/null

# kicked: one private line per kick, FLS IDs upper-cased, nothing else accepted.
vr kicked aaaaaaaaaaaaaaa1
vr kicked all
[ "$(cut -f1 "$moderation/kicks.tsv" | tr '\n' ' ')" = 'AAAAAAAAAAAAAAA1 * ' ] || fail "kicks: $(cat "$moderation/kicks.tsv")"
[ "$(($(date +%s) - $(sed -n '1s/.*\t//p' "$moderation/kicks.tsv")))" -lt 10 ] || fail "kick time"
[ "$(mode "$moderation/kicks.tsv")" = 600 ] || fail "kicks file isn't private"
for bad in "" "10005" "../../etc/passwd" "AAAAAAAAAAAAAAA1 x" "$(printf 'AAAAAAAAAAAAAAA1\tx')" "$(printf 'AAAAAAAAAAAAAAA1\n*')"; do
  if vr kicked "$bad" >/dev/null 2>&1; then fail "kicked accepted: $bad"; fi
done
[ "$(wc -l <"$moderation/kicks.tsv")" = 2 ] || fail "a refused kick was recorded"
# Old ones are dropped once there are many; recent ones stay.
for i in $(seq 1 600); do printf 'BBBBBBBBBBBBBBB2\t%s\n' "$(($(date +%s) - 700000))"; done >>"$moderation/kicks.tsv"
vr kicked CCCCCCCCCCCCCCC3
[ "$(cut -f1 "$moderation/kicks.tsv" | tr '\n' ' ')" = 'AAAAAAAAAAAAAAA1 * CCCCCCCCCCCCCCC3 ' ] || fail "pruned kicks: $(cut -f1 "$moderation/kicks.tsv" | sort | uniq -c)"
# Never held up by a long change, and refused through a link.
if command -v flock >/dev/null 2>&1; then
  flock "$lock" sleep 20 &
  holder=$!
  sleep 1
  started="$(date +%s)"
  vr kicked DDDDDDDDDDDDDDD4
  [ "$(($(date +%s) - started))" -lt 8 ] || fail "a kick waited for a running change"
  grep -q '^DDDDDDDDDDDDDDD4' "$moderation/kicks.tsv" || fail "a kick during a change was lost"
  kill "$holder" 2>/dev/null || true
  wait "$holder" 2>/dev/null || true
fi
mv "$moderation/kicks.tsv" "$work/kicks.bak"
ln -s "$work/elsewhere-kicks" "$moderation/kicks.tsv"
if vr kicked all >/dev/null 2>&1; then fail "kicked followed a link"; fi
[ ! -e "$work/elsewhere-kicks" ] || fail "kicked wrote through a link"
rm "$moderation/kicks.tsv"
mv "$work/kicks.bak" "$moderation/kicks.tsv"

# dune admin kick: only a published kick ends the voice login, and a voice problem never fails it.
hook="$work/kick-hook.sh"
{
  echo 'set -euo pipefail'
  sed -n '/^kick_command() {$/,/^}$/p' "$repo_root/runtime/scripts/admin-tools.sh"
  cat <<'STUBS'
ADMIN_COMMAND_PATH=test
resolve_player_id() { printf '%s' "$1"; }
redact_fls() { printf 'redacted'; }
player_status_for_fls() { printf 'Online|Survival_1'; }
build_kick_json() { printf '{"PlayerId":"%s"}' "$1"; }
audit_admin_action() { :; }
publish_inner_json() { return "$PUBLISH_RC"; }
kick_command "$@"
STUBS
} >"$hook"
[ "$(wc -l <"$hook")" -gt 60 ] || fail "could not extract kick_command"
kick() { (cd "$work" && PUBLISH_RC="$1" bash "$hook" "${@:2}" 2>&1); }
: >"$moderation/kicks.tsv"
kick 0 EEEEEEEEEEEEEEE5 --yes --dry-run >/dev/null
if kick 1 EEEEEEEEEEEEEEE5 --yes >/dev/null; then fail "a failed publish succeeded"; fi
[ ! -s "$moderation/kicks.tsv" ] || fail "a dry run or failed kick ended a voice login"
kick 0 EEEEEEEEEEEEEEE5 --yes >/dev/null
kick 0 --all-online --yes >/dev/null
[ "$(cut -f1 "$moderation/kicks.tsv" | tr '\n' ' ')" = 'EEEEEEEEEEEEEEE5 * ' ] || fail "kick hook: $(cat "$moderation/kicks.tsv")"
out="$(kick 0 not-an-fls-id --yes)" || fail "a voice problem failed the kick"
grep -Fq 'voice login could not be ended' <<<"$out" || fail "no warning: $out"

# Status reports whether the running Director loads the library.
printf '[GmeSettings]\nGmeAppId=1\n' >"$work/runtime/director/config/director_config.ini"
: >"$work/director-mounts"
grep -Fq 'issues unsigned voice tokens' <<<"$(vr status)" || fail "status missed an unsigned Director"
printf '/run/dune-voice\n/Tools/Battlegroups/Director/BattlegroupDirector/libAuthbuffer.so\n' >"$work/director-mounts"
grep -Fq 'issues signed voice tokens (valid 12 h)' <<<"$(vr status)" || fail "status missed a signed Director"

# BattlEye: enable is refused (exit 3); guard stops the relay and turns the hint off.
printf '[Engine:ConsoleVariables]\nBattlEye.Enabled=True ; set by admin\n' >"$work/runtime/generated/gameplay-profile.ini"
set +e
vr enable >/dev/null 2>&1
rc=$?
set -e
[ "$rc" = 3 ] || fail "enable with BattlEye on: exit $rc, want 3"
vr guard 2>/dev/null
grep -qx 'enabled=0' "$conf" || fail "BattlEye stop left the hint on"
grep -qx 'VOICE_RELAY_STOPPED_REASON=battleye' "$env_file" || fail "BattlEye stop not recorded"
rm "$work/runtime/generated/gameplay-profile.ini"
vr enable >/dev/null

# The env file is read as data, never run.
printf 'DUNE_VOICE_RELAY_ENABLED=true\nVOICE_RELAY_PORT=19790;touch %s/pwned1\nVOICE_RELAY_PUBLIC_HOST=$(touch %s/pwned2)\n' \
  "$work" "$work" >"$env_file"
vr status >/dev/null 2>&1 || true
vr token-conf >/dev/null 2>&1 || true
if ls "$work"/pwned* >/dev/null 2>&1; then fail "env file content was executed"; fi
vr enable >/dev/null

# A symlinked hints directory is refused.
mv "$work/runtime/generated/voice-auth/conf" "$work/conf.bak"
mkdir "$work/elsewhere"
ln -s "$work/elsewhere" "$work/runtime/generated/voice-auth/conf"
if vr token-conf >/dev/null 2>&1; then fail "token-conf followed a symlinked directory"; fi
[ ! -e "$work/elsewhere/token.conf" ] || fail "token.conf written through a symlink"
rm "$work/runtime/generated/voice-auth/conf"
mv "$work/conf.bak" "$work/runtime/generated/voice-auth/conf"

# start-director.sh mounts the library and the hints directory (read-only) when enabled.
block="$work/mounts.sh"
{
  echo 'host_path() { printf "%s" "$1"; }'
  echo 'voice_relay_enabled=true'
  sed -n '/^voice_auth_args=()$/,/^fi$/p' "$repo_root/runtime/scripts/start-director.sh"
  echo 'printf "%s\n" "${voice_auth_args[@]}"'
} >"$block"
[ "$(wc -l <"$block")" -gt 10 ] || fail "could not extract the start-director mount block"
mounts="$(cd "$work" && bash "$block")"
grep -Fq "voice-auth/libAuthbuffer.so:/Tools/Battlegroups/Director/BattlegroupDirector/libAuthbuffer.so:ro" <<<"$mounts" ||
  fail "library not mounted: $mounts"
grep -Fq "voice-auth/conf:/run/dune-voice:ro" <<<"$mounts" || fail "hints directory not mounted: $mounts"
grep -Fq "VOICE_TOKEN_TTL_HOURS=" <<<"$mounts" || fail "token lifetime not passed: $mounts"
mv "$lib" "$work/lib.bak"
out="$(cd "$work" && bash "$block" 2>&1)"
grep -Fq 'voice token library is missing' <<<"$out" || fail "missing library: no warning"
if grep -Fq '/run/dune-voice' <<<"$out"; then fail "missing library: mounts were still added"; fi
mv "$work/lib.bak" "$lib"

# status.sh lists the relay while it is on, but not while it is paused.
listed() {
  local out
  out="$(cd "$work" && bash -c '
    container_rows=""
    container_status() { echo "missing"; }
    '"$(sed -n '/^voice_relay_enabled=false$/,/^if \[ "\$voice_relay_enabled" = true \]; then$/p' "$repo_root/runtime/scripts/status.sh" | sed '$d')"'
    echo "$voice_relay_enabled"')"
  [ "$out" = true ]
}
listed || fail "status.sh doesn't list an enabled relay"
vr pause >/dev/null
if listed; then fail "status.sh lists a paused relay as a fault"; fi
vr resume >/dev/null

# Disable: stops, removes the image, turns the hint off.
: >"$calls"
vr disable >/dev/null
grep -qx 'enabled=0' "$conf" || fail "disable left the hint on"
grep -Fq ' down ' "$calls" || fail "disable did not stop the relay"
grep -Fq 'image rm dune-voice-relay:dev dune-voice-presence:dev' "$calls" || fail "disable did not remove the image"
# Off: the Director-start hooks do nothing, and don't even take the lock.
rm -f "$lock"
: >"$calls"
vr guard
vr prepare
vr kicked all
[ ! -e "$lock" ] && [ ! -s "$calls" ] || fail "a Director start touched a relay that is off"
if ls "$work/runtime/generated/voice-auth/conf" | grep -q 'token.conf\.'; then fail "temporary hints files left behind"; fi

echo "voice-relay.sh tests passed"
