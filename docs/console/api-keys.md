# API Keys

**Status:** Current | **Last Updated:** December 2026

Named, revocable credentials for calling the Console HTTP API from outside the browser — a
Grafana panel, a Discord bot, a community stats site, a monitoring script. Managed from the
**Settings → API & Integrations → API Keys** section.

Before this existed, the only credential was the admin login password, which mints an
owner-tier browser session with full access to all 24 IAM namespaces. Handing that to an
integration also hands it the ability to restart the server, mutate the database, and change
the password. An API key is scoped to exactly what you grant it, and nothing else.

Related: [console-iam.md](../console-iam.md) for the underlying action catalog and policy
engine, [API-REFERENCE.md](API-REFERENCE.md) for the management endpoints.

## Using a key

```bash
curl -H "Authorization: Bearer <API_KEY>" \
  http://localhost:8088/api/players
```

Replace `<API_KEY>` with the key shown by the Console when you create it.

Keys use the same `Authorization: Bearer` header as the Discord adapter. No cookie and no
CSRF token are involved: CSRF protects against a hostile page riding an ambient credential,
and a bearer token is not ambient — nothing attaches it to a request automatically.

A request with no `Authorization` header is unaffected and continues to use the browser
session. A request with a `Bearer` credential that is invalid, disabled or expired is refused
with `401` and does **not** fall back to cookie authentication.

## Scopes

Choose a level or an explicit list of actions for each namespace.

| Level | Grants |
|---|---|
| **None** (default) | Nothing. This is what every namespace starts at. |
| **Read** | Every read-shaped action in the namespace. |
| **Read+write** | Every action in the namespace, including destructive ones, EXCEPT a small set of "crown-jewel" actions (below) that stay owner-only for any key, at any level. |

A new key is created with **no scopes at all** and can reach nothing until permissions are
deliberately granted, one namespace at a time. There is no bulk-grant control — that is a
deliberate omission, not a missing feature.

A handful of actions never appear in any key's reach, no matter how broadly a namespace is
scoped: the same "crown-jewel" actions that stay owner-only for a Discord admin/moderator
session (character/inventory wipes and item grants under `players`, an in-game currency grant
and care-package grant cycles under `carepackage`, item grants through `storage` and `bases`,
the market-seeding half of `exchange`, credential/identity writes, and a
handful of others — see [console-iam.md](../console-iam.md)). They are simply absent from the
Read+write column below; there is no key scope, level or explicit action list that reaches them.

The level is stored, not an expanded list of actions, so a read-shaped route added in a later
release is covered by an existing Read grant without every key needing to be re-saved.

### Who can create items and vehicles?

- **Players → Read+Write** includes `players:give-item`. That single permission covers
  giving items, augmenting items and spawning vehicles. Selecting it under **Custom**
  also grants all three operations.
- **Bases → Read+Write** includes `bases:add-item`, `bases:give-item` and `bases:fill-item`.
  These allow a key to put items into base storage. Container restrictions still apply.
  A key with no Players access can still create items through Bases.

For a dashboard, start with **Read** on just the namespaces it displays. For a bot
that needs a specific write action, switch from **None** to **Custom** and select only
the required actions. Check both Players and Bases before sharing the key.

### Per-action scopes

A namespace may hold an **explicit list of actions** instead of a level. `players: "write"` grants
every non-crown-jewel player write action at once — kicking, banning, teleporting — which is
exactly what the per-consequence action split was meant to make separable (wiping progression and
deleting inventory are crown-jewel and stay unreachable regardless — see above). A list grants
only what it names, and can never name a crown-jewel action either:

```json
{
  "name": "moderation bot",
  "scopes": {
    "players": ["players:read", "players:moderate"]
  }
}
```

That key can kick and ban. It could not reset progression or delete an inventory row even with
`"players": "write"` instead of this list. The two forms mix freely across namespaces.

A list carries no implicit floor: listing only `players:moderate` does **not** also grant
`players:read`. Name every action you want.

**The trade-off is the mirror of the paragraph above.** A level auto-covers actions added in a
later release; a list does not. A read route added next version is reachable by `players: "read"`
and *not* by `["players:read"]` — that is the point of opting into a fixed set, but it means a
list needs revisiting when the catalog grows. Levels stay the right default for broad, trusted
keys; lists are for keys you want tightly bounded.

