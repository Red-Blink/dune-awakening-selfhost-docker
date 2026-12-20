// maintenance, map-state, servers, ports and db used to return the dune
// script's text as it came. Below Owner a member must get the facts a command
// exists for (check rows, map modes, counts, ports) and none of the canary
// values planted in the script output: public address, private address, host
// path, contact address, secret.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleDiscordAdapterRoute } from "../src/integrations/discord/routes.js";
import * as view from "../src/integrations/discord/infraView.js";

const TOKEN = "raw-output-test-token";
const CANARY = {
  publicIp: "45.33.77.99",
  lanIp: "192.168.77.88",
  hostDir: "/home/canaryhost/runtime",
  email: "canary.person@example.invalid",
  secret: "canary-client-secret-7d3e9b1a5c20f8e4"
};

const READY_OUTPUT = [
  "OK   container dune-postgres",
  "OK   TCP 5432 postgres",
  "WAIT UDP 7777 Overmap game",
  "     dune-overmap is running, but the game port is not open yet.",
  "FAIL Survival_1 ready",
  "     dune-survival-1 logged a fatal-looking startup error.",
  `Public mode advertises ${CANARY.publicIp} while game UDP is bound on private host IP ${CANARY.lanIp}`,
  `Backup file: ${CANARY.hostDir}/backups/canary.dump`,
  `Contact: ${CANARY.email}`,
  `client_secret=${CANARY.secret}`,
  "",
  "NOT READY: one or more required checks failed."
].join("\n");

const MAPS_OUTPUT = [
  "Hagga_1                      Current: always-on      Partitions: 2   Assigned: 1",
  `DeepDesert_1                 Current: dynamic        Partitions: 1   Assigned: 0 Block: host-memory available=3GiB required=9GiB requested=6GiB reserve=2GiB swap-free=1GiB`,
  `Backup file: ${CANARY.hostDir}/backups/canary.dump`,
  `Bound to ${CANARY.lanIp}, advertised as ${CANARY.publicIp}`,
  `Contact: ${CANARY.email}`,
  `client_secret=${CANARY.secret}`
].join("\n");

const INFRA_OUTPUT = [
  "shard-1 up",
  `Public mode advertises ${CANARY.publicIp} while game UDP is bound on private host IP ${CANARY.lanIp}`,
  `Backup file: ${CANARY.hostDir}/backups/canary.dump`,
  `Contact: ${CANARY.email}`,
  `client_secret=${CANARY.secret}`
].join("\n");

const workDir = mkdtempSync(join(tmpdir(), "discord-raw-"));
const config = { auditLog: join(workDir, "audit.jsonl"), generatedDir: join(workDir, "generated") };
Object.assign(process.env, {
  DUNE_DISCORD_ADAPTER_ENABLED: "true", DUNE_DISCORD_ADAPTER_TOKEN: TOKEN,
  DISCORD_PLAYER_ROLE_IDS: "role-player", DISCORD_MODERATOR_ROLE_IDS: "role-moderator",
  DISCORD_ADMIN_ROLE_IDS: "role-admin", DISCORD_OWNER_ROLE_IDS: "role-owner"
});
delete process.env.DISCORD_OBSERVER_ROLE_IDS;
test.after(() => rmSync(workDir, { recursive: true, force: true }));

const ROLES = { public: [], player: ["role-player"], moderator: ["role-moderator"], admin: ["role-admin"], owner: ["role-owner"] };

async function call(route, tier, { stdout = "", stderr = "", code = 0 } = {}) {
  const out = {};
  await handleDiscordAdapterRoute({
    req: { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } }, res: {},
    path: `/api/integrations/discord/${route}`, config,
    readJson: async () => ({ actor: { guildId: "g", channelId: "c", userId: "u", username: "tester", roleIds: ROLES[tier] } }),
    json: (_res, status, body) => { out.status = status; out.body = body; },
    commandRunner: async () => ({ code, stdout, stderr })
  });
  return { status: out.status, body: out.body, text: JSON.stringify(out.body) };
}

const NOT_OWNER = ["player", "moderator", "admin"];

test("maintenance below Owner returns the check rows and no canary", async () => {
  for (const tier of NOT_OWNER) {
    const { status, body, text } = await call("maintenance", tier, { stdout: READY_OUTPUT, code: 1 });
    assert.equal(status, 200, tier);
    assert.equal(body.ok, false, `${tier} still learns ready or not`);
    for (const [name, value] of Object.entries(CANARY)) assert.ok(!text.includes(value), `${tier} saw ${name}`);
    for (const row of ["OK   container dune-postgres", "OK   TCP 5432 postgres", "WAIT UDP 7777 Overmap game", "FAIL Survival_1 ready"]) {
      assert.ok(body.output.includes(row), `${tier} should see "${row}"`);
    }
    assert.ok(!body.output.includes("fatal-looking"), `${tier} saw a hint line`);
    assert.ok(body.output.includes("Overall: NOT READY"), `${tier} should see the verdict`);
  }
});

