// Diagnostic status and logs are Admin routes, and Admin sees no host details:
// no addresses (PR for #1776) and, here, no paths, contact addresses or secrets
// either. Long output must not stall the route.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleDiscordAdapterRoute } from "../src/integrations/discord/routes.js";
import { detailedStatusSummary, parseStatusOutput } from "../src/integrations/discord/statusProvider.js";

const TOKEN = "host-scrub-tiers-test-token";
const CANARY = {
  publicIp: "45.33.77.99",
  hostDir: "/home/canaryhost/runtime",
  winDir: "C:\\Users\\canaryhost\\dune",
  relDir: "./runtime/canaryrel",
  email: "canary.person@example.invalid",
  url: "https://canary-panel.example.invalid/admin",
  secret: "canary-client-secret-7d3e9b1a5c20f8e4"
};
const TEXT = [
  "Overall: OK",
  `Server IP: ${CANARY.publicIp}`,
  `Backup file: ${CANARY.hostDir}/backups/x.dump`,
  `Windows copy: ${CANARY.winDir}\\x.dump`,
  `Relative: ${CANARY.relDir}/x`,
  `Contact: ${CANARY.email}`,
  `Panel ${CANARY.url}`,
  `client_secret=${CANARY.secret}`
].join("\n");

const workDir = mkdtempSync(join(tmpdir(), "discord-scrub-tiers-"));
const config = { auditLog: join(workDir, "audit.jsonl"), generatedDir: join(workDir, "generated") };
Object.assign(process.env, {
  DUNE_DISCORD_ADAPTER_ENABLED: "true", DUNE_DISCORD_ADAPTER_TOKEN: TOKEN,
  DISCORD_PLAYER_ROLE_IDS: "role-player", DISCORD_MODERATOR_ROLE_IDS: "role-moderator",
  DISCORD_ADMIN_ROLE_IDS: "role-admin", DISCORD_OWNER_ROLE_IDS: "role-owner"
});
delete process.env.DISCORD_OBSERVER_ROLE_IDS;
test.after(() => rmSync(workDir, { recursive: true, force: true }));

const ROLES = { admin: ["role-admin"], owner: ["role-owner"] };

async function call(route, tier, body, extra = {}) {
  const out = {};
  await handleDiscordAdapterRoute({
    req: { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } }, res: {},
    path: `/api/integrations/discord/${route}`, config,
    readJson: async () => ({ actor: { guildId: "g", channelId: "c", userId: "u", username: "tester", roleIds: ROLES[tier] }, ...body }),
    json: (_res, status, payload) => { out.status = status; out.body = payload; },
    commandRunner: async () => ({ code: 0, stdout: "", stderr: "" }),
    ...extra
  });
  return { status: out.status, body: out.body, text: JSON.stringify(out.body) };
}

const diagnostic = async ({ diagnostic: wanted } = {}) => (wanted ? detailedStatusSummary(parseStatusOutput(TEXT), TEXT) : { overall: "OK" });
const logs = async () => ({ stdout: TEXT, stderr: "" });

test("Admin's diagnostic status and logs hide addresses, paths, contact addresses, URLs and secrets", async () => {
  const status = await call("status", "admin", { diagnostic: true }, { statusProvider: diagnostic });
  const lines = await call("logs", "admin", { service: "survival" }, { dockerLogsRunner: logs });
  for (const [label, reply] of [["status", status], ["logs", lines]]) {
    assert.equal(reply.status, 200, label);
    for (const [name, value] of Object.entries(CANARY)) {
      assert.ok(!reply.text.includes(value) && !reply.text.includes(value.replace(/\\/g, "\\\\")), `admin ${label} saw ${name}: ${reply.text}`);
    }
    assert.ok(reply.text.includes("Overall: OK"), `${label} keeps the ordinary text`);
  }
});

test("the Owner keeps the raw lines (secrets are still redacted)", async () => {
  const lines = await call("logs", "owner", { service: "survival" }, { dockerLogsRunner: logs });
  assert.ok(lines.text.includes(CANARY.hostDir) && lines.text.includes(CANARY.email));
  assert.ok(!lines.text.includes(CANARY.secret));
});

test("a huge readiness or log line below Owner is scrubbed without stalling the route", async () => {
  const huge = `${"deadbeef".repeat(25_000)}:${"ab:".repeat(30_000)} ${"x@".repeat(30_000)} ${"/a".repeat(30_000)}`;
  const started = performance.now();
  const maintenance = await call("maintenance", "admin", {}, { commandRunner: async () => ({ code: 0, stdout: `OK   container dune-postgres\n${huge}\nREADY: fine`, stderr: "" }) });
  const lines = await call("logs", "admin", { service: "survival" }, { dockerLogsRunner: async () => ({ stdout: huge, stderr: "" }) });
  const elapsed = performance.now() - started;
  assert.equal(maintenance.status, 200);
  assert.equal(lines.status, 200);
  assert.ok(maintenance.body.output.includes("OK   container dune-postgres"));
  assert.ok(elapsed < 3000, `${Math.round(elapsed)} ms`);
});
