#pragma once

#include <string>
#include <vector>

enum class FlagCmdMode {
    Int01,        // cmd 1 / cmd 0 (enabled -> 1)
    Int10,        // cmd 0 / cmd 1 (inverted: e.g. Disable Dehydration -> EnableDehydration 0)
    BoolTF,       // cmd true / cmd false
    BoolFT,       // cmd false / cmd true (inverted: e.g. Freeze Time -> EnableTimeOfDay false)
    StaticToggle, // cmd (no arg, e.g. God)
    PairCmd       // onCmd / offCmd (e.g. Fly / Walk)
};

struct GmFlagDef {
    const char* id;
    const char* label;
    const char* cmdHint;
    const char* chipLabel;
    FlagCmdMode mode;
    const char* cmdOrOn;
    const char* offCmd;
};

struct GmItemDef {
    const char* id;
    const char* name;
    const char* category;
    const char* badge;
    int rarity;
    const char* desc;
};

struct GmVehicleDef {
    const char* label;
    const char* subtitle;
    const char* spawnArg;
    int iconType;
};

struct GmPoiDef {
    const char* name;
    float mapU;
    float mapV;
    float x;
    float y;
    float z;
    bool danger;
};

inline const std::vector<GmFlagDef>& GetPlayerFlags() {
    static const std::vector<GmFlagDef> list = {
        { "god",           "God Mode",                   "God",                                "GOD",         FlagCmdMode::StaticToggle, "God", "" },
        { "demigod",       "Demigod",                    "Demigod 1 / 0",                      "DEMIGOD",     FlagCmdMode::Int01,        "Demigod", "" },
        { "infammo",       "Infinite Ammo (No Reload)",  "WeaponInfiniteAmmo 1",               "INF AMMO",    FlagCmdMode::Int01,        "WeaponInfiniteAmmo", "" },
        { "infammoreload", "Inf. Reserve (With Reload)", "WeaponInfiniteAmmoReload 1",         "INF RESERVE", FlagCmdMode::Int01,        "WeaponInfiniteAmmoReload", "" },
        { "infdur",        "Infinite Durability",        "InfiniteDurability 1",               "INF DURAB",   FlagCmdMode::Int01,        "InfiniteDurability", "" },
        { "noability",     "No Ability Cost / Cooldown", "SetSelfCooldownsCostCharges 1",      "NO COOLDOWN", FlagCmdMode::Int01,        "SetSelfCooldownsCostCharges", "" },
        { "stamina",       "Disable Stamina Drain",      "SetStaminaConsumption 1",            "NO STAMINA",  FlagCmdMode::Int01,        "SetStaminaConsumption", "" },
        { "power",         "Disable Power Drain",        "SetPowerConsumption 1",              "NO POWER",    FlagCmdMode::Int01,        "SetPowerConsumption", "" },
        { "invis",         "Invisible to NPCs",          "IgnoreMe 1",                         "INVISIBLE",   FlagCmdMode::Int01,        "IgnoreMe", "" },
        { "dehyd",         "Disable Dehydration",        "EnableDehydration 0",                "NO THIRST",   FlagCmdMode::Int10,        "EnableDehydration", "" },
        { "cold",          "Disable Cold Survival",      "EnableColdSurvival 0",               "NO COLD",     FlagCmdMode::Int10,        "EnableColdSurvival", "" },
        { "spice",         "Disable Spice Addiction",    "SpiceAddictionSetEnabledOnPlayer 0", "NO ADDICT",   FlagCmdMode::Int10,        "SpiceAddictionSetEnabledOnPlayer", "" },
        { "invrest",       "Disable Inventory Limits",   "InventoryEnableRestrictions 0",      "NO INV LIM",  FlagCmdMode::Int10,        "InventoryEnableRestrictions", "" },
        { "fly",           "Fly Mode (F9)",              "Fly / Walk",                         "FLY",         FlagCmdMode::PairCmd,      "Fly", "Walk" },
        { "speedhax",      "SpeedHax Boost (2.0x)",      "ToggleSpeedHax 2.0",                 "SPEEDHAX",    FlagCmdMode::PairCmd,      "ToggleSpeedHax 2.0", "ToggleSpeedHax 1.0" },
    };
    return list;
}

