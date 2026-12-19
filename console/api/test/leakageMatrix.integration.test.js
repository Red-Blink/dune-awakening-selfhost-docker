// Signed-in data-leakage sweep, one pass per tier.
//
// A real console process runs against a stand-in Postgres, a stand-in Discord
// and a dune script, all holding planted canary values (a Discord id, a LAN and
// a public address, a host path, a token, a client secret, an email, another
// player's name and ids). Each tier (owner, admin, moderator, player) and an
// API key calls every GET route in the action catalog, plus the routes reached
// by pattern, and the response text is searched for the canaries. The matrix
// in test-support/leakageFixture.js says which tier may see which class; a
// canary anywhere else fails the test.
//
// Known leaks are listed in KNOWN_LEAKS with the issue that tracks each one.
// Their tests are marked `todo`, so the suite stays green while they are open
// and the test reports as passing once the leak is fixed (then delete the entry).
import test from "node:test";
import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import { startDiscordConsole, OWNER_PASSWORD, GUILD_ID, ROLE_IDS } from "../test-support/discordConsole.js";
import { auditLogPath, codeFor } from "../test-support/consoleHarness.js";
import { databaseUrl, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { selectableNamespaces } from "../src/apiKeyScopes.js";
import {
  CANARY, PLAYERS, SURFACES, VISIBILITY, OWN_DISCORD_USER, classesIn, detectors, getRoutes, plantFiles, seedDatabase
} from "../test-support/leakageFixture.js";

const options = { timeout: 600000 };
const DUMP = Boolean(process.env.LEAK_DUMP);

// { surface, cls, route (RegExp), issue }. A hit that matches an entry is a
// known leak and is excluded from the strict check.
const RAW_OUTPUT_ROUTES = /^\/api\/(server\/(ports|doctor|readiness|services|ip-change-restart|restart-schedule|shutdown-protection)|map\/status|maps|maps\/(mode|memory|autoscaler)|sietches|sietches\/dimensions|deepdesert|updates\/auto-game|backups\/(auto|system\/auto)|admin\/(history|items|vehicles|vehicles\/structured|skill-modules))$/;
const STATUS_AND_BACKUPS = /^\/api\/(server\/status|backups)$/;
const HOST_PATH_ROUTES = /^\/api\/(setup\/state|settings|admin\/character-transfer-settings|admin\/items\/catalog|exchange\/market\/items\/catalog|players\/\d+\/building-unlocks|maps\/user(engine|game))$/;
const RAW_CLASSES = ["lanIp", "publicIp", "hostDir", "email"];
const staffRaw = (surface, route, issue) => RAW_CLASSES.map((cls) => ({ surface, cls, route, issue }));
const KNOWN_LEAKS = [
  // #1797: full server status and the backups list reach Moderator and Admin.
  ...["admin", "moderator", "apikey"].flatMap((surface) => staffRaw(surface, STATUS_AND_BACKUPS, 1797)),
  // #1799: the same raw dune output on about 25 more read routes.
  ...["admin", "moderator", "apikey"].flatMap((surface) => staffRaw(surface, RAW_OUTPUT_ROUTES, 1799)),
  // #1800: host install paths in setup state, settings and error bodies.
  ...["admin", "apikey"].map((surface) => ({ surface, cls: "hostDir", route: HOST_PATH_ROUTES, issue: 1800 })),
  // #1802: the sign-in state route carries the host install directory for every signed-in tier.
  ...["admin", "moderator", "player"].map((surface) => ({ surface, cls: "hostDir", route: /^\/api\/auth\/state$/, issue: 1802 }))
];

async function ownerSession(console_) {
  const response = await fetch(`${console_.base}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: OWNER_PASSWORD })
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.startsWith("asc_session="));
  const { csrfToken } = await (await console_.get("/api/auth/state", { cookie })).json();
  return { cookie, csrf: csrfToken };
}

async function getText(url, init) {
  try {
    const stream = url.endsWith("/stream");
    const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(stream ? 3000 : 20000) });
    if (!stream) return { status: response.status, text: await response.text() };
    // An event stream never ends: keep what arrives in the first seconds.
    let text = "";
    try {
      for await (const chunk of response.body) { text += Buffer.from(chunk).toString("utf8"); if (text.length > 65536) break; }
    } catch { /* the timeout ends the stream */ }
    return { status: response.status, text };
  } catch (error) {
    return { status: 0, text: `fetch failed: ${error.message}` };
  }
}

async function walk(console_, patterns, routes, headersFor) {
  const hits = [];
  for (const route of routes) {
    const { status, text } = await getText(console_.base + route, { headers: headersFor });
    const classes = classesIn(text, patterns);
    if (DUMP && (classes.length || process.env.LEAK_DUMP_ALL)) {
      const brief = classes.includes("lanIp") ? "" : text.replace(/\s+/g, " ").slice(0, 260);
      console.log(`LEAKDUMP ${route} ${status} ${text.length} [${classes.join(",")}] ${brief}`);
    }
    if (classes.length) hits.push({ route, status, classes });
  }
  return hits;
}

test("every tier and an API key read no canary it should not see", options, async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "leak_matrix", unavailableLabel: "the leakage sweep" }, async (pool, database) => {
    await seedDatabase(pool);
    const console_ = await startDiscordConsole({
      env: {
        ADMIN_DATABASE_URL: databaseUrl(database),
        DISCORD_OAUTH_CLIENT_SECRET: CANARY.clientSecret,
        DUNE_DISCORD_ADAPTER_TOKEN: CANARY.token
      }
    });
    try {
      plantFiles(console_.tempDir);
      const patterns = detectors(console_.tempDir);
      const routes = getRoutes();
      const found = {};

      const owner = await ownerSession(console_);
      found.owner = await (async () => { if (DUMP) console.log("LEAKDUMP == owner"); return walk(console_, patterns, routes, { cookie: owner.cookie }); })();

      for (const tier of ["admin", "moderator", "player"]) {
        console_.discord.tier = tier;
        console_.discord.userId = OWN_DISCORD_USER;
        const session = await console_.signIn();
        if (DUMP) console.log(`LEAKDUMP == ${tier}`);
        found[tier] = await walk(console_, patterns, routes, { cookie: session.cookie });
      }

      const scopes = Object.fromEntries(selectableNamespaces().map((namespace) => [namespace, "write"]));
      const created = await console_.post("/api/settings/api-keys", owner, { name: "sweep", scopes });
      const createdText = await created.text();
      assert.equal(created.status, 200, createdText);
      const secret = JSON.parse(createdText).secret;
      if (DUMP) console.log("LEAKDUMP == apikey");
      found.apikey = await walk(console_, patterns, routes, { authorization: `Bearer ${secret}` });

      const anonymous = [];
      found.anonymous = [];
      for (const route of routes) {
        const { status, text } = await getText(console_.base + route);
        const classes = classesIn(text, patterns);
        if (classes.length) found.anonymous.push({ route, status, classes });
        anonymous.push({ route, status });
      }

      // The fixture must reach the Owner, or a clean result for the other tiers proves nothing.
      await t.test("the planted canaries reach the Owner", () => {
        const seen = new Set(found.owner.flatMap((hit) => hit.classes));
        for (const cls of ["lanIp", "publicIp", "hostDir", "email", "otherPlayer"]) assert.ok(seen.has(cls), `${cls} never reached an Owner response`);
      });
      await t.test("the Player tier reaches its own routes (the sweep is not all refusals)", async () => {
        console_.discord.tier = "player";
        const session = await console_.signIn();
        const own = await getText(`${console_.base}/api/players/${PLAYERS.own.pawn}`, { headers: { cookie: session.cookie } });
        assert.equal(own.status, 200);
        assert.match(own.text, /Duncan/);
        const other = await getText(`${console_.base}/api/players/${PLAYERS.other.pawn}`, { headers: { cookie: session.cookie } });
        assert.equal(other.status, 403);
      });
      await t.test("a signed-out caller gets 401 on every route except the public ones", () => {
        const PUBLIC = new Set(["/api/health", "/api/auth/state", "/api/i18n/languages", "/api/i18n/translations"]);
        assert.deepEqual(anonymous.filter(({ route, status }) => !PUBLIC.has(route) && status !== 401).map(({ route, status }) => `${route} (${status})`), []);
      });
      // #1796: the signed-out state route answers with the instance id, version and build id.
      await t.test("a signed-out state route returns no instance id, version or build id", { todo: "#1796" }, async () => {
        const { text } = await getText(`${console_.base}/api/auth/state`);
        assert.doesNotMatch(text, /instanceId|"version"|buildId/);
      });
      // #1785: signed-out sign-in error pages describe the configuration and the admin steps.
      await t.test("a signed-out sign-in error page names no configuration or admin step", { todo: "#1785" }, async () => {
        const { text } = await getText(`${console_.base}/api/auth/discord/callback?code=x&state=bad`);
        assert.doesNotMatch(text, /admin password|console logs|Settings|role ID/i);
      });

      for (const surface of SURFACES) {
        for (const cls of Object.keys(VISIBILITY)) {
          if (VISIBILITY[cls].includes(surface)) continue;
          const leaks = found[surface].filter((hit) => hit.classes.includes(cls));
          const issues = new Map();
          const open = leaks.filter((hit) => {
            const entry = KNOWN_LEAKS.find((known) => known.surface === surface && known.cls === cls && known.route.test(hit.route));
            if (entry) issues.set(entry.issue, [...(issues.get(entry.issue) || []), hit]);
            return !entry;
          });
          await t.test(`${surface} sees no ${cls}`, () => {
            assert.deepEqual(open.map((hit) => `${hit.route} (${hit.status})`), []);
          });
          // Known leaks run the same assertion marked todo: they report as failing
          // until fixed, then as passing (delete the entry then).
          for (const [issue, hits] of issues) {
            await t.test(`${surface} sees no ${cls} on the routes of #${issue}`, { todo: `#${issue}` }, () => {
              assert.deepEqual(hits.map((hit) => `${hit.route} (${hit.status})`), []);
            });
          }
        }
      }
    } finally {
      await console_.stop();
    }
  });
});

