#!/usr/bin/env bash

# Keep every consumer on the same bounded snapshot. Docker retains previous
# starts, and an unbounded --since can miss output in a rotated log.
director_fls_recent_logs() {
  local started_at cutoff logs
  local -a limit=(timeout --kill-after=2s "${docker_timeout_seconds:-12}s")
  started_at="$("${limit[@]}" docker inspect -f '{{.State.StartedAt}}' dune-director 2>/dev/null)" || return 0
  [[ "$started_at" == ????-??-??T??:??:??*Z ]] || return 0
  # StartedAt is UTC. Only use the last 15 minutes of this Director process.
  cutoff="$(date -u -d "@$(( $(date +%s) - 900 ))" '+%Y-%m-%dT%H:%M:%S.000000000Z')"
  if [[ "$started_at" > "$cutoff" ]]; then
    cutoff="$started_at"
  fi
  logs="$("${limit[@]}" docker logs --tail "${log_tail_lines:-4000}" --since "$cutoff" dune-director 2>&1)" || return 0
  printf '%s\n' "$logs"
}

director_fls_log_state() {
  local logs="${1:-}"

  awk '
    {
      lower = tolower($0)
    }

    # 500003 alone is generic. Only the specific rejection overrides the
    # local population heuristic. A new declaration is not an FLS reply.
    lower ~ /battlegroup[[:space:]].*is inactive[[:space:]]*-[[:space:]]*status[[:space:]]*:[[:space:]]*20([^[:alnum:]_]|$)/ {
      inactive = 1
      explicit_success = 0
      valid_declarations = 0
      next
    }

    lower ~ /flsapi.*http request error|battlegroups_.*request (failed|error)/ {
      explicit_success = 0
      valid_declarations = 0
      next
    }

    /Battlegroups_(SendBattlegroupHeartbeat|DeclarePopulationAndActivity|DeclareMaxPlayerCapacities).*Request successful/ {
      if (/Battlegroups_(SendBattlegroupHeartbeat|DeclarePopulationAndActivity).*Request successful/) {
        inactive = 0
      }
      explicit_success = 1
      next
    }

    /Population declaration:/ {
      if ($0 ~ /"BattlegroupMaxPlayerCapacity":[[:space:]]*[1-9][0-9]*/ &&
          $0 ~ /"IsLocked":[[:space:]]*false/) {
        valid_declarations++
        invalid_declaration = 0
      } else {
        # An older healthy report cannot keep a stalled/locked map Ready.
        # A successful heartbeat alone does not restore usable capacity.
        explicit_success = 0
        valid_declarations = 0
        invalid_declaration = 1
      }
    }

    END {
      if (inactive) print "INACTIVE"
      else if (!invalid_declaration && (explicit_success || valid_declarations >= 2)) print "OK"
      else print "WAIT"
    }
  ' <<< "$logs"
}

director_fls_logs_ready() {
  [ "$(director_fls_log_state "${1:-}")" = OK ]
}
