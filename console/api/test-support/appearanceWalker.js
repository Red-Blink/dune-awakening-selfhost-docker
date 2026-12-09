// Shared response walker for the three appearance leaves.
//
// The hosted portal drops any response key whose lower-cased name, ignoring "_"
// and "-", ends in "id". That filter lives outside this repository, so this file
// holds a COPY of the predicate, pinned by the vectors in appearance.test.js; the
// owning filter is named in docs/console/API-REFERENCE.md. The copy also bans
// innocent words ("valid", "paid"): a key that merely ends in those letters would
// be dropped by the portal, so the leaves do not use such keys.
//
// It is a compatibility check, not a security control: the value rules in
// appearance.js (safe-name pattern, no ids, no names of people) are the control.
export function keyEndsInId(key) {
  return String(key).toLowerCase().replace(/[_-]/g, "").endsWith("id");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_DIGITS = /[0-9]{8,}/;

// Returns a list of violations (strings); empty means the value is clean.
// Walks objects and arrays (of objects) recursively. A string value is a
// violation when it holds a run of 8 or more digits, is all digits, is a UUID, or
// is a hex string of 16 or more characters (the shapes an actor, row, account or
// controller id takes).
export function walkForViolations(root) {
  const violations = [];
  const strings = [];
  const visit = (value, path) => {
    if (Array.isArray(value)) { value.forEach((entry, index) => visit(entry, `${path}[${index}]`)); return; }
    if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        if (keyEndsInId(key)) violations.push(`key ends in "id": ${path}.${key}`);
        visit(entry, `${path}.${key}`);
      }
      return;
    }
    if (typeof value === "string") strings.push([path, value]);
  };
  visit(root, "$");
  for (const [path, value] of strings) {
    if (LONG_DIGITS.test(value)) violations.push(`value holds 8 or more digits: ${path}`);
    else if (/^[0-9]+$/.test(value)) violations.push(`value is all digits: ${path}`);
    else if (UUID.test(value)) violations.push(`value is a UUID: ${path}`);
    else if (/^[0-9a-f]{16,}$/i.test(value)) violations.push(`value is a long hex string: ${path}`);
  }
  return violations;
}

// For use in tests: asserts the response is clean AND that it is not trivially
// empty (a walker over an empty body proves nothing).
export function assertClean(assert, body, label = "response") {
  assert.ok(body && typeof body === "object" && Object.keys(body).length > 0, `${label} is empty, the walker would prove nothing`);
  assert.deepEqual(walkForViolations(body), [], `${label} breaks the compatibility rules`);
}