// ---- Discord adapter: what the bot's commands return, per Discord tier ----

const ADAPTER_ROLES = { player: ROLE_IDS.player, moderator: ROLE_IDS.moderator, admin: ROLE_IDS.admin, owner: "400000000000000001" };
// public = a member with no mapped role. Its visibility is the player tier's.
const ADAPTER_TIERS = ["public", "player", "moderator", "admin", "owner"];
const ADAPTER_POST_ROUTES = [
  "status", "readiness", "services", "population", "logs", "map-state", "maintenance", "announcements",
  "ops/activity", "ops/combat", "ops/resources", "ops/economy", "ops/inventory", "ops/soc", "ops/prometheus",
  "players/me", "players/inventory", "players/storage", "players/find", "players/inventory-search",
  "guilds/storage", "guilds/find", "servers", "ports", "db"
].map((name) => `/api/integrations/discord/${name}`);
const ADAPTER_GET_ROUTES = ["health", "catalog", "version", "backups/list"].map((name) => `/api/integrations/discord/${name}`);

// Same known-leak shape as above; the adapter tier is `surface`.
const ADAPTER_RAW = /\/(maintenance|map-state|servers|ports|db)$/;
const KNOWN_ADAPTER_LEAKS = [
  // #1776: /dune infra ports shows the private LAN address to the Player tier.
  { surface: "player", cls: "lanIp", route: /\/ports$/, issue: 1776 },
  { surface: "public", cls: "lanIp", route: /\/ports$/, issue: 1776 },
  // #1801: maintenance, map-state, servers and db return raw command output.
  ...["public", "player", "moderator", "admin"].flatMap((surface) => ["lanIp", "publicIp", "hostDir", "email"].map((cls) => ({ surface, cls, route: ADAPTER_RAW, issue: 1801 })))
];

