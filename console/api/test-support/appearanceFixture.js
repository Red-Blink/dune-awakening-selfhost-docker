// Shared schema + seed for the appearance-leaf tests (appearance.integration.test.js
// at the data layer, appearanceRoutes.integration.test.js over real HTTP).
//
// Provenance, stated honestly: column names, types and the JSON shapes come from
// the game's own tables as the Console already reads them (vehicleStorageFixture.js,
// baseContainerFixture.js, playerBasesAccess.integration.test.js) and from the
// design census and live before/after notes (pawn keys under
// BP_DunePlayerCharacter_C, FCustomizationStats as [[], {SwatchId, VariantId}],
// the vehicle component object keyed by the class name, placeable
// m_CurrentSwatchCustomization). No database dump was available to copy rows
// verbatim, so every name and value below is invented to fit those shapes; the
// live change tests of the release gate are what prove the real values.
//
// Everything is named so a test can say which case it exercises.

// ---- ids ---------------------------------------------------------------
export const PLAYER_A = { pawn: 9101, controller: 9111, account: 7001, state: 1 };
export const PLAYER_B = { pawn: 9102, controller: 9112, account: 7002, state: 2 };
// A pawn actor with no player_state row (a deleted or never-finalized character).
export const ORPHAN_PAWN = 9103;

export const BUGGY = 9201;          // look MTX_Buggy_Nomad, three dyed parts
export const SANDBIKE = 9202;       // look "None", no modules
export const ORNI = 9203;           // class key does not match the component key
export const STORED_RECOVERED = 9204; // in recovered_vehicles (look differs from the world copy)
export const STORED_BACKUP = 9205;  // in backup_vehicles only
export const STORED_BOTH = 9206;    // in both: recovered wins
export const STORED_NULL_LOOK = 9207; // stored row with a null look, world copy has one
export const ODD_LOOK = 9208;       // world look that is not a safe name
export const NOT_A_STRING_LOOK = 9209;
export const BARE_VEHICLE = 9210;   // properties {} -> look null, capability still true

export const BASE_1 = 9301;         // the dyed base
export const BASE_2 = 9302;         // another base: its dyed piece must never show in base 1
export const BASE_EMPTY = 9303;     // chain resolves, no pieces
export const BASE_BROKEN = 9304;    // a building with no instances: broken link
export const BASE_STORED = 9305;    // picked up into a backup
export const BASE_BIG = 9306;       // generated pieces for the cap tests

export const PLACEABLE_OF_BASE_2 = 9402;

const CHARACTER_CLASS = "/Game/Characters/BP_DunePlayerCharacter.BP_DunePlayerCharacter_C";

// ---- schema -------------------------------------------------------------
export const SCHEMA = `
  create schema dune;
  create table dune.actors (
    id bigint primary key, class text, properties jsonb, owner_account_id bigint, map text, partition_id bigint
  );
  create table dune.player_state (
    id bigint primary key, account_id bigint, player_controller_id bigint, player_pawn_id bigint,
    character_name text, online_status text default 'Offline'
  );
  create table dune.inventories (
    id bigint primary key,
    actor_id bigint references dune.actors(id) on delete cascade,
    inventory_type integer
  );
  create table dune.items (
    id bigint primary key,
    inventory_id bigint references dune.inventories(id) on delete cascade,
    stack_size bigint not null default 1,
    position_index bigint not null default 0,
    template_id text not null,
    stats jsonb not null
  );
  create table dune.vehicles (id bigint primary key references dune.actors(id) on delete cascade);
  create table dune.vehicle_modules (
    id bigint primary key,
    vehicle_id bigint not null references dune.vehicles(id) on delete cascade,
    template_id text not null,
    stats jsonb
  );
  create table dune.recovered_vehicles (
    vehicle_id bigint not null references dune.vehicles(id) on delete cascade,
    time_stored timestamptz,
    customization_id text
  );
  create table dune.backup_vehicles (
    vehicle_id bigint not null references dune.vehicles(id) on delete cascade,
    customization_id text
  );
  create table dune.buildings (id bigint primary key);
  create table dune.building_instances (
    building_id bigint not null, instance_id integer not null, building_type text, owner_entity_id bigint
  );
  create table dune.actor_fgl_entities (entity_id bigint not null, actor_id bigint not null);
  create table dune.placeables (
    id bigint primary key references dune.actors(id) on delete cascade,
    owner_entity_id bigint, building_type text, is_hologram boolean not null default false
  );
  create table dune.permission_actor (actor_id bigint primary key, actor_name text);
  create table dune.base_backup_linked_actors (actor_id bigint not null);
`;

