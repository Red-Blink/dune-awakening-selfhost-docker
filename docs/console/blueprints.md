# Blueprint Import/Export — Developer Documentation

**Status:** Current | **Last Updated:** November 2026

## Overview

The Blueprints feature allows server admins to import, export, list, and delete
player building blueprints through the admin console. Blueprints are stored as
`BuildingBlueprint_CopyDevice` solido items in the player's backpack inventory.

Database updates preserve equipment rotations already stored on blueprint
items. If a legacy import already has tilted equipment, install a fresh item
from the original blueprint file. Reimporting does not move projections
already placed in the world.

## Architecture

```
┌──────────────────────────────────────────────────────────┐
│ Admin Console (React SPA)                                │
│ ┌──────────────────────────────────────────────────────┐ │
│ │ BlueprintsPanel.tsx                                   │ │
│ │ - File upload with multi-select                       │ │
│ │ - Progress bar during import                          │ │
│ │ - DataTable with checkbox selection                   │ │
│ │ - Export Single / Selected / All                      │ │
│ │ - Delete Single / Selected                            │ │
│ │ - Inventory capacity check (all-or-nothing)           │ │
│ └────────────────┬─────────────────────────────────────┘ │
└──────────────────┼──────────────────────────────────────┘
                   │ fetch() + FormData / JSON
┌──────────────────▼──────────────────────────────────────┐
│ Node HTTP API server (server.js)                         │
│ ┌──────────────────────────────────────────────────────┐ │
│ │ GET  /api/blueprints              → listBlueprints()  │ │
│ │ GET  /api/blueprints/:id/export   → exportBlueprint() │ │
│ │ POST /api/blueprints/export       → bulk zip export   │ │
│ │ GET  /api/blueprints/community*   → community catalog │ │
│ │ POST /api/blueprints/import       → importBlueprint() │ │
│ │ DEL  /api/blueprints/:id          → deleteBlueprint() │ │
│ └──────────────────┬───────────────────────────────────┘ │
└────────────────────┼────────────────────────────────────┘
                     │ pg (parameterized)
┌────────────────────▼────────────────────────────────────┐
│ PostgreSQL — dune schema                                 │
│ ┌──────────────────────────────────────────────────────┐ │
│ │ building_blueprints         (id, item_id, player_id)  │ │
│ │ building_blueprint_instances (piece data)             │ │
│ │ building_blueprint_placeables (decor data)             │ │
│ │ building_blueprint_pentashields (shield data)          │ │
│ │ items                       (inventory items)         │ │
│ │ inventories                 (slot/volume limits)       │ │
│ └──────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────┘
```

## Database Schema

### Tables used

| Table | Key columns | Purpose |
|-------|-------------|---------|
| `dune.building_blueprints` | `id`, `item_id`, `player_id`, `building_blueprint_map` | Blueprint metadata |
| `dune.building_blueprint_instances` | `building_blueprint_id`, `instance_id`, `building_type`, `transform`, `hologram`, `provides_stability`, `health` | Building pieces |
| `dune.building_blueprint_placeables` | `building_blueprint_id`, `placeable_id`, `building_type`, `transform`, `hologram` | Placeable objects |
| `dune.building_blueprint_pentashields` | `building_blueprint_id`, `placeable_id`, `scale` | Pentashield data |
| `dune.console_blueprint_pitch_first` | `blueprint_id`, `item_id` | Console-owned provenance marker, written for each imported blueprint that has placeables (created on import if missing) and read on export; deleted with the blueprint |
| `dune.items` | `id`, `inventory_id`, `template_id`, `stack_size`, `position_index`, `stats`, `volume_override` | Inventory items |
| `dune.inventories` | `id`, `actor_id`, `inventory_type`, `max_item_count`, `max_item_volume` | Inventory containers |
| `dune.player_state` | `player_pawn_id`, `character_name`, `online_status` | Player state |

