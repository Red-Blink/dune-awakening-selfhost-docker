# patches/fls-gm-gate — FLS-gated GM / mod-testing gate (experimental)

Server-side half of the **Experimental Features → GM Ingame Console**. It is an
opt-in `LD_PRELOAD` shim for the Linux dedicated server that unlocks the in-game
GM interface **only** for accounts whose Funcom Live Services (FLS) ID is on an
authoritative server whitelist. It does not modify the official Docker image:
`runtime/container/run-server.sh` loads it whenever
`runtime/container/libdune_fls_gm_gate.so` is staged, and ignores it otherwise.

> Self-hosted servers only (BattlEye off). This is a game-master / mod-testing
> tool for server operators, gated by FLS ID on every GM command.

## Files

| File | Purpose |
| :--- | :--- |
| `fls_gm_gate.c` | The gate: FLS-gated privilege elevation with a 3-stage auto-offset resolver (external cache → built-in table → live runtime resolver), fail-safe (skips hooks on any uncertainty). Records each GM command in `Saved/Logs/fls-gm-activity.jsonl` for the Console's Activity log, including God mode read back from the server (self-checking, switches itself off if the offsets do not fit the build). |
| `build-and-stage.sh` | Compiles the `.so` inside `ubuntu:24.04` (glibc 2.39) and stages it, plus the whitelist template if none exists yet, into `runtime/container/`. |
| `fls-gm-whitelist.txt` | Template whitelist (one 16-char FLS ID per line). The live, authoritative copy lives in `runtime/container/` and is checked on every GM command. |
| `offsets.conf` | Build-ID-keyed offset cache / manual override. |
| `ensure-dune-fls-gm-gate.sh` / `install-safeguard.sh` | Optional: persistent vault + systemd self-healing guard that restores the `.so` and whitelist if they disappear and puts the `LD_PRELOAD` line back into `run-server.sh` if a stack update removed it. |
| `check-dune-fls-gm-gate-health.py` | Optional (installed by `install-safeguard.sh`): after every map server start, e.g. after a game update, checks that the gate found its vtable slots, restarts a map once if needed, drops stale cached offsets, and writes `runtime/generated/fls-gm-gate-health.json` for the Console. |
| `client/DuneDevModMenu/Scripts/main.lua` | Client mod script for the download package: opens the in-game GM interface (F8) after the server's whitelist check. |
| `client/overlay/` | Source of the in-game GM interface overlay. |

## Enabling (operator)

1. Run `patches/fls-gm-gate/build-and-stage.sh`.
2. Add the FLS IDs in the Console (**GM Ingame Console → Authorized players**) or
   in `runtime/container/fls-gm-whitelist.txt`. Changes apply without a restart.
3. Restart the map servers once so they load the gate. Check with
   `docker logs <map container> | grep FLS-GM-Gate`.
4. Optional: `sudo patches/fls-gm-gate/install-safeguard.sh` for the self-healing
   guard and the hook health check that verifies the vtable hooks after every
   game server update (see [After a game server update](../../docs/console/GM-INGAME-CONSOLE.md#after-a-game-server-update)).

## Disabling

Delete `runtime/container/libdune_fls_gm_gate.so` and restart the map servers.
While the gate is loaded, the game's own admin-password login is ignored.

See [`docs/console/GM-INGAME-CONSOLE.md`](../../docs/console/GM-INGAME-CONSOLE.md).
