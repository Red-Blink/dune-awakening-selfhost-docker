import test from "node:test";
import assert from "node:assert/strict";
import { correctDeepDesertPosition, decodeFieldPosition } from "../src/services/spiceFieldDecode.js";

test("decodeFieldPosition decodes in-range coordinates exactly", () => {
  const cases = [
    ["9205148799453754336", { x: 914400, y: -1016000, z: -4144 }],
    ["9205148799454124288", { x: -812800, y: -1016000, z: -4144 }],
    ["9205149651736225536", { x: 812800, y: -609600, z: -4144 }],
    ["9205149651736493888", { x: -1016000, y: -609600, z: -4144 }],
    ["9205150290949134688", { x: -304800, y: -304800, z: -4144 }],
    ["9205149225596121888", { x: -101600, y: -812800, z: -4144 }]
  ];
  for (const [fieldId, expected] of cases) {
    assert.deepEqual(decodeFieldPosition(fieldId), expected);
  }
});

test("decodeFieldPosition returns the raw wrapped value for coordinates beyond +/-1,048,575", () => {
  // These are real, verified field_id -> position pairs whose true y is
  // -1,117,600, outside the 21-bit signed range. correctDeepDesertPosition()
  // depends on this exact wrapped output.
  assert.deepEqual(decodeFieldPosition("9205150785405452288"), { x: 0, y: -69024, z: -4144 });
  assert.deepEqual(decodeFieldPosition("9205150290949370464"), { x: -69024, y: -304800, z: -4144 });
});

test("correctDeepDesertPosition restores wrapped edge coordinates on either axis", () => {
  // The first two have ground-truth positions; the third is seed 5's I2 field,
  // which the Live Map drew at E2.
  const cases = [
    ["9205150785405452288", { x: 0, y: -1117600, z: -4144 }],
    ["9205150290949370464", { x: -1117600, y: -304800, z: -4144 }],
    ["9205150785406635040", { x: -914400, y: -1117600, z: -4144 }]
  ];
  for (const [fieldId, expected] of cases) {
    assert.deepEqual(correctDeepDesertPosition(decodeFieldPosition(fieldId)), expected);
  }
  assert.deepEqual(correctDeepDesertPosition({ x: 1143400 - 1048576, y: 0 }), { x: 1143400, y: 0 });
});

test("correctDeepDesertPosition accepts positions up to the level bounds and none past them", () => {
  const wrap = (value) => value + (value < 0 ? 1048576 : -1048576);
  for (const edge of [-1270000, 1168400]) {
    const past = edge + Math.sign(edge) * 25;
    assert.deepEqual(correctDeepDesertPosition({ x: wrap(edge), y: wrap(edge) }), { x: edge, y: edge });
    assert.deepEqual(correctDeepDesertPosition({ x: wrap(past), y: wrap(past) }), { x: wrap(past), y: wrap(past) });
  }
});

test("correctDeepDesertPosition leaves correct and unresolvable coordinates alone", () => {
  for (const position of [{ x: 914400, y: -1016000 }, { x: 0, y: -25 }, { x: -1117600, y: 1143400 }, { x: 42, y: -42 }, { x: 500024, y: -500024 }]) {
    assert.deepEqual(correctDeepDesertPosition(position), position);
  }
});
