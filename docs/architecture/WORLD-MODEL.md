# World Model: Maps, Dimensions and Partitions

**Status:** Observed — verified against game build 2196818-0-shipping (December 2026). Re-verify after a game update.

The game addresses world space in three levels — **map**, **dimension**,
**partition** — and every one of them is a column on a single table,
`dune.world_partition`. Understanding this model is what makes the rest of the
schema legible: it is why world state tables carry a `dimension_index`, why
`partition_id` appears throughout the event log, and why "the same map" can
hold two completely independent worlds.

Related: [`DATABASE.md` §6](DATABASE.md#6-partitioning) for how `partition_id` provisions the
`event_log_p*` tables, [`SERVICES.md`](SERVICES.md) for the game servers that
own partitions at runtime, and
[`live-map.md`](../console/live-map.md) for the Deep Desert sector grid.

---

## 1. The three levels

Everything below is one row in `dune.world_partition`:

```
partition_id          bigint   -- PK; drives event_log_p* and combat state
map                   text     -- the authored map identifier
dimension_index       integer  -- which parallel instance of that map (default 0)
partition_definition  jsonb    -- the spatial box for this partition
label                 text     -- friendly name, UNIQUE; set by a trigger
server_id             text     -- the game server currently holding it (nullable, FK farm_state)
blocked               boolean  -- excluded from selection
```

### Map

The authored map — a shipped piece of geometry. `Survival_1`, `DeepDesert_1`,
`Overmap`, the two standalone hubs (`SH_Arrakeen`, `SH_HarkoVillage`), Polar
Sink (`PolarCap_1`, added in game update 1.6.0), and about 30 on-demand
content maps (story missions, dungeons, sietch rooms, ecolabs, overland
islands, events). A map is a template, not a running world.

`dune.map_names` is a separate id→display-name lookup (`HaggaBasin`,
`Arrakeen`, `DeepDesert`, …) — note that the survival map's authored id is
`Survival_1` while its display name is `HaggaBasin`. The function
`dune.upgrade_map_name()` holds the authored-id→display-name mapping. It has
no entry for `PolarCap_1`, so that map's display name is its authored id.
`map_names` also lists names with no partition on the current build
(`Station15`, `FallenLight`, `ClosedOffTestingStationIsland`, `CombatGym_01`,
`Editor_Default`, `LostHarvest`).

### Which tables use which map name

The two spellings are not interchangeable in queries:

- **Authored id** (`Survival_1`, `DeepDesert_1`): `world_partition.map`,
  `farm_state.map`.
- **Display name** (`HaggaBasin`, `DeepDesert`, `PolarCap_1`): `actors`,
  `actor_spawners`, `resourcefield_state`, `game_events`,
  `player_respawn_locations`, `travel_return_info`.
- **`map_name_id`** (FK-style id into `map_names`): `markers`,
  `player_markers`, `player_map_dimensions` (a character's
  `last_played_dimension_index` per map).

`dune.actors` (characters, placeables, vehicles and other persisted actors)
also carries `partition_id` (FK to `world_partition`, `ON DELETE SET NULL`)
and `dimension_index`. Its `transform` is a `location` vector plus a
`rotation` quaternion, in Unreal world units (cm).

### Dimension

`dimension_index` is **a parallel, independent instance of the same map.**
Same geometry, entirely separate state — actors, resources, buildings, event
log. The persistent worlds make this concrete:

- `Survival_1` dimension **0 = Abbir** and dimension **1 = Alraab** (the
  native labels) — two survival worlds on the same Hagga Basin geometry.
- `DeepDesert_1` dimensions 0 and 1 — one PvP, one PvE; which is which is
  configurable.
- `PolarCap_1` (1.6.0) dimensions 0 and 1 — parallel Polar Sink worlds;
  Dune Docker runs as many as its configured world count.

The game's world template ships only dimension 0 of every map. Dune Docker
inserts the further dimensions of `Survival_1`, `DeepDesert_1` and
`PolarCap_1` up to each map's configured active count
(`runtime/generated/sietch-config.json`; `runtime/scripts/sietches.sh`,
`runtime/scripts/deepdesert.sh`), and blocks or deletes the ones beyond it.

This is the single most important consequence of the model for anyone writing
a query: **world state is keyed by `(map, dimension_index)`, not by map
alone.** A query that groups spice fields, resource fields, actors or event
rows by map without splitting on `dimension_index` silently merges Abbir with
Alraab, or PvP with PvE. Several state tables (`resourcefield_state` among
them) carry `dimension_index` for exactly this reason.

### Partition

A partition is one `(map, dimension, spatial box)` unit — the row itself.
`partition_definition` is a `box2d_array` giving `min_x/min_y/max_x/max_y`;
on the current build every live world is a single `1x1` box, so map + dimension
and partition are one-to-one today, but the model allows a map to be carved
into a spatial grid of partitions.

`partition_id` is the identity the rest of the schema hangs off: inserting a
`world_partition` row fires the trigger that provisions that partition's
`event_log_p*` table (see [`DATABASE.md` §6](DATABASE.md#6-partitioning)), and combat/world
state references it. **Never insert a `world_partition` row by hand** — it
provisions tables as a side effect.

`server_id` is the game server currently hosting the partition, or NULL when
nothing has loaded it. `label` is set on insert by
`partitions_inserted_trigger` (function `determine_partition_label_trigger`,
which calls `determine_partition_label`): `Abbir`/`Alraab`/… for
`Survival_1` by dimension, `Overland` for `Overmap` dimension 0, and
`<display name>_<dimension>` for a single `1x1` box otherwise (so
`PolarCap_1_0`, `DeepDesert_0`). Labels must be unique. Dune Docker
overwrites some of them: `Survival_1` rows take the configured Sietch
display names (`sietch-config.json`), and `DeepDesert_1` rows become `PvP`/`PvE`
(`PvP 2`/`PvE 2` for a third dimension) when dual Deep Desert is managed.

---

## 2. The catalog

The world template of the verified build
(`/srv/dune/server/scripts/setup/templates/world-template.yaml` in
`dune-orchestrator`) ships 38 partitions, ids 1–38, all dimension 0;
1.6.0 added `CB_Dungeon_TheFacility` (36) and `PolarCap_1` (38). A running
server's `world_partition` holds more rows than the template — the extra
dimensions above, and on-demand instance dimensions — and a server first
installed on an older build keeps its old ids, with later maps appended.
`runtime/scripts/extract-world-catalog.py` adds 1.6.0 maps from the
build's map upgrade declarations only when a base template leaves them out.
This list drifts with every game update and DLC, so treat it as a
snapshot, not a contract — regenerate the template view with
`runtime/scripts/extract-partition-catalog.sh` (writes
`runtime/generated/partition-catalog.json`), or read the live table:

```bash
docker exec dune-postgres psql -U dune -d dune -c \
  "select map, dimension_index, label, server_id from dune.world_partition order by map, dimension_index"
```

### Persistent worlds

Labels shown are the native trigger labels; Dune Docker may overwrite them
(see §1).

| Map | Dim | Native label | Notes |
|---|---|---|---|
| `Survival_1` | 0 | Abbir | Hagga Basin survival world |
| `Survival_1` | 1 | Alraab | second, independent survival world |
| `DeepDesert_1` | 0 | DeepDesert_0 | Deep Desert; Dune Docker labels it PvP or PvE |
| `DeepDesert_1` | 1 | DeepDesert_1 | second Deep Desert, the other ruleset |
| `Overmap` | 0 | Overland | the strategic overland layer |
| `SH_Arrakeen` | 0 | Arrakeen_0 | standalone hub |
| `SH_HarkoVillage` | 0 | HarkoVillage_0 | standalone hub |
| `PolarCap_1` | 0 | PolarCap_1_0 | Polar Sink (1.6.0) |
| `PolarCap_1` | 1 | PolarCap_1_1 | second Polar Sink world, started only when the configured world count allows |

Polar Sink is a shared world, even though the Director routes it through
`ClassicalInstancing`: Dune Docker fills one world up to the player cap before
starting the next, up to `max_dimensions` (`handle_polar_world_demand` in
`runtime/scripts/autoscaler.sh`, `runtime/scripts/lib/polar-worlds.sh`).

### On-demand content maps (no persistent server)

These start with a dimension-0 partition row and no `server_id` until a player
instance is loaded. For Director requests marked `ClassicalInstancing`, Dune
Docker creates additional partition dimensions on demand (up to
`DUNE_DYNAMIC_INSTANCE_MAX_DIMENSIONS`, default 5, or the map's
`max_dimensions`) so independent parties do not share or displace one
another. Every dimension is a single `1x1` box.

**Dungeons**

| Map | Label |
|---|---|
| `CB_Dungeon_Hephaestus` | WreckOfHephaestusDungeon_0 |
| `CB_Dungeon_OldCarthag` | OldCarthagDungeon_0 |
| `CB_Dungeon_TheFacility` | FacilityDungeon_0 (1.6.0) |
| `CB_Dungeon_ThePit` | PitDungeon_0 |
| `CB_Ecolab_Bronze_Green_024` | DarknessDungeon_0 |
| `CB_Ecolab_Bronze_Green_089` | RadiationDungeon_0 |
| `CB_Ecolab_Bronze_Green_136` | FireDungeon_0 |
| `CB_Ecolab_Bronze_Green_152` | ElectricityDungeon_0 |
| `CB_Ecolab_Bronze_Green_195` | PoisonDungeon_0 |
| `Story_HeighlinerDungeon` | HeighlinerDungeon_0 |

**Overland islands**

| Map | Label |
|---|---|
| `CB_Overland_M_01` | RadioactiveShipwreck_0 |
| `CB_Overland_S_04` | ErythriteCaveIsland_0 |
| `CB_Overland_S_06` | GroundVehicleTimeTrialIsland_0 |
| `CB_Overland_S_07` | TheRuinsOfTsimpo_0 |
| `CB_Overland_S_08` | WindPass_0 |

**Story maps**

| Map | Label |
|---|---|
| `CB_Story_BanditFortress01` | SandfliesFortress_0 |
| `CB_Story_DestroyedZanovar` | DestroyedZanovar_0 |
| `CB_Story_Ecolab_Carthag` | BeneathCarthag_0 |
| `CB_Story_Hephaestus` | WreckOfHephaestus_0 |
| `CB_Story_OrbitalMonitor` | OrbitalMonitor_0 |
| `CB_Story_WaterFatManor` | WaterFat_0 |
| `Story_ArtOfKanly` | ArtOfKanly_0 |
| `Story_Faction_Outpost_Atre` | Story_Faction_Outpost_Atre_0 |
| `Story_Faction_Outpost_Hark` | Story_Faction_Outpost_Hark_0 |
| `Story_ProcesVerbal` | ProcesVerbal_0 |
| `DLC_Story_LostHarvest_EcolabA` | LostHarvest_EcolabA_0 |
| `DLC_Story_LostHarvest_EcolabB` | LostHarvest_EcolabB_0 |
| `DLC_Story_LostHarvest_ForgottenLab` | LostHarvest_ForgottenLab_0 |

**Event maps**

| Map | Label |
|---|---|
| `CB_Halloween_Event_Shipwreck_01` | Halloween2026Shipwreck_0 |

**Sietch / story rooms**

| Map | Label |
|---|---|
| `CB_Arrakis_Generic_Sietch_Room` | SietchTalab_0 |
| `CB_Arrakis_Story_Glutton_DiningRoom` | GluttonRoom_0 |
| `CB_Arrakis_Story_Paranoid_PrayerRoom` | ParanoidRoom_0 |

---

## 3. Why it matters when querying

1. **Always split world state by `dimension_index`.** Grouping by `map` alone
   merges independent worlds (Abbir+Alraab, PvP+PvE). This is a correctness
   bug, not a cosmetic one.
2. **`partition_id`, not map name, is the join key** into the event log and
   combat state. When you must join on map, translate between the authored id
   and the display name (§1) — `actors.map = 'Survival_1'` matches nothing.
3. **Don't key on `label`.** Dune Docker rewrites labels for Sietches and
   Deep Desert roles.
4. **A content map with no `server_id` is normal**, not a fault — it simply
   has not been loaded into an instance.
5. **The catalog is `Observed` data.** The DLC and every game build move it;
   regenerate rather than trust the table above if the vintage has advanced.
