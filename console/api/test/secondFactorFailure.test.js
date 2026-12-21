import assert from "node:assert/strict";
import test from "node:test";

import { SecondFactorCorruptError, SecondFactorVersionError } from "../src/auth/secondFactorStore.js";
import { secondFactorFailureMessage, secondFactorFailureReason, secondFactorOperatorDetail } from "../src/auth/secondFactorFailure.js";

// A failed write of the second-factor state (full disk, wrong permissions) leaves a good file in place.
// The sign-in refusal must not tell the operator to remove or replace that file.
const writeFailure = Object.assign(new Error("EACCES: permission denied, open 'console-second-factor.json.tmp'"), { code: "EACCES" });

test("a corrupt state file keeps the unreadable reason; the operator detail says restore or remove", () => {
  const err = new SecondFactorCorruptError("second-factor store is not valid JSON");
  assert.equal(secondFactorFailureReason(err), "second_factor_unavailable");
  assert.match(secondFactorOperatorDetail(err), /unreadable/);
  assert.match(secondFactorOperatorDetail(err), /restore it from backup, or remove it to re-enroll/);
});

test("a newer state file still says to upgrade and never to delete", () => {
  const err = new SecondFactorVersionError("version 2");
  assert.equal(secondFactorFailureReason(err), "second_factor_version");
  assert.match(secondFactorOperatorDetail(err), /NEWER/);
  assert.match(secondFactorOperatorDetail(err), /Do not delete/);
  // The sign-in message keeps that meaning without the path.
  assert.match(secondFactorFailureMessage(err), /upgraded to a newer version/);
  assert.match(secondFactorFailureMessage(err), /Nothing needs to be deleted/);
});

test("a failed write is reported as a write failure, not as an unreadable file", () => {
  assert.equal(secondFactorFailureReason(writeFailure), "second_factor_write_failed");
  const text = secondFactorOperatorDetail(writeFailure);
  assert.match(text, /could not be saved/);
  assert.doesNotMatch(text, /remove it|re-enroll|unreadable/);
  assert.doesNotMatch(text, /EACCES|\.tmp/, "the system error text stays out of the response");
});

test("no sign-in message carries a path, a file name, a check to run or an administrator step", () => {
  for (const err of [new SecondFactorCorruptError("x"), new SecondFactorVersionError("v"), writeFailure]) {
    const text = secondFactorFailureMessage(err);
    assert.doesNotMatch(text, /runtime|\.json|console-second-factor|disk space|permissions|inspect|restore|re-enroll|EACCES|\.tmp/i, text);
    assert.match(text, /^Sign-in is not available right now/);
    assert.match(text, /contact the server administrator/i);
  }
});
