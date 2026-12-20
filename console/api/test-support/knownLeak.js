// Known leaks of the leakage matrix (test/leakageMatrix.integration.test.js).
//
// A leak whose fix is in a pull request this branch does not contain is listed as a "known leak": the
// matrix runs the probe for it, and the test passes while the probe still finds the leak. It must fail,
// loudly and by name, the moment the leak is gone, so that the fix cannot merge and leave a stale entry.
//
// A probe returns the list of problems it found (an empty list when the leak is fixed). It does not
// assert: if it throws, the entry FAILS with that error, so a broken fixture (a route that moved, a
// body that is not JSON) is never read as "the leak is still there". The entry also names the problem
// it expects, so a different failure is not passed off as the recorded one.
import assert from "node:assert/strict";

// The pull request whose merge makes the leak go away. When it is merged into a tree that holds this
// matrix (or the matrix is rebased onto the merged result), that pull request's merge commit must delete
// the entry named here; the failing entry says so.
export const FIXED_BY = {
  1796: "#1811 (signed-out sign-in state): delete the instance id / version / build id entry",
  1785: "#1817 (signed-out error pages): delete the sign-in error page entry",
  1802: "#1813 (sign-in state config per tier): delete the bound host and port number entries and the bindHost KNOWN_LEAKS rows",
  1801: "#1818 (the adapter's Owner mark, with the adapter stack): delete the adapter Owner entry and assert it plainly"
};

export function judgeKnownLeak({ name, issue, problems, expected }) {
  assert.ok(Array.isArray(problems), `known leak "${name}" (#${issue}): the probe must return a list of problems`);
  assert.ok(
    problems.length > 0,
    `KNOWN LEAK FIXED: "${name}" (#${issue}) no longer leaks. Delete this entry and make it a plain assertion. Owner: ${FIXED_BY[issue] || `the pull request for #${issue}`}.`
  );
  assert.ok(
    problems.some((problem) => expected.test(String(problem))),
    `known leak "${name}" (#${issue}) fails for another reason than the recorded one (${expected}): ${JSON.stringify(problems).slice(0, 400)}`
  );
}

export async function knownLeak(t, name, issue, probe, expected) {
  await t.test(`${name} (known leak, #${issue})`, async () => {
    judgeKnownLeak({ name, issue, problems: await probe(), expected });
  });
}
