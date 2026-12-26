# Dune Console Discord API Adapter Contract

**Status:** Current | **Last Updated:** December 2026

## Purpose

The Discord API Adapter is the protected server-side boundary between a Discord companion bot (maintained outside this repository) and Dune Docker Console. Operator setup is in [discord-integration/README.md](../discord-integration/README.md).

The adapter is read-mostly. Its live routes cover:

- Server status, readiness, services, maintenance (readiness output), version, servers, ports and database health.
- Population, map state, announcements and backup list metadata.
- Capped, redacted service logs.
- Operational summaries (`ops/activity`, `combat`, `resources`, `economy`, `inventory`, `soc`, `prometheus`).
- Player link, unlink, identity, inventory, storage and item search, and guild storage and search for a linked player.
- An opt-in in-game broadcast.

The authoritative route list, minimum tier per command and parameters come from `GET /api/integrations/discord/catalog` (bearer token only, `protocolVersion` 2). The health response also reports `liveRoutes` and `plannedRoutes`.

The bot must not call broad WebUI routes directly. It must call adapter routes that understand Discord actor context and enforce capability policy server-side.

## Design Requirements

1. The bot authenticates with a dedicated Dune bot API token, not the WebUI admin password.
2. Every route except `health`, `catalog` and `version` takes Discord actor context and enforces capability authorization server-side.
3. Public-safe responses must not expose internal IPs, SSH hosts, DB URLs, tokens, raw `.env`, stack traces, host paths, or backup filesystem paths.
4. The only writes are:
   - Player-link bookkeeping in the console's own `dune.discord_player_links` and `dune.discord_pending_links` tables (`player-link:write`, player and above). Linking also whispers a verification code to the online player.
   - `POST /broadcast` (`broadcast:send`, admin and owner), available only when `DUNE_DISCORD_WRITES_ENABLED` is true on the console. `health` reports this as `writesEnabled`.
5. No other game-data mutation, destructive action, credential, Docker lifecycle, backup mutation, player mutation, addon mutation or map mutation route exists.
6. The adapter reuses existing Dune Console backend functions rather than duplicating privileged logic inside the bot.

## Out of Scope

1. Docker socket access from the bot.
2. Direct Postgres access from the bot.
3. Backup create, restore, delete, import, or delete-all.
4. Player grants, kicks, teleport, refills, resets, or inventory mutation.
5. Map, sietch, or deep desert mutations.
6. Addon install, enable, disable, or remove.
7. Secret-setting workflows.

## Authentication

### Header

```http
Authorization: Bearer <dune-bot-api-token>
```

Every route, including `health` and `catalog`, requires the token. The console reads it from `DUNE_DISCORD_ADAPTER_TOKEN`, then `DUNE_DISCORD_ADAPTER_TOKEN_FILE`, then `DUNE_BOT_API_TOKEN_FILE`. Without a configured token the adapter answers 503. A missing or wrong token answers 401. A disabled adapter answers 404.

### Rejected Patterns

- WebUI admin password as bot token.
- Discord bot token as Dune API token.
- Browser session cookie as bot auth.
- Query-string token.

## Required Actor Context

The Console authorizes requests using the identity and role IDs supplied by the
authenticated bot. It does not independently verify membership with Discord.
The bot must verify the interaction, check that the guild is authorized for this
Console and derive `actor.userId` and `actor.roleIds` from Discord's member data.
Never accept these fields from command arguments or pass through a client-supplied
actor object. Reject requests if the bot cannot establish the required identity.

Include an `actor` object on each route that requires one.

```json
{
  "actor": {
    "guildId": "123456789",
    "channelId": "234567890",
    "userId": "345678901",
    "username": "admin-user",
    "roleIds": ["456789012"],
    "interactionId": "567890123",
    "commandName": "/dune status"
  }
}
```

### Server binding on a hosted connection

A hosted bot service serves many Discord servers with one bot, so the token does not say which server a request is for. The Console decides from its own stored state whether to compare `actor.guildId`:

| Console state | Result |
| --- | --- |
| Self-hosted, or no deployment choice stored | Not compared. Any `guildId` is accepted. Exception: while the token in force is one that was given to the service, for example after a switch to self-hosted that failed part-way, the rows below apply. Repeat the switch or select **Regenerate Token**. |
| Hosted, connected server stored | Must be that server, otherwise 403 `guild_mismatch`. This includes connections made by versions that did not yet record that the token was shared. |
| Hosted chosen, or token given to the service, and no connected server stored | 403 `guild_mismatch` for every request on every route, `health`, `version` and `catalog` included, until a connection is confirmed. |
| The saved settings could not be read at start-up | 503 for every request until they are read again: **Read Settings Again** in **Settings → Discord Bot**, or a restart of the Console. |

