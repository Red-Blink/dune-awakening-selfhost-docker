# Pre-Augmented Gear — API Reference

**Status:** Implemented in main | **Last Updated:** November 2026

---

## 1. Overview

The admin console supports augmenting eligible inventory items through two endpoints:

1. **Apply to existing item** — `POST /api/players/:id/augment-item`
2. **Pre-augmented grant by template ID** — `POST /api/players/:id/give-item-id` with `augments`

The friendly-name route, `POST /api/players/:id/give-item`, also supports
pre-augmented grants when its body supplies `itemName` instead of `itemId`.

Both write to `dune.items.stats` under `FAugmentedItemStats`. The player must be
**offline**; the API rejects online players. A relog is required after grant.

**Slot limits enforced by specialization keystones:**
- **Weapons**: up to 3 augments (Crafting keystones 44-49)
- **Clothing/armor**: up to 2 augments (Crafting keystones 42-43)
- **Unique Plastanium shields and power packs**: 1 augment with Blood and Ice (Crafting keystone 211)
- **Unique Plastanium vehicle PSUs in inventory**: up to 2 augments with Blood and Ice (Crafting keystones 222 and 228)

The new slots use exact item IDs and game compatibility tags. To use the inventory
editor on a PSU, it must be carried in the player's inventory.

Blood and Ice augments carry the game's `MinQualityLevel`. The catalog stores it as
`minQuality`, keys `gradeEffects` by quality from that level up to 5, and the API
writes `AppliedAugmentQualities` at no less than the minimum. A unique power pack
the game's `m_AugmentableItemsFilter` excludes (`PowerPack_Unique_PoisRadMitigation_06`,
no `LootTier.6` tag) has no augment slot.

Both flows auto-purchase missing Crafting specialization keystones via
`ensureAugmentSlotKeystones()`.

---

## 2. FAugmentedItemStats Format

```json
{
  "FAugmentedItemStats": [
    [],
    {
      "AppliedAugments": [
        { "Name": "T6_Augment_Damage1" },
        { "Name": "T6_Augment_Melee1" }
      ],
      "AppliedAugmentQualities": [5, 3],
      "AppliedAugmentRollData": [
        { "StatRolls": [1.0], "AppliedEffectIndices": [] },
        { "StatRolls": [1.0, 1.0], "AppliedEffectIndices": [0] }
      ]
    }
  ]
}
```

- **AppliedAugments** — array of `{ "Name": "<templateId>" }` objects. IDs use the
  `T6_Augment_` prefix (e.g., `T6_Augment_Damage1`, `T6_Augment_Armor1`)
- **AppliedAugmentQualities** — parallel array of quality levels (same index)
- **AppliedAugmentRollData** — parallel array of `{ StatRolls, AppliedEffectIndices }` objects

Complete stats JSON:
```json
{
  "FCustomizationStats": [[], {}],
  "FAugmentedItemStats": [[], {
    "AppliedAugments": [{ "Name": "T6_Augment_Damage1" }],
    "AppliedAugmentQualities": [5],
    "AppliedAugmentRollData": [{ "StatRolls": [1.0], "AppliedEffectIndices": [] }]
  }],
  "FItemStackAndDurabilityStats": [[], {
    "CurrentDurability": 500,
    "MaxDurability": 500,
    "DecayedMaxDurability": 0
  }]
}
```

---

## 3. Endpoints

### Apply to existing item

```
POST /api/players/:id/augment-item
Body: { itemId: 123, augments: ["T6_Augment_Damage1"], augmentQuality: 5 }
```

The route is audited as `players.augment-item` and requires the confirmation
phrase `APPLY AUGMENTS` in the request.

**Flow:**
1. Validates augment IDs, quality level
2. `requireOfflinePlayer()` — rejects online players
3. Locks item row `for update`, validates ownership
4. Reads the item's existing augments only to return them as `previous`; the
   requested list (deduplicated, internal cap: 20) replaces them
5. `validateAugmentsForTemplate()` — tag-based compatibility
6. `loadAugmentRollPayloads()` — determines the payload shape and normalizes rolls to perfect values
7. `ensureAugmentSlotKeystones()` — auto-purchases Crafting spec keystones
8. `buildAugmentedItemStats()` — generates `FAugmentedItemStats`
9. Updates `dune.items.stats`, resets `is_new` flag

