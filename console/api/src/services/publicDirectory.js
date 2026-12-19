import { unquoteEnv } from "./envFile.js";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from "node:fs";
import { dirname, resolve } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import * as duneDb from "../duneDb.js";
import { playerPortalMarketSnapshot } from "../addonJobs.js";
import { liveMapPoi } from "./liveMapPoi.js";
import { liveMapSpice } from "./liveMapSpice.js";
import { resolvePartitionCombatStatesFromRuntime } from "./mapCombatState.js";
import { supportsBloodAndIce } from "./installedGameBuild.js";
import { carePackageConfig, carePackageHistory } from "../carePackage.js";
import { readCharacterTransferSettings, incomingCharacterTransferPolicies } from "./characterTransferSettings.js";
import { readMessageOfTheDay } from "./messageOfTheDay.js";
import { buildDuneArgs, runDune } from "../runner.js";
import { writeDiagnostic } from "./diagnosticLog.js";

const DEFAULT_BASE_URL = "https://dunedocker.app/api/v1/servers";
const DEFAULT_HEARTBEAT_SECONDS = 30;
const MAX_BACKOFF_SECONDS = 15 * 60;
const REQUEST_TIMEOUT_MS = 10000;
// Larger player snapshots need a longer timeout than a heartbeat.
const PLAYER_PORTAL_SNAPSHOT_TIMEOUT_MS = 30000;
// Time the player snapshot upload may spend in total, so a hung portal cannot
// hold the heartbeat for (batches x timeout).
const PLAYER_PORTAL_UPLOAD_BUDGET_MS = 60_000;
const PLAYER_PORTAL_RETRY_BASE_MS = 30_000;
const PLAYER_PORTAL_RETRY_MAX_MS = 5 * 60_000;
const PLAYER_PORTAL_LOG_INTERVAL_MS = 10 * 60_000;
const PLAYER_PORTAL_LEGACY_SNAPSHOT_BYTES = 750 * 1024;
const PLAYER_PORTAL_LEGACY_REQUEST_BYTES = 900 * 1024;
const PLAYER_PORTAL_MAX_REQUEST_BYTES = 4 * 1024 * 1024;

function playerPortalLimits(limits) {
  const { snapshotBytes, requestBytes } = limits || {};
  if (Number.isSafeInteger(snapshotBytes) && snapshotBytes > 0 &&
      Number.isSafeInteger(requestBytes) && requestBytes > snapshotBytes &&
      requestBytes <= PLAYER_PORTAL_MAX_REQUEST_BYTES) {
    return { snapshotBytes, requestBytes, advertised: true };
  }
  return {
    snapshotBytes: PLAYER_PORTAL_LEGACY_SNAPSHOT_BYTES,
    requestBytes: PLAYER_PORTAL_LEGACY_REQUEST_BYTES,
    advertised: false
  };
}
const DIRECTOR_CONFIG_PATH = "/Tools/Battlegroups/Director/BattlegroupDirector/director_config.ini";
const DIRECTOR_CAPACITY_AWK = "/^\\[[^]]+\\]$/ { print; next } /^(PlayerHardCap|ShouldUpdatePlayerCountOnFls)=/ { print }";
const BATTLEGROUP_CORE_CONTAINERS = new Set([
  "dune-director",
  "dune-server-gateway",
  "dune-server-survival-1",
  "dune-server-overmap"
]);
const SUPPORTED_REGIONS = new Set([
  "North America",
  "Europe",
  "Asia",
  "Oceania",
  "South America"
]);

function readPortalRestartSchedule(config) {
  const file = resolve(config.generatedDir || resolve(config.repoRoot, "runtime/generated"), "restart-schedule.env");
  const values = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = line.match(/^([A-Z0-9_]+)=([^\r\n]*)$/);
      if (match) values[match[1]] = match[2];
    }
  }
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(values.DUNE_SCHEDULED_RESTART_TIME || "")
    ? values.DUNE_SCHEDULED_RESTART_TIME : "";
  return {
    enabled: values.DUNE_SCHEDULED_RESTART_ENABLED === "1" && Boolean(time),
    localTime: time,
    notifyMinutes: clampInteger(values.DUNE_SCHEDULED_RESTART_NOTIFY_MINUTES, 1, 1440, 15)
  };
}

export function collectPlayerPortalContext(config, directorySnapshot = {}) {
  const motd = readMessageOfTheDay(config).settings;
  const transfer = readCharacterTransferSettings(config).settings;
  const incoming = incomingCharacterTransferPolicies.find((entry) => entry.value === transfer.IncomingCharacterTransfers);
  const care = carePackageConfig(config);
  const instanceNames = readPublicInstanceNames(config.repoRoot);
  const sietchNames = Object.fromEntries([...instanceNames.byPartition]
    .filter(([key, value]) => key.startsWith("Survival_1\0") && value?.name)
    .map(([key, value]) => [key.slice("Survival_1\0".length), value.name]));
  return {
    serverInfo: {
      status: {
        running: directorySnapshot.running === true,
        ready: directorySnapshot.ready === true,
        playersOnline: Number(directorySnapshot.playersOnline) || 0,
        capacity: Number(directorySnapshot.capacity) || 0,
        sietches: Number(directorySnapshot.sietches) || 0,
        version: String(directorySnapshot.version || "")
      },
      messageOfTheDay: {
        enabled: motd.enabled === true,
        title: String(motd.title || "Message of the Day").slice(0, 120),
        message: String(motd.message || "").slice(0, 2000)
      },
      restart: readPortalRestartSchedule(config),
      transfers: {
        outgoingAllowed: transfer.AcceptOutgoingCharacterTransfers === true,
        incomingPolicy: incoming?.label || "Unknown",
        freeFrom: transfer.FreeToTransferCharactersFrom === true,
        freeTo: transfer.FreeToTransferCharactersTo === true,
        worldClosed: transfer.ForceIsWorldClosed === true,
        worldClosingSoon: transfer.ForceIsWorldClosingSoon === true
      }
    },
    carePackages: {
      enabled: care.enabled === true,
      history: carePackageHistory(config, 500).rows || []
    },
    sietchNames
  };
}

const CLIENT_INI_MAX_BYTES = 64 * 1024;
const CLIENT_INI_FORBIDDEN = /(?:password|secret|token|privatekey|Bgd\.ServerDisplayName|\bPort\s*=|\bIGWPort\s*=)/i;
const CLIENT_GAME_INI_INSTALL_PATH = "%USERPROFILE%\\AppData\\Local\\DuneSandbox\\Saved\\Config\\Windows";
const CLIENT_ENGINE_INI_INSTALL_PATH = "%USERPROFILE%\\AppData\\Local\\DuneSandbox\\Saved\\Config\\Windows";

function playerSafeClientIni(content) {
  const text = String(content || "").replace(/\r\n?/g, "\n");
  if (Buffer.byteLength(text) > CLIENT_INI_MAX_BYTES || CLIENT_INI_FORBIDDEN.test(text)) {
    throw new Error("Generated client configuration failed the player-safety check.");
  }
  return text;
}

export async function collectPlayerPortalClientConfiguration(config, runDuneImpl = runDune) {
  try {
    const [game, engine] = await Promise.all([
      runDuneImpl(config, buildDuneArgs("userSettingsClientGameIni", {}), { timeoutMs: 8000, redactOutput: false }),
      runDuneImpl(config, buildDuneArgs("userSettingsClientEngineIni", {}), { timeoutMs: 8000, redactOutput: false })
    ]);
    return {
      available: true,
      generatedAt: new Date().toISOString(),
      // Retain installPath for older directory clients. New clients use the
      // file-specific paths because Funcom loads these INIs from different
      // configuration folders.
      installPath: CLIENT_ENGINE_INI_INSTALL_PATH,
      gameInstallPath: CLIENT_GAME_INI_INSTALL_PATH,
      engineInstallPath: CLIENT_ENGINE_INI_INSTALL_PATH,
      gameIni: playerSafeClientIni(game.stdout),
      engineIni: playerSafeClientIni(engine.stdout)
    };
  } catch {
    return {
      available: false,
      generatedAt: "",
      installPath: CLIENT_ENGINE_INI_INSTALL_PATH,
      gameInstallPath: CLIENT_GAME_INI_INSTALL_PATH,
      engineInstallPath: CLIENT_ENGINE_INI_INSTALL_PATH,
      gameIni: "",
      engineIni: ""
    };
  }
}

