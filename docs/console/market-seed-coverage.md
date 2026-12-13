# Market Bot seed plan: what it leaves out, and why

The bundled seed plan (`runtime/data/market-seed-plan.json`) is generated, not hand-written, and it lists
only some of the items in the catalog (`runtime/data/admin-items.json`). Until issue #440 nothing recorded
which items were left out or why, so a game build could add items that never reached the Exchange without
anyone noticing.

`runtime/data/market-seed-exclusions.json` is that record, and
`console/api/test/marketSeedCoverage.test.js` (run in CI with the rest of the API tests) enforces it.

## The rule

Every catalog item must be exactly one of:

1. **a row of the plan** (`rows[].template_id`), or
2. **covered by a whole-source rule** (`sources` in the exclusions file: Contracts, Customizations, Emotes), or
3. **listed under a reason** in `items`, grouped by a reason code defined in `reasons`.

A catalog item that is none of these fails the test and the failure names it. An exclusion entry that has
become a plan row, or no longer exists in the catalog, also fails, so the list cannot go stale and hide the
next regression of the same item. Every reason has a **decision**:

| Decision | Meaning |
|---|---|
| `excluded` | Left out for good, with the reason (tagged by the game, placeholder, no source, and so on). |
| `unverified` | Left out, but nobody has checked in game whether the exchange would list it. Searchable on purpose. |
| `candidate` | Probably belongs on the exchange; not added yet. |

## When the test fails after a game build

1. Update `admin-items.json` as usual.
2. For each item the test names: add it to the plan (regenerate the plan from the new build's data), **or**
   add its id to the right list under `items` in `market-seed-exclusions.json` (sorted, one id per line),
   or add a new reason code with a decision and a text.
3. Never list an item just to silence the test: pick the reason that is true. `legacy-unverified` is for
   "no reason was ever recorded", not for new items.

## The 17 items issue #440 named

| Items | Decision | Why |
|---|---|---|
| Ammunition Chest, Industrial Cooling System, Isotope Generator, Medical Storage Bin, Mineral Vault, Rapid Refinery, Salvage Locker, Sand Silo, Schematic Archive | `unverified` (`building-set-unverified`) | The plan has no building-set rows and the exchange tree it is built from has no building-set folder. Unlike the other building sets, which the game tags for exclusion, these are untagged, so whether the exchange lists them is still to be checked in game. |
| Assault Ornithopter Water Storage Schematic, Scout Ornithopter Water Storage Schematic, Buggy Water Storage Schematic, Buggy Ice Cutteray Mk6 Schematic | `excluded` (`no-source`) | No source anywhere in the build 1.6.0.1 game data: nothing gives them out, so there is nothing real to sell. Re-check when a build adds a source. |
| Thermo-cap (`HeatConsumable`), Potent Thermo-cap (`B1C4_Unique_Consumable_T2`), Thermal Stabilizer (`B1C4_ThermalNeutralizer`), Vial of Pestilent Mien (`Halloween_Consumable`) | `candidate` (`consumable-candidate`) | Sourced consumables of a kind the plan already lists, not tagged by the game. Not added in this change: their exchange folder and price were not checked against the game build, and the plan is regenerated, not hand-edited. |

Also recorded, from the same investigation: Glacial Ice and Processed Ice stay out on purpose
(`ice-buyback-loop`: their vendor prices would let buyback pay for a free refining loop); the placeholder-named
and NPC items are `placeholder`; every other item the game tags as not exchangeable is `game-excluded`.

## What this does not do

* It does not decide that an `unverified` item is tradeable. Only a check in game does.
* It does not regenerate the plan. The generator lives outside this repository.
