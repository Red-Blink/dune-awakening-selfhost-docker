# Customization unlocks

**Status:** Current | **Last Updated:** December 2026. The mapping file and the library path come from the game (version 1.6.0.0; the build id was not recorded, so this is not marked Observed) and are what a game update can change.

`GET /api/players/{playerId}/customizations` marks a cosmetic `Unlocked` when the character's customization library holds
every customization id the cosmetic unlocks. The library is the JSON list
`CustomizationLibraryActorComponent.m_UnlockedCustomizationSerializableList.m_UnlockedCustomizationIds` on the character's actor
(each entry `{ "m_CustomizationId": "..." }`). The route only reads it.

## What "Unlocked" means

It means **unlocked in this character's library**. It is not an account entitlement: a cosmetic that a save or an admin grant put in the
library shows as `Unlocked` whether or not the account owns the DLC. A character without the library component is answered with
`libraryAvailable: false`, and no row is `Unlocked` (a reader must not read that as "none unlocked"). `capabilities.customizationOwnership` is unchanged: it stays `false`, because the console does not check entitlement.
A cosmetic the mapping below does not list is never shown as `Unlocked`, so an out-of-date mapping errs towards `Available`.
A library that holds only some of the ids an item unlocks (a partial set) is `Available`, not `Unlocked`. Not checked: whether any item's id list is made only of ids every new character already holds (such an item would read `Unlocked` for everyone); the shipped test only proves that none reads `Unlocked` for an empty library.

A group grant (`groupId`) skips an `Unlocked` cosmetic (it answers `ok: true, status: "Unlocked", skipped: true` for it, as it already did for a `Pending`
one), so granting a whole group does not queue a second token for a cosmetic the character already has. A grant of one cosmetic by `itemId` still delivers an
`Unlocked` one, because the library can hold an id the account has no entitlement for; a `Pending` one is always skipped.

## The mapping, `runtime/data/customization-unlocks.json`

`{ "<cosmetic item id>": ["<customization id>", ...] }`: 422 items, 694 entries, 684 distinct customization ids, game version 1.6.0.0.
It holds Funcom's identifiers only (item ids and customization ids, as the game spells them): no names, text, images or code.
Item ids and customization ids are matched without regard to case. A malformed file, a file that is not an object, or an entry that is not a list is
logged once to the API's error output and ignored; one bad entry does not discard the rest. The file is re-read when it changes.

Provenance:

- Source: the game's own item table `DT_ItemTableCustomizations`, field `CustomizationItemStats.UnlockableCustomizations`, extracted for game version 1.6.0.0.
- The Steam build id and the extraction tool and date were not recorded when the file was made. The SHA-256 of the shipped file is
  `225d5d4b225d9af129761bd6a7b96db4f13bd5778bac7ae3160a759bb7674364`, so a later regeneration can be compared against it.
- Nothing in this repository reads the game's files itself. After a game update, regenerate the mapping from the new item table, replace the file and
  update the counts and version above.

Related: the route is listed in [API-REFERENCE.md](API-REFERENCE.md) (`GET /api/players/{playerId}/customizations`).
