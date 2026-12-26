// What a second-factor store error means on the sign-in path, what the person at the sign-in page is told, and what the operator is told.
//
// Three different problems share one fail-closed refusal, and the right advice differs:
//   - a NEWER-version file is good state: upgrade the console, never delete the file;
//   - a corrupt or unreadable file is bad state: inspect, restore or remove it;
//   - a failed write (full disk, wrong permissions) leaves a good file in place: fix the cause, never delete it.
// The system error text (paths, error codes) is not part of any response. The page and
// the response say only what happened, without the file path or the steps (#1785);
// the path and the steps are in secondFactorOperatorDetail(), written to the console
// log and the audit log under the reference code the response carries.
import { SecondFactorCorruptError, SecondFactorVersionError } from "./secondFactorStore.js";
import { SECOND_FACTOR_PUBLIC } from "./signedOutNotice.js";

export function secondFactorFailureReason(err) {
  if (err instanceof SecondFactorVersionError || err?.name === "SecondFactorVersionError") return "second_factor_version";
  if (err instanceof SecondFactorCorruptError || err?.name === "SecondFactorCorruptError") return "second_factor_unavailable";
  return "second_factor_write_failed";
}

export function secondFactorFailureMessage(err) {
  return SECOND_FACTOR_PUBLIC[secondFactorFailureReason(err)];
}

export function secondFactorOperatorDetail(err) {
  switch (secondFactorFailureReason(err)) {
    case "second_factor_version":
      return "This console's two-factor state was written by a NEWER console version. Do not delete runtime/generated/console-second-factor.json -- upgrade the console instead, then sign in again.";
    case "second_factor_unavailable":
      return "Two-factor state on this console is unreadable, so sign-in is blocked. An operator with server access must inspect runtime/generated/console-second-factor.json -- restore it from backup, or remove it to re-enroll a fresh authenticator on the next password sign-in.";
    default:
      return "Two-factor state on this console could not be saved, so sign-in is blocked. The stored state was not changed. An operator with server access must check free disk space and the permissions of runtime/generated/console-second-factor.json and its folder, then try again. Do not delete the file.";
  }
}
