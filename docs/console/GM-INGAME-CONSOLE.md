# GM Ingame Console (experimental)

An opt-in, FLS-gated game-master toolkit for **self-hosted** Dune: Awakening
servers, surfaced in the Console under **Server Operations → Experimental
Features → GM Ingame Console**. It is off by default and changes nothing until
an operator installs the server gate and authorizes players.

## What it adds to the Console

| Area | Behaviour |
| :--- | :--- |
| **Status** | Shows whether the server gate is installed, whether the `LD_PRELOAD` is configured, whether it is loaded in the live server process, the build id, and how many players are authorized. |
| **Guide + screenshots** | Plain-language explanation of what the in-game GM interface unlocks, with the nine panel screenshots (Quick Cheats first). No console commands are shown. |
| **Client download** | Serves the client mod package as a ZIP, with English setup instructions. Built on demand from an operator-staged payload. |
| **Authorized players** | Add players by 16-char FLS ID; the Console checks the ID against the server and shows the matching character name before you add it, so you never authorize the wrong account. List / remove entries. |
| **Command relay** | Every command of the in-game GM interface (111 commands in 8 categories: Player, Items & Sets, Vehicles & Map, World & Weather, Build & AI, Worm & Spice, Debug & Tools, Server & Log), with typed inputs, search, relay connection status and live delivery / execution status. |

## Architecture

```
Web (ExperimentalFeaturesPanel → GmIngameConsole)
  → /api/gm-console/*  (api/src/server.js, scopes in api/src/actions.js)
    → dune gm-console … (runtime/scripts/gm-console.sh)
      → status: inspects runtime/container + live process
      → whitelist: edits runtime/container/fls-gm-whitelist.txt + Postgres name check
      → pack: zips runtime/gm-console/client-files → generated zip
  → /api/gm-console/relay*  (queue, api/src/gmRelay.js)
  ← /api/gm-relay/poll|ack  (player's DuneGmRelay.dll, relay token)
      → main.lua runs the command via ServerExecRPC (gate-checked)
```

The elevation gate itself is `patches/fls-gm-gate/` (loaded via
`runtime/container/run-server.sh`).

## Command relay

1. The admin picks an authorized player (or everyone), a category and a
   command, fills its inputs and presses **On / Off**, **Toggle** or **Run**.
   The API only accepts a command **key**, the action and typed parameter
   values; `api/src/gmRelayCatalog.js` validates them (ranges, allowed
   characters, fixed choices) and builds the exact console commands of the
   in-game GM interface. Test profiles send several commands at once.
2. The command waits in `runtime/generated/gm-relay-queue.json` for up to five
   minutes.
3. The target's client package (`DuneGmRelay.dll`) polls
   `GET /api/gm-relay/poll?fls=…` every two seconds with the per-server relay
   token (`runtime/secrets/gm-relay-token.txt`, embedded in the downloaded
   package as `gm-relay.ini`). Only FLS ids on the whitelist receive commands.
4. `main.lua` runs the command through `ServerExecRPC`. If the player has not
   pressed the GM key yet this session, it requests authorization silently
   (without opening the menu) first. The result (`executed` / `denied` /
   `failed`) is posted back to `/api/gm-relay/ack` and shown in the tab.

**Limits.** The game's GM cheats only affect the player who issues them, so a
command can only reach a player who is on the whitelist, online and running the
client package with BattlEye off. Unregistered players cannot be given GM
effects this way.

## Command screenshots

Captured from the static console preview (fictional sample players).

**Target, relay status, categories and search**

![Target, relay status, categories and search](images/gm-console-commands/00_overview.webp)

**Player — 31 commands**

![Player — 31 commands](images/gm-console-commands/01_player.webp)

**Items & Sets — 2 commands**

![Items & Sets — 2 commands](images/gm-console-commands/02_items_sets.webp)

**Vehicles & Map — 12 commands**

![Vehicles & Map — 12 commands](images/gm-console-commands/03_vehicles_map.webp)

**World & Weather — 16 commands**

![World & Weather — 16 commands](images/gm-console-commands/04_world_weather.webp)

**Build & AI — 11 commands**

![Build & AI — 11 commands](images/gm-console-commands/05_build_ai.webp)

**Worm & Spice — 30 commands**

![Worm & Spice — 30 commands](images/gm-console-commands/06_worm_spice.webp)

**Debug & Tools — 8 commands**

![Debug & Tools — 8 commands](images/gm-console-commands/07_debug_tools.webp)

**Server & Log — 1 command**

![Server & Log — 1 command](images/gm-console-commands/08_server_log.webp)

**Recent commands with delivery / execution status**

![Recent commands with delivery / execution status](images/gm-console-commands/09_recent_commands.webp)

## Security

* Every elevation is checked against the authoritative server whitelist on each
  attempt; access can be revoked instantly with no restart.
* The web endpoints are owner-only Settings scopes — never reachable with an API
  key or an addon.
* The admin API only accepts a safelisted command **key**; the key→command
  map lives in the console. The client endpoints need the per-server relay
  token, are rate-limited, and only serve whitelisted FLS ids.