// This explicit list is the security boundary for settings sent to the public directory.
const PUBLIC_MODIFIER_SETTINGS = new Map([
  publicModifier("ConsoleVariables", "Dune.GlobalMiningOutputMultiplier", "Mining Output", "1.0", "multiplier"),
  publicModifier("ConsoleVariables", "Dune.GlobalVehicleMiningOutputMultiplier", "Vehicle Mining Output", "1.0", "multiplier"),
  publicModifier("ConsoleVariables", "SecurityZones.PvpResourceMultiplier", "PvP Resource Output", "2.5", "multiplier"),
  publicModifier("ConsoleVariables", "dw.VehicleDurabilityDamageMultiplier", "Vehicle Durability Damage", "1.0", "multiplier"),
  publicModifier("ConsoleVariables", "Sandstorm.Enabled", "Sandstorms", "1", "boolean"),
  publicModifier("ConsoleVariables", "Sandstorm.Treasure.Enabled", "Sandstorm Treasure", "1", "boolean"),
  publicModifier("ConsoleVariables", "sandworm.dune.Enabled", "Sandworms", "1", "boolean"),
  publicModifier("ConsoleVariables", "Vehicle.SandwormCollisionInteraction", "Sandworm Vehicle Collision", "false", "boolean"),
  publicModifier("ConsoleVariables", "Sandworm.SandwormDangerZonesEnabled", "Sandworm Danger Zones", "true", "boolean"),
  publicModifier("ConsoleVariables", "Vehicle.SandwormInvulnerabilitySecondsOnExit", "Vehicle Sandworm Exit Protection", "900.0", "duration"),
  publicModifier("ConsoleVariables", "Vehicle.SandwormInvulnerabilitySecondsOnServerRestart", "Vehicle Restart Protection", "7200.0", "duration"),
  publicModifier("ConsoleVariables", "Character.WeaponSpecificQuickMelee.Enabled", "Weapon Quick Melee", "0", "boolean"),
  publicModifier("ConsoleVariables", "SpiceAddiction.SpiceVisionsEnabled", "Spice Visions", "1", "boolean"),
  publicModifier("ConsoleVariables", "IgwTravel.AllowPassengerToUseTaxi", "Passenger Taxi Travel", "0", "boolean"),
  publicModifier("ConsoleVariables", "Ai.BloodDoors.Enabled", "Blood Doors", "True", "boolean"),
  publicModifier("ConsoleVariables", "Ai.BloodDoors.DisableBlightEcolab", "Blight Ecolab Blood Doors", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.PvpPveSettings", "m_bShouldForceEnablePvpOnAllPartitions", "PvP On All Partitions", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.SecurityZonesSubsystem", "m_bAreSecurityZonesEnabled", "Security Zones", "True", "boolean"),
  publicModifier("/DeteriorationSystem.ItemDeteriorationConstants", "UpdateRateInSeconds", "Item Deterioration Interval", "1.0", "duration"),
  publicModifier("/Script/DuneSandbox.SpiceHarvestingSystem", "m_bSpawningActive", "Spice Fields", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.SpiceHarvestingSystem", "m_bPlayerMustWitnessBloom", "Witness Spice Blooms", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.FlourSandSubsystem", "m_FlourSandFieldsActivePercentage", "Active Flour Sand Fields", "1.0", "ratioPercent"),
  publicModifier("/Script/DuneSandbox.ResourceLocationSystem", "m_bIsEnabled", "Resource Locations", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.ResourceLocationSystem", "m_ResourceSpawnChance", "Resource Location Chance", "1.0", "ratioPercent"),
  publicModifier("/Script/DuneSandbox.ResourceNodeSpawner", "m_ResourceSpawnChance", "Resource Node Chance", "1.0", "ratioPercent"),
  publicModifier("/Script/DuneSandbox.SandStormConfig", "m_bAutoSpawnEnabled", "Automatic Sandstorms", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.SandStormConfig", "m_bSandStormDebrisEnabled", "Sandstorm Debris", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.CoriolisStormConfig", "m_bCoriolisAutoSpawnEnabled", "Automatic Coriolis Storms", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.CoriolisStormConfigMultiplayer", "m_bCoriolisDoesDamage", "Coriolis Storm Damage", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.CoriolisStormConfig", "m_bCoriolisTriggerShiftingSands", "Coriolis Shifting Sands", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.CoriolisSubsystem", "m_CycleDurationInDays", "Coriolis Cycle", "7", "days"),
  publicModifier("/Script/DuneSandbox.CoriolisSubsystem", "m_bIsDbWipeEnabled", "Coriolis Database Wipe", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_MaxNumLandclaimSegments", "Landclaim Segments", "6", "number"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_BuildingBlueprintMaxExtensions", "Blueprint Extensions", "4", "number"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_BaseBackupMaxExtensions", "Base Backup Extensions", "8", "number"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_bBuildingRestrictionLimitsEnabled", "Building Restriction Limits", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_bMitigateAllSandstormDamage", "Building Sandstorm Protection", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_PickupTotalDurabilityPercentageReduction", "Building Pickup Durability Loss", "0.0", "ratioPercent"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_bEnableStabilizationSystem", "Building Stabilization", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_bEnableDestabilizationSystem", "Building Destabilization", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_bEnableBuildingDestructionEffects", "Building Destruction Effects", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_BuildingHeightLimitInM", "Building Height Limit", "1500.000000", "meters"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_BuildingBlueprintRangeMultiplier", "Blueprint Range", "0.660000", "multiplier"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_BuildRange", "Build Range", "3000.000000", "number"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_bEnableBuildingNearServerBorders", "Building Near Server Borders", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_bCanRemoveBuildablesWithNoOwner", "Remove Ownerless Buildings", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_TimeToAutomaticallyCloseDoor", "Door Auto-close", "10", "duration"),
  publicModifier("/Script/DuneSandbox.BuildingSettings", "m_DefaultRepairCostMultiplier", "Building Repair Cost", "0.25", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneSandboxGameModeBase", "m_bShouldPlayersDropLootOnDeath", "Drop Loot On Death", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.DuneSandboxGameModeBase", "m_bShouldPlayersDropLootOnDefeat", "Drop Loot On Defeat", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.DuneSandboxGameModeBase", "m_bShouldPlayersLoseItemsOnDeath", "Lose Items On Death", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.DuneSandboxGameModeBase", "m_bShouldNpcDropLootOnDeath", "NPC Loot Drops", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.DuneSandboxGameModeBase", "m_DropAmountOnDefeat", "Defeat Loot Drop", "0.4", "ratioPercent"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_GuildCreationCost", "Guild Creation Cost", "1000", "number"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "SellOrderPricePercentageFee", "Exchange Sell Fee", "2.0", "percent"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "SpiceTaxAmount", "Spice Tax Amount", "0.1", "number"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "SpiceTaxInterval", "Spice Tax Interval", "3600", "duration"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_GlobalHarvestAmountMultiplier", "Harvest Amount", "1.0", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_ItemDurabilityLossMultiplier", "Item Durability Loss", "1.0", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_WaterConsumptionRate", "Water Consumption", "1.0", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_WaterConsumptionInStormMultiplier", "Storm Water Consumption", "4.0", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_GlobalDamageToPlayersMultiplier", "Damage To Players", "1.0", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_GlobalHealthMultiplier", "Player Health", "1.0", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_GlobalBuildingDamageMultiplier", "Building Damage", "1.0", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_BuildingDecayRateMultiplier", "Building Decay", "1.0", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "bEnableBuildingStability", "Building Stability", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_InventoryWeightMultiplier", "Inventory Weight", "1.0", "multiplier"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_PlayerStartingWater", "Starting Water", "100.0", "number"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_DefaultReconnectGracePeriodSeconds", "Reconnect Grace Period", "300", "duration"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_MaxGuildMembersAllowed", "Maximum Guild Members", "32", "number"),
  publicModifier("/Script/DuneSandbox.DuneGameMode", "m_MaxGuildsAllowed", "Maximum Guilds", "3", "number"),
  publicModifier("/Script/DuneSandbox.InventorySystemSettings", "PlayerInventoryStartingSize", "Starting Inventory Slots", "40", "number"),
  publicModifier("/Script/DuneSandbox.InventorySystemSettings", "PlayerInventoryStartingVolumeCapacity", "Starting Inventory Capacity", "225.0", "number"),
  publicModifier("/Script/DuneSandbox.SandwormSettings", "m_EnableSandwormSystem", "Sandworm System", "UseAllowList", "text"),
  publicModifier("/Script/DuneSandbox.SandwormSettings", "WormDetectionDistance", "Sandworm Detection Distance", "5000.0", "number"),
  publicModifier("/Script/DuneSandbox.SandwormSettings", "m_MinWormSpawnInternal", "Sandworm Spawn Interval", "300.0", "duration"),
  publicModifier("/Script/DuneSandbox.SandwormSettings", "m_MinDistanceBetweenSandworms", "Sandworm Minimum Distance", "3000.0", "number"),
  publicModifier("/Script/DuneSandbox.SandwormSettings", "m_SandwormQuicksandSpeedModifier", "Sandworm Quicksand Speed", "0.5", "multiplier"),
  publicModifier("/Script/DuneSandbox.SandwormSettings", "ThreatScale", "Sandworm Threat", "1.000000", "multiplier"),
  publicModifier("/Script/DuneSandbox.SandwormSettings", "m_bEnableDangerZones", "Sandworm Gameplay Danger Zones", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.SandwormSettings", "m_bEnableHibernation", "Sandworm Hibernation", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.SandwormSettings", "EnableBuildingThreatGeneration", "Building Sandworm Threat", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.ContractsSubsystem", "m_bIsEnabled", "Contracts", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.EncountersSubsystem", "m_bAreRandomEncountersEnabled", "Random Encounters", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.LandsraadSettings", "bIsLandsraadEnabled", "Landsraad", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.SpiceAddictionSubsystem", "m_bIsSpiceAddictionEnabled", "Spice Addiction", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.SpiceAddictionSubsystem", "m_bIsSpiceVisionEnabled", "Spice Vision", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.TaxationSettings", "m_bTaxationEnabled", "Taxation", "False", "boolean"),
  publicModifier("/Script/DuneSandbox.TaxationSettings", "m_TaxationCycleLengthSeconds", "Taxation Cycle", "1209600", "duration"),
  publicModifier("/Script/DuneSandbox.RespawnSettings", "m_bCrossMapRespawnDropItems", "Cross-map Respawn Item Drop", "True", "boolean"),
  publicModifier("/Script/DuneSandbox.CharacterRecustomizerSubsystem", "m_CostAmount", "Character Recustomization Cost", "5000", "number"),
  publicModifier("/Script/DuneSandbox.LootSettings", "GlobalLootRightsBehaviour", "Loot Rights", "PerPlayerChestAndNpcDrop", "text"),
  publicModifier("/Script/DuneSandbox.GuildSettings", "m_MaxPendingGuildInvitesAllowed", "Pending Guild Invites", "10", "number"),
  publicModifier("/Script/DuneSandbox.AugmentSettings", "m_JackpotRollPercentage", "Augment Jackpot Chance", "0.950000", "inverseRatioPercent"),
  publicModifier("/Script/DuneSandbox.AugmentSettings", "m_MaxRangedWeaponAugments", "Ranged Weapon Augments", "3", "number"),
  publicModifier("/Script/DuneSandbox.AugmentSettings", "m_MaxMeleeWeaponAugments", "Melee Weapon Augments", "3", "number"),
  publicModifier("/Script/DuneSandbox.AugmentSettings", "m_MaxArmorAugments", "Armor Augments", "2", "number"),
  // Native Custom Settings are a separate namespace. Never report arbitrary
  // profile keys, credentials, or unmanaged settings from this section.
  ...[
    ["PVPMode", "PvP Mode", "Limited", "text"],
    ["GatheringAmount", "Gathering Amount", "1", "multiplier"],
    ["CraftingCost", "Crafting Cost", "1", "multiplier"],
    ["WaterExtractionRate", "Water Extraction Rate", "1", "multiplier"],
    ["CraftingTimeMultiplier", "Crafting Time", "1", "multiplier"],
    ["BuildingCostMultiplier", "Building Cost", "1", "multiplier"],
    ["ResourceRespawnSpeed", "Resource Respawn Speed", "1", "multiplier"],
    ["LootRespawnSpeed", "Loot Respawn Speed", "1", "multiplier"],
    ["FuelBurnTimeMultiplier", "Fuel Burn Time", "1", "multiplier"],
    ["InventoryVolumeMultiplier", "Inventory Volume", "1", "multiplier"],
    ["PlayerDamageToPlayer", "Player Damage To Players", "1", "multiplier"],
    ["PlayerDamageToNPC", "Player Damage To NPCs", "1", "multiplier"],
    ["PlayerDamageToVehicle", "Player Damage To Vehicles", "1", "multiplier"],
    ["PlayerStaminaDrain", "Player Stamina Drain", "1", "multiplier"],
    ["IntelPointsGainMultiplier", "Intel Points Gain", "1", "multiplier"],
    ["NPCHealth", "NPC Health", "1", "multiplier"],
    ["NPCDamageToPlayer", "NPC Damage To Players", "1", "multiplier"],
    ["NPCDamageToNPC", "NPC Damage To NPCs", "1", "multiplier"],
    ["NPCRespawnMultiplier", "NPC Respawn", "1", "multiplier"],
    ["PVPDamageStructures", "PvP Structure Damage", "1", "multiplier"],
    ["GlobalXpMultiplier", "Global XP", "1", "multiplier"],
    ["CombatXp", "Combat XP", "1", "multiplier"],
    ["GatheringXp", "Gathering XP", "1", "multiplier"],
    ["MissionXp", "Mission XP", "1", "multiplier"],
    ["ItemDurabilityDrainMultiplier", "Item Durability Drain", "1", "multiplier"],
    ["bEnableItemMaxDurabilityLoss", "Item Maximum Durability Loss", "True", "boolean"],
    ["PlayerShieldDamageAbsorptionMultiplier", "Player Shield Absorption", "1", "multiplier"],
    ["NPCShieldDamageAbsorptionMultiplier", "NPC Shield Absorption", "1", "multiplier"],
    ["HeatBuildupRate", "Heat Buildup", "1", "multiplier"],
    ["ColdBuildupRate", "Cold Buildup", "1", "multiplier"],
    ["ThirstMultiplier", "Thirst", "1", "multiplier"],
    ["DropEquipmentOnDeath", "Equipment Drop On Death", "Default", "text"],
    ["bAllowDynamicBuildingDamage", "Environmental Building Damage", "True", "boolean"],
    ["bAllowSandstorms", "Custom Sandstorms", "True", "boolean"],
    ["bAllowSandworms", "Custom Sandworms", "True", "boolean"],
    ["SandwormConsequences", "Sandworm Consequences", "All", "text"],
    ["PlayerDeathLootRule", "Player Death Loot Rule", "DependsOnSecurityZone", "text"],
    ["bIsBuildingRestrictionsEnabled", "Custom Building Restrictions", "True", "boolean"],
    ["bOverrideFiefdomMapLimits", "Override Per-Map Sub-fief Limits", "False", "boolean"],
    ["FiefdomLimit", "Sub-fief Limit", "3", "number"],
    ["BuildingPieceLimitMultiplier", "Building Piece Limit", "1", "multiplier"],
    ["bBuildingInfiniteStability", "Infinite Building Stability", "False", "boolean"],
    ["BaseBackupToolTimeRestriction", "Base Reconstruction Cooldown", "16", "hours"],
    ["LandsraadContributionMultiplier", "Landsraad Contribution", "1", "multiplier"],
    ["LandsraadSpecializationXpMultiplier", "Landsraad Specialization XP", "1", "multiplier"],
    ["LandsraadFactionStandingMultiplier", "Landsraad Faction Standing", "1", "multiplier"],
    ["bLandsraadDisableDecreeRerollLimit", "Unlimited Landsraad Decree Rerolls", "False", "boolean"]
  ].map(([key, label, defaultValue, format]) => publicModifier("/Script/DuneSandbox.UserServerCustomSettings", key, label, defaultValue, format))
]);

const PLAYER_PORTAL_MAP_MARKER_TYPES = new Set([
  "spice", "spice_active", "flour_sand", "ore", "scrap", "flora",
  "poi", "house_representative", "trainer", "fortress", "hazard", "enemy"
]);

// The Player Portal's site is outside this repository and may draw its own copy of
// the Hagga Basin picture this rect was fitted to. The Console's picture and rect
// have since changed, and the new rect on the old picture would move every marker.
const PLAYER_PORTAL_HAGGA_MAP = Object.freeze({
  image: "/images/maps/hagga-basin.png",
  minX: -456752.21,
  maxX: 354547.46,
  minY: -450630.14,
  maxY: 353821.95
});

// The old picture has its region lines painted in, so the outlines are left out too,
// and so is the Console's own teleport limit.
function playerPortalMaps(maps = {}) {
  if (!maps.HaggaBasin) return maps;
  const { regions, teleportBounds, ...hagga } = maps.HaggaBasin;
  return { ...maps, HaggaBasin: { ...hagga, ...PLAYER_PORTAL_HAGGA_MAP } };
}

// Server-level world layers for the private Player Portal. Player-specific
// markers deliberately stay in playerPortalSnapshots, where the authenticated
// Steam-account hash scopes them to one character. This shared snapshot only
// contains public world resources/POIs, map geometry, and partitions; it can
// never carry another player's location, base, vehicle, storage, or identity.
export async function playerPortalMapSnapshot(config, db, options = {}) {
  const allowedTypes = new Set(
    Array.isArray(options.allowedTypes)
      ? options.allowedTypes.filter((type) => PLAYER_PORTAL_MAP_MARKER_TYPES.has(type))
      : PLAYER_PORTAL_MAP_MARKER_TYPES
  );
  const fetchPoi = options.fetchPoi || ((database, map) => liveMapPoi(database, map));
  const fetchSpice = options.fetchSpice || ((database, map) => liveMapSpice(database, config, map));
  const fetchPartitions = options.fetchPartitions || duneDb.liveMapPartitions;
  const resolveCombatStates = options.resolveCombatStates ||
    (config?.duneScript ? (map, ids) => resolvePartitionCombatStatesFromRuntime(config, map, ids) : null);
  const mapPayload = duneDb.liveMapConfigPayload();
  const partitionResult = await fetchPartitions(db).catch(() => ({ rows: [] }));
  const partitionRows = (partitionResult.rows || []).map((partition) => {
    const map = String(partition.map || "");
    const runtimeMap = map === "HaggaBasin" ? "Survival_1" : map === "DeepDesert" ? "DeepDesert_1" : map;
    return { ...partition, map, runtimeMap, partitionId: Number(partition.partition_id) || 0 };
  });
  const combat = new Map();
  const combatReady = Promise.all([...new Set(partitionRows.map((row) => row.runtimeMap))].map(async (map) => {
    const ids = partitionRows.filter((row) => row.runtimeMap === map && row.partitionId > 0).map((row) => row.partitionId);
    if (!resolveCombatStates || !ids.length) return;
    try {
      combat.set(map, await resolveCombatStates(map, ids));
    } catch {
      // An unknown mode must not prevent any world layers from uploading.
    }
  }));
  // As in the console, a map the server may not run yet is left out until it has a partition.
  const maps = Object.fromEntries(Object.entries(mapPayload.maps || {}).filter(([, mapConfig]) =>
    !mapConfig?.requiresPartition || (partitionResult.rows || []).some((partition) => partition.map === mapConfig.actorMap)));
  const capabilities = {};
  const knownSubtypes = {};
  const subtypeLabels = {};
  const rows = [];
  const cycles = {};

  for (const mapConfig of Object.values(maps)) {
    const actorMap = String(mapConfig?.actorMap || mapConfig?.key || "");
    if (!actorMap) continue;
    const [poi, spice] = await Promise.all([
      fetchPoi(db, actorMap).catch(() => ({ capabilities: {}, rows: [] })),
      fetchSpice(db, actorMap).catch(() => ({ capabilities: {}, rows: [] }))
    ]);
    for (const [type, available] of Object.entries({ ...(poi.capabilities || {}), ...(spice.capabilities || {}) })) {
      if (allowedTypes.has(type)) capabilities[type] = available;
    }
    for (const [type, values] of Object.entries(poi.knownSubtypes || {})) {
      if (!allowedTypes.has(type)) continue;
      knownSubtypes[type] = [...new Set([...(knownSubtypes[type] || []), ...(Array.isArray(values) ? values : [])])];
    }
    for (const [type, values] of Object.entries(poi.subtypeLabels || {})) {
      if (!allowedTypes.has(type)) continue;
      subtypeLabels[type] = { ...(subtypeLabels[type] || {}), ...(values && typeof values === "object" ? values : {}) };
    }
    cycles[String(mapConfig.key)] = {
      coriolisSeed: String(spice.currentSeed || ""),
      coriolisNextCycleAt: String(spice.nextCycleAt || "")
    };
    for (const marker of [...(poi.rows || []), ...(spice.rows || [])]) {
      const type = String(marker?.type || "");
      const x = Number(marker?.x);
      const y = Number(marker?.y);
      if (!allowedTypes.has(type) || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      const row = {
        id: String(marker.id || ""),
        type,
        name: String(marker.name || "Map Marker"),
        map: String(marker.map || actorMap),
        x,
        y,
        z: marker.z == null || !Number.isFinite(Number(marker.z)) ? null : Number(marker.z)
      };
      if (marker.subtype) row.subtype = String(marker.subtype);
      if (marker.confidence) row.confidence = String(marker.confidence);
      if (Object.hasOwn(marker, "sector")) row.sector = marker.sector == null ? null : String(marker.sector);
      if (marker.partition_id != null && Number.isInteger(Number(marker.partition_id))) {
        row.partitionId = Number(marker.partition_id);
      }
      rows.push(row);
    }
  }

  const instanceNames = config?.repoRoot
    ? readPublicInstanceNames(config.repoRoot)
    : { byPartition: new Map() };
  await combatReady;
  return {
    maps: playerPortalMaps(maps),
    defaultMap: mapPayload.defaultMap || "HaggaBasin",
    capabilities,
    knownSubtypes,
    subtypeLabels,
    cycles,
    partitions: partitionRows.map(({ map, runtimeMap, partitionId, name }) => {
      const configured = instanceNames.byPartition.get(`${runtimeMap}\0${partitionId}`)?.name;
      const combatMode = combat.get(runtimeMap)?.get(String(partitionId))?.configuredState;
      return {
        map,
        partitionId,
        name: String(configured || name || `Partition ${partitionId}`),
        ...(combatMode === "PVP" || combatMode === "PVE" ? { combatMode } : {})
      };
    }),
    rows
  };
}

export function createPublicDirectoryReporter(config, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const getDb = options.getDb || (() => options.db);
  const setTimeoutFn = options.setTimeoutFn || setTimeout;
  const clearTimeoutFn = options.clearTimeoutFn || clearTimeout;
  const getBattlegroupRunning = options.getBattlegroupRunning || isBattlegroupRunning;
  const reconcileProbe = options.reconcileProbe || ((probe) => reconcilePublicProbe(config.repoRoot, probe));
  const collectPlayerPortalSnapshots = options.collectPlayerPortalSnapshots || duneDb.playerPortalSnapshots;
  const collectPlayerServerMemberships = options.collectPlayerServerMemberships || duneDb.playerServerMemberships;
  const collectPlayerPortalMarketSnapshot = options.collectPlayerPortalMarketSnapshot
    || ((database) => playerPortalMarketSnapshot(config, database));
  const collectPlayerPortalMapSnapshot = options.collectPlayerPortalMapSnapshot
    || ((database, mapOptions) => playerPortalMapSnapshot(config, database, mapOptions));
  const buildPlayerPortalContext = options.collectPlayerPortalContext
    || (async (directorySnapshot) => {
      const context = collectPlayerPortalContext(config, directorySnapshot);
      context.includeProcessedIce = supportsBloodAndIce(config.repoRoot);
      context.serverInfo.clientConfiguration = await collectPlayerPortalClientConfiguration(config);
      return context;
    });
  const playerPortalJourneyData = options.playerPortalJourneyData || readJsonFile(
    resolve(config.repoRoot, "runtime/data/journey-tags.json"),
    {}
  );
  const playerPortalSkillData = options.playerPortalSkillData || readJsonFile(
    resolve(config.repoRoot, "runtime/data/admin-skill-modules.json"),
    []
  );
  const now = options.now || (() => Date.now());
  const random = options.random || Math.random;
  const identityPath = options.identityPath || resolve(config.secretsDir, "public-directory.json");
  const statusPath = options.statusPath || resolve(config.generatedDir, "public-directory-status.json");
  const baseUrl = String(
    options.baseUrl ||
    process.env.DUNE_PUBLIC_DIRECTORY_URL ||
    DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
  const presenceBaseUrl = String(
    options.presenceBaseUrl ||
    process.env.DUNE_SERVER_PRESENCE_URL ||
    baseUrl.replace(/\/servers$/, "/server-presence")
  ).replace(/\/+$/, "");
  const claimBaseUrl = String(
    options.claimBaseUrl ||
    process.env.DUNE_PUBLIC_DIRECTORY_CLAIM_URL ||
    baseUrl
  ).replace(/\/+$/, "");

  let timer = null;
  let running = false;
  let stopped = false;
  let failureCount = 0;
  let state = readStatus(statusPath);
  let lastPlayerPortalUploadAt = 0;
  let lastPlayerPortalRequestSignature = "";
  let playerPortalFailures = 0;
  let playerPortalRetryNotBefore = 0;
  let playerPortalFailedSignature = "";
  let playerPortalPending = null;
  const writePortalDiagnostic = options.writeDiagnostic || writeDiagnostic;
  const portalLogState = new Map();

  // One line per event (and failure kind) per interval, with a count of the lines
  // held back. A line the writer drops does not use up the interval. Records are
  // built from fixed fields only: sizes, counts, status and timings.
  function portalLog(event, fields) {
    try {
      const at = now();
      const key = fields.kind ? `${event}:${fields.kind}:${fields.httpStatus ?? ""}` : event;
      const entry = portalLogState.get(key) || { last: -Infinity, suppressed: 0 };
      portalLogState.set(key, entry);
      if (at - entry.last < PLAYER_PORTAL_LOG_INTERVAL_MS) {
        entry.suppressed += 1;
        return false;
      }
      const record = { at: new Date(at).toISOString(), event, ...fields };
      if (entry.suppressed) record.suppressed = entry.suppressed;
      if (writePortalDiagnostic(record) === false) return false;
      entry.last = at;
      entry.suppressed = 0;
      return true;
    } catch {
      return false;
    }
  }

  function resetPlayerPortalFailureState() {
    playerPortalFailures = 0;
    playerPortalRetryNotBefore = 0;
    playerPortalFailedSignature = "";
    playerPortalPending = null;
  }

  // Failure bookkeeping for the player snapshot block: a growing wait before the
  // next attempt (30 s, 60 s, 2 min, 4 min, then 5 min), the accounts that still
  // need uploading, and one log record.
  function recordPlayerPortalFailure(signature, pendingHashes, phase, classified, ms) {
    playerPortalFailures += 1;
    const retryMs = Math.min(PLAYER_PORTAL_RETRY_MAX_MS, PLAYER_PORTAL_RETRY_BASE_MS * (2 ** Math.min(playerPortalFailures - 1, 4)));
    playerPortalFailedSignature = signature;
    playerPortalPending = pendingHashes && pendingHashes.size ? pendingHashes : null;
    playerPortalRetryNotBefore = now() + retryMs;
    portalLog("player_portal.upload.failed", {
      phase,
      ...classified,
      ms,
      consecutiveFailures: playerPortalFailures,
      retryInSeconds: Math.round(retryMs / 1000)
    });
  }
  let lastPlayerPortalMapUploadAt = 0;
  let lastMembershipUploadAt = 0;
  let lastMembershipRequestSignature = "";

  function start() {
    if (stopped || timer) return;
    schedule(5000 + Math.floor(random() * 10000));
  }

  function stop() {
    stopped = true;
    if (timer) clearTimeoutFn(timer);
    timer = null;
  }

  async function tick() {
    if (stopped || running) return;
    if (timer) clearTimeoutFn(timer);
    running = true;
    timer = null;
    try {
      const settings = readDirectorySettings(config.repoRoot);
      if (!settings.enabled || settings.mode !== "public") {
        await removeRemoteListing(settings);
        const identity = readIdentity(identityPath);
        if (settings.anonymousCountEnabled) {
          await reportAnonymousPresence(settings, identity || getOrCreateIdentity(identityPath));
        } else if (identity) {
          await removeRemotePresence(identity);
        }
        failureCount = 0;
        schedule(DEFAULT_HEARTBEAT_SECONDS * 1000);
        return;
      }

      const identity = getOrCreateIdentity(identityPath);
      const snapshot = await collectDirectorySnapshot(config, getDb(), settings, {
        running: await getBattlegroupRunning(),
        lastConfirmedCapacity: state.lastConfirmedCapacity,
        lastConfirmedSietches: state.lastConfirmedSietches,
        recoverRunningDirectorCapacity: options.recoverRunningDirectorCapacity
      });
      const payload = buildHeartbeatPayload(identity, snapshot);
      const attemptedAt = new Date(now()).toISOString();
      writeState({
        enabled: true,
        mode: settings.mode,
        state: "reporting",
        serverId: identity.serverId,
        remoteListed: Boolean(state.remoteListed),
        lastAttemptAt: attemptedAt,
        lastSuccessAt: state.lastSuccessAt || null,
        nextHeartbeatAt: null,
        error: null,
        listingClaimed: state.listingClaimed === true,
        lastConfirmedCapacity: snapshot.capacityConfirmed
          ? snapshot.capacity
          : state.lastConfirmedCapacity,
        lastConfirmedSietches: snapshot.sietchesConfirmed
          ? snapshot.sietches
          : state.lastConfirmedSietches
      });

      const receipt = await requestJson(fetchImpl, `${baseUrl}/heartbeat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      let listingClaimed = typeof receipt.listingClaimed === "boolean"
        ? receipt.listingClaimed
        : state.listingClaimed === true;
      let playerPortalStatus = null;
      try {
        const claimStatus = await requestJson(fetchImpl, `${claimBaseUrl}/${encodeURIComponent(identity.serverId)}/claim-status`, {
          method: "GET",
          headers: { authorization: `Bearer ${identity.secret}` }
        });
        listingClaimed = claimStatus.claimed === true;
        playerPortalStatus = claimStatus;
      } catch {
        // Claim status is optional while the directory service is being upgraded.
      }
      if (playerPortalStatus?.playerPortalEnabled === true && Array.isArray(playerPortalStatus.requestedAccountHashes)) {
        const requested = playerPortalStatus.requestedAccountHashes
          .map((value) => String(value || "").toLowerCase())
          .filter((value) => /^[0-9a-f]{64}$/.test(value))
          .slice(0, 25)
          .sort();
        const signature = requested.join(",");
        if (!requested.length) resetPlayerPortalFailureState();
        const portalBackingOff = signature === playerPortalFailedSignature && now() < playerPortalRetryNotBefore;
        if (requested.length && !portalBackingOff && (signature !== lastPlayerPortalRequestSignature || now() - lastPlayerPortalUploadAt >= 60_000)) {
          let portalPhase = "collect";
          const portalStartedAt = now();
          try {
            let marketSnapshot = null;
            try {
              marketSnapshot = await collectPlayerPortalMarketSnapshot(getDb());
            } catch {
              // Market details are optional; core player snapshots must still
              // upload if the local Market Bot configuration is unavailable.
            }
            const observedAt = new Date(now()).toISOString();
            const limits = playerPortalLimits(playerPortalStatus.playerPortalLimits);
            const context = await buildPlayerPortalContext(snapshot);
            const portalContext = limits.advertised ? { ...context, snapshotBytes: limits.snapshotBytes } : context;
            if (playerPortalStatus.playerPortalMapEnabled !== false && now() - lastPlayerPortalMapUploadAt >= 60_000) {
              try {
                const mapSnapshot = await collectPlayerPortalMapSnapshot(getDb(), {
                  allowedTypes: Array.isArray(playerPortalStatus.playerPortalMapLayers)
                    ? playerPortalStatus.playerPortalMapLayers
                    : undefined
                });
                const result = await requestJson(fetchImpl, `${claimBaseUrl}/${encodeURIComponent(identity.serverId)}/player-portal/map-snapshot`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${identity.secret}`,
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({ observedAt, map: mapSnapshot })
                });
                if (result?.stored === true) lastPlayerPortalMapUploadAt = now();
              } catch {
                // Compatibility with directory services that do not yet
                // support the read-only Player Portal map snapshot.
              }
            }
            const snapshots = await collectPlayerPortalSnapshots(
              getDb(),
              requested,
              playerPortalJourneyData,
              playerPortalSkillData,
              marketSnapshot,
              portalContext
            );
            let marketOverviewStoredSeparately = false;
            if (marketSnapshot?.overview && typeof marketSnapshot.overview === "object") {
              try {
                const result = await requestJson(fetchImpl, `${claimBaseUrl}/${encodeURIComponent(identity.serverId)}/player-portal/market-snapshot`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${identity.secret}`,
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({ observedAt, exchangeOverview: marketSnapshot.overview })
                });
                marketOverviewStoredSeparately = result?.stored === true;
              } catch {
                // Compatibility with private directory services that have not
                // added the server-level market snapshot endpoint yet.
              }
            }
            const privateSnapshots = marketOverviewStoredSeparately
              ? snapshots.map((snapshot) => {
                  if (!snapshot?.data || typeof snapshot.data !== "object") return snapshot;
                  const { exchangeOverview: _serverOverview, ...privateData } = snapshot.data;
                  return { ...snapshot, data: privateData };
                })
              : snapshots;
            // Keep each account intact and report data too large for the portal.
            portalPhase = "size";
            const outgoing = [];
            const snapshotBytes = new Map();
            let accounts = 0, withheld = 0, unmeasurable = 0, largestBytes = 0;
            for (const candidate of Array.isArray(privateSnapshots) ? privateSnapshots : []) {
              accounts += 1;
              let bytes;
              let requestBytes;
              try {
                bytes = Buffer.byteLength(JSON.stringify(candidate?.data ?? {}));
                requestBytes = Buffer.byteLength(JSON.stringify({ observedAt, snapshots: [candidate] }));
              } catch {
                unmeasurable += 1;
              }
              if (requestBytes === undefined || bytes > limits.snapshotBytes || requestBytes > limits.requestBytes ||
                  (limits.advertised && candidate?.data?.storage?.truncated === true)) {
                withheld += 1;
                largestBytes = Math.max(largestBytes, bytes || 0);
                if (limits.advertised && requestBytes !== undefined && candidate?.accountHash) {
                  outgoing.push({ accountHash: candidate.accountHash, failure: "snapshot_too_large" });
                }
                continue;
              }
              snapshotBytes.set(candidate, bytes);
              outgoing.push(candidate);
            }
            if (withheld) {
              portalLog("player_portal.snapshot.too_large", {
                accounts, withheld, unmeasurable, largestBytes, maxBytes: limits.snapshotBytes
              });
            }

            // After a partial failure only the accounts that were not stored are
            // sent again. The upload as a whole has a time budget so a hung portal
            // cannot hold the heartbeat for batches x timeout.
            portalPhase = "snapshot";
            const retryOnly = signature === playerPortalFailedSignature && playerPortalPending ? playerPortalPending : null;
            const toSend = retryOnly ? outgoing.filter((item) => retryOnly.has(item?.accountHash)) : outgoing;
            const uploadStartedAt = now();
            const failedHashes = new Set();
            let firstFailure = null;
            let stopUploading = false;
            for (const batch of playerPortalSnapshotBatches(toSend, observedAt, limits.requestBytes)) {
              if (!stopUploading && now() - uploadStartedAt >= PLAYER_PORTAL_UPLOAD_BUDGET_MS) {
                stopUploading = true;
                firstFailure = firstFailure || { budget: true, ms: Math.max(0, now() - uploadStartedAt) };
              }
              if (stopUploading) {
                for (const item of batch) failedHashes.add(item?.accountHash);
                continue;
              }
              const requestBody = JSON.stringify({ observedAt, snapshots: batch });
              const requestStartedAt = now();
              try {
                const result = await requestJson(fetchImpl, `${claimBaseUrl}/${encodeURIComponent(identity.serverId)}/player-portal/snapshot`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${identity.secret}`,
                    "content-type": "application/json"
                  },
                  body: requestBody,
                  timeoutMs: PLAYER_PORTAL_SNAPSHOT_TIMEOUT_MS
                });
                // The hosted portal answers 200 even when it keeps nothing. Only a
                // real integer count below what was sent is a discard; a missing or
                // differently typed `stored` is unknown, not a failure.
                const expected = batch.filter((item) => item?.found !== false && !item?.failure).length;
                const stored = result?.stored;
                if (Number.isSafeInteger(stored) && stored >= 0 && stored < expected) {
                  portalLog("player_portal.upload.discarded", {
                    batchSnapshots: batch.length,
                    expected,
                    stored,
                    requestBytes: Buffer.byteLength(requestBody),
                    largestSnapshotBytes: Math.max(0, ...batch.map((item) => snapshotBytes.get(item) || 0)),
                    ms: Math.max(0, now() - requestStartedAt)
                  });
                }
              } catch (error) {
                firstFailure = firstFailure || { error, ms: Math.max(0, now() - requestStartedAt) };
                for (const item of batch) failedHashes.add(item?.accountHash);
                // A failure that will repeat for every batch (timeout, network,
                // rate limit, authorization, server error) ends this upload; a
                // failure of one request (for example HTTP 413) does not.
                if (playerPortalFailureStopsUpload(error)) stopUploading = true;
              }
            }
            if (firstFailure) {
              recordPlayerPortalFailure(signature, retryOnly ? null : failedHashes, "snapshot", firstFailure.budget ? { kind: "budget", timedOut: false } : classifyPortalError(firstFailure.error, "snapshot"), firstFailure.ms);
            } else {
              resetPlayerPortalFailureState();
              lastPlayerPortalUploadAt = now();
              lastPlayerPortalRequestSignature = signature;
            }
          } catch (error) {
            // Private portal sync must never interrupt the public heartbeat. The
            // log carries the failure kind and class only, never message text,
            // which can echo database values or identifiers.
            recordPlayerPortalFailure(signature, null, portalPhase, classifyPortalError(error, portalPhase), Math.max(0, now() - portalStartedAt));
          }
        }
      } else {
        lastPlayerPortalRequestSignature = "";
        resetPlayerPortalFailureState();
      }
      if (playerPortalStatus?.playerPortalEnabled === true
        && Array.isArray(playerPortalStatus.requestedMembershipHashes)) {
        const requestedMemberships = playerPortalStatus.requestedMembershipHashes
          .map((value) => String(value || "").toLowerCase())
          .filter((value) => /^[0-9a-f]{64}$/.test(value))
          .slice(0, 250)
          .sort();
        const membershipSignature = requestedMemberships.join(",");
        if (requestedMemberships.length && (
          membershipSignature !== lastMembershipRequestSignature
          || now() - lastMembershipUploadAt >= 60_000
        )) {
          try {
            const memberships = await collectPlayerServerMemberships(getDb(), requestedMemberships);
            await requestJson(fetchImpl, `${claimBaseUrl}/${encodeURIComponent(identity.serverId)}/player-membership/snapshot`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${identity.secret}`,
                "content-type": "application/json"
              },
              body: JSON.stringify({
                observedAt: new Date(now()).toISOString(),
                memberships
              })
            });
            lastMembershipUploadAt = now();
            lastMembershipRequestSignature = membershipSignature;
          } catch {
            // Membership discovery is optional and must not interrupt the public heartbeat.
          }
        }
      } else {
        lastMembershipRequestSignature = "";
      }
      const heartbeatSeconds = clampInteger(
        receipt.nextHeartbeatSeconds,
        30,
        15 * 60,
        DEFAULT_HEARTBEAT_SECONDS
      );
      const probe = normalizeProbeReceipt(receipt.probe);
      let probeState = probe?.signalingUrl ? "starting" : "unavailable";
      let probeError = null;
      try {
        if (probe?.signalingUrl) {
          await reconcileProbe({
            enabled: true,
            signalingUrl: probe.signalingUrl,
            serverId: identity.serverId,
            secret: identity.secret
          });
        } else if (state.probeEndpoint) {
          await reconcileProbe({ enabled: false });
        }
        probeState = probe?.signalingUrl ? "started" : "unavailable";
      } catch (error) {
        probeState = "error";
        probeError = safeError(error);
      }
      failureCount = 0;
      writeState({
        enabled: true,
        mode: settings.mode,
        state: !snapshot.running ? "offline" : snapshot.ready ? "online" : "degraded",
        serverId: identity.serverId,
        remoteListed: true,
        lastAttemptAt: attemptedAt,
        lastSuccessAt: new Date(now()).toISOString(),
        nextHeartbeatAt: new Date(now() + heartbeatSeconds * 1000).toISOString(),
        error: null,
        listingClaimed,
        probeEndpoint: probe?.signalingUrl || null,
        probeState,
        probeError,
        lastConfirmedCapacity: snapshot.capacityConfirmed
          ? snapshot.capacity
          : state.lastConfirmedCapacity,
        lastConfirmedSietches: snapshot.sietchesConfirmed
          ? snapshot.sietches
          : state.lastConfirmedSietches
      });
      schedule(heartbeatSeconds * 1000);
    } catch (error) {
      failureCount += 1;
      const delaySeconds = Math.min(
        MAX_BACKOFF_SECONDS,
        DEFAULT_HEARTBEAT_SECONDS * (2 ** Math.min(failureCount - 1, 4))
      );
      writeState({
        ...state,
        enabled: true,
        state: "error",
        lastAttemptAt: new Date(now()).toISOString(),
        nextHeartbeatAt: new Date(now() + delaySeconds * 1000).toISOString(),
        error: safeError(error)
      });
      schedule(delaySeconds * 1000);
    } finally {
      running = false;
    }
  }

  async function removeRemoteListing(settings) {
    const identity = readIdentity(identityPath);
    const shouldDelete = identity && state.remoteListed !== false;
    if (shouldDelete) {
      await requestJson(fetchImpl, `${baseUrl}/${encodeURIComponent(identity.serverId)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${identity.secret}` }
      });
    }
    if (state.probeEndpoint) {
      try {
        await reconcileProbe({ enabled: false, endpoint: null });
      } catch {
        // Listing removal must not fail because local probe cleanup encountered an issue.
      }
    }
    writeState({
      enabled: settings.enabled,
      mode: settings.mode,
      state: settings.enabled ? "local-only" : "disabled",
      serverId: identity?.serverId || null,
      remoteListed: false,
      lastAttemptAt: shouldDelete ? new Date(now()).toISOString() : state.lastAttemptAt || null,
      lastSuccessAt: state.lastSuccessAt || null,
      nextHeartbeatAt: null,
      error: null,
      probeEndpoint: null,
      probeState: "disabled",
      probeError: null,
      lastConfirmedCapacity: state.lastConfirmedCapacity,
      lastConfirmedSietches: state.lastConfirmedSietches
    });
  }

  async function reportAnonymousPresence(settings, identity) {
    const attemptedAt = new Date(now()).toISOString();
    const receipt = await requestJson(fetchImpl, `${presenceBaseUrl}/heartbeat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        serverId: identity.serverId,
        secret: identity.secret,
        installationKey: readDirectoryInstallationKey(config.repoRoot) || undefined,
        visibility: settings.mode === "public" ? "unlisted_public" : "local",
        running: await getBattlegroupRunning(),
        version: readGameBuild(config.repoRoot) || undefined
      })
    });
    const heartbeatSeconds = clampInteger(
      receipt.nextHeartbeatSeconds,
      30,
      15 * 60,
      DEFAULT_HEARTBEAT_SECONDS
    );
    writeState({
      ...state,
      enabled: settings.enabled,
      mode: settings.mode,
      state: "anonymous-reporting",
      serverId: identity.serverId,
      remoteListed: false,
      lastAttemptAt: attemptedAt,
      lastSuccessAt: attemptedAt,
      nextHeartbeatAt: new Date(now() + heartbeatSeconds * 1000).toISOString(),
      error: null
    });
  }

  async function removeRemotePresence(identity) {
    const response = await fetchImpl(`${presenceBaseUrl}/${encodeURIComponent(identity.serverId)}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${identity.secret}` }
    });
    if (!response.ok && response.status !== 404) {
      throw new Error(`Directory presence removal failed with HTTP ${response.status}.`);
    }
  }

  async function verifyClaim(code) {
    const identity = readIdentity(identityPath);
    if (!identity) throw new Error("Public server identity is not available yet.");
    const normalizedCode = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
    if (normalizedCode.length !== 12) throw new Error("Enter the 12-character claim code from DuneDocker.app.");
    const result = await requestJson(fetchImpl, `${claimBaseUrl}/${encodeURIComponent(identity.serverId)}/verify-claim`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${identity.secret}`
      },
      body: JSON.stringify({ code: normalizedCode })
    });
    writeState({ ...state, listingClaimed: true });
    return result;
  }

  function schedule(delayMs) {
    if (stopped) return;
    if (timer) clearTimeoutFn(timer);
    timer = setTimeoutFn(() => {
      void tick();
    }, Math.max(0, delayMs));
    timer?.unref?.();
  }

  function writeState(next) {
    state = {
      updatedAt: new Date(now()).toISOString(),
      ...next
    };
    writeJsonAtomic(statusPath, state, 0o600);
  }

  return {
    start,
    stop,
    tick,
    verifyClaim,
    publicState: () => ({ ...state })
  };
}

export function playerPortalSnapshotBatches(snapshots, observedAt, maxBytes = 900 * 1024) {
  const batches = [];
  let batch = [];
  for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
    const candidate = [...batch, snapshot];
    const bytes = Buffer.byteLength(JSON.stringify({ observedAt, snapshots: candidate }));
    if (batch.length && bytes > maxBytes) {
      batches.push(batch);
      batch = [snapshot];
    } else {
      batch = candidate;
    }
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export function readDirectorySettings(repoRoot, env = process.env) {
  const fileEnv = readEnvFile(resolve(repoRoot, ".env"));
  const rawEnabled = firstValue(fileEnv.DUNE_PUBLIC_DIRECTORY_ENABLED, env.DUNE_PUBLIC_DIRECTORY_ENABLED);
  const rawAnonymousCountEnabled = firstValue(
    fileEnv.DUNE_ANONYMOUS_SERVER_COUNT_ENABLED,
    env.DUNE_ANONYMOUS_SERVER_COUNT_ENABLED
  );
  const mode = String(firstValue(fileEnv.SERVER_IP_MODE, env.SERVER_IP_MODE, "local")).trim().toLowerCase();
  const discordInvite = normalizeDiscordInvite(firstValue(
    fileEnv.DUNE_PUBLIC_DIRECTORY_DISCORD_INVITE,
    env.DUNE_PUBLIC_DIRECTORY_DISCORD_INVITE,
    ""
  ));
  return {
    enabled: rawEnabled === undefined ? true : !/^(0|false|no|off|disabled)$/i.test(String(rawEnabled).trim()),
    anonymousCountEnabled: rawAnonymousCountEnabled === undefined
      ? true
      : !/^(0|false|no|off|disabled)$/i.test(String(rawAnonymousCountEnabled).trim()),
    mode,
    title: cleanText(firstValue(fileEnv.SERVER_TITLE, env.SERVER_TITLE, ""), 120),
    region: normalizeRegion(firstValue(fileEnv.SERVER_REGION, env.SERVER_REGION, "")),
    discordInvite: discordInvite || ""
  };
}

export async function collectDirectorySnapshot(
  config,
  db,
  settings = readDirectorySettings(config.repoRoot),
  options = {}
) {
  const version = readGameBuild(config.repoRoot);
  const installationKey = readDirectoryInstallationKey(config.repoRoot);
  const previousInstallationKey = readPreviousDirectoryInstallationKey(config.repoRoot, installationKey);
  if (!settings.title) throw new Error("Public directory reporting requires SERVER_TITLE.");
  if (!SUPPORTED_REGIONS.has(settings.region)) {
    throw new Error(`Public directory reporting does not support region: ${settings.region || "unknown"}.`);
  }
  if (!version) throw new Error("Public directory reporting is waiting for a detected game build.");

  const running = options.running !== false;
  let playersOnline = 0;
  let ready = false;
  let sietches = readConfiguredSietches(config.repoRoot);
  let sietchesConfirmed = Number.isInteger(sietches) && sietches > 0;

  if (running && db) {
    try {
      const hasFarms = await duneDb.tableExists(db, "farm_state");
      const hasPartitions = await duneDb.tableExists(db, "world_partition");
      const hasPlayers = await duneDb.tableExists(db, "player_state");
      let farmPlayers = 0;
      let playerRows = 0;

      if (hasFarms) {
        const result = await db.query(`
          select coalesce(sum(coalesce(connected_players, 0))
            filter (where coalesce(alive, false)), 0)::int as players
          from dune.farm_state`);
        farmPlayers = Number(result.rows?.[0]?.players || 0);
      }
      if (hasPlayers) {
        const result = await db.query(`
          select count(*)::int as players
          from dune.player_state
          where coalesce(online_status::text, '') = 'Online'`);
        playerRows = Number(result.rows?.[0]?.players || 0);
      }
      if (hasFarms && hasPartitions) {
        const result = await db.query(`
          select count(*)::int as ready_maps
          from (
            select lower(wp.map) as map
            from dune.world_partition wp
            join dune.farm_state fs on fs.server_id = wp.server_id
            where lower(wp.map) in ('survival_1', 'overmap')
              and coalesce(fs.alive, false)
              and coalesce(fs.ready, false)
            group by lower(wp.map)
          ) core_maps`);
        ready = Number(result.rows?.[0]?.ready_maps || 0) === 2;
      }
      if (!sietches && hasPartitions) {
        const result = await db.query(`
          select count(*)::int as sietches
          from dune.world_partition
          where lower(map) = 'survival_1'`);
        sietches = Number(result.rows?.[0]?.sietches || 0);
        sietchesConfirmed = Number.isInteger(sietches) && sietches > 0;
      }
      playersOnline = Math.max(farmPlayers, playerRows);
    } catch {
      ready = false;
      playersOnline = 0;
    }
  }

  if (!sietchesConfirmed) {
    const cachedSietches = Number(options.lastConfirmedSietches);
    if (Number.isInteger(cachedSietches) && cachedSietches > 0 && cachedSietches <= 1000) {
      sietches = cachedSietches;
    } else {
      throw new Error("Public directory reporting is waiting for a confirmed Sietch count.");
    }
  }

  let configuredCapacity = readConfiguredCapacity(config.repoRoot, sietches);
  if (configuredCapacity === null && running) {
    const recoverCapacity = options.recoverRunningDirectorCapacity || recoverRunningDirectorCapacity;
    try {
      configuredCapacity = await recoverCapacity(config.repoRoot, sietches);
    } catch {
      configuredCapacity = null;
    }
  }
  const capacityConfirmed = configuredCapacity !== null && sietchesConfirmed;
  let capacity = configuredCapacity;
  if (capacity === null) {
    const cachedCapacity = Number(options.lastConfirmedCapacity);
    if (Number.isInteger(cachedCapacity) && cachedCapacity > 0 && cachedCapacity <= 10000) {
      capacity = cachedCapacity;
    } else {
      throw new Error("Public directory reporting is waiting for a confirmed player capacity.");
    }
  }
  const publicMetadata = await collectPublicMetadata(config.repoRoot, db);
  return {
    name: settings.title,
    region: settings.region,
    running,
    ready,
    playersOnline: Math.min(Math.max(0, playersOnline), capacity),
    capacity,
    capacityConfirmed,
    version,
    installationKey,
    previousInstallationKey,
    sietches: clampInteger(sietches, 0, 1000, 0),
    sietchesConfirmed,
    discordInvite: settings.discordInvite || "",
    publicMetadata
  };
}

export function buildHeartbeatPayload(identity, snapshot) {
  const payload = {
    serverId: identity.serverId,
    secret: identity.secret,
    publicMode: true,
    name: snapshot.name,
    region: snapshot.region,
    running: Boolean(snapshot.running),
    ready: Boolean(snapshot.ready),
    playersOnline: snapshot.playersOnline,
    capacity: snapshot.capacity,
    version: snapshot.version,
    sietches: snapshot.sietches,
    discordInvite: snapshot.discordInvite || "",
    publicMetadata: snapshot.publicMetadata || {},
    personalizedPingEnabled: true
  };
  if (snapshot.installationKey) payload.installationKey = snapshot.installationKey;
  if (snapshot.previousInstallationKey) payload.previousInstallationKey = snapshot.previousInstallationKey;
  return payload;
}

export async function collectPublicMetadata(repoRoot, db) {
  const modifierMetadata = readPublicModifierMetadata(resolve(repoRoot, "runtime/generated/gameplay-profile.ini"), { repoRoot });
  const transfer = readCharacterTransferSettings({ repoRoot }).settings;
  const transfers = {
    incomingPolicy: transfer.IncomingCharacterTransfers,
    outgoingAllowed: transfer.AcceptOutgoingCharacterTransfers === true,
    freeFrom: transfer.FreeToTransferCharactersFrom === true,
    freeTo: transfer.FreeToTransferCharactersTo === true,
    worldClosed: transfer.ForceIsWorldClosed === true,
    worldClosingSoon: transfer.ForceIsWorldClosingSoon === true
  };
  let progression = { characters: 0, averageLevel: 0, highestLevel: 0 };
  if (db) {
    try {
      const result = await duneDb.addonLeadershipPlayers(db);
      const levels = (result.rows || []).map((row) => Number(row.level) || 0);
      if (result?.capabilities?.players) {
        progression = {
          characters: levels.length,
          averageLevel: levels.length ? Math.round(levels.reduce((sum, level) => sum + level, 0) / levels.length) : 0,
          highestLevel: levels.length ? Math.max(...levels) : 0
        };
      }
    } catch {
      // Public directory reporting must remain healthy if progression is unavailable.
    }
  }
  return { ...modifierMetadata, progression, transfers };
}

export function readPublicModifiers(path) {
  return readPublicModifierMetadata(path).modifiers;
}

// The public directory reads the saved profile directly, before usersettings
// has had a chance to migrate it. Resolve conflicts before filtering defaults.
const CORIOLIS_SECTIONS = new Map([
  ["m_bCoriolisAutoSpawnEnabled", "/Script/DuneSandbox.CoriolisStormConfig"],
  ["m_bCoriolisTriggerShiftingSands", "/Script/DuneSandbox.CoriolisStormConfig"],
  ["m_bCoriolisDoesDamage", "/Script/DuneSandbox.CoriolisStormConfigMultiplayer"]
]);

function* publicModifierEntries(path) {
  const storm = new Map();
  let scope = publicModifierScope("");
  let gameScope = false;
  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("[") && line.endsWith("]")) {
      scope = publicModifierScope(line.slice(1, -1));
      gameScope = /^\[(Global|Map|Partition):/.test(line);
      continue;
    }
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const equals = line.indexOf("=");
    if (equals < 1) continue;
    const key = line.slice(0, equals).trim();
    const section = CORIOLIS_SECTIONS.get(key);
    const setting = PUBLIC_MODIFIER_SETTINGS.get(publicModifierKey(section || scope.section, key));
    if (!setting) continue;
    const value = line.slice(equals + 1).trim().replace(/^"|"$/g, "");
    if (!section) {
      yield { scope, setting, value };
      continue;
    }
    if (!gameScope) continue;
    const native = scope.section === section;
    if (!native && scope.section !== "/Script/DuneSandbox.SandStormConfig") continue;
    const id = JSON.stringify([scope.scope, scope.map, scope.partitionId, key]);
    if (native || !storm.get(id)?.native) storm.set(id, { scope, setting, value, native });
  }
  yield* storm.values();
}

export function readPublicModifierMetadata(path, { repoRoot = "" } = {}) {
  if (!existsSync(path)) return { modifiers: {}, modifierGroups: [] };
  const collected = new Map();
  const grouped = new Map();
  for (const { scope, setting, value } of publicModifierEntries(path)) {
    if (!value || publicModifierValuesEqual(value, setting.defaultValue, setting.format)) continue;
    const formatted = formatPublicModifierValue(value, setting.format);
    if (!formatted) continue;
    if (!collected.has(setting.label)) collected.set(setting.label, new Set());
    collected.get(setting.label).add(formatted);
    const groupKey = `${scope.scope}\0${scope.map}\0${scope.partitionId ?? ""}`;
    if (!grouped.has(groupKey)) grouped.set(groupKey, { ...scope, readings: new Map() });
    const readings = grouped.get(groupKey).readings;
    if (!readings.has(setting.label)) readings.set(setting.label, new Set());
    readings.get(setting.label).add(formatted);
  }
  const instanceNames = repoRoot ? readPublicInstanceNames(repoRoot) : { byPartition: new Map(), byDimension: new Map() };
  const modifiers = formatCollectedModifiers(collected);
  const modifierGroups = limitPublicModifierGroups([...grouped.values()]
    .map((group) => ({
      scope: group.scope,
      map: group.map,
      partitionId: group.partitionId,
      dimension: publicModifierGroupDimension(group, instanceNames),
      label: publicModifierGroupLabel(group, instanceNames),
      modifiers: formatCollectedModifiers(group.readings)
    }))
    .sort(comparePublicModifierGroups));
  return { modifiers, modifierGroups };
}

function publicModifier(section, key, label, defaultValue, format) {
  return [publicModifierKey(section, key), { label, defaultValue, format }];
}

function publicModifierKey(section, key) {
  return `${section}\u0000${key}`;
}

function publicModifierSection(header) {
  return publicModifierScope(header).section;
}

function publicModifierScope(header) {
  const parts = header.split(":");
  if (["Engine", "Global", "ServerCustomGlobal"].includes(parts[0])) return { scope: "global", map: "", partitionId: null, section: parts.slice(1).join(":") };
  if (["Map", "MapEngine", "ServerCustomMap"].includes(parts[0])) return { scope: "map", map: safePublicScopeText(parts[1], 80), partitionId: null, section: parts.slice(2).join(":") };
  if (["Partition", "PartitionEngine", "ServerCustomPartition"].includes(parts[0])) {
    const partitionId = Number(parts[2]);
    return { scope: "partition", map: safePublicScopeText(parts[1], 80), partitionId: Number.isInteger(partitionId) && partitionId >= 0 && partitionId <= 100000 ? partitionId : null, section: parts.slice(3).join(":") };
  }
  return { scope: "global", map: "", partitionId: null, section: "" };
}

function formatCollectedModifiers(collected) {
  return Object.fromEntries([...collected].map(([label, readings]) => {
    const values = [...readings];
    if (values.length === 1) return [label, values[0]];
    const visible = values.slice(0, 3).join(", ");
    return [label, `Varies: ${visible}${values.length > 3 ? ` +${values.length - 3}` : ""}`];
  }));
}

function limitPublicModifierGroups(groups, maxGroups = 48, maxModifiers = 240) {
  const limited = [];
  let remaining = maxModifiers;
  for (const group of groups.slice(0, maxGroups)) {
    const entries = Object.entries(group.modifiers).slice(0, remaining);
    if (!entries.length) continue;
    limited.push({ ...group, modifiers: Object.fromEntries(entries) });
    remaining -= entries.length;
    if (remaining <= 0) break;
  }
  return limited;
}

function readPublicInstanceNames(repoRoot) {
  const config = readJsonFile(resolve(repoRoot, "runtime/generated/sietch-config.json"), {});
  const byPartition = new Map();
  const byDimension = new Map();
  for (const [partitionIdValue, partition] of Object.entries(config?.partitions || {})) {
    const map = safePublicScopeText(partition?.map, 80);
    const partitionId = Number(partitionIdValue);
    const dimension = Number(partition?.dimension);
    const name = safePublicScopeText(partition?.display_name || partition?.label, 80);
    if (map && Number.isInteger(partitionId) && partitionId >= 0) byPartition.set(`${map}\0${partitionId}`, { name, dimension: Number.isInteger(dimension) && dimension >= 0 ? dimension : null });
  }
  for (const [mapValue, mapConfig] of Object.entries(config?.maps || {})) {
    const map = safePublicScopeText(mapValue, 80);
    for (const [dimensionValue, dimensionConfig] of Object.entries(mapConfig?.dimensions || {})) {
      const dimension = Number(dimensionValue);
      const name = safePublicScopeText(dimensionConfig?.display_name, 80);
      if (map && Number.isInteger(dimension) && dimension >= 0 && name) byDimension.set(`${map}\0${dimension}`, name);
    }
  }
  return { byPartition, byDimension };
}

function publicModifierGroupInstance(group, instanceNames) {
  return instanceNames.byPartition.get(`${group.map}\0${group.partitionId}`) || null;
}

function publicModifierGroupDimension(group, instanceNames) {
  return publicModifierGroupInstance(group, instanceNames)?.dimension ?? null;
}

function publicModifierGroupLabel(group, instanceNames) {
  if (group.scope === "global") return "Global";
  if (group.scope === "map") {
    if (group.map === "Survival_1") return "Hagga Basin — All Sietches";
    if (group.map === "DeepDesert_1") return "Deep Desert — All Partitions";
    return `${friendlyPublicMapName(group.map)} — All Partitions`;
  }
  const instance = publicModifierGroupInstance(group, instanceNames);
  const configured = instance?.name || (instance && instance.dimension !== null ? instanceNames.byDimension.get(`${group.map}\0${instance.dimension}`) : "");
  if (configured) return configured;
  if (group.map === "Survival_1") return `Sietch Partition ${group.partitionId}`;
  if (group.map === "DeepDesert_1") return `Deep Desert Partition ${group.partitionId}`;
  return `${friendlyPublicMapName(group.map)} Partition ${group.partitionId}`;
}

function comparePublicModifierGroups(left, right) {
  return publicModifierGroupOrder(left) - publicModifierGroupOrder(right)
    || String(left.map).localeCompare(String(right.map))
    || (Number(left.partitionId ?? -1) - Number(right.partitionId ?? -1))
    || left.label.localeCompare(right.label);
}

function publicModifierGroupOrder(group) {
  if (group.scope === "global") return 0;
  if (group.map === "Survival_1") return group.scope === "map" ? 10 : 11;
  if (group.map === "DeepDesert_1") return group.scope === "map" ? 20 : 21;
  return group.scope === "map" ? 30 : 31;
}

function friendlyPublicMapName(value) {
  const map = safePublicScopeText(value, 80);
  const aliases = { Overmap: "Overland", SH_Arrakeen: "Arrakeen", SH_HarkoVillage: "Harko Village" };
  return aliases[map] || map.replace(/^SH_/, "").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) || "Map";
}

function safePublicScopeText(value, limit) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, limit);
}

function publicModifierValuesEqual(value, defaultValue, format) {
  if (format === "boolean") {
    const left = modifierBoolean(value);
    const right = modifierBoolean(defaultValue);
    return left !== null && right !== null && left === right;
  }
  if (["multiplier", "number", "ratioPercent", "inverseRatioPercent", "percent", "duration", "hours", "days", "meters"].includes(format)) {
    const left = Number(value);
    const right = Number(defaultValue);
    return Number.isFinite(left) && Number.isFinite(right) && left === right;
  }
  return value.trim().toLowerCase() === defaultValue.trim().toLowerCase();
}

function formatPublicModifierValue(value, format) {
  if (format === "boolean") {
    const enabled = modifierBoolean(value);
    return enabled === null ? "" : enabled ? "Enabled" : "Disabled";
  }
  if (format === "text") return value.slice(0, 80);
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  const readable = number.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (format === "multiplier") return `${readable}x`;
  if (format === "ratioPercent") return `${(number * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  if (format === "inverseRatioPercent") {
    if (number < 0 || number > 1) return `${readable} (invalid; use 0–1)`;
    return `${((1 - number) * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  }
  if (format === "percent") return `${readable}%`;
  if (format === "duration") return formatPublicDuration(number);
  if (format === "hours") return formatPublicDuration(number * 3600);
  if (format === "days") return `${readable} ${number === 1 ? "day" : "days"}`;
  if (format === "meters") return `${readable} m`;
  return readable;
}

function modifierBoolean(value) {
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return null;
}

function formatPublicDuration(seconds) {
  if (seconds >= 86400 && seconds % 86400 === 0) return `${seconds / 86400} ${seconds === 86400 ? "day" : "days"}`;
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600} ${seconds === 3600 ? "hour" : "hours"}`;
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} ${seconds === 60 ? "minute" : "minutes"}`;
  return `${seconds.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${seconds === 1 ? "second" : "seconds"}`;
}

export function normalizeDiscordInvite(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (raw.length > 160) return null;
  try {
    const invite = new URL(raw);
    const hostname = invite.hostname.toLowerCase();
    if (
      invite.protocol !== "https:" ||
      invite.port ||
      invite.username ||
      invite.password ||
      invite.search ||
      invite.hash
    ) return null;
    const parts = invite.pathname.split("/").filter(Boolean);
    let code = "";
    if (hostname === "discord.gg" && parts.length === 1) {
      [code] = parts;
    } else if (
      (hostname === "discord.com" || hostname === "www.discord.com") &&
      parts.length === 2 &&
      parts[0].toLowerCase() === "invite"
    ) {
      code = parts[1];
    } else {
      return null;
    }
    if (!/^[A-Za-z0-9_-]{2,100}$/.test(code)) return null;
    return `https://discord.gg/${code}`;
  } catch {
    return null;
  }
}

export async function isBattlegroupRunning(getRunningContainers = runningContainerNames) {
  try {
    const running = new Set(await getRunningContainers());
    return [...BATTLEGROUP_CORE_CONTAINERS].some((name) => running.has(name));
  } catch {
    return false;
  }
}

export function getOrCreateIdentity(path) {
  const current = readIdentity(path);
  if (current) return current;
  const identity = {
    serverId: randomUUID(),
    secret: randomBytes(32).toString("base64url")
  };
  writeJsonAtomic(path, identity, 0o600);
  return identity;
}

async function runningContainerNames() {
  const output = await execFileOutput("docker", ["ps", "--format", "{{.Names}}"], {
    encoding: "utf8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "ignore"]
  });
  return output.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
}

export function readConfiguredCapacity(repoRoot, configuredSietches = readConfiguredSietches(repoRoot)) {
  const paths = [
    resolve(repoRoot, "runtime/director/config/director_config.ini"),
    resolve(repoRoot, "runtime/generated/director-capacity.ini")
  ];
  for (const path of paths) {
    try {
      const capacity = configuredCapacityFromText(readFileSync(path, "utf8"), configuredSietches);
      if (capacity !== null) return capacity;
    } catch {}
  }
  return null;
}

export async function recoverRunningDirectorCapacity(
  repoRoot,
  configuredSietches = readConfiguredSietches(repoRoot),
  runCommand = execFileOutput
) {
  const output = await runCommand("docker", [
    "exec",
    "dune-director",
    "awk",
    DIRECTOR_CAPACITY_AWK,
    DIRECTOR_CONFIG_PATH
  ], {
    encoding: "utf8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "ignore"]
  });
  const capacity = configuredCapacityFromText(output, configuredSietches);
  if (capacity === null) return null;

  writeTextAtomic(
    resolve(repoRoot, "runtime/generated/director-capacity.ini"),
    `${output.trim()}\n`,
    0o600
  );
  return capacity;
}

function configuredCapacityFromText(text, configuredSietches) {
  const lines = String(text || "").split(/\r?\n/);
  let section = "";
  let defaultCap = 60;
  let defaultUpdates = true;
  let sectionCap = null;
  let sectionUpdates = null;
  let total = 0;

  const flush = () => {
    if (!section || ["Server", "Battlegroup", "InstancingModes"].includes(section)) return;
    const updates = sectionUpdates ?? defaultUpdates;
    const cap = sectionCap ?? defaultCap;
    if (updates && Number.isInteger(cap) && cap > 0) {
      const dimensions = section.toLowerCase() === "survival_1"
        ? clampInteger(configuredSietches, 1, 1000, 1)
        : 1;
      total += cap * dimensions;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      flush();
      section = sectionMatch[1];
      sectionCap = null;
      sectionUpdates = null;
      continue;
    }
    const [key, rawValue] = line.split("=", 2);
    if (!rawValue) continue;
    const value = rawValue.trim();
    if (key === "PlayerHardCap") {
      const parsed = Number(value);
      if (section === "Server") defaultCap = parsed;
      else sectionCap = parsed;
    } else if (key === "ShouldUpdatePlayerCountOnFls") {
      const parsed = /^true$/i.test(value);
      if (section === "Server") defaultUpdates = parsed;
      else sectionUpdates = parsed;
    }
  }
  flush();
  return total > 0 ? clampInteger(total, 1, 10000, null) : null;
}

export function readGameBuild(repoRoot) {
  const env = readEnvFile(resolve(repoRoot, "runtime/generated/image-tags.env"));
  const tag = String(env.DUNE_WORLD_IMAGE_TAG || "").trim();
  const match = tag.match(/^([A-Za-z0-9._+]+?)(?:-\d+-shipping)?$/i);
  return match?.[1] || "";
}

export function readDirectoryInstallationKey(repoRoot) {
  const generated = readEnvFile(resolve(repoRoot, "runtime/generated/battlegroup.env"));
  const configured = readEnvFile(resolve(repoRoot, ".env"));
  const battlegroupId = String(firstValue(generated.BATTLEGROUP_ID, configured.BATTLEGROUP_ID, "")).trim();
  return directoryKeyForBattlegroup(battlegroupId);
}

export function readPreviousDirectoryInstallationKey(repoRoot, currentKey = readDirectoryInstallationKey(repoRoot)) {
  const restorePoint = readEnvFile(resolve(repoRoot, "runtime/generated/battlegroup-restore-point.env"));
  const previousKey = directoryKeyForBattlegroup(restorePoint.PREVIOUS_BATTLEGROUP_ID);
  const adoptedKey = directoryKeyForBattlegroup(restorePoint.ADOPTED_BATTLEGROUP_ID);
  return previousKey && adoptedKey === currentKey && previousKey !== currentKey ? previousKey : "";
}

function directoryKeyForBattlegroup(value) {
  const battlegroupId = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(battlegroupId) || /^(unknown|dune-docker)$/i.test(battlegroupId)) return "";
  return createHash("sha256")
    .update(`dunedocker-directory-installation-v1\0${battlegroupId}`)
    .digest("hex");
}

function readConfiguredSietches(repoRoot) {
  try {
    const value = JSON.parse(readFileSync(resolve(repoRoot, "runtime/generated/sietch-config.json"), "utf8"));
    const count = Number(value?.maps?.Survival_1?.active_dimensions);
    return Number.isInteger(count) && count > 0 && count <= 1000 ? count : null;
  } catch {
    return null;
  }
}

function normalizeRegion(value) {
  const raw = cleanText(value, 80).replace(/\s+Test$/i, "");
  for (const region of SUPPORTED_REGIONS) {
    if (region.toLowerCase() === raw.toLowerCase()) return region;
  }
  return raw;
}

function readEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    out[key] = unquoteEnv(line.slice(index + 1).trim());
  }
  return out;
}