### Item Stats JSON Structure

Each `BuildingBlueprint_CopyDevice` item stores blueprint metadata in `dune.items.stats`:

```json
{
  "FCustomizationStats": [[], {}],
  "FBuildingBlueprintItemStats": [[], {
    "PlayerBlueprintId": "!!bbp#123",
    "BuildingBlueprintName": "My Base",
    "PlayerBaseBackupId": {}
  }],
  "FItemStackAndDurabilityStats": [[], {
    "DecayedMaxDurability": 0.0
  }]
}
```

- `PlayerBlueprintId`: Format `!!bbp#ID` — used by game server to link item to blueprint
- `PlayerBaseBackupId`: Empty object `{}` — present in live solido format for compatibility
- `BuildingBlueprintName`: Display name for the blueprint

## API Reference

### GET /api/blueprints

Returns all blueprints for all players.

**Response**: JSON array of objects:
```json
[
  {
    "id": 14,
    "owner_id": "6",
    "owner_name": "PlayerName",
    "item_id": 789309,
    "pieces": 2217,
    "placeables": 188,
    "name": "My Base"
  }
]
```

### GET /api/blueprints/:id/export

Exports a blueprint as downloadable JSON file.

**Response**: JSON file download with structure:
```json
{
  "name": "My Base",
  "instances": [
    {
      "instance_id": 0,
      "building_type": "Foundation_1",
      "x": 7545.8,
      "y": -2697.4,
      "z": 1418.6,
      "rotation": -60.0,
      "provides_stability": true
    }
  ],
  "placeables": [...],
  "pentashields": [...],
  "designer": {
    "coordinateConvention": "game-v1",
    "placeableRotationConvention": "native-yaw-y"
  }
}
```

Keep the `designer` block when editing a file by hand. Without
`placeableRotationConvention`, import treats placeable rotations as an older
format and converts them.

### POST /api/blueprints/export

Exports several blueprints as one zip (Export Selected / Export All).

