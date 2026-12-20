#!/usr/bin/env bash
# Guards for replacing the Dune Docker Console container (#1790).
#
# The Console runs with host networking and a restart policy, so every container
# built from a Console image competes for the one web port. A leftover rollback
# copy (an older image kept under another name, e.g. "<console>-prev") that still
# has a restart policy wins that race whenever the live container restarts: the
# old build then serves the site, the health check still answers 200, and the live
# container crash-loops with EADDRINUSE. These helpers (sourced by
# runtime/scripts/console.sh and runtime/scripts/self-update.sh):
#   - console_quiesce_leftovers: before replacing the live container, take every
#     other Console container out of the race (restart policy "no", stopped), or
#     refuse when that is not possible. The container is kept, not deleted.
#   - console_verify_answering_build: after the replacement, check that the build
#     answering the web port is the one just started (build id from /api/health)
#     and name the container that holds the port when it is not. /api/health only
#     answers whether the id the script sends matches; it never reveals the id.
#
# Docker, curl and sleep are looked up on PATH so tests can stub them.

CONSOLE_IMAGE_REPO="${CONSOLE_IMAGE_REPO:-redblink-dune-docker-console}"

# Prints "name|state|image|policy" for every container other than the live one that
# is a leftover competing for the Console's web port. A container is one only when
#   - its name is the live name plus a rollback suffix ("-prev", "-previous", "-old",
#     "-rollback", "-bak", "-backup", optionally followed by a number or "-", "_" or
#     "." and more), or
#   - it holds the same web port: its ADMIN_BIND_PORT environment equals <port>
#     (only when the port is given).
# Anything else is left alone, including a legitimate second Console instance on
# another port, the UI-triggered helpers, the backup, restart-schedule and ip-change
# helpers (they run the same image). Never listed either: a container that is a
# self-update helper (label io.github.red-blink.dune-selfhost.role=self-update-helper,
# or started with --rm, or named like one), and the container running this script
# ($HOSTNAME is its name or the start of its id), because stopping either would
# abort the very restart. A container that disappears while it is being looked at is
# skipped. Returns 2 (nothing printed) when the container list cannot be read, so a
# caller never mistakes "docker failed" for "no leftovers".
console_other_containers() {
  local live="$1" port="${2:-}" name state image info id policy autorm role envs tok cport suffix match listing
  listing="$(docker ps -a --format '{{.Names}}|{{.State}}|{{.Image}}' 2>/dev/null)" || return 2
  while IFS='|' read -r name state image; do
    [ -n "$name" ] && [ "$name" != "$live" ] || continue
    case "$name" in
      dune-console-self-update-*|dune-console-reload-*|dune-web-self-update-*) continue ;;
    esac
    match=0
    if [ "${name#"$live"-}" != "$name" ]; then
      suffix="${name#"$live"-}"
      case "$suffix" in
        prev|prev[-_.0-9]*|previous|previous[-_.0-9]*|old|old[-_.0-9]*|rollback|rollback[-_.0-9]*|bak|bak[-_.0-9]*|backup|backup[-_.0-9]*) match=1 ;;
      esac
    fi
    info="$(docker inspect --format '{{.Id}}|{{.HostConfig.RestartPolicy.Name}}|{{.HostConfig.AutoRemove}}|{{index .Config.Labels "io.github.red-blink.dune-selfhost.role"}}|{{range .Config.Env}}{{.}} {{end}}' "$name" 2>/dev/null)" || continue
    IFS='|' read -r id policy autorm role envs <<<"$info"
    if [ "$match" = 0 ] && [ -n "$port" ]; then
      cport=""
      for tok in $envs; do
        case "$tok" in ADMIN_BIND_PORT=*) cport="${tok#ADMIN_BIND_PORT=}" ;; esac
      done
      [ "$cport" = "$port" ] && match=1
    fi
    [ "$match" = 1 ] || continue
    [ "$role" = self-update-helper ] && continue
    [ "$autorm" = true ] && continue
    if [ -n "${HOSTNAME:-}" ]; then
      [ "$name" = "$HOSTNAME" ] && continue
      case "$id" in "$HOSTNAME"*) continue ;; esac
    fi
    printf '%s|%s|%s|%s\n' "$name" "$state" "$image" "${policy:-no}"
  done <<<"$listing"
  return 0
}

# Takes every leftover (see console_other_containers) that has a restart policy out
# of the race for the web port. A container with policy "no" is left alone. Returns 1
# (and says why) when one cannot be stopped or the container list cannot be read, so
# the caller must not go on. A container that disappears meanwhile (a helper that
# finished) is not an error.
console_quiesce_leftovers() {
  local live="$1" port="${2:-}" name state image policy failed=0 others
  if ! others="$(console_other_containers "$live" "$port")"; then
    echo "Refusing to replace the Console: the list of containers could not be read ('docker ps' failed), so a leftover copy that would take the web port cannot be ruled out." >&2
    return 1
  fi
  while IFS='|' read -r name state image policy; do
    [ -n "$name" ] || continue
    case "${policy:-no}" in no) continue ;; esac
    if ! docker update --restart=no "$name" >/dev/null 2>&1; then
      docker inspect "$name" >/dev/null 2>&1 || continue
      echo "Refusing to replace the Console: leftover container '$name' (image $image, $state) has restart policy '$policy' and it could not be turned off." >&2
      failed=1
      continue
    fi
    case "$state" in
      running|restarting|paused)
        if ! docker stop "$name" >/dev/null 2>&1; then
          docker inspect "$name" >/dev/null 2>&1 || continue
          echo "Refusing to replace the Console: leftover container '$name' (image $image) is $state and could not be stopped; it would take the web port from the new build." >&2
          failed=1
          continue
        fi
        ;;
    esac
    echo "Stopped leftover Console container '$name' (image $image, was $state, restart policy '$policy') so it cannot take the web port; its restart policy is now 'no'. It is kept as a rollback copy: remove it with 'docker rm $name' when it is no longer needed."
  done <<<"$others"
  return "$failed"
}

