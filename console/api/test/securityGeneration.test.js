import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuth } from "../src/auth.js";
import { SYNTHETIC_DISCORD_ID } from "../test-support/syntheticIds.js";

// #1787: sessions carry a security generation. A start of the console and any change
// to the security settings move it on, and a session from an older one is refused.

function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "security-generation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = {
    sessionSecret: "generation-session-secret", adminPassword: "generation-password",
    sessionStoreFile: join(dir, "sessions.json"), securityGenerationFile: join(dir, "generation.json"), ...extra
  };
  return { dir, config, boot: (overrides = {}) => createAuth({ ...config, ...overrides }) };
}
const request = (session) => ({ headers: { cookie: `asc_session=${session.cookie}` } });

test("a restart with the configuration unchanged ends password and Discord sessions alike", (t) => {
  const { boot } = setup(t);
  const first = boot();
  const password = first.makeSession();
  const discord = first.makeSession({ tier: "admin", userId: "example-user", username: "example" });
  assert.ok(first.readSession(request(password)) && first.readSession(request(discord)));
  const second = boot();
  assert.equal(second.readSession(request(password)), null, "password session refused after a restart");
  assert.equal(second.readSession(request(discord)), null, "Discord session refused after a restart");
  assert.equal(second.securityBoot.reason, "restart");
  assert.equal(second.securityBoot.ended, 2);
  assert.ok(second.securityGeneration() > first.securityGeneration());
});

const INPUTS = {
  "admin password": { adminPassword: "another-generation-password" },
  "session secret": { sessionSecret: "another-session-secret" },
  "second-factor mode": { consoleTotpEnabled: true },
  "Discord client id": { discordOAuthClientId: SYNTHETIC_DISCORD_ID },
  "Discord client secret": { discordOAuthClientSecret: "a-different-secret" },
  "Discord home server": { discordHomeGuildId: "111111111111111111" },
  "Discord role mapping": { discordConsoleRoleTiers: { admin: ["400000000000000002"], moderator: [], player: [] } },
  "Discord second-factor requirement": { discordOAuthRequireMfaTiers: ["owner"] },
  "Discord sign-in disabled": { discordOAuthDisabled: true },
  "Discord bot handoff": { discordBotHandoffSecret: "handoff-secret-value" }
};
for (const [name, change] of Object.entries(INPUTS)) {
  test(`changing the ${name} then restarting refuses old sessions and reports a configuration change`, (t) => {
    const { boot } = setup(t);
    const first = boot();
    const session = first.makeSession();
    const second = boot(change);
    assert.equal(second.readSession(request(session)), null);
    assert.equal(second.securityBoot.reason, "security_config_changed");
  });
}

test("a first start reports first_start and a deleted generation file still refuses stored sessions", (t) => {
  const { config, boot } = setup(t);
  const first = boot();
  assert.equal(first.securityBoot.reason, "first_start");
  const session = first.makeSession();
  rmSync(config.securityGenerationFile);
  const second = boot();
  assert.equal(second.readSession(request(session)), null);
  assert.ok(second.securityGeneration() >= first.securityGeneration(), "the generation never goes backwards");
});

test("a stored session cannot be moved to the current generation by editing the store", (t) => {
  const { config, boot } = setup(t);
  const first = boot();
  const session = first.makeSession();
  const second = boot();
  const store = JSON.parse(readFileSync(config.sessionStoreFile, "utf8"));
  for (const entry of store.sessions) entry.generation = second.securityGeneration();
  writeFileSync(config.sessionStoreFile, JSON.stringify(store));
  assert.equal(boot({}).readSession(request(session)), null, "the stored MAC covers the generation");
});

