// GM Ingame Console -- complete command catalog for the console relay.
//
// Mirrors every command of the in-game GM interface (DuneImperialOverlay:
// gm_catalog.h + overlay_ui.cpp), grouped into the same eight categories. The
// admin API only ever receives a command key, an on/off action and typed
// parameter values; this module validates them and builds the console
// command(s) the player's client will run through ServerExecRPC.
//
// Command kinds:
//   switch -- separate on/off commands       (e.g. "Demigod 1" / "Demigod 0")
//   toggle -- one command flips the state    (e.g. "God")
//   action -- run once; may take parameters and may be a sequence of commands
//
// Parameter types: int, float (min/max), bool (-> 1/0), select (fixed options),
// text (single token, no spaces), name (player name), item (item id),
// raw (free console command, Server & Log tab only).

import { readFileSync } from "node:fs";
import { join } from "node:path";

// --- builders ---------------------------------------------------------------
const flag01 = (key, label, cmd, description) => ({ key, label, description, kind: "switch", on: `${cmd} 1`, off: `${cmd} 0` });
const flag10 = (key, label, cmd, description) => ({ key, label, description, kind: "switch", on: `${cmd} 0`, off: `${cmd} 1` });
const flagFT = (key, label, cmd, description) => ({ key, label, description, kind: "switch", on: `${cmd} false`, off: `${cmd} true` });
const pair = (key, label, on, off, description) => ({ key, label, description, kind: "switch", on, off });
// Switches that only exist as check boxes of the game's classic admin panel:
// the client mod calls the panel's own handler ("panel <Function> true|false").
// defaultOn marks switches that are on in normal play.
const panelSwitch = (key, label, fn, description, defaultOn = false) => ({ key, label, description, kind: "switch", on: `panel ${fn} true`, off: `panel ${fn} false`, defaultOn });
const action = (key, label, run, description, extra = {}) => ({ key, label, description, kind: "action", run, ...extra });

const int = (name, label, min, max, def, extra = {}) => ({ name, label, type: "int", min, max, default: def, ...extra });
const float = (name, label, min, max, def, extra = {}) => ({ name, label, type: "float", min, max, default: def, ...extra });
const bool = (name, label, def = false) => ({ name, label, type: "bool", default: def });
const text = (name, label, placeholder, extra = {}) => ({ name, label, type: "text", placeholder, default: "", ...extra });

// Hagga Basin points of interest from the in-game map (x y z).
const POIS = [
  ["Griffin's Reach Tradepost", -62220, 304371, 1687],
  ["Anvil Tradepost", 12400, 88500, 2400],
  ["Hagga Rift (Spice Basin)", 185000, -45000, 1200],
  ["Eastern Shield Wall", 212000, -210000, 5200],
  ["Western Vermillius Gap", -155000, 64000, 1850],
  ["Jabal Eifrit Al-janub", 76000, -112000, 3600],
  ["Sheol (Deep Radiation)", -248000, 265000, 950],
  ["Pinnacle Station", -28000, -224000, 4400],
].map(([label, x, y, z]) => ({ value: `${x} ${y} ${z}`, label }));

const ALL_PLAYER_FLAGS_OFF = [
  "Demigod 0", "WeaponInfiniteAmmo 0", "WeaponInfiniteAmmoReload 0", "InfiniteDurability 0",
  "SetSelfCooldownsCostCharges 0", "SetStaminaConsumption 0", "SetPowerConsumption 0", "IgnoreMe 0",
  "EnableDehydration 1", "EnableColdSurvival 1", "SpiceAddictionSetEnabledOnPlayer 1",
  "InventoryEnableRestrictions 1", "Walk", "ToggleSpeedHax 1.0",
  // Architect Mode turns free building on; the reset has to undo that too.
  "SetNoBuildingCostsCheat 0",
];

// Resource field types the game's field system accepts (DA_FieldType_* data
// assets, as listed by ResourceFieldPrintSystemDebugInfo). A type that exists
// but has no field on the current map answers "Could not get a valid resource
// field" -- medium and large spice fields only exist in the Deep Desert.
const FIELD_TYPES = [
  ["DA_FieldType_Spice_Small", "Spice field — small"],
  ["DA_FieldType_Spice_Medium", "Spice field — medium (Deep Desert)"],
  ["DA_FieldType_Spice_Large", "Spice field — large (Deep Desert)"],
  ["DA_FieldType_FlourSand_Small", "Flour sand — small"],
].map(([value, label]) => ({ value, label }));