The third row also covers your own bot when **Hosted Bot** was picked and never connected. The Console writes a warning to its log at the start. Select **Self Hosted**; the token stays valid unless a connection attempt has replaced it.

It also covers two connections the Console cannot know about: a token entered by hand in the hosted service's own setup portal, and an attempt made with an older version that was confirmed after the browser tab was closed. Connect from **Settings → Discord Bot** to use the hosted bot. To use your own bot, select **Self Hosted**, and **Regenerate Token** as well: the Console does not know that the service holds the token, so it does not replace it by itself.

A stored server counts only for the token it was connected with. With a server connected, the check applies to every route that takes an actor and runs before the role check. A missing `actor.guildId` is then still 400 `invalid_actor`. Replacing the token or switching to self-hosted clears the connected server, and the old token then answers 401. After **Disable** the adapter answers 404.

## Role Tiers

| Tier | Intended Use |
| --- | --- |
| public | Basic non-sensitive status only. |
| player | Status, readiness, services and infrastructure checks, plus link, whoami, inventory, storage and item search for their own linked character. |
| moderator | Player plus population, map state, backup list, announcements and guild routes. |
| admin | Everything, including diagnostic status, logs, `ops/*` and broadcast. |
| owner | Same capabilities as admin. |

A request whose actor holds none of the configured role IDs is public. If no role IDs are configured, every actor is public.

### Player tier rules

The Player tier is not a zero-write tier any more (the old rule in the experimental read-only phase). The current rule:

- A Player's only write is the bookkeeping of linking their own Discord user to a character (`player-link:write`). They write no game data, and they read only their own linked character's data.
- "Own" is always resolved from the caller's Discord user id and its link, never from a request field. The optional `player` field on `players/inventory`, `players/storage`, `players/find` and `players/inventory-search` names another player and is Admin-only: **a Player or Moderator who sends it gets 403 `lookup_not_allowed`, even when it is their own character's name.** To read their own data the bot must leave the field out (a blank or null value counts as absent). Nothing is looked up before that refusal, so the answer does not depend on whether the named player exists.
- `guilds/storage` and `guilds/find` read the caller's own guild and take no `player`. A named `player` is never ignored: a tier without `players:lookup` gets the same 403 `lookup_not_allowed`, and Admin or Owner gets 400 `target_not_supported` (use `players/storage` or `players/find` with `scope: "guild"` to look at another player).
- Refused lookups (tier too low) and failed Admin lookups (`player_not_found`, `player_ambiguous`) are audited as `discord.player.lookup` with result `blocked`, before any player data is read. Each actor writes at most 5 refused and 10 failed rows per minute; the first row of the next minute carries `suppressedBefore` with the number left out.

### Starting a link

`players/link` whispers a code in game to the online character named in `characterName`, so it is limited and answers uniformly:

- Each Discord user may start 5 links per 10 minutes, whatever they name (every request counts). Over that the route returns 429 `link_rate_limited` with the wait in the message. This is the only refusal that is not uniform.
- The same user can ask for the same character once per 30 seconds and at most 3 times per 10 minutes. There is no cap per character across users, because one that other users can fill would let them silence that character's own link request; several accounts can therefore whisper one character more than one account can (each is still limited as above).
- Every other outcome returns the same body, `{ ok: true, pending: true, expiresInSeconds: 300, message }`: the character was whispered, or does not exist, matches several characters, is offline, has no active Funcom identity, was throttled, or the whisper could not be delivered (that last case is recorded in the audit log for the operator). The reply never names the character and never lists candidates. A user whose character did not receive a code simply waits out the five minutes and tries again; the bot should word its message the same way (for example "If that character is online, a code was sent in game").
- Several users can have a pending request for the same character at the same time; each code only verifies for the user it was made for.

## Capability Model

Defined in `console/api/src/integrations/discord/policy.js`.