test("maintenance keeps the Owner's raw text and refuses public", async () => {
  const owner = await call("maintenance", "owner", { stdout: READY_OUTPUT, code: 1 });
  assert.equal(owner.status, 200);
  assert.ok(owner.body.output.includes(CANARY.hostDir) && owner.body.output.includes(CANARY.email));
  assert.ok(!owner.body.output.includes(CANARY.secret), "the Owner's output was already redacted of secrets");
  const anon = await call("maintenance", "public", { stdout: READY_OUTPUT });
  assert.equal(anon.status, 403);
  for (const value of Object.values(CANARY)) assert.ok(!anon.text.includes(value));
});

test("maintenance below Owner with only stderr shows no stderr text", async () => {
  for (const tier of NOT_OWNER) {
    const { body, text } = await call("maintenance", tier, { stderr: `error reading ${CANARY.hostDir}/.env as ${CANARY.email}`, code: 1 });
    assert.equal(body.ok, false);
    for (const value of Object.values(CANARY)) assert.ok(!text.includes(value), tier);
    assert.ok(body.output.length > 0, "the reply still says something");
  }
});

test("map-state below Owner returns map, mode and counts and no canary", async () => {
  for (const tier of NOT_OWNER) {
    const { status, body, text } = await call("map-state", tier, { stdout: MAPS_OUTPUT });
    assert.equal(status, tier === "player" ? 403 : 200, tier);
    if (status !== 200) continue;
    for (const [name, value] of Object.entries(CANARY)) assert.ok(!text.includes(value), `${tier} saw ${name}`);
    assert.deepEqual(body.maps, [
      "Hagga_1  Current: always-on  Partitions: 2  Assigned: 1",
      "DeepDesert_1  Current: dynamic  Partitions: 1  Assigned: 0  Blocked: host memory"
    ], tier);
    assert.ok(!text.includes("GiB"), "host memory figures are dropped");
  }
});

test("map-state keeps the Owner's raw lines", async () => {
  const owner = await call("map-state", "owner", { stdout: MAPS_OUTPUT });
  assert.equal(owner.status, 200);
  assert.equal(owner.body.maps.length, MAPS_OUTPUT.split("\n").length);
  assert.ok(owner.body.output.includes(CANARY.hostDir) && owner.body.output.includes("GiB"));
});

test("servers and db below Owner hide paths, contact addresses and secrets; ports too", async () => {
  for (const route of ["servers", "ports", "db"]) {
    for (const tier of NOT_OWNER) {
      const { status, text, body } = await call(route, tier, { stdout: INFRA_OUTPUT });
      assert.equal(status, 200, `${route} ${tier}`);
      for (const name of ["hostDir", "email", "secret"]) assert.ok(!text.includes(CANARY[name]), `${route} ${tier} saw ${name}`);
      if (tier !== "admin") for (const name of ["publicIp", "lanIp"]) assert.ok(!text.includes(CANARY[name]), `${route} ${tier} saw ${name}`);
      if (route !== "ports") assert.ok(body.result.output.includes("shard-1 up"), `${route} ${tier} keeps the status text`);
    }
    const owner = await call(route, "owner", { stdout: INFRA_OUTPUT });
    if (route !== "ports") assert.ok(owner.body.result.output.includes(CANARY.hostDir), `${route} owner keeps the raw text`);
  }
});

test("an unknown tier or line shape never reaches a member", () => {
  assert.equal(view.readinessOutputForTier(`Gateway at ${CANARY.publicIp}`, undefined), "No readiness details to show.");
  assert.deepEqual(view.mapStateLinesForTier(`new line ${CANARY.hostDir}`, "admin"), []);
  assert.equal(view.readinessOutputForTier(`OK   Check at ${CANARY.lanIp}`, "player"), "OK   Check at <hidden>");
});

test("stripHostDetails leaves ports and protocols alone", () => {
  assert.equal(view.stripHostDetails(`Overmap game  7777/udp  TCP/UDP see ${CANARY.hostDir}/x by ${CANARY.email}`),
    "Overmap game  7777/udp  TCP/UDP see <hidden> by <hidden>");
});
