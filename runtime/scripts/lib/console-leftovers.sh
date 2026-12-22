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
# is a leftover competing for the Console's web port. First of all, a container must be
# part of THIS deployment and compete for the real host binding:
#   - it is never one when it carries a Docker Compose project label that differs from
#     the live container's (a separate Compose deployment that happens to use the same
#     image and internal port is not ours, whatever its network). The live project is
#     the live container's own label, or the optional third argument when the live
#     container does not exist yet. A container with no project label at all (a copy
#     started with 'docker run', or renamed from one) can be ours and is judged below;
#   - it must compete for the host's web port: it uses host networking (the Console's
#     own compose file does), or it publishes that host port. A container on another
#     Docker network that does not publish the port cannot take it, so it is left alone;
#   - a container without a project label that is only matched by a rollback name must
#     share the live container's network mode.
# Then, a container is one only when
#   - it holds the same web port (one environment entry of its own is exactly
#     ADMIN_BIND_PORT=<port>; only when the port is given) AND it is this Console's: its
#     image repository is CONSOLE_IMAGE_REPO (or the live name), its compose service label
#     is the live name, or its name is the live name plus "-". The port alone is never
#     enough, known or guessed, so another application that merely uses the same
#     ADMIN_BIND_PORT value is never stopped; or
#   - it names no port at all, its name is the live name plus a rollback suffix
#     ("-prev", "-previous", "-old", "-rollback", "-bak", "-backup", optionally
#     followed by a number or "-", "_" or "." and more), and it is this Console's
#     own: its compose service label (com.docker.compose.service) is the live name.
#     A similarly named container that is not this Console's, or that is bound to
#     another port, is left alone.
# Anything else is left alone, including a legitimate second Console instance on
# another port, the UI-triggered helpers, the backup, restart-schedule and ip-change
# helpers (they run the same image). Never listed either: a container that is a
# self-update helper (label io.github.red-blink.dune-selfhost.role=self-update-helper,
# or started with --rm, or named like one), and the container running this script
# ($HOSTNAME is its name or the start of its id), because stopping either would
# abort the very restart. A container that cannot be inspected (removed meanwhile, or
# docker failed) is named on stderr and skipped, never silently. Returns 2 (nothing
# printed) when the container list cannot be read, so a caller never mistakes
# "docker failed" for "no leftovers".
# Prints "id|policy|autorm|role|svc|project|netmode|hostports" for a container, or fails.
console_container_facts() {
  docker inspect --format '{{.Id}}|{{.HostConfig.RestartPolicy.Name}}|{{.HostConfig.AutoRemove}}|{{index .Config.Labels "io.github.red-blink.dune-selfhost.role"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.project"}}|{{.HostConfig.NetworkMode}}|{{range $p, $b := .HostConfig.PortBindings}}{{range $b}}{{.HostPort}},{{end}}{{end}}' "$1" 2>/dev/null
}

