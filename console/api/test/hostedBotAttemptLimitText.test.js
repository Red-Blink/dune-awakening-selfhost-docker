import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// #1770: when the page cannot tell the console that a hosted bot attempt ended (the console answers 409 because this
// browser's attempt cookies are gone after their 20 minutes, or the request fails), the console ends the attempt by
// itself on its own timer. The text the operator reads must name that limit, taken from the code, not say "shortly".
const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = readFileSync(join(apiRoot, "src/server.js"), "utf8");
const section = readFileSync(join(apiRoot, "../web/src/features/settings/DiscordBotSection.tsx"), "utf8");
const autoInvite = readFileSync(join(apiRoot, "src/integrations/discord/autoInvite.js"), "utf8");

test("the text for an attempt the console could not be told about names the console's own time limit", () => {
  const ttl = /const HOSTED_BOT_ATTEMPT_TTL_MS = (\d+) \* 60 \* 1000;/.exec(server);
  assert.ok(ttl, "the attempt time limit is a number of minutes in server.js");
  // The timer starts when the token is shared and is armed again when the sign-in returns
  // (the wait for the owner's confirmation starts there). The return is accepted for as long
  // as the pending state lives, so the longest an attempt can last is that time plus the limit.
  const pending = /const AUTO_INVITE_PENDING_TTL_MS = (\d+) \* 60 \* 1000;/.exec(autoInvite);
  assert.ok(pending, "the pending state lifetime is a number of minutes in autoInvite.js");
  assert.match(server, /The wait for the owner's confirmation starts here\.\n\s+if \(ok\) watchHostedBotAttempt\(\);/, "the timer is armed again when the sign-in returns");
  assert.match(autoInvite, new RegExp(`auto_invite_state=\\$\\{encodeURIComponent\\(value\\)\\}[^\`]*Max-Age=${Number(pending[1]) * 60}`), "the state cookie lives as long as the state");
  const longest = Number(pending[1]) + Number(ttl[1]);
  // When the change cannot be saved at that time the console tries again after the retry delay, so the
  // 41 minutes alone is not a bound: the text must say that it keeps trying, and how often.
  const retry = /const HOSTED_BOT_ATTEMPT_RETRY_MS = (\d+) \* 1000;/.exec(server);
  assert.ok(retry && retry[1] === "60", "the retry delay is 60 seconds in server.js; change the text with it");
  assert.match(server, /watchHostedBotAttempt\(HOSTED_BOT_ATTEMPT_RETRY_MS\)/, "a failed write is retried after that delay");
  const unreported = /default: return "(This console could not be told that the attempt ended[^"]*)";/.exec(section);
  assert.ok(unreported, "the unreported text is in DiscordBotSection.tsx");
  assert.doesNotMatch(unreported[1], /shortly/, "no unbounded promise");
  assert.match(unreported[1], new RegExp(`within ${longest} minutes of when it started, or at once if the Console restarts`), "the longest an attempt can last comes from the code");
  assert.match(unreported[1], /If it cannot save the change then, it tries again every minute until it can\./, "the retry is in the text");
  assert.doesNotMatch(unreported[1], new RegExp(`within about ${ttl[1]} minutes`), "not the first timer alone, which the return re-arms");
});

test("the console ends an unconfirmed attempt on its own timer and again at start-up, whatever the browser holds", () => {
  assert.match(server, /function watchHostedBotAttempt\(delayMs = HOSTED_BOT_ATTEMPT_TTL_MS\)/);
  assert.match(server, /\nawait endUnconfirmedHostedBotAttempt\(\);\n/, "a restart ends it at once");
});
