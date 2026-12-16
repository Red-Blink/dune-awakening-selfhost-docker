# GM Ingame Console — operator folder

This folder backs the **Experimental Features → GM Ingame Console** tab in the
Dune Docker Console. It is part of an opt-in, FLS-gated GM / mod-testing system
for **self-hosted** servers (BattlEye off). It is dormant until an operator
installs the server-side gate and stages the client payload.

## Contents

| Path | Purpose |
| :--- | :--- |
| `CLIENT-SETUP-EN.md` | English instructions shown in the tab and bundled in the download. |
| `client-files/` | Operator-staged client payload (`dwmapi.dll` + `ue4ss/`). Not committed. |
| (generated) `../generated/gm-console-client-files.zip` | Built on demand by `dune gm-console pack`. |

## Stage the client payload

Copy the client package (the GM System `Client-Files/` contents) into
`runtime/gm-console/client-files/` so it looks like:

```
runtime/gm-console/client-files/
├── dwmapi.dll
└── ue4ss/ …
```

Then the **Download Client Files** button serves it, the same package for every
player, with `CLIENT-SETUP-EN.md` at the root of the ZIP (the API calls
`dune gm-console pack` to build the ZIP). Without a staged payload the button
reports "not staged".

## Server-side gate

The actual elevation gate (`libdune_fls_gm_gate.so`, `fls-gm-whitelist.txt`,
`offsets.conf`) lives in `patches/fls-gm-gate/` and is loaded via `LD_PRELOAD`
in `runtime/container/run-server.sh`. See that folder's README.

## CLI

```
dune gm-console status            # install / active state (JSON)
dune gm-console player-lookup <fls>
dune gm-console whitelist-list
dune gm-console whitelist-add <fls>
dune gm-console whitelist-remove <fls>
dune gm-console client-status
dune gm-console pack
```

## Upgrading from the command relay

Earlier versions could send GM commands from the console to a player's client.
That relay was removed. On a server that ran it, these leftovers can be deleted:

- `runtime/gm-console/client-files/ue4ss/Mods/DuneDevModMenu/DuneGmRelay.dll`
  (`pack` already leaves it out of the download)
- `runtime/gm-console/client-files/ue4ss/Mods/DuneDevModMenu/gm-relay.ini`, if present
- `runtime/secrets/gm-relay-secret.txt` and `runtime/secrets/gm-relay-token.txt`
- `runtime/generated/gm-relay-queue.json`

Players with an older client keep polling `/api/gm-relay/*` every two seconds,
which the console now answers with 401. Give them the current client package
(its `main.lua` no longer loads the DLL) and have them delete `DuneGmRelay.dll`
and `gm-relay.ini` from `ue4ss\Mods\DuneDevModMenu`.
