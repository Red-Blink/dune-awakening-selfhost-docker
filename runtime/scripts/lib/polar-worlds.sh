#!/usr/bin/env bash

polar_world_count() {
  python3 - "$1" <<'PY'
import json
import sys
from pathlib import Path

try:
    config = json.loads(Path('runtime/generated/sietch-config.json').read_text())['maps']['PolarCap_1']
    count = int(config[sys.argv[1]])
except (OSError, ValueError, KeyError, TypeError):
    count = 1
print(min(max(count, 1), 64))
PY
}

polar_world_is_pinned() {
  local partition_id="$1" target result
  [[ "$partition_id" =~ ^[1-9][0-9]*$ ]] || return 0
  target="$(polar_world_count active_dimensions)"
  # Fail closed when Postgres cannot confirm which worlds are pinned.
  result="$(dune_psql -At -v ON_ERROR_STOP=1 -c "
    select count(*)
    from (
      select partition_id from dune.world_partition
      where map = 'PolarCap_1' and not coalesce(blocked, false)
      order by dimension_index, partition_id limit $target
    ) pinned where partition_id = $partition_id;
  ")" || return 0
  [ "$result" != "0" ]
}
