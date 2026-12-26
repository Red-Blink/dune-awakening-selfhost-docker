# Console IAM Architecture

**Status:** Current | **Last Updated:** December 2026

The Web Console applies an IAM action to every authenticated API route. Public authentication and health routes remain outside this gate, as do the public i18n read routes (`GET /api/i18n/languages` and `/translations`) and the signed peer-mesh i18n routes. Discord adapter routes continue to use their existing bearer-token and Discord capability checks.

**Hosted bot: requests are bound to the connected Discord server.** The hosted bot service serves many Discord servers and holds this console's adapter token. Once this console has given its token to that service, or has the hosted bot selected with a connected server stored, the adapter therefore also requires `actor.guildId` to be the Discord server this console is connected to, and otherwise answers 403 `guild_mismatch` before the role check. This check is separate from the IAM policy: no action name covers it and no policy can switch it off. `health`, `version` and `catalog` carry no actor and need the token only. While the hosted bot is selected, or the token was given to the service, and no server is connected, every adapter route is refused, those three included. Refusals are audited as `hosted-bot.adapter.guild-mismatch` with a token fingerprint, never the token or a server id. The [adapter contract](integrations/discord-control-bot/api-adapter-contract.md#server-binding-on-a-hosted-connection) lists when it applies.

**Release note:** a console connected to the hosted bot now refuses bot requests from any other Discord server. A connection made with an older version is covered without reconnecting when Settings shows its connected server; when it shows none, every request is refused until you connect again from **Settings → Discord Bot**. If you run your own bot and it gets `guild_mismatch`, select **Self Hosted**; if it still does, select **Regenerate Token** and give your bot the new token. If one console was connected to several servers in turn, only the last one connected keeps working.

**If you run your own bot, check this before you upgrade:** open **Settings → Discord Bot** and make sure that **Self Hosted** is selected. The Console stores **Hosted Bot** as soon as it is picked, so an earlier attempt that never connected can have left it there. Such a bot worked until now; after the upgrade it gets 403 `guild_mismatch` on every route, `health` included. The Console then writes a warning to its log when it starts, and Settings says so. Select **Self Hosted** to end it: a token that was not replaced keeps working. **Regenerate Token** alone does not end it. Self-hosted bots are not affected while **Self Hosted**, or nothing, is selected.

## Authorization flow

1. `auth.js` verifies the opaque `asc_session={id}.{HMAC(id)}` cookie and loads the server-side session.
2. `actions.js` maps the request method and path to one action such as `players:read` or `server:restart`.
3. `policy.js` evaluates the session tier using explicit-deny precedence: Deny, then Allow, then default Deny.
4. An unmapped authenticated route is denied. `rbacParity.test.js` prevents new routes from being merged without a mapping.
5. A handler whose privilege depends on the request *body* runs a second check, `requireAction`, once the body is parsed. It re-runs both gates above against a narrower action, so it can only narrow access, never widen it.

## Content-conditional actions

`actionForRoute` sees a method and a path, never a body. A route that does two things at two different blast radii therefore resolves to the safer of the two, and the handler narrows it afterwards. These actions are listed in `CONTENT_CONDITIONAL_ACTIONS` in `actions.js` so `allKnownActions()` — the set the API key scope catalog and any policy-authoring tool read — still sees them.

| Action | Route | Reached when |
|---|---|---|
| `database:execute` | `POST /api/database/query` | the SQL is not read-only |

`POST /api/database/query` resolves to `database:query`, a read-shaped name, and accepts write SQL down the same route. Before the split that made the default admin policy's `Deny` on `database:mutate` and `database:write-config` decorative: the narrow structured cell-edit was denied while arbitrary `UPDATE`/`DELETE`/`DROP` stayed reachable through the raw-SQL path admin still held. The write half is now `database:execute`. Both halves are owner-only: the raw SQL route (`database:query`) is not part of the `admin` policy, which keeps the table browser (`database:read`).

