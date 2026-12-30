// dune.resourcefield_state.field_id bit-packs (x, y, z) as three 21-bit
// two's-complement fields, low to high: x = bits 0-20, y = bits 21-41,
// z = bits 42-62. Verified against 350 known field_id -> (x, y) ground-truth
// points pulled from a live position archive: 294/350 (84%) decode exactly
// right with zero false positives. Every miss is a coordinate whose
// magnitude exceeds 1,048,575 -- the max a 21-bit signed field can hold --
// and Deep Desert's real bounds reach roughly 1.27M. The game keeps the sign
// bit and the low 20 bits of such a coordinate, so it comes back 2^20 (not
// 2^21) off with the right sign. correctDeepDesertPosition() undoes that.
const AXIS_BITS = 21n;
const AXIS_MASK = (1n << AXIS_BITS) - 1n;
const AXIS_SIGN_BIT = 1n << (AXIS_BITS - 1n);
const AXIS_MODULUS = 1n << AXIS_BITS;

function unpackAxis(id, shift) {
  let value = (id >> shift) & AXIS_MASK;
  if (value >= AXIS_SIGN_BIT) value -= AXIS_MODULUS;
  return Number(value);
}

export function decodeFieldPosition(fieldIdStr) {
  const id = BigInt(fieldIdStr);
  return {
    x: unpackAxis(id, 0n),
    y: unpackAxis(id, AXIS_BITS),
    z: unpackAxis(id, AXIS_BITS * 2n)
  };
}

// Deep Desert fields sit on multiples of 25 and the shift is not one, so an
// off-grid coordinate is a wrapped one. Hagga Basin fields follow no such grid
// (and never wrap): do not use this for other maps.
const DEEP_DESERT_FIELD_STEP = 25;
// The level's own bounds, the same on both axes. Not the sector grid, which is
// smaller: a field past the grid still needs its real position.
const DEEP_DESERT_MIN = -1270000;
const DEEP_DESERT_MAX = 1168400;
const WRAP_SHIFT = 1048576;

function correctDeepDesertAxis(value) {
  if (value % DEEP_DESERT_FIELD_STEP === 0) return value;
  const unwrapped = value < 0 ? value - WRAP_SHIFT : value + WRAP_SHIFT;
  const valid = unwrapped % DEEP_DESERT_FIELD_STEP === 0 && unwrapped >= DEEP_DESERT_MIN && unwrapped <= DEEP_DESERT_MAX;
  return valid ? unwrapped : value;
}

export function correctDeepDesertPosition(position) {
  return { ...position, x: correctDeepDesertAxis(position.x), y: correctDeepDesertAxis(position.y) };
}