| Capability | Description | Minimum Tier |
| --- | --- | --- |
| `status:read` | Basic status | public |
| `readiness:read` | Readiness checks, maintenance route. Below owner, `maintenance` returns the check rows only (no host paths, addresses or contact lines) | player |
| `services:read` | Service list/status, `servers`, `ports`, `db`. Below owner, `ports` returns ports, protocols and listening state only (no addresses) and `servers` and `db` have addresses hidden. Below owner, host paths, contact addresses and secrets are hidden in all three | player |
| `population:read` | Population summary and online count | moderator |
| `maps:read` | Map state and announcements | moderator |
| `backups:read` | Backup list metadata | moderator |
| `inventory:read` | The caller's own linked character: identity, inventory and item search | player |
| `storage:read` | The caller's own owned storage (`scope: guild` also needs `guild:read`) | player |
| `players:lookup` | Read another player's inventory, storage or items by character name or player id (the `player` field), without being linked. Audited as `discord.player.lookup` | admin |
| `guild:read` | Guild storage and search | moderator |
| `player-link:write` | Link, verify and unlink | player |
| `logs:read` | Capped, redacted service logs; diagnostic status. Only the Owner sees the raw lines: Admin's reply has network addresses (IPv4, IPv6, URL hosts, host names), URLs, contact addresses, secrets and host paths replaced by `<hidden>` | admin |
| `ops:activity:read`, `ops:combat:read`, `ops:resources:read`, `ops:economy:read`, `ops:inventory:read`, `ops:soc:read`, `ops:prometheus:read` | `ops/*` routes | admin |
| `broadcast:send` | In-game broadcast (also needs `DUNE_DISCORD_WRITES_ENABLED`) | admin |

## Response Classification

| Class | Description | Allowed Fields |
| --- | --- | --- |
| public | Safe in public Discord channels. | High-level status, no internal topology. |
| moderator | Safe for moderator/admin channels. | Population and operational metadata with sensitive values removed. |
| admin | Safe only in admin channels or ephemeral admin responses. | Capped logs and diagnostics, always redacted. |

## Host details below Owner

Every route that returns host text (status, diagnostic status, readiness, services, population, maintenance, map-state, logs, servers, ports, db, announcements, backup list, soc, prometheus and the broadcast result) is scrubbed for the actor's tier by the one engine in `console/api/src/hostScrub.js`: below Owner, addresses (any form), host names, URLs, host paths, contact addresses and secrets are replaced by `<hidden>`, and `ports` is rebuilt from its allowlisted rows. The database-backed routes (`ops/*` rows, `players/*`, `guilds/*`) are not run through the host-name rule of that engine, because a character name such as `john.doe` is not a host name; the Console's response choke still hides addresses, paths and contact addresses in them for every caller below Owner. A successful reply to an Owner actor carries the explicit `host-view: owner-actor` mark that tells the Console's response choke to pass it unchanged; an unmarked reply, and every error, is scrubbed as a non-Owner body.

## Adapter Routes

Routes below are described in detail. Routes not detailed here (`maintenance`, `announcements`, `version`, `servers`, `ports`, `db`, `ops/*`, `broadcast`, `players/*`, `guilds/*`) are listed with their command, capability and parameters by `GET /api/integrations/discord/catalog`.

### `GET /api/integrations/discord/health`

Purpose: bot connectivity check.

Authorization: bearer token only; no actor and no capability check.

Response:

```json
{
  "ok": true,
  "service": "dune-console-discord-adapter",
  "enabled": true,
  "experimental": true,
  "readOnly": false,
  "gameDataWritesEnabled": false,
  "adapterDataWrites": ["player-link"],
  "writesEnabled": false,
  "routes": ["..."],
  "liveRoutes": ["..."],
  "plannedRoutes": ["..."],
  "rolePolicy": {
    "observerConfigured": true,
    "moderatorConfigured": false,
    "adminConfigured": true,
    "ownerConfigured": false
  },
  "protocolVersion": 2
}
```

### `GET /api/integrations/discord/catalog`

Purpose: machine-readable command catalog (group, subcommand, capability, minimum tier and parameters for every live route).

Authorization: bearer token only. It describes route shape, not game or player data.

### `POST /api/integrations/discord/status`

Purpose: sanitized stack status for Discord.

Capability: `status:read`; with `diagnostic: true`, `logs:read`.

### `POST /api/integrations/discord/readiness`

Purpose: readiness checks.

Capability: `readiness:read`.

### `POST /api/integrations/discord/services`

Purpose: service list and service status summary.

Capability: `services:read`.

