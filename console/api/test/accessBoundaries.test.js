import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { createLoginRateLimiter } from "../src/rateLimit.js";
import { actionForRoute } from "../src/actions.js";
import { grantableActions, normalizeScopes } from "../src/apiKeyScopes.js";
import { keyAllows } from "../src/apiKeys.js";
import { evaluate } from "../src/policy.js";
import { maskSettingsSecrets, readOutputLines, redact } from "../src/redact.js";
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
  assert.equal(evaluate({ tier: "owner" }, action), true);
  assert.equal(evaluate({ tier: "admin" }, action), false);
  const delegated = { tier: "admin" };
  const policy = { admin: { statements: [{ Effect: "Allow", Action: "backups:*" }] } };
  assert.equal(evaluate(delegated, action, policy), false);
  policy.admin.statements.push({ Effect: "Allow", Action: action });
  assert.equal(evaluate(delegated, action, policy), true);
  policy.admin.statements.push({ Effect: "Deny", Action: "backups:read" });
  assert.equal(evaluate(delegated, action, policy), false);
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

test("log passwords with spaces, commas and nested JSON stop at the record boundary", () => {
  const nested = JSON.stringify({ message: JSON.stringify({ ServerLoginPassword: "sample words,more" }) });
  for (const line of [
    "Bgd.ServerLoginPassword=sample words,more",
    "SERVER_LOGIN_PASSWORD\tsample words,more",
    "ServerLoginPassword: ,sample words",
    "ServerLoginPassword sample words",
    "password = sample,more words",
    "Bgd.ServerLoginPassword==sample words",
    nested,
    JSON.stringify({ event: nested })
  ]) {
    const masked = redact("ready\r\n" + line + "\r\nplayers=3");
    assert.match(masked, /^ready\r\n[^\r\n]+<redacted>\r\nplayers=3$/);
    assert.doesNotMatch(masked, /sample|words|more/);
    assert.equal(redact(masked), masked);
  }
});

test("quoted password fields preserve the next field and escaped quotes stay masked", () => {
  assert.equal(redact("ServiceAuthToken:= sample ready"), "ServiceAuthToken:= <redacted> ready");
  const record = JSON.stringify({ ServerLoginPassword: 'sample "words", more', players: 3 });
  assert.equal(redact(record), '{"ServerLoginPassword":"<redacted>","players":3}');
  assert.equal(redact("Bgd.ServerLoginPassword='sample words' ready"), "Bgd.ServerLoginPassword='<redacted>' ready");
});

test("split log records mask the complete password even without a trailing newline", async () => {
  const input = new PassThrough();
  const output = [];
  readOutputLines(input, text => output.push(text));
  const done = once(input, "end");
  const record = Buffer.from("ready\nBgd.ServerLoginPassword=sample 🏜 words,more");
  for (const byte of record) input.write(Buffer.from([byte]));
  input.end();
  await done;
  assert.deepEqual(output, ["ready\n", "Bgd.ServerLoginPassword=<redacted>"]);
});

test("Discord internal errors omit backend details", () => {
  assert.equal(discordSafeError(new Error("fixture")).error.includes("fixture"), false);
});

test("both archive downloads use separate permissions and reject generic read grants", () => {
  for (const [path, action] of [
    ["/api/backups/sample.backup/download", "backups:download-database"],
    ["/api/backups/system/sample.tar.gz.enc/download", "backups:download-system"]
  ]) {
    assert.equal(actionForRoute(path, "GET"), action);
    assert.equal(keyAllows({ scopes: { backups: "read" } }, action), false);
  }
  // The database download can be granted to a key by naming it. The system
  // archive carries every console credential, so it is crown-jewel (owner-only)
  // here and no key can hold it, even by name.
  assert.equal(keyAllows({ scopes: { backups: ["backups:download-database"] } }, "backups:download-database"), true);
  assert.equal(keyAllows({ scopes: { backups: ["backups:download-system"] } }, "backups:download-system"), false);
});

test("only owner sessions can import and restore archives, including with old policies and stored keys", () => {
  for (const [path, action] of [
    ["/api/backups/import-external", "backups:import"],
    ["/api/backups/restore", "backups:restore"],
    ["/api/backups/system/import", "backups:import-system"],
    ["/api/backups/system/sample.tar.gz.enc/restore", "backups:restore-system"]
  ]) {
    assert.equal(actionForRoute(path, "POST"), action);
    assert.equal(evaluate({ tier: "owner" }, action), true);
    assert.equal(evaluate({ tier: "owner", apiKeyId: "old" }, action), false);
    for (const tier of ["admin", "moderator", "player", "observer"]) {
      const allow = { [tier]: { statements: [{ Effect: "Allow", Action: ["*", action] }] } };
      assert.equal(evaluate({ tier }, action), false);
      assert.equal(evaluate({ tier }, action, allow), false);
    }
    for (const backups of ["read", "write", [action]]) {
      assert.equal(keyAllows({ scopes: { backups } }, action), false);
    }
    assert.equal(grantableActions("backups").includes(action), false);
    assert.deepEqual(normalizeScopes({ backups: [action, "backups:create"] }), { backups: ["backups:create"] });
  }
});
