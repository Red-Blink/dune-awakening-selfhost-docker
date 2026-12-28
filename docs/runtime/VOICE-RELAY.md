# Voice relay (proximity voice chat)

Current. Optional, off by default.

The game's proximity voice chat runs on Tencent GME, and the client's GME AppID is fixed in
`Audio.pak`, so a self-hosted server can't use Tencent's voice service. The voice relay replaces
it. Players who install the **gme-voice-shim** client file (a replacement `gmesdk.dll`,
distributed separately) send their microphone audio to the relay. The relay forwards it to
players in the same map within voice range, and the game plays it from the speaking player's
character, with the in-game talking indicators.

Players without the client file are unaffected: they hear nothing and send nothing, as before.

## Turning it on

```bash
dune voice-relay enable                     # UDP 19790, 100 m voice range
dune voice-relay enable --port N            # another port
dune voice-relay enable --max-range 15000   # voice range cap in cm (1000-50000)
dune restart director                       # restarts Survival_1 too
```

`enable` builds the relay image (`runtime/voice-relay`), starts the `dune-voice-relay` container
and waits for its health check. It refuses a port inside the game servers' UDP ranges (client
and server-to-server ports, base to base+33) or one already in use. The Director restart makes
it issue signed voice tokens (see [Voice tokens](#voice-tokens)); until then the relay rejects
every client. `--app-id N` changes the GME AppID the Director writes into its tokens and the relay
expects (default 1000000001).

Other `enable` options, saved for later runs (`dune voice-relay configure` takes the same options
and changes them while the relay is on, without resuming a paused relay or starting one that is
stopped with the battlegroup):
- `--token-ttl H`: hours a voice token stays valid (1-168, default 24). Needs a Director restart.
- `--bitrate BPS`: the Opus bitrate clients send at (12000-64000, default 24000).
- `--public-host HOST|auto`: a relay address for clients using `relay=auto`, when the relay isn't
  on the game server's address. `auto` (the default) clears it.
- `--min-shim N|none`: the oldest client file version allowed to connect; older ones log that
  the player must update their kit. `none` (the default) allows any.

The bitrate, public host, minimum version, port and range reach players in their next token,
without a Director restart.

After updating Dune Docker, restart the Director once. Each Director start checks whether the
relay's source changed; if it did, it first rebuilds the token library and the running relay, so
one restart moves both to the new version. If that build fails, it warns and keeps the old library.

Forward the UDP port on your router to this host, the same way as the game ports. Players on
your own network don't need the forward if they connect to the server's LAN address.

- `dune voice-relay status`: whether it is enabled or paused, the container's health, the relay's
  identity fingerprint, whether the Director issues signed tokens, and the state of the
  [presence feed](#kicks-bans-and-voice-blocks).
- `dune voice-relay pause` / `resume`: turns voice off or back on without a Director restart.
  Pause stops the relay, and new tokens tell clients that voice is off, so they stop trying.
  Players get voice back with their next token (a map change or relog) after `resume`. These two
  are command-line only; the Console shows Paused but has no button for them yet. Saving settings
  or rotating the key doesn't resume it.
- While it is enabled and not paused, `dune status` and the Console's Readiness & Health checklist list the
  `dune-voice-relay` container and its UDP listener next to the other services.
- It runs with the battlegroup: `dune stop` (and Stop in the Console) stops the relay too, and
  `dune start` or a battlegroup restart starts it again. It stays enabled, and the key and
  identity don't change.
- `dune voice-relay disable`: stops and removes the container and image. Restart the Director
  to stop issuing tokens.
- `dune voice-relay rotate-key`: replaces the GME AppKey and restarts the relay if it is running (or
  should be: not while paused or the battlegroup is stopped). Every token issued so far stops working; restart the Director so players get new ones. Use it if a token
  or the key may have leaked.
- A reinstall (`install.sh`) rebuilds and restarts the relay when it was enabled, and warns if
  it doesn't come up.

### BattlEye

The relay can't be used while the server has BattlEye on: players would have to run BattlEye, and
BattlEye blocks the voice client file. "On" means `BattlEye Anti-Cheat` (User Settings > Server Security,
`BattlEye.Enabled`) is enabled globally or for any map or partition.
- **Turning it on is refused.** `dune voice-relay enable` and the Console both say that BattlEye is not
  compatible with the Voice Relay and must be disabled first. The command exits with status 3.
- **If BattlEye is turned on later,** the relay keeps working until the battlegroup restarts, because that
  is when BattlEye takes effect. At that restart the Director start stops the relay, turns voice tokens off
  and logs a warning. `dune voice-relay status` and Settings then show that it was stopped because of
  BattlEye. Turn BattlEye off and restart the battlegroup before turning the relay back on.

### From the Console

**Settings > API & Integrations > Voice Relay** does the same as the commands above, for the owner tier only.
The on/off switch, the Director restart button and any warning stay above the tabs:
- **Status**: the relay's state, port, range, voice tokens and presence;
- **Settings**: set the UDP port and the voice range, copy the relay identity fingerprint, rotate the key;
- **Player Notices**: set the [player notices](#player-notices);
- **Voice Blocks**: see and remove [voice blocks](#kicks-bans-and-voice-blocks); the tab shows how many there are;
- **Log**: the relay's log while the relay is on. It refreshes every 10 seconds while the tab is shown and can
  be downloaded. It reads `GET /api/logs/voice-relay` (`logs:read`), which the Logs page also offers while the
  relay's container exists.

The section also explains to the owner that players need the client file and BattlEye off.

When a change needs it, the section shows "Restart the Director to apply the change" with a button. That
restart goes through the restart queue like any other, and it restarts Survival_1. The Console never reads the
secret files. It shows the fingerprint the relay prints, and it decides whether the Director is out of date by
comparing the Director's start time with `runtime/generated/voice-relay.director-stamp`. `voice-relay.sh`
touches that file only when something the Director loads at start changes: on/off, the AppID, the key, the token
lifetime, or the token library itself. A port or range change applies without restarting the Director.

The Voice Tokens tile reads Signed, Paused, Off, Director Stopped (while the battlegroup is stopped), or Restart
Needed (also when the running Director doesn't load the signed-token library yet, which shows the restart notice too).
The Presence tile reads Live, Stale (with what to check), Starting, Paused, Stopped or Off.

| Route | Action |
|---|---|
| `GET /api/settings/voice-relay` | `settings:read` |
| `POST /api/settings/voice-relay` | `settings:write` |
| `POST /api/settings/voice-relay/rotate-key` | `settings:write` |
| `GET`, `POST /api/settings/voice-relay/notices` | `settings:read`, `settings:write` |
| `GET /api/players/voice-blocks` | `players:voice-block` |
| `GET`, `POST`, `DELETE /api/players/{playerId}/voice-block` | `players:voice-block` |
| `DELETE /api/players/voice-blocks/{flsId}` | `players:voice-block` |

The settings are stored in `runtime/generated/voice-relay.env` (see [Files](#files)).

## How clients find it

With `relay=auto` in the client's `gmeshim.ini`, the client file uses the address of the server
the game is logged into (its connection to the battlegroup RabbitMQ, TCP 31982) and the relay port
from the player's voice token, so nothing per-server needs to be handed out. A `--public-host`
in the token replaces the game server's address. `auto:<port>` forces a port, and
`relay=host:port` sets both and ignores the token. The client logs
`no voice relay answering at ...` when the port isn't reachable. Client files older than version 3
don't read the token, so they use port 19790 unless told otherwise.

### Relay identity

The relay has its own long-term key (`runtime/secrets/voice-relay-identity.txt`, created on the
first `enable`). The client file remembers that key the first time it connects to an address
(`%LOCALAPPDATA%\GmeProxy\relay-pins.ini`) and refuses a different one later, logging
`relay identity changed for <address>`. Someone who intercepts a player's traffic can't then
pose as the relay to collect their token. To protect the first connection too, give players the
fingerprint from `dune voice-relay status` and have them set `relay_pin=<fingerprint>` in
`gmeshim.ini`.

Keep the identity file when you move or rebuild the server. If it is lost or replaced, each
player has to delete that address's line in `relay-pins.ini` (or update `relay_pin`).

## Voice tokens

The Director's own `libAuthbuffer.so` makes unsigned tokens that never expire. While the relay
is enabled, `start-director.sh` mounts a replacement built from `runtime/voice-relay/authbuffer`
(copied to `runtime/generated/voice-auth/` by `enable` and `reconcile`), which issues signed tokens
instead:

`"DVT2" | issued | expires | AppID | nonce | voice ID | room | hints | HMAC-SHA256(AppKey)[:16]`

- The relay accepts only these. It checks the signature with the GME AppKey
  (`runtime/secrets/gme-appkey.txt`: 16 letters and digits, created on the first `enable` and kept
  across disable/enable), the expiry, and that the voice ID and room match what the client claims
  and the room belongs to this battlegroup. Any edit to a token breaks the signature.
- A token is valid for `--token-ttl` hours (default 24). The Director issues one at login and on
  each map change. A player the game says is online keeps theirs past that, up to 7 days. When a
  connected client's token runs out otherwise, the relay ends its session; the client logs
  `voice token expired; change map or relog` and waits for a new one instead of retrying.
- The hints (relay port, range, bitrate, voice on/off, minimum client version, optional host) come
  from `runtime/generated/voice-auth/conf/token.conf`, which the Director reads for every token. They
  are signed but readable by the client; they only steer the client, and the relay enforces range on
  its own.
- If the library is missing when the Director starts, it logs a warning and issues stock tokens,
  which the relay refuses (see [Troubleshooting](#troubleshooting)).
- A game update could change how the Director calls the library. The symptom would be the relay
  rejecting every token after an update; disable the relay and report it.

## Kicks, bans and voice blocks

A second container, `dune-voice-presence`, tells the relay who is online, kicked, banned or voice
blocked. It reads the game database every 5 seconds over a read-only connection, and the kicks and
rules files every second, and writes one file the relay mounts read-only. It opens no port and has
neither of the relay's secrets; the relay has no database access. It starts, stops, pauses and
rebuilds with the relay.

| Situation | What the relay does |
|---|---|
| Kicked (Console, `dune admin kick`, or kick all) | Ends the session and refuses every token issued up to then, within about 2 seconds. Logging in again gives a new token, which works |
| Left the game (logout, crash, a kick from elsewhere) | Ends the session and refuses tokens issued more than 30 seconds before, within about 7 seconds |
| Banned in the Console | Refuses the account, speaking and listening, for as long as the ban lasts |
| Voice blocked | Drops the player's voice. They still hear others |
| Online, token past its lifetime | Keeps working, up to 7 days after it was issued |

**Voice blocks.** In a player's Admin tab, **Block Voice** lasts 15 minutes, 1 hour, 24 hours, 7 days
or until removed. It follows the account to any character. The player is told by whisper, with the
reason, and again when it ends; a player who is offline is told when they are next in game (within 7
days). Settings > Voice Relay > Voice Blocks lists every block and can remove one for a renamed or deleted character.
Owners and admins can do this by default (`players:voice-block`); an API key needs the action named
explicitly.

**If the feed isn't working,** everything it already said about kicks, bans, blocks and disconnects stays
in force, and tokens end at `--token-ttl` again.
- *Stale* (it runs but can't read the database): new kicks, bans and blocks still apply; new disconnects don't.
- *Stopped*: nothing new applies until it runs. Docker restarts it if it fails.

If the list of blocks or bans can't be read, the Console leaves the rules in force alone and says so,
rather than unblocking anyone. Restoring a system backup restores the blocks; start the battlegroup
afterwards, which recreates both containers.

## Player notices

Settings > Voice Relay > Player Notices. Both are whispers from the server, sent while the Console is
running and once the player's chat is ready.

- **Joined notice** (on by default): tells a player the server sees them on the relay. *First join and
  recoveries* sends it the first time an account joins, and at the first login that works after one that
  didn't. *Every login* sends it once per login, not on map changes. A voice-blocked player is told that instead.
- **Setup tip** (off by default): sent each login to a player who has been in game for 90 seconds and
  hasn't joined the relay in that login, until they answer the whisper with `voice off` (`voice on` brings it
  back). The message says so, and the answer is confirmed. If answers can't be read (RabbitMQ in `exec` mode, or
  its management API unreachable), it is sent once per account instead. It isn't sent while the relay can't vouch for that: up for
  less than 3 minutes, unhealthy, paused, BattlEye on, unsigned tokens, or presence not live. A player whose login was refused has
  the client file and gets none. **Clear Opt-Outs** lets it reach players who stopped it; **Send Tip Again**, shown
  while answers can't be read, lets everyone get it once more.

To read the answers, the Console receives whispers addressed to the server (`Server#4242`) and no others, and
only while the tip is on. It acts on those two phrases and drops everything else without storing or logging it.

The tip tells players to install a modified game file; the default text says it is for self-hosted
servers only. Change the text and address (https) to point at your own guide. Turning a notice on says
nothing to players already in game.

## Logs and monitoring

**Relay.** Read it in the Console (Settings > Voice Relay > Log, or the Logs page's
`voice-relay` entry) or with `docker logs dune-voice-relay`. It logs:
- startup: port, identity fingerprint, range and room prefix;
- each join (voice ID, room, address, and when the token expires) and each leave;
- each rejection with the reason, at most one line per address every 10 seconds;
- an address blocked after 5 failed logins;
- a connected player's voice blocked or unblocked, and why a session was ended (`kicked`, `left the
  game`, `refused by the server`, `token expired`);
- once a minute while anyone is connected, or when something was rate-limited: players and rooms,
  packets and KB in and out, audio frames received, forwarded and blocked, packets dropped by each rate
  limit, and rejection lines not logged.

`VOICE_RELAY_LOG_PINGS=1` in `voice-relay.env` (then `dune voice-relay reconcile`) also logs every
PING's source address, for checking a port forward. The container's CPU and memory appear in the
optional metrics stack (cAdvisor, `docker-compose.metrics.yml`).

**Client.** Each player's log is in `%LOCALAPPDATA%\GmeProxy\` (`gmeproxy-*.log`). It logs the
client version, how it found the relay, identity pinning, joins and rejections, what each new token
asks for (`voice token: port 19790, range 10000 cm, ..., valid 24 h`), and once a minute while
connected: frames sent, received, concealed, lost (with %) and late, how often playback ran dry, and
the round trip to the relay. It never logs the token itself.

## Troubleshooting

| Seen where | Message or sign | Cause | Fix |
|---|---|---|---|
| Client log | `no voice relay answering at <host>:<port>` | The UDP port isn't reachable | Forward the port to this host; check with `VOICE_RELAY_LOG_PINGS=1` that PINGs arrive |
| Relay log | `stock Director token: ...` | The Director started without the signed-token library | `dune voice-relay reconcile`, then `dune restart director` |
| Console | Voice Tokens: Restart Needed | A change the Director loads at start isn't live yet | Restart the Director (the button in the section) |
| Relay and client logs | `token expired` / `voice token expired; change map or relog` | The player's token outlived `--token-ttl` | The player changes map or relogs; raise `--token-ttl` if it happens often |
| Client log | `relay identity changed for <address>` | The relay's identity file was replaced, or someone is in the path | If you replaced it, players delete that line in `relay-pins.ini`; otherwise investigate |
| Client log | `this server needs voice shim version N or newer` | The player's client file is older than `--min-shim` | The player installs the current client file |
| Client log | `voice is turned off on this server` | The relay is paused, disabled, or stopped for BattlEye | `dune voice-relay resume`, or see [BattlEye](#battleye) |
| Relay log | `blocking new handshakes from <address>` | 5 failed logins in a minute from that address | Wait a minute; check that player's client log for why the logins fail |
| Settings, `dune voice-relay status` | Presence: Stale | The feed can't read the database | Check that the battlegroup is running; after changing the database password or port, `dune voice-relay reconcile`. Details: `docker logs dune-voice-presence` |
| Relay log | `left ...: kicked`, `left the game` or `refused by the server` | The player was kicked, left, or is banned | Nothing: logging in again gives a new token (a banned player stays refused) |
| `dune voice-relay enable` | exit status 3 | BattlEye is on | See [BattlEye](#battleye) |
| Relay log | Every login rejected after a game update | The Director now calls the token library differently | `dune voice-relay disable` and report it |

## Files

| Path | What it holds | Notes |
|---|---|---|
| `runtime/generated/voice-relay.env` | Settings: on/off, port, AppID, range, bitrate, token lifetime, public host, minimum client version, paused, why it stopped | Read as data, never sourced; 0600 |
| `runtime/secrets/gme-appkey.txt` | The GME AppKey that signs and checks tokens | Secret, 0600; **back it up** when moving the server |
| `runtime/secrets/voice-relay-identity.txt` | The relay's long-term identity key | Secret, 0600; **back it up**, or every player's pin breaks |
| `runtime/generated/voice-auth/libAuthbuffer.so` | The signed-token library the Director mounts | Rebuilt by `enable` / `reconcile` |
| `runtime/generated/voice-auth/source.sha256` | What that library was built from | Tells a Director start whether to rebuild |
| `runtime/generated/voice-auth/conf/token.conf` | The hints put in each token | No secret; rewritten at each change and Director start |
| `runtime/generated/voice-presence/state.tsv` | What the feed last told the relay: voice IDs, online, kicked, blocked | 0600, rewritten every few seconds, not in system backups |
| `runtime/generated/voice-moderation/rules.tsv` | Voice blocks and bans, by account | Written by the Console, 0600 |
| `runtime/generated/voice-moderation/kicks.tsv` | Recent kicks, by account | 0600, dropped after 7 days |
| `runtime/generated/voice-blocks.json` | The voice blocks, with reasons and who made them | Written by the Console, 0600 |
| `runtime/generated/voice-notices.json` | Notice settings and who was already told | Written by the Console, 0600 |
| `runtime/generated/voice-relay.director-stamp` | When a Director-loaded setting last changed | Compared with the Director's start time |
| `runtime/generated/voice-relay.lock` | Serialises changes from the CLI, Console and Director start | |

## Removing it

`dune voice-relay disable` stops and removes both containers and images, and a Director restart then
issues stock tokens again (`start-director.sh` mounts the library only while the relay is
enabled). The key, identity and token library stay, so turning it back on keeps every player's
pin. To remove everything, disable it, restart the Director, then delete
`runtime/generated/voice-relay.env`, `runtime/generated/voice-auth/`, `runtime/generated/voice-presence/`,
`runtime/generated/voice-moderation/`, `runtime/generated/voice-blocks.json`, `runtime/generated/voice-notices.json`,
`runtime/generated/voice-relay.director-stamp`, `runtime/generated/voice-relay.lock`,
`runtime/secrets/gme-appkey.txt` and `runtime/secrets/voice-relay-identity.txt`.

## Security

- Each client must present a signed voice token (above). Without a valid one a client gets
  nothing.
- An address that fails to log in 5 times within a minute is refused new handshakes for a minute.
  Per-address limits treat a whole IPv6 /64 as one address, since one host usually controls a /64.
- New handshakes are rate-limited per address and in total, and a resent HELLO gets its earlier
  CHALLENGE back instead of new key agreements, so repeated handshakes can't tie up the CPU.
  Replies to addresses that haven't finished a handshake (PONG, RETRY) are rate-limited too.
- A voice ID that is already connected can only be taken over from the same IP address, or after
  the live session has been silent for 3 seconds, so a copied token can't keep kicking its owner.
- A client only starts a session after proving it receives at its address (a cookie the relay
  sends back), and the relay then only talks to that address. No reply the relay sends to an
  unproven address is larger than the packet that caused it, so it can't be used to flood
  someone else.
- The token is only sent after the X25519 key exchange. All later traffic is AES-128-GCM with
  per-direction keys, sequence numbers and a replay window.
- Clients only receive audio from players in the same room (map instance) within range. The
  range a client asks for is capped at `--max-range` (default 10000 cm, 100 m, the game's own).
- The container runs as the host user with a read-only filesystem, no capabilities, and CPU,
  memory and process limits (`docker-compose.voice-relay.yml`). The image defaults to UID 1000;
  run with `sudo`, `dune voice-relay` uses the installation's owner.
- Pending handshakes are limited per address, per IPv6 /48, and in total, and the per-address
  rate-limit tables have a fixed size, so forged source addresses can't exhaust memory or every
  pending slot.

### Known limits

- **A voice block is per account.** It can't stop someone using a second account.
- **Story instances** can show a player as offline while they play. Their voice there ends at the token's
  lifetime rather than being extended.
- **Positions come from the client.** The relay has no live view of where characters are, so a
  modified client can claim to stand anywhere in its room and hear the players near that spot.
- **A leaked token works until it expires** (up to `--token-ttl` hours), though only from the
  owner's IP while the owner is connected, and only until the owner next leaves the game, changes map
  or is kicked. `rotate-key` plus a Director restart ends every token
  at once.
- **Players behind one address share its limits.** Five failed logins block new handshakes from
  that IPv4 address or IPv6 /64 for a minute, so one misbehaving client behind a shared address
  (a household, carrier-grade NAT) can hold up the others' joins for that minute.

## The client file

The gme-voice-shim file modifies the game client. Players use it only with BattlEye off on their
side, by adding `-nobattleye` to the game's launch options, and only on self-hosted servers: a
modified client file on an official server risks a ban. (That launch option is the player's
game; the server's own BattlEye setting is the one described under [BattlEye](#battleye).) Install and
restore it with the scripts that come with it.

The wire protocol is documented in `runtime/voice-relay/protocol.go`.

## Credits

- **Red-Blink** (maintainer of this project): the original GME voice hand-off, which established
  that the client's AppID is fixed in `Audio.pak` and started this work.
- **Kenny**: in-game testing as the second player, including the first two-player session where
  both players heard each other through the relay.

## Change log

Feature-level changes to the voice relay, newest first.

| Release | Date | Change |
|---|---|---|
| Unreleased | 2026-11 | The voice relay: the `dune voice-relay` command, Settings > Voice Relay with Status, Settings, Player Notices, Voice Blocks and Log tabs, Readiness & Health rows, signed expiring voice tokens with client hints, pause/resume, BattlEye refusal, per-minute logging, kicks and bans that end voice, voice blocks, player notices, and CI tests. |
