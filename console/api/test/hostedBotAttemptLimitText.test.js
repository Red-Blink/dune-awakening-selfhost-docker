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

test("the text for an attempt the console could not be told about names the console's own time limit", () => {
  const ttl = /const HOSTED_BOT_ATTEMPT_TTL_MS = (\d+) \* 60 \* 1000;/.exec(server);
  assert.ok(ttl, "the attempt time limit is a number of minutes in server.js");
  const unreported = /default: return "(This console could not be told that the attempt ended[^"]*)";/.exec(section);
  assert.ok(unreported, "the unreported text is in DiscordBotSection.tsx");
  assert.doesNotMatch(unreported[1], /shortly/, "no unbounded promise");
  assert.match(unreported[1], new RegExp(`within about ${ttl[1]} minutes of when it started`), "the limit comes from the code");
});

test("the console ends an unconfirmed attempt on its own timer and again at start-up, whatever the browser holds", () => {
  assert.match(server, /function watchHostedBotAttempt\(delayMs = HOSTED_BOT_ATTEMPT_TTL_MS\)/);
  assert.match(server, /\nawait endUnconfirmedHostedBotAttempt\(\);\n/, "a restart ends it at once");
});
