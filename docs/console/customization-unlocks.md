# Customization unlocks

**Last checked December 16, 2026.** All 422 records in the bundled mapping matched `DT_ItemTableCustomizations` on Steam client build `27266222`. Recheck the mapping and the character library path after each game update.

The December 2026 collection shows seven cosmetics for inspection only. Search by collection, platform, item ID or name. Grant All Sets excludes this collection. The Console reports Unknown when the character library or mapping is unavailable. Not Unlocked means the character lacks at least one entry for the cosmetic. Neither status establishes store availability or account ownership.

`GET /api/players/{playerId}/customizations` marks a cosmetic `Unlocked` when the character's customization library holds
every customization id the cosmetic unlocks. The library is the JSON list
`CustomizationLibraryActorComponent.m_UnlockedCustomizationSerializableList.m_UnlockedCustomizationIds` on the character's actor
(each entry `{ "m_CustomizationId": "..." }`). The route only reads it.

## What "Unlocked" means

It means **unlocked in this character's library**. It is not an account entitlement: a cosmetic that a save or an admin grant put in the
library shows as `Unlocked` whether or not the account owns the DLC. A character without the library component is answered with
`libraryAvailable: false`, and no row is `Unlocked` (a reader must not read that as "none unlocked"). So is a character whose library list has entries but none with a readable `m_CustomizationId` (a save format this code does not know): that is "cannot tell", not an empty library. An empty list is `libraryAvailable: true` with `libraryCount: 0`. `capabilities.customizationOwnership` is unchanged: it stays `false`, because the console does not check entitlement.
`libraryCount` is the number of distinct customization ids in the library, compared in lower case.
A cosmetic the mapping below does not list is never shown as `Unlocked`, so an out-of-date mapping errs towards `Available`.
A library that holds only some of the ids an item unlocks (a partial set) is `Available`, not `Unlocked`. Not checked: whether any item's id list is made only of ids every new character already holds (such an item would read `Unlocked` for everyone); the shipped test only proves that none reads `Unlocked` for an empty library.

Live observation: on four development characters, 12 Smuggler cosmetics read `Unlocked` for most of them. They are probably in the library from
character creation or from an account-level grant (the cause was not checked), so `Unlocked` does not mean "acquired separately".

## Grants and the skip rules

- A `Pending` cosmetic (a token already waits for the character's next login) is always skipped, in a group grant and in a grant by `itemId`
  (`ok: true, status: "Pending", skipped: true`), so a second token is never queued. This holds even when every id is also in the library: the list
  shows such a row as `Unlocked` (that wins over `Pending` for display), but the grant still sees the waiting token.
- A group grant (`groupId`) also skips an `Unlocked` cosmetic (`ok: true, status: "Unlocked", skipped: true`), so granting a whole group does not
  queue a token for a cosmetic the character already has.
- A grant of one cosmetic by `itemId` still delivers an `Unlocked` one that has no pending token, because the library can hold an id the account has
  no entitlement for. This is reachable through the API only: the Customizations tab disables the row button of an `Unlocked` cosmetic and offers no re-grant.

## The mapping, `runtime/data/customization-unlocks.json`

`{ "<cosmetic item id>": ["<customization id>", ...] }`: 422 items, 694 entries, 684 distinct customization ids, game version 1.6.0.0.
It holds Funcom's identifiers only (item ids and customization ids, as the game spells them): no names, text, images or code.
Item ids and customization ids are matched without regard to case. A missing file, a malformed file or a file that is not an object is
logged once as a warning (the kind of error only, never a piece of the file) and means nothing is shown as `Unlocked`; an entry that is not a list is ignored, and one bad entry does not discard the rest. The file is re-read when it changes. A malformed file is remembered until it changes; a read that fails for a moment (for example a busy or locked file) is not remembered, so the next request reads the file again.

Provenance:

- Source: the game's own item table `DT_ItemTableCustomizations`, field `CustomizationItemStats.UnlockableCustomizations`, extracted for game version 1.6.0.0.
- One id, `Watershippers Global`, contains a space. That is how the game spells it; it is not a typo in the file.
- The Steam build id and the extraction tool and date were not recorded when the file was made. The SHA-256 of the shipped file is
  `225d5d4b225d9af129761bd6a7b96db4f13bd5778bac7ae3160a759bb7674364`, so a later regeneration can be compared against it.
- Nothing in this repository reads the game's files itself. After a game update, regenerate the mapping (below), replace the file and
  update the counts and version above.

## Regenerating the mapping

1. Take the game's item table `DT_ItemTableCustomizations` from the installed game files. For each row, read the row name (the cosmetic item id) and
   the list `CustomizationItemStats.UnlockableCustomizations` (the customization ids that item unlocks).
2. Write one JSON object to `runtime/data/customization-unlocks.json`: each key is an item id, each value is the array of its customization ids, in the
   table's order, for example `{ "<item id>": ["<customization id>", "<customization id>"] }`. Keep only rows that unlock at least one id. The file is a single
   line without a trailing newline and holds identifiers only: no names, text, images or code.
3. Check the result before replacing the file:
   - Count the items, the entries (all ids, with repeats) and the distinct ids (compared in lower case), and compare them with the counts above
     (a game update normally changes them; an unexplained drop means the extraction is incomplete).
   - Compute the SHA-256 of the file and record it here.
   - Confirm that every item id and customization id uses only the characters `A-Z a-z 0-9 _ . -`, except the one id with a space noted above.
   - Run `node --test test/adminCatalog.test.js` in `console/api`: the shipped-file test checks the shape and that every listed cosmetic is in the mapping.
4. Record the extraction tool, the extraction date and the game's build id next to the counts. This was not done for the current version and must be done next time.

Related: the route is listed in [API-REFERENCE.md](API-REFERENCE.md) (`GET /api/players/{playerId}/customizations`).
