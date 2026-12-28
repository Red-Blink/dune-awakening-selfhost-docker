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

## Settings that do not reach the Console

`docker-compose.web.yml` has no `env_file`, so a variable missing from its
`environment:` list never reaches the Console. These settings are read by the
Console but are not in that list, so **setting them in `.env` has no effect** in
the standard deployment. The Console uses its built-in default.

| Setting | Default in use |
|---|---|
| `ADMIN_DB_POOL_SIZE` | 12 (`.env.example` shows 5) |
| `ADMIN_DB_CONNECT_TIMEOUT_MS` | 3000 |
| `ADMIN_DB_QUERY_TIMEOUT_MS` | 15000 |
| `ADMIN_DB_STATEMENT_TIMEOUT_MS` | 15000 |
| `ADMIN_REFILL_FLUSH_INTERVAL_MS` | 5000 |
| `ADMIN_REFILL_DOWN_DWELL_MS` | 30000 |
| `ADMIN_REFILL_MAX_AGE_MS` | 604800000 (7 days) |
| `ADMIN_REFILL_RETRY_DELAY_MS` | 60000 |
| `ADMIN_BASE_DELETE_MAX_AGE_MS` | 604800000 (7 days) |
| `ADMIN_BASE_DELETE_RETRY_DELAY_MS` | 60000 |
| `ADMIN_STATUS_CACHE_MS` | 5000 |
| `DUNE_DISCORD_WRITES_ENABLED` | Off |
| `DUNE_DISCORD_ADAPTER_TOKEN_FILE` | Unset; use `DUNE_BOT_API_TOKEN_FILE` |

They do apply when you run the API outside Compose, as in local development.

## Adding a setting

A new variable that the Console reads needs three changes together: the code,
an entry in `.env.example`, and a line under `environment:` in
`docker-compose.web.yml`.

## Related

- [Operator guide](../operator-guide.md)
- [Command reference](CLI.md)
- [Multiple servers on one public IP](MULTI-SERVER-SINGLE-PUBLIC-IP.md), for ports
- [Performance troubleshooting](PERFORMANCE-TROUBLESHOOTING.md)