test("the Discord adapter commands return no canary the actor's tier should not see", options, async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "leak_adapter", unavailableLabel: "the adapter leakage sweep" }, async (pool, database) => {
    await seedDatabase(pool);
    const console_ = await startDiscordConsole({
      env: {
        ADMIN_DATABASE_URL: databaseUrl(database),
        DUNE_DISCORD_ADAPTER_ENABLED: "true",
        DUNE_DISCORD_ADAPTER_TOKEN: CANARY.token,
        DISCORD_PLAYER_ROLE_IDS: ADAPTER_ROLES.player,
        DISCORD_MODERATOR_ROLE_IDS: ADAPTER_ROLES.moderator,
        DISCORD_ADMIN_ROLE_IDS: ADAPTER_ROLES.admin,
        DISCORD_OWNER_ROLE_IDS: ADAPTER_ROLES.owner
      }
    });
    try {
      plantFiles(console_.tempDir);
      const patterns = detectors(console_.tempDir);
      // The bot's own credential is the adapter token, so it is not a canary here.
      delete patterns.token;
      const found = {};
      for (const tier of ADAPTER_TIERS) {
        const actor = {
          guildId: GUILD_ID, channelId: "333333333333333301", userId: OWN_DISCORD_USER, username: "member",
          roleIds: ADAPTER_ROLES[tier] ? [ADAPTER_ROLES[tier]] : [], interactionId: "1", commandName: "/dune"
        };
        const authorization = { authorization: `Bearer ${CANARY.token}`, "content-type": "application/json" };
        const body = JSON.stringify({ actor, query: CANARY.otherName, scope: "guild", service: "survival", characterName: CANARY.otherName });
        const hits = [];
        for (const route of ADAPTER_POST_ROUTES) {
          const { status, text } = await getText(console_.base + route, { method: "POST", headers: authorization, body });
          const classes = classesIn(text, patterns);
          if (DUMP) console.log(`LEAKDUMP adapter ${tier} ${route} ${status} [${classes.join(",")}] ${classes.includes("lanIp") ? "" : text.replace(/\s+/g, " ").slice(0, 200)}`);
          if (classes.length) hits.push({ route, status, classes });
        }
        for (const route of ADAPTER_GET_ROUTES) {
          const { status, text } = await getText(console_.base + route, { headers: authorization });
          const classes = classesIn(text, patterns);
          if (DUMP) console.log(`LEAKDUMP adapter ${tier} ${route} ${status} [${classes.join(",")}] ${classes.includes("lanIp") ? "" : text.replace(/\s+/g, " ").slice(0, 200)}`);
          if (classes.length) hits.push({ route, status, classes });
        }
        found[tier] = hits;
      }
      for (const tier of ADAPTER_TIERS) {
        const visibleAs = tier === "public" ? "player" : tier;
        for (const cls of Object.keys(VISIBILITY)) {
          if (cls === "token" || VISIBILITY[cls].includes(visibleAs)) continue;
          const leaks = found[tier].filter((hit) => hit.classes.includes(cls));
          const issues = new Map();
          const open = leaks.filter((hit) => {
            const entry = KNOWN_ADAPTER_LEAKS.find((known) => known.surface === tier && known.cls === cls && known.route.test(hit.route));
            if (entry) issues.set(entry.issue, [...(issues.get(entry.issue) || []), hit]);
            return !entry;
          });
          await t.test(`adapter ${tier} sees no ${cls}`, () => {
            assert.deepEqual(open.map((hit) => `${hit.route} (${hit.status})`), []);
          });
          for (const [issue, hits] of issues) {
            await t.test(`adapter ${tier} sees no ${cls} on the routes of #${issue}`, { todo: `#${issue}` }, () => {
              assert.deepEqual(hits.map((hit) => `${hit.route} (${hit.status})`), []);
            });
          }
        }
      }
    } finally {
      await console_.stop();
    }
  });
});