// Time-of-day biomes seen in Hagga Basin client logs ("Biome entered: ...").
const BIOMES = [
  ["Arrakis_Day_01", "Arrakis day (default)"],
  ["Biome_Oodham_Day_02", "Oodham day"],
  ["Biome_RedD_Day_01", "Red desert day"],
  ["Biome_ShieldWall_Day_01_Peak", "Shield Wall peak"],
  ["Biome_ShieldWall_Day_01_Valley", "Shield Wall valley"],
  ["Biome_Sheol_day_01_Radiation_Low", "Sheol — low radiation"],
  ["Biome_Sheol_day_01_Radiation_High", "Sheol — high radiation"],
  ["Biome_SpiceBloom_01", "Spice bloom"],
  ["Biome_Sandstorm_BuildUp_BI", "Sandstorm — build-up"],
  ["Biome_Sandstorm_Body_L1", "Sandstorm — body"],
  ["Biome_Coriolis1_HB", "Coriolis 1"],
  ["Biome_Coriolis2_HB", "Coriolis 2"],
].map(([value, label]) => ({ value, label }));

// The game's sandworm aggro bar is the player's threat score (0..10000). A full
// bar makes the worm hunt that player.
const WORM_THREAT_MAX = 10000;

function vehicleOptions(repoRoot) {
  try {
    const vehicles = JSON.parse(readFileSync(join(repoRoot, "runtime/data/admin-vehicles.json"), "utf8"));
    const options = [];
    for (const vehicle of Array.isArray(vehicles) ? vehicles : []) {
      if (!/^[A-Za-z0-9_]+$/.test(String(vehicle.id || ""))) continue;
      // The console's own spawner only accepts the catalog's templates.
      if (!(vehicle.templates || []).length) options.push({ value: `${vehicle.id} Default`, label: `${vehicle.id} — Default` });
      for (const template of vehicle.templates || []) {
        if (/^[A-Za-z0-9_]+$/.test(String(template))) options.push({ value: `${vehicle.id} ${template}`, label: `${vehicle.id} — ${template}` });
      }
    }
    if (options.length) return options;
  } catch { /* fall back to the overlay's built-in list */ }
  return ["Sandbike", "Buggy", "OrnithopterLight", "OrnithopterMedium"].map((id) => ({ value: `${id} Default`, label: `${id} — Default` }));
}