# The build id the Console reports is the first 16 hex digits of the sha256 of its
# index.html (readConsoleBuildId in console/api/src/config.js). Read it from the
# freshly started container's own files.
console_expected_build_id() {
  local service="$1" digest="" try=0
  local attempts="${DUNE_CONSOLE_BUILD_ID_ATTEMPTS:-5}" interval="${DUNE_CONSOLE_VERIFY_INTERVAL:-2}"
  # docker exec fails while the container is still starting or restarting (a crash
  # loop), so ask a few times before giving up.
  while :; do
    digest="$(docker exec "$service" sh -c 'sha256sum "${ADMIN_STATIC_DIR:-/app/web-dist}/index.html"' 2>/dev/null | awk '{print $1; exit}' || true)"
    [ -n "$digest" ] && break
    try=$((try + 1))
    [ "$try" -ge "$attempts" ] && break
    sleep "$interval"
  done
  [ -n "$digest" ] && printf '%s' "${digest:0:16}"
  return 0
}

# Prints the body of /api/health?build=<expected> from the first reachable address,
# or nothing. The route answers {"ok":true,"match":true|false} and never names a
# build id (it is unauthenticated); an older build ignores the query and answers
# without "match".
console_health_body() {
  local port="$1" build="$3" host
  for host in 127.0.0.1 "${2:-}"; do
    [ -n "$host" ] || continue
    if command -v curl >/dev/null 2>&1; then
      curl -fsS --max-time 3 "http://$host:$port/api/health?build=$build" 2>/dev/null && return 0
    elif command -v wget >/dev/null 2>&1; then
      wget -qO- --timeout=3 "http://$host:$port/api/health?build=$build" 2>/dev/null && return 0
    fi
  done
  return 1
}

# console_verify_answering_build <live container> <port> [extra host]
# Returns 0 when the build answering the port is the new one, 1 when the answer says
# it is another build ("match":false; message on stderr names the likely holders),
# 2 when the check could not be made (warning only): nothing answered, the new build
# id could not be read, or the answer has no "match" field. The last case is a
# correct container running an image built before this check existed (for example
# `dune console reload`, which does not rebuild the image): it is unknown, not
# wrong. A present-but-false match always fails.
console_verify_answering_build() {
  local service="$1" port="$2" extra_host="${3:-}"
  local attempts="${DUNE_CONSOLE_VERIFY_ATTEMPTS:-45}" interval="${DUNE_CONSOLE_VERIFY_INTERVAL:-2}"
  local tried=0 expected body answered=0 unknown=0 mismatch=0 holders
  expected="$(console_expected_build_id "$service")"
  if [ -z "$expected" ]; then
    echo "Warning: could not read the build id of the new Console container, so the answering build was not checked. Check 'dune console status' and 'docker logs $service'." >&2
    return 2
  fi
  while :; do
    body="$(console_health_body "$port" "$extra_host" "$expected" || true)"
    if [ -n "$body" ]; then
      answered=1
      case "$body" in
        *'"match":true'*|*'"match": true'*)
          echo "Console on port $port is answering with the build just started (container $service)."
          return 0 ;;
        *'"match":false'*|*'"match": false'*) mismatch=1 ;;
        *) unknown=1 ;;
      esac
    fi
    tried=$((tried + 1))
    [ "$tried" -ge "$attempts" ] && break
    sleep "$interval"
  done
  if [ "$answered" = 1 ]; then
    holders="$(console_other_containers "$service" "$port" 2>/dev/null | awk -F'|' '$2 == "running" || $2 == "restarting" { printf " %s", $1 }' || true)"
    if [ "$mismatch" = 1 ]; then
      {
        echo "The Console on port $port is answering with a different build, not the build just started ($expected)."
        if [ -n "$holders" ]; then
          echo "Another Console container is probably holding the port:${holders}. Stop it ('docker stop <name>') and run 'dune console reload'."
        else
          echo "No other Console container is running, so another process may be holding the port. Check with 'ss -ltnp' and stop it, then run 'dune console reload'."
        fi
      } >&2
      return 1
    fi
    {
      echo "Warning: the Console on port $port answered but cannot confirm its build (the answer has no build match; an image built before this check does that), so the answering build was not confirmed."
      [ -n "$holders" ] && echo "If it is the wrong build, another Console container may be holding the port:${holders}."
    } >&2
    return 2
  fi
  echo "Warning: the Console did not answer on port $port after $attempts checks, so the answering build was not confirmed. Check 'dune console status' and 'docker logs $service'." >&2
  return 2
}

# console_finish_verify <live container> <port> <port known: 1|0> [extra host]
# For callers that must not fail a good replacement on a guess: a mismatch (1) is
# an error only when the port is known; on a guessed port it is a warning, because
# another service may own that port while the new Console answers on its real one.
console_finish_verify() {
  local service="$1" port="$2" known="$3" rc=0
  console_verify_answering_build "$service" "$port" "${4:-}" || rc=$?
  if [ "$rc" -eq 1 ] && [ "$known" != 1 ]; then
    echo "Warning: the web port was not configured, so $port was only a guess; the answering build was not treated as an error. Check 'dune console status'." >&2
    return 0
  fi
  [ "$rc" -eq 1 ] && return 1
  return 0
}
