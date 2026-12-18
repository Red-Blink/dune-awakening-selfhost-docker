# The unified give route

`POST /api/give` is one route to give, fill or add items to a base container, a Storage-tab container (a placeable chest or a vehicle) or, for give only, a player. It reads the mode and target from the body and runs the matching existing route's handler with the body that route would have read, so the write, the confirmation phrase, the rate limit, the pending-delete and backup checks, the audit entry and the answer are the existing route's own. The existing routes keep working unchanged, except for the Storage give and fill changes described under "A Storage target says what it resolved" (which inventory a vehicle or a chest is written to, and the added `result.target`).

## Request

- Targets: `baseContainer` (`baseId`, `containerId`), `storage` (`actorId`, a placeable chest or a vehicle; `storageId` is the older name for the same thing) and `player` (`playerId`, give only).
- Modes: `give` takes a list of items, `fill` and `add` take exactly one. A base container `give` takes 1 to 50 items. A Storage `give` takes one item per call (the Storage tab has no batch write). `add` is for base containers. A player target takes `give` only, with 1 to 25 items; `fill` and `add` are refused with a 400.
- No dry run.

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

## Authorization

A request needs two actions. `bases:unified-give` is the way in: without it the route answers 403, whatever else the principal holds. The action the mode and target need (the last column above) is then always required as well, so holding `bases:unified-give` alone, or a specific action alone, is refused and nothing is written. An explicit `Deny` of `bases:unified-give` (also a wildcard `Deny` such as `bases:*`) turns the route off for that principal; the existing routes are not covered by that deny. The name shares no prefix with `bases:give-item`, `bases:fill-item` or `bases:add-item`, so a `bases:give-item*` wildcard does not grant it by accident. The shipped owner and admin policies grant it through `*` and `bases:*`. A policy saved in `iam-policies.json` replaces the defaults, so it needs `bases:unified-give` added before its principals can use the route.

An API key needs the same two scopes: the one for `bases:unified-give` and the one the mode needs.

The route reads the body to find the mode, so a body that is not a valid request is answered with 400 before the specific action is checked. A principal who holds the route's action learns the validation message for a request it may not be allowed to make; the request writes nothing either way.

## Known limits

- The new Storage fill route refuses a vehicle that has a delete queued (409). The Storage give, which this route also reaches, does not: a Storage give into a vehicle with a delete queued is accepted, and the item is lost when the delete runs. That is the existing Storage give route's behaviour and is unchanged here. Neither Storage route checks whether a base delete is queued for the base a chest belongs to, or whether the base is backed up, the way the base container routes do.
- A Storage fill into a container that is full is refused with the existing Fill message ("Storage is full by item slot count"), without the counts the base container Fill adds.
