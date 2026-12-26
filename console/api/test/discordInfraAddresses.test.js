// Host-network diagnostics: addresses are for the Owner only; a Player, a
// Moderator and an Admin get ports and protocols.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleDiscordAdapterRoute } from "../src/integrations/discord/routes.js";
import { actorMaySeeAddresses, infraOutputForTier, portsOutputForTier, stripAddresses } from "../src/integrations/discord/infraView.js";
import { detailedStatusSummary, parseStatusOutput } from "../src/integrations/discord/statusProvider.js";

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

// ---- diagnostic status and logs: Admin reaches them (logs:read) but sees no host addresses ----

const PLAYER_IP = "198.51.100.23";
const STATUS_TEXT = [
  "=== Dune Status ===",
  "Overall: OK",
  `Server IP: ${PUBLIC_IP}`,
  `Database at db.internal.example.com (${LAN_IP}) over [2001:db8::1]:5432`,
  "Panel https://admin.example.com/panel is up"
].join("\n");
const HOST_SECRETS = [PUBLIC_IP, LAN_IP, PLAYER_IP, "2001:db8", "db.internal.example.com", "admin.example.com"];

async function viaRoute(route, tier, body, extra = {}) {
  const out = {};
  await handleDiscordAdapterRoute({
    req: { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } }, res: {},
    path: `/api/integrations/discord/${route}`, config,
    readJson: async () => ({ actor: { guildId: "g", channelId: "c", userId: "u", username: "tester", roleIds: ROLES[tier] }, ...body }),
    json: (_res, status, payload) => { out.status = status; out.body = payload; },
    commandRunner: async () => ({ code: 0, stdout: "", stderr: "" }),
    ...extra
  });
  return out;
}

const diagnosticStatusProvider = async ({ diagnostic } = {}) =>
  (diagnostic ? detailedStatusSummary(parseStatusOutput(STATUS_TEXT), STATUS_TEXT) : { overall: "OK" });

test("diagnostic status: only the owner sees host addresses in the raw output", async () => {
  const admin = await viaRoute("status", "admin", { diagnostic: true }, { statusProvider: diagnosticStatusProvider });
  assert.equal(admin.status, 200);
  const text = JSON.stringify(admin.body);
  for (const secret of HOST_SECRETS) assert.ok(!text.includes(secret), `admin saw ${secret}: ${text}`);
  assert.ok(text.includes("Overall: OK"), "the non-address text is kept");
  const owner = await viaRoute("status", "owner", { diagnostic: true }, { statusProvider: diagnosticStatusProvider });
  assert.ok(JSON.stringify(owner.body).includes(PUBLIC_IP), "the owner keeps the public address");
});

test("diagnostic status and logs are refused below admin with no data", async () => {
  for (const tier of ["public", "player", "moderator"]) {
    const status = await viaRoute("status", tier, { diagnostic: true }, { statusProvider: diagnosticStatusProvider });
    assert.equal(status.status, 403, `status ${tier}`);
    const logs = await viaRoute("logs", tier, { service: "survival" }, { dockerLogsRunner: async () => ({ stdout: `x ${PUBLIC_IP}`, stderr: "" }) });
    assert.equal(logs.status, 403, `logs ${tier}`);
    for (const secret of HOST_SECRETS) assert.ok(!JSON.stringify([status.body, logs.body]).includes(secret), `${tier} saw ${secret}`);
  }
});

test("logs: admin gets no public, player or host addresses; owner keeps the lines", async () => {
  const stdout = [
    `join from ${PLAYER_IP}:50001 name=Alice`,
    `listening on [2001:db8::1]:7777 and ${PUBLIC_IP}`,
    "fetching https://api.example.com/v1/x done",
    "resolved db.internal.example.com ok",
    "tick 10:20:30 done"
  ].join("\n");
  const dockerLogsRunner = async () => ({ stdout, stderr: "" });
  const admin = await viaRoute("logs", "admin", { service: "survival" }, { dockerLogsRunner });
  assert.equal(admin.status, 200);
  const text = admin.body.lines.join("\n");
  for (const secret of [...HOST_SECRETS, "api.example.com"]) assert.ok(!text.includes(secret), `admin saw ${secret}: ${text}`);
  assert.ok(text.includes("name=Alice") && text.includes("10:20:30"), "ordinary text and clock times are kept");
  const owner = await viaRoute("logs", "owner", { service: "survival" }, { dockerLogsRunner });
  assert.ok(owner.body.lines.join("\n").includes(PLAYER_IP), "the owner keeps the lines");
});

// ---- stripAddresses: explicit boundaries, IPv6 forms, hostnames and URLs ----

test("stripAddresses hides IPv6 in every written form", () => {
  const forms = ["2001:db8::1", "2001:0db8:0000:0000:0000:0000:0000:0001", "::1", "fe80::1", "fe80::1%eth0",
    "::ffff:192.168.1.1", "::ffff:c0a8:0101", "64:ff9b::198.51.100.1", "2001:db8:abcd:12::"];
  const wraps = [(v) => v, (v) => `[${v}]:8080`, (v) => `host:${v}`, (v) => `addr=${v};`, (v) => `(${v}).`];
  for (const form of forms) {
    for (const wrap of wraps) {
      const input = `x ${wrap(form)} y`;
      const out = stripAddresses(input);
      assert.ok(out.includes("<hidden>"), `not hidden: ${input} -> ${out}`);
      assert.ok(!/2001|fe80|ffff|c0a8|192\.168|198\.51|abcd/i.test(out), `leaked: ${input} -> ${out}`);
    }
  }
  assert.equal(stripAddresses("host:2001:db8::1"), "host:<hidden>");
  assert.equal(stripAddresses("ip2001:db8::1"), "ip<hidden>");
});

test("stripAddresses hides IPv4 glued to letters, separators and underscores", () => {
  for (const input of ["ip10.0.0.5", "10.0.0.5_x", "a10.0.0.5b", "x=10.0.0.5,", "(203.0.113.7)", "203.0.113.7:7777", "ip=203.0.113.7."]) {
    const out = stripAddresses(input);
    assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(out), `${input} -> ${out}`);
  }
  assert.equal(stripAddresses("version 1.2.3 and 2026.12.19 done"), "version 1.2.3 and 2026.12.19 done");
});

test("stripAddresses hides URL hosts and hostnames but keeps ports and ordinary words", () => {
  assert.equal(stripAddresses("see https://admin.example.com:8443/panel?x=1 now"), "see https://<hidden>:8443/panel?x=1 now");
  assert.equal(stripAddresses("postgres://user:pw@db.internal:5432/dune"), "postgres://<hidden>:5432/dune");
  assert.equal(stripAddresses("http://[2001:db8::1]:8080/x"), "http://<hidden>:8080/x");
  assert.equal(stripAddresses("resolved db.internal.example.com ok"), "resolved <hidden> ok");
  assert.equal(stripAddresses("host.docker.internal:5432"), "<hidden>:5432");
  // A contact address is the host-detail stripper's to hide, not this one's: its local part is not a host name.
  assert.equal(stripAddresses("Contact: canary.person@example.invalid"), "Contact: canary.person@example.invalid");
  for (const kept of ["Overmap game 7777/udp", "dune-postgres is up", "see readme.md and run.sh", "Hagga_1 Current: always-on", "tick 10:20:30.123Z"]) {
    assert.equal(stripAddresses(kept), kept);
  }
});
