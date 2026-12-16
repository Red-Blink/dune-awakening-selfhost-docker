# GM Ingame Console (experimental)

An opt-in, FLS-gated game-master toolkit for **self-hosted** Dune: Awakening
servers, surfaced in the Console under **Server Operations → Experimental
Features → GM Ingame Console**. It is off by default and changes nothing until
an operator installs the server gate and authorizes players.

## What it adds to the Console

| Area | Behaviour |
| :--- | :--- |
| **Status** | Shows whether the server gate is installed and loaded by `run-server.sh`, whether it is loaded in the live server processes (and which running maps have not loaded it yet), the build id, and how many players are authorized. |
| **Guide + screenshots** | Plain-language explanation of what the in-game GM interface unlocks, with the nine panel screenshots (Quick Cheats first). No console commands are shown. |
| **Client download** | Serves the client mod package (UE4SS + the in-game GM interface) as a ZIP, with the English setup instructions at the ZIP's root (also shown formatted in the tab). Built on demand from an operator-staged payload. The package is the same for every player; the server's allow-list decides who can use it. |
| **Authorized players** | Add players by 16-char FLS ID; the Console checks the ID against the server and shows the matching character name before you add it, so you never authorize the wrong account. Removing a player who is online offers to kick them too. |
| **Activity** | What each authorized player has switched on, and a log of recent GM commands across all maps, read from the gate's log lines. |

In game, **F8** opens the GM interface and **Shift + F8** the game's original
admin panel.

## Architecture

```
Web (ExperimentalFeaturesPanel → GmIngameConsole)
  → /api/gm-console/status|whitelist|player-lookup|client-*  (api/src/server.js, scopes in api/src/actions.js)
    → dune gm-console … (runtime/scripts/gm-console.sh)
      → status: inspects runtime/container + live process
      → whitelist: edits runtime/container/fls-gm-whitelist.txt + Postgres name check
      → pack: zips runtime/gm-console/client-files → generated zip
  → /api/gm-console/activity
    → api/src/gmActivity.js: runtime/game/<map>/Saved/Logs/fls-gm-activity.jsonl
      ← one JSON line per event, written by patches/fls-gm-gate
```

The elevation gate itself is `patches/fls-gm-gate/`. `runtime/container/run-server.sh`
loads it whenever `runtime/container/libdune_fls_gm_gate.so` is staged.

## Activity

The gate records every command a player sends through `ServerExecRPC`, at the
server's `CanServerExec` check: allowed or refused, the player's FLS ID as the
server knows it, their GM level and the cheat modes in their controller's cheat
array. It also records GM grants, refused elevations, removals and the gate's
own switches. The game checks each command twice; the gate records it once.
Each player may record 20 commands per 10 seconds (200 for the whole map), so
one player cannot push other players' entries out. Refused commands from players
who are not on the allow-list get a much smaller budget (2 per player, 20 per
map), so ordinary accounts cannot rotate GM history away. Dropped entries are
counted per player.

The entries go to `fls-gm-activity.jsonl` in the map's `Saved/Logs` folder
(`runtime/game/<map>/Saved/Logs`; the game process runs as an unprivileged user
and owns that folder, while `Saved` itself may belong to root), so
they survive a container being recreated; the file is rotated at 2 MB, keeping
`.1` and `.2`. The Console reads these files when the Activity section loads or
refreshes, reading only what was appended since the last read, and shows the
newest 5,000 entries. The
same lines also appear as `[FLS-GM-Gate]` in the map's container log.

For each player, the page shows the state since their latest GM grant:

* **Server** (solid tags): no stamina cost, no power cost, infinite ammo and
  infinite ammo without reload, read from the server at the player's last
  command and updated by the gate's own switch lines.
* **As last set** (dashed tags): Fly, Ghost, Demigod and other switches,
  worked out from the commands sent. The game can clear these without a
  command, for example on death or map travel.
* **God mode** is read from the server: when God runs, the gate reads the
  pawn's `bCanBeDamaged` flag before and after and records `turned on`,
  `turned off` or `no change`; the tag then shows with the server state. The
  pawn must point back to the controller and be a Dune character, and the flag
  must flip the first time God runs; if it does not, the read-back switches
  itself off for that server process and God falls back to "as last set".
  (Idea from drkshrk's dune2 build.)

A removal, a refused command or a new grant ends the earlier state. An offline
player shows nothing active.

**Not seen:** actions that never reach `CanServerExec`, such as the game's own
admin panel buttons or cheats that call their own server functions.

## After a game server update

A Funcom update replaces the server binary, so the vtable slots the gate hooks
move. The gate looks them up again by itself when a map server starts (3-stage
resolver: `offsets.conf` cache, built-in table, live resolver) and caches what
it found in `offsets.conf`. The optional safeguard (`install-safeguard.sh`)
checks every minute that this worked:

* **File guard** (`ensure-dune-fls-gm-gate.sh`): restores the `.so`, whitelist
  and offsets from its vault, and puts the gate's `LD_PRELOAD` line back into
  `runtime/container/run-server.sh` if a stack update shipped one without it.
* **Hook health check** (`check-dune-fls-gm-gate-health.py`): after every map
  server start it rates the gate's start-up summary as `OK`, `DEGRADED`
  (GM works, some optional hooks missing), `FAILED`, `UNSUPPORTED` (no vtable
  slot matched the build) or `NOT_LOADED`, and repairs what it can, each at most
  once per map server and server image:
  * gate not loaded: restart that map server (once more after the file guard
    repaired `run-server.sh`);
  * cached offsets that do not fit the build: drop that build's cache section
    and restart, so the gate resolves the slots from scratch.

  Anything else is reported, never retried in a loop: the gate source then needs
  an update for that build. The result is written to
  `runtime/generated/fls-gm-gate-health.json` and shown in the status card
  (**Hooks found on every map** / **Hooks need attention**, with the reason and
  next step per map). On the host: `check-dune-fls-gm-gate-health.py --status`
  and `journalctl -t dune-fls-gm-gate-health`.

## Security

* The server-side gate checks the player's FLS id (as the server knows it, not
  as the client reports it) against the whitelist when the player unlocks the
  interface and again on every GM command. A player who was removed is demoted
  with their next command and the gate's own cheat toggles are switched off;
  no restart is needed. Effects the game itself already applied (for example
  an active god mode) stay until the player logs out, so the Console offers to
  kick a removed player who is online.
* The game's admin password is never accepted; only the whitelist counts.
* An empty whitelist is a valid state; the optional self-healing guard restores
  the file only when it is missing, so removed ids do not come back.
* The web endpoints are owner-only Settings scopes — never reachable with an API
  key or an addon. There are no public client endpoints.

## Changes

* The command relay (sending GM commands from the Console to a player's client)
  was removed in favour of the Activity log; the idea and the first version of
  the Activity log, the kick on removal and the fixed `LD_PRELOAD` line in
  `run-server.sh` come from drkshrk's dune2 build.
