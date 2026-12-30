# Players

**Status:** Current | **Last Updated:** December 2026

The **Players** page lists every character on the server. Selecting one replaces the list with a full-page view: a **Player Summary** header, and a side menu of thirteen tabs in five groups: Character; Progression (Crafting, Research, Skills, Specialization, Journey); Possessions (Building Sets, Customizations, Blueprints, Bases, Vehicles); Activity (Combat); and Admin. **Back to Players** returns to the same filter, search and page. This page is a reference for what each part shows, which actions it offers, whether an action needs the player online or offline, and the permission and route behind it. Request and response shapes are in [API-REFERENCE.md](API-REFERENCE.md#players); this page links there rather than repeating them.

Code: `console/web/src/features/players/` (`PlayersPanel.tsx` for the page, `CharacterAdminUI.tsx` for the per-character view and its tab list).

## Conventions used below

- **Online** — the button is disabled unless the player is online and has an action player id (FLS id). These actions run as a live game command through a Console task.
- **Offline** — the button is disabled while the player is online. These are database edits; the UI text asks for a relog where the change only loads on the next login.
- **Either** — the UI does not gate the button on online state.
- **Permission** — the IAM action for the route in `console/api/src/actions.js`. Most `GET` requests under `/api/players/` need `players:read`. Viewing and approving a Welcome Back recovery both require a browser session with `players:repair` and `players:give-item`. Mutations are split by consequence (`players:moderate`, `players:teleport`, `players:give-item`, `players:grant`, `players:reset`, `players:delete-item`, `players:edit-item`, `players:repair`, `players:recover`). See [console-iam.md](../console-iam.md).

## Players page

A tab bar at the top switches between four sub-views. The header shows how many players are online and how many the list shows. Leaving **Active Players** closes any open character view.

| View | Shows | Route | Permission |
|---|---|---|---|
| Active Players | The paginated players table (below) | `GET /api/players` | `players:read` |
| Deleted Characters | Characters no longer on the server that still hold bases or vehicles. See [deleted-characters.md](deleted-characters.md) | `GET /api/players/deleted-characters` | `players:read` |
| PvP | Server-wide combat leaderboard and recent kills. Hidden when every partition is confirmed PvE and no PvP history exists (rechecked every minute) | `GET /api/players/combat` | `players:read` |
| Dungeon Runs | Every recorded dungeon run on the server | `GET /api/dungeons/leaderboard`, `GET /api/dungeons/runs` | `players:read` |

### Active Players

- **Status**: All Players / Online / Offline / Banned, each with its count when the server reports one. Disabled with a note when the database version cannot filter by status.
- **Hide Inactive Players After**: Never / 1 Week / 2 Weeks / 3 Weeks / 1 Month / 2 Months. This is a saved server setting, not a per-browser view: changing it calls `POST /api/players/list-settings` and needs `players:configure-list`; without it the select is disabled. It is also disabled while the Banned filter is selected.
- **Search** (Character, FLS ID, Account ID, or Actor ID) runs shortly after you stop typing, or at once on Enter. The X button or Escape clears it.
- Columns: Character (with the FLS ID under the name), Status, Location (with the instance name when resolvable), Last Online (`Currently Active` for an online player), Total Playtime, DB Player ID. Sortable and resizable.
- Pagination: Rows 25 / 50 / 100 / 200 (default 50), First / Previous / Next / Last.
- The list refreshes every 10 seconds while it is on screen; **Refresh** reloads it immediately.
- Clicking a row opens the character view in place of the list. Its profile (`GET /api/players/{playerId}`) also refreshes every 10 seconds.

### Dungeon Runs

**Leaderboard** / **All Runs** toggle, with **All Dungeons** and **All Difficulties** filters, a character filter (Character Name or Actor ID, with Search / Clear) and Refresh. The leaderboard lists Dungeon, Difficulty, Best Time, Party and Runs per dungeon-and-difficulty pair; All Runs lists Dungeon, Difficulty, Duration and Party, newest first, paginated. A party member's name, when the character is known, opens that character's view in Active Players. See [Dungeons](API-REFERENCE.md#dungeons).

## Player Summary

Always shown above the tabs. Data comes from separate read routes, all `players:read` and all refreshed every 30 seconds: `currency`, `factions`, `progression`, `intel`, `solaris-coin`, `processed-ice`, `vitals`, `dungeons` (see [Player Profile & Data](API-REFERENCE.md#player-profile--data)). A block whose route reports the data unsupported is left out, except the Faction card: it always shows Alignment, and only its Faction Standings table drops out.

| Part | Shows |
|---|---|
| Header | Character name, status, map, guild. Buttons: **Identity**, **Teleport** (switches to the Admin tab and scrolls to the teleport controls; it runs nothing itself), **Kick Player** (Online, `POST …/kick`, `players:moderate`) |
| Identity dialog | Platform Identity (platform id, Funcom ID, FLS ID) and Database Identity (DB Player, Account, Player Controller, Player State) |
| Stats | Level and XP, Skill Points (unspent / total), Available Intel, Dungeon Runs count |
| Vitals | Health (`(Estimated Max)` when the maximum is not stored), Hydration, Spice Addiction, Sunstroke (only when the save holds a value; `(Active)` while sunstroke is on), Frostbite (only when the save holds a cold value: cold level of its maximum, `(Estimated Max)` when needed, and the stage name once the stage is above 0) |
| Currency | Solari Credit, Solari Coin, Processed Ice, then any other currency rows |
| Faction | Alignment, and Faction Standings per faction: Rep, Est. Rank, and Story Limit when rank is held back by story progression. A **Repair Faction** button appears on a faction whose reputation is out of sync or whose progression can be repaired (Offline; same action as Admin → Repair Faction) |
| Dungeon Runs | Dungeons, Highest Difficulty, Fastest Clear; Best Time by Difficulty chips per dungeon (fastest highlighted); Recent Runs (five, with Show All) |

Not shown in the UI, API only:

- **Frostbite stacks.** `GET /api/players/{playerId}/vitals` returns `frostbiteStacks` (the game's persisted stack count). The Vitals block does not display it; the Frostbite row is the cold bar and the stage derived from it.
- **Landsraad standing.** `GET /api/players/{playerId}/landsraad` returns the character's current-term contribution per house task, reached reward tiers, pending house rewards and the one-time house swatch. No Console view calls it. See [Player Landsraad standing](API-REFERENCE.md#player-landsraad-standing).

## Character tab

Four collapsible boxes; Quick Rewards is open by default.

### Quick Rewards

| Action | Gate | Route | Permission |
|---|---|---|---|
| Give Water (10 `WaterPack_Consumable`) | Online | `POST …/give-item-id` | `players:give-item` |
| Refill Container | Online | `POST …/refill-water` | `players:repair` |
| Give XP | Online | `POST …/add-xp` | `players:grant` |
| Adjust Currency | Offline only. Wait for the player to log out completely, then refresh the character. Enter a positive whole number to give credit or a negative number to subtract it. Review the character, currency and amount before confirming a deduction. The new balance applies on next login. | `POST …/add-currency` | `players:grant` |
| Give Ice | Online | `POST …/give-item-id` | `players:give-item` |
| Give Intel | Offline; never exceeds the game's spendable cap and does not purchase Research | `POST …/add-intel` | `players:grant` |
| Give Faction Reputation (only when the character has an assigned faction) | Offline | `POST …/add-faction-reputation` | `players:grant` |

**Wallet changes** require an offline character because the game can overwrite a live edit on map change or logout. The Console checks again when saving, including in the database row editor. If the player reconnects, wait for logout and retry the adjustment. Addon currency rewards stay pending and retry automatically.

**Give Ice** gives the `ProcessedIce` item to the player's inventory, the same as choosing Processed Ice under Give Items; its info tooltip explains that Ice is an item (stacks up to 5000), not a wallet currency. The amount field's range is 1 to 5000; the button only checks that the amount is at least 1, and the route itself accepts up to 1,000,000.

### Give Items

The Console uses the game item table for durability on new player and container grants. Items that wear start at 100. Resources such as Salvaged Metal and non-wearing tools keep an empty durability record. Unknown IDs and missing or invalid data use the previous name-based fallback. Existing saves do not need a migration.

Inventory edits use the same grade and durability rules. An old grade on a resource can stay or be cleared to 0. The editor cannot set a new grade on that resource or give it durability. Crafted equipment keeps its stored maximum, even above 100. Repair Gear skips items the table marks as having no durability.

After a successful **Give Item**, the selected item, quantity and grade stay ready for another grant to the same character. Choosing another item loads its defaults. Switching characters clears the selection and any queued items. A successful package grant clears the delivered queue.

Pick an item and enter a quantity. **Grade** stays at 0 for resources such as Salvaged Metal and Granite Stone. Equipment that takes augments, standalone augments and schematic ranks support grades. **Add Item** queues the item and clears the entry fields for the next one. Edit or remove queued rows before clicking **Give Package**. The form uses `POST …/give-items` with the `players:give-item` permission.

For example, you can give 1,000 Granite Stone, move it into storage in the game and click **Give Item** again. If the backpack has too little room, the Console leaves your selection in place. Make room or reduce the quantity and retry.

- The Console checks the entire request against the backpack's stored slot and volume limits before delivery. Each new stack needs a slot. Zero or negative limits are unlimited. An item with zero or unknown volume only counts toward the slot limit.
- A capacity refusal grants nothing. Database-only packages use a single transaction. For a live game command, the player can change the backpack after the check. Review the delivery result before retrying.
- Ordinary Grade 0 items can go to an offline player's backpack. Online players receive them through the live game. A Grade 0 physical schematic requires an online player.
- Ranked schematics, standalone augments and graded equipment use the database. An online player may need to log back in.
- Pre-augmented items require the player to be offline. See [PRE-AUGMENTED-GEAR.md](PRE-AUGMENTED-GEAR.md).

### Inventory

Groups: Backpack, Character, Loadout, Unique schematics, each with a count, plus a filter (name, item ID or template). Read with `GET …/inventory`. Per-row actions (see [Inventory Editing](API-REFERENCE.md#inventory-editing)):

| Action | Gate | Route | Permission |
|---|---|---|---|
| Edit item | Either | `PATCH …/inventory/{itemId}` | `players:edit-item` |
| Apply Augments (`+A`, only on items that take augments) | Offline | `POST …/augment-item` | `players:give-item` |
| Delete item | Either; an online player may keep seeing the item until a relog or map restart | `DELETE …/inventory/{itemId}` | `players:delete-item` |

### Character Action Log

The actions taken in this view, newest first, up to 25 rows. It is kept in the browser page only: **Clear**, **Back to Players**, or closing or reloading the page empties it, and it is not the server audit log.

## Combat tab

The character's PvP summary (Kills, PvP Deaths, K/D, plus Self-Deaths, Other Deaths, Unclassified Deaths) and recent kills, refreshed every 30 seconds. Uses `GET /api/players/combat?controllerId=…` (`players:read`). Shows "Combat history is not available for this character." when the character has no player controller id.

## Crafting tab

**Crafting Schematics**: the character's recipes by category (Essentials, Water Discipline, Combat, Construction, Exploration, Vehicles; no "all" entry), with a filter and Reload. Columns: recipe name with picture, recipe ID, source, grade. **Unlock** per row: Offline per the tab's note, takes effect on next login. `GET …/crafting-recipes`; `POST …/crafting-recipes/unlock` (`players:grant`). Row pictures: [game-pictures.md](game-pictures.md#player-research-crafting-and-skills-tabs).

## Research tab

**Research Schematics**: Offline per the tab's note; an unlock also adds the linked build recipe. Read with `GET …/research-items`; see [Research and the Water Discipline tab](API-REFERENCE.md#research-and-the-water-discipline-tab).

- Category rail: All Categories, Water Discipline, Combat, Construction, Exploration, Vehicles, Augmentations, Uniques. When the character has entries on the game's Water Discipline Research tab, an extra **Water Discipline Tab** button sits between Vehicles and Augmentations; the Water Discipline category button is then hidden while it is empty and not selected. A product-group select narrows a chosen category.
- Table view, per row: **Research**, **Repair Unlock** (an existing incomplete unlock), **Researched**, **Locked** (the game keeps the entry locked; hover text says so) or **Group Entry** (a group marker; unlock its individual Recipe or Building entries). `POST …/research-items/unlock` (`players:grant`).
- Water Discipline Tab view: one card per entry, grouped in the game's sections, with "Research Cards Detected" and "Purchased" counts. A plain card uses the single unlock. A group card calls `POST …/research-items/unlock-group` (`players:grant`) once: every piece that can be unlocked is written in one transaction, and a card with more than one piece asks for confirmation first ("Research the pieces of this card", listing pieces to write and pieces left out). The result under the card lists what changed, and when the game keeps pieces locked it names them: `Locked by the game:` followed by up to five names, then "and N more".

## Building Sets tab

Building-set patents with Preview, Building Set, Item ID, group, Requires (DLC or Account Entitlement) and status (Available, Pending Login, Delivered, Processing, Owned or Recorded for entitlement-controlled sets, Unknown); group select, Show Experimental and a filter. The grant delivers the patent token for the game to process and cannot grant or verify DLC or account entitlements; grants are disabled when the database cannot report building-set ownership. `GET …/building-unlocks`; `POST …/building-unlocks/grant` (`players:grant`).

## Customizations tab

Grant complete cosmetic sets (**Grant All Sets** or one set) or individual variants and swatches, by token delivery; Halloween 2026 cosmetics unlock directly and need the player fully offline. What Available / Pending / Delivered / Unlocked mean, and the skip rules: [customization-unlocks.md](customization-unlocks.md). `GET …/customizations`; `POST …/customizations/grant` (`players:grant`).

## Skills tab

| Section | Action | Gate | Route | Permission |
|---|---|---|---|---|
| Skill Point Controls | Set Skill Points | Online | `POST …/set-skill-points` | `players:grant` |
| Skill Browser | Rank bars per skill card, then **Save** / **Discard** | Online (unsaved changes are discarded if the player goes offline) | `POST …/set-skill-module`, one call per changed module | `players:grant` |
| Skill Browser | Restore Starter Skills (the school's starter key and ability at Rank 1) | Online | `POST …/set-skill-module` | `players:grant` |

The school rail lists Trooper, Mentat, Planetologist, Bene Gesserit and Swordmaster. Current ranks come from `GET …/specs` and reload when the window regains focus while nothing is unsaved. Skill pictures: [game-pictures.md](game-pictures.md#player-research-crafting-and-skills-tabs).

## Specialization tab

**Specialization Tracks**: one row per track with its icon, XP, Level and Keystone. All changes require the player to be offline and a relog to show in game. Read with `GET …/specs`.

The Keystone column shows `Granted`, an owned/total count such as `2/5` (hover text "2 of 5 keystones purchased") or `—`. Keystone names are not displayed: they are in the `keystones` list (`[{ name, owned }]`) of each track row in the `specs` response only.

| Action | Route | Permission |
|---|---|---|
| Add XP (per track) | `POST …/specializations/add-xp` | `players:grant` |
| Grant Max (per track) | `POST …/specializations/grant-max` | `players:grant` |
| Reset (per track) | `POST …/specializations/reset` | `players:reset` |
| Grant All Keystones | `POST …/specializations/keystones/grant-all` | `players:grant` |
| Reset All Keystones | `POST …/specializations/keystones/reset-all` | `players:reset` |

Track icons: [game-pictures.md](game-pictures.md#specialization-tracks-specializationsjson-imagesspecialization).

## Journey tab

Completing the final altar of the Fourth Trial of Aql also enables the character's Spice system. This includes completing the entire **Find the Fremen** journey. Earlier trials do not activate it, and resetting a journey leaves the character's Spice state alone.

If the fourth trial is already complete and the third ability slot is locked, check that the server has **Spice Addiction** enabled. With the player fully offline, open **Players → Admin → Repair → Third Ability Slot** and choose **Repair Slot**. This requires `players:repair`. The Console checks the final altar and the saved Spice status, creates a safety backup only if needed, then rechecks both before writing. It preserves Spice Vision, Journey progress and rewards. Have the player check the slot at the next login.

**Journey Browser**: Story, Contracts, Codex and Tutorial boxes. Changes require the player to be fully offline and take effect on the next login; Reset keeps rewards already granted and cannot recreate a consumed Contract item. Read with `GET …/journey`.

- **Category selector**: an icon rail with All Categories plus the game's Story, Contracts, Codex and Tutorial pictures. Nothing is selected by default, so all four boxes show; choosing one shows only that box and opens it.
- **Filter** (name, ID, status or dependency) keeps each matching entry with its parents and children. Curly apostrophes in game titles match a typed straight apostrophe.
- Columns: Name (expandable tree), Type, ID, Depends On, Status (`/ Pending Reward` when applicable), Tags, Result, Action.
- **Complete** updates progress and known unlocks. When a step grants recipes, Result shows how many were granted and how many the game kept locked. XP, Solaris and inventory items are excluded.
- **Contract Reset** clears completion flags and keeps learned skills, including those shared by multiple contracts. Result tells you when there was no progress to reset.
- **Contract titles**: contract rows show the game's own title from `contract_titles` in `runtime/data/journey-tags.json`, falling back to a name derived from the contract id.
- **Tags**: the number of journey tags the entry carries (`-` for Tutorial). A contract with no known tags is shown **Read-only** (hover: the game manages related rewards, schematics, and tags). Completing an entry sets the tags of it and everything under it from `journey_node_tags`, falling back to the tags on the game's journey card for a node that map has no entry for.

| Action | Gate | Route | Permission |
|---|---|---|---|
| Complete | Offline, enforced by the server for Story, Contract and Codex; Tutorial rows are not checked | `POST …/journey/complete` (Tutorial rows: `POST …/tutorials/complete`) | `players:grant` |
| Reset | Offline, enforced by the server for Story, Contract and Codex; Tutorial rows are not checked | `POST …/journey/reset` (Tutorial rows: `POST …/tutorials/reset`) | `players:reset` |

For Story and Contract entries the Complete confirmation states that XP, Solaris and inventory items are excluded.

**Unverified game build.** The journey catalog is verified against specific dedicated-server Steam builds (`VERIFIED_SERVER_BUILDS` in `console/api/src/duneDb/journeyProgress.js`). When the running build is not one of them, Complete and Reset on a non-Tutorial entry show a second confirmation, **Unverified Game Build**: "The journey catalog has not been verified for server build *N*. This build may have different progression rules. Continue with this edit?" Continuing sends the build back as `confirmedBuild`; the server refuses the edit if it does not match the build it detects. Tutorial edits are not affected.

## Blueprints tab

Export and import of the character's blueprints. See [blueprints.md](blueprints.md).

## Bases tab

The Bases panel scoped to this character, followed by the character's picked-up base backups. Permissions, inventory, deletion and backups are covered in [base-permissions.md](base-permissions.md), [base-child-permissions.md](base-child-permissions.md), [base-inventory.md](base-inventory.md), [base-deletion.md](base-deletion.md) and [base-backups.md](base-backups.md).

## Vehicles tab

Vehicles the character owns, by default, with a **Permission** select to widen the list; read with `GET /api/players/{playerId}/vehicles` (`players:read`). Selecting a row shows its fitted components. This tab has no delete; how the character's stored vehicles appear here is covered in [vehicle-deletion.md](vehicle-deletion.md). See [vehicle-permissions.md](vehicle-permissions.md), [vehicle-storage.md](vehicle-storage.md) and [vehicle-deletion.md](vehicle-deletion.md).

## Admin tab

**Player Admin Actions**.

### Faction Assignment

Changes the character's personal allegiance (reputation is in Quick Rewards). **Change Faction** confirms with the guild warning when the character is in a guild. Either; `POST …/faction` (`players:grant`). Disabled with a note when the schema does not support it.

### Repair

All Offline.

| Action | What it does | Route | Permission |
|---|---|---|---|
| Recover Deleted Character | Restores a selected deleted character's saved data under the current Funcom identity, with a safety backup and a Sietch restart | `GET …/character-recovery`, `POST …/character-recovery` | `players:read`, `players:recover` |
| Repair Faction | Restores earned story progression and synchronizes reputation; relog required | `POST …/repair-faction-reputation` | `players:repair` |
| Repair Landsraad Quests | Repairs recognized stuck Landsraad quest states; a safety backup is created only when a repair is needed | `POST …/repair-landsraad-quests` | `players:repair` |
| Repair Slot (Third Ability Slot) | Restores the Spice unlock for the third ability slot when the Fourth Trial is complete; needs Spice Addiction on the server | `POST …/repair-third-ability-slot` | `players:repair` |
| Repair Items | Checks only the selected offline character for unsupported grades and durability. Shows a preview and takes a backup before saving. | `GET / POST /api/players/{playerId}/repair-items` | `players:repair` |
| Repair Gear | Equipped and carried gear durability; relog required | `POST …/repair-gear` | `players:repair` |
| Repair Vehicle Durability | Repairs owned vehicle modules below the **Repair Below** percentage (1-100) and restarts only the affected running maps | `POST …/repair-vehicle-decay` | `players:repair` |

A **Welcome Back** row appears here only when the game reported a failed Welcome Back claim for the character. See [Welcome Back recovery](care-package.md#welcome-back-recovery).

In **Players**, select the affected character and open **Admin > Repair**. With the player fully offline, choose **Repair Items**. Review the character name, affected items and counts. One stack can need both corrections. Select **Back Up and Repair** to clear the unsupported fields. A clean inventory needs no backup. Canceling leaves everything unchanged.

The check covers equipped and carried items, including schematics. It preserves quantities, slots, supported grades, augments and normal gear wear. Base storage, vehicles and other players are outside this repair. If the player logs in, the selected items change or the backup fails, the Console stops the repair. Check again once the player is offline. Use **Repair Gear** for worn equipment.

### Danger Zone

| Action | Gate | Route | Permission |
|---|---|---|---|
| Repair Login Queue | Either; online status is not checked, but the repair refuses while the game client still holds the queue | `POST …/repair-login-queue` | `players:repair` |
| Kick Player | Online | `POST …/kick` | `players:moderate` |
| Ban Player / Unban Player | Either; the ban follows the Funcom/FLS account | `POST …/ban` / `DELETE …/ban` | `players:moderate` |
| Wipe Inventory | Online | `POST …/clean-inventory` | `players:reset` |
| Reset Progression | Online | `POST …/reset-progression` | `players:reset` |

### Movement / Vehicles

- **Teleport To**: Coordinates (map and partition, X/Y/Z, **Use Current Position**), Another Player, or Player Base (destinations from `GET …/teleport-destinations`). Player and base destinations need the player online. Offline coordinate teleport can move the player between Hagga Basin and Deep Desert partitions and applies on next login. `POST …/teleport` (`players:teleport`).
- **Spawn Vehicle**: vehicle and template selects, with an Advanced manual override. Online; `POST …/spawn-vehicle` (`players:give-item`). Templates follow the installed game build: a template with a `template_min_build` in `runtime/data/admin-vehicles.json` (the 1.6.0 `T6_Polar` templates, build 2194562) is neither listed nor spawnable on an older build.

### Admin Action Log

Kick, ban, unban, wipe, reset progression, teleport, spawn vehicle and load position actions from this view, newest first, up to 25 rows; browser page only, like the Character Action Log.

## Related

- [API-REFERENCE.md](API-REFERENCE.md#players) — every player route and its parameters.
- [console-iam.md](../console-iam.md) — how routes map to actions and tiers.
- [player-portal.md](player-portal.md) — the separate player snapshot upload to DuneDocker.app.
