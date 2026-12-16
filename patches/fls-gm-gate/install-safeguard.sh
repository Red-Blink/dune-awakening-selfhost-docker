#!/bin/bash
# One-shot installer for the persistent FLS-GM-Gate Vault + systemd self-healing guard
# Run as root on your Dune: Awakening Linux server host, either from patches/fls-gm-gate/
# inside the stack (after build-and-stage.sh) or from a folder that also holds the built .so.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VAULT="/opt/dune-fls-gm-gate"
# The stack this guard protects: two levels up when run from patches/fls-gm-gate/,
# otherwise DUNE_STACK_DIR or the default install path.
if [ -f "$SCRIPT_DIR/../../runtime/container/run-server.sh" ]; then
    STACK_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
else
    STACK_DIR="${DUNE_STACK_DIR:-/home/dune/dune-awakening-selfhost-docker}"
fi
# build-and-stage.sh puts the .so into runtime/container/; a release folder may ship it alongside.
SO_FILE="$SCRIPT_DIR/libdune_fls_gm_gate.so"
[ -f "$SO_FILE" ] || SO_FILE="$STACK_DIR/runtime/container/libdune_fls_gm_gate.so"
if [ ! -f "$SO_FILE" ]; then
    echo "libdune_fls_gm_gate.so not found. Run build-and-stage.sh first." >&2
    exit 1
fi

echo "[1/4] Installing persistent vault at $VAULT ..."
mkdir -p "$VAULT"
chmod 0755 "$VAULT"
install -m 0755 "$SO_FILE" "$VAULT/libdune_fls_gm_gate.so"
install -m 0644 "$SCRIPT_DIR/fls_gm_gate.c"          "$VAULT/fls_gm_gate.c"
install -m 0755 "$SCRIPT_DIR/build-and-stage.sh"     "$VAULT/build-and-stage.sh"
# The vault copy mirrors the live allow-list; seed it only on the first install.
[ -e "$VAULT/fls-gm-whitelist.txt" ] || install -m 0644 "$SCRIPT_DIR/fls-gm-whitelist.txt" "$VAULT/fls-gm-whitelist.txt"
if [ -f "$SCRIPT_DIR/offsets.conf" ]; then
    install -m 0644 "$SCRIPT_DIR/offsets.conf"       "$VAULT/offsets.conf"
    sed -i 's/\r$//' "$VAULT/offsets.conf"
fi
sed -i 's/\r$//' "$VAULT/fls-gm-whitelist.txt" "$VAULT/build-and-stage.sh"

echo "[2/4] Installing self-healing guard and hook health check into /usr/local/sbin ..."
install -m 0755 "$SCRIPT_DIR/ensure-dune-fls-gm-gate.sh" /usr/local/sbin/ensure-dune-fls-gm-gate.sh
# Hook health check: rates each map server's gate start-up output after every
# (re)start, e.g. after a game server update, and repairs what it can.
install -m 0755 "$SCRIPT_DIR/check-dune-fls-gm-gate-health.py" /usr/local/sbin/check-dune-fls-gm-gate-health.py
sed -i 's/\r$//' /usr/local/sbin/ensure-dune-fls-gm-gate.sh /usr/local/sbin/check-dune-fls-gm-gate-health.py

echo "[3/4] Installing systemd service + 60s watchdog timer ..."
cat > /etc/systemd/system/dune-fls-gm-gate-guard.service <<'EOF'
[Unit]
Description=Ensure Dune: Awakening FLS-GM-Gate LD_PRELOAD hook & whitelist remain intact
After=network-online.target docker.service
Requires=docker.service

[Service]
Type=oneshot
Environment="DUNE_STACK_DIR=__STACK_DIR__"
ExecStart=/usr/local/sbin/ensure-dune-fls-gm-gate.sh
ExecStart=-/usr/local/sbin/check-dune-fls-gm-gate-health.py
TimeoutStartSec=10min
EOF

cat > /etc/systemd/system/dune-fls-gm-gate-guard.timer <<'EOF'
[Unit]
Description=Run Dune FLS-GM-Gate self-healing safeguard every 60s

[Timer]
OnBootSec=30s
OnUnitActiveSec=60s
AccuracySec=10s
Unit=dune-fls-gm-gate-guard.service

[Install]
WantedBy=timers.target
EOF

sed -i "s#__STACK_DIR__#$STACK_DIR#" /etc/systemd/system/dune-fls-gm-gate-guard.service
systemctl daemon-reload
systemctl enable --now dune-fls-gm-gate-guard.timer

echo "[4/4] Running guard now and activating hooks ..."
DUNE_STACK_DIR="$STACK_DIR" /usr/local/sbin/ensure-dune-fls-gm-gate.sh --force-restart
echo "Done! Check live hooks with:"
echo "  docker logs --since 1m dune-server-survival-1 2>&1 | grep -a -i FLS-GM-Gate"
echo "  /usr/local/sbin/check-dune-fls-gm-gate-health.py --status"
