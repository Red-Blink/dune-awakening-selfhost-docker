# The unified give route

`POST /api/give` is one route to give, fill or add items to a base container, a Storage-tab container (a placeable chest or a vehicle) or, for give only, a player, and to delete items from a base container, a vehicle's cargo hold or a player. It reads the mode and target from the body and runs the matching existing route's handler with the body that route would have read, so the write, the confirmation phrase, the rate limit, the pending-delete and backup checks, the audit entry and the answer are the existing route's own. The existing routes keep working unchanged, except for the Storage give and fill changes described under "A Storage target says what it resolved" (which inventory a vehicle or a chest is written to, and the added `result.target`).

## Request

- Targets: `baseContainer` (`baseId`, `containerId`), `storage` (`actorId`, a placeable chest or a vehicle; `storageId` is the older name for the same thing), `player` (`playerId`; give, and delete of one item) and `vehicle` (`vehicleId`; delete only).
- Modes: `give` takes a list of items, `fill` and `add` take exactly one. A base container `give` takes 1 to 50 items. A Storage `give` takes one item per call (the Storage tab has no batch write). `add` is for base containers. A player target takes `give` (1 to 25 items) and `delete` (one item); `fill` and `add` are refused with a 400. `delete` takes a `selection` instead of `items` and is described under "Delete".
- No dry run. The existing delete routes have none either, so `delete` offers none: the confirmation phrase and the selection rules are its safeguards.

```json
{
  "mode": "give",
  "target": { "type": "baseContainer", "baseId": 12, "containerId": 345 },
  "items": [ { "itemId": "AzuriteOre", "quantity": 20 }, { "itemId": "PlantFiber", "quantity": 5 } ],
  "confirmation": "GIVE ITEMS TO STORAGE"
}
```

| `mode` and `target.type` | Same as | Phrase | Action needed |
|---|---|---|---|
| `give`, `baseContainer` | `POST /api/bases/{baseId}/containers/{containerId}/give-items` (all or nothing) | `GIVE ITEMS TO STORAGE` | `bases:give-item` |
| `fill`, `baseContainer` | `…/fill-item` | `FILL ITEM TO STORAGE` | `bases:fill-item` |
| `add`, `baseContainer` | `…/items` | `ADD ITEM TO CONTAINER` | `bases:add-item` |
| `give`, `storage` | `POST /api/storage/{storageId}/give-item` | `GIVE ITEM TO STORAGE` | `storage:mutate` |
| `fill`, `storage` | `POST /api/storage/{storageId}/fill-item` | `FILL ITEM TO STORAGE` | `storage:mutate` |
| `give`, `player`, one item with an `itemId` | `POST /api/players/{playerId}/give-item-id` | none | `players:give-item` |
| `give`, `player`, one item with an `itemName` | `POST /api/players/{playerId}/give-item` | none | `players:give-item` |
| `give`, `player`, two or more items | `POST /api/players/{playerId}/give-items` | none | `players:give-item` |

As with the existing routes, items given or filled into storage appear in the game only after the owning map restarts.

**A base container `give` is always the batch.** It never clamps: a quantity that does not fit is refused as a whole, with nothing given. The single-item `give-item` route clamps (it gives what fits and reports `clamped`). A caller that moves from `give-item` to `/api/give` and relied on the clamp gets a refusal instead; send a smaller quantity, or use `fill` for "as much as fits".

The route also adds `POST /api/storage/{storageId}/fill-item`, the Storage-tab counterpart of the base container Fill (the function behind it, `fillItemToStorage()`, existed but no route reached it). It needs `storage:mutate` and the phrase `FILL ITEM TO STORAGE`.

## A Storage target says what it resolved

A Storage target is an actor id. A bare number cannot be told from an inventory id by looking at it: on a live copy the same number was a chest's inventory id and the actor id of a loose Storage-tab box. So the write says what it resolved, in `result.target`: `{ actorId, kind, name, class }`, where `kind` is `placeable` or `vehicle`, `name` is the name the Storage tab lists, and `class` is the building type of a placeable or the class of a vehicle. A caller who meant another container sees the mismatch in the answer.

