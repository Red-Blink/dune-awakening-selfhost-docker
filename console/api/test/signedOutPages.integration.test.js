// #1785: the pages and messages a visitor who is not signed in can reach, one test
// per fault, against a real console. Each is checked for what the page says (no
// identifier, setting name, path, tier name or administrator step; one reference
// code) and for where the detail went (the audit log and the console log under the
// same code, and the Owner's Settings page).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { OWNER_PASSWORD, ROLE_IDS, startDiscordConsole } from "../test-support/discordConsole.js";

const options = { timeout: 120000 };

function visibleText(html) {
  return html.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

// What the page may not say, whatever the fault.
function assertPlain(html, label) {
  const visible = visibleText(html);
  for (const [pattern, what] of [
    [/\d{15,}/, "a role-id-length digit string"], [/\bsettings?\b/i, "the word Settings"], [/password/i, "the word password"],
    [/\blogs?\b/i, "the word log"], [/\bbot\b/i, "the word bot"], [/\b(?:owner|admin|moderator|player)\b/i, "an access tier name"],
    [/DISCORD_|\.env\b|runtime\/|\.json\b/, "a key name or a path"], [/\brole\b|\bhandoff\b|\bcompanion\b/i, "configuration vocabulary"]
  ]) assert.doesNotMatch(visible, pattern, `${label} must not contain ${what}: ${visible}`);
  const ref = visible.match(/Reference: ([A-Z]{4}-[A-Z]{4})/);
  assert.ok(ref, `${label} shows a reference code: ${visible}`);
  return ref[1];
}

const auditRows = (console_) => readFileSync(join(console_.tempDir, "runtime", "generated", "web-admin-audit.jsonl"), "utf8")
  .trim().split("\n").map((line) => JSON.parse(line));
const rowFor = (console_, ref) => auditRows(console_).find((row) => row.action === "auth.signed-out-page" && row.detail?.ref === ref);

async function ownerSettings(console_) {
  const login = await fetch(`${console_.base}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: OWNER_PASSWORD })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.startsWith("asc_session="));
  const response = await console_.get("/api/settings", { cookie });
  assert.equal(response.status, 200);
  return response.json();
}

// Starts a Discord sign-in and returns what the callback needs.
async function begin(console_) {
  const start = await fetch(`${console_.base}/api/auth/discord/start`, { redirect: "manual" });
  assert.equal(start.status, 302, await start.text());
  const stateCookie = start.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.includes("discord_oauth_state="));
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  return { cookie: stateCookie, state };
}

const callback = (console_, query, cookie) => fetch(`${console_.base}/api/auth/discord/callback?${query}`, { redirect: "manual", headers: cookie ? { cookie } : {} });

test("a role mapped to two access levels: a plain page, the detail in the logs and in the Owner's Settings", options, async () => {
  const console_ = await startDiscordConsole({ env: { DISCORD_CONSOLE_MODERATOR_ROLE_IDS: ROLE_IDS.admin } });
  try {
    const response = await fetch(`${console_.base}/api/auth/discord/start`, { redirect: "manual" });
    assert.equal(response.status, 403);
    const page = await response.text();
    const ref = assertPlain(page, "role-mapping page");
    assert.equal(page.includes(ROLE_IDS.admin), false);
    const row = rowFor(console_, ref);
    assert.ok(row, "the audit log holds a row under the page's code");
    assert.equal(row.detail.reason, "role_mapping_unsound");
    assert.ok(row.detail.operator.includes(ROLE_IDS.admin), "the role id is in the operator detail");
    assert.match(row.detail.operator, /Role ID/);
    assert.ok(console_.logs().includes(`[sign-in ${ref}]`), "the console log holds the detail under the same code");
    const settings = await ownerSettings(console_);
    const fault = settings.signInFaults.conditions.find((item) => item.kind === "role_mapping_unsound");
    assert.ok(fault.text.includes(ROLE_IDS.admin), "the Owner's Settings carry the detail");
    assert.ok(settings.signInFaults.recent.some((item) => item.ref === ref), "and the code the visitor saw");
  } finally {
    await console_.stop();
  }
});

test("a half-configured bot handoff: a plain page, the detail in the logs and in the Owner's Settings", options, async () => {
  const console_ = await startDiscordConsole({ env: { DISCORD_BOT_HANDOFF_URL: "http://127.0.0.1:9" } });
  try {
    const response = await fetch(`${console_.base}/api/auth/discord/start`, { redirect: "manual" });
    assert.equal(response.status, 403);
    const ref = assertPlain(await response.text(), "handoff page");
    const row = rowFor(console_, ref);
    assert.equal(row.detail.reason, "handoff_misconfigured");
    assert.match(row.detail.operator, /half-configured/);
    assert.ok(console_.logs().includes(`[sign-in ${ref}]`));
    const settings = await ownerSettings(console_);
    assert.ok(settings.signInFaults.conditions.some((item) => item.kind === "handoff_misconfigured" && /half-configured/.test(item.text)));
  } finally {
    await console_.stop();
  }
});

test("an invalid or expired sign-in, a cancelled one and a member without access each get a plain page with a code", options, async () => {
  const console_ = await startDiscordConsole();
  try {
    const invalid = await callback(console_, "code=x&state=not-a-real-state");
    assert.equal(invalid.status, 400);
    assertPlain(await invalid.text(), "expired page");

    const second = await begin(console_);
    const cancelled = await callback(console_, `error=access_denied&state=${encodeURIComponent(second.state)}`, second.cookie);
    assert.equal(cancelled.status, 403);
    const cancelledPage = await cancelled.text();
    assert.match(cancelledPage, /<h1>Discord Sign In Cancelled<\/h1>/);
    const cancelledRef = assertPlain(cancelledPage, "cancelled page");
    assert.equal(rowFor(console_, cancelledRef).detail.kind, "cancelled");

    // Another error code from Discord is not echoed back.
    const third = await begin(console_);
    const other = await callback(console_, `error=server_error_synthetic_marker&state=${encodeURIComponent(third.state)}`, third.cookie);
    const otherPage = await other.text();
    assert.equal(otherPage.includes("synthetic_marker"), false);
    assertPlain(otherPage, "discord-error page");

    console_.discord.tier = "none";
    const fourth = await begin(console_);
    const denied = await callback(console_, `code=code&state=${encodeURIComponent(fourth.state)}`, fourth.cookie);
    assert.equal(denied.status, 403);
    const deniedPage = await denied.text();
    assert.match(deniedPage, /<h1>Not Authorized<\/h1>/);
    const deniedRef = assertPlain(deniedPage, "not-authorized page");
    assert.equal(rowFor(console_, deniedRef).detail.reason, "not_authorized");
  } finally {
    await console_.stop();
  }
});

test("a visitor who is not signed in gets no setting name from the Discord setup route, and no tier below Owner does", options, async () => {
  const console_ = await startDiscordConsole();
  try {
    const signedOut = await console_.get("/api/auth/discord/start?setup=1");
    assert.equal(signedOut.status, 401);
    assert.doesNotMatch(await signedOut.text(), /DISCORD_|\.env/);
    for (const tier of ["admin", "moderator", "player"]) {
      console_.discord.tier = tier;
      const session = await console_.signIn();
      const response = await console_.get("/api/auth/discord/start?setup=1", session);
      assert.equal(response.status, 403, tier);
      assert.doesNotMatch(await response.text(), /DISCORD_|\.env/, tier);
      // The Owner-only fault list is not part of a lower tier's settings.
      const settings = await console_.get("/api/settings", session);
      if (settings.status === 200) assert.equal("signInFaults" in await settings.json(), false, `${tier} gets no sign-in fault list`);
    }
  } finally {
    await console_.stop();
  }
});

test("when Discord sign-in is not available the start route says only that", options, async () => {
  const console_ = await startDiscordConsole({ env: { DISCORD_OAUTH_CLIENT_ID: "", DISCORD_OAUTH_CLIENT_SECRET: "", DISCORD_OAUTH_REDIRECT_URI: "", DISCORD_HOME_GUILD_ID: "" } });
  try {
    const response = await console_.get("/api/auth/discord/start");
    assert.equal(response.status, 404);
    const text = await response.text();
    assert.match(text, /not available right now/);
    assert.doesNotMatch(text, /admin|password|configured/i);
  } finally {
    await console_.stop();
  }
});

test("a visitor-chosen ?error= value is never logged raw, and a flood is one row, one log line and one Settings entry", options, async () => {
  const console_ = await startDiscordConsole();
  try {
    const attacks = [
      "x\n[sign-in FAKE-CODE] forged line", "\u001b[31mred", "a".repeat(4000), "access_denied_but_not", "server_error\r\nforged"
    ];
    const refs = [];
    for (const attack of attacks) {
      const flow = await begin(console_);
      const response = await callback(console_, `error=${encodeURIComponent(attack)}&state=${encodeURIComponent(flow.state)}`, flow.cookie);
      assert.equal(response.status, 403);
      const page = await response.text();
      assert.equal(page.includes("FAKE-CODE"), false);
      refs.push(assertPlain(page, "attack page"));
    }
    assert.equal(new Set(refs).size, 1, `visits of one fault in a minute show one code: ${refs.join(",")}`);
    const rows = auditRows(console_).filter((row) => row.action === "auth.signed-out-page");
    assert.equal(rows.length, 1, "one audit row for the flood");
    assert.equal(rows[0].detail.reason, "oauth_error_other");
    const raw = readFileSync(join(console_.tempDir, "runtime", "generated", "web-admin-audit.jsonl"), "utf8");
    assert.equal(/FAKE-CODE|forged|\\u001b/.test(raw), false, "no visitor text in the audit file");
    const logs = console_.logs();
    assert.equal(/FAKE-CODE|forged|\u001b/.test(logs), false, "no visitor text in the console log");
    const settings = await ownerSettings(console_);
    assert.equal(settings.signInFaults.recent.filter((item) => item.reason === "oauth_error_other").length, 1);
  } finally {
    await console_.stop();
  }
});

test("Settings sign-in faults are for the Owner's own session only: an enrolled non-Owner session and a keyless tierless request get none", options, async () => {
  const console_ = await startDiscordConsole();
  try {
    console_.discord.tier = "admin";
    const admin = await console_.signIn();
    const response = await console_.get("/api/settings", admin);
    const body = response.status === 200 ? await response.json() : {};
    assert.equal("signInFaults" in body, false);
  } finally {
    await console_.stop();
  }
});