Unrecognised entries are dropped rather than coerced: an action that does not exist, or belongs to
another namespace, or is a write action in a write-denied namespace, is removed. If nothing
survives, the namespace becomes None — never a fallback to Read. A complete list is stored as a
list and is *not* collapsed into `"write"`, because the two mean different things going forward.

Denied namespaces (`settings`, `database`, `setup`, `community`) cannot be reached by naming their actions
individually; the namespace denial is checked before the scope lookup.

Switching an existing level to **Custom** preselects the actions already granted.
Clear any you no longer need. A namespace with only one grantable action has no
Custom option. Namespaces without write actions have no Read+Write option.

A Custom row with nothing ticked grants nothing and does not count towards the "grant at least one
namespace" rule, so Create stays disabled until something is selected.

| Namespace | Read grants | Read+write additionally grants |
|---|---|---|
| `players` | `players:read` | `configure-list`, `kick-all`, `moderate`, `teleport` |
| `bases` | `bases:read` | `bulk-delete-items`, `delete`, `delete-item`, `delete-backup`, `edit-backup`, `export-backup`, `import-backup`, `mutate`, `write-config` — **the four base-backup actions require explicit grants; see below** |
| `vehicles` | `vehicles:read` | `augment`, `bulk-delete-items`, `delete`, `delete-item`, `mutate`, `stored-delete`. Augment edits and stored-vehicle deletion require explicit grants. |
| `guilds` | `guilds:read` | `disband`, `membership`, `rank`, `unclassified` |
| `storage` | `storage:read` | *nothing — its only write action is owner-only* |
| `blueprints` | `blueprints:read` | `delete`, `export`, `import`, `unclassified` |
| `exchange` | `exchange:market`, `exchange:read` | `write-config` |
| `maps` | `maps:read` | `despawn`, `reconcile`, `restart`, `spawn`, `teleport`, `write-config` |
| `realtime` | `realtime:read` | *nothing — Realtime Data is read-only* |
| `sietches` | `sietches:read` | `write` |
| `deepdesert` | `deepdesert:read` | `write` |
| `landsraad` | `landsraad:read` | `write` |
| `server` | `server:read` | `console-reload`, `network-fix`, `restart`, `restart-service`, `start`, `stop`, `storage-cleanup`, `write-config` |
| `logs` | `logs:read` | *nothing — no write action exists* |
| `backups` | `backups:read` | `create`, `create-system`, `delete-system`, `write-config` (restore, import, delete, import-transfer and the system-backup actions are excluded, and `download-database` is granted by no level; see below) |
| `updates` | `updates:check`, `updates:read` | *nothing — write actions are denied to keys* |
| `carepackage` | `carepackage:read` | `clear-history` |
| `addons` | `addons:read` | *nothing — write actions are denied to keys* |
| `admin` | `admin:announcements:read`, `admin:history:read`, `admin:items:read`, `admin:motd:read`, `admin:player-login-messages:read`, `admin:skills:read`, `admin:transfer-settings:read`, `admin:vehicles:read` | `announcements:write`, `broadcast`, `broadcast-shutdown`, `history:clear`, `map-chat`, `motd:write`, `player-login-messages:write` |
| `chat` | `chat:read` | `configure` |

**Upgrade note.** The read grants of `players`, `vehicles` and `bases` include the read-only `appearance` routes (`GET /api/players/{id}/appearance`, `/api/vehicles/{id}/appearance`, `/api/bases/{id}/appearance`): what is applied now (the helmet and Eyes of Ibad flags and the variant and dye of each worn and loadout item, the vehicle look and part dyes, the dyed base pieces) for any player, vehicle or base on the deployment. Keys, and Console roles, that already hold those scopes gain them when the Console is updated, so review which third-party keys hold them.

Private whispers are never collected and have no history endpoint or permission.
Collection settings and history deletion require `chat:configure`.

`logs`, `realtime`, `storage`, `updates` and `addons` render a two-segment control (None / Read), not
three. `logs` and `realtime` have no write action at all; the other three have write actions, but
they are denied to keys — see below. The controls are read from the action catalog rather than hardcoded, so a future `logs`
write action makes the third segment appear on its own.

### Two read exceptions

Two actions are POST-shaped but read-only in effect, and are reachable by a **Read** grant:

- **`exchange:market`** — `GET /api/exchange/market`, `/market/exchanges`, `/market/buyback/log`,
  and `POST /market/buyback/probe`, which inspects buyback state without writing. Without it,
  `exchange: read` returns almost nothing and a read-only market dashboard is impossible. The
  write side remains `exchange:market-write`.
