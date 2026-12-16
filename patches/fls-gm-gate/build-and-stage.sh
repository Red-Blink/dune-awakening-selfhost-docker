#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_DIR="$REPO_ROOT/runtime/container"

echo "[1/2] Compiling libdune_fls_gm_gate.so inside ubuntu:24.04 (matching container glibc 2.39)..."
docker run --rm \
  -v "$SCRIPT_DIR:/src:ro" \
  -v "$OUT_DIR:/out" \
  ubuntu:24.04 \
  bash -c "apt-get update -qq && apt-get install -y -qq --no-install-recommends gcc libc6-dev >/dev/null && gcc -shared -fPIC -O2 -Wall -Wextra -o /out/libdune_fls_gm_gate.so /src/fls_gm_gate.c -ldl"

echo "[2/2] Staging whitelist to $OUT_DIR/fls-gm-whitelist.txt..."
# Never overwrite the live allow-list: the console edits it.
[ -e "$OUT_DIR/fls-gm-whitelist.txt" ] || cp "$SCRIPT_DIR/fls-gm-whitelist.txt" "$OUT_DIR/fls-gm-whitelist.txt"
chmod 644 "$OUT_DIR/libdune_fls_gm_gate.so" "$OUT_DIR/fls-gm-whitelist.txt"

echo "Done! Staged:"
ls -lh "$OUT_DIR/libdune_fls_gm_gate.so" "$OUT_DIR/fls-gm-whitelist.txt"
echo ""
echo "To activate in runtime/container/run-server.sh, add before launching DuneSandboxServer.sh:"
echo "  export LD_PRELOAD=/opt/dune-local/libdune_fls_gm_gate.so"
echo "and restart dune-server-survival-1."
