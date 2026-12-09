# Game pictures in the Console views

**Status:** Current | **Last Updated:** December 2026

Some Console lists show a small game texture next to each row's name: the Vehicles page,
the Bases inventory (container list), the Landsraad page and the player Specialization tab.
The player Research, Crafting and Skills tabs have pictures of their own, described at the
end of this page ("Player Research, Crafting and Skills tabs"); they use their own
components and fall back differently.
The picture is decorative (the name is always printed beside it). A row without a texture,
or a file that fails to load, shows the shared grey placeholder
(`/images/items/image-unavailable.png`), the same one the item thumbnails use.

Code: `console/web/src/components/common/GamePicture.tsx` (the `<img>`, 40 px, lazy) and
`console/web/src/lib/gamePictures/` (one JSON per view plus lookups in `index.ts`).
Each JSON maps the key the API sends for a row to `{ texture, file, source }`: the game
texture name, the picture file under `/images`, and the game asset the choice came from.
The JSON files and the pictures are generated; do not edit them by hand. A vitest data test
checks that every mapped file ships.

## Vehicles (`vehicles.json`, `images/vehicles/`)

Key: the vehicle `type` the API sends (`VEHICLE_TYPE_MAP` in `console/api/src/duneDb.js`,
else the actor class name without its path). Picture: the rendered (`R`) icon of the vehicle's
assembly group in the research tree (`DA_GRP_*`, `T_UI_IconVehCH*R_D` and
`T_UI_IconVehOETreadwheelR_D`), the same "rendered override" the item pictures use, scaled to
128 px. The two cargo-container vehicles reuse the existing item pictures
(`items/ContainerVehicle.png`, `items/WaterContainerVehicle.png`). The ten vehicles of
`runtime/data/admin-vehicles.json` are all covered.

## Base containers (`placeables.json`, `images/placeables/`)

Key: the lowercase `dune.placeables.building_type` of a container in the Bases inventory
(the keys of `BASE_INVENTORY_TYPES` in `console/api/src/duneDb.js`), sent by the API as
`container.buildingType`. Picture: the rendered override of the building's research node
(`BLD_*_Patent`, `source` in the JSON), scaled to 128 px. Both spellings of a 1.6.0 building
(`c4icerefinery_placeable` and `icerefinery_placeable`) share one picture. 44 of the 45 listed
building types have a picture (34 distinct textures); `developer_storagecontainer_placeable`,
a developer-only container, has no game texture and shows the placeholder. An API test checks
that every allowlisted building type is mapped and every mapping is for an allowlisted type.

## Landsraad houses and decrees (`houses.json`, `decrees.json`, `images/landsraad/`)

Houses: key is the saved `landsraad_tasks.house_name` (`DA_HouseAlexin`, ...). Picture: the
`m_HouseIcon` of the house's `LandsraadHouseDataAsset` (25 houses, 64 px white symbols, shown on
a dark chip so they stay visible on every theme). The game's own spelling is kept: the
`DA_HouseMikkarol` asset points at the `...HouseMikarrol_D` texture. Shown beside the house in the
current-term table and the reward-milestone table.

Decrees: key is the saved `landsraad_decrees.decree_name` (`ExperienceRateIncrease`, ...).
Picture: the `Icon` column of the game table `DT_LandsraadDecrees` (15 rows, scaled to fit
140 x 100 px, shown as a 56 x 40 px tile), beside the Active and Elected Decree values. The plain
`SpecialVendorActive` id the editor adds has no row in the game table and no picture. A house
or decree id the files do not know shows the placeholder; "None" shows no picture.

## Specialization tracks (`specializations.json`, `images/specialization/`)

Key: the track type (`dune.specializationtracktype`: Combat, Crafting, Exploration, Gathering,
Sabotage). Picture: `m_Icon` of the track's `DA_<Track>TrackUIData` data asset
(`T_UI_IconSpecialization_Path_<Track>_D`, 80 px white symbols on a dark chip), shown at 32 px
beside the track name in the player Specialization tab, replacing the single trophy glyph all
tracks shared. A track type the game files do not list keeps the trophy glyph.

## Player Research, Crafting and Skills tabs

Code: `console/web/src/features/players/` (`RowNameWithPicture.tsx`, `researchRowPictures.*`,
`researchTabPictures.*`, `ResearchTabCardsView.tsx`, `SkillPicture.tsx`, `skillPictures.*`).
All of these are decorative (`alt=""`, the name is printed beside them) and lazy-loaded.

- **Research table and Crafting list rows** (`RowNameWithPicture`, 40 px): the picture of the
  item the row is for, from the item pictures the Console already ships (`/images/items`).
  Research rows map the research key (`RCP_*`, `BLD_*_Patent`, `DA_GRP_*`) to an item id through
  `researchRowPictures.json` (1,114 keys; 70 more are listed under `noPicture` with the reason);
  a Water Discipline entry uses its card picture (below). Crafting rows use the `itemId` the API
  sends with each row (`craftingRecipeCatalogRows` in `console/api/src/duneDb/presentation.js`:
  the schematic or building patent item). A row without a picture, or whose file fails to load,
  shows the grey placeholder at reduced opacity.
- **Research Water Discipline tab cards** (`ResearchTabCardsView`, 44 px): `researchTabPictures.json`
  maps each of the tab's 64 entries to the item picture where the entry is an item (50), else to
  the game's picture for the entry under `/images/research` (14). A group takes its first
  member's item picture where there is one. A card without a picture keeps an empty box, not the
  placeholder. The rail tile for the game's tab uses its own icon files
  (`/assets/dune/water_discipline_tab_icon*.png`); the Console's Water Discipline category keeps
  `water_discipline_icon*.png`.
- **Skills tab** (`SkillPicture`): one icon per skill card (40 px) and per school heading (32 px),
  white game glyphs on a dark chip, in `/images/skills` and `/images/skills/schools`.
  `skillPictures.json` maps all 108 skills (by skill id, else by school and name) and the five
  schools to a game texture (92 distinct skill textures). The game has no picture for a skill
  tree, so tree headers stay text. A missing picture, or a file that fails to load, renders
  nothing. `images/skills/provenance.json` records each texture's pak path and hashes, and
  `console/api/test/skillPictures.test.js` fails when a file no longer matches them;
  `images/skills/ATTRIBUTION.md` records the source.

`researchRowPictures.json` is generated by `console/web/scripts/build-research-row-pictures.mjs`
from a list of the game's tech-tree nodes (not in this repository); regenerate it after a game
update. The skill pictures were exported from the 1.6.0 client; the 14 Water Discipline
pictures under `/images/research` were copied from the game files (the build was not recorded).

## Regenerating

The textures are exported from the game's own paks (any tool that writes the named
`T_UI_*` textures as PNG), and the mapping tables come from the game's data assets
(`DA_House*`, `DT_LandsraadDecrees`, `DA_*TrackUIData`, the research-tree building nodes).
After a game update, re-export the names listed in the JSON files and check that every
`source` still exists; the data test then confirms the files.
