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
| Ammunition Chest, Industrial Cooling System, Isotope Generator, Medical Storage Bin, Mineral Vault, Rapid Refinery, Salvage Locker, Sand Silo, Schematic Archive | `excluded` (`exchange-category`) | The 1.6.0.2 Exchange Consumables and Utility filters both exclude the native `Items.Consumables.BuildableSets` tag. The Exchange tree has no category for these patents. |
| Assault Ornithopter Water Storage Schematic, Scout Ornithopter Water Storage Schematic, Buggy Water Storage Schematic, Buggy Ice Cutteray Mk6 Schematic | `excluded` (`no-source`) | No source was found in 1.6.0.1. The 1.6.0.2 loot and crafting tables still contain no reference to these schematic templates. Re-check when a build adds a source. |
| Thermo-cap (`HeatConsumable`), Potent Thermo-cap (`B1C4_Unique_Consumable_T2`), Thermal Stabilizer (`B1C4_ThermalNeutralizer`) | Seeded | The 1.6.0.2 item and category tables place them under **Consumables → Utility**. The plan adds stock-grade stacks of 20 under the opt-in Polar Cap pack. Buyback stays below the verified Solari vendor price for Thermo-cap and Potent Thermo-cap. |
| Vial of Pestilent Mien (`Halloween_Consumable`) | `excluded` (`ended-event`) | Its known source was the Scourge vendor, who took Blood Marks. Blood and Ice removed the remaining event currency. [Funcom patch notes](https://duneawakening.com/news/dune-awakening-blood-and-ice-expansion-patch-notes/) |

Also recorded, from the same investigation: Glacial Ice and Processed Ice stay out on purpose
(`ice-buyback-loop`: their vendor prices would let buyback pay for a free refining loop); the placeholder-named
and NPC items are `placeholder`; every other item the game tags as not exchangeable is `game-excluded`.

The [Easy Dune Admin generator](https://github.com/n00bgames/eda-exchange-bot/blob/868ae5b6fbbdcc8cb148098162785481b5aeddd0/scripts/generate-seed-plan.py)
produced the three additional rows from the verified 1.6.0.2 item data. The plan retains its other listings.