Requirement: service names must come from an allowlist or backend-safe source.

### `POST /api/integrations/discord/population`

Purpose: population summary and online player count.

Capability: `population:read`.

Requirement: public output should be count-only unless detailed output is explicitly role-gated.

### `POST /api/integrations/discord/logs`

Purpose: capped, redacted service logs.

Capability: `logs:read`.

Requirements:

1. Service name validation.
2. Line limit.
3. Redaction.
4. Admin-channel or ephemeral response recommended.
5. No raw `.env`, tokens, DB URLs, host paths, or stack traces.

### `POST /api/integrations/discord/map-state`

Purpose: map, sietch, and deep desert read-only state.

Capability: `maps:read`. Below owner the reply is rebuilt to map, mode and partition counts; the raw script text (host paths, addresses, host-memory figures) is owner only.

### `POST /api/integrations/discord/backups/list`

Purpose: backup list metadata (up to 100 rows).

Capability: `backups:read` (moderator and above). The body carries the Discord actor like every other tiered route. A `GET` carries no actor and cannot be tiered, so it is refused with `403` and code `actor_required`; a bot that still calls `GET` must switch this one route to `POST` (the hosted bot reads the method from `DUNE_ADAPTER_BACKUPS_METHOD`).

Requirements:

1. No backup create/restore/delete/import/delete-all.
2. No raw filesystem paths in responses.
3. Output capped.

## Audit Events

Only some adapter routes write an audit event:

| Route | Audit action |
|---|---|
| `status` (including `diagnostic: true`), `readiness`, `services`, `population` | `discord.status`, `discord.readiness`, `discord.services`, `discord.population` |
| `ops/*` | `discord.ops` (route, user ID, tier and whether the result was ok) |

With the hosted bot, any route can also write `hosted-bot.adapter.guild-mismatch` when it refuses a request (see [Server binding](#server-binding-on-a-hosted-connection)). Its detail holds `ok: false`, `reason` (`other_guild` or `no_connected_guild`), `route` and `fp`, the first 12 hex characters of an HMAC of the token; it never holds the token or a server id. At most 10 rows are written per minute; the first row of the next window carries `suppressedBefore`.

The status, readiness, services and population events use this shape. For those four routes a failing provider writes a `blocked` event (`risk: "medium"`, `targetType: "none"`) with the reason in `detail`; an `ops/*` provider failure writes nothing. Role denials are rejected before auditing and write no event.

```json
{
  "source": "discord",
  "discordGuildId": "...",
  "discordChannelId": "...",
  "discordUserId": "...",
  "discordUsername": "...",
  "command": "/dune status",
  "action": "discord.status",
  "capability": "status:read",
  "risk": "low|medium",
  "targetType": "server|services|population|none",
  "targetId": "...",
  "confirmationRequired": false,
  "confirmationPassed": false,
  "result": "success|blocked",
  "detail": {}
}
```

Every other adapter route is not audited today, including `logs`, `map-state`, `maintenance`, `announcements`, `backups/list`, `servers`, `ports`, `db`, the `players/*` and `guilds/*` lookups, player link/verify/unlink, `broadcast`, `health`, `catalog` and `version`. Auditing these (logs and detailed diagnostics first) and recording authorization denials is a requirement that is not yet implemented.

## Error Contract

Errors must be redacted and safe to display.

```json
{
  "ok": false,
  "error": "Not authorized for logs:read.",
  "code": "not_authorized"
}
```

Forbidden in errors:

- Raw stack traces.
- Raw SQL errors containing secrets.
- Raw environment variables.
- Discord or Dune tokens.
- Internal DB URLs.
- Funcom token values.
- Internal IPs or SSH hosts.
- Raw host paths.

## DAST Requirements

The adapter must have runtime tests for:

1. Missing token rejected.
2. Invalid token rejected.
3. Missing actor rejected.
4. Unauthorized role rejected.
5. Public status sanitizes internal topology.
6. Diagnostic/log output requires admin capability.
7. Logs are capped and redacted.
8. Backup routes are metadata-only.
9. The only write routes are player link/verify/unlink and `broadcast`; broadcast is rejected unless writes are enabled and the actor is admin or owner.
10. Secret-like values are redacted from errors and audit details.
11. On a hosted connection, an actor from another Discord server is rejected on every route that takes an actor. While the hosted bot is chosen and nothing is connected, every route rejects every request.
