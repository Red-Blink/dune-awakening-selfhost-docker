#!/usr/bin/env bash
# Builds DuneGmRelay.dll (Windows x64) with MinGW-w64 inside a throwaway
# Debian container, so nothing needs to be installed on the host.
set -euo pipefail
cd "$(dirname "$0")"
docker run --rm -v "$PWD:/src" -w /src debian:trixie-slim bash -c '
  apt-get update -qq >/dev/null &&
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends gcc-mingw-w64-x86-64 >/dev/null &&
  x86_64-w64-mingw32-gcc -O2 -Wall -Wextra -shared -o DuneGmRelay.dll DuneGmRelay.c -lwinhttp -static-libgcc -s'
ls -l DuneGmRelay.dll
