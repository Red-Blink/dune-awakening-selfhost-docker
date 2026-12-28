# Item tiers and refining recipes data

**Status:** Current | **Last Updated:** December 2026

Two data files under `runtime/data` carry the item tier and the refinery recipes that the Console API serves to tools such as a crafting planner:

- `runtime/data/admin-items.json`: the item catalog. Rows may carry an optional `tier`.
- `runtime/data/refining-recipes.json`: the refinery recipes, read by `GET /api/admin/items/refining`.

Both hold game facts only: item ids and numbers (tier, recipe amounts, times, stations) read from a licensed install of the game, build 1.6.0.1. No game file, text, art or asset is copied. Item names stay the repository's own.

## `tier` in the catalog

- A whole number from 0 to 6, taken from the game's item data.
- Optional. A row without `tier` has none; there is no default and it is never `null`.
- `0` is a real value ("tier 0"), not "no tier". Test for the key being present, not for a truthy value.
- It is a different value from the `tier` of an exchange listing, which is derived from the item id.

## `refining-recipes.json`

The file has exactly two keys:

| Key | Meaning |
| --- | --- |
| `source` | The game build the recipes were read from (`1.6.0.1`). |
| `recipes` | The recipes, unique by `row` and sorted by `row` in byte order. |

Each recipe has:

| Field | Meaning |
| --- | --- |
| `row` | The game's name for the recipe. |
| `stations` | The refinery station types that can run it. |
| `craftingTimeSec` | Crafting time in seconds; may be fractional. |
| `waterIn`, `waterOut` | Water used and returned by the recipe. A recipe whose `waterOut` is above 0 may have no item output (see below). |
| `ingredients` | List of `{ item, amount }`. |
| `outcome` | List of `{ item, amount }`. Empty only for a recipe that returns water and no item. |

`item` is an item id from the catalog; `amount` is a whole number of at least 1 for every entry present.

The Ice Refinery has three outputs: Deuterium, Processed Ice and Water. The water recipe has no item output: its `outcome` is an empty list and its `waterOut` is 25. An empty `outcome` is allowed only when `waterOut` is above 0; `ingredients` always has at least one entry. The export's empty slot placeholder is not shipped.

## Built against the catalog it ships with

The recipes are built against exactly the catalog that ships next to them. 61 of the game's 68 refinery recipes are included. The 7 left out each name an item id the catalog does not carry. A recipe that names an item id the catalog does not contain is left out, so the answer can be a partial set.

When the route loads the file it checks every ingredient and outcome id against the catalog. If any id is missing the whole file is refused: the route answers 500 with a fixed message and nothing from the file. The catalog list itself is not affected. To recover:

- restore the shipped pair (`admin-items.json` and `refining-recipes.json` from the same release), or
- delete `runtime/data/refining-recipes.json`; the route then answers 404.

Reverting only `admin-items.json` to an older release is safe only if that catalog still has every id the recipes use.

## Updates and local edits

Files in `runtime/data` are managed by the release. A local edit is replaced the next time the stack is updated; the replaced copy is kept only in the self-update backup. The refining file has to arrive through a release: an archive-based self-update does not preserve a hand-placed `runtime/data/refining-recipes.json` (it is put in the backup, deleted, and not restored), while a git-based update leaves an untracked copy alone until a release tracks the file. Install the catalog and the refining file from the same release. The two changes are meant to ship together; with the code and without the file the route answers 404, and with the file and without the code nothing reads the file (a Console that has no such route refuses the address).

## How the data is refreshed

The data is rebuilt by the project maintainers' data process, outside this repository, when a new game build is read. A refresh must keep `tier` on the catalog rows and must regenerate `refining-recipes.json` whenever a catalog id that a recipe uses is renamed or removed. The test `console/api/test/catalogTierRefiningData.test.js` guards the invariants (unique ids, `tier` a whole number 0 to 6, recipes only naming catalog ids, an empty outcome only when `waterOut` is above 0); its numbers are not pinned, because they change with each refresh.
