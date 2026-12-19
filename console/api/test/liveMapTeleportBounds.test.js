import test from "node:test";
import assert from "node:assert/strict";
import { liveMapConfigPayload, liveMapTeleportBoundsError } from "../src/duneDb.js";

test("Hagga Basin teleports stop at the game's frame, not at the wider picture", () => {
  const map = liveMapConfigPayload("HaggaBasin").map;
  // The picture's rect reaches 12,192 uu past the frame on every side.
  assert.ok(map.minX < -457200 && map.maxX > 355600);
  assert.equal(liveMapTeleportBoundsError("HaggaBasin", 0, 0), null);
  assert.equal(liveMapTeleportBoundsError("HaggaBasin", -457200, 355600), null);
  for (const [x, y] of [[-457201, 0], [355601, 0], [0, -457201], [0, 355601], [map.minX, map.minY]]) {
    assert.match(liveMapTeleportBoundsError("HaggaBasin", x, y) || "", /outside Hagga Basin's map/, `${x}, ${y}`);
  }
});

test("other maps are limited to their own rect, and an unknown map is not limited", () => {
  const deep = liveMapConfigPayload("DeepDesert").map;
  assert.equal(liveMapTeleportBoundsError("DeepDesert", deep.minX, deep.maxY), null);
  assert.match(liveMapTeleportBoundsError("DeepDesert", deep.maxX + 1, 0) || "", /outside The Deep Desert's map/);
  const polar = liveMapConfigPayload("PolarCap").map;
  assert.match(liveMapTeleportBoundsError(polar.actorMap, polar.maxX + 1, 0) || "", /outside/);
  assert.equal(liveMapTeleportBoundsError("SH_Arrakeen", 9e9, 9e9), null);
});
