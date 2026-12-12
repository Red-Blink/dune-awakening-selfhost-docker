#!/bin/bash
set -euo pipefail

VAULT="/opt/dune-fls-gm-gate"
STACK="${DUNE_STACK_DIR:-/home/dune/dune-awakening-selfhost-docker}"
RUNTIME="$STACK/runtime/container"
PATCHES="$STACK/patches/fls-gm-gate"
RUN_SH="$RUNTIME/run-server.sh"
COOLDOWN_FILE="/run/dune-fls-gm-gate.cooldown"
# Optional: an owner FLS id that self-healing re-adds whenever it goes missing
# from the whitelist (e.g. DUNE_REQUIRED_FLS=A1B2C3D4E5F60718). Empty = off.
REQUIRED_FLS="${DUNE_REQUIRED_FLS:-}"
FORCE_RESTART="${1:-}"

log() {
    echo "[dune-fls-gm-gate-guard] $*"
    logger -t dune-fls-gm-gate-guard "$*" 2>/dev/null || true
}

[ -d "$VAULT" ] || { log "ERROR: Vault $VAULT missing"; exit 1; }
[ -d "$RUNTIME" ] || { log "Runtime dir $RUNTIME not present yet, skipping"; exit 0; }

# Restored files belong to whoever owns the stack's runtime folder (a "dune"
# user on some hosts, root on others).
OWNER_U="$(stat -c '%U' "$RUNTIME")"
OWNER_G="$(stat -c '%G' "$RUNTIME")"

repaired=0

# 1. Ensure libdune_fls_gm_gate.so exists in runtime/container
if [ ! -f "$RUNTIME/libdune_fls_gm_gate.so" ] || ! cmp -s "$VAULT/libdune_fls_gm_gate.so" "$RUNTIME/libdune_fls_gm_gate.so"; then
    install -m 0755 -o "$OWNER_U" -g "$OWNER_G" "$VAULT/libdune_fls_gm_gate.so" "$RUNTIME/libdune_fls_gm_gate.so"
    log "Restored $RUNTIME/libdune_fls_gm_gate.so from persistent vault"
    repaired=1
fi

# 2. Whitelist: the runtime copy (edited by the console) is authoritative. It is
# restored from the vault only when the file is gone; a list without any FLS id
# is a valid "nobody is authorized" state and must not bring removed ids back.
if [ ! -e "$RUNTIME/fls-gm-whitelist.txt" ]; then
    install -m 0644 -o "$OWNER_U" -g "$OWNER_G" "$VAULT/fls-gm-whitelist.txt" "$RUNTIME/fls-gm-whitelist.txt"
    log "Restored $RUNTIME/fls-gm-whitelist.txt from persistent vault"
    repaired=1
else
    # Guarantee primary owner FLS is never lost, and back up any newly added FLS IDs to vault
    if [ -n "$REQUIRED_FLS" ] && ! grep -qi "^[[:space:]]*${REQUIRED_FLS}[[:space:]]*$" "$RUNTIME/fls-gm-whitelist.txt"; then
        printf '%s\n' "$REQUIRED_FLS" >> "$RUNTIME/fls-gm-whitelist.txt"
        log "Re-added required FLS $REQUIRED_FLS to $RUNTIME/fls-gm-whitelist.txt"
        repaired=1
    fi
    if ! cmp -s "$RUNTIME/fls-gm-whitelist.txt" "$VAULT/fls-gm-whitelist.txt"; then
        install -m 0644 "$RUNTIME/fls-gm-whitelist.txt" "$VAULT/fls-gm-whitelist.txt"
        log "Backed up updated whitelist to persistent vault $VAULT/fls-gm-whitelist.txt"
    fi
fi

# 2b. Bidirectional sync for auto-resolved / custom offsets.conf (Option C Hybrid)
SAVED_OFFSETS="$STACK/runtime/survival/Saved/fls-gm-offsets.conf"
if [ ! -f "$SAVED_OFFSETS" ]; then
    # Also check container volume directly via docker cp if host path differs
    tmp_off="$(mktemp)"
    if docker cp dune-server-survival-1:/home/dune/server/DuneSandbox/Saved/fls-gm-offsets.conf "$tmp_off" 2>/dev/null && [ -s "$tmp_off" ]; then
        if [ ! -f "$VAULT/offsets.conf" ] || ! cmp -s "$tmp_off" "$VAULT/offsets.conf"; then
            install -m 0644 "$tmp_off" "$VAULT/offsets.conf"
            log "Backed up auto-resolved offsets.conf from container to persistent vault"
        fi
    fi
    rm -f "$tmp_off"
elif [ -s "$SAVED_OFFSETS" ] && { [ ! -f "$VAULT/offsets.conf" ] || ! cmp -s "$SAVED_OFFSETS" "$VAULT/offsets.conf"; }; then
    install -m 0644 "$SAVED_OFFSETS" "$VAULT/offsets.conf"
    log "Backed up auto-resolved offsets.conf to persistent vault"
fi