console_other_containers() {
  local live="$1" port="${2:-}" live_project="${3:-}" name state image info id policy autorm role svc tok cport suffix match listing
  local cproj cnet cpub lfacts lproj lnet lready=0 compete rollbackname
  listing="$(docker ps -a --format '{{.Names}}|{{.State}}|{{.Image}}' 2>/dev/null)" || return 2
  while IFS='|' read -r name state image; do
    [ -n "$name" ] && [ "$name" != "$live" ] || continue
    case "$name" in
      dune-console-self-update-*|dune-console-reload-*|dune-web-self-update-*) continue ;;
    esac
    # The live container's own project and network mode, when it exists (read once, and only
    # when there is another container to judge: a plain status with none inspects nothing).
    if [ "$lready" = 0 ]; then
      lready=1; lproj="$live_project"; lnet=""
      if lfacts="$(console_container_facts "$live")"; then
        IFS='|' read -r _ _ _ _ _ lproj lnet _ <<<"$lfacts"
        [ -n "$lproj" ] || lproj="$live_project"
      fi
    fi
    # The scalar facts come from one inspect; the environment from another, one entry
    # per line, so a value that holds spaces can never read as an entry of its own.
    if ! info="$(console_container_facts "$name")"; then
      echo "Warning: could not inspect container '$name' (removed meanwhile, or docker failed), so it was not checked as a leftover Console copy." >&2
      continue
    fi
    IFS='|' read -r id policy autorm role svc cproj cnet cpub <<<"$info"
    # Another Compose deployment (a different project label) is never ours.
    if [ -n "$cproj" ] && [ "$cproj" != "$lproj" ]; then continue; fi
    cport=""
    while IFS= read -r tok; do
      case "$tok" in ADMIN_BIND_PORT=*) cport="${tok#ADMIN_BIND_PORT=}" ;; esac
    done < <(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$name" 2>/dev/null || true)
    # Does it compete for the host's web port? Host networking binds it directly (the port
    # is the one in its own environment, checked below); otherwise only a published host
    # port can. A copy on another Docker network that publishes nothing cannot hold it.
    compete=0
    if [ "$cnet" = host ]; then compete=1
    elif [ -n "$port" ]; then case ",$cpub" in *",$port,"*) compete=1 ;; esac
    fi
    [ "$compete" = 1 ] || continue
    rollbackname=0
    if [ "${name#"$live"-}" != "$name" ]; then
      suffix="${name#"$live"-}"
      case "$suffix" in
        prev|prev[-_.0-9]*|previous|previous[-_.0-9]*|old|old[-_.0-9]*|rollback|rollback[-_.0-9]*|bak|bak[-_.0-9]*|backup|backup[-_.0-9]*) rollbackname=1 ;;
      esac
    fi
    # Without a project label the only proof a copy is the live container's own is its
    # name and its network: a rollback-named copy on another network than the live one is not.
    if [ -z "$cproj" ] && [ "$rollbackname" = 1 ] && [ -n "$lnet" ] && [ "$cnet" != "$lnet" ]; then continue; fi
    match=0
    if [ -n "$port" ] && [ "$cport" = "$port" ]; then
      case "$image" in "$CONSOLE_IMAGE_REPO"|"$CONSOLE_IMAGE_REPO":*|"$live"|"$live":*) match=1 ;; esac
      [ "$svc" = "$live" ] && match=1
      [ "${name#"$live"-}" != "$name" ] && match=1
    elif [ -z "$cport" ] && [ "${name#"$live"-}" != "$name" ] && [ "$svc" = "$live" ]; then
      [ "$rollbackname" = 1 ] && match=1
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

# Takes every leftover (see console_other_containers) out of the race for the web
# port: one with a restart policy loses it, and one that is running is stopped, policy
# or not (a running copy holds the port even with policy "no"). A stopped copy with
# policy "no" is left alone. Returns 1 (and says why) when one cannot be stopped or the
# container list cannot be read, so the caller must not go on. A container that
# disappears meanwhile (a helper that finished) is not an error.
console_quiesce_leftovers() {
  local live="$1" port="${2:-}" live_project="${3:-}" name state image policy failed=0 others
  if ! others="$(console_other_containers "$live" "$port" "$live_project")"; then
    echo "Refusing to replace the Console: the list of containers could not be read ('docker ps' failed), so a leftover copy that would take the web port cannot be ruled out." >&2
    return 1
  fi
  while IFS='|' read -r name state image policy; do
    [ -n "$name" ] || continue
    case "${policy:-no}" in
      no)
        case "$state" in running|restarting|paused) ;; *) continue ;; esac ;;
      *)
        if ! docker update --restart=no "$name" >/dev/null 2>&1; then
          docker inspect "$name" >/dev/null 2>&1 || continue
          echo "Refusing to replace the Console: leftover container '$name' (image $image, $state) has restart policy '$policy' and it could not be turned off." >&2
          failed=1
          continue
        fi ;;
    esac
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
    case "$state" in
      running|restarting|paused)
        echo "Stopped leftover Console container '$name' (image $image, was $state, restart policy '${policy:-no}') so it cannot take the web port; its restart policy is now 'no'. It is kept as a rollback copy: remove it with 'docker rm $name' when it is no longer needed." ;;
      *)
        echo "Leftover Console container '$name' (image $image) was already $state and is left stopped; its restart policy '${policy:-no}' is now 'no', so it cannot start again and take the web port. It is kept as a rollback copy: remove it with 'docker rm $name' when it is no longer needed." ;;
    esac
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
# without "match". The marker header tells the Console this is the restart script's own
# check, which has a rate-limit bucket of its own (a flood of anonymous requests behind an
# undeclared local proxy cannot use it up).
console_health_body() {
  local port="$1" build="$3" host
  for host in 127.0.0.1 "${2:-}"; do
    [ -n "$host" ] || continue
    if command -v curl >/dev/null 2>&1; then
      curl -fsS --max-time 3 -H 'x-dune-restart-check: 1' "http://$host:$port/api/health?build=$build" 2>/dev/null && return 0
    elif command -v wget >/dev/null 2>&1; then
      wget -qO- --timeout=3 --header='x-dune-restart-check: 1' "http://$host:$port/api/health?build=$build" 2>/dev/null && return 0
    fi
  done
  return 1
}

