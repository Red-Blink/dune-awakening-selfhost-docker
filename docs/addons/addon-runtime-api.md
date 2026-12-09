# Addon Runtime API

**Status:** Current | **Last Updated:** December 2026

The runtime API gives UI addons typed player data, addon-owned storage, durable
reward delivery, and private player messages without granting direct access to
the Console REST API or requiring writes to Funcom's game tables.

Every call uses the iframe bridge:

```js
const result = await window.DuneAddon.request("players.summary.list");
```

## Permissions

| Permission | Capability |
| --- | --- |
| `players:read` | Player summaries, identities, and supported progression data (`players.summary.list`, `players.identity.list`, `players.progression.get`, `leadership.players.list`; also needed for player objects in `realtime.objects`) |
| `ops:read` | Read-only operations data: `ops.health.summary`, `ops.health.summary.v2`, `ops.health.players`, `ops.health.farms`, `ops.health.containers`, `ops.activity.summary`, `ops.resources.summary`, `ops.combat.deaths`, `ops.economy.summary` |
| `server:status` | Host hardware snapshot (`server.hardware.status`); see [Hardware Status](hardware-status.md) |
| `files:addon-data` | Private persistent JSON storage scoped to the addon ID |
| `rewards:grant` | Item, game XP, Intel, currency, and Building Sets rewards |
| `players:message` | Queue a private in-game message for one player |
| `realtime:read` | Read Realtime Data snapshots (sandworms, NPCs, vehicles, storms) from the optional position agent |

Other manifest permissions (`database:read`, `database:write`,
`admin:grant-items`, `server:restart`, `broadcast:send`, `scheduler:server`)
are outside this typed API; see [Addon Item Grants](addon-item-grants.md) for
`admin:grant-items`.

Installing or updating an addon never approves a new permission automatically.
The server owner must approve every requested permission.

## Realtime Data

Requires `realtime:read` (manifest: `"permissions": { "realtime": ["read"] }`). The optional
MapViewer3D position agent must run on the host; see
[Realtime Data](../console/realtime.md). Both actions are read-only snapshots; the
bridge has no streaming channel, so poll at a modest rate (the bridge allows 60
calls per minute per addon and client IP, and 300 per minute across all addons).

### `realtime.health`

```js
const health = await window.DuneAddon.request("realtime.health");
// { available: true, version: 1, ok: true, ready: 2, sources: [{ map, partition, ready, n }] }
```

### `realtime.objects`

```js
const snap = await window.DuneAddon.request("realtime.objects", { kinds: ["worm", "storm"], map: "Survival_1" });
// { gen, t, sources: [{ map, partition, ready, n }], objects: [{ i, k, c, s, x, y, z }] }
```

- `kinds` (optional): array of `worm`, `vehicle`, `npc`, `civilian`, `storm`, `coriolis`, `player`.
- `map` (optional): one map name such as `Survival_1`. `sources` then lists that map only and `s` indexes into it.
- `player` objects are returned only when the addon also holds `players:read`; otherwise they are never included, even when requested.
- Unknown kinds or a malformed `map` fail with HTTP 400.
- When the agent is not running the call still succeeds with `{ available: false, error }` so a polling addon can show a hint instead of handling an error.

## Players

### `players.summary.list`

Requires `players:read`. Returns `{ capabilities, rows }`. Each row includes:

- `playerId`: the preferred ID to send back to reward and message actions
- `name`, `status`, `map`, `lastSeen`, and `level`
- `faction` and `guild` when supported
- `actorId`, `controllerId`, `accountId`, `flsId`, and `funcomId` for correlation

`leadership.players.list` remains supported and returns the same summary shape.

### `players.progression.get`

Requires `players:read`.

```js
const progression = await bridge("players.progression.get", { playerId });
```

The response reports capabilities separately for `level`, `faction`, `story`,
`sideQuests`, `exploration`, and `achievements`. Unsupported categories remain
explicitly unsupported. Story and side-quest data use the Console's verified
Journey interpretation; addons should not reproduce game-schema SQL.

## Addon-owned storage

Requires `files:addon-data`. Keys are 1-128 characters, start with a letter or
number, and may contain letters, numbers, dots, colons, underscores, and
hyphens. Each value can contain up to 256 KiB of JSON; one
addon can store up to 2,000 keys or 8 MiB total.

```js
await bridge("addon.storage.put", {
  key: "season.active",
  value: { id: "arrakis-rising", tiers: [] },
  expectedVersion: null
});

const entry = await bridge("addon.storage.get", { key: "season.active" });
const keys = await bridge("addon.storage.list", { prefix: "player." });

await bridge("addon.storage.put", {
  key: "season.active",
  value: nextSeason,
  expectedVersion: entry.version
});

await bridge("addon.storage.delete", {
  key: "season.active",
  expectedVersion: entry.version
});
```

`expectedVersion: null` creates only when absent. A numeric `expectedVersion`
provides compare-and-swap protection and returns HTTP 409 if another request
changed the value. Omitting it performs an unconditional write. Updates retain
this data; uninstalling the addon removes it.

## Rewards

Requires `rewards:grant`. `requestId` is the addon's permanent idempotency key
for one delivery. Use a deterministic value such as
`season:<season>:player:<player>:tier:<tier>:reward:<index>`.

```js
await bridge("rewards.deliver", {
  requestId: "season:s1:player:p1:tier:3:reward:0",
  playerId,
  type: "item",
  itemId: "WaterBottle_1",
  amount: 2,
  quality: 0
});
```

Supported payloads:

| `type` | Additional fields |
| --- | --- |
| `item` | `itemId`, `amount` (1-1000), optional `quality` (0-5) |
| `xp` | `amount` |
| `intel` | `amount` |
| `currency` | `currencyId`, `amount` |
| `building-unlock` | `itemId` from the verified Building Sets catalog |

Currency reward IDs are stable across supported game database generations: `0` grants Solaris, while `1` grants the secondary wallet currency (`House Credit` on current servers and `Scrip` on older servers). The core translates these IDs to the database type used by the installed game version, so addons must not write wallet rows directly.

Item and XP rewards wait for the player to be online. Intel waits until the
player is offline because the live game process can overwrite an online
database edit. Currency uses the Console's supported database mutation.
Building Sets use the same verified ownership and delivery path as the Players
page.

The first request creates a durable record before attempting delivery. A retry
with identical details returns the same record and never repeats a completed
delivery. Reusing a request ID with different details is rejected. Offline
deliveries remain `pending` and the Console retries them in the background.
If the Console stops during an in-flight operation, the record becomes
`uncertain` and is not automatically retried, preventing a possible duplicate.

Read delivery state with:

```js
await bridge("rewards.status", { requestId });
await bridge("rewards.list", { status: "pending", limit: 100 });
```

Possible states are `pending`, `processing`, `delivered`, `failed`, and
`uncertain`.

## Private player messages

Requires `players:message`. Messages use the same persistent offline queue and
idempotency rules as rewards.

```js
await bridge("players.message.send", {
  requestId: "season:s1:player:p1:tier:3:message",
  playerId,
  message: "You unlocked Battle Pass Tier 3."
});
```

Use `players.message.status` and `players.message.list` to inspect message
delivery. Messages remain pending until the player is online.

## Execution model

Addon JavaScript still runs only while its UI iframe is open. Once an addon has
submitted a reward or message, the core owns its queue and continues processing
it after the iframe closes or the Console restarts. Eligibility scans and
season-rule evaluation remain the addon's responsibility; third-party
JavaScript is not executed as an unrestricted server process.

## Testing a local build

Owners and administrators can preview an unpublished addon ZIP from
**Addons → Enable Addon Testing**. It needs a signed-in browser session with the
`addons:testing` permission: API keys are rejected, and the panel is unavailable
when Console authentication is disabled. **Disable Testing** withdraws approval
of the stored builds. Use only packages you trust.

Upload a ZIP with `addon.json` at the root and the manifest's HTML entry file
inside it. Review the build's preview permissions, then select **Approve & Open
Preview**. The preview uses the Console's real typed read actions and private
test storage:

- Preview permissions are `players:read`, `ops:read`, `server:status`,
  `realtime:read`, and `files:addon-data`, where the manifest requests them.
  Other requested permissions are listed as **Unavailable in Preview**.
- Only the read actions of those permissions and `addon.storage.*` are
  available. Every other bridge action, including SQL, item grants, rewards,
  player messages, and scheduler actions, returns HTTP 403. Test bridge calls
  count against the bridge rate limits (60 per minute per browser session) and
  are audited as `addons.testing.bridge`.
- Test storage is kept per build under
  `runtime/addons/testing/builds/<build id>/data/`, separate from any installed
  addon's data, with the same limits as addon-owned storage.
- The frame is sandboxed (`allow-scripts`, opaque origin). Scripts, styles,
  images, fonts, and media load only from the build's own files, inline, or as
  `data:`/`blob:` URLs where allowed. Network requests such as `fetch` and
  WebSockets are blocked; data must come through the bridge.
- A preview link expires after 15 minutes. Open the preview again to reload it.

A ZIP may be up to 20 MB (less if `ADMIN_MAX_UPLOAD_BYTES` is lower), 80 MB
expanded, and 2,000 entries; each HTML file up to 2 MB and `addon.json` up to
64 KB. Unpacking must finish within 15 seconds. Entries need unique, safe
relative paths; links and special files are rejected.

**Replace Build** accepts another ZIP, including one with the same version
number, and needs approval again. The Console
keeps one current build and one previous build. **Restore Previous Build** swaps
the two, so pressing it again goes back; each build keeps its own approval and
its own test storage. **Remove Test Builds** deletes both test
copies and their data. The Community Addons catalog and installed addons are
independent of this panel. **Preview Diagnostics** shows recent frontend errors
and rejected bridge calls from the open test build.

## Addon Removal

Uninstall disables the addon first, then removes its Console jobs, stored data,
delivery state, and installed files. The confirmation explains what is removed.
Manually installed external services are separate unless the Console explicitly
supports their cleanup.

For the legacy `dune-airdrop-addon`, Uninstall also removes its companion
containers and reward automation before deleting the addon files. The Console
matches companions to this server using their repository mounts or both labels
`io.dunedocker.addon.id=dune-airdrop-addon` and
`io.dunedocker.project.root=<absolute host repository path>`. A container name
alone is insufficient. It disables container restart, stops the companions,
removes the verified playtime triggers and isolated `dune_airdrop` schema in a
database transaction, and removes the stopped containers. Shared legacy tables
under `dune` are preserved.

Docker and the database must be available. If cleanup cannot be completed, the
addon stays installed and disabled, and the Console reports an error. Correct the
reported access or ownership problem and retry Uninstall. No game service needs
to be restarted.

If an older Console already removed the Airdrop files while leaving its daemon
running, reinstall the addon, leave it disabled, and select Uninstall again using
the updated Console. Do not initialize its database schema or enable it first.