- **`updates:check`** — `POST /api/updates/check-game`. Spawns a check but applies nothing,
  and the result is absorbed by a cache, so a monitoring key can answer "is a game update
  available" without being able to install it. `POST /api/updates/check-stack` is deliberately
  *not* covered — it is a separate action, `updates:self-check`, classified as a write; see
  below.

`carepackage:scan` is deliberately *not* one of these: `POST /api/care-package/run` actually
runs a grant cycle. The verb-shaped name is not the test; what the route does is. It is a
crown-jewel action, so no key can run it.

### Actions no level ever grants

`backups:download-database`, `bases:import-backup`, `bases:edit-backup`, `bases:export-backup`, `bases:delete-backup` and `vehicles:stored-delete` are reachable **only** by naming them in a
key's explicit action list. A key stored as `{"bases": "write"}` or `{"vehicles": "write"}` does not get them.

`backups:download-system`, `backups:import-system`, `backups:restore-system`,
`backups:set-system-passphrase` and `backups:import-transfer` are crown-jewel actions (owner-only), so
**no** key can hold them, not even by naming them in an explicit list. The archive carries every
credential the console has.

Levels otherwise auto-cover actions added later, so a key keeps working as routes are
added. That is right for a namespace whose blast radius is stable, and wrong for this
one: `backups` used to mean database dumps, and now also means an archive of `.env`,
every file in `runtime/secrets` (the console's own admin password, the session secret,
`api-keys.json`) and `runtime/generated/iam-policies.json`. Without the exclusion, every
key minted back when `backups: write` meant `pg_dump` would have silently gained
whole-host takeover and full credential exfiltration on upgrade, with no re-save and
nothing for the operator to review.

`create-system` and `delete-system` are not excluded: neither reads an archive back nor
writes one into the host.

`set-system-passphrase` is excluded although it is never read back: it chooses the key
every future scheduled archive is encrypted with, so a key holding it could replace that
key with one its owner knows and then wait for the next run.

`bases:import-backup`, `bases:edit-backup`, `bases:export-backup` and `bases:delete-backup` are excluded on the
same grounds. Import creates a whole base, with every item stored in it, from an uploaded
file. Edit can hand an existing picked-up base to another player or move it to another map.
Export downloads a whole base, every stored item included, as a file that imports on any
server. Delete permanently removes that backup and all of its stored contents. A `bases: write` key was minted for per-base
knobs (refills, permissions), not for that.

`vehicles:stored-delete` is excluded because it deletes a vehicle that is Stored for
Recovery -- one a player can still get back. A `vehicles: write` key was minted before that
was possible. The route also requires `vehicles:delete`, so a key needs both: `vehicles:delete`
(from the write level or named) and `vehicles:stored-delete` named explicitly.

`vehicles:augment` also requires an explicit action grant because editing a
power supply can restart its map and disconnect players.

Grant `admin:player-login-messages:read` explicitly to let an integration view pending private messages and their delivery status. Grant `admin:player-login-messages:write` explicitly to let it queue and cancel messages.

The `admin` tier is denied the five `backups` actions above for the same reason — see
`policy.js`. It holds only `bases:read` for bases, so it has none of the four `bases` backup actions either.

The default admin tier cannot download the game database either: a delegated browser policy needs
both backup read access and an explicit `backups:download-database` grant, and denies still win.

`backups:create-system` and `backups:download-system` are write-classified and
deliberately separate from the rest of the namespace, because neither is really about
database backups:

- **`backups:create-system`** — `POST /api/backups/system/create`. Runs a database dump and
  writes an encrypted archive that also contains `.env` and every file in `runtime/secrets`.
- **`backups:download-database`** grants access to full game database archives.
  Existing keys using Backups Read or Write can still list archives. For a job
  that needs downloads, select Custom under Backups and explicitly select
  Download Database Backup along with the other actions the job needs.
- **`backups:download-system`** — `GET /api/backups/system/{name}/download`. Hands over that
  archive. Its only protection is the passphrase chosen when it was created, so granting this
  is equivalent to handing over the server to anyone who can guess or obtain that passphrase.
  It is deliberately **not** `backups:read`: a `GET` is invisible to the mutating-route parity
  test, so this route's own action assignment is the only thing keeping the archive off a
  read-only grant.

