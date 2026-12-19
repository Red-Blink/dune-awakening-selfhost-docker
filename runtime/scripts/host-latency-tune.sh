#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

[ -f .env ] && . runtime/scripts/read-settings.sh .env
[ -r runtime/generated/battlegroup.env ] && . runtime/scripts/read-settings.sh runtime/generated/battlegroup.env
[ -r runtime/generated/image-tags.env ] && . runtime/scripts/read-settings.sh runtime/generated/image-tags.env

source runtime/scripts/runtime-env.sh
source runtime/scripts/image-tags.sh

WORLD_IMAGE_TAG="$(resolve_world_image_tag)"
HELPER_IMAGE="registry.funcom.com/funcom/self-hosting/seabass-server:${WORLD_IMAGE_TAG}"

detect_default_iface() {
  ip route get 1.1.1.1 2>/dev/null | awk '
    {
      for (i = 1; i <= NF; i++) {
        if ($i == "dev") {
          print $(i + 1)
          exit
        }
      }
    }
  '
}


# Use the same idempotent operations directly and in the privileged fallback.
# Only one helper is needed when the host account cannot apply some changes.
tuning_script() {
  cat <<'TUNE'
iface="$1"
mode="$2"
failed=0

mark_failure() {
  kind="$1"
  if [ "$mode" = helper ] && [ "$kind" = optional ]; then
    printf '%s\n' "Optional host device tuning is unavailable on this host." >&2
  else
    failed=1
  fi
}

apply_value() {
  path="$1"
  wanted="$2"
  kind="${3:-required}"
  [ -e "$path" ] || return 0
  [ "$(cat "$path" 2>/dev/null || true)" = "$wanted" ] && return 0
  if { printf '%s' "$wanted" > "$path"; } 2>/dev/null &&
     [ "$(cat "$path" 2>/dev/null || true)" = "$wanted" ]; then
    return 0
  fi
  mark_failure "$kind"
}

for pair in net.core.netdev_max_backlog=250000 net.core.somaxconn=4096 net.core.rmem_max=67108864 net.core.wmem_max=67108864 net.core.rmem_default=1048576 net.core.wmem_default=1048576 net.ipv4.udp_rmem_min=16384 net.ipv4.udp_wmem_min=16384; do
  key="${pair%%=*}"
  value="${pair#*=}"
  path="/proc/sys/$(printf '%s' "$key" | tr . /)"
  apply_value "$path" "$value"
done
for gov in /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor; do
  apply_value "$gov" performance optional
done

if [ -n "$iface" ]; then
  apply_value "/sys/class/net/$iface/device/power/control" on optional
  queue="/sys/class/net/$iface/tx_queue_len"
  if [ -e "$queue" ] && [ "$(cat "$queue" 2>/dev/null || true)" != 10000 ]; then
    if ! command -v ip >/dev/null 2>&1 || ! ip link set dev "$iface" txqueuelen 10000 >/dev/null 2>&1; then
      mark_failure optional
    fi
  fi
  if command -v ethtool >/dev/null 2>&1; then
    eee="$(ethtool --show-eee "$iface" 2>/dev/null || true)"
    if printf '%s\n' "$eee" | grep -qi 'EEE status: enabled'; then
      if ! ethtool --set-eee "$iface" eee off >/dev/null 2>&1; then
        mark_failure optional
      fi
    fi
  elif [ "$mode" = host ]; then
    # The helper may have ethtool even when the host does not.
    failed=1
  fi
fi
exit "$failed"
TUNE
}

main() {
  local iface script
  iface="$(detect_default_iface || true)"
  script="$(tuning_script)"
  if ! sh -s -- "$iface" host <<<"$script"; then
    docker run --rm -i --privileged --network host --pid host "$HELPER_IMAGE" \
      /bin/sh -s -- "$iface" helper <<<"$script" || return 1
  fi
  echo "Applied best-effort host latency tuning${iface:+ on $iface}."
}

main "$@"
