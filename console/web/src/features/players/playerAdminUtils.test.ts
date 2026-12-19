import { describe, expect, it } from "vitest";
import { playerAdmin_bulkItemFailure, playerAdmin_friendlyFailure, playerAssignedFaction, splitInventoryByGroup } from "./playerAdminUtils";

describe("playerAssignedFaction", () => {
  it("resolves assigned factions without relying on display casing", () => {
    expect(playerAssignedFaction("atreides", true)).toEqual({ id: 1, name: "Atreides" });
    expect(playerAssignedFaction("HARKONNEN", true)).toEqual({ id: 2, name: "Harkonnen" });
    expect(playerAssignedFaction("Smuggler", true)).toEqual({ id: 4, name: "Smuggler" });
  });

  it("hides reputation controls for unassigned or unsupported factions", () => {
    expect(playerAssignedFaction("Atreides", false)).toBeNull();
    expect(playerAssignedFaction("Unassigned", true)).toBeNull();
    expect(playerAssignedFaction("Neutral", true)).toBeNull();
  });
});

describe("splitInventoryByGroup", () => {
  it("splits backpack (0), character (1), loadout (15), and schematics (30)", () => {
    const rows = [
      { id: 1, template_id: "WaterBottle_1", inventory_type: 0 },
      { id: 2, template_id: "Armor_Chest_T4", inventory_type: 1 },
      { id: 3, template_id: "DewReaper_1h_Tier6", inventory_type: 15 },
      { id: 4, template_id: "Schematic_UniqueScattergun", inventory_type: 30 },
      { id: 5, template_id: "Plasteel_Scrap", inventory_type: 0 }
    ];
    const { backpack, character, loadout, schematics } = splitInventoryByGroup(rows);
    expect(backpack.map((row) => row.id)).toEqual([1, 5]);
    expect(character.map((row) => row.id)).toEqual([2]);
    expect(loadout.map((row) => row.id)).toEqual([3]);
    expect(schematics.map((row) => row.id)).toEqual([4]);
  });

  it("returns empty groups for empty input and never drops rows", () => {
    expect(splitInventoryByGroup([])).toEqual({ backpack: [], character: [], loadout: [], schematics: [] });
    const rows = [{ id: 1, inventory_type: 1 }, { id: 2, inventory_type: 0 }, { id: 3, inventory_type: 15 }, { id: 4, inventory_type: 30 }];
    const { backpack, character, loadout, schematics } = splitInventoryByGroup(rows);
    expect(backpack.length + character.length + loadout.length + schematics.length).toBe(rows.length);
  });
});

// A refusal from the server that states a rule about the player being offline ("... require the player to be offline")
// is already the right thing to read. It used to be rewritten as "<player> appears to be offline", which says the
// opposite of the rule.
describe("failure text for a server refusal that mentions offline", () => {
  const preAugmented = "Pre-augmented item grants require the player to be offline. Grade 0 items with no augments can be granted while the player is online.";
  const recovery = "Deleted-character recovery requires the player to be offline.";
  const cosmetics = "Event cosmetics must be unlocked from Customizations while the player is offline.";

  it("keeps the server's sentence in the Give Items failure message", () => {
    for (const text of [preAugmented, recovery, cosmetics]) {
      expect(playerAdmin_friendlyFailure(new Error(text), "Give Items", "Mara")).toBe(text);
    }
  });

  it("still explains a live delivery failure as an offline player", () => {
    expect(playerAdmin_friendlyFailure(new Error("player is offline"), "Give Items", "Mara")).toBe("Mara appears to be offline, so give items could not be delivered.");
    expect(playerAdmin_friendlyFailure(new Error("no route to the player"), "Give Items", "Mara")).toBe("Mara appears to be offline, so give items could not be delivered.");
    expect(playerAdmin_friendlyFailure(new Error("dune admin give failed with exit 1"), "Give Items", "Mara")).toBe("Give Items failed for Mara. Make sure the player is online and try again.");
  });

  it("keeps the server's sentence for a failed item in a package", () => {
    expect(playerAdmin_bulkItemFailure([{ ok: false, item: { itemName: "Hannivar Mask" }, error: `Error: ${preAugmented}` }])).toBe(`Failed to grant Hannivar Mask. ${preAugmented}`);
  });

  it("still says to make sure the player is online when delivery failed", () => {
    expect(playerAdmin_bulkItemFailure([{ ok: false, item: { itemName: "Hannivar Mask" }, error: "player not online" }])).toBe("Failed to grant Hannivar Mask. Make sure the player is online and try again.");
  });

  it("keeps every offline rule the server states, in the forms it uses", () => {
    const rules = [
      "Faction changes require the player to be offline. Have the player log out fully, wait until their status is Offline, then apply the edit.",
      "Repair gear requires the player to be offline so live state cannot overwrite the DB change",
      "Player must be offline to unlock recipes.",
      "Pre-augmented item grants require the player to be offline. Grade 0 items with no augments can be granted while the player is online. Item Grades 1-5 or Augment Grades 1-5 require the player to be offline."
    ];
    for (const text of rules) expect(playerAdmin_friendlyFailure(new Error(text), "Give Items", "Mara"), text).toBe(text);
  });

  it("still explains a sentence that only mentions offline as a delivery failure", () => {
    const delivery = "Mara appears to be offline, so give items could not be delivered.";
    const sentences = [
      "Player is Offline. Vehicle spawn requires the player to be online.",
      "Offline drag teleport requires the database function dune.admin_move_offline_player_to_partition. Online players are moved live.",
      "Delivery requires an online session; the player went offline."
    ];
    for (const text of sentences) expect(playerAdmin_friendlyFailure(new Error(text), "Give Items", "Mara"), text).toBe(delivery);
  });

  it("keeps the server's sentence when the package message goes on through the Give Items failure text", () => {
    const rule = "Pre-augmented item grants require the player to be offline.";
    const bulk = playerAdmin_bulkItemFailure([{ ok: false, item: { itemName: "Hannivar Mask" }, error: rule }]);
    expect(playerAdmin_friendlyFailure(new Error(bulk), "Give Items", "Mara")).toBe(`Failed to grant Hannivar Mask. ${rule}`);
  });
});