inline const std::vector<GmFlagDef>& GetWorldFlags() {
    static const std::vector<GmFlagDef> list = {
        // "Reveal Fog of War" removed: FogOfWarVisibility reaches the server but
        // does not reveal the map, and the classic admin panel has no such switch.
        { "freezetime", "Freeze Time of Day",         "EnableTimeOfDay false",                        "TIME FROZE", FlagCmdMode::BoolFT, "EnableTimeOfDay", "" },
        { "sandstorm",  "Sandstorm Auto-Spawn",       "servercheat Sandstorm.Enabled 1",              "",           FlagCmdMode::Int01,  "servercheat Sandstorm.Enabled", "" },
        { "coriolis",   "Coriolis Auto-Spawn",        "servercheat Coriolis.Enabled 1",               "",           FlagCmdMode::Int01,  "servercheat Coriolis.Enabled", "" },
        { "patrolship", "Patrol Ships Enabled",       "servercheat PatrolShip.Enabled 1",             "",           FlagCmdMode::Int01,  "servercheat PatrolShip.Enabled", "" },
        { "spiceauto",  "Spice Field Auto-Spawn",     "servercheat ResourceField.Activation.Enabled", "",           FlagCmdMode::Int01,  "servercheat ResourceField.Activation.Enabled", "" },
    };
    return list;
}

inline const std::vector<GmFlagDef>& GetBuildFlags() {
    static const std::vector<GmFlagDef> list = {
        { "nobuild",    "No Building Costs",          "SetNoBuildingCostsCheat 1",          "FREE BUILD", FlagCmdMode::Int01, "SetNoBuildingCostsCheat", "" },
        { "testsets",   "Show Test Building Sets",    "SetShowBuildingTestSetsCheat 1",     "TEST SETS",  FlagCmdMode::Int01, "SetShowBuildingTestSetsCheat", "" },
        // Only a classic admin panel check box in the game: main.lua calls the
        // panel's handler ("panel <Function> true|false"). Build & Fill, Exiles
        // Building and Debug Building Actions are no commands of the game.
        { "buildstab",  "Building Stabilization",     "Admin panel switch",                 "",           FlagCmdMode::PairCmd, "panel BuildingStabilizationCheckBoxChanged true", "panel BuildingStabilizationCheckBoxChanged false" },
    };
    return list;
}

inline const std::vector<GmFlagDef>& GetDebugFlags() {
    static const std::vector<GmFlagDef> list = {
        // Panel-only switches go through main.lua's "panel" call; Effect Display
        // and ServerSetEyesOfIbadVisible are no commands of the game.
        { "dbgaction",  "Debug Player Action System", "Admin panel switch",                 "",           FlagCmdMode::PairCmd, "panel DebugPlayerActionSystemCheckBoxChanged true", "panel DebugPlayerActionSystemCheckBoxChanged false" },
        { "dbgdmg",     "Debug Override Damage",      "DebugOverrideDamage 1",              "",           FlagCmdMode::Int01, "DebugOverrideDamage", "" },
        { "audiodbg",   "Audio Debugger",             "Admin panel switch",                 "",           FlagCmdMode::PairCmd, "panel AudioDebuggerCheckBoxChanged true", "panel AudioDebuggerCheckBoxChanged false" },
        { "audioamb",   "Ambient Procedural Audio",   "Admin panel switch",                 "",           FlagCmdMode::PairCmd, "panel AudioAmbientProceduralCheckBoxChanged true", "panel AudioAmbientProceduralCheckBoxChanged false" },
    };
    return list;
}