**Request**: JSON `{ "ids": [14, 15] }`. Ids are deduplicated and must be
positive safe integers. At least one is required, at most 500 (`400` with
"Select at least one valid blueprint to export." or "A maximum of 500
blueprints can be exported at once.").

**Response**: `application/zip` named `blueprints-<timestamp>.zip`, one
`<blueprint name>.json` per id (a numeric suffix is added on a name clash), each
in the same format as the single export. Requires the `blueprints:export`
action, which is not included in `blueprints:read`.

### Community blueprints

The Blueprints sub-tab has a **Browse Blueprints** view
(`CommunityBlueprintBrowser.tsx`) next to the player's own list. It reads a
remote catalog (base URL from `DUNE_BLUEPRINT_CATALOG_URL`,
`console/api/src/services/blueprintCatalog.js`):

- `GET /api/blueprints/community?q=&set=&sort=newest&limit=20&offset=0` lists
  catalog entries. A catalog failure returns the upstream status (default
  `502`) with an error message.
- `GET /api/blueprints/community/:id/preview` returns the entry's preview image
  (`cache-control: private, max-age=300`).
- `POST /api/blueprints/community/:id/install` with body `{ "playerId": <pawn id> }`
  imports the entry into that player's backpack through the same
  `importBlueprint()` path as a file import, audited as
  `blueprints.community-install`. The response is the import result plus a
  `source` summary.

The two `GET` routes use `blueprints:read`; install uses `blueprints:import`.

### POST /api/blueprints/import

Imports one blueprint JSON file per request. The UI sends up to 10 files one
request at a time.

**Request**: `multipart/form-data`
- `file`: Blueprint JSON file (only the first `file` part is read)
- `player_id`: Player pawn ID (numeric, required)

**Constraints**:
- Max request size: 32 MB (32 << 20 bytes)
- Max files per UI batch: 10 (frontend-enforced, sent sequentially)
- Player must exist in `dune.player_state`
- Inventory must exist in `dune.inventories` (type 0)
- At least one structure or placeable must remain after filtering. Shield scale data alone cannot create a Solido.
- Each pentashield scale must reference a distinct horizontal or vertical shield surface. If a legacy file numbers every placeable from 1 but every shield reference from 0, the Console repairs the links only when the entire corrected set matches the surfaces. Unresolved links fail before creating an inventory item.
- `Totem_Small_Placeable` and `Totem_Placeable` claim consoles are removed before import; linked pentashield rows are removed with them
- A blueprint containing only a claim console is rejected instead of creating an empty Solido item
- Player can be online — import succeeds with relog warning

**Response**:
```json
{
  "ok": true,
  "message": "Imported 2217 pieces + 188 placeables + 0 pentashields -> My Base (#14, item 789309) in player inventory",
  "blueprintName": "My Base",
  "blueprintId": 14,
  "itemId": 789309,
  "pieces": 2217,
  "placeables": 188,
  "pentashields": 0,
  "removedClaimConsoles": 0,
  "removedPentashields": 0,
  "online": false
}
```

Live-base and stored-blueprint exports apply the same claim-console filter. The
claim console defines ownership and build-area state; restoring it as ordinary
Solido content can create a duplicate or malformed Sub-Fief claim. The actual
base structures and ordinary placeables remain in the exported blueprint.

### DELETE /api/blueprints/:id

Deletes a blueprint and its associated inventory item.

**Transaction**: Removes rows from these tables in order:
1. `console_blueprint_pitch_first` (only when that table exists)
2. `building_blueprint_pentashields`
3. `building_blueprint_placeables`
4. `building_blueprint_instances`
5. `building_blueprints`
6. `items`

Returns `404` (`{ "ok": false, "error": "Blueprint not found" }`) when the blueprint does not exist.

**Response**:
```json
{ "ok": true }
```
or
```json
{ "ok": false, "error": "Blueprint not found" }
```

## Name Resolution

Blueprint names are resolved in this priority order:

1. `bf.name` — JSON `"name"` field
2. `bf.Name` — JSON `"Name"` field (capital N)
3. `bf.blueprint_name` — JSON `"blueprint_name"` field
4. **File name** — derived from uploaded filename, with `.json` stripped
5. `bf.instances[0].building_type` — first piece type
6. `"Imported Blueprint"` — hardcoded fallback

### Name Sanitization

All name sources are sanitized:
- `_` (underscore) → replaced with space
- `.` (dot) → replaced with space
- `\` (backslash) → replaced with space
- Multiple consecutive spaces collapsed to single space
- Leading/trailing whitespace trimmed

Example: `Hawks_Base.v2.json` → `"Hawks Base v2"`

### Name Deduplication

If a blueprint with the same sanitized name already exists for the player,
a Windows-style numeric suffix is appended:

- First duplicate: `"My Base (2)"`
- Second duplicate: `"My Base (3)"`
- etc.

Before deduplication, any existing ` (N)` suffix is stripped from the name,
preventing nested suffixes like `"My Base (1) (2)"`.

Example:
- Import `"Base (1).json"` → strip `(1)` → base = `"Base"`
- If `"Base"` exists, try `"Base (2)"` → `"Base (3)"` → etc.

## Inventory Validation

### Slot Check (Backend)

During import, the transaction queries:
```sql
select count(*)::int as cnt from dune.items where inventory_id = $1
```
and compares against `dune.inventories.max_item_count` (default: 40).

If `used >= max`, the import is rejected with:
`"Inventory full (40/40 slots). Cannot import blueprint."`

### Slot Check (Frontend)

The frontend calls `GET /api/players/:id/inventory` (which returns the backpack plus the
character-gear, loadout, and unique-schematic containers, each row tagged with
`inventory_type`) and counts only backpack rows — `inventory_type = 0` — against
`availableSlots`, since imported blueprints land in the backpack. It blocks the entire batch
if `importFiles.length > availableSlots`. This is all-or-nothing — no partial imports.

### Volume

Import does not check volume, only free slots.
A solido item (`BuildingBlueprint_CopyDevice`) has negligible volume (~0.1-1.0),
so volume is rarely a bottleneck vs. slot count (40 default).

## Frontend Component

### BlueprintsPanel.tsx

React component integrated into `CharacterAdminUI` as a sub-tab after Journey and before Bases.

**State management**:
- `rows`: blueprint list from API
- `selected`: Set of selected blueprint IDs
- `importFiles`: files selected for import (replaced on each new upload)
- `fileInputKey`: bumped to reset the file input
- `loading`/`importing`/`exporting`/`deleting`: boolean flags for loading states
- `importProgress`: `{ current, total, name }` for progress display
- `result`: the status/error result shown after an action
- `view`: `"player"` (the player's blueprints) or `"browse"` (community catalog)

**Key behaviors**:
- Import button disabled when: no files selected, no player selected, or import in progress
- `importing` flag set to `true` immediately on click, reset to `false` on ALL exit paths
- Old messages cleared on each new attempt
- File input replaces previous selection on re-click (not append)
- Max 10 files per import batch
- Inventory capacity checked before import; batch rejected if insufficient slots

### Progress Indicator

During import, a full-width panel appears above the action buttons:

```
┌──────────────────────────────────────────────┐
│ Importing 3 of 5                              │
│ Hawks_Base.json                               │
│ ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░░░░ (accent gradient)    │
└──────────────────────────────────────────────┘
```

## Batch Processing

Building instances and placeables are inserted in batches of 50 rows
(`BLUEPRINT_IMPORT_BATCH_SIZE = 50`). A 2217-piece blueprint generates
~45 insert batches. The entire import runs in a single database transaction.

Large blueprints (2217 pieces + 188 placeables) import in ~1-2 seconds.

## Security

### CSRF Protection

All mutation endpoints (POST, DELETE) require a valid `x-csrf-token` header,
validated against the session's CSRF token in `auth.js`.

### SQL Injection

All database queries use parameterized values (`$1`, `$2`, etc.).
No SQL string concatenation with user input.

### Input Validation

| Input | Validation |
|-------|-----------|
| `player_id` | Must be numeric, > 0 (`Number.isFinite`) |
| Blueprint file | Must parse as valid JSON |
| Blueprint content | At least one structure or placeable, finite transforms, and valid shield links and scales |
| Blueprint ID (delete/export) | Must be numeric, > 0 |
| Upload size | Max 32 MB enforced by `readMultipartForm` |
| Name field | String cast + sanitization before DB insertion |

### Route Order

Routes are registered in order to prevent path confusion:
1. `GET /api/blueprints` (list)
2. `GET /api/blueprints/community`, `.../community/:id/preview`, `POST .../community/:id/install` (community catalog)
3. `POST /api/blueprints/export` (bulk export)
4. `GET /api/blueprints/:id/export` (export)
5. `POST /api/blueprints/import` (import)
6. `DELETE /api/blueprints/:id` (delete)

Routes 1-5 use exact matching before the generic `:id` delete pattern,
preventing `"import"` or `"export"` from being interpreted as blueprint IDs.

### Error Redaction

Error messages returned to the client are redacted via the `redact()` function
to prevent leaking internal paths, stack traces, or sensitive configuration.

### Audit Trail

All blueprint mutations log to the audit system:
- `audit(config, req, "blueprints.import", {...})`
- `audit(config, req, "blueprints.delete", {...})`
- `audit(config, req, "blueprints.community-install", {...})`

## Testing

### Test Files

| File | Scope |
|------|-------|
| `test/blueprints.test.js` | Unit tests: import, export, rotation conversion, list, delete, deduplication, name sanitization, slot limits, batch handling, edge cases |
| `test/httpSafety.test.js` | Multipart form: fields+files, binary, size limits, quoted boundaries, path traversal |
| `test/blueprints-http-routes.test.js` | Route validation, ID parsing, filename sanitization |
| `test/blueprintCatalog.test.js` | Community catalog client |
| `test/blueprintArrayBoundsPatch.test.js` | Blueprint array-bounds SQL patch and its `update-db.sh` wiring |
| `web/src/features/blueprints/CommunityBlueprintBrowser.test.tsx` | Community blueprint browser UI |

### Running Tests

```bash
cd console/api
npm ci
node --test test/blueprints*.test.js test/httpSafety.test.js
```

### OWASP Top 10 Security Tests

Additional security tests live in the
[ops-observability addon](https://github.com/yacketrj/dune-ops-observability-addon/tree/main/pipeline/tests)
and can be injected into any repo:

```bash
bash pipeline/run-security-tests.sh <path-to-repo>
```

Covers A01-A10 static analysis checks for the blueprint API surface.

## Known Issues

### P34 Crash on In-Game Blueprint Preview

- **Status**: OPEN
- **Finding**: Game server crashes (P34) when previewing some imported blueprints in-game
- **Fixed**: `PlayerBaseBackupId` added to stats JSON to match live solido format
- **Fixed**: Console imports retain the ordinary PostgreSQL array bounds verified before v1.4.26; the database-update repair targets only Console-owned imports and never rewrites native Funcom Blueprint rows
- **Fixed**: The game projects equipment using `X,Y,Z,Pitch,Yaw,Roll`. New Console imports store the Solido JSON `rx,ry,rz` angles in that order. The Console records the layout alongside each new import so exporting it preserves the same angles. Older and native rows retain their existing export behavior. To replace an affected Solido, export and reimport it, or import the original file again. Existing projections stay at their saved positions and angles.
- **Import safeguards** cover mismatched legacy shield references and malformed transform data. Existing items are unchanged. Import the original file again to create a corrected copy. A successful database round trip does not verify the in-game preview.
- **Verification needed** on an isolated world with a reproducible game build and map. Compare the same blueprint before and after import, including a native control. The native save function also writes an empty map name and enables holograms. Neither field alone identifies a damaged blueprint.

### Volume Validation

Import does not validate inventory volume limits. The item catalog carries volumes, so a check is possible.

## Deployment

### E2E Clean Stack

```bash
# Deploy latest code to e2e-clean
docker cp console/api/src/blueprints.js redblink-dune-docker-console:/app/src/blueprints.js
docker cp console/api/src/server.js redblink-dune-docker-console:/app/src/server.js
docker cp console/web/dist/. redblink-dune-docker-console:/app/web-dist/
docker restart redblink-dune-docker-console
```

### Rebuild Frontend

```bash
cd console/web && npx vite build
```

## Files

| File | Purpose |
|------|---------|
| `console/api/src/blueprints.js` | Blueprint CRUD operations |
| `console/api/src/services/blueprintCatalog.js` | Community catalog client |
| `console/api/src/httpSafety.js` | Multipart form parser, static safety |
| `console/api/src/server.js` | HTTP route handlers |
| `console/api/src/duneDb.js` | Player inventory query (the frontend filters to the backpack) |
| `console/web/src/features/blueprints/BlueprintsPanel.tsx` | React UI component |
| `console/web/src/features/blueprints/CommunityBlueprintBrowser.tsx` | Community catalog browser |
| `console/web/src/features/players/CharacterAdminUI.tsx` | Tab integration |
| `console/api/test/blueprints.test.js` | Unit tests |
| `console/api/test/httpSafety.test.js` | Multipart tests |
| `console/api/test/blueprints-http-routes.test.js` | Route tests |

See [blueprints-report.md](../archive/blueprints-report.md) for the original
feature specification and test report from PR #80 (historical record, not
maintained).
