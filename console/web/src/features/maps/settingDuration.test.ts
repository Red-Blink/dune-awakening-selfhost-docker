import { describe, expect, it } from "vitest";
import type { UserSettingField } from "../../api/maps";
import { formatSecondsDuration, isSecondsField } from "./settingDuration";

function field(overrides: Partial<UserSettingField>): UserSettingField {
  return { scope: "game", id: "x", section: null, key: null, default: "", type: "number", clientFile: "", category: "", description: "", ...overrides };
}

describe("seconds fields", () => {
  it("recognises settings named or documented in seconds (live schema examples)", () => {
    expect(isSecondsField(field({ id: "sandworm_invulnerability_on_exit", key: "Vehicle.SandwormInvulnerabilitySecondsOnExit" }))).toBe(true);
    expect(isSecondsField(field({ id: "criminal_score_lifetime_seconds", key: "m_CriminalScoreLifeTimeInSec" }))).toBe(true);
    expect(isSecondsField(field({ id: "contracts_tick_rate_seconds", key: "m_TickRateInSec", type: "integer" }))).toBe(true);
    expect(isSecondsField(field({ id: "coriolis_sandstorm_spawn_prevention_seconds", key: "m_CoriolisSandstormSpawnPreventionSeconds" }))).toBe(true);
    expect(isSecondsField(field({ id: "taxation_cycle_length_seconds", key: "m_TaxationCycleLengthSeconds", type: "integer" }))).toBe(true);
    expect(isSecondsField(field({ id: "deathstill_conversion_time_override", key: "Deathstill.ConversionTimeOverride", description: "Value is the length of the cycle in seconds." }))).toBe(true);
    expect(isSecondsField(field({ id: "staking_unit_extension_default_times", key: "m_StakingUnitExtensionDefaultTimes", description: "Cooldown in seconds for each of the ten horizontal Staking Unit extension levels." }))).toBe(true);
  });

  it("leaves out rates, other units and non-numbers", () => {
    expect(isSecondsField(field({ id: "walking_threat_per_sec", key: "WalkingThreatPerSec" }))).toBe(false);
    expect(isSecondsField(field({ id: "coriolis_spawn_warnings_duration_hours", key: "m_CoriolisSpawnWarningsDurationInHours" }))).toBe(false);
    expect(isSecondsField(field({ id: "base_backup_tool_time_restriction", key: "BaseBackupToolTimeRestriction", label: "Base Reconstruction Cooldown (Hours)" }))).toBe(false);
    expect(isSecondsField(field({ id: "seconds_label", type: "text" }))).toBe(false);
    expect(isSecondsField(field({ id: "damage_rate", description: "Damage dealt per second, in seconds of storm exposure." }))).toBe(false);
  });

  it("keeps a duration named in seconds even when its description mentions a rate", () => {
    // Keys here avoid digits: a key with letters and digits reads as an API key to the CI secret scan.
    expect(isSecondsField(field({ id: "dueling_start_delay_seconds", key: "m_DuelingStartDelayInSeconds", description: "Delay in seconds; damage ticks per second." }))).toBe(true);
  });
});

describe("formatSecondsDuration", () => {
  it("spells out days, hours, minutes and seconds, leaving zero parts out", () => {
    expect(formatSecondsDuration("900")).toBe("15 min");
    expect(formatSecondsDuration("7200.000000")).toBe("2 h");
    expect(formatSecondsDuration("1209600")).toBe("14 d");
    expect(formatSecondsDuration("32400")).toBe("9 h");
    expect(formatSecondsDuration("90061")).toBe("1 d 1 h 1 min 1 s");
    expect(formatSecondsDuration("604800")).toBe("7 d");
  });

  it("keeps the seconds' decimals instead of rounding them away", () => {
    expect(formatSecondsDuration("90.5")).toBe("1 min 30.5 s");
    expect(formatSecondsDuration("3600.000001")).toBe("1 h 0.000001 s");
  });

  it("shows nothing below a minute, for empty values or text", () => {
    expect(formatSecondsDuration("59.9")).toBe("");
    expect(formatSecondsDuration("")).toBe("");
    expect(formatSecondsDuration("abc")).toBe("");
    expect(formatSecondsDuration("-120")).toBe("−2 min");
  });
});