test("bumping the generation ends every session but the acting one, which moves to a new id and cookie", (t) => {
  const { boot } = setup(t);
  const auth = boot();
  const actor = auth.makeSession();
  const other = auth.makeSession();
  const discord = auth.makeSession({ tier: "owner", userId: "example-user", username: "example" });
  const before = auth.securityGeneration();
  const { generation, ended, kept } = auth.bumpSecurityGeneration({ keepId: actor.id });
  assert.ok(generation > before);
  assert.deepEqual(ended.sort(), [other.id, discord.id].sort());
  assert.ok(kept && kept.id !== actor.id && kept.cookie !== actor.cookie, "a new session id and cookie are issued");
  assert.equal(kept.oldId, actor.id);
  assert.equal(auth.readSession(request(actor)), null, "the old cookie is dead");
  const carried = auth.readSession(request(kept));
  assert.ok(carried, "the session that made the change is not locked out");
  assert.equal(carried.csrf, actor.csrf, "the open page keeps its csrf token");
  assert.equal(auth.readSession(request(other)), null);
  assert.equal(auth.readSession(request(discord)), null);
  // The kept session carries the new generation into the store; the next start ends it.
  assert.equal(boot().readSession(request(kept)), null);
});

test("a persisted session is refused after a restart even when the clock steps backward", (t) => {
  let clock = 1_900_000_000_000;
  const { boot } = setup(t, { now: () => clock });
  const first = boot();
  const session = first.makeSession();
  const firstGeneration = first.securityGeneration();
  clock -= 30 * 24 * 3600 * 1000; // the host clock is set back a month
  const second = boot();
  assert.ok(second.securityGeneration() > firstGeneration, "the generation never goes backwards");
  assert.equal(second.readSession(request(session)), null);
});

test("without a generation file sessions behave as before (unit-test configurations)", (t) => {
  const { config } = setup(t);
  const { securityGenerationFile: _omitted, ...plain } = config;
  const first = createAuth(plain);
  const session = first.makeSession();
  assert.ok(createAuth(plain).readSession(request(session)));
  assert.equal(existsSync(config.securityGenerationFile), false);
});

test("the stored fingerprint is salted: the same settings in two files do not give the same value, so it is no offline guessing oracle for the admin password", (t) => {
  const first = setup(t, { sessionSecret: "" });
  const second = setup(t, { sessionSecret: "" });
  first.boot();
  second.boot();
  const a = JSON.parse(readFileSync(first.config.securityGenerationFile, "utf8"));
  const b = JSON.parse(readFileSync(second.config.securityGenerationFile, "utf8"));
  assert.ok(a.fingerprint && b.fingerprint);
  assert.notEqual(a.fingerprint, b.fingerprint, "a fixed, unsalted digest of the password could be guessed offline");
  assert.ok(a.salt && b.salt && a.salt !== b.salt);
  const raw = readFileSync(first.config.securityGenerationFile, "utf8");
  assert.equal(raw.includes("generation-password"), false);
});

test("with an empty session secret a restart still reports restart and a password change still reports a configuration change", (t) => {
  const { boot } = setup(t, { sessionSecret: "" });
  boot();
  assert.equal(boot().securityBoot.reason, "restart");
  assert.equal(boot({ adminPassword: "a-new-generation-password" }).securityBoot.reason, "security_config_changed");
});

test("a failed generation write is logged without secrets and the generation still applies in memory", (t) => {
  const warnings = [];
  const { config, dir } = setup(t, { warn: (line) => warnings.push(String(line)) });
  mkdirSync(config.securityGenerationFile); // a directory where the file should be: the atomic rename fails
  const auth = createAuth(config);
  assert.ok(auth.securityGeneration() > 0, "the in-memory generation applies");
  const session = auth.makeSession();
  assert.ok(auth.readSession(request(session)));
  assert.equal(warnings.length >= 1, true, "the write failure is logged");
  const text = warnings.join("\n");
  assert.match(text, /security generation/i);
  assert.equal(text.includes(config.adminPassword), false);
  assert.equal(text.includes(config.sessionSecret), false);
  assert.equal(text.includes(dir), false, "no path in the log line");
});