if [ -s "$RUNTIME/offsets.conf" ] && { [ ! -f "$VAULT/offsets.conf" ] || [ "$RUNTIME/offsets.conf" -nt "$VAULT/offsets.conf" ]; }; then
    install -m 0644 "$RUNTIME/offsets.conf" "$VAULT/offsets.conf"
    log "Backed up updated $RUNTIME/offsets.conf to persistent vault"
elif [ -s "$VAULT/offsets.conf" ] && { [ ! -f "$RUNTIME/offsets.conf" ] || ! cmp -s "$VAULT/offsets.conf" "$RUNTIME/offsets.conf"; }; then
    install -m 0644 -o "$OWNER_U" -g "$OWNER_G" "$VAULT/offsets.conf" "$RUNTIME/offsets.conf"
    log "Synced $RUNTIME/offsets.conf from persistent vault"
fi

# 3. Keep patches/fls-gm-gate populated for convenience
if [ -d "$STACK/patches" ]; then
    mkdir -p "$PATCHES"
    # The whitelist is deliberately not copied here: patches/ is tracked by Git,
    # and real FLS ids must not end up in the checkout.
    for f in fls_gm_gate.c build-and-stage.sh; do
        if [ -f "$VAULT/$f" ] && { [ ! -f "$PATCHES/$f" ] || ! cmp -s "$VAULT/$f" "$PATCHES/$f"; }; then
            install -m 0644 -o "$OWNER_U" -g "$OWNER_G" "$VAULT/$f" "$PATCHES/$f"
        fi
    done
    [ -f "$PATCHES/build-and-stage.sh" ] && chmod 0755 "$PATCHES/build-and-stage.sh"
fi

# 4. Ensure run-server.sh injects LD_PRELOAD safely before executing DuneSandboxServer.sh
if [ -f "$RUN_SH" ] && ! grep -q "libdune_fls_gm_gate.so" "$RUN_SH"; then
    tmp_sh="$(mktemp)"
    awk '
        { print }
        !done && $0 ~ /printf '\''#!\/bin\/bash\\n'\''/ {
            print "        printf '\''if [ -f /opt/dune-local/libdune_fls_gm_gate.so ]; then export LD_PRELOAD=/opt/dune-local/libdune_fls_gm_gate.so; fi\\n'\''"
            done=1
        }
    ' "$RUN_SH" > "$tmp_sh"
    if grep -q "libdune_fls_gm_gate.so" "$tmp_sh" && bash -n "$tmp_sh"; then
        chattr -i "$RUN_SH" 2>/dev/null || true
        cat "$tmp_sh" > "$RUN_SH"
        rm -f "$tmp_sh"
        chmod 0755 "$RUN_SH"
        chown "$OWNER_U:$OWNER_G" "$RUN_SH" 2>/dev/null || true
        log "Injected guarded LD_PRELOAD into $RUN_SH"
        repaired=1
    else
        rm -f "$tmp_sh"
        log "ERROR: Failed to safely patch $RUN_SH"
    fi
fi

# 5. Only inspect / restart container if files were actually repaired or --force-restart was passed
if [ "$repaired" = "1" ] || [ "$FORCE_RESTART" = "--force-restart" ]; then
    if docker inspect -f '{{.State.Running}}' dune-server-survival-1 2>/dev/null | grep -q '^true$'; then
        # Read authoritative server PID from /home/dune/server_pid and verify its executable directly (no grep-self-match!)
        env_check="$(docker exec dune-server-survival-1 sh -c '
            pid="$(cat /home/dune/server_pid 2>/dev/null || true)"
            if [ -z "$pid" ] || [ ! -r "/proc/$pid/environ" ]; then
                echo "UNREADABLE"
                exit 0
            fi
            if tr "\0" "\n" < "/proc/$pid/environ" 2>/dev/null | grep -Fq "libdune_fls_gm_gate.so"; then
                echo "LOADED"
            else
                echo "MISSING"
            fi
        ' 2>/dev/null || echo "UNREADABLE")"

        if [ "$env_check" = "UNREADABLE" ]; then
            log "Could not tell whether the live server loaded the gate (no readable server PID); restart dune-server-survival-1 if 'docker logs' shows no [FLS-GM-Gate] line."
        fi
        if [ "$env_check" = "MISSING" ]; then
            now="$(date +%s)"
            last=0
            [ -f "$COOLDOWN_FILE" ] && last="$(cat "$COOLDOWN_FILE" 2>/dev/null || echo 0)"
            if [ "$FORCE_RESTART" = "--force-restart" ] || [ $((now - last)) -ge 300 ]; then
                echo "$now" > "$COOLDOWN_FILE"
                log "Confirmed LD_PRELOAD missing on live server after repair; restarting dune-server-survival-1..."
                docker restart dune-server-survival-1 >/dev/null
                log "Restarted dune-server-survival-1 successfully."
            else
                log "LD_PRELOAD missing, but within 300s restart cooldown — skipping restart."
            fi
        fi
    fi
fi