// ---- seed ---------------------------------------------------------------
function actor(id, klass, properties, ownerAccount = "null") {
  const props = properties === null ? "null" : `'${JSON.stringify(properties)}'::jsonb`;
  return `(${id}, ${klass === null ? "null" : `'${klass}'`}, ${props}, ${ownerAccount}, 'HaggaBasin', 1)`;
}

const pawnProps = (helmet, eyes) => ({
  BP_DunePlayerCharacter_C: {
    m_bShowHelmet: helmet, m_bEyesOfIbadVisible: eyes, m_EyesOfIbadValue: 1, m_bIsDriving: false
  }
});

const customization = (variant, swatch) => ({
  FCustomizationStats: [[], { ...(variant === undefined ? {} : { VariantId: variant }), ...(swatch === undefined ? {} : { SwatchId: swatch }) }]
});

const vehicleClass = (name) => `/Game/Vehicles/${name}.${name}_C`;
const vehicleProps = (name, look) => ({ [`${name}_C`]: { m_CustomizationId: look, m_bIsDriving: false } });
const placeableProps = (klass, swatch) => ({ [klass]: { m_CurrentSwatchCustomization: swatch, m_SandBuildUpColor: 0.25 } });

// One base = one building, one claim actor (the totem), its entity, and the
// building instance that links the building to that entity. Pieces hang off the
// claim actor's entity through placeables.owner_entity_id.
function baseRows(baseId) {
  const claimActor = baseId + 1000;
  const entity = baseId + 2000;
  return {
    claimActor,
    entity,
    sql: `
      insert into dune.buildings (id) values (${baseId});
      insert into dune.actors (id, class, properties, owner_account_id, map, partition_id) values
        ${actor(claimActor, "/Game/Placeables/Totem_Placeable.Totem_Placeable_C", {}, "null")};
      insert into dune.actor_fgl_entities (entity_id, actor_id) values (${entity}, ${claimActor});
      insert into dune.building_instances (building_id, instance_id, building_type, owner_entity_id)
        values (${baseId}, 1, 'Totem_Placeable', ${entity});`
  };
}

function piece(id, entity, type, klass, properties, hologram = false) {
  return `
    insert into dune.actors (id, class, properties, owner_account_id, map, partition_id) values
      ${actor(id, `/Game/Placeables/${klass}.${klass}`, properties)};
    insert into dune.placeables (id, owner_entity_id, building_type, is_hologram)
      values (${id}, ${entity}, '${type}', ${hologram});`;
}

const base1 = baseRows(BASE_1);
const base2 = baseRows(BASE_2);
const baseEmpty = baseRows(BASE_EMPTY);
const baseStored = baseRows(BASE_STORED);
const baseBig = baseRows(BASE_BIG);