inline std::string BuildFlagCommand(const GmFlagDef& def, bool enabled) {
    switch (def.mode) {
        case FlagCmdMode::Int01:        return std::string(def.cmdOrOn) + (enabled ? " 1" : " 0");
        case FlagCmdMode::Int10:        return std::string(def.cmdOrOn) + (enabled ? " 0" : " 1");
        case FlagCmdMode::BoolTF:       return std::string(def.cmdOrOn) + (enabled ? " true" : " false");
        case FlagCmdMode::BoolFT:       return std::string(def.cmdOrOn) + (enabled ? " false" : " true");
        case FlagCmdMode::StaticToggle: return std::string(def.cmdOrOn);
        case FlagCmdMode::PairCmd:      return std::string(enabled ? def.cmdOrOn : def.offCmd);
    }
    return std::string(def.cmdOrOn);
}

inline const std::vector<GmItemDef>& GetItemCatalog() {
    static const std::vector<GmItemDef> items = {
        { "UniqueSword_05",           "Crysknife / Unique Sword Mk.V", "Weapons",    "SW", 2, "Imperial-grade unique melee blade." },
        { "Weapon_Rifle_Maula_Mk5",   "Maula Rifle Mk.V (Imperial)",   "Weapons",    "RF", 2, "High-velocity dart rifle for Hagga Basin." },
        { "Weapon_Lasgun_Unique_02",  "Artisan Lasgun (Unique)",       "Weapons",    "LG", 1, "Focused thermal beam cutter & anti-armor weapon." },
        { "Stillsuit_Fremen_Mk5",     "Fremen Desert Stillsuit Mk.V",  "Stillsuits", "ST", 1, "Maximum moisture reclamation & heat mitigation." },
        { "Spice_Melange_Refined",    "Refined Spice Melange",         "Resources",  "SP", 2, "Pure refined Arrakis Spice Melange." },
        { "Plastanium_Ingot",         "Plastanium Ingot",              "Resources",  "PL", 1, "High-grade Deep Desert alloy for Tier 6 gear." },
        { "Tool_Cutteray_Mk5",        "Industrial Cutteray Mk.V",      "Tools",      "CR", 0, "Precision extraction beam for Titanium & Stravidium." },
        { "Tool_Literjon_Decaliter",  "Decaliterjon (Full Water)",     "Tools",      "H2", 3, "Portable Arrakis water container (10,000 ml)." },
    };
    return items;
}

inline const std::vector<GmVehicleDef>& GetVehicleCatalog() {
    static const std::vector<GmVehicleDef> vehicles = {
        { "Sandbike",        "Scout Bike",  "Sandbike",            0 },
        { "Buggy",           "Mining Rig",  "Buggy",               3 },
        { "OrnithopterLight","Scout Wing",  "OrnithopterLight",    1 },
        { "OrnithopterMedium","Assault",    "OrnithopterMedium",   2 },
    };
    return vehicles;
}

inline const std::vector<GmPoiDef>& GetHaggaBasinPois() {
    static const std::vector<GmPoiDef> pois = {
        { "Griffin's Reach Tradepost", 0.36f, 0.72f,  -62220.0f,  304371.0f, 1687.0f, false },
        { "Anvil Tradepost",           0.50f, 0.56f,   12400.0f,   88500.0f, 2400.0f, false },
        { "Hagga Rift (Spice Basin)",  0.74f, 0.48f,  185000.0f,  -45000.0f, 1200.0f, true  },
        { "Eastern Shield Wall",       0.78f, 0.24f,  212000.0f, -210000.0f, 5200.0f, false },
        { "Western Vermillius Gap",    0.26f, 0.51f, -155000.0f,   64000.0f, 1850.0f, true  },
        { "Jabal Eifrit Al-janub",     0.58f, 0.36f,   76000.0f, -112000.0f, 3600.0f, false },
        { "Sheol (Deep Radiation)",    0.16f, 0.78f, -248000.0f,  265000.0f,  950.0f, true  },
        { "Pinnacle Station",          0.42f, 0.22f,  -28000.0f, -224000.0f, 4400.0f, false },
    };
    return pois;
}
