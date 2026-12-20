// Host-network diagnostics: addresses are for the Owner only; a Player, a
// Moderator and an Admin get ports and protocols.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleDiscordAdapterRoute } from "../src/integrations/discord/routes.js";
import { actorMaySeeAddresses, infraOutputForTier, portsOutputForTier, stripAddresses } from "../src/integrations/discord/infraView.js";

const TOKEN = "infra-address-test-token";
const PUBLIC_IP = "203.0.113.7";
const LAN_IP = "192.168.1.50";
const OTHER_LAN_IP = "10.20.30.40";

const PORTS_OUTPUT = [
  "=== Dune Ping / Server Browser Diagnostics ===",
  "",
  `Advertised IP          ${PUBLIC_IP}`,
  `Local bind IP          ${LAN_IP}`,
  "",
  "Network mode: public/NAT",
  `WARN Public mode advertises ${PUBLIC_IP} while game UDP is bound on private host IP ${LAN_IP}.`,
  "",
  "=== Expected endpoints ===",
  `Overmap game           7777/udp       advertised as ${PUBLIC_IP}:7777`,
  `Survival_1 game        7778/udp       advertised as ${PUBLIC_IP}:7778`,
  `RabbitMQ game          5672/tcp       advertised to services as ${PUBLIC_IP}:5672`,
  "",
  "=== Local listeners ===",
  `OK   Overmap game listening on UDP 7777 at ${LAN_IP}`,
  "FAIL Survival_1 IGW is not listening on UDP 7779",
  `WARN Survival_1 game UDP 7778 is listening at ${OTHER_LAN_IP}; expected ${LAN_IP} or 0.0.0.0`,
  `OK   Survival_1 container POD_IP=${LAN_IP}`
].join("\n");

const workDir = mkdtempSync(join(tmpdir(), "discord-infra-"));
const config = { auditLog: join(workDir, "audit.jsonl"), generatedDir: join(workDir, "generated") };
Object.assign(process.env, {
  DUNE_DISCORD_ADAPTER_ENABLED: "true", DUNE_DISCORD_ADAPTER_TOKEN: TOKEN,
  DISCORD_PLAYER_ROLE_IDS: "role-player", DISCORD_MODERATOR_ROLE_IDS: "role-moderator",
  DISCORD_ADMIN_ROLE_IDS: "role-admin", DISCORD_OWNER_ROLE_IDS: "role-owner"
});
delete process.env.DISCORD_OBSERVER_ROLE_IDS;
test.after(() => rmSync(workDir, { recursive: true, force: true }));

const ROLES = { public: [], player: ["role-player"], moderator: ["role-moderator"], admin: ["role-admin"], owner: ["role-owner"] };

async function infra(route, tier, stdout) {
  const out = {};
  await handleDiscordAdapterRoute({
    req: { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } }, res: {},
    path: `/api/integrations/discord/${route}`, config,
    readJson: async () => ({ actor: { guildId: "g", channelId: "c", userId: "u", username: "tester", roleIds: ROLES[tier] } }),
    json: (_res, status, body) => { out.status = status; out.body = body; },
    commandRunner: async () => ({ code: 0, stdout, stderr: "" })
  });
  return out;
}

const hasIPv4 = (text) => /\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(text);

test("player, moderator and admin see ports and protocols only, never an address", async () => {
  for (const tier of ["player", "moderator", "admin"]) {
    const out = await infra("ports", tier, PORTS_OUTPUT);
    assert.equal(out.status, 200, tier);
    const text = out.body.result.output;
    assert.equal(hasIPv4(text), false, `${tier} must not receive any IPv4 address: ${text}`);
    for (const secret of [PUBLIC_IP, LAN_IP, OTHER_LAN_IP, "POD_IP", "private host"]) assert.ok(!text.includes(secret), `${tier} saw ${secret}`);
    for (const wanted of ["Overmap game  7777/udp", "Survival_1 game  7778/udp", "RabbitMQ game  5672/tcp",
      "OK  Overmap game listening on UDP 7777", "FAIL  Survival_1 IGW is not listening on UDP 7779"]) {
      assert.ok(text.includes(wanted), `${tier} should see "${wanted}"`);
    }
  }
});

test("only the owner keeps the full view", async () => {
  for (const tier of ["owner"]) {
    const out = await infra("ports", tier, PORTS_OUTPUT);
    assert.equal(out.status, 200, tier);
    assert.equal(out.body.result.output, PORTS_OUTPUT.slice(0, 4000), tier);
    assert.ok(out.body.result.output.includes(LAN_IP));
  }
});

test("public is still refused, with no output", async () => {
  const out = await infra("ports", "public", PORTS_OUTPUT);
  assert.equal(out.status, 403);
  assert.equal(out.body.code, "not_authorized");
  assert.equal(JSON.stringify(out.body).includes(LAN_IP), false);
});

test("servers and db output has addresses hidden below owner and kept for owner", async () => {
  const text = `shard-1 up ${LAN_IP}:7778\nshard-2 up fe80::1\nstarted 10:20:30`;
  for (const route of ["servers", "db"]) {
    for (const tier of ["player", "moderator", "admin"]) {
      const out = await infra(route, tier, text);
      assert.equal(out.status, 200);
      assert.ok(!out.body.result.output.includes(LAN_IP) && !out.body.result.output.includes("fe80"), `${route} ${tier}`);
      assert.ok(out.body.result.output.includes("10:20:30"), "a clock time is not an address");
    }
    assert.equal((await infra(route, "owner", text)).body.result.output, text);
  }
});

test("a line shape the view does not know is dropped, not passed through", () => {
  const output = portsOutputForTier(`Gateway datacenter IP ${LAN_IP}\nSomething new: ${PUBLIC_IP}\nOverview  9999/udp  at ${LAN_IP}`, "player");
  assert.equal(hasIPv4(output), false);
  assert.ok(!output.includes("Gateway") && !output.includes("Something new"));
  assert.ok(output.includes("Overview  9999/udp"));
});

test("an address smuggled into a label is still stripped", () => {
  const output = portsOutputForTier(`Host ${LAN_IP}  7777/udp  x`, "player");
  assert.equal(hasIPv4(output), false);
});

test("unknown or missing tiers never get the address view", () => {
  assert.equal(actorMaySeeAddresses("admin"), false);
  assert.equal(actorMaySeeAddresses("owner"), true);
  for (const tier of ["admin", "moderator", "player", "public", "", undefined, "root"]) assert.equal(actorMaySeeAddresses(tier), false, String(tier));
  assert.equal(hasIPv4(infraOutputForTier("ports", PORTS_OUTPUT, undefined)), false);
});

test("stripAddresses hides IPv4 and IPv6 but keeps ports, clock times and host:port ports", () => {
  const out = stripAddresses(`a ${LAN_IP}:5432 b fe80::1 c 2001:db8:0:0:0:0:0:1 d 10:20:30 e ::1`);
  assert.equal(out, "a <hidden>:5432 b <hidden> c <hidden> d 10:20:30 e <hidden>");
});