export const SEED = `
  -- players -------------------------------------------------------------
  insert into dune.actors (id, class, properties, owner_account_id, map, partition_id) values
    ${actor(PLAYER_A.pawn, CHARACTER_CLASS, pawnProps(true, false), PLAYER_A.account)},
    ${actor(PLAYER_B.pawn, CHARACTER_CLASS, pawnProps(false, true), PLAYER_B.account)},
    ${actor(ORPHAN_PAWN, CHARACTER_CLASS, pawnProps(true, true), 7003)};
  insert into dune.player_state (id, account_id, player_controller_id, player_pawn_id, character_name) values
    (${PLAYER_A.state}, ${PLAYER_A.account}, ${PLAYER_A.controller}, ${PLAYER_A.pawn}, 'Duncan'),
    (${PLAYER_B.state}, ${PLAYER_B.account}, ${PLAYER_B.controller}, ${PLAYER_B.pawn}, 'Gurney');

  -- player A: worn (type 1) and loadout (15) pieces, plus an emote container (14) -------
  insert into dune.inventories (id, actor_id, inventory_type) values
    (9501, ${PLAYER_A.pawn}, 1), (9502, ${PLAYER_A.pawn}, 15), (9503, ${PLAYER_A.pawn}, 14), (9504, ${PLAYER_A.pawn}, 0),
    (9511, ${PLAYER_B.pawn}, 1);
  insert into dune.items (id, inventory_id, position_index, template_id, stats) values
    -- variant and dye both applied
    (9601, 9501, 0, 'Stillsuit_Chest_T2', '${JSON.stringify(customization("MTX_Atre_CaladanTrenchcoat_Top", "StillSCharDyepackWydras"))}'),
    -- variant only (swatch {} = none), and the {} group value
    (9602, 9501, 1, 'Stillsuit_Boots_T2', '${JSON.stringify(customization("MTX_Atre_CaladanTrenchcoat_Boots", {}))}'),
    -- dye only, "None" variant in another casing
    (9603, 9501, 2, 'Stillsuit_Gloves_T2', '${JSON.stringify(customization("none", "StillSCharDyepackWydras"))}'),
    -- group is [[], {}]: nothing applied
    (9604, 9501, 3, 'Stillsuit_Helmet_T2', '${JSON.stringify(customization(undefined, undefined))}'),
    -- group shorter than 2 elements
    (9605, 9501, 4, 'Stillsuit_Pants_T2', '{"FCustomizationStats":[[]]}'),
    -- group absent entirely
    (9606, 9501, 5, 'Stillsuit_Cloak_T2', '{"FItemStackAndDurabilityStats":[[],{"CurrentDurability":"10"}]}'),
    -- empty string and a non-string value are not names
    (9607, 9501, 6, 'Stillsuit_Belt_T2', '${JSON.stringify(customization("", 42))}'),
    -- group is not an array
    (9608, 9501, 7, 'Stillsuit_Ring_T2', '{"FCustomizationStats":{"VariantId":"Spoof"}}'),
    -- a value that is not a safe name is not served
    (9609, 9501, 8, 'Stillsuit_Mask_T2', '${JSON.stringify(customization("has spaces and /slashes", "9999999999999999"))}'),
    -- loadout (type 15)
    (9610, 9502, 0, 'Sword_T3', '${JSON.stringify(customization("MTX_Sword_Skin", "BladeDyeBlue"))}'),
    -- emote container (14) and a non-worn inventory (0): never listed
    (9611, 9503, 0, 'Emote_Wave', '${JSON.stringify(customization("MTX_ShouldNotShow", "ShouldNotShow"))}'),
    (9612, 9504, 0, 'Spice_Item', '${JSON.stringify(customization("MTX_ShouldNotShow", "ShouldNotShow"))}'),
    -- player B's piece: must never appear in player A's answer
    (9620, 9511, 0, 'Atre_Cape_T4', '${JSON.stringify(customization("MTX_OtherPlayer_Variant", "OtherPlayerDye"))}');

  -- vehicles ------------------------------------------------------------
  insert into dune.actors (id, class, properties, owner_account_id, map, partition_id) values
    ${actor(BUGGY, vehicleClass("BP_Buggy_CHOAM"), vehicleProps("BP_Buggy_CHOAM", "MTX_Buggy_Nomad"))},
    ${actor(SANDBIKE, vehicleClass("BP_Sandbike_CHOAM"), vehicleProps("BP_Sandbike_CHOAM", "None"))},
    -- the class name and the component key differ: the fallback must still find it
    ${actor(ORNI, vehicleClass("BP_LightOrnithopter_Choam"), { SomeOtherComponent_C: { m_CustomizationId: "MTX_WaterS_Light_Orni" } })},
    ${actor(STORED_RECOVERED, vehicleClass("BP_Buggy_CHOAM"), vehicleProps("BP_Buggy_CHOAM", "WorldLook_A"))},
    ${actor(STORED_BACKUP, vehicleClass("BP_Buggy_CHOAM"), vehicleProps("BP_Buggy_CHOAM", "WorldLook_B"))},
    ${actor(STORED_BOTH, vehicleClass("BP_Buggy_CHOAM"), vehicleProps("BP_Buggy_CHOAM", "WorldLook_C"))},
    ${actor(STORED_NULL_LOOK, vehicleClass("BP_Buggy_CHOAM"), vehicleProps("BP_Buggy_CHOAM", "WorldLook_D"))},
    ${actor(ODD_LOOK, vehicleClass("BP_Buggy_CHOAM"), vehicleProps("BP_Buggy_CHOAM", "a look/with slash"))},
    ${actor(NOT_A_STRING_LOOK, vehicleClass("BP_Buggy_CHOAM"), { BP_Buggy_CHOAM_C: { m_CustomizationId: { nested: "x" } } })},
    ${actor(BARE_VEHICLE, vehicleClass("BP_Buggy_CHOAM"), {})};
  insert into dune.vehicles (id) values
    (${BUGGY}), (${SANDBIKE}), (${ORNI}), (${STORED_RECOVERED}), (${STORED_BACKUP}), (${STORED_BOTH}),
    (${STORED_NULL_LOOK}), (${ODD_LOOK}), (${NOT_A_STRING_LOOK}), (${BARE_VEHICLE});
  insert into dune.vehicle_modules (id, vehicle_id, template_id, stats) values
    -- three parts dyed with two different dyes, one with {} (no dye), one with a short group
    (9701, ${BUGGY}, 'BuggyEngine_4',  '${JSON.stringify(customization(undefined, "VehicleDyeSand"))}'),
    (9702, ${BUGGY}, 'BuggyChassis_4', '${JSON.stringify(customization(undefined, "VehicleDyeSand"))}'),
    (9703, ${BUGGY}, 'BuggyTread_4',   '${JSON.stringify(customization(undefined, "VehicleDyeRed"))}'),
    (9704, ${BUGGY}, 'BuggySeat_4',    '${JSON.stringify(customization(undefined, {}))}'),
    (9705, ${BUGGY}, 'BuggyHold_4',    '{"FCustomizationStats":[[]]}'),
    (9706, ${BUGGY}, 'BuggyLamp_4',    '{"FVehicleModuleDurabilityStats":[[],{}]}'),
    (9707, ${BUGGY}, 'BuggyRack_4',    '${JSON.stringify(customization(undefined, "None"))}'),
    (9708, ${BUGGY}, 'BuggyWing_4',    null),
    -- another vehicle's dyed part: must not appear in the buggy's count
    (9709, ${SANDBIKE}, 'SandbikeEngine_2', '${JSON.stringify(customization(undefined, "VehicleDyeRed"))}');
  insert into dune.recovered_vehicles (vehicle_id, time_stored, customization_id) values
    (${STORED_RECOVERED}, '2026-12-01 10:00:00+00', 'MTX_Stored_Recovered'),
    (${STORED_BOTH}, '2026-12-01 10:00:00+00', 'MTX_Stored_Both_Old'),
    (${STORED_BOTH}, '2026-12-02 10:00:00+00', 'MTX_Stored_Both_New'),
    (${STORED_NULL_LOOK}, '2026-12-01 10:00:00+00', null);
  insert into dune.backup_vehicles (vehicle_id, customization_id) values
    (${STORED_BACKUP}, 'MTX_Stored_Backup'),
    (${STORED_BOTH}, 'MTX_Backup_Loses');

  -- bases ---------------------------------------------------------------
  ${base1.sql}
  ${base2.sql}
  ${baseEmpty.sql}
  ${baseStored.sql}
  ${baseBig.sql}
  -- a building whose entity link is gone: the chain resolves to nothing
  insert into dune.buildings (id) values (${BASE_BROKEN});

  ${piece(9401, base1.entity, "Fabricator_Placeable", "BP_Fabricator_C", placeableProps("BP_Fabricator_C", "PlaceableDyePackHarkonnen"))}
  ${piece(9411, base1.entity, "Fabricator_Placeable", "BP_Fabricator_C", placeableProps("BP_Fabricator_C", "PlaceableDyePackHarkonnen"))}
  ${piece(9412, base1.entity, "Fabricator_Placeable", "BP_Fabricator_C", placeableProps("BP_Fabricator_C", "PlaceableDyePackAtreides"))}
  ${piece(9413, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "PlaceableDyePackHarkonnen"))}
  ${piece(9414, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "None"))}
  ${piece(9415, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "none"))}
  ${piece(9416, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", { BP_SpiceSilo_C: {} })}
  ${piece(9417, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", null)}
  ${piece(9418, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", 7))}
  ${piece(9419, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "Watershippers Global"))}
  ${piece(9424, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "a b c d e"))}
  ${piece(9425, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "two  spaces"))}
  ${piece(9426, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "trailing "))}
  ${piece(9427, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "1234 5678 9012"))}
  ${piece(9428, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "x".repeat(129)))}
  ${piece(9423, base1.entity, "SpiceSilo_Placeable", "BP_SpiceSilo_C", placeableProps("BP_SpiceSilo_C", "dye/with slash"))}
  -- the class name and the component key differ: the fallback must still find it
  ${piece(9420, base1.entity, "CustomDoor_Placeable", "BP_Door_C", { SomethingElse_C: { m_CurrentSwatchCustomization: "PlaceableDyePackAlexin" } })}
  -- a dyed hologram (a ghost of a piece being placed) and a dyed totem: both excluded
  ${piece(9421, base1.entity, "Fabricator_Placeable", "BP_Fabricator_C", placeableProps("BP_Fabricator_C", "PlaceableDyePackHologram"), true)}
  ${piece(9422, base1.entity, "Totem_Small_Placeable", "BP_Totem_C", placeableProps("BP_Totem_C", "PlaceableDyePackTotem"))}
  -- another base's dyed piece
  ${piece(PLACEABLE_OF_BASE_2, base2.entity, "Fabricator_Placeable", "BP_Fabricator_C", placeableProps("BP_Fabricator_C", "PlaceableDyePackOtherBase"))}

  -- a stored (picked up) base: its claim actor is linked to a base backup
  insert into dune.base_backup_linked_actors (actor_id) values (${baseStored.claimActor});
  ${piece(9431, baseStored.entity, "Fabricator_Placeable", "BP_Fabricator_C", placeableProps("BP_Fabricator_C", "PlaceableDyePackAtreides"))}
`;

// Inserts types x dyes dyed pieces on the BASE_BIG base: one piece per
// (building type, dye) pair, so the number of groups is types * dyes and the number
// of distinct dyes is dyes. Used by the cap tests. Ids start well above the others.
export function bigBaseSql({ types, dyes }) {
  const entity = baseBig.entity;
  const pairs = `generate_series(1, ${types}) t, generate_series(1, ${dyes}) d`;
  return `
    insert into dune.actors (id, class, properties, map, partition_id)
    select 100000 + t * 1000 + d, '/Game/Placeables/BP_Gen.BP_Gen_C',
           jsonb_build_object('BP_Gen_C', jsonb_build_object('m_CurrentSwatchCustomization', 'GenDye' || d)),
           'HaggaBasin', 1
    from ${pairs};
    insert into dune.placeables (id, owner_entity_id, building_type, is_hologram)
    select 100000 + t * 1000 + d, ${entity}, 'GenType' || t || '_Placeable', false
    from ${pairs};`;
}

export const CATALOG_NAMES = { Fabricator_Placeable: "Fabricator", SpiceSilo_Placeable: "Small Storage Container" };