function buildCategories(repoRoot) {
  return [
    {
      id: "player", title: "Player",
      groups: [
        { title: "Quick actions", commands: [
          action("fill_water", "Fill Water", "sethydration 100", "Sets hydration to 100."),
          action("full_health", "Full Health", "SetPlayerHealth 150", "Sets health to 150."),
          action("ghost", "Ghost / No-clip", "Ghost", "Fly through geometry. Use Fly → Off (Walk) to leave it."),
          action("print_pos", "Print Position", "PrintPos", "Writes the position into the player's own log."),
          action("respawn", "Respawn (Kill Me)", "KillMe", "Kills the player, who then respawns as after a normal death (the game has no direct respawn cheat).", { danger: true }),
        ] },
        { title: "Player flags", commands: [
          { key: "god", label: "God Mode", description: "Invulnerable. The game only offers a toggle — apply again to turn it off.", kind: "toggle", run: "God" },
          flag01("demigod", "Demigod", "Demigod", "Takes damage but cannot die."),
          flag01("infinite_ammo", "Infinite Ammo (No Reload)", "WeaponInfiniteAmmo", "No ammo use, no reload."),
          flag01("infinite_reserve", "Infinite Reserve (With Reload)", "WeaponInfiniteAmmoReload", "Reloads, but reserve ammo never runs out."),
          flag01("infinite_durability", "Infinite Durability", "InfiniteDurability", "Gear does not wear out."),
          flag01("no_ability_cost", "No Ability Cost / Cooldown", "SetSelfCooldownsCostCharges", "Abilities cost nothing and have no cooldown."),
          flag01("no_stamina", "Disable Stamina Drain", "SetStaminaConsumption", "Stamina is not consumed."),
          flag01("no_power", "Disable Power Drain", "SetPowerConsumption", "Suit power is not consumed."),
          flag01("invisible", "Invisible to NPCs", "IgnoreMe", "NPCs ignore the player."),
          flag10("no_dehydration", "Disable Dehydration", "EnableDehydration", "The player does not get thirsty."),
          flag10("no_cold", "Disable Cold Survival", "EnableColdSurvival", "No cold / frostbite effects."),
          flag10("no_spice_addiction", "Disable Spice Addiction", "SpiceAddictionSetEnabledOnPlayer", "No spice addiction."),
          flag10("no_inventory_limits", "Disable Inventory Limits", "InventoryEnableRestrictions", "No weight / slot limits."),
          pair("fly", "Fly Mode", "Fly", "Walk", "Free flight; off returns to walking."),
          pair("speedhax", "SpeedHax Boost (2.0x)", "ToggleSpeedHax 2.0", "ToggleSpeedHax 1.0", "Doubles movement speed."),
        ] },
        { title: "Vitals & multipliers", commands: [
          action("speedhax_multiplier", "SpeedHax Multiplier", "ToggleSpeedHax {mult}", "Movement speed multiplier.", { params: [float("mult", "Multiplier", 1, 10, 1, { step: 0.1 })] }),
          action("set_hydration", "Set Hydration", "sethydration {value}", "Hydration level.", { params: [int("value", "Hydration", 0, 100, 100)] }),
          action("set_health", "Set Health", "SetPlayerHealth {value}", "Player health.", { params: [int("value", "Health", 10, 2000, 150)] }),
          action("eyes_of_ibad", "Eyes of Ibad Intensity", "SetEyesOfIbad {value}", "Blue-eye effect intensity.", { params: [float("value", "Intensity", 0, 1, 0, { step: 0.05 })] }),
        ] },
        { title: "Stat & attribute overrides", commands: [
          action("override_damage", "Override Damage", "DebugOverrideDamage {value}", "Forces outgoing damage to this value.", { params: [float("value", "Damage", 0, 100000, 100, { step: 10 })] }),
          action("override_stat", "Override Stat", "SetCharacterFloatStat {name} {value}", "Sets a character float stat (e.g. Health).", { params: [text("name", "Stat name", "Health", { default: "Health" }), float("value", "Value", -1000000, 1000000, 100)] }),
          action("override_attribute", "Override Attribute", "SetGASAttribute {name} {value}", "Sets a gameplay ability system attribute (e.g. MaxHealth).", { params: [text("name", "Attribute name", "MaxHealth", { default: "MaxHealth" }), float("value", "Value", -1000000, 1000000, 500)] }),
        ] },
        { title: "Test profiles", commands: [
          action("profile_mod_test", "Full Mod-Test Kit", ["WeaponInfiniteAmmoReload 0", "God", "WeaponInfiniteAmmo 1", "InfiniteDurability 1", "SetSelfCooldownsCostCharges 1", "SetStaminaConsumption 1", "SetPowerConsumption 1", "EnableDehydration 0", "InventoryEnableRestrictions 0", "sethydration 100"], "God mode, infinite ammo & durability, no costs, no thirst, no inventory limits, full water. God mode toggles — skip it if already on."),
          action("profile_combat", "Combat Sandbox", ["WeaponInfiniteAmmoReload 0", "Demigod 1", "WeaponInfiniteAmmo 1", "InfiniteDurability 1", "SetSelfCooldownsCostCharges 1", "SetStaminaConsumption 1", "SetPowerConsumption 1"], "Demigod, infinite ammo & durability, no ability / stamina / power costs."),
          action("profile_architect", "Architect Mode", ["Fly", "SetNoBuildingCostsCheat 1", "InventoryEnableRestrictions 0"], "Fly, free building, no inventory limits."),
          action("profile_reset", "Reset All Flags", ALL_PLAYER_FLAGS_OFF, "Turns every player flag off (including free building), walking, normal speed. God mode is a toggle and is not touched.", { danger: true }),
        ] },
      ],
    },
    {
      id: "items", title: "Items & Sets",
      groups: [
        { title: "Items", commands: [
          action("spawn_item", "Spawn Item", "AddItemToInventory {item} {quantity} {durability} {quality}", "Adds an item to the player's inventory.", { params: [
            { name: "item", label: "Item", type: "item", placeholder: "Search item name or ID", default: "" },
            int("quantity", "Quantity", 1, 10000, 1),
            float("durability", "Durability", 0.1, 1, 1, { step: 0.05 }),
            int("quality", "Quality", 0, 5, 0),
          ] }),
        ] },
        { title: "Gear sets", commands: [
          action("spawn_gear_set", "Spawn Gear Set", "AddBasicInventoryToCharacter {set}", "Adds a complete gear set. Use the set ID shown in the in-game Items & Sets tab.", { params: [text("set", "Set ID", "Set ID")] }),
        ] },
      ],
    },
    {
      id: "vehicles", title: "Vehicles & Map",
      groups: [
        { title: "Vehicles", commands: [
          // The game's SpawnVehicle cheat leaves the vehicle ownerless (the
          // player cannot use it), so the console runs its own server-side
          // spawner instead, which also writes the player's vehicle permissions.
          action("spawn_vehicle", "Spawn Vehicle", "SpawnVehicle {vehicle}", "Spawns a vehicle next to the player, owned by that player (server-side, no client relay needed).", { serverTask: "spawnVehicle", params: [{ name: "vehicle", label: "Vehicle", type: "select", options: vehicleOptions(repoRoot) }] }),
          action("fill_vehicle_water", "Fill Vehicle Water", "FillDockedVehicleWaterStorageForWaterCrisisEvent", "Fills the water storage of docked vehicles."),
          // DestroyTargetVehicle is not offered: on a dedicated server it does
          // nothing (tested aiming at and driving the vehicle). Delete vehicles
          // from the console's Vehicles page instead.
        ] },
        { title: "Patrol ships", commands: [
          action("patrol_tp", "Teleport to Nearest Patrol Ship", "PatrolShipTeleportToNearest", "Teleports the player to the nearest patrol ship."),
          action("patrol_spline", "Toggle Ship Spline", "PatrolShipToggleSplineOfNearest", "Shows / hides the nearest ship's route."),
          action("patrol_speed", "Set Ship Speed", "PatrolShipSetMovementSpeedMultiplierOnNearest {mult}", "Speed multiplier of the nearest ship.", { params: [float("mult", "Multiplier", 0, 20, 1, { step: 0.1 })] }),
        ] },
        { title: "Teleport", commands: [
          action("tp_poi", "Teleport to Location", "TeleportToExact {poi}", "Hagga Basin points of interest from the in-game map.", { params: [{ name: "poi", label: "Location", type: "select", options: POIS }] }),
          action("tp_exact", "Teleport to Coordinates", "TeleportToExact {x} {y} {z}", "Exact world coordinates.", { params: [float("x", "X", -1000000, 1000000, -62220), float("y", "Y", -1000000, 1000000, 304371), float("z", "Z", -100000, 100000, 1687)] }),
          action("tp_personal_marker", "Teleport to Personal Marker", "TeleportToPersonalMarker", "Teleports to the player's map marker."),
          action("tp_vehicle_spawner", "Teleport to Vehicle Spawner", "TeleportToVehicleSpawner", "Teleports to the nearest vehicle spawner."),
          action("tp_player", "Teleport to Player", "TeleportToPlayer {name}", "Teleports the target to another player.", { params: [{ name: "name", label: "Player name", type: "name", placeholder: "Character name", default: "" }] }),
          action("tp_location", "Teleport to Named Location", "TeleportTo {location}", "Location / POI ID.", { params: [text("location", "Location ID", "Location / POI ID")] }),
          action("travel_to", "Travel to Map", "TravelTo {map}", "Travels to another map / dimension.", { params: [text("map", "Map", "Map / Dimension")], danger: true }),
        ] },
      ],
    },
    {
      id: "world", title: "World & Weather",
      groups: [
        { title: "World flags", commands: [
          // "Reveal Fog of War" is not offered: FogOfWarVisibility reaches the
          // server but never reveals the map (the game's own admin panel
          // switch "Map Fog" has the same result).
          flagFT("freeze_time", "Freeze Time of Day", "EnableTimeOfDay", "Stops the day / night cycle."),
          flag01("sandstorm_auto", "Sandstorm Auto-Spawn", "servercheat Sandstorm.Enabled", "Automatic sandstorms."),
          flag01("coriolis_auto", "Coriolis Auto-Spawn", "servercheat Coriolis.Enabled", "Automatic Coriolis storms."),
          flag01("patrol_ships", "Patrol Ships Enabled", "servercheat PatrolShip.Enabled", "Patrol ships in the world."),
          flag01("spice_auto", "Spice Field Auto-Spawn", "servercheat ResourceField.Activation.Enabled", "Automatic spice field activation."),
        ] },
        { title: "Time & biome", commands: [
          // The Server* variants are RPC names, not console commands: the game
          // server hands them to the engine, which ignores them.
          action("time_of_day", "Set Time of Day", "SetTimeOfDay {hour}", "0 = midnight, 6 = dawn, 12 = midday, 18 = dusk.", { params: [float("hour", "Hour", 0, 24, 12, { step: 0.5 })] }),
          action("time_speed", "Set Time Speed", "SetTimeOfDaySpeed {mult}", "Day / night speed multiplier.", { params: [float("mult", "Multiplier", 0, 50, 1, { step: 0.5 })] }),
          action("global_biome", "Set Region Biome", "SetTimeOfDayRegionBiomeWithName {biome}", "Lighting / weather biome of the player's time-of-day region.", { params: [{ name: "biome", label: "Biome", type: "select", options: BIOMES, default: BIOMES[0].value }] }),
        ] },
        { title: "Storms", commands: [
          // Sandstorm and Coriolis exactly as the classic admin panel sends them.
          action("spawn_sandstorm", "Spawn Sandstorm at Player", "SpawnSandStorm {large} {speed} {scale} {nobuildup} {skipfade} {distance}", "Spawns a sandstorm near the player (distance in metres).", { danger: true, params: [
            bool("large", "Large storm"), float("speed", "Speed", 0, 10, 1, { step: 0.1 }), float("scale", "Scale", 0.1, 10, 1, { step: 0.1 }),
            bool("nobuildup", "No buildup"), bool("skipfade", "Skip to fade"), float("distance", "Distance (m)", 0, 100000, 4000, { step: 500 }),
          ] }),
          action("spawn_sandstorm_path", "Spawn Sandstorm at Path", "SpawnSandStormPath {large} {speed} {scale} {nobuildup} {skipfade} {sx} {sy} {sz} {ex} {ey}", "Spawns a sandstorm travelling from start to end.", { danger: true, params: [
            bool("large", "Large storm"), float("speed", "Speed", 0, 10, 1, { step: 0.1 }), float("scale", "Scale", 0.1, 10, 1, { step: 0.1 }),
            bool("nobuildup", "No buildup"), bool("skipfade", "Skip to fade"),
            float("sx", "Start X", -1000000, 1000000, 0), float("sy", "Start Y", -1000000, 1000000, 0), float("sz", "Start Z", -100000, 100000, 0),
            float("ex", "End X", -1000000, 1000000, 0), float("ey", "End Y", -1000000, 1000000, 0),
          ] }),
          action("spawn_coriolis", "Spawn Coriolis", "SpawnCoriolis {skip} False False", "Starts a Coriolis storm.", { danger: true, params: [float("skip", "Skip (seconds)", 0, 86400, 0)] }),
          action("coriolis_stage2", "Coriolis: Stage 2", "SpawnCoriolisStage2 30", "Jumps the Coriolis storm to stage 2.", { danger: true }),
          action("coriolis_stage3", "Coriolis: Stage 3", "SpawnCoriolisStage3 30", "Jumps the Coriolis storm to stage 3.", { danger: true }),
          action("coriolis_end", "Coriolis: End", "SpawnCoriolisEnd 30", "Ends the Coriolis storm."),
        ] },
        { title: "Buried treasure", commands: [
          action("treasure_visible", "Force Buried Treasure Visible", "TempBuriedTreasureForceVisible", "Makes buried treasure visible."),
          action("treasure_debug", "Buried Treasure Debug Info", "TempBuriedTreasureGetDebugInfo", "Writes debug info into the player's log."),
        ] },
      ],
    },
    {
      id: "build", title: "Build & AI",
      groups: [
        { title: "Building flags", commands: [
          flag01("no_building_costs", "No Building Costs", "SetNoBuildingCostsCheat", "Building is free."),
          flag01("building_test_sets", "Show Test Building Sets", "SetShowBuildingTestSetsCheat", "Shows developer building sets."),
          panelSwitch("building_stabilization", "Building Stabilization", "BuildingStabilizationCheckBoxChanged", "Structural stabilization (the classic admin panel's switch).", true),
          
        ] },
        { title: "Blueprints & stabilization", commands: [
          action("spawn_building", "Spawn Building Blueprint", "SpawnBuildingBlueprint {name}", "Places a building blueprint (e.g. DA_BB_AutomationTest_DoorInteractionBuilding).", { params: [text("name", "Blueprint name", "Blueprint name")] }),
          action("stabilization_time", "Set Stabilization Time", "BuildingStabilizationUpdateTimeLeft {seconds}", "Stabilization time left.", { params: [float("seconds", "Seconds", 0, 1000000, 3600, { step: 60 })] }),
          action("print_permissions", "Print Building Permissions", "PrintBuildingPermissions", "Writes permissions into the player's log."),
        ] },
        { title: "Structure moderation (target under crosshair)", commands: [
          action("destroy_building_piece", "Destroy Building Piece", "DestroyBuildingPiece", "Destroys the piece the player is looking at.", { danger: true }),
          action("destroy_placeable", "Destroy Placeable", "DestroyPlaceable", "Destroys the placeable the player is looking at.", { danger: true }),
          action("destroy_totem", "Destroy Totem / Sub-Fief", "DestroyTotem", "Destroys the totem the player is looking at.", { danger: true }),
          action("destroy_entire_building", "Destroy Entire Building", "DestroyEntireBuilding", "Destroys the whole building the player is looking at.", { danger: true }),
        ] },
        { title: "AI & actors", commands: [
          action("spawn_ai", "Spawn AI", "SpawnAi {preset} {count}", "Spawns NPCs near the player.", { danger: true, params: [text("preset", "AI preset / NPC row", "AI preset"), int("count", "Count", 1, 50, 1)] }),
          // "SpawnActor" is no console command of the game; the classic panel's
          // actor spawner only spawns vehicles, which "Spawn Vehicle" covers
          // (owned by the player).
        ] },
      ],
    },
    {
      id: "worm", title: "Worm & Spice",
      groups: [
        { title: "Sandworm", commands: [
          panelSwitch("sandworm_system", "Sandworm System", "EnableSandwormSystemCheckboxChanged", "Enables / disables sandworms (the classic admin panel's switch).", true),
          { key: "worm_immune", label: "Worm Immune", description: "Sandworms cannot target the player.", kind: "switch", on: "SandwormSetCanBeTargeted 0", off: "SandwormSetCanBeTargeted 1" },
          action("worm_target_me", "Worm: Target Me", "SandwormTargetMe", "Makes the sandworm target the player.", { danger: true }),
          action("worm_clear_threat", "Worm: Clear Threat", "SandwormClearTargetAndThreatScore", "Clears target and threat score."),
          action("worm_delete_blobs", "Worm: Delete Threat Blobs", "SandwormDeleteAllThreatBlobs", "Removes all threat blobs."),
          action("worm_print", "Worm: Print Locations", "SandwormPrintLocations", "Writes worm locations into the player's log."),
          pair("worm_movement", "Worm Movement", "SandwormSetEnableMovement 1", "SandwormSetEnableMovement 0", "Starts / stops sandworm movement (as the classic admin panel)."),
          // The game's SandwormTargetPlayer <name> finds no player on dedicated
          // servers (neither character, display nor database names), so the
          // console fills the selected player's aggro bar instead -- the same
          // thing that makes the worm come in normal play.
          action("worm_target_player", "Worm: Hunt Selected Player", `SandwormSetMyThreatScore ${WORM_THREAT_MAX}`, "Fills the selected player's sandworm aggro bar, so the worm hunts that player. Clear Threat calls it off.", { danger: true }),
          action("worm_threat", "Worm: Set Threat Score", "SandwormSetMyThreatScore {score}", `The player's sandworm aggro bar (0 = empty, ${WORM_THREAT_MAX} = full: the worm comes).`, { params: [float("score", "Threat", 0, WORM_THREAT_MAX, WORM_THREAT_MAX, { step: 500 })] }),
          action("worm_teleport", "Teleport to Sandworm", "TeleportToSandworm {index} {height}", "Teleports above a sandworm.", { params: [int("index", "Worm index", 0, 50, 0), float("height", "Height", 0, 100000, 1500)] }),
        ] },
        { title: "Sandworm animations", commands: [
          action("worm_breach", "Play Breach Animation", "SandwormActivateBreachAnimation {index} {loop}", "Breach animation.", { params: [int("index", "Animation", 0, 50, 0), bool("loop", "Loop")] }),
          action("worm_vertical", "Play Vertical Attack", "SandwormActivateVerticalAttackAnimation {index} {loop}", "Vertical attack animation.", { params: [int("index", "Animation", 0, 50, 0), bool("loop", "Loop")] }),
          action("worm_attack", "Play Attack Animation", "SandwormActivateAttackAnimation {index} {difficulty} {ending} {loop}", "Attack animation.", { params: [int("index", "Animation", 0, 50, 0), int("difficulty", "Difficulty", 0, 10, 0), int("ending", "Ending", 0, 10, 0), bool("loop", "Loop")] }),
          action("worm_stop_anim", "Stop Looping Animation", "SandwormDeactivateLoopingAnimation", "Stops a looping worm animation."),
          action("worm_idle", "Play Idle Animation", "SandwormActivateIdleAnimation", "Idle animation.")
        ] },
        { title: "Spice fields", commands: [
          action("field_activate", "Activate Nearest Field", "ResourceFieldActivateNearestField", "Activates the nearest spice field."),
          action("field_replenish", "Replenish Nearest Field", "ResourceFieldReplenishNearestField", "Refills the nearest spice field."),
          action("field_activate_type", "Activate Nearest Field of Type", "ResourceFieldActivateNearestFieldOfType {type}", "Activates the nearest field of the chosen type. Medium and large spice fields only exist in the Deep Desert.", { params: [{ name: "type", label: "Field type", type: "select", options: FIELD_TYPES, default: FIELD_TYPES[0].value }] }),
          action("field_tp_active", "Teleport to Nearest Active Field", "ResourceFieldTeleportToNearestActiveField", "Teleports to the nearest active field."),
          action("field_tp_inactive", "Teleport to Nearest Inactive Field", "ResourceFieldTeleportToNearestInactiveField", "Teleports to the nearest inactive field."),
          action("field_deactivate", "Deactivate Nearest Field", "ResourceFieldDeactivateNearestField", "Deactivates the nearest field.", { danger: true }),
          action("field_deactivate_all", "Deactivate ALL Fields", "ResourceFieldDeactivateAllFields", "Deactivates every spice field.", { danger: true }),
        ] },
        { title: "Spice addiction & visions", commands: [
          action("spice_consume", "Consume Spice", "SpiceAddictionConsumeSpice {amount}", "Consumes spice.", { params: [int("amount", "Amount", 1, 100000, 100)] }),
          action("spice_clear", "Clear Consumed Spice", "SpiceAddictionSetConsumedSpice 0", "Clears consumed spice."),
          action("spice_reset", "Reset Spice Addiction", "SpiceAddictionResetSpiceAddiction", "Resets the spice addiction."),
          action("spice_level", "Set Addiction Level", "SpiceAddictionSetAddictionLevel {level}", "Spice addiction level.", { params: [float("level", "Level", 0, 100, 1, { step: 0.5 })] }),
          action("spice_exposure", "Set Exposure", "SpiceAddictionSetSpiceExposure {value}", "Spice exposure.", { params: [float("value", "Exposure", 0, 100000, 50)] }),
          flag01("spice_vision_player", "Spice Vision (Player)", "SpiceVisionSetEnabledOnPlayer", "Spice vision for the player."),
          // SpiceVisionSetEnabledOnServer is not offered: sent through
          // ServerExecRPC it never reaches the game server.
          action("spice_vision_trigger", "Trigger Spice Vision", "TriggerSpiceVision {cue}", "Triggers a spice vision (cue optional).", { params: [text("cue", "Vision cue", "optional", { optional: true })] }),
          action("spice_vision_remove", "Remove Spice Vision", "RemoveSpiceVision", "Ends the current spice vision."),
        ] },
      ],
    },
    {
      id: "debug", title: "Debug & Tools",
      groups: [
        { title: "Debug flags", commands: [
          flag01("debug_override_damage", "Debug Override Damage", "DebugOverrideDamage", "Damage override debugging."),
          panelSwitch("audio_debugger", "Audio Debugger", "AudioDebuggerCheckBoxChanged", "Audio debugger on the player's client."),
          panelSwitch("debug_action_system", "Debug Player Action System", "DebugPlayerActionSystemCheckBoxChanged", "Action system debugging on the player's client."),
          panelSwitch("ambient_audio", "Ambient Procedural Audio", "AudioAmbientProceduralCheckBoxChanged", "Procedural ambient audio on the player's client.", true),
        ] },
        { title: "Utility & maintenance", commands: [
          action("fill_all_water", "Fill All Water", "sethydration 100", "Sets hydration to 100."),
          action("refuel_generators", "Refuel Generators (Closest Base)", "AddRequiredItemsToAllInventoryGeneratorsInClosestBase", "Fills every generator of the closest base with what it needs."),
          action("reset_detection", "Reset Patrol Ship Detection", "PatrolShipResetDetectionOnNearest", "Resets the nearest patrol ship's detection of the player."),
          action("component_audit", "Component Audit", "FGL.ComponentAuditRequested", "Runs a component audit."),
        ] },
      ],
    },
    {
      id: "server", title: "Server & Log",
      groups: [
        { title: "Console", commands: [
          action("console_command", "Console Command", "{command}", "Runs any console command exactly as typed in the in-game Server & Log console.", { danger: true, params: [{ name: "command", label: "Command", type: "raw", placeholder: "e.g. Fly, sethydration 100, SpawnVehicle Sandbike Default", default: "" }] }),
        ] },
      ],
    },
  ];
}