The request can say what it expects, and a mismatch is **refused with nothing written**:

- `expect`: `placeable` or `vehicle`. Another kind is refused.
- `expectName`: the name the target must have. Case and runs of spaces are ignored. Another name is refused.

| | Refused (nothing written) | Only echoed |
|---|---|---|
| An actor that is no Storage container at a base and no vehicle (a player's backpack, a refinery, a generator, an ownerless chest, a ghost) | yes, as before | |
| `expect` or `expectName` that do not match | yes | |
| `actorId` and `storageId` both sent and different | yes | |
| A vehicle with no cargo hold (`inventory_type` 0), or with more than one | yes | |
| An inventory id sent as if it were an actor id, when a Storage container happens to have that actor id | | yes: the write goes to that actor and the answer names it |

**A vehicle's cargo hold.** A vehicle's actor owns several inventories: the cargo hold is `inventory_type` 0, and the per-component holds are `inventory_type` NULL with no capacity. The Storage give used to take the lowest inventory id of the actor, which could be a component hold. On a database with the column, Storage give and fill now take only `inventory_type` 0 (a placeable is written only when it has exactly one inventory, whatever its type, as before; a vehicle never takes another type). A placeable with two or more inventories is refused with the separate-inventories text, including one that has a type 0 inventory next to another one: type 0 says which inventory of a vehicle is its cargo hold, not which inventory of a placeable is its storage. A database without the column keeps the old pick for a placeable, and refuses a vehicle (its cargo hold cannot be told from a component hold there). Nothing already in a component hold is moved.

## A player target

`give` to a player runs the existing player routes' own code, and the route picks the delivery path with their rules. The answer says which one it used in `delivery`:

| `delivery` | Meaning |
|---|---|
| `database` | The Console wrote the item row in the player's backpack (all or nothing for a list). Graded items, ranked schematics and pre-augmented items take this path, and so does a plain item for an offline player in a list. Some of these need the player to log in again before the item shows. |
| `live` | The Console asked the game to give the item. Checked against the backpack first, best effort and without a lock. |
| `queued` | One plain item with no grade and no augments is queued as a game command and answered with `202` and a task, whatever the player's online state. |
| `mixed` | A list whose items took different paths. Each entry of `results` carries its own `delivery`. |

The existing player routes ask for no confirmation phrase, so this target asks for none. A `confirmation` key is ignored. A list is checked as a whole before anything is written or sent: one bad item, or a set that does not fit the backpack, refuses all of it with `Nothing was granted.`

**All or nothing has a limit.** A list is all or nothing only when every item takes the `database` path: the rows are written in one transaction. When some or all items take the `live` path (the Console asks the game, one command per item), an item that fails after earlier ones were delivered does not undo them: the answer is `207`, `ok: false`, and each entry of `results` says which item was delivered and which failed. Read `delivery` and `results` before retrying a `207`; do not send the whole list again. An entry with `ok: false` is not always an item that failed: when the Console published the game command but could not read the backpack afterwards to confirm it, the entry carries `published: true` and a `warning` ("Backpack delivery could not be verified. Check the character's inventory before retrying."), and the item may still arrive. Check the character's inventory before sending that item again, or it may be given twice.

**One item and several items follow different rules** (the same as the existing routes). One plain item checks that it fits the backpack and is then queued as a game command: the answer is `202` with a task and `delivery: queued`, and the game applies its own rules when it runs the command, so a refusal there shows in the task, not in the answer. Any other single item, and every item of a list of two or more, is planned first (stack sizes, volume, backpack slots, the set as a whole) and then written or sent, and the answer carries the result of each.

Two request fields exist for a `player` target only (any other target refuses them with a 400):

- `asList: true` runs one item through the list route's rules and answers in the list's shape (`ok`, `results[]`, `delivery`). Without it, one plain item is queued as a single give.
- `historyScope: "admin-tools"` with an optional `historyFriendly` label (1 to 80 characters) makes the list route write the Admin Tools history row. A scope forces the list route even for one item. A label alone is ignored for a single plain item (it has no history row to name) and is passed on for a list. Any other scope is refused.

The Care Package and the add-on item grant API are not targets of this route; they have their own routes, confirmation, rate limit and audit entry.

## Delete

`mode: "delete"` removes item rows. It takes a `selection` instead of `items`, and a `confirmation` phrase that must be the one the matching existing route asks for.

```json
{
  "mode": "delete",
  "target": { "type": "baseContainer", "baseId": 12, "containerId": 345 },
  "selection": { "itemIds": [61001, 61002] },
  "confirmation": "DELETE ITEMS"
}
```

`selection` is exactly one of `{ "itemId": 61001 }` (with an optional `"count": 5` to take part of a stack), `{ "itemIds": [ ... ] }` (1 to 200 ids) or `{ "all": true }` (every item in the container). Item ids may be sent as numbers or as digit strings; send an id above 2^53 as a string, because a number that large cannot be held exactly and is refused. Each pair of target and selection is one of the seven existing delete routes, and runs that route's handler:

| `target.type` | `selection` | Same as | Phrase | Action needed |
|---|---|---|---|---|
| `baseContainer` | `itemId` (and `count`) | `DELETE /api/bases/{baseId}/containers/{containerId}/items/{itemId}` | `DELETE ITEM` | `bases:delete-item` |
| `baseContainer` | `itemIds` | `DELETE …/items` | `DELETE ITEMS` | `bases:bulk-delete-items` |
| `baseContainer` | `all` | `DELETE …/all-items` | `DELETE ALL ITEMS` | `bases:bulk-delete-items` |
| `vehicle` | `itemId` (and `count`) | `DELETE /api/vehicles/{vehicleId}/storage/items/{itemId}` | `DELETE ITEM` | `vehicles:delete-item` |
| `vehicle` | `itemIds` | `DELETE …/storage/items` | `DELETE ITEMS` | `vehicles:bulk-delete-items` |
| `vehicle` | `all` | `DELETE …/storage/all-items` | `DELETE ALL ITEMS` | `vehicles:bulk-delete-items` |
| `player` | `itemId` | `DELETE /api/players/{playerId}/inventory/{itemId}` | `DELETE ITEM` | `players:delete-item` |
| `storage` | any of the three | the row above for what the actor is: a chest at one base is a `baseContainer`, a vehicle is a `vehicle` | that row's | that row's |

The phrase, the rate limit, the pending-delete check (409 when the base or the vehicle has a delete queued), the base-backup check, the Storage-group rule, the all-or-nothing transaction of a bulk delete and the audit entry are the existing route's own. A wrong or missing phrase deletes nothing. A vehicle delete takes the vehicle's cargo hold only (`inventory_type` 0), as the vehicle delete routes do: an item of a component hold is not found there. With `itemId`, an id that is not in the selected container, hold or inventory is refused (400, "not found"). With `itemIds`, such an id is skipped, not refused: the answer is 200 and `result.removed` lists the rows that were deleted ("1 of 2"), so read `removed`, not only the status, to know which items are gone.

These pairs are refused with a 400 before anything runs: `count` with `itemIds` or `all`, or with a player target; `itemIds` or `all` for a player (one item at a time); `items` with `delete`; `selection` with another mode; a `vehicle` target with `give`, `fill` or `add`; `expect` and `expectName` with a target that is not a Storage target; the player history fields; **any key a delete does not know**. A delete takes only `mode`, `target`, `selection` and `confirmation` (a `baseContainer` target `baseId` and `containerId`, a `vehicle` target `vehicleId`, a `storage` target `actorId` or `storageId`, `expect` and `expectName`, a `player` target `playerId`, a selection `itemId`, `itemIds`, `all` and `count`), and anything else is refused, never ignored: a `dryRun` flag, or a misspelt safety flag, cannot be mistaken for a safeguard that is on. A `storage` target takes `actorId` (the older `storageId` also works) and the optional `expect` and `expectName`, nothing else.

**A fourth target type.** `vehicle` is a target of `delete` only. A vehicle's cargo hold has delete routes of its own (`/api/vehicles/{vehicleId}/storage/...`), separate from the Storage tab's, so the delete mode names it directly. `give` and `fill` to a vehicle keep using the `storage` target with the vehicle's `actorId`.

Deleted rows cannot be undone in the game. The route adds no backup of its own; neither do the existing routes.

## The old routes: a notice and a count

The sixteen routes that `POST /api/give` replaces keep working exactly as they do; nothing is removed and no answer changes. Each now carries two response headers and is counted.

| Replaced | Routes |
|---|---|
| give, fill, add to a base container | `POST /api/bases/{baseId}/containers/{containerId}/give-item`, `give-items`, `fill-item`, `items` |
| give, fill to a Storage-tab container | `POST /api/storage/{storageId}/give-item`, `fill-item` |
| give to a player | `POST /api/players/{playerId}/give-item`, `give-item-id`, `give-items` |
| delete from a base container | `DELETE /api/bases/{baseId}/containers/{containerId}/items/{itemId}`, `items`, `all-items` |
| delete from a vehicle's cargo hold | `DELETE /api/vehicles/{vehicleId}/storage/items/{itemId}`, `items`, `all-items` |
| delete from a player | `DELETE /api/players/{playerId}/inventory/{itemId}` |

- **The notice** is the headers of RFC 9745: `Deprecation: @<unix seconds>` (the day the routes were deprecated) and `Link: </api/give>; rel="successor-version"`. There is no `Sunset` header, because no removal day has been promised, and no key is added to any answer's body. The headers are set, and the call is counted, once the call has passed authentication, the policy check and the API key's scope check: a call refused by any of those is neither marked nor counted. A call refused later (a wrong confirmation phrase, the handler's own rate limit, a validation error, a delete the handler refuses) is marked and counted, because it reached the old route. A call stopped by an API key's rate limit before the handler is not.
- **The count** is in `runtime/generated/give-route-calls.json` (mode 0600): for each of the sixteen routes the number of calls and the time of the first and the last. It holds no request body, item, player, base, user or address. It is written at most every 30 seconds while calls arrive and when the Console stops (a stop by `SIGTERM` or `SIGINT` ends the process through its normal exit, which writes it), so a restart keeps it. A timer (30 seconds, not holding the Console open) writes it while calls arrive, and the exit of the Console writes what is left. A file that is not what the Console wrote (not valid, the wrong shape, over 1 MiB, or a directory) is moved aside as `give-route-calls.json.corrupt-<time>`, with one warning, and counting starts again from zero; these files are never deleted by the Console. A file that cannot be read at all (the disk, a busy file) is tried twice and then left where it is, not moved and not overwritten: counting goes on in memory and the held counts are added to the file's once it can be read. A count that cannot be written is one warning in the log and counting goes on in memory. The log and the status route name the kind of error (such as `EACCES`), never a path. Counting never fails a call. The timer also tries again after a failed write, not only a later call or the exit. To reset the count, stop the Console and delete the file: while the Console runs it holds the totals in memory and writes them back. A kill that gives the process no exit (a `SIGKILL`, the out-of-memory killer, power loss) loses up to the last 30 seconds of counts. The file and any `give-route-calls.json.corrupt-<time>` file are in `runtime/generated`, so a system backup archives them and a restore puts back the file that was archived (a running Console writes its own totals over it at its next write); a very large moved-aside file is archived too, and the Console never deletes it.
- **`GET /api/give/route-calls`** answers `{ deprecatedSince, successor, routes, persisted, lastWriteError }`: the counts, whether they are on disk, and the kind of the last write or read error if there was one (an error code such as `EACCES`, or `write_failed` or `read_failed`; never a message or a path). When the file could not be read at the start, `persisted` is `false` and `lastWriteError` is `read_failed` until a write succeeds, so a zero count is not mistaken for "nothing calls the old routes". It needs `logs:read`, held by the moderator, admin and owner tiers by default and not by player or observer: the counts show when items were given or deleted through the old routes, which those tiers have no other way to see. (`server:read`, which every tier holds, is not the action for that reason.) An API key that has `logs:read`, and a saved policy that grants `logs:*`, can read the route after an update.
- **The log** has one line per old route per run: "Deprecated route called: <route> (use POST /api/give instead)."
- **The Console's own web pages use `POST /api/give`** for the give (a list), fill, add and delete actions on base containers, vehicle cargo holds, the Storage tab and players, and for the player's Admin Tools gives, so a count above zero comes from something else: an integration, a script or the single-item give, or a browser tab opened before the update (it keeps the old pages until it is reloaded, and calls the old routes). **One page action still calls an old route: the single-item give into a base container** (`POST /api/bases/{baseId}/containers/{containerId}/give-item`). It clamps to what fits and reports how much was given; `POST /api/give` gives a list all or nothing and never clamps, so the page keeps the old route for that one action until the unified route has a clamp mode. That route's count stays above zero while the page uses it.
- **Roles and keys.** A role or API key needs `bases:unified-give` for every page action above, and `bases:unified-delete` as well for a delete, in addition to the specific action it always needed (`bases:give-item`, `bases:delete-item`, `vehicles:delete-item`, `players:give-item` and so on). A page refused for this reason shows the permission message with a note naming the two actions. The default owner and admin tiers hold them through `*` and `bases:*`; a custom policy that grants the specific actions only will find the pages refused until the two are added.
- **The page deletes now travel as `POST /api/give`** with the ids in the body, so a reverse proxy's access log or a rule that tells a delete from a give by the HTTP method no longer sees the difference or the target id; the Console's own audit entry is unchanged. After a rollback to a release without the route, a browser tab that still holds the newer pages fails on these actions until it is reloaded.

## Authorization

A request needs two actions, and a delete needs three. `bases:unified-give` is the way in for every mode, delete included: without it the route answers 403, whatever else the principal holds. The action the mode and target need (the last column of the tables above) is then always required as well, so holding `bases:unified-give` alone, or a specific action alone, is refused and nothing is written. A delete also needs `bases:unified-delete`, the delete mode's own action, so a policy can allow gives and refuse deletes: a role that has `bases:unified-give` and the specific give actions but not `bases:unified-delete` can give and cannot delete. Holding `bases:unified-delete` alone grants nothing. An explicit `Deny` of `bases:unified-give` (also a wildcard `Deny` such as `bases:*`) turns the whole route off for that principal, delete included; an explicit `Deny` of `bases:unified-delete` turns the delete mode off and leaves give, fill and add alone. The existing routes are not covered by either deny. Neither name shares a prefix with the specific actions (`bases:give-item`, `bases:delete-item` and so on), so a wildcard such as `bases:give-item*` or `bases:delete-*` does not grant them by accident. The shipped owner and admin policies grant it through `*` and `bases:*`. A policy saved in `iam-policies.json` replaces the defaults, so it needs `bases:unified-give` (and, for deletes, `bases:unified-delete`) added before its principals can use the route.

An API key needs the same scopes: the one for `bases:unified-give`, the one the mode needs and, for a delete, the one for `bases:unified-delete`. The `bases` Read+write grant of the key editor includes both route actions.

For a Storage target the specific action is the one of what the actor turns out to be (`bases:delete-item` or `bases:bulk-delete-items` for a chest, `vehicles:delete-item` or `vehicles:bulk-delete-items` for a vehicle), checked before anything about the actor is said, and before any handler runs, so a Storage target deletes nothing the matching target could not. What the answer tells a principal depends on which delete actions it holds for the selection (one item: `bases:delete-item` and `vehicles:delete-item`; several or all: the two bulk actions): a principal that holds neither is refused with a 403 before anything is read; a principal that holds the action of one kind only is refused with the same 403 (same status and body) for an actor of the other kind and for an actor that is no Storage target at all, so the refusal cannot be used to find out what an actor is; only a principal that holds the action of the kind the actor turns out to be sees the read's own refusals (a 400 for a chest reached by more than one base, and for an `expect` or `expectName` that does not match; a chest tied to no base is no Storage target, so it is refused like any other actor that is not one), and only a principal that holds both kinds' actions is told why an actor is no target. The read runs the same two queries (chest, vehicle) for every actor, so the kind of an actor does not change which queries run or how a refusal is worded. Both queries take a row lock, so a lock another transaction holds on a row can delay the read of that row; that delay is not hidden. A database error in the read answers 500, not a 400: before the principal has passed the action check the message is a generic one that names no table or column (`Storage could not be read. Nothing was written.`); after it, the message is redacted as every other error is.

The route reads the body to find the mode, so a body that is not a valid request is answered with 400 before the specific action is checked. A principal who holds the route's action learns the validation message for a request it may not be allowed to make; the request writes nothing either way.

## Known limits

- The new Storage fill route refuses a vehicle that has a delete queued (409). The Storage give, which this route also reaches, does not: a Storage give into a vehicle with a delete queued is accepted, and the item is lost when the delete runs. That is the existing Storage give route's behaviour and is unchanged here. Neither Storage route checks whether a base delete is queued for the base a chest belongs to, or whether the base is backed up, the way the base container routes do.
- **A Storage target for delete adds no new route and no new delete code.** The actor is read first (a read, nothing is written): a vehicle becomes a `vehicle` target, and a chest becomes a `baseContainer` target of the one base its claim leads to. The existing delete handler for that target then does the delete, so its Storage-group rule, ownership proof, 200-item limit, de-duplication, phrase, rate limit, pending-delete and backup checks, one transaction and audit entry apply unchanged. The read refuses with a 400 and writes nothing: an actor that is not a Storage chest at a base or a vehicle (a refinery, a generator, a character, an id that does not exist), a chest that no base owns, a chest that more than one base reaches (which base to delete from would be a guess; use the `baseContainer` target), and an `expect` or `expectName` that does not match. These refusals run before any handler, so they take no rate-limit tick and write no audit entry.
- The read and the delete run in two transactions. A chest that changes hands between them is refused by the handler, which proves the ownership again in its own transaction, so it is never deleted from under the wrong base. The `expect` and `expectName` checks are proven in the read only: a chest renamed between the read and the delete is still deleted from, if the same base still owns it, because the confirmation phrase and the selection are what the person confirmed.
- The delete mode has no dry run, and a Storage target adds none (the earlier delete targets have none either; an unknown key is refused). The route adds no backup of its own, and a Storage target adds none: deleted rows cannot be undone in the game, so take a database backup first (`dune db backup`, or `POST /api/backups/create`) and restore from it with `POST /api/backups/restore` if a delete was a mistake.
- A delete answers in the existing delete routes' shape. On success: `{ supported, backupCreated, result }`. A request the route's own parser refuses (the pairs above, a stray key, a bad id) answers 400 with `{ supported: false, error, reason }`, for every target, a player delete included. A refusal made inside the existing delete handler keeps that handler's own answer: the wrong or missing phrase (400), a base or vehicle with a delete queued (409), an item that is not in the container, cargo hold or player's inventory, a missing authorization (403) and the rate limit (429). A handler refusal (such as an item that is not found) takes a rate-limit tick and writes a failure audit entry, as a call to the existing route does; a parser refusal and a missing authorization do neither.
- A Storage fill into a container that is full is refused with the existing Fill message ("Storage is full by item slot count"), without the counts the base container Fill adds.
