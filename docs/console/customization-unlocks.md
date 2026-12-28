# Customization unlocks

**Status:** Current | **Last Updated:** December 2026

**Last checked December 16, 2026.** All 425 records in the bundled mapping matched `DT_ItemTableCustomizations` on Steam client build `27415414`. Recheck the mapping and the character library path after each game update.

Open **Players**, select the character, then choose **Customizations** under **Possessions**.
Select the **December 2026** card or choose it from **All Sets**. Search by item ID, collection or name.
Both Dervish Karpov entries share a name but have distinct unlocks. Confirm the item ID before granting one.

On world build 2205802 and later, with all 38 December mappings installed, **Grant** delivers one token
and **Grant Set** covers all 38 December entries. **Grant All Sets** covers all 108 cosmetics across
seven sets, even when a filter is active. Of those, 104 use tokens and four Halloween cosmetics unlock
directly while the character is offline. An older or unidentified build, or an incomplete December
mapping, keeps the December collection view-only and out of grant requests. The other 70 remain available.

Check the confirmation counts and free backpack space before granting a set. Each token is delivered
separately. If some deliveries fail, check the results and use **Reload** before retrying.
While a live delivery awaits processing, reload to refresh the character's status before granting that set again.
Delivery cannot grant or verify DLC, platform or store entitlements.

Under **Building Sets**, **Show Experimental** includes two unfinished patents on server build
2205802 and later. Movie Props and Painting Pack 1 retain their placeholder names and are view only.
They have item records but no verified building-set unlocks.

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

The 1.6.05.0 mapping contains 425 items, 697 entries and 687 distinct customization IDs. Each item ID maps to an array of customization IDs.
It holds Funcom's identifiers only (item ids and customization ids, as the game spells them): no names, text, images or code.
Item ids and customization ids are matched without regard to case. A missing file, a malformed file or a file that is not an object is
logged once as a warning (the kind of error only, never a piece of the file) and means nothing is shown as `Unlocked`; an entry that is not a list is ignored, and one bad entry does not discard the rest. The file is re-read when it changes. A malformed file is remembered until it changes; a read that fails for a moment (for example a busy or locked file) is not remembered, so the next request reads the file again.

Provenance:

- Compared all 425 mappings with the server's `DT_ItemTableCustomizations` on world build 2205802.
  The 38 December tokens cover 81 distinct customization IDs. Of these tokens, 22 also appear in
  the general inventory catalog. The other 16 are listed only in Customizations.
- CatalogOffline (CUE4Parse) read `DT_ItemTableCustomizations` from Steam client build 27415414 on December 16, 2026. The mapping uses the `CustomizationItemStats.UnlockableCustomizations` field. All 422 previous records were unchanged.
- One id, `Watershippers Global`, contains a space. That is how the game spells it; it is not a typo in the file.
- The SHA-256 of the shipped file is `546ee62f8c5c14e11a4c38b512c9f6a4f1cf664e0ef3b6197e824706dd3de7dc`.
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
4. Record the extraction tool, the extraction date and the game's build ID next to the counts.

Related: the route is listed in [API-REFERENCE.md](API-REFERENCE.md) (`GET /api/players/{playerId}/customizations`).
