# Skill and School Picture Attribution

The Console code is distributed under the repository's MIT license. The pictures in this
folder are Dune: Awakening game textures. They belong to their respective rights holders,
including Funcom, and this file does not relicense game artwork. See the repository
[NOTICE](../../../../../NOTICE) for the project disclaimer.

## What is here

- 92 skill icons (`<texture>.png`), one per game texture. Several skills share one icon (for
  example every "Ranged Damage" skill), so there are fewer files than skills.
- 5 school icons in `schools/` (`T_UI_SkilltreeNav<School>_D.png`): the game's menu icon for
  Trooper, Mentat, Planetologist, Bene Gesserit and Swordmaster.

The textures were read from the installed Dune: Awakening 1.6.0 client with PakRead and written
out as PNG unchanged, at their native size (80x80, one 128x128). Nothing was reframed, recoloured
or resampled. The game's icons are white glyphs on transparency; the Console draws them on a dark
chip.

The game has no picture for a skill tree, so none is shipped: tree headers stay text. The game's
five school portrait banners (T_UI_SkillTree_*_D, 340-700 x 880 pixels, 1.7 MB together) are not
shipped; the Console has no place that needs them.

## Provenance

`provenance.json` records, per texture, its path inside the game paks, size, pixel hash and file
hash. `console/api/test/skillPictures.test.js` fails when a file no longer matches its recorded
hashes or when a file is not listed. `console/web/src/features/players/skillPictures.json` maps
each skill id (and school) to its texture, and
`console/web/src/features/players/skillPictures.test.ts` ties that map to the Skills tab cards and
to `runtime/data/admin-skill-modules.json`, so a card with no picture needs an explicit entry with
a reason.

Pixel hash = sha256(width as 4 bytes big-endian, height as 4 bytes big-endian, raw 8-bit RGBA),
the same definition the item art manifest uses.
