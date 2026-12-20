// Drift guard: the minimum tier the command catalog declares for a command
// must be the minimum tier the real route handler enforces. The catalog
// derives its tier from the capability it names; the handler checks whatever
// capability its own code names, or none. If the two disagree, the bot (which
// shows and registers commands from the catalog and does not check tiers
// itself) and the console part ways, and the console is the only gate.
//
// Each route is called through the real handler with an actor of each tier.
// A request is "denied" only when the handler answers 403 not_authorized;
// any other outcome (success, a validation error, a missing backend) means
// the tier got past the policy gate.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DISCORD_ROLE_TIERS } from "../src/integrations/discord/policy.js";
import { buildCommandCatalog } from "../src/integrations/discord/commandCatalog.js";
import { handleDiscordAdapterRoute } from "../src/integrations/discord/routes.js";

const TOKEN = "tier-policy-test-token";
const ROLE_FOR_TIER = Object.freeze({
  public: [], player: ["role-player"], moderator: ["role-moderator"], admin: ["role-admin"], owner: ["role-owner"]
});

const workDir = mkdtempSync(join(tmpdir(), "discord-tier-policy-"));
const config = {
  auditLog: join(workDir, "audit.jsonl"),
  generatedDir: join(workDir, "generated"),
  // Never exists: the infra routes shell out to it, and must fail, not run.
  duneScript: join(workDir, "no-such-dune"),
  repoRoot: workDir,
  mockMode: true
};

Object.assign(process.env, {
  DUNE_DISCORD_ADAPTER_ENABLED: "true",
  DUNE_DISCORD_ADAPTER_TOKEN: TOKEN,
  DUNE_DISCORD_WRITES_ENABLED: "true",
  DISCORD_PLAYER_ROLE_IDS: "role-player",
  DISCORD_MODERATOR_ROLE_IDS: "role-moderator",
  DISCORD_ADMIN_ROLE_IDS: "role-admin",
  DISCORD_OWNER_ROLE_IDS: "role-owner"
});
delete process.env.DISCORD_OBSERVER_ROLE_IDS;
test.after(() => rmSync(workDir, { recursive: true, force: true }));

function actorFor(tier) {
  return {
    guildId: "guild-1", channelId: "channel-1", userId: "user-1", username: "tester",
    roleIds: ROLE_FOR_TIER[tier], interactionId: "interaction-1", commandName: "/dune test"
  };
}

// A database that answers every query with no rows: enough for the schema
// migration and for "not linked", never any player data.
function emptyDb() {
  const db = { transaction: (fn) => fn(db), query: async () => ({ rows: [], rowCount: 0 }) };
  return db;
}

async function call(entry, tier, bodyExtra = {}) {
  const req = { method: entry.method, headers: { authorization: `Bearer ${TOKEN}` } };
  const out = {};
  await handleDiscordAdapterRoute({
    req, res: {}, path: entry.route, config, db: emptyDb(),
    readJson: async () => ({ actor: actorFor(tier), ...bodyExtra }),
    json: (_res, status, body) => { out.status = status; out.body = body; },
    statusProvider: async () => ({}), readinessProvider: async () => ({}),
    servicesProvider: async () => ({}), populationProvider: async () => ({}),
    commandRunner: async () => ({ code: 0, stdout: "", stderr: "" }),
    dockerLogsRunner: async () => ({ code: 0, stdout: "", stderr: "" }),
    announcementsProvider: async () => ({})
  });
  return out;
}

const isDenied = (out) => out.status === 403 && out.body?.code === "not_authorized";

async function lowestAllowedTier(entry, bodyExtra, denied = isDenied) {
  for (const tier of DISCORD_ROLE_TIERS) {
    if (!denied(await call(entry, tier, bodyExtra))) return tier;
  }
  return null;
}

function flatten(catalog) {
  return catalog.groups.flatMap((group) => group.subcommands.flatMap((sub) => sub.routes.map((route) => ({ command: `${group.name} ${sub.name}`, ...route }))));
}

test("for every catalog command the route's enforced minimum tier equals the declared tier", async () => {
  const entries = flatten(buildCommandCatalog());
  assert.ok(entries.length > 20, "the catalog must not be empty");
  const checked = [];
  for (const entry of entries) {
    if (!entry.capability || !entry.routeEnforcesCapability) continue; // health, version: no tier enforced, covered below
    const enforced = await lowestAllowedTier(entry, {});
    assert.equal(enforced, entry.minTier,
      `${entry.command} (${entry.method} ${entry.route}): catalog declares ${entry.minTier}, the route enforces ${enforced}`);
    if (entry.diagnosticCapability) {
      const diagnostic = await lowestAllowedTier(entry, { diagnostic: true });
      assert.equal(diagnostic, entry.diagnosticMinTier,
        `${entry.command} diagnostic: catalog declares ${entry.diagnosticMinTier}, the route enforces ${diagnostic}`);
    }
    // A param that declares its own capability (the admin-only `player`
    // target) must be refused below its tier by the same handler.
    for (const param of entry.params.filter((candidate) => candidate.capability)) {
      const probe = await lowestAllowedTier(entry, { [param.bodyField]: "someone" }, (out) => isDenied(out) || out.body?.code === "lookup_not_allowed");
      assert.equal(probe, param.minTier,
        `${entry.command} param ${param.name}: catalog declares ${param.minTier}, the route enforces ${probe}`);
    }
    checked.push(entry.command);
  }
  assert.ok(checked.includes("data maps") && checked.includes("data backups"));
});

test("only health and version enforce no tier (every other catalog command is probed above)", () => {
  const unenforced = flatten(buildCommandCatalog()).filter((entry) => !entry.capability || !entry.routeEnforcesCapability).map((entry) => entry.command).sort();
  assert.deepEqual(unenforced, ["infra version", "server health"]);
});

test("data maps and data backups are Moderator and above, and a Player is refused", async () => {
  const entries = flatten(buildCommandCatalog());
  for (const command of ["data maps", "data backups"]) {
    const entry = entries.find((candidate) => candidate.command === command);
    assert.equal(entry.minTier, "moderator", command);
    for (const tier of ["public", "player"]) {
      assert.ok(isDenied(await call(entry, tier)), `${command} must refuse ${tier}`);
    }
    for (const tier of ["moderator", "admin", "owner"]) {
      assert.equal((await call(entry, tier)).status, 200, `${command} must serve ${tier}`);
    }
  }
});

test("backups/list refuses a GET (no actor, so no tier) and never runs the command", async () => {
  let ran = 0;
  const out = {};
  await handleDiscordAdapterRoute({
    req: { method: "GET", headers: { authorization: `Bearer ${TOKEN}` } }, res: {},
    path: "/api/integrations/discord/backups/list", config, readJson: async () => ({}),
    json: (_res, status, body) => { out.status = status; out.body = body; },
    commandRunner: async () => { ran += 1; return { code: 0, stdout: "", stderr: "" }; }
  });
  assert.equal(out.status, 403);
  assert.equal(out.body.code, "actor_required");
  assert.equal(ran, 0);
});