- **`backups:import-transfer`** — `POST /api/backups/transfer/analyze` and
  `POST /api/backups/transfer/apply` (Server Transfer Import). Connects to a database host,
  port and user chosen in the request (typically a CubeCoders AMP instance) and writes
  characters, inventory, progression and bases into this server. Owner only; the apply
  route defaults to a dry run and takes a database safety backup before a real import.

- **`backups:delete-system`** — `DELETE /api/backups/system/{name}` and the bulk
  delete routes. Separate from `backups:delete` on purpose: a system archive is the
  only copy of the credentials inside it, so destroying one should be grantable
  independently of pruning database backups.

- **`backups:set-system-passphrase`** — `PUT` and `DELETE /api/backups/system/passphrase`.
  Saves, replaces or removes the passphrase scheduled system backups encrypt with. No
  route returns it. Owner only: the `admin` tier is denied it alongside the archive download.

Listing system backups (`GET /api/backups/system`) is a genuine read and stays on
`backups:read` — the listing exposes only the non-secret sidecar fields. So does the
scheduled-backup status (`GET /api/backups/system/auto`), which says whether a passphrase
is saved but never returns it; changing the schedule (`POST /api/backups/system/auto`) is
`backups:write-config`, like the database backup timer.

### What a key can never reach

Database and system backup imports and restores require a Console owner session.
Existing automation keys lose these operations, including saved explicit grants for
`backups:import`, `backups:restore`, `backups:import-system` and `backups:restore-system`.
Use the Backups page to perform these operations. Host CLI commands are unchanged.

Four namespaces are **denied outright** at every level — `settings`, `database`, `setup` and `community`.
They are not offered in the UI, and the check runs before the scope lookup, so hand-editing
`runtime/secrets/api-keys.json` to add them changes nothing.

- `settings` — a key can never mint, list, or revoke another key, including itself. Key
  management stays a browser-session operation.
- `database` — a key can never query, export, or mutate the game database directly.
- `setup` — `setup:write` rewrites `.env` and can re-run initialization, and `setup:read`
  exposes the configuration that describes the deployment. Unlike `updates` below, there is no
  half of it worth granting.
- `community` — translation submissions are interactive Console actions, not automation.

Two more namespaces are **write-denied** rather than denied outright — their reads are
grantable, their writes are unreachable at any level:

- `updates` — `updates:read` and `updates:check` let a monitoring integration answer "is a
  game update available", while `apply`, `fix`, `repair` and `write-config` (which can
  self-update the console) stay out of reach. `POST /api/updates/check-stack` is a separate
  action, `updates:self-check`, and is **not** reachable by a key: unlike the game check it is
  not cached, so every call would spawn a subprocess.
- `addons` — `addons:read` lists installed addons. The writes are denied because
  `POST /api/addons/installed/{id}/bridge` authorizes each action against the *installed
  addon's* manifest permission, never the caller's. A key holding `addons` at write level could install
  an addon declaring `database: write`, enable it, and run arbitrary SQL through it, straight
  past the `database` denial above. The bridge additionally refuses any key principal
  outright, so relaxing this denial cannot silently reopen that path.

A stored `"write"` level on a write-denied namespace degrades to read rather than being
honoured, both when saving and when authorizing, so a hand-edited store cannot promote it.

Finally, a few **individual actions are denied at the action level** — reachable in principle
by their namespace's `write` scope, but blocked because they are credential, identity, or
whole-deployment-destructive operations that must never be reachable by an external key
(mirroring their owner-only status for signed-in sessions):

- **`server:write-credentials`** — rotating the Funcom game-server token and changing the
  server IP. A key with `server: write` keeps the operational server writes (restart schedule,
  shutdown protection, title, restart queue) but cannot touch the credential or identity.