function readJsonFile(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function readIdentity(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (!/^[0-9a-f-]{36}$/i.test(String(value?.serverId || ""))) return null;
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(String(value?.secret || ""))) return null;
    return { serverId: value.serverId, secret: value.secret };
  } catch {
    return null;
  }
}

function readStatus(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return {
      updatedAt: safeStatusText(value.updatedAt, 40),
      enabled: typeof value.enabled === "boolean" ? value.enabled : undefined,
      mode: safeStatusText(value.mode, 20),
      state: safeStatusText(value.state, 30),
      serverId: /^[0-9a-f-]{36}$/i.test(String(value.serverId || "")) ? value.serverId : null,
      remoteListed: typeof value.remoteListed === "boolean" ? value.remoteListed : undefined,
      listingClaimed: typeof value.listingClaimed === "boolean" ? value.listingClaimed : undefined,
      lastAttemptAt: safeStatusText(value.lastAttemptAt, 40),
      lastSuccessAt: safeStatusText(value.lastSuccessAt, 40),
      nextHeartbeatAt: safeStatusText(value.nextHeartbeatAt, 40),
      error: safeStatusText(value.error, 240),
      probeEndpoint: normalizeSignalingUrl(value.probeEndpoint),
      probeState: safeStatusText(value.probeState, 30),
      probeError: safeStatusText(value.probeError, 240),
      lastConfirmedCapacity: safeStatusInteger(value.lastConfirmedCapacity, 1, 10000),
      lastConfirmedSietches: safeStatusInteger(value.lastConfirmedSietches, 1, 1000)
    };
  } catch {
    return {};
  }
}

