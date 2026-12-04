# Customization unlocks

`GET /api/players/{playerId}/customizations` marks a cosmetic `Unlocked` when the character's customization library holds
every customization id the cosmetic unlocks. The library is the JSON list
`CustomizationLibraryActorComponent.m_UnlockedCustomizationSerializableList.m_UnlockedCustomizationIds` on the character's actor
(each entry `{ "m_CustomizationId": "..." }`). The route only reads it.

## What "Unlocked" means

It means **unlocked in this character's library**. It is not an account entitlement: a cosmetic that a save or an admin grant put in the
library shows as `Unlocked` whether or not the account owns the DLC. A character without the library component is answered with
`capabilities.customizationOwnership: false` and `libraryAvailable: false`, and no row is `Unlocked` (a reader must not read that as "none unlocked").
A cosmetic the mapping below does not list is never shown as `Unlocked`, so an out-of-date mapping errs towards `Available`.

## The mapping, `runtime/data/customization-unlocks.json`

`{ "<cosmetic item id>": ["<customization id>", ...] }`: 422 items, 694 entries, 684 distinct customization ids, game 1.6.0.0.
It holds identifiers only: no names, text, images or code.

- Source: the game's own item table `DT_ItemTableCustomizations`, field `CustomizationItemStats.UnlockableCustomizations`, extracted for game 1.6.0.0.
- Nothing in this repository reads the game's files itself. After a game update, regenerate the mapping from the new item table and replace the file.