- **`backups:restore`, `backups:import`, `backups:delete`** — restore overwrites the entire
  live database (and adopts the backup's battlegroup identity), import stages an untrusted file
  for that overwrite, and delete/delete-all destroys the recovery path. A key with
  `backups: write` keeps `backups:create` and `backups:write-config` for backup automation.

These are enforced like the namespace denials — before the scope lookup in `keyAllows()`, and
excluded from the grantable catalog — so a hand-edited `api-keys.json` cannot reach them.

**Upgrading from a build before these denials:** an existing key stored with `server: write`
could previously call `POST /api/server/funcom-token` and `POST /api/server/ip-change-restart`
(then `server:write-config`), and a key with `backups: write` could call restore, import and
delete. After this change those calls return `403 This API key is not permitted to use this
endpoint.` with no change to the stored key. If an integration depends on one of them, it needs
an owner session instead — the tightening is deliberate (they rewrite the deployment's
credentials or its whole database) and there is no scope that re-grants them to a key.

**Data-sensitivity note on the live map.** `GET /api/map/players`, `/bases` and `/storage` need
`maps: read` together with the matching `players`, `bases` or `storage` read, and `/services`
needs `maps: read` with `server: read`. They return real-time player character names,
**Funcom/FLS platform IDs**, online status, and **exact world coordinates**. Grant that pair
only to integrations you would trust with live player-location and cross-platform-identity data;
it is not "public map tiles". (The public server-listing/player-portal upload path is separately
anonymized; this console endpoint is not.)

## Transport

A key is a bearer credential: anything that can read the request can replay it. Unlike the
session cookie it sits alongside, a key is long-lived and does not rotate, so **treat the
network path as part of its security**.

The console binds plain HTTP. If it is reachable beyond localhost, put it behind something
that encrypts:

- A reverse proxy terminating TLS (Caddy's automatic HTTPS is the least work), or
- A private network — WireGuard or Tailscale — which encrypts at the network layer with no
  certificates to manage.

`ADMIN_ALLOWED_IPS` is not encryption, but it narrows who can reach the endpoint at all and
composes with either of the above. It is worth setting even behind TLS.

## Storage and recovery

Keys live in `runtime/secrets/api-keys.json`, mode `0600`, written atomically. Only a
SHA-256 hash of the secret is stored, over a domain-separated input
(`dune-console-api-key-v1:`), following the precedent in
[rfc-console-auth.md](../rfc-console-auth.md) §2.3 — a password KDF is the wrong tool for a
high-entropy bearer token.

Before the Console first saves this file with a permission or key record left out, it copies
it to `api-keys.json.original` beside it (mode `0600`, made once; see
[the upgrade guide](authentication-upgrade-guide.md#going-back-to-an-earlier-release)).

**The full key is displayed exactly once, at creation.** It cannot be recovered afterwards. A
lost key must be revoked and replaced.

Browser sessions are also persisted (to `runtime/generated/sessions.json`, signed, 12-hour
lifetime), but they expire and are tied to the login password; keys have no such coupling and
survive restarts until revoked. Revocation therefore deletes from the file, not just from memory.

## Lifecycle

- **Expiry** — optional, per key, and must be in the future: a past date is refused rather than
  minting a key that fails its first call. Send it as a date string (`2027-01-31`) or a full
  ISO timestamp — a bare number is refused, because reading it as milliseconds turned an
  epoch-**seconds** value into a 1970 expiry. The console picks the last instant of the chosen
  day in the operator's own timezone. An expired key is refused with `401` and shown as Expired
  in the list until it is deleted.
- **Enable / disable** — a temporary off switch that keeps the key and its scopes. A disabled
  key is refused with `401`.
- **Revoke** — permanent. Confirmed through a dialog, and audited.
- **Last refused request** — a key with a recorded refusal shows a full-width row directly under
  it: the refused action, the time, and "The key did not have this permission when the request
  arrived.", with a Dismiss button. Every refused request is recorded (refusals are not
  throttled here), saved with the same buffered write as last-used, so it can lag by up to about
  a minute. Unknown routes do not create this row. The row clears when the key's scopes are
  edited through the API, or when Dismiss is pressed. Settings cannot edit an existing key's
  scopes, so Dismiss is how the warning is cleared there.
- **Last used** — timestamp and client address, shown in the list so an unused key is obvious
  before you revoke it.

Last-used data is buffered in memory and flushed at most once every 60 seconds, rather than
writing on every request. A hard crash loses up to 60 seconds of last-used history; nothing
else about a key is buffered.

## Rate limiting

Each key carries its own per-minute request limit (default 60, range 1–10000), applied to
**every** request it makes, reads included — an unbounded polling loop is a likelier accident
than a burst of writes. Exceeding it returns `429` with a `retry-after` header. A separate
global ceiling caps all key traffic together.

Failed credentials are counted separately, bucketed by client address rather than by key
(a refused request has no key to attribute), and every failure is written to the audit log as
`auth.api-key-failed`. Brute-forcing a 256-bit secret is infeasible; the point is that an
attempt leaves a trace to alert on. A client address that makes more than 30 failed attempts in a
minute is answered `429` with a `retry-after` header until the window passes, and the audit log
records one throttled row rather than one per attempt.

A key holding `updates: read` is pinned to the cached update check — it cannot force the
uncached path that spawns a subprocess per call. That stays with the browser session.

This limiter has no `X-Forwarded-For` awareness (unlike the sign-in limiter, which honours
`CONSOLE_TRUSTED_PROXY_IPS`). Behind a reverse proxy the per-key limits still work correctly,
because they key on the key id rather than on an address; only the recorded last-used IP and the
failed-credential bucket see the proxy's address.

## What the server enforces

- A key's access is its scope grid and nothing else. Keys carry no configurable IAM tier — the
  `owner` tier in the synthesized principal exists only because the policy engine denies any
  principal without a recognised tier, and `owner` is `Allow *`, which makes that check a no-op.
  It is not a second permission control, and a `tier` field appearing in a stored key record
  changes nothing.
- Authentication runs before the session gate, so a bearer request never reaches the CSRF check.
- An unrecognised namespace, an unrecognised level, or a misspelled level such as `"readonly"`
  normalizes to None. Nothing falls back to Read.
- A `"write"` level on a namespace whose writes are denied (`updates`, `addons`) or that has
  no write action (`logs`) is stored and evaluated as Read, never as write.
- Updating a key replaces its scopes wholesale. Omitting a namespace revokes it; there is no
  merge that could leave a stale grant behind.
- An unreadable key store fails closed — no key authenticates — and logs a warning.
- Every audited action records the acting principal — `{"type":"api-key","id":"..."}` for a
  key, `{"type":"session","tier":"..."}` for the browser. The browser session id is
  deliberately never written: it is half of the `asc_session` cookie value.
- Create, update and revoke are written to the audit log
  (`runtime/generated/web-admin-audit.jsonl`) as `settings.api-key-create`,
  `settings.api-key-update` and `settings.api-key-revoke`. Create records the key id, name and
  scopes; update records those plus `enabled`, along with `previousScopes` and `previousEnabled`
  (the values before the edit), and `clearedLastDenied` (the action that was dismissed) when the
  update was a Dismiss; revoke records only the id and name. Key material is never logged.

### Refused requests

A key that authenticates but whose scopes do not grant the route's action gets `403`:

```json
{"error": "This API key is not permitted to use this endpoint.", "code": "api_key_scope", "action": "bases:export-backup"}
```

`action` names only the action that was refused. Only a key whose secret verified receives this body, and it never
names the key's other scopes. A path the console has no action for gets `403` with
`{"error": "This endpoint does not exist or cannot be called with an API key.", "code": "api_key_unknown_route"}`.
Browser sessions see no change.

Refusals and rate-limit `429` responses are recorded in `runtime/generated/web-admin-audit.jsonl`:

- `auth.api-key-denied` records the public `keyId`, `action` (null for an unknown route) and
  `granted`, the key's level for that action's namespace at the time: a level such as `"write"`,
  a list of actions, or null. Unknown routes omit `granted` and carry `reason: "unknown_route"`.
- `auth.api-key-rate-limited` records the public `keyId`, `limitPerMinute`, and `ceiling`
  (`"key"` or `"global"`).

Both carry `suppressed` and `instance`. Diagnostic entries omit the raw request target and
include the HTTP method. Rows are throttled to one per key and action every 60 seconds,
with separate per-key buckets for unknown routes and rate limits. The next row's
`suppressed` counts the refusals swallowed in between. Every request still receives its `403`
or `429`.

`instance` is `{host, pid, startedAt, version}` of the console process that wrote the row, so
rows from two consoles sharing `runtime/generated`, or from before and after a restart, can be
told apart.

The same throttle applies to the generic refusal and rate-limit warnings in `docker logs`.
Use the admin audit log to see the public key ID, permission decision and suppressed count.
At startup the Console also logs its version and the number of keys loaded.

The console reads `runtime/secrets/api-keys.json` only at startup. Changes made through Settings
or the API apply immediately. A change written to the file any other way (restore, copy, hand
edit, a second console) is not seen until the console restarts. On a refusal the console checks
whether the file changed since it loaded or last wrote it. If it did, the audit row carries
`storeChangedOnDisk: true`, and the process warning tells the operator to restart the Console.
The running Console
skips background activity saves for a replaced key file and returns `409` for
key edits until it is restarted.
