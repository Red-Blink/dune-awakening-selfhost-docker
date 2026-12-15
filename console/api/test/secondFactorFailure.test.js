import assert from "node:assert/strict";
import test from "node:test";

import { SecondFactorCorruptError, SecondFactorVersionError } from "../src/auth/secondFactorStore.js";
import { secondFactorFailureMessage, secondFactorFailureReason } from "../src/auth/secondFactorFailure.js";

// A failed write of the second-factor state (full disk, wrong permissions) leaves a good file in place.
// The sign-in refusal must not tell the operator to remove or replace that file.
const writeFailure = Object.assign(new Error("EACCES: permission denied, open 'console-second-factor.json.tmp'"), { code: "EACCES" });

test("a corrupt state file keeps the unreadable wording and reason", () => {
  const err = new SecondFactorCorruptError("second-factor store is not valid JSON");
  assert.equal(secondFactorFailureReason(err), "second_factor_unavailable");
  assert.match(secondFactorFailureMessage(err), /unreadable/);
});

test("a newer state file still says to upgrade and never to delete", () => {
  const err = new SecondFactorVersionError("version 2");
  assert.equal(secondFactorFailureReason(err), "second_factor_version");
  assert.match(secondFactorFailureMessage(err), /NEWER/);
});

test("a failed write is reported as a write failure, not as an unreadable file", () => {
  assert.equal(secondFactorFailureReason(writeFailure), "second_factor_write_failed");
  const text = secondFactorFailureMessage(writeFailure);
  assert.match(text, /could not be saved/);
  assert.doesNotMatch(text, /remove it|re-enroll|unreadable/);
  assert.doesNotMatch(text, /EACCES|\.tmp/, "the system error text stays out of the response");
});