function normalizeProbeReceipt(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.mode !== "webrtc") return null;
  const signalingUrl = normalizeSignalingUrl(value.signalingUrl);
  return signalingUrl ? { mode: "webrtc", signalingUrl } : null;
}

function normalizeSignalingUrl(value) {
  try {
    const endpoint = new URL(String(value || "").trim());
    if (
      endpoint.protocol !== "https:" ||
      endpoint.hostname !== "dunedocker.app" ||
      endpoint.port ||
      endpoint.username ||
      endpoint.password ||
      endpoint.pathname !== "/api/v1/probes" ||
      endpoint.search ||
      endpoint.hash
    ) return null;
    return endpoint.href.replace(/\/$/, "");
  } catch {
    return null;
  }
}

export async function reconcilePublicProbe(repoRoot, probe, runCommand = execFileOutput) {
  const script = resolve(repoRoot, "runtime", "scripts", "public-probe.sh");
  if (!probe?.enabled) {
    await runCommand(script, ["stop"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 120000,
      stdio: ["ignore", "pipe", "pipe"]
    });
    return;
  }
  const signalingUrl = normalizeSignalingUrl(probe.signalingUrl);
  if (!signalingUrl) throw new Error("Public probe signaling URL is invalid.");
  if (!/^[0-9a-f-]{36}$/i.test(String(probe.serverId || ""))) {
    throw new Error("Public probe server identity is invalid.");
  }
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(String(probe.secret || ""))) {
    throw new Error("Public probe credential is invalid.");
  }
  writeProbeEnv(repoRoot, {
    signalingUrl,
    serverId: probe.serverId,
    secret: probe.secret
  });
  await runCommand(script, ["reconcile"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 120000,
    stdio: ["ignore", "pipe", "pipe"]
  });
}

