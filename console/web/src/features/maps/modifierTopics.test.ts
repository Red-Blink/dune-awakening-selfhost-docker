import { describe, expect, it } from "vitest";
import type { UserSettingField } from "../../api/maps";
import { MODIFIER_TOPICS, fieldCategory, groupFieldsByTopic, modifierTopicFor } from "./modifierTopics";

function field(overrides: Partial<UserSettingField>): UserSettingField {
  return { scope: "game", id: "x", section: null, key: null, default: "", type: "number", clientFile: "", category: "", description: "", ...overrides };
}

// Every category a live server's schema produced (December 2026), schema
// categories and section-derived ones alike.
const LIVE_CATEGORIES = [
  "Environment", "Gameplay Toggles", "Global", "Landsraad", "Loot", "Multipliers", "Sandstorm", "Sandworm", "Server Security", "Vehicles",
  "Augment Settings", "Building Settings", "Character Recustomizer", "Contracts", "Coriolis", "Dune Game Mode", "Dune Game State",
  "Dune Sandbox Game Mode Base", "Dune Vehicle Settings", "Encounters", "Faction Settings", "Flour Sand", "Guild Settings", "Hazards Settings",
  "Hydration", "Inventory System Settings", "Item Deterioration Constants", "Landsraad Settings", "Loot Settings", "Party Settings",
  "Patrol Ship Settings", "Patrol Ship Sub System", "Permission Settings", "Pvp Pve Settings", "Resource Location System",
  "Resource Node Spawner", "Respawn Settings", "Sand Storm Config", "Sandworm Settings", "Security Zones", "Spice Addiction", "Spice Fields",
  "Taxation Settings", "Taxi Service", "Tech Knowledge Settings",
  "Building", "Combat", "Crafting And Resources", "Death And Durability", "Progression", "Survival"
];

describe("modifier topics", () => {
  it("puts every live category into a named topic", () => {
    const unmapped = LIVE_CATEGORIES.filter((category) => modifierTopicFor(field({ category })) === "other");
    expect(unmapped).toEqual([]);
  });

  it("derives the category from the INI section when the schema has none", () => {
    const worm = field({ section: "/Script/DuneSandbox.SandwormSettings" });
    expect(fieldCategory(worm)).toBe("Sandworm Settings");
    expect(modifierTopicFor(worm)).toBe("worms");
    expect(modifierTopicFor(field({ section: "ConsoleVariables" }))).toBe("server");
  });

  it("keeps the shared and multiplayer storm overrides with the cycle controls", () => {
    for (const section of ["CoriolisSubsystem", "CoriolisStormConfig", "CoriolisStormConfigMultiplayer"]) {
      const setting = field({ section: "/Script/DuneSandbox." + section });
      expect(fieldCategory(setting)).toBe("Coriolis");
      expect(modifierTopicFor(setting)).toBe("storms");
    }
  });

  it("keeps a category it does not know under Other Settings instead of dropping it", () => {
    expect(modifierTopicFor(field({ category: "Brand New Category" }))).toBe("other");
  });

  it("groups in topic order, keeps schema order inside a topic, and skips empty topics", () => {
    const entries = [
      { field: field({ id: "xp", category: "Progression" }) },
      { field: field({ id: "worm_a", category: "Sandworm" }) },
      { field: field({ id: "new", category: "Brand New Category" }) },
      { field: field({ id: "worm_b", section: "/Script/DuneSandbox.SandwormSettings" }) }
    ];
    const groups = groupFieldsByTopic(entries);
    expect(groups.map((group) => group.topic)).toEqual(["worms", "progression", "other"]);
    expect(groups[0].entries.map((entry) => entry.field.id)).toEqual(["worm_a", "worm_b"]);
    expect(groups.at(-1)?.label).toBe(MODIFIER_TOPICS.at(-1)?.label);
  });
});
