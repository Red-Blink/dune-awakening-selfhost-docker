#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
. runtime/scripts/env-file.sh
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
file="$work/test.env"
for expected in 'Dune $5' 'East \ West' 'No expansion $NAME' 'Dune "Console"' 'Arrakis #1' 'Copper Required'; do
  set_env_file_value "$file" SERVER_TITLE "$expected" 600 quoted
  (
    set -a
    . runtime/scripts/read-settings.sh "$file"
    set +a
    [[ "$SERVER_TITLE" == "$expected" ]]
  )
  [[ "$(. runtime/scripts/read-settings.sh "$file" SERVER_TITLE)" == "$expected" ]]
done
if set_env_file_value "$file" SERVER_TITLE $'two\nlines' 600 quoted; then exit 1; fi
printf '%s\n' 'DUNE_ENABLED=1' 'DUNE_INTERVAL=10' > "$file"
. runtime/scripts/read-settings.sh "$file"
[[ $DUNE_ENABLED == 1 && $DUNE_INTERVAL == 10 ]]
for invalid in 'not an assignment' 'SERVER_TITLE="unclosed' 'PATH=other'; do
  printf '%s\n' "$invalid" > "$file"
  if ( . runtime/scripts/read-settings.sh "$file" ) 2>/dev/null; then exit 1; fi
done
echo 'Literal settings round trip passed.'