# console_verify_answering_build <live container> <port> [extra host] [rebuilt: 1|0] [port guessed: 1|0]
# Returns 0 when the build answering the port is the new one, 1 when the answer says
# it is another build ("match":false; message on stderr names the likely holders), or
# when the image was just rebuilt (<rebuilt> is 1) and the answer has no "match" field,
# 2 when the check could not be made (warning only): nothing answered, the new build
# id could not be read, or, without a rebuild, the answer has no "match" field.
# A missing "match" is a correct container running an image built before this check
# existed only when the image was not rebuilt (`dune console reload`): unknown, not
# wrong. After a rebuild the new image always answers "match", so an answer without
# it comes from an older build that still holds the port. A present-but-false match
# always fails.
console_verify_answering_build() {
  local service="$1" port="$2" extra_host="${3:-}" rebuilt="${4:-0}" guessed="${5:-0}"
  local attempts="${DUNE_CONSOLE_VERIFY_ATTEMPTS:-45}" interval="${DUNE_CONSOLE_VERIFY_INTERVAL:-2}"
  local tried=0 expected body answered=0 mismatch=0 holders guess_note=""
  [ "$guessed" = 1 ] && guess_note=" (no web port is configured, so $port is only the default and the answer may come from another service)"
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
        *) ;;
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
        echo "The Console on port $port is answering with a different build, not the build just started ($expected)$guess_note."
        if [ -n "$holders" ]; then
          echo "Another Console container is probably holding the port:${holders}. Stop it ('docker stop <name>') and run 'dune console reload'."
        else
          echo "No other Console container is running, so another process may be holding the port. Check with 'ss -ltnp' and stop it, then run 'dune console reload'."
        fi
      } >&2
      return 1
    fi
    if [ "$rebuilt" = 1 ]; then
      {
        echo "The Console on port $port answered without a build match after a rebuild, so an older build (a leftover container or another process) is still answering, not the build just started ($expected)$guess_note."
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

# console_finish_verify <live container> <port> <port known: 1|0> [extra host] [rebuilt: 1|0]
# The one entry point for dune console and self-update, so both treat a guess the same way:
# a mismatch (1) is an error only when the port is known; on a guessed port it is a warning,
# because another service may own that port while the new Console answers on its real one.
console_finish_verify() {
  local service="$1" port="$2" known="$3" rc=0
  console_verify_answering_build "$service" "$port" "${4:-}" "${5:-0}" "$((1 - known))" || rc=$?
  if [ "$rc" -eq 1 ] && [ "$known" != 1 ]; then
    echo "Warning: the web port was not configured, so $port was only a guess; the answering build was not treated as an error. Check 'dune console status'." >&2
    return 0
  fi
  [ "$rc" -eq 1 ] && return 1
  return 0
}
