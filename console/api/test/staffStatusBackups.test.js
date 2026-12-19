import test from "node:test";
import assert from "node:assert/strict";

import { backupListForSession, staffServerStatusView } from "../src/hostDataView.js";
import { statusBodyForSession } from "../src/playerScope.js";

const OWNER = { tier: "owner" };
const STAFF = [{ tier: "admin" }, { tier: "moderator" }, { tier: "owner", apiKeyId: "key-1" }];

const status = () => ({
  operation: "status", stdout: "Overall: RUNNING", stderr: "", exitCode: 0, schemaVersion: 1, ok: true,
  data: { summary: { overall: "RUNNING", title: "Arrakis", serverIp: "203.0.113.5", population: { current: 3, capacity: 40 } }, gameServers: [{ map: "Survival_1", status: "READY", uptime: "Up 2 hours" }] }
});

test("staff read the structured status without the server's own address", () => {
  for (const session of STAFF) {
    const shown = statusBodyForSession(session, status());
    assert.equal(shown.data.summary.serverIp, null);
    assert.equal(shown.data.summary.overall, "RUNNING");
    assert.deepEqual(shown.data.summary.population, { current: 3, capacity: 40 });
    assert.deepEqual(shown.data.gameServers, status().data.gameServers);
    assert.equal(shown.stdout, "Overall: RUNNING");
    assert.equal(shown.ok, true);
  }
});

test("the Owner's status body is the object itself; the Player view is still reduced", () => {
  const body = status();
  assert.equal(statusBodyForSession(OWNER, body), body);
  assert.equal(staffServerStatusView(undefined, body), body);
  const player = statusBodyForSession({ tier: "player" }, body);
  assert.equal(player.stdout, undefined);
  assert.equal(player.data.summary.serverIp, undefined);
});

test("a status body with no address, or no summary, is returned as it came", () => {
  const noAddress = { ...status(), data: { summary: { overall: "RUNNING", serverIp: null } } };
  assert.equal(staffServerStatusView({ tier: "admin" }, noAddress), noAddress);
  const failed = { stdout: "", stderr: "boom", exitCode: 1, ok: false, data: {} };
  assert.equal(staffServerStatusView({ tier: "admin" }, failed), failed);
});

const backups = () => ({
  operation: "backupList", stdout: "20261201-010101 /srv/dune/runtime/backups/db/a.dump", stderr: "", exitCode: 0, currentBattlegroupId: "bg-1",
  rows: [{ name: "a.dump", backupName: "a.dump", battlegroupId: "bg-1", created: "2026-12-01 01:01:01", createdSort: 1, size: "1.2 MB", sizeBytes: 1258291, type: "Manual Backup", source: "Local", path: "/srv/dune/runtime/backups/db/a.dump", metadata: { host: "h" } }]
});

test("below the Owner a backup entry is its name, time, size and kind, and the command text is left out", () => {
  for (const session of STAFF) {
    const shown = backupListForSession(session, backups());
    assert.equal(shown.stdout, "");
    assert.equal(shown.stderr, "");
    assert.equal(shown.exitCode, 0);
    assert.equal(shown.currentBattlegroupId, "bg-1");
    assert.deepEqual(shown.rows, [{ name: "a.dump", backupName: "a.dump", battlegroupId: "bg-1", created: "2026-12-01 01:01:01", createdSort: 1, size: "1.2 MB", sizeBytes: 1258291, type: "Manual Backup", source: "Local" }]);
  }
});

test("the Owner's backups list is unchanged", () => {
  const body = backups();
  assert.equal(backupListForSession(OWNER, body), body);
});

test("a list with no rows is an empty list, never a missing field", () => {
  assert.deepEqual(backupListForSession({ tier: "admin" }, { stdout: "x", exitCode: 0 }).rows, []);
});