**The permission is not what enforces this.** `database:execute` is chosen by `isReadOnlySql`, which only asks whether the statement starts with a read keyword and avoids a blacklist — and every privileged mutation in this application is shaped `select dune.<fn>(...)`, which passes that test. `SELECT ... INTO` and `select 1; select fn()` pass it too. A keyword blacklist cannot be repaired to cover them (`delete` does not match `delete_actors`, and the schema ships hundreds of functions).

So the read path executes inside a `set transaction read only` transaction: **Postgres** refuses the write, whatever the classifier concluded. `database:execute` decides which path a statement takes and whether a pre-write backup is taken; the transaction is what makes the read path actually read-only (`databaseReadOnlyEnforcement.integration.test.js` covers this against a real database). The check runs before the mutation rate limiter and before the pre-write backup, so a refused caller triggers neither side effect.

Adding one: put the action in `CONTENT_CONDITIONAL_ACTIONS`, call `requireAction(req, res, action)` at the top of the handler, and decide its place in the default policies. `databaseQueryAuthz.test.js` is the pattern to copy for coverage.

## API key principals

An API key is the second principal type. It authenticates with `Authorization: Bearer <key>`
before `auth.js` runs, because a bearer request carries no CSRF token and `requireAuth` would
reject it. Its scope is a per-namespace Read/Read+write map of its own, evaluated by
`apiKeys.js` on top of the action this route resolved to.

Keys carry no configurable tier. The `owner` tier in the synthesized principal exists only so
`resolveSessionTier` recognises it — `owner` is `Allow *`, so the policy check is a no-op and
the key's scope map is the single thing deciding access. `settings:*`, `database:*`, `setup:*` and `community:*` are
denied to every key regardless of what its stored record says, which is what keeps key
management a browser-session operation. `updates:*` and `addons:*` are write-denied rather than
denied outright, so a key can poll for updates and list addons but never install either. See [console/api-keys.md](console/api-keys.md).

Session tier and identity are held in the server-side session store, not in the browser cookie. The store is persisted to `runtime/generated/sessions.json` with a MAC derived from the login password and session secret, so sessions survive a Console restart until they expire (12 hours) and are discarded if the password or secret changes or an entry fails verification.

## Policies

The default policies preserve full owner access and apply a deliberately **conservative** default to the lower tiers (see *Tier model* below). Password logins and `ADMIN_AUTH_DISABLED=1` create owner sessions, so existing Console installations keep their current behavior.

Policy documents use this shape:

```json
{
  "owner": {
    "version": 1,
    "tier": "owner",
    "statements": [
      { "Effect": "Allow", "Action": "*" }
    ]
  }
}
```

`Action` may be one string or an array. Exact actions, namespace wildcards such as `players:*`, and `*` are supported. Explicit Deny statements override Allow statements for every tier, including owner. An action pattern may contain only lowercase letters, digits, `:`, `-` and `*` (the only wildcard); a save containing anything else is refused and names the offending pattern, so a typo can never be persisted and break every request for that tier.

### Every action must exist

`PUT /api/settings/iam/policy` refuses a document naming an action that does not exist, listing the offenders. The test is *does this pattern match at least one action in the catalog*, so wildcards stay legal — `players:*` and `bases:delete-*` are fine, `player:*` and `players:reset-*` are refused because they match nothing.

This exists because the failure is asymmetric. A misspelled action in an **Allow** fails closed and grants nothing. The same string in a **Deny** withholds nothing while reading exactly like a restriction:

```json
{ "Effect": "Deny", "Action": ["players:reset-progression"] }
```

No route resolves to `players:reset-progression` — the route resolves to `players:reset` — so that statement denies nothing at all. It was this document's own example.

`GET /api/settings/iam/policies` returns an `actions` array alongside the policies: the full catalog, sorted (also duplicated under `allActions`, for the Access Control editor -- see below). Policies are hand-authored JSON with no editor UI otherwise, so that response is the vocabulary to author against.

A file at `runtime/generated/iam-policies.json` that already names a dead action is **loaded, not discarded** — the Console logs one warning per pattern at startup and keeps the operator's policy in force.

### Loading a stored file

At startup each lower tier of a stored file that reaches an owner-only action gets an explicit Deny for exactly those actions; the rest of its document applies as written.

