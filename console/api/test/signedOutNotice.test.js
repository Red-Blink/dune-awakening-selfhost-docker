// #1785: every page and message a visitor who is not signed in can reach is built
// from one registry, and none of it carries an identifier, a setting name, a path,
// a tier name or an administrator step.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  createFaultThrottle, oauthErrorReason, safeLogText,
  SECOND_FACTOR_PUBLIC, SIGNED_OUT_PAGES, newReferenceCode, recentReferences, rememberReference,
  renderSignInErrorPage, resetRecentReferencesForTests
} from "../src/auth/signedOutNotice.js";
import { oauthCallbackFailure } from "../src/integrations/discord/oauth.js";
import { secondFactorFailureMessage } from "../src/auth/secondFactorFailure.js";
import { SecondFactorCorruptError, SecondFactorVersionError } from "../src/auth/secondFactorStore.js";

// A digit run as long as a Discord role id, the words the issue lists, and the
// names of settings, files and access levels.
const FORBIDDEN = [
  [/\d{15,}/, "a role-id-length digit string"],
  [/\bsettings?\b/i, "the word Settings"],
  [/password/i, "the word password"],
  [/\blogs?\b/i, "the word log"],
  [/\bbot\b/i, "the word bot"],
  [/\b(?:owner|admin|moderator|player)\b/i, "an access tier name"],
  [/DISCORD_|\.env\b|CONSOLE_|runtime\/|\.json\b|\.txt\b|[A-Za-z]:\\/, "a key name or a path"],
  [/\brole\b|\bhandoff\b|\bcompanion\b|\bclient (?:id|secret)\b|credentials|redirect/i, "configuration vocabulary"],
  [/\brestart\b|\bre-?enable\b|\bsign in with\b/i, "an administrator step"]
];

function assertPlain(text, label) {
  for (const [pattern, what] of FORBIDDEN) assert.doesNotMatch(text, pattern, `${label} must not contain ${what}: ${text}`);
}

test("every registered signed-out page is one plain sentence with no identifier, name, path, tier or step", () => {
  for (const [kind, page] of Object.entries(SIGNED_OUT_PAGES)) {
    assertPlain(`${page.title} ${page.message}`, kind);
    // One short sentence, plus at most the next step.
    assert.ok(page.message.length < 160, `${kind} is short`);
  }
});

test("the second-factor refusals say what happened without a path, and keep upgrade-not-delete", () => {
  for (const text of Object.values(SECOND_FACTOR_PUBLIC)) assertPlain(text, "second factor");
  assert.match(SECOND_FACTOR_PUBLIC.second_factor_version, /upgraded to a newer version/);
  assert.match(SECOND_FACTOR_PUBLIC.second_factor_version, /Nothing needs to be deleted/);
  for (const err of [new SecondFactorVersionError("v"), new SecondFactorCorruptError("c"), new Error("EACCES: /srv/x/console-second-factor.json")]) {
    assertPlain(secondFactorFailureMessage(err), "second factor message");
  }
});

test("a failure from Discord shown to a visitor is generic; the cause is kept for the operator", () => {
  const cases = [
    { code: "oauth_upstream_error", upstreamOperation: "token", upstreamStatus: 401, statusCode: 502 },
    { code: "oauth_upstream_error", upstreamOperation: "token", upstreamStatus: 400, statusCode: 502 },
    { statusCode: 503 }, { statusCode: 404 }, {}
  ];
  for (const error of cases) {
    const failure = oauthCallbackFailure(error);
    assert.equal(failure.kind, "incomplete");
    assertPlain(`${failure.title} ${failure.message}`, JSON.stringify(error));
  }
  assert.match(oauthCallbackFailure(cases[0]).operator, /Change Application Credentials/);
  // The Owner's own setup flow keeps its steps (it is shown to the Owner who started it).
  assert.match(oauthCallbackFailure(cases[0], { setup: true }).message, /Change Application Credentials/);
});

