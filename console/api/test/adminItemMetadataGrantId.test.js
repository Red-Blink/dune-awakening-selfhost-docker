import assert from "node:assert/strict";
import test from "node:test";
import { adminItemMetadata } from "../src/duneDb.js";

test("adminItemMetadata finds an item given by its grantId under the same name as its catalog id", () => {
  const metadata = adminItemMetadata();
  // The catalog id is the unlock-data key; the player's inventory holds the item under the item table's id.
  assert.equal(metadata.get("MTX_Neut_DesertMechanicSet02_Patent")?.name, "Desert Mechanic Set 02");
  assert.equal(metadata.get("MTX_Neut_DesertMechanicSet_02_Patent")?.name, "Desert Mechanic Set 02");
  assert.equal(metadata.get("MTX_Neut_DesertMechanicSet_02_Patent")?.category, "buildings");
  // An alias never replaces a row that has its own id.
  assert.equal(metadata.get("MTX_Neut_DesertMechanicSet_Patent")?.name, "Desert Mechanic Building Set");
});
