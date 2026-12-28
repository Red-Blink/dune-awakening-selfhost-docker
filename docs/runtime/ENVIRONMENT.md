# Environment settings

**Status:** Current | **Last Updated:** December 2026

[`.env.example`](../../.env.example) is the reference for each setting: what it
does, its default and its range. This page covers what that file does not: which
part of the stack reads a setting, when a change takes effect, and which
settings the standard Compose deployment does not pass on.

Settings chosen in the Console are mostly stored in `runtime/generated/`, not in
`.env`. Where a setting exists in both places, the Console's saved value wins;
the auto-refill settings are one example.

## Who reads `.env`

| Reader | How it gets settings | When a change applies |
|---|---|---|
| Host scripts (`dune ...`) | Read `.env` when the command runs | The next command |
| Game services and maps | The start script passes values to the container | When that service or map is next started |
| Autoscaler | `start-autoscaler.sh` passes a fixed list of values | After `dune autoscaler restart` |
| Console | Only the variables named under `environment:` in `docker-compose.web.yml` | After `dune console reload` |

`dune console reload` recreates the Console container without rebuilding its
image and does not touch the game server. Restarting the container with
`docker restart` is not enough, because Docker fixes a container's environment
when it is created.

A few Console features read `.env` directly instead, including the server
identity settings, the map startup and memory protection settings and the
idle unload delay.

## Upgrading an existing Console

Review your existing `.env` before updating. Compose now passes database limits,
queue timings, `ADMIN_STATUS_CACHE_MS` and `DUNE_DISCORD_ADAPTER_TOKEN_FILE` to the
Console. Earlier examples set `ADMIN_DB_POOL_SIZE=5`, which Compose ignored.
Remove the line to keep the previous default of 12 connections, or leave it
in place if you want five. If both Discord file paths are set,
`DUNE_BOT_API_TOKEN_FILE` still takes priority.

Use positive whole milliseconds for the queue settings. Invalid values fall
back to the defaults in `.env.example`. The polling interval also falls back to
5 seconds if it exceeds 2,147,483,647 ms. The 30-second disconnect window
protects queued writes, including base deletions, during database reconnects.
Only set a shorter window if you know how long your maps take to reconnect.
An explicit `0` disables an individual database timeout or the status cache.

## Settings that do not reach the Console

`docker-compose.web.yml` has no `env_file`, so a variable missing from its
`environment:` list never reaches the Console. These settings are read by the
Console but are not in that list, so **setting them in `.env` has no effect** in
the standard deployment. The Console uses its built-in default.

| Setting | Default in use |
|---|---|
| `METRICS_PROMETHEUS_PORT` | 9090 |
| `DUNE_SYSTEMD_HELPER_IMAGE` | `redblink-dune-docker-console:dev` |
| `DUNE_DISCORD_WRITES_ENABLED` | Off |

`DUNE_DISCORD_WRITES_ENABLED` is left out on purpose: forwarding it would allow
Discord broadcasts on servers whose `.env` already sets it. Host scripts still
read the other two.

All three apply when you run the API outside Compose, as in local development.

## Adding a setting

A new variable that the Console reads needs three changes together: the code,
an entry in `.env.example`, and a line under `environment:` in
`docker-compose.web.yml`. The Compose default must match the one in the code.
`console/api/test/composeEnvForwarding.test.js` fails when a documented setting
is not forwarded.

## Related

- [Command reference](CLI.md)
- [Operator guide](../operator-guide.md)
- [Multiple servers on one public IP](MULTI-SERVER-SINGLE-PUBLIC-IP.md), for ports
- [Performance troubleshooting](PERFORMANCE-TROUBLESHOOTING.md)
