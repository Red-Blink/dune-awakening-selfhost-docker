# patches/fls-gm-gate — FLS-gated GM / mod-testing gate (experimental)

Server-side half of the **Experimental Features → GM Ingame Console**. It is an
opt-in `LD_PRELOAD` shim for the Linux dedicated server that unlocks the in-game
GM interface **only** for accounts whose Funcom Live Services (FLS) ID is on an
authoritative server whitelist. It does not modify the official Docker image and
is loaded via a guarded line in `runtime/container/run-server.sh`.

> Self-hosted servers only (BattlEye off). This is a game-master / mod-testing
> tool for server operators, gated by FLS ID on every request.

## Files

| File | Purpose |
| :--- | :--- |
| `fls_gm_gate.c` | The gate: FLS-gated privilege elevation with a 3-stage auto-offset resolver (external cache → built-in table → live runtime resolver), fail-safe (skips hooks on any uncertainty). |
| `build-and-stage.sh` | Compiles the `.so` inside `ubuntu:24.04` (glibc 2.39) and stages it + the whitelist into `runtime/container/`. |
| `fls-gm-whitelist.txt` | Template whitelist (one 16-char FLS ID per line). The live, authoritative copy lives in `runtime/container/` and is re-read on every elevation request. |
| `offsets.conf` | Build-ID-keyed offset cache / manual override. |
| `ensure-dune-fls-gm-gate.sh` / `install-safeguard.sh` | Optional persistent vault + systemd self-healing guard. |
| `client/DuneDevModMenu/Scripts/main.lua` | Client mod script for the download package: FLS check against the server whitelist only, plus the console command relay. |
| `client/relay/DuneGmRelay.c` | Small Windows helper (WinHTTP only) that fetches relayed commands for this player from the console. |
| `client/relay/build-relay.sh` | Builds `DuneGmRelay.dll` with MinGW-w64 in a throwaway container. |

## Enabling (operator)

1. Stage the gate: run `build-and-stage.sh`, add the FLS IDs to
   `runtime/container/fls-gm-whitelist.txt`, and keep the guarded `LD_PRELOAD`
   line in `runtime/container/run-server.sh` (see `install-safeguard.sh`).
2. The **GM Ingame Console** tab then reports status, manages the whitelist with
   a server-side name check, serves the client download, and can relay commands.

## Console command relay

The console can switch GM effects on or off for an authorized player. The
command is queued in the console, fetched by that player's
`DuneGmRelay.dll`, and executed by `main.lua` through the same `ServerExecRPC`
path the in-game GM interface uses — so the gate above still decides whether
it is allowed. Players who are not on the whitelist, or who do not run the
client package, cannot receive relayed commands: the game applies these cheats
only to the player who issues them. See
[`docs/console/GM-INGAME-CONSOLE.md`](../../docs/console/GM-INGAME-CONSOLE.md).