// ---- Mutation responses, error bodies, audit rows and logs ----

// A secret must appear only in the one response that is meant to show it.
test("secrets are shown once, never echoed, and never reach the audit log or the console log", options, async () => {
  const wrongPassword = "canary-wrong-password-55aa91";
  const console_ = await startDiscordConsole({ env: { DISCORD_OAUTH_CLIENT_SECRET: CANARY.clientSecret, CONSOLE_TOTP_ENABLED: "1" } });
  const transcript = [];
  try {
    plantFiles(console_.tempDir);
    const owner = await ownerSession(console_);
    const send = async (label, path, session, body, { raw } = {}) => {
      const response = await fetch(console_.base + path, {
        method: body === undefined && raw === undefined ? "GET" : "POST", redirect: "manual",
        headers: { "content-type": "application/json", cookie: session.cookie, "x-csrf-token": session.csrf },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
      });
      const text = await response.text();
      transcript.push({ label, status: response.status, text });
      if (DUMP) console.log(`LEAKDUMP mutation ${label} ${response.status} ${text.replace(/\s+/g, " ").slice(0, 160)}`);
      return { response, text, json: () => { try { return JSON.parse(text); } catch { return {}; } } };
    };

    await send("save-token", "/api/setup/save-token", owner, { token: CANARY.token });
    await send("funcom-token", "/api/server/funcom-token", owner, { token: CANARY.token });
    await send("hosted-oauth-secret", "/api/settings/discord-bot/oauth-secret", owner, { secret: `${CANARY.clientSecret}-hosted` });
    await send("hosted-oauth-config", "/api/settings/discord-bot/oauth-config", owner, { clientId: "123456789012345678", redirectUri: "http://127.0.0.1/cb" });
    await send("malformed-json", "/api/setup/save-token", owner, undefined, { raw: `{"token":"${CANARY.token}"` });
    await send("bad-body-type", "/api/setup/write-config", owner, { HOST_DATACENTER_ID: `${CANARY.token}!` });
    const failedLogin = await fetch(`${console_.base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: wrongPassword })
    });
    transcript.push({ label: "failed-login", status: failedLogin.status, text: await failedLogin.text() });

    const enable = await send("adapter-enable", "/api/settings/discord-bot/enable", owner, { playerRoleIds: ROLE_IDS.player });
    const firstAdapterToken = enable.json().token;
    await send("settings-after-enable", "/api/settings/discord-bot", owner);
    const regenerated = await send("adapter-regenerate", "/api/settings/discord-bot/regenerate-token", owner, {});
    const secondAdapterToken = regenerated.json().token;
    await send("settings-after-regenerate", "/api/settings/discord-bot", owner);

    const key = await send("api-key-create", "/api/settings/api-keys", owner, { name: "sweep", scopes: { players: "read" } });
    const keySecret = key.json().secret;
    await send("api-key-list", "/api/settings/api-keys", owner);

    await send("settings-state", "/api/settings", owner);
    await send("setup-state", "/api/setup/state", owner);

    // Second factor: the secret and recovery codes are shown by their own calls only.
    const enableTotp = await send("2fa-enable", "/api/auth/2fa/enable", owner, { currentPassword: OWNER_PASSWORD });
    const enrollCookie = enableTotp.response.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.startsWith("asc_session="));
    const enroll = { cookie: enrollCookie, csrf: enableTotp.json().csrfToken };
    const setup = await send("2fa-setup", "/api/auth/2fa/setup", enroll, {});
    const totpSecret = setup.json().secret;
    const confirm = await send("2fa-confirm", "/api/auth/2fa/confirm", enroll, { code: codeFor(totpSecret, 0) });
    const recoveryCodes = confirm.json().recoveryCodes || [];
    const stateAfter = await fetch(`${console_.base}/api/auth/state`, { headers: { cookie: enroll.cookie } });
    transcript.push({ label: "auth-state-after-2fa", status: stateAfter.status, text: await stateAfter.text() });
    await send("me-after-2fa", "/api/auth/me", enroll);

    assert.ok(firstAdapterToken && secondAdapterToken && keySecret && totpSecret && recoveryCodes.length > 0, "every one-time secret was minted");
    const audit = readFileSync(auditLogPath(console_.tempDir), "utf8");
    const logs = console_.logs();
    const sinks = [...transcript, { label: "audit log", text: audit }, { label: "console log", text: logs }];
    const never = [
      ["Funcom token", CANARY.token], ["OAuth client secret", CANARY.clientSecret], ["wrong password", wrongPassword]
    ];
    const once = [
      ["adapter token", firstAdapterToken, ["adapter-enable"]],
      ["regenerated adapter token", secondAdapterToken, ["adapter-regenerate"]],
      ["API key", keySecret, ["api-key-create"]],
      ["TOTP secret", totpSecret, ["2fa-setup"]],
      ...recoveryCodes.map((code, index) => [`recovery code ${index}`, code, ["2fa-confirm"]])
    ];
    const echoes = [];
    for (const [name, value] of never) for (const sink of sinks) if (sink.text.includes(value)) echoes.push(`${name} in ${sink.label}`);
    for (const [name, value, allowed] of once) for (const sink of sinks) if (sink.text.includes(value) && !allowed.includes(sink.label)) echoes.push(`${name} in ${sink.label}`);
    assert.deepEqual(echoes, []);
  } finally {
    await console_.stop();
  }
});
