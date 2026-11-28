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
dune voice-relay enable            # UDP 19790
dune voice-relay enable --port N   # another port
dune restart director              # restarts Survival_1 too
```

`enable` builds the relay image (`runtime/voice-relay`), starts the `dune-voice-relay` container
and waits for its health check. It refuses a port inside the game servers' UDP ranges (client
and server-to-server ports, base to base+33) or one already in use. The Director restart makes
it issue voice tokens (`[GmeSettings]` in `director_config.ini`); until then the relay rejects
every client.

Forward the UDP port on your router to this host, the same way as the game ports. Players on
your own network don't need the forward if they connect to the server's LAN address.

- `dune voice-relay status`: whether it is enabled, the container's health, and whether the
  Director issues tokens.
- `dune voice-relay disable`: stops and removes the container and image. Restart the Director
  to stop issuing tokens.
- A reinstall (`install.sh`) rebuilds and restarts the relay when it was enabled.

The choice is stored in `runtime/generated/voice-relay.env`.

## How clients find it

With `relay=auto` in the client's `gmeshim.ini`, the client file uses the address of the server
the game is logged into (its connection to the battlegroup RabbitMQ, TCP 31982) and relay port
19790, so nothing per-server needs to be handed out. `auto:<port>` changes the port when you
enabled the relay on another one; `relay=host:port` sets both. The client logs
`no voice relay answering at ...` when the port isn't reachable.

## Security

- Each client must present the voice token the Director issues at login. The relay decrypts it
  with the GME AppKey (`runtime/secrets/gme-appkey.txt`, 16 characters, created on the first
  `enable` and kept across disable/enable) and checks that its voice ID and room match what the
  client claims. Without a valid token a client gets nothing.
- The token is only sent after an X25519 key exchange. All later traffic is AES-128-GCM with
  per-direction keys, sequence numbers and a replay window.
- Before authentication the relay never answers with more bytes than it received, so it can't be
  used to amplify traffic.
- Clients only receive audio from players in the same room (map instance) and within their
  receive range.
- The container runs as the host user with a read-only filesystem, no capabilities, and CPU,
  memory and process limits (`docker-compose.voice-relay.yml`).

## The client file

The gme-voice-shim file modifies the game client. Only use it with BattlEye off (`-nobattleye`)
on self-hosted servers: a modified client file on an official server risks a ban. Install and
restore it with the scripts that come with it.

The wire protocol is documented in `runtime/voice-relay/protocol.go`.

## Credits

- **Red-Blink** (maintainer of this project): the original GME voice hand-off, which established
  that the client's AppID is fixed in `Audio.pak` and started this work.
- **Kenny**: in-game testing as the second player, including the first two-player session where
  both players heard each other through the relay.
