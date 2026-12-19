#!/usr/bin/env bash
# A single parent-owned launch pool. Child jobs never schedule further jobs.
startup_job_pids=()
startup_job_partitions=()
startup_job_memory=()

startup_pending_memory() {
  local total=0 memory
  for memory in "${startup_job_memory[@]}"; do
    total=$((total + memory))
  done
  printf '%s\n' "$total"
}

startup_start_job() {
  local partition="$1" memory="$2"
  shift 2
  (
    # The scheduling lock is owned by the parent. A child may launch a
    # background publisher, which must never inherit that lock descriptor.
    if [ -n "${STARTUP_POOL_LOCK_FD:-}" ]; then
      exec {STARTUP_POOL_LOCK_FD}>&-
    fi
    "$@"
  ) &
  startup_job_pids+=("$!")
  startup_job_partitions+=("$partition")
  startup_job_memory+=("$memory")
}

startup_wait_job() {
  startup_finished_partition="${startup_job_partitions[0]}"
  if wait "${startup_job_pids[0]}"; then
    startup_finished_status=0
  else
    startup_finished_status=$?
  fi
  startup_job_pids=("${startup_job_pids[@]:1}")
  startup_job_partitions=("${startup_job_partitions[@]:1}")
  startup_job_memory=("${startup_job_memory[@]:1}")
}