### Pre-augmented grant

```
POST /api/players/:id/give-item-id
Body: { itemId: "AtreLMG5", quality: 5, augments: ["T6_Augment_Lmg1"], augmentQuality: 1 }
```

**Flow:**
1. `grantPlayerItem()` selects the database path when `augments` is non-empty
2. Creates new item via `giveItemToPlayer()`, which validates the augment IDs and template
   compatibility, then inside its transaction rejects an online player and runs the steps below
3. `loadAugmentRollPayloads()` — determines roll count/effect indices and produces perfect rolls
4. `ensureAugmentSlotKeystones()` — auto-purchases Crafting spec keystones
5. `buildItemStats()` — generates full stats JSON including `FAugmentedItemStats`
6. Writes to `dune.items` directly (offline path)

---

## 4. Key Functions

### `buildAugmentedItemStats(augmentIds, rollPayloads, existing = [])`

Generates `FAugmentedItemStats` with parallel arrays; any fields already present
in `existing` are spread in, with the applied-augment arrays overwritten:
```js
return [[], {
  AppliedAugments: augmentIds.map(id => ({ Name: id })),
  AppliedAugmentQualities: augmentIds.map(id => rollPayloads.get(id).quality),
  AppliedAugmentRollData: augmentIds.map(id => rollPayloads.get(id).rollData)
}];
```

### `augmentRollCount(augmentId)`

Returns roll count from `augmentCompatibilityCatalog()` using `rollCount`,
`statRollCount`, `gradeEffects`, and `effectSummary` fields. Returns `1`
if no data available. Not hardcoded.

### `perfectAugmentRollPayload(payload, augmentId)`

Generates `{ StatRolls, AppliedEffectIndices }` with all `StatRolls` set
to `1.0` (perfect rolls). It normalizes stored payload candidates and also
creates fallback payloads when no stored roll data is available.

### `loadAugmentRollPayloads(tx, augmentIds, qualityOverride, opts)`

Searches standalone augment items and existing augmented gear for payload
shape information. Every candidate is passed through
`perfectAugmentRollPayload()`, which preserves its roll count and
`AppliedEffectIndices` but replaces all `StatRolls` values with `1.0`.
Payloads from the same source template receive the highest score, followed by
payloads with multiple rolls. If no stored payload exists, the
function creates a perfect payload using the catalog-derived roll count.

### `ensureAugmentSlotKeystones(tx, player, templateId, augmentIds)`

Auto-purchases missing Crafting specialization keystones via
`purchased_specialization_keystones`. Also inserts baseline Crafting track
XP in `specialization_tracks` if needed. Called by BOTH apply and grant flows.

### `augmentSlotKeystoneIdsForTemplate(templateId)`

Returns keystone IDs for augment slots:
- **Clothing**: `[42, 43]` — 2 slots
- **Melee weapons**: `[44, 45, 46]` — 3 slots
- **Ranged weapons**: `[47, 48, 49]` — 3 slots
- **Dual-type**: all 6
- **Equipment slots** (shields, power packs): `[211]`
- **Vehicle PSUs**: `[222, 228]`

### `augmentTagsMatch(itemTags, augmentTags)`

Returns `true` if ANY augment tag matches ANY item tag (using `.some()`).
Not an "ALL must match" constraint — single match is sufficient.

### `augmentAllowedForTemplate(templateId, augmentId)`

Checks if an augment's tags have at least one matching item tag.
Loads tag data from `runtime/data/augment-compatibility.json`.

---

## 5. Augment Compatibility (Tag-Based)

Loaded from `runtime/data/augment-compatibility.json`. Actual augment IDs use
the `T6_Augment_` prefix:
```json
{
  "augments": {
    "T6_Augment_Damage1": { "tags": ["Items.Holsters.RangedWeapons"] },
    "T6_Augment_Armor1":  { "tags": ["Items.Clothes.Utility", "Items.Clothes.Stillsuit", "Items.Clothes.ScoutArmor", "Items.Clothes.HeavyArmor"] }
  }
}
```

