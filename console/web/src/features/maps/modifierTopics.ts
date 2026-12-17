import type { UserSettingField } from "../../api/maps";
import { titleCaseWords } from "../players/playerAdminUtils";

// Gameplay topics for the Modifiers editor. The settings come from three
// files (UserEngine.ini, UserGame.ini, ServerCustomSettings.ini) whose split
// means nothing to an admin looking for "sandworm" or "XP", so the editor
// groups them by topic instead. Kept out of MapsPanel.tsx so the mapping is
// testable without rendering the panel.

export type ModifierTopicId = "worms" | "storms" | "vehicles" | "resources" | "combat" | "building" | "survival" | "progression" | "server" | "other";

export const MODIFIER_TOPICS: { id: ModifierTopicId; label: string }[] = [
  { id: "worms", label: "Sandworms" },
  { id: "storms", label: "Storms, Coriolis & Environment" },
  { id: "vehicles", label: "Vehicles & Travel" },
  { id: "resources", label: "Resources, Spice & Loot" },
  { id: "combat", label: "Combat, PvP & Encounters" },
  { id: "building", label: "Building, Bases & Taxes" },
  { id: "survival", label: "Survival, Death & Inventory" },
  { id: "progression", label: "Progression, Landsraad & Social" },
  { id: "server", label: "Server & Game Mode" },
  // Catch-all, so a category added to the schema later still shows up.
  { id: "other", label: "Other Settings" }
];

// Keys are the category names fieldCategory() produces: the schema's own
// category where it has one, otherwise one derived from the INI section.
const CATEGORY_TOPICS: Record<string, ModifierTopicId> = {
  "Sandworm": "worms",
  "Sandworm Settings": "worms",
  "Sandstorm": "storms",
  "Sand Storm Config": "storms",
  "Coriolis": "storms",
  "Hazards Settings": "storms",
  "Flour Sand": "storms",
  "Environment": "storms",
  "Vehicles": "vehicles",
  "Dune Vehicle Settings": "vehicles",
  "Taxi Service": "vehicles",
  "Patrol Ship Settings": "vehicles",
  "Patrol Ship Sub System": "vehicles",
  "Spice Fields": "resources",
  "Resource Location System": "resources",
  "Resource Node Spawner": "resources",
  "Crafting And Resources": "resources",
  "Loot": "resources",
  "Loot Settings": "resources",
  "Spice Addiction": "resources",
  "Multipliers": "resources",
  "Combat": "combat",
  "Pvp Pve Settings": "combat",
  "Security Zones": "combat",
  "Encounters": "combat",
  "Building": "building",
  "Building Settings": "building",
  "Permission Settings": "building",
  "Taxation Settings": "building",
  "Survival": "survival",
  "Hydration": "survival",
  "Death And Durability": "survival",
  "Respawn Settings": "survival",
  "Item Deterioration Constants": "survival",
  "Inventory System Settings": "survival",
  "Progression": "progression",
  "Contracts": "progression",
  "Augment Settings": "progression",
  "Tech Knowledge Settings": "progression",
  "Faction Settings": "progression",
  "Guild Settings": "progression",
  "Party Settings": "progression",
  "Landsraad": "progression",
  "Landsraad Settings": "progression",
  "Character Recustomizer": "progression",
  "Server Security": "server",
  "Global": "server",
  "Gameplay Toggles": "server",
  "Dune Game Mode": "server",
  "Dune Game State": "server",
  "Dune Sandbox Game Mode Base": "server"
};

// The PvP/PvE selectors the Combat Configuration notice explains. They sit
// under Combat whatever section or category they come with.
export const COMBAT_SETTING_IDS = ["partition_pvp_enabled", "partition_pve_enabled", "force_pvp_all_partitions", "legacy_pvp_enabled", "server_pve", "security_zones_enabled", "pvp_mode"];

export function settingsCategory(value: string) {
  const raw = value.replace(/^\/Script\/DuneSandbox\./, "").replace(/^\/Script\//, "").replace(/^\/DeteriorationSystem\./, "");
  const cleaned = raw.split(".").pop() || raw;
  if (cleaned === "ConsoleVariables") return "Global";
  if (cleaned === "CoriolisStormConfig" || cleaned === "CoriolisStormConfigMultiplayer") return "Coriolis";
  return titleCaseWords(cleaned.replace(/Subsystem$/, "").replace(/Settings$/, " Settings").replace(/Config$/, " Config").replace(/([a-z])([A-Z])/g, "$1 $2"));
}

export function fieldCategory(field: UserSettingField) {
  return field.category || settingsCategory(field.section || field.key || field.id);
}

export function modifierTopicFor(field: UserSettingField): ModifierTopicId {
  if (COMBAT_SETTING_IDS.includes(field.id)) return "combat";
  return CATEGORY_TOPICS[fieldCategory(field)] || "other";
}

export function modifierTopicLabel(id: string) {
  return MODIFIER_TOPICS.find((topic) => topic.id === id)?.label || "";
}

// Fields in topic order, each topic's fields in schema order. Topics without
// fields are left out.
export function groupFieldsByTopic<T extends { field: UserSettingField }>(entries: T[]): { topic: ModifierTopicId; label: string; entries: T[] }[] {
  return MODIFIER_TOPICS
    .map((topic) => ({ topic: topic.id, label: topic.label, entries: entries.filter((entry) => modifierTopicFor(entry.field) === topic.id) }))
    .filter((group) => group.entries.length > 0);
}