// Catalog ids whose game item id differs (admin-items.json "grantId"), so the
// spawner sends the id the game's item tables use -- like the other tools.
function itemGrantIds(repoRoot) {
  const map = new Map();
  try {
    const items = JSON.parse(readFileSync(join(repoRoot, "runtime/data/admin-items.json"), "utf8"));
    for (const item of Array.isArray(items) ? items : []) {
      if (item && item.grantId && item.grantId !== item.id && ITEM_RE.test(String(item.grantId))) map.set(String(item.id), String(item.grantId));
    }
  } catch { /* no catalog: ids are sent as typed */ }
  return map;
}

let cached = null;
export function getRelayCatalog(repoRoot) {
  if (!cached || cached.repoRoot !== repoRoot) {
    const categories = buildCategories(repoRoot);
    const byKey = new Map();
    for (const category of categories) for (const group of category.groups) for (const command of group.commands) {
      if (byKey.has(command.key)) throw new Error(`Duplicate GM command key ${command.key}`);
      byKey.set(command.key, command);
    }
    cached = { repoRoot, categories, byKey, grantIds: itemGrantIds(repoRoot) };
  }
  return cached;
}

// --- parameter validation ---------------------------------------------------
const TOKEN_RE = /^[A-Za-z0-9_.:/\-']{1,120}$/;
const NAME_RE = /^[\p{L}\p{N}_.\-']{1,64}$/u;
const ITEM_RE = /^[A-Za-z0-9_.&\-]{1,160}$/;
const RAW_RE = /^[^\u0000-\u001f\u007f]{1,200}$/;

function formatNumber(value) {
  return String(Math.round(value * 1000) / 1000);
}

function validateParam(param, raw) {
  const label = param.label || param.name;
  const value = raw === undefined || raw === null ? param.default : raw;
  switch (param.type) {
    case "int": {
      const n = Number(value);
      if (!Number.isInteger(n) || n < param.min || n > param.max) throw new Error(`${label} must be a whole number between ${param.min} and ${param.max}.`);
      return String(n);
    }
    case "float": {
      const n = Number(value);
      if (!Number.isFinite(n) || n < param.min || n > param.max) throw new Error(`${label} must be between ${param.min} and ${param.max}.`);
      return formatNumber(n);
    }
    case "bool":
      return value === true || value === "true" || value === 1 || value === "1" ? "1" : "0";
    case "select": {
      const option = (param.options || []).find((candidate) => candidate.value === String(value));
      if (!option) throw new Error(`Choose a valid ${label.toLowerCase()}.`);
      return option.value;
    }
    case "text":
    case "name":
    case "item": {
      const s = String(value ?? "").trim();
      if (!s && param.optional) return "";
      const re = param.type === "name" ? NAME_RE : param.type === "item" ? ITEM_RE : TOKEN_RE;
      if (!re.test(s)) throw new Error(`${label} is missing or contains characters that are not allowed (no spaces).`);
      return s;
    }
    case "raw": {
      const s = String(value ?? "").trim();
      if (!RAW_RE.test(s)) throw new Error(`${label} must be a single line of up to 200 characters.`);
      return s;
    }
    default:
      throw new Error(`Unsupported parameter type ${param.type}.`);
  }
}

function fill(template, values) {
  return template.replace(/\{([a-z]+)\}/g, (_, name) => values[name] ?? "").replace(/\s+/g, " ").trim();
}

// Returns the validated command line(s) for a key + action + parameters.
export function resolveRelayCommand(catalog, key, action, params = {}) {
  const command = catalog.byKey.get(String(key || ""));
  if (!command) throw new Error(`Unknown GM command '${key}'.`);
  const wanted = String(action || "on");
  if (command.kind === "switch") {
    if (wanted !== "on" && wanted !== "off") throw new Error("Action must be 'on' or 'off'.");
    return { command, action: wanted, lines: [wanted === "on" ? command.on : command.off], summary: "" };
  }
  if (wanted !== "on") throw new Error(`'${command.label}' has no off command.`);
  const values = {};
  const summary = [];
  for (const param of command.params || []) {
    values[param.name] = validateParam(param, params ? params[param.name] : undefined);
    if (param.type === "item" && catalog.grantIds?.has(values[param.name])) values[param.name] = catalog.grantIds.get(values[param.name]);
    if (values[param.name] !== "") {
      const option = param.type === "select" ? (param.options || []).find((candidate) => candidate.value === values[param.name]) : null;
      summary.push(`${param.label}: ${option ? option.label : param.type === "bool" ? (values[param.name] === "1" ? "yes" : "no") : values[param.name]}`);
    }
  }
  const run = Array.isArray(command.run) ? command.run : [command.run];
  const lines = run.map((template) => fill(template, values)).filter(Boolean);
  if (!lines.length) throw new Error("The command is empty.");
  return { command, action: "on", lines, summary: summary.join(", ") };
}

// What the web UI needs to render the catalog (no internal command strings
// are hidden here: they are the same commands the in-game GM menu shows).
export function publicCatalog(catalog) {
  return catalog.categories.map((category) => ({
    id: category.id,
    title: category.title,
    groups: category.groups.map((group) => ({
      title: group.title,
      commands: group.commands.map((command) => ({
        key: command.key, label: command.label, description: command.description, kind: command.kind,
        danger: Boolean(command.danger), params: command.params || [],
      })),
    })),
  }));
}
