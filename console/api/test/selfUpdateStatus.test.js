import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initializeSelfUpdateStatus, readSelfUpdateStatus } from "../src/services/selfUpdateStatus.js";

const RUN_ID = "123e4567-e89b-42d3-a456-426614174000";

test("failed detached updates expose provider limits only from the matching run", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-self-update-limit-"));
  try {
    const path = initializeSelfUpdateStatus(root, RUN_ID);
    writeFileSync(path, readFileSync(path, "utf8").replace("state=running", "state=failed"));
    const log = join(root, "runtime/generated/web-self-update.log");
    writeFileSync(log, `Console update run: ${RUN_ID}\n${"build output\n".repeat(10000)}docker: Error response from daemon: toomanyrequests: You have reached your unauthenticated pull rate limit.\n`);
    assert.equal(readSelfUpdateStatus(root, RUN_ID).message, "Docker Hub request limit reached. Try again later; no retry time was provided.");
    writeFileSync(log, "Console update run: another-run\ndocker: Error response from daemon: toomanyrequests\n");
    assert.equal(readSelfUpdateStatus(root, RUN_ID).message, "Starting the update helper.");
    writeFileSync(log, `Console update run: ${RUN_ID}\nregistry.funcom.com HTTP response 403 Forbidden\n`);
    assert.equal(readSelfUpdateStatus(root, RUN_ID).message, "Starting the update helper.");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("installation failures report only matching, safe milestones and advice", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-install-failure-"));
  try {
    const path = initializeSelfUpdateStatus(root, RUN_ID);
    const state = readFileSync(path, "utf8").replace("state=running", "state=failed")
      .replace("stage=launching", "stage=installing").replace("percent=1", "percent=62")
      .replace("Starting the update helper.", "Console update failed. Review runtime/generated/web-self-update.log for details.");
    writeFileSync(path, state);
    const log = join(root, "runtime/generated/web-self-update.log");
    const header = "Console update run: " + RUN_ID + "\n";
    const read = () => readSelfUpdateStatus(root, RUN_ID);
    assert.match(read().message, /did not report a specific cause/);
    writeFileSync(log, "Console update run: other\n" + header + "Blocked project file:\n");
    assert.match(read().message, /did not report a specific cause/);
    writeFileSync(log, header + "Backing up current stack files to:\n/private/location\nRemoving project-managed files from the current release...\nBlocked project file:\nprivate-token\n");
    const failure = read();
    assert.equal(failure.percent, 62);
    assert.match(failure.message, /ownership/);
    assert.deepEqual(failure.events, ["Started backing up the current files.", "Started replacing the previous release files."]);
    assert.doesNotMatch(JSON.stringify(failure), /private|token/);
    for (const [error, expected] of [
      ["tar: No space left on device", /storage space/],
      ["Read-only file system", /read-only/],
      ["Downloaded release tag v1, but installed VERSION is v2.", /release tag/],
      ["Could not resolve host: private", /DNS/],
      ["Dune Docker Console build timed out after 900 seconds.", /timed out/],
      ["Cannot connect to the Docker daemon", /Docker is running/],
      ["tar: Permission denied", /denied access/],
      ["unrecognized output", /did not report a specific cause/]
    ]) {
      writeFileSync(log, header + "noise\n".repeat(14000) + error);
      assert.match(read().message, expected);
    }
    writeFileSync(path, state.replace(/^message=.*$/m, "message=Specific helper failure."));
    writeFileSync(log, header + "Permission denied");
    assert.equal(read().message, "Specific helper failure.");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("self-update status returns a bounded pending result before the helper writes", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-self-update-status-"));
  try {
    assert.deepEqual(readSelfUpdateStatus(root, RUN_ID), {
      runId: RUN_ID,
      state: "pending",
      stage: "launching",
      percent: 1,
      message: "Waiting for the update helper to start."
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("self-update status is initialized durably before the detached helper starts", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-self-update-status-"));
  const now = Date.parse("2026-08-24T21:04:18Z");
  try {
    const path = initializeSelfUpdateStatus(root, RUN_ID, now);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.match(readFileSync(path, "utf8"), /^state=running$/m);
    assert.deepEqual(readSelfUpdateStatus(root, RUN_ID, { now: now + 1000 }), {
      runId: RUN_ID,
      state: "running",
      stage: "launching",
      percent: 1,
      message: "Starting the update helper.",
      startedAt: "2026-08-24T21:04:18.000Z",
      updatedAt: "2026-08-24T21:04:18.000Z",
      finishedAt: null
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing legacy progress recovers after the replacement Console starts", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-self-update-status-"));
  try {
    const result = readSelfUpdateStatus(root, RUN_ID, {
      taskStartedAt: "2026-08-24T21:04:18Z",
      consoleStartedAt: Date.parse("2026-08-24T21:05:21Z"),
      now: Date.parse("2026-08-24T21:05:30Z")
    });
    assert.equal(result.state, "succeeded");
    assert.equal(result.recovered, true);
    assert.equal(result.percent, 100);
    assert.match(result.message, /updated Console is running/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("initialized launch progress recovers if the replacement Console starts before the helper finalizes it", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-self-update-status-"));
  const startedAt = Date.parse("2026-08-24T21:04:18Z");
  try {
    initializeSelfUpdateStatus(root, RUN_ID, startedAt);
    const result = readSelfUpdateStatus(root, RUN_ID, {
      consoleStartedAt: startedAt + 63_000,
      now: startedAt + 70_000
    });
    assert.equal(result.state, "succeeded");
    assert.equal(result.recovered, true);
    assert.match(result.message, /did not finish its progress record/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing or untouched launch progress fails instead of waiting forever", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-self-update-status-"));
  const startedAt = Date.parse("2026-08-24T21:04:18Z");
  try {
    const missing = readSelfUpdateStatus(root, RUN_ID, {
      taskStartedAt: new Date(startedAt).toISOString(),
      consoleStartedAt: startedAt - 60_000,
      now: startedAt + 120_000
    });
    assert.equal(missing.state, "failed");
    assert.match(missing.message, /did not report progress within two minutes/i);

    initializeSelfUpdateStatus(root, RUN_ID, startedAt);
    const untouched = readSelfUpdateStatus(root, RUN_ID, { now: startedAt + 120_000 });
    assert.equal(untouched.state, "failed");
    assert.match(untouched.message, /did not begin within two minutes/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("self-update status validates and normalizes a durable helper result", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-self-update-status-"));
  const directory = join(root, "runtime", "generated", "self-update-status");
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${RUN_ID}.env`), [
      `run_id=${RUN_ID}`,
      "state=failed",
      "stage=building",
      "percent=124",
      "message=npm ci timed out\u0000",
      "started_at=2026-08-18T07:00:00+00:00",
      "updated_at=not-a-date",
      "finished_at=2026-08-18T07:30:00+00:00"
    ].join("\n"));

    assert.deepEqual(readSelfUpdateStatus(root, RUN_ID), {
      runId: RUN_ID,
      state: "failed",
      stage: "building",
      percent: 100,
      message: "npm ci timed out",
      startedAt: "2026-08-18T07:00:00+00:00",
      updatedAt: null,
      finishedAt: "2026-08-18T07:30:00+00:00"
    });
    assert.throws(() => readSelfUpdateStatus(root, "../../etc/passwd"), /Invalid console update run ID/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an interrupted rebuild is recoverable after its helper exits, even after the Console reboots", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-self-update-interrupted-"));
  const startedAt = Date.parse("2026-08-24T21:04:18Z");
  try {
    const file = initializeSelfUpdateStatus(root, RUN_ID, startedAt);
    const building = readFileSync(file, "utf8").replace("stage=launching\npercent=1", "stage=building\npercent=83");
    writeFileSync(file, building);
    const options = { consoleStartedAt: startedAt + 3600_000, now: startedAt + 3610_000 };
    assert.equal(readSelfUpdateStatus(root, RUN_ID, { ...options, helperActive: true }).state, "running");
    const result = readSelfUpdateStatus(root, RUN_ID, { ...options, helperActive: false });
    assert.equal(result.state, "failed");
    assert.equal(result.stage, "interrupted");
    assert.equal(result.percent, 83);
    assert.match(result.message, /Reinstall Console Files/);
    assert.match(result.message, /web-self-update\.log/);
    // If the helper just finished, its recorded result wins over its absence.
    writeFileSync(file, building.replace("state=running", "state=succeeded"));
    assert.equal(readSelfUpdateStatus(root, RUN_ID, { ...options, helperActive: false }).state, "succeeded");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("self-update status rejects mismatched or corrupt helper state", () => {
  const root = mkdtempSync(join(tmpdir(), "dune-self-update-status-"));
  const directory = join(root, "runtime", "generated", "self-update-status");
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${RUN_ID}.env`), `run_id=aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa\nstate=running\n`);
    assert.throws(() => readSelfUpdateStatus(root, RUN_ID), /does not match/);
    writeFileSync(join(directory, `${RUN_ID}.env`), `run_id=${RUN_ID}\nstate=unknown\n`);
    assert.throws(() => readSelfUpdateStatus(root, RUN_ID), /invalid state/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
