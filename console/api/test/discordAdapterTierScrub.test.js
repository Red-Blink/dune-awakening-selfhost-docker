// Every adapter route that returns host text goes through the tier scrubber, and an Owner actor's
// reply is marked so the response choke passes it as it is (everything unmarked is scrubbed as
// a non-Owner body). Canaries are planted in what the providers return, then each tier asks
// each route.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleDiscordAdapterRoute } from "../src/integrations/discord/routes.js";
import { isOwnerActorBody } from "../src/hostScrub.js";

const TOKEN = "adapter-tier-scrub-test-token";
const CANARY = {
  lanIp: "192.168.77.88",
  publicIp: "45.33.77.99",
  ipv6: "2001:db8:77::99",
  host: "canaryhost.corp.invalid",
  url: "http://canary-panel/admin",
  fileUrl: "file:///home/canaryhost/runtime/x",
  hostDir: "/home/canaryhost/runtime",
  winDir: "C:\\Program Files\\Dune\\x",
  email: "canary.person@example.invalid"
};
const PLANTED = `ip ${CANARY.lanIp} pub ${CANARY.publicIp} v6 ${CANARY.ipv6} host ${CANARY.host} ${CANARY.url} ${CANARY.fileUrl} dir ${CANARY.hostDir} win ${CANARY.winDir} mail ${CANARY.email}`;

const workDir = mkdtempSync(join(tmpdir(), "discord-tier-scrub-"));
const config = { auditLog: join(workDir, "audit.jsonl"), generatedDir: join(workDir, "generated"), discordWritesEnabled: true };
Object.assign(process.env, {
  DUNE_DISCORD_ADAPTER_ENABLED: "true", DUNE_DISCORD_ADAPTER_TOKEN: TOKEN,
  DISCORD_PLAYER_ROLE_IDS: "role-player", DISCORD_MODERATOR_ROLE_IDS: "role-moderator",
  DISCORD_ADMIN_ROLE_IDS: "role-admin", DISCORD_OWNER_ROLE_IDS: "role-owner"
});
delete process.env.DISCORD_OBSERVER_ROLE_IDS;
test.after(() => rmSync(workDir, { recursive: true, force: true }));

const ROLES = { player: ["role-player"], moderator: ["role-moderator"], admin: ["role-admin"], owner: ["role-owner"] };
const TIERS = Object.keys(ROLES);

async function call(route, tier, body = {}, extra = {}) {
  const out = {};
  await handleDiscordAdapterRoute({
    req: { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } }, res: {},
    path: `/api/integrations/discord/${route}`, config,
    readJson: async () => ({ actor: { guildId: "g", channelId: "c", userId: "u", username: "tester", roleIds: ROLES[tier] }, ...body }),
    json: (_res, status, payload) => { out.status = status; out.body = payload; },
    commandRunner: async () => ({ code: 0, stdout: PLANTED, stderr: "" }),
    ...extra
  });
  return { status: out.status, body: out.body, text: JSON.stringify(out.body) };
}

const providers = {
  statusProvider: async () => ({ overall: "OK", detail: PLANTED, population: "3/10" }),
  readinessProvider: async () => ({ ok: true, report: PLANTED, rows: [{ name: "db", note: PLANTED }] }),
  servicesProvider: async () => ({ services: [{ name: "survival", address: `${CANARY.lanIp}:7777`, note: PLANTED }] }),
  populationProvider: async () => ({ onlinePlayers: 3, totalPlayers: 10, note: PLANTED, [CANARY.lanIp]: 1 }),
  announcementsProvider: async () => ({ enabled: true, text: PLANTED }),
  dockerLogsRunner: async () => ({ stdout: PLANTED, stderr: "" })
};

function seen(text) {
  return Object.entries(CANARY).filter(([, value]) => text.includes(value) || text.includes(value.replace(/\\/g, "\\\\"))).map(([name]) => name);
}

const ROUTES = [
  ["status", { diagnostic: true }],
  ["readiness", {}],
  ["services", {}],
  ["population", {}],
  ["announcements", {}],
  ["maintenance", {}],
  ["map-state", {}],
  ["logs", { service: "survival" }],
  ["servers", {}],
  ["ports", {}],
  ["db", {}],
  ["backups/list", {}]
];

for (const [route, body] of ROUTES) {
  test(`${route}: no tier below Owner sees an address, host name, URL, path or contact address`, async () => {
    let reached = 0;
    for (const tier of TIERS) {
      const reply = await call(route, tier, body, providers);
      if (reply.status !== 200) continue;
      reached += 1;
      if (tier === "owner") continue;
      assert.deepEqual(seen(reply.text), [], `${route} as ${tier}: ${reply.text}`);
    }
    assert.ok(reached >= 1, `${route} answered nobody`);
  });
}

for (const route of ["readiness", "services", "population"]) {
  test(`${route}: the Owner's reply is raw and marked, the others' are not marked`, async () => {
    const owner = await call(route, "owner", {}, providers);
    assert.equal(owner.status, 200);
    // (The private LAN address is already replaced for every tier by sanitizeDiscordValue; the public address and the rest are the Owner's.)
    assert.ok(seen(owner.text).includes("publicIp") && seen(owner.text).includes("hostDir"), `the Owner sees the planted details: ${owner.text}`);
    assert.equal(isOwnerActorBody(owner.body), true);
    for (const tier of ["player", "moderator", "admin"]) {
      const reply = await call(route, tier, {}, providers);
      assert.equal(isOwnerActorBody(reply.body), false, tier);
    }
  });
}

test("a refusal and an error body are never marked, even for the Owner", async () => {
  const refused = await call("backups/list", "player", {}, providers);
  assert.equal(refused.status, 403);
  assert.equal(isOwnerActorBody(refused.body), false);
  const failed = await call("readiness", "owner", {}, { ...providers, readinessProvider: async () => { throw new Error(`boom ${PLANTED}`); } });
  assert.ok(failed.status >= 400);
  assert.equal(isOwnerActorBody(failed.body), false);
  assert.deepEqual(seen(failed.text), []);
});

test("a body that is not an adapter Owner reply is not marked: the unauthenticated routes", async () => {
  for (const [route, method] of [["health", "GET"], ["catalog", "GET"], ["version", "GET"]]) {
    const out = {};
    await handleDiscordAdapterRoute({
      req: { method, headers: { authorization: `Bearer ${TOKEN}` } }, res: {}, path: `/api/integrations/discord/${route}`, config,
      readJson: async () => ({}), json: (_res, status, payload) => { out.status = status; out.body = payload; }
    });
    assert.equal(out.status, 200, route);
    assert.equal(isOwnerActorBody(out.body), false, route);
  }
});
