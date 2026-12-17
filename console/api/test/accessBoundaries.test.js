import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { createLoginRateLimiter } from "../src/rateLimit.js";
import { actionForRoute } from "../src/actions.js";
import { keyAllows } from "../src/apiKeys.js";
import { evaluate } from "../src/policy.js";
import { maskSettingsSecrets, readOutputLines } from "../src/redact.js";
import { discordSafeError } from "../src/integrations/discord/sanitize.js";

test("one verification per address, separate clients recover under global pressure", () => {
  let time = 400;
  const limiter = createLoginRateLimiter({ globalMaxAttempts: 2, now: () => time });
  const attempt = limiter.reserve("one");
  assert.equal(attempt.allowed, true);
  assert.equal(limiter.reserve("one").allowed, false);
  attempt.release();
  limiter.recordFailure("one");
  limiter.recordFailure("two");
  assert.equal(limiter.reserve("three").allowed, true);
  assert.equal(limiter.reserve("four").allowed, false);
  time += 1000;
  assert.equal(limiter.reserve("four").allowed, true);
});

test("only deliberate grants permit database downloads and existing read denials survive", () => {
  const action = actionForRoute("/api/backups/fixture.dump/download", "GET");
  assert.equal(action, "backups:download-database");
  for (const level of ["read", "write"]) {
    const key = { scopes: { backups: level } };
    assert.equal(keyAllows(key, "backups:read"), true);
    assert.equal(keyAllows(key, action), false);
  }
  assert.equal(keyAllows({ scopes: { backups: [action] } }, action), true);
  assert.equal(evaluate({tier:"admin"}, action), true);
  const admin = {statements:[{Effect:"Allow",Action:"backups:*"},{Effect:"Deny",Action:"backups:read"}]};
  assert.equal(evaluate({tier:"admin"}, action, {admin}), false);
});

test("INI and tab separated settings preserve names and surrounding fields", () => {
  assert.equal(maskSettingsSecrets("; Bgd.ServerLoginPassword\t= sample words"), "; Bgd.ServerLoginPassword\t= <redacted>");
  const text = 'Map=One\nBgd.ServerLoginPassword="sample words"\nserver_login_password\tfixture\nOther=2';
  assert.equal(maskSettingsSecrets(text), 'Map=One\nBgd.ServerLoginPassword=<redacted>\nserver_login_password\t<redacted>\nOther=2');
});

test("redaction joins records across chunks and flushes the last line", async () => {
  const input = new PassThrough();
  const output = [];
  readOutputLines(input, text => output.push(text));
  const done = once(input, "end");
  input.write('password="example ');
  assert.equal(output.length, 0);
  input.end('words"\nready');
  await done;
  assert.deepEqual(output, ['password="<redacted>"\n', 'ready']);
});

test("Discord internal errors omit backend details", () => {
  assert.equal(discordSafeError(new Error("fixture")).error.includes("fixture"), false);
});