function execFileOutput(file, args, options) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(file, args, { ...options, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        rejectPromise(error);
        return;
      }
      resolvePromise(stdout || "");
    });
  });
}

function writeProbeEnv(repoRoot, probe) {
  const path = resolve(repoRoot, "runtime", "generated", "public-probe.env");
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(tmp, [
    "DUNE_PUBLIC_PROBE_ENABLED=true",
    `DUNE_PUBLIC_PROBE_SERVER_ID=${probe.serverId}`,
    `DUNE_PUBLIC_PROBE_SECRET=${probe.secret}`,
    `DUNE_PUBLIC_PROBE_SIGNAL_URL=${probe.signalingUrl}`,
    ""
  ].join("\n"), { mode: 0o600 });
  renameSync(tmp, path);
  try { chmodSync(path, 0o600); } catch {}
}

// Turns a failure into fields that are safe to log: a kind, an HTTP status and
// an error class name. Never the message, which can echo values or identifiers.
const PORTAL_ERROR_CLASSES = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError", "AggregateError"]);

function portalErrorName(error) {
  try { return String(error?.name || ""); } catch { return ""; }
}

function portalHttpStatus(error) {
  try {
    const status = error?.httpStatus;
    return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
  } catch {
    return null;
  }
}

// Only a failure that will repeat for every remaining batch ends the upload.
function playerPortalFailureStopsUpload(error) {
  const name = portalErrorName(error);
  if (name === "AbortError" || name === "TimeoutError") return true;
  const status = portalHttpStatus(error);
  if (status === null) return true;
  return status === 401 || status === 403 || status === 429 || status >= 500;
}

