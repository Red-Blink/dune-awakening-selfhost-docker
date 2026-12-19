#!/usr/bin/env bash
# Offline regression. No host Docker daemon, real interfaces or saved settings.
set -euo pipefail
cd "$(dirname "$0")/.."
lab="$(mktemp -d)"
trap 'rm -rf -- "$lab"' EXIT
mkdir -p "$lab"/{bin,runtime/generated}
cp -R runtime/scripts "$lab/runtime/"
cd "$lab"
export PATH="$lab/bin:/usr/bin:/bin" HOME="$lab" DUNE_RUNTIME_PERMISSIONS_REPAIRED=1
export DUNE_COMPOSE_PROJECT_NAME=local-ip-test
unset SERVER_IP SERVER_IP_MODE SERVER_BIND_IP

cat >bin/ip <<'END'
#!/bin/sh
case "$*" in
  '-4 route get 1.1.1.1') echo '1.1.1.1 dev eth0 src 192.168.78.27' ;;
  '-o -4 addr show up scope global')
    echo '2: eth0 inet 192.168.78.27/24 scope global eth0'
    echo '3: docker0 inet 172.17.0.1/16 scope global docker0'
    echo '4: eth1 inet 203.0.113.5/24 scope global eth1'
    if [ ! -e offline ]; then echo '5: tailscale0 inet 100.88.77.66/32 scope global tailscale0'; fi ;;
  *) exit 1 ;;
esac
END
for command in bin/docker bin/curl bin/wget runtime/scripts/{network-addresses,local-loopback-optimize}.sh; do
  printf '#!/bin/sh\nexit 1\n' > "$command"
done
chmod +x bin/*
printf 'SERVER_IP_MODE=local\nSERVER_IP=192.168.78.27\n' >.env
cp .env runtime/generated/battlegroup.env
source runtime/scripts/runtime-env.sh
inventory() { runtime/scripts/dune config local-ips; }
save() { runtime/scripts/config.sh server-settings --no-restart --yes "$@" >/dev/null; }
snapshot() { sha256sum .env runtime/generated/battlegroup.env; }
reject() {
  local before
  before="$(snapshot)"
  if save "$@" 2>/dev/null; then echo "Unexpectedly accepted $*" >&2; exit 1; fi
  [[ "$(snapshot)" == "$before" ]]
}
check_both() {
  [[ "$(resolve_advertised_ip)" == "$1" ]]
  [[ "$(resolve_game_listen_ip)" == "$1" ]]
  [[ "$(config_value runtime/generated/battlegroup.env SERVER_IP)" == "$1" ]]
}

before="$(snapshot)"
[[ "$(inventory)" == $'selected\tauto\n192.168.78.27\teth0\n100.88.77.66\ttailscale0' ]]
[[ "$(snapshot)" == "$before" ]]
reject --mode public --local-ip 100.88.77.66
for invalid in 172.17.0.1 203.0.113.5 100.88.77.99 127.0.0.1 invalid; do
  reject --mode local --local-ip "$invalid" --title "Do not apply"
done

save --mode local --local-ip 100.88.77.66
check_both 100.88.77.66
touch offline
[[ "$(inventory)" == $'selected\t100.88.77.66\n192.168.78.27\teth0' ]]
if resolve_game_listen_ip >/dev/null 2>&1; then echo 'Unexpected fallback to LAN' >&2; exit 1; fi
reject --mode local --local-ip 100.88.77.66
save --mode local --local-ip auto
check_both 192.168.78.27

# An old container still lists the VPN. Automatic must not reuse its POD_IP.
rm offline
container_env_value_any_state() { echo 100.88.77.66; }
check_both 192.168.78.27
printf '\nSERVER_BIND_IP=192.168.78.27\n' >>.env
save --mode local --local-ip 100.88.77.66
check_both 100.88.77.66
[[ "$(config_value .env SERVER_BIND_IP)" == 192.168.78.27 ]]
save --mode local --local-ip auto
check_both 192.168.78.27
[[ "$(selected_local_ip)" == auto ]]
echo 'Local IP selection, missing VPN, safe reset and legacy bind passed.'
