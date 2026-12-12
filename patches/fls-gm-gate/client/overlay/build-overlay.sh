#!/usr/bin/env bash
# Builds DuneImperialOverlay.dll (+ preview_host.exe) for Windows x64 with the
# UCRT MinGW-w64 toolchain inside a throwaway Debian container, so nothing has
# to be installed on the host. The original DLL was built against Dear ImGui
# 1.91.8 and the UCRT runtime; this script fetches exactly that ImGui version.
#
# Usage (on a Linux host with Docker, from this folder):  ./build-overlay.sh
# Output: build/DuneImperialOverlay.dll, build/preview_host.exe
set -euo pipefail
cd "$(dirname "$0")"

IMGUI_TAG="v1.91.8"
if [ ! -f third_party/imgui/imgui.h ]; then
  mkdir -p third_party/imgui
  curl -fsSL "https://codeload.github.com/ocornut/imgui/tar.gz/refs/tags/${IMGUI_TAG}" \
    | tar xz -C third_party/imgui --strip-components=1
fi

docker run --rm -v "$PWD:/src" -w /src debian:trixie-slim bash -c '
  set -e
  apt-get update -qq >/dev/null
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    g++-mingw-w64-ucrt64 binutils-mingw-w64-ucrt64 cmake make >/dev/null
  cmake -S . -B build -DCMAKE_SYSTEM_NAME=Windows \
    -DCMAKE_CXX_COMPILER=x86_64-w64-mingw32ucrt-g++ -DCMAKE_BUILD_TYPE=Release >/dev/null
  cmake --build build -j4 2>&1 | grep -E " error|Error |Built target"
'
ls -l build/DuneImperialOverlay.dll build/preview_host.exe
sha256sum build/DuneImperialOverlay.dll