// `phase` is where the failure happened. Network is only claimed for the upload
// itself: a TypeError while building snapshots is a programming or data error.
function classifyPortalError(error, phase = "snapshot") {
  const name = portalErrorName(error);
  if (name === "AbortError" || name === "TimeoutError") return { kind: "timeout", timedOut: true };
  const status = portalHttpStatus(error);
  if (status !== null) return { kind: "http", httpStatus: status, timedOut: false };
  const errorClass = PORTAL_ERROR_CLASSES.has(name) ? name : "Error";
  return { kind: phase === "snapshot" && errorClass === "TypeError" ? "network" : "other", errorClass, timedOut: false };
}

async function requestJson(fetchImpl, url, options) {
  if (typeof fetchImpl !== "function") throw new Error("Public directory HTTP client is unavailable.");
  const { timeoutMs, ...fetchOptions } = options || {};
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : REQUEST_TIMEOUT_MS);
  timeout.unref?.();
  try {
    const response = await fetchImpl(url, { ...fetchOptions, signal: controller.signal });
    const text = await response.text();
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch {}
    if (!response.ok) {
      const failure = new Error(`Public directory returned HTTP ${response.status}.`);
      failure.httpStatus = response.status;
      throw failure;
    }
    return body;
  } finally {
    clearTimeout(timeout);
  }
}

function writeJsonAtomic(path, value, mode) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode });
  chmodSync(temporaryPath, mode);
  renameSync(temporaryPath, path);
  try { chmodSync(path, mode); } catch {}
}

function writeTextAtomic(path, value, mode) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, value, { mode });
  chmodSync(temporaryPath, mode);
  renameSync(temporaryPath, path);
  try { chmodSync(path, mode); } catch {}
}

function clampInteger(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function cleanText(value, maxLength) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function safeStatusText(value, maxLength) {
  if (value === undefined || value === null) return null;
  return cleanText(value, maxLength) || null;
}

function safeStatusInteger(value, min, max) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : undefined;
}

function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && String(value).trim() !== "");
}

function safeError(error) {
  const message = String(error?.name === "AbortError" ? "Public directory request timed out." : error?.message || "Unexpected error.");
  return cleanText(message, 240);
}