A file that does not pass validation (not JSON, an unknown tier name, a malformed document or statement, an action pattern with other characters) is applied only as far as it can be read:

- an unreadable **Allow** entry is ignored;
- a tier with a malformed document, an effect other than `Allow` or `Deny`, or a **Deny** entry that cannot be read gets no permissions;
- a tier the file does not describe gets no permissions;
- **owner** gets the built-in owner policy, so the file can be repaired from Access Control.

The Console logs what it left out and does not change the file until a save. Before the Console first rewrites an existing policy file it copies it to `iam-policies.json.original` (see [the upgrade guide](console/authentication-upgrade-guide.md#going-back-to-an-earlier-release)).

A route that moved to another action since v1.4.70 asks for both the new action and the one it asked for then, so a stored policy or API key does not reach it through the new action alone:

| Route | Asks for |
|---|---|
| `GET /api/map/players`, `/bases`, `/storage`, `/services` | `players:read`, `bases:read`, `storage:read`, `server:read`, each with `maps:read` |
| `POST /api/server/funcom-token`, `/ip-change-restart`, `/ip-change-restart/check` | `server:write-credentials` with `server:write-config` |
| `POST /api/setup/save-token` | `server:write-credentials` with `setup:write` |
| `POST /api/setup/write-oauth-config`, `/save-oauth-secret` | `settings:write` with `setup:write` |
| `PUT` under `/api/players/` | `players:unclassified` with `players:read` |

`POST /api/settings/iam/policy/test` returns `known` alongside `allowed`. A misspelled action answers `allowed: false`, which reads as "my Deny works" — `known: false` is what distinguishes a real denial from a typo.

The policy API is owner-only under the default policy:

- `GET /api/settings/iam/policies` returns the active policy store plus `actions`, the full catalog of valid action names (also `actionMap`/`allActions`/`namespaces`, which the Access Control editor uses for its route-centric view).
- `PUT /api/settings/iam/policy` validates and atomically saves the complete policy store to `runtime/generated/iam-policies.json`.
- `POST /api/settings/iam/policy/test` evaluates an action for a tier without changing policy, and reports whether the action exists (`known`).

Updates that remove the owner's `settings:write` access are rejected so the local-password recovery path remains available.

## The split namespaces

`players:mutate` was one action covering all 41 mutating method+path pairs under `/api/players/` — kick, ban, wipe a character's progression, delete items from their inventory, mint currency, hand out max-level specializations. It is split by consequence:

| Action | Covers |
|---|---|
| `players:moderate` | kick, ban, unban |
| `players:configure-list` | change the inactive-player visibility threshold |
| `players:teleport` | teleport |
| `players:give-item` | give-item(s), give-item-id, augment-item, spawn-vehicle |
| `players:grant` | currency, XP, intel, faction reputation, faction, skill points/module, building & customization & recipe & research unlocks, specialization XP/grant-max/keystones, journey & tutorial completion |
| `players:reset` | reset-progression, clean-inventory, journey/tutorials/specializations/keystones resets |
| `players:delete-item` | delete one inventory row |
| `players:edit-item` | edit one inventory row in place |
| `players:repair` | gear, faction reputation, landsraad quests, login queue, vehicle decay, refuel, refill water |
| `players:recover` | character recovery |

**`players:mutate` is no longer in the catalog, but it still means what it meant.** See [Upgrading a policy that names a removed action](#upgrading-a-policy-that-names-a-removed-action) below. `owner` (`*`) still reaches everything. **Note:** the shipped `admin` policy reaches every `players:` and `guilds:` action but not everything else: it is an explicit allow list plus an owner-only `Deny` -- see the Tier model below for exactly what `admin`/`moderator`/`player` reach.

`guilds:mutate` was split for the same reason. `DELETE /api/guilds/{guildId}` is **disband** — it destroys the guild — and it shared one action with promoting a member, so a roster fix and a deletion were the same grant.

| Action | Covers |
|---|---|
| `guilds:disband` | delete the guild |
| `guilds:membership` | add a member, remove a member |
| `guilds:rank` | promote, demote |

Add and remove stay one action deliberately: two directions of the same roster knob. Both `DELETE` patterns are anchored regexes rather than prefix rules, because `/api/guilds/{id}` and `/api/guilds/{id}/members/{playerId}` share a prefix and the variable segment comes before the part that distinguishes them — the same reason `bases:delete` needs a real regex.

`bases:mutate` keeps the per-base knobs — refills (generator fuel and, since windtraps joined the generator refill, windtrap filters too), permissions, custodian, auto-refill enrollment, queue cancellations — and everything below was carved out of it for consequence or consent. Unlike the namespaces above, `bases:mutate` still exists and is still the bucket most base routes resolve to.

| Action | Covers |
|---|---|
| `bases:delete` | delete the base and everything on it |
| `bases:delete-item` | delete one stored item |
| `bases:bulk-delete-items` | delete several selected stacks, or clear a container |
| `bases:add-item` | create a new stored item |
| `bases:give-item` | give-item, give-items |
| `bases:fill-item` | fill an existing stack to its cap |
| `bases:write-config` | the auto-refill thresholds and scan intervals |
| `bases:export-backup` | download a base backup file: an existing backup, or a live base as a backup |
| `bases:import-backup` | import a base backup file as a new backup for a player |
| `bases:edit-backup` | reassign a picked-up base to another player, rename it, or move it to another map |
| `bases:delete-backup` | permanently delete a picked-up base and everything stored in it |

`bases:write-config` is the consent case rather than the blast-radius one: every other action here acts on one base and is reversible on that base, whereas the thresholds and intervals govern the automation for *every* enrolled base at once. An operator granted `bases:mutate` agreed to enroll bases, not to retune the policy behind all of them. It follows the per-feature settings convention (`exchange:write-config`, `maps:write-config`). The shipped governance-vs-operation policy keeps it owner-only; lower tiers can receive an explicit grant through Access Control.

`bases:import-backup` is a consent action: import creates a whole base (actors, pieces, stored items) for a player, so no `bases:read` or `bases:mutate` grant is read as consent to it. `bases:edit-backup` is split out on the same grounds: reassigning hands a player a whole base. `bases:export-backup` is too: the file carries every item stored in the base and imports as a whole base on any server, so a `bases:read` grant is not consent to it. These backup-file actions are owner-only by default under the shipped policy; lower tiers require explicit grants. Listing base backups and the blueprint download stay under `bases:read`.

`blueprints:mutate` and `addons:mutate` were split on the same grounds.

| Action | Covers |
|---|---|
| `blueprints:export` | bulk export (`POST /api/blueprints/export`) |
| `blueprints:import` | import |
| `blueprints:delete` | delete one blueprint |
| `addons:remove` | uninstall an installed addon |
| `addons:toggle` | enable, disable |
| `addons:bridge` | the manifest-authorized action channel |
| `addons:testing` | Addon Testing: view its state, enable or disable it, upload, approve, preview, roll back or remove a test build, and its restricted preview bridge |

Bulk export is read-only in effect — it only reads each blueprint and zips the results, and `GET /api/blueprints/{id}/export` is already `blueprints:read`. It is deliberately **not** folded into `blueprints:read`: one call pulls up to 500 blueprints, so granting read access to the list is not consent to bulk extraction. No existing read grant widens.

`addons:bridge` is separate from lifecycle control because the bridge acts with the **installed addon's** approved permissions — so "may enable an addon" must not imply "may run whatever that addon declared". It is owner-only, and the bridge additionally requires the caller to hold the console action matching each add-on permission it uses (`addonBridgeAccess.js`). API keys cannot reach any addon write regardless: `addons` is write-denied for keys, and the bridge refuses key principals outright.

`addons:testing` is not enough on its own: the handler also requires an owner or admin browser session and refuses API keys and `ADMIN_AUTH_DISABLED=1`, so granting it to a moderator policy reaches nothing. Its preview bridge accepts only typed reads and per-build test storage, never jobs, deliveries or SQL.

`players:unclassified` is a fail-closed sentinel, not something to grant. The three `POST`/`DELETE`/`PATCH /api/players/` prefix rules resolve to it so that a route nobody has classified yet cannot fall through to the method-agnostic `players:read` fallback and be authorized by a read-only grant. `actionSplits.test.js` asserts no route in `server.js` actually lands on it (and likewise for `guilds:`, `blueprints:` and `addons:`), so a new route fails CI until it is given a real action.

## Upgrading a policy that names a removed action

Splitting a coarse action is not a no-op for a policy that already named one. This document teaches the idiom

```json
{ "Effect": "Deny",  "Action": ["players:mutate"] },
{ "Effect": "Allow", "Action": ["players:*"] }
```

and simply deleting `players:mutate` turns that inside out: the `Deny` matches nothing, the surviving wildcard matches all ten successors, and the upgrade converts "no player mutations" into "every player mutation" — 22 actions gained and none lost, including `addons:bridge` and `guilds:disband`.

So the removed names are kept as **aliases**. `players:mutate`, `guilds:mutate`, `blueprints:mutate` and `addons:mutate` each resolve to exactly the actions the routes that used to resolve to them now resolve to:

| Removed | Now means |
|---|---|
| `players:mutate` | `moderate`, `teleport`, `give-item`, `grant`, `reset`, `delete-item`, `edit-item`, `repair`, `recover`, `unclassified` |
| `guilds:mutate` | `disband`, `membership`, `rank`, `unclassified` |
| `blueprints:mutate` | `export`, `import`, `delete`, `unclassified` |
| `addons:mutate` | `remove`, `toggle`, `bridge`, `unclassified` |

A `Deny` on a removed name still denies everything it used to; an `Allow` still grants everything it used to. `players:kick-all` is deliberately **not** in the list — it was already its own action before the split, so an alias must not hand it over.

The asymmetry is the point:

- **On load**, a stored policy naming a removed action is accepted and keeps its meaning. The Console logs one migration notice per name at startup, listing the successors.
- **On save**, `PUT /api/settings/iam/policy` refuses it, with an error naming the successors so the edit is mechanical.

That way an upgrade never silently re-interprets a policy and never refuses to start, while the next edit forces migration. Aliases are not in the catalog: they cannot be granted to an API key, and `GET /api/settings/iam/policies` does not offer them.

## Tier model (default policy)

The shipped defaults follow a **governance vs. operation** split, biased
over-restrictive by design: anything that could compromise, re-deploy, or
destroy the deployment is owner-only, and a capability added to the catalog
later defaults to owner-only until an operator grants it. Operators loosen the
lower tiers per-deployment via the Access Control editor (owner, admin,
moderator and player).

- **owner** — everything (`Allow: "*"`). The single root of trust: the only
  tier that can edit IAM policies, rotate credentials (the Funcom game-server
  token, the DB/admin passwords), change the server IP, deploy code
  (updates/addons), run destructive SQL, restore/import backups, and set the
  economy. Password / `ADMIN_AUTH_DISABLED` sessions are owner.
- **admin** — *operate the live server and moderate players.* The shipped Admin
  follows upstream main wherever its tests pin it: every `players:` action
  (including `give-item`, `grant`, `reset`, `delete-item`, `edit-item`, `repair`,
  `recover` and `configure-list`), every `guilds:` action, the item Give, Fill
  and Add routes (`bases:give-item`/`fill-item`/`add-item`, `storage:mutate`),
  base backup files and base settings (`bases:import-backup`/`edit-backup`/
  `delete-backup`/`export-backup`, `bases:write-config`), and the SQL console and
  database export (`database:query`, `database:export`; writing SQL,
  `database:execute`, stays denied). It also keeps the small stored things: the
  MOTD, announcements and login messages, map-chat messages and their schedules
  (`admin:map-chat` covers both), the weekly image-cleanup schedule
  (`server:storage-cleanup`) and clearing the admin action history
  (`admin:history:clear`), plus server lifecycle, map shards, read-only
  visibility, and taking (not restoring) backups. The rest of the hardening is
  this stack's own and stays owner-only for Admin: `settings:*`,
  `server:write-credentials`, `updates:apply/fix/repair`,
  `backups:restore/import/delete` and the system-backup actions,
  `addons:install/update/bridge`, `setup:write`, `database:write-config`/
  `mutate`/`execute`, `carepackage:grant/scan/write-config`,
  `exchange:market-write` and `admin:transfer-settings:write`. A Deny block keeps
  them unreachable even if a future edit widens the allow-list.
- **moderator** — live moderation only: read the live game world (server
  status, players, guilds, bases, storage, blueprints, vehicles, exchange,
  landsraad, sietches, deep desert, maps, logs), broadcast/map-chat, and mass
  kick (`players:kick-all`), as on upstream main. No database, backups,
  updates, addons, setup, care-package or `admin:*` reads; no config, no
  economy, no server lifecycle, nothing destructive. `admin:map-chat` also
  covers creating and editing map-chat schedules, which are stored.
  **Release note:** the default Moderator no longer holds `players:moderate` and
  `players:teleport` (individual kick/ban and teleport); it keeps mass kick
  (`players:kick-all`). A stored `iam-policies.json` is not rewritten for this: a
  Moderator policy that already names those actions keeps them.
- **player** — a read-only self-service view of the player's own things. It sees server health on Home, its own character, its own guild and that guild's roster, the bases, vehicles and storage it **owns** (permission rank 1; not ones it co-owns or has associate access to). It has no Live Map. It never sees another player's information: other players' names are removed from its asset lists, and search covers only what it owns. This is enforced in two layers. The policy above grants the tier-wide reads (`server`, `players`, `guilds`, `bases`, `vehicles`, `storage`); then `console/api/src/playerScope.js` applies a deny-by-default route allowlist (GET only) and the admitted handlers scope their results to the caller. Every other route, including base details, permissions, exports, deleted characters, raw settings, diagnostics and every `/api/map/*` route, is refused for the tier whatever the stored policy says. Widening the allowlist is a reviewed change (`playerRouteAllowlist.test.js` pins it). **Upgrading:** a stored `runtime/generated/iam-policies.json` replaces the shipped player policy, so an operator who has saved one must add `bases:read`, `vehicles:read` and `storage:read` to the player tier for those pages to work; until then they answer 403.

**Audit records for Discord sign-in.** A successful Discord sign-in is written
to the audit log with the person's Discord user id and Discord username, the
tier granted and where it came from. A sign-in denied after Discord has
identified the person records the Discord user id (no username) and the reason;
one that fails earlier records only the reason. Live re-checks of a signed-in session record
the user id with each tier change or revocation. Access tokens and the client
secret are never logged.

**Error text.** Moderator and player sessions receive one generic sentence in
place of the text listed below (`console/api/src/errorDisclosure.js`); the real
text is written to the console log. Owner and admin sessions receive responses
unchanged. Validation messages and other sentences written by
the console reach every role unchanged; a message raised by a database function
counts as database text.

Replaced for moderator and player:

- the error message of a 5xx response, unless the console wrote it for any
  reader, such as "not supported" (501), a request to try again later (503), or a
  Blueprint catalog or translation service failure;
- database, system and command errors in a 4xx response from the routes that use
  the shared error handler, and from base permissions, land claim and permission
  candidates, the player customization list, broadcast, shutdown broadcast, map
  chat and scheduled map message actions;
- the same errors inside a successful response from player position, the live
  map's markers and overlays, the base and vehicle lists, combat state warnings,
  live memory usage, and the per-item results of item and customization grants;
- `stderr` of a failed command reported inside a successful response, unless the
  command result is an entry of a list;
- the error event of a log stream.

This list is not exhaustive. Stored error text returned later (queued actions,
background workers, task output), command output, log lines and routes not named
above can still carry database or command text to these roles. Check a route
before widening a moderator or player policy to include it.

**Host details.** Many read routes return the output of the `dune` command as
`stdout`, `stderr` and `exitCode`, next to the typed `data` parsed from it, and
task results, log downloads and streams, and exports carry the same kind of
text. Only the Owner's own session receives it unchanged. Admin, Moderator,
Player, an API key (a scoped credential, not the Owner) and a request with no
session receive every string (and every object key) of the body with IPv4 and
IPv6 addresses replaced by `[address hidden]`, e-mail addresses by
`[email hidden]`, and host paths (absolute, relative, Windows, home and the
console's own directories) cut to their last name. Loopback and "any" addresses,
the console's own web paths and game asset paths stay. This is deny by default:
no field name decides whether a value is scrubbed, a value nested deeper than 24
levels is replaced, and a missing session is treated as a non-Owner. The fields,
their order and the exit code do not change, so the pages that parse `stdout`
keep working. The replacement is applied where every JSON response is written
(`console/api/src/hostDataView.js`), and the paths that write a body some other
way (log download and stream, task stream, JSON and CSV attachments) call the
same module; `test/responseChoke.test.js` fails for a new write that does not say
which way it is covered.

Two routes go one step further for Admin, Moderator and API keys. `GET
/api/server/status` keeps the structured `data` and the text Home parses, but
`data.summary.serverIp` is `null`. `GET /api/backups` lists each backup by name,
battlegroup id, created time, size and type only, and `stdout` and `stderr` are
empty: the page reads `rows`, and parses `stdout` only when there are none.

In every response, for those same callers, the `config` object of `GET
/api/setup/state` and `GET /api/settings` has neither `repoRoot` (the install
directory) nor `host` (the address the console listens on), and a field named
`repoRoot`, `installDir` or `installDirectory` is left out wherever it sits. Any
other field that holds a host path, whatever it is called (`dir`, `file`, `root`,
`path`, an `error` or `message` text), shows the file or directory name only,
because the replacement works on the value and not on the field name: an error
says which file could not be opened and not where it sits (character transfer
settings `path`, the item catalogs, building unlocks, the user settings
scripts).

Task output (`/api/setup/tasks`, needs `setup:read`) is filtered by tier. The
owner reads every task. Other tiers read the tasks started by an action their own
policy permits; tasks the console starts itself, such as a queued restart, are
owner-only.

Two catalog details make the admin/moderator line enforceable rather than
all-or-nothing:

- **`players:moderate` / `players:teleport`** are split out of the
  `players:mutate` economy bucket (`REGEX_ACTIONS_BY_METHOD_PATTERN`), so a
  policy can grant individual moderation without give-item / add-currency /
  reset-progression. The shipped Admin holds every `players:` action; the shipped
  Moderator holds neither.
- **`server:write-credentials`** carries the Funcom token and the server IP
  change (and the setup-time `save-token`), split from the operational
  `server:write-config`, so those trust-anchor writes are owner-only on every
  path.
- **API keys run as a synthesized `owner` tier**, so the policy engine is a no-op for them
  and their per-namespace scope map (plus three deny sets) is the sole control. Beyond the
  denied namespaces (`settings`/`database`/`setup`) and write-denied namespaces
  (`updates`/`addons`), specific **actions** are denied to keys regardless of scope:
  `server:write-credentials` (Funcom token + IP) and `backups:restore`/`import`/`delete`
  (whole-DB overwrite / identity adoption / recovery destruction). See
  [console/api-keys.md](console/api-keys.md).
- **Raw SQL via `POST /api/database/query`**: the route needs `database:query`
  (held by owner and, as on upstream main, by Admin), and a non-read-only
  statement additionally needs `database:execute`, checked in the handler, which
  is owner-only. A stored policy that grants Moderator or Player
  `database:query`, `addons:bridge`, `storage:mutate`,
  `bases:give-item`/`fill-item`/`add-item` or `carepackage:scan` (or Admin
  `addons:bridge` or `carepackage:scan`) has an explicit Deny for those actions
  added at startup; its other permissions are unchanged.
  See [databaseQueryAuthz.test.js](../console/api/test/databaseQueryAuthz.test.js)
  and the read-only-enforcement details above.

## Route maintenance

When adding an authenticated API route, add its method/path mapping to `actions.js` in the same change and run:

```bash
cd console/api
node --test test/rbacParity.test.js test/policy.test.js test/auth.test.js test/databaseQueryAuthz.test.js test/policyActionValidation.test.js test/actionSplits.test.js test/databaseReadOnlyEnforcement.integration.test.js
```

Parameterized routes use the method-aware and prefix mappings at the bottom of `actions.js`. Prefer exact mappings whenever the route has a fixed path.