test("the page shows the reference code, escapes its text and has no script", () => {
  const code = newReferenceCode();
  assert.match(code, /^[A-Z]{4}-[A-Z]{4}$/);
  assert.notEqual(newReferenceCode(), newReferenceCode(), "codes differ");
  const page = renderSignInErrorPage("A <b>sentence</b>.", "Title & more", code);
  assert.match(page, new RegExp(`Reference: ${code}`));
  assert.match(page, /A &lt;b&gt;sentence&lt;\/b&gt;\./);
  assert.match(page, /<title>Title &amp; more<\/title>/);
  assert.doesNotMatch(page, /<script/i);
  assert.doesNotMatch(renderSignInErrorPage("Plain.", "Title"), /Reference:/);
});

test("the recent reference codes keep the last twenty and no operator detail", () => {
  resetRecentReferencesForTests();
  for (let i = 0; i < 25; i++) rememberReference({ ref: newReferenceCode(), kind: "unavailable", reason: "role_mapping_unsound", operator: "must not be stored" });
  const recent = recentReferences();
  assert.equal(recent.length, 20);
  assert.equal(JSON.stringify(recent).includes("must not be stored"), false);
  resetRecentReferencesForTests();
});

// One place builds these pages: the only direct use of the page builder left in the
// server is the Owner's own setup flow and the two-factor enrolment gate for a session that is signing in.
test("the server builds signed-out pages only through the registry", () => {
  const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const direct = [...source.matchAll(/oauthErrorPage\(/g)].length;
  assert.equal(direct, 3, "the definition, the Owner's setup flow, and the two-factor enrolment gate page (an enrolling session, not a signed-out visitor)");
  const kinds = [...source.matchAll(/signedOutPage\(req, res, \d+, "([A-Za-z]+)"/g)].map((match) => match[1]);
  assert.ok(kinds.length >= 12, `calls found: ${kinds.length}`);
  for (const kind of kinds) assert.ok(SIGNED_OUT_PAGES[kind], `unknown page kind ${kind}`);
  // Nothing hand-writes a signed-out sentence any more.
  assert.doesNotMatch(source, /sign in with the admin password|Sign in with the admin password|check the console logs for the missing value/);
});

test("an oauth error code from the query string is mapped to a fixed set, anything else is `other`", () => {
  assert.equal(oauthErrorReason("access_denied"), "oauth_error_access_denied");
  assert.equal(oauthErrorReason("server_error"), "oauth_error_server_error");
  for (const value of ["", "x", "ACCESS_DENIED", "access_denied\n", "a".repeat(10000), "\u001b[31mred", "line\nforged [sign-in AAAA-BBBB] ok", undefined, null, 5]) {
    assert.equal(oauthErrorReason(value), "oauth_error_other", JSON.stringify(value));
  }
});

test("log text has no control characters and a bounded length", () => {
  const shown = safeLogText("a\nb\r\u001b[31mc\u0000d\u2028e\u0085f");
  assert.equal(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(shown), false, shown);
  assert.equal(shown, "a?b??[31mc?d?e?f");
  assert.equal(safeLogText("x".repeat(1000), 300).length, 303);
  assert.equal(safeLogText(undefined), "");
});

test("the fault throttle logs one visit a window per key, counts the rest and reuses the code", () => {
  const throttle = createFaultThrottle({ windowMs: 1000, maxKeys: 5 });
  const first = throttle.visit("a", 0);
  assert.equal(first.logged, true);
  first.commit("AAAA-BBBB");
  for (const at of [10, 500, 999]) {
    const next = throttle.visit("a", at);
    assert.equal(next.logged, false);
    assert.equal(next.ref, "AAAA-BBBB");
  }
  const after = throttle.visit("a", 1000);
  assert.equal(after.logged, true);
  assert.equal(after.suppressed, 3, "the next row says how many visits it stands for");
  assert.equal(throttle.visit("other", 5).logged, true);
});

test("the fault throttle never holds more than its cap, whatever the keys are", () => {
  const throttle = createFaultThrottle({ windowMs: 60_000, maxKeys: 50 });
  for (let i = 0; i < 5000; i += 1) throttle.visit(`k${i}`, i).commit(`R${i}`);
  assert.ok(throttle.size() <= 50, `size ${throttle.size()}`);
  assert.equal(throttle.visit("k4999", 5001).logged, false, "the newest keys are kept");
});