The API does not derive compatibility tags from generic words such as
`rifle`, `knife`, or `armor`. `inferredAugmentItemTags()` first uses the
catalog's `equipmentSlots[templateId].tag` when the template has one; otherwise
it resolves the item's catalog metadata name and performs a normalized
exact-name lookup in the catalog's `methodItems` mapping, then looks the normalized template ID up in the
catalog's `itemAliases` mapping (template ID to item tags) for items the display-name table does not cover.
The picker (`augmentEligibility.ts`) reads the same three sources in the same order, and tests walk every
`itemAliases` row through both. Items without a mapping cannot use augments through the API.

A Give Multiple Items request is checked as a whole before any item is granted. Every refusal that can be known
before a write refuses the whole set (HTTP 400 `{ ok: false, error, failedIndex, results: [] }`, naming the item,
nothing granted): an item name that is unknown or ambiguous (an unknown item id is not checked up front: it is written as it is, and a failure there is a write-time refusal), an event cosmetic, a Grade 0 physical schematic for an
offline player, a graded or augmented item with no database actor ID, a bad item grade or augment grade, a quantity that is not an integer from 1 to 1000000, an item id or name in a form the write refuses, an augment
that does not fit the item, and an augmented item for an online player. A backpack capacity refusal returns HTTP 400 with an empty results array before delivery. Database-only sets roll back together. A live game command can still fail after the check. HTTP 207 lists the individual outcomes, so check what was delivered before retrying. The player's online state is read when the
request starts, again after the check and again before each augmented database grant (items without augments are not
re-read). If the read after the check fails, the set is refused whole with the error's own 4xx or 5xx status (404 when the player
is gone, 409 when it has no current actor ID, otherwise 503) and no `failedIndex`. A player who comes online before
the first grant makes the whole set refuse; one who comes online, or whose character is replaced, during the set stops the augmented items after that
point (each is reported as not granted, answer 207). A set that used to grant its valid items and fail one item with 207
is now refused whole with 400.
A client that read a refused set as HTTP 207 with per-item results must now also handle HTTP 400.

The API also uses `itemAliases` for Apply Augments on an existing inventory row, and
they take the melee or ranged slot keystones instead of all six.

Matching: `augmentTagsMatch()` uses `.some()` — ANY matching tag pair is
sufficient. An augment tagged `Items.Holsters.RangedWeapons` matches an item
tagged `Items.Holsters.RangedWeapons.Light.SMG` because the item tag starts
with the augment tag followed by a dot.

---

## 6. Flow Comparison

| | Apply to existing | Pre-augmented grant |
|---|-------------------|---------------------|
| Endpoint | `POST /augment-item` | `POST /give-item-id` by ID or `POST /give-item` by name |
| Player state | Offline required | Offline required (DB path) |
| Keystones | Auto-purchased | Auto-purchased |
| Roll data | Stored payload shape normalized to perfect rolls | Stored payload shape normalized to perfect rolls, with a catalog-derived fallback |
| Item | Existing (must own) | New item created |
| Stats built via | `buildAugmentedItemStats()` | `buildItemStats()` |

Both flows call `ensureAugmentSlotKeystones()` and `loadAugmentRollPayloads()`.

---

## 7. Constraints

| Constraint | Detail |
|-----------|--------|
| **Offline required** | Both endpoints reject online players |
| **Relog required** | Game processes augment data on next login |
| **Weapons** | Up to 3 augments (Crafting keystones 44-49) |
| **Clothing** | Up to 2 augments (Crafting keystones 42-43) |
| **Internal cap** | 20 augments per call (`.slice(0, 20)`) |
| **Ownership** | An existing item being augmented must be in the player's directly-owned inventory |
| **Compatibility** | Exact catalog item mapping plus ANY matching tag (`.some()`) from `augment-compatibility.json` |
| **Roll count** | Dynamic from compatibility catalog, not hardcoded |

---

## 8. Files

| File | Purpose |
|------|---------|
| `console/api/src/duneDb.js` | All augment functions |
| `runtime/data/augment-compatibility.json` | Augment-to-tag mapping (T6_Augment_ prefix) |
| `console/web/src/lib/augmentEligibility.ts` | Frontend compatibility matching |
| `console/api/test/pre-augmented-gear-regression.test.js` | Regression tests |

See [pre-augmented-gear-grant.md](../security/pre-augmented-gear-grant.md) for
the security review of the grant path (historical record, not maintained; the
control described is still in force).
