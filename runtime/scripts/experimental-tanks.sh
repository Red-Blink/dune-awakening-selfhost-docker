#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a
[ ! -f .env ] || . runtime/scripts/read-settings.sh .env
[ ! -r runtime/generated/image-tags.env ] || . runtime/scripts/read-settings.sh runtime/generated/image-tags.env
set +a
exec python3 runtime/scripts/experimental_tanks.py "$@"
