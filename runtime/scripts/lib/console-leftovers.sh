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
#     and name the container that holds the port when it is not.
#
# Docker, curl and sleep are looked up on PATH so tests can stub them.

CONSOLE_IMAGE_REPO="${CONSOLE_IMAGE_REPO:-redblink-dune-docker-console}"

# Prints "name|state|image" for every container other than the live one that is a
# Console container: its name starts with the live name, or its image is a Console
# image. The self-update helper container (--rm, shares the image) is not one.
console_other_containers() {
  local live="$1"
  docker ps -a --format '{{.Names}}|{{.State}}|{{.Image}}' 2>/dev/null | awk -F'|' -v live="$live" -v repo="$CONSOLE_IMAGE_REPO" '
    $1 == "" || $1 == live { next }
    $1 ~ /^dune-console-self-update-/ { next }
    index($1, live) == 1 || index($3, repo) == 1 { print }
  '
}

# Takes every other Console container out of the race for the web port. Returns 1
# (and says why) when one cannot be stopped, so the caller must not go on.
console_quiesce_leftovers() {
  local live="$1" name state image policy failed=0
  while IFS='|' read -r name state image; do
    [ -n "$name" ] || continue
    policy="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$name" 2>/dev/null || true)"
    case "$state" in
      running|restarting|paused) ;;
      *) case "${policy:-no}" in no|"") continue ;; esac ;;
    esac
    if ! docker update --restart=no "$name" >/dev/null 2>&1; then
      echo "Refusing to replace the Console: leftover container '$name' (image $image, $state) has restart policy '${policy:-unknown}' and it could not be turned off." >&2
      failed=1
      continue
    fi
    case "$state" in
      running|restarting|paused)
        if ! docker stop "$name" >/dev/null 2>&1; then
          echo "Refusing to replace the Console: leftover container '$name' (image $image) is $state and could not be stopped; it would take the web port from the new build." >&2
          failed=1
          continue
        fi
        ;;
    esac
    echo "Stopped leftover Console container '$name' (image $image, was $state, restart policy '${policy:-unknown}') so it cannot take the web port; its restart policy is now 'no'. It is kept as a rollback copy: remove it with 'docker rm $name' when it is no longer needed."
  done < <(console_other_containers "$live")
  return "$failed"
}

# The build id the Console reports is the first 16 hex digits of the sha256 of its
# index.html (readConsoleBuildId in console/api/src/config.js). Read it from the
# freshly started container's own files.
console_expected_build_id() {
  local service="$1" digest
  digest="$(docker exec "$service" sh -c 'sha256sum "${ADMIN_STATIC_DIR:-/app/web-dist}/index.html"' 2>/dev/null | awk '{print $1; exit}' || true)"
  [ -n "$digest" ] && printf '%s' "${digest:0:16}"
}

# Prints the body of /api/health from the first reachable address, or nothing.
console_health_body() {
  local port="$1" host
  for host in 127.0.0.1 "${2:-}"; do
    [ -n "$host" ] || continue
    if command -v curl >/dev/null 2>&1; then
      curl -fsS --max-time 3 "http://$host:$port/api/health" 2>/dev/null && return 0
    elif command -v wget >/dev/null 2>&1; then
      wget -qO- --timeout=3 "http://$host:$port/api/health" 2>/dev/null && return 0
    fi
  done
  return 1
}

# console_verify_answering_build <live container> <port> [extra host]
# Returns 0 when the build answering the port is the new one, 1 when another build
# answers (message on stderr names the likely holders), 2 when nothing answered or
# the new build id could not be read (warning only: nothing is served silently).
console_verify_answering_build() {
  local service="$1" port="$2" extra_host="${3:-}"
  local attempts="${DUNE_CONSOLE_VERIFY_ATTEMPTS:-45}" interval="${DUNE_CONSOLE_VERIFY_INTERVAL:-2}"
  local tried=0 expected body got="" answered=0 holders
  expected="$(console_expected_build_id "$service")"
  if [ -z "$expected" ]; then
    echo "Warning: could not read the build id of the new Console container, so the answering build was not checked." >&2
    return 2
  fi
  while :; do
    body="$(console_health_body "$port" "$extra_host" || true)"
    if [ -n "$body" ]; then
      answered=1
      got="$(printf '%s' "$body" | sed -n 's/.*"buildId" *: *"\([^"]*\)".*/\1/p')"
      if [ "$got" = "$expected" ]; then
        echo "Console on port $port is answering with build $got (container $service)."
        return 0
      fi
    fi
    tried=$((tried + 1))
    [ "$tried" -ge "$attempts" ] && break
    sleep "$interval"
  done
  if [ "$answered" = 1 ]; then
    holders="$(console_other_containers "$service" | awk -F'|' '$2 == "running" || $2 == "restarting" { printf " %s", $1 }')"
    {
      echo "The Console on port $port is answering with build '${got:-unknown (older build without a build id)}', not the build just started ($expected)."
      if [ -n "$holders" ]; then
        echo "Another Console container is probably holding the port:${holders}. Stop it ('docker stop <name>') and run 'dune console reload'."
      else
        echo "No other Console container is running, so another process may be holding the port. Check with 'ss -ltnp' and stop it, then run 'dune console reload'."
      fi
    } >&2
    return 1
  fi
  echo "Warning: the Console did not answer on port $port after $attempts checks, so the answering build was not confirmed. Check 'dune console status' and 'docker logs $service'." >&2
  return 2
}
