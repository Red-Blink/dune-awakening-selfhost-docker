import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { appendRestartHistory, clearRestartHistory, readRestartHistory, recordTaskRestart, restartDescriptor } from "../src/services/restartHistory.js";
import { startTestConsole } from "../test-support/consoleHttp.js";

test("restart history classifies battlegroup, map, and service restart tasks", () => {
  assert.equal(restartDescriptor("restartAll").scope, "battlegroup");
  assert.deepEqual(restartDescriptor("mapsRespawn", { target: 32, restartLabel: "The Pit" }), {
    scope: "map", target: "The Pit", map: "", partitionId: "32", reason: "Manual restart"
  });
  assert.equal(restartDescriptor("restartService", { service: "director" }).scope, "service");
  assert.equal(restartDescriptor("updateCheck"), null);
  // Actual game-update restarts are journaled by update.sh, including CLI
  // updates. Recording the Console task too would duplicate them, and would
  // incorrectly count no-update/stopped-Battlegroup runs as restarts.
  assert.equal(restartDescriptor("updateApply"), null);
});

test("restart history returns newest rows and the latest successful battlegroup restart", () => {
  const file = join(mkdtempSync(join(tmpdir(), "restart-history-")), "history.jsonl");
  const config = { restartHistoryFile: file };
  appendRestartHistory(file, { id: "a", startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:01:00Z", scope: "battlegroup", target: "Battlegroup", source: "Scheduled", reason: "Scheduled restart", result: "Succeeded", durationSeconds: 60 });
  appendRestartHistory(file, { id: "b", startedAt: "2026-01-02T00:00:00Z", finishedAt: "2026-01-02T00:00:05Z", scope: "map", target: "Hagga Basin", source: "Console", reason: "Manual restart", result: "Failed", durationSeconds: 5 });
  const result = readRestartHistory(config);
  assert.deepEqual(result.rows.map((row) => row.id), ["b", "a"]);
  assert.equal(result.lastBattlegroupRestart.id, "a");
});

test("completed Console restart tasks are recorded with their outcome and duration", () => {
  const file = join(mkdtempSync(join(tmpdir(), "restart-history-task-")), "history.jsonl");
  const config = { restartHistoryFile: file };
  const row = recordTaskRestart(config, {
    id: "task-1",
    operation: "restartAll",
    status: "succeeded",
    startedAt: "2026-01-03T00:00:00Z",
    finishedAt: "2026-01-03T00:01:15Z"
  });

  assert.equal(row.scope, "battlegroup");
  assert.equal(row.result, "Succeeded");
  assert.equal(row.durationSeconds, 75);
  assert.deepEqual(readRestartHistory(config).rows, [row]);
});

test("the latest Battlegroup restart remains visible beyond the table row limit", () => {
  const file = join(mkdtempSync(join(tmpdir(), "restart-history-limit-")), "history.jsonl");
  const config = { restartHistoryFile: file };
  const old = { id: "bg", finishedAt: "2026-01-01T00:00:00Z", scope: "battlegroup", result: "Succeeded" };
  const maps = Array.from({ length: 101 }, (_, index) => ({ id: `map-${index}`, scope: "map", result: "Succeeded" }));
  writeFileSync(file, [old, ...maps].map((row) => JSON.stringify(row) + "\n").join(""));

  const result = readRestartHistory(config);
  assert.equal(result.rows.length, 100);
  assert.equal(result.rows.some((row) => row.id === "bg"), false);
  assert.equal(result.lastBattlegroupRestart.id, "bg");
  assert.equal(readRestartHistory(config, { limit: 25, page: 2, scope: "map" }).rows[0].id, "map-75");
  const lastPage = readRestartHistory(config, { limit: 25, page: 999, scope: "map" });
  assert.equal(lastPage.page, 5);
  assert.deepEqual(lastPage.rows.map((row) => row.id), ["map-0"]);
  assert.equal(lastPage.total, 101);
  assert.equal(readRestartHistory(config, { scope: "battlegroup" }).rows[0].id, "bg");
});

test("clearing removes the retained journal and temporary copies without deleting unrelated logs", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "restart-history-retention-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "restart-history.jsonl");
  const config = { restartHistoryFile: file };
  writeFileSync(file, Array.from({ length: 5000 }, (_, id) => JSON.stringify({ id: `old-${id}` }) + "\n").join(""));
  appendRestartHistory(file, { id: "latest" });
  const page = readRestartHistory(config, { limit: 5000 });
  assert.equal(page.total, 5000);
  assert.equal(page.rows[0].id, "latest");
  assert.equal(page.rows.at(-1).id, "old-1");
  for (const suffix of [".tmp", ".tmp-123"]) writeFileSync(file + suffix, "");
  const otherLog = join(root, "admin-command-history.tsv");
  writeFileSync(otherLog, "");
  await clearRestartHistory(config);
  await clearRestartHistory(config);
  for (const suffix of ["", ".tmp", ".tmp-123"]) assert.equal(existsSync(file + suffix), false);
  assert.equal(existsSync(otherLog), true);
  assert.deepEqual(readRestartHistory(config).rows, []);
  appendRestartHistory(file, { id: "new-restart" });
  assert.deepEqual(readRestartHistory(config).rows.map((row) => row.id), ["new-restart"]);
});

test("restart history over HTTP pages the journal and requires a confirmed Console session to delete it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "restart-history-http-"));
  const password = "Fixture-Restart-History-Password";
  const { ready, stop } = startTestConsole({ DUNE_DOCKER_DIR: root, ADMIN_MOCK_MODE: "1", ADMIN_AUTH_DISABLED: "0", ADMIN_PASSWORD: password, ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "" });
  t.after(async () => { await stop(); rmSync(root, { recursive: true, force: true }); });
  const base = await ready;
  const url = `${base}/api/server/restart-history`;
  const file = join(root, "runtime/generated/restart-history.jsonl");
  appendRestartHistory(file, { id: "fixture" });
  assert.equal((await fetch(url, { method: "DELETE" })).status, 401);
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
  const cookie = login.headers.get("set-cookie").split(";", 1)[0];
  const { csrfToken } = await login.json();
  const headers = { cookie, "content-type": "application/json", "x-csrf-token": csrfToken };
  const page = await fetch(`${url}?pageSize=25&scope=service`, { headers }).then((response) => response.json());
  assert.equal(page.canClear, true);
  assert.deepEqual(page.rows.map((row) => row.id), ["fixture"]);
  assert.equal((await fetch(url, { method: "DELETE", headers, body: "{}" })).status, 400);
  assert.equal(existsSync(file), true);
  assert.equal((await fetch(url, { method: "DELETE", headers, body: JSON.stringify({ confirmation: "CLEAR RESTART HISTORY" }) })).status, 200);
  assert.equal(existsSync(file), false);
});
