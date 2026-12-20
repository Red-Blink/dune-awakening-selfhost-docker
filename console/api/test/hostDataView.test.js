import test from "node:test";
import assert from "node:assert/strict";

import { bodyForHostView, scrubHostText, seesHostDetails, setHostRoots } from "../src/hostDataView.js";

const OWNER = { tier: "owner" };
const ADMIN = { tier: "admin" };
const MODERATOR = { tier: "moderator" };
const PLAYER = { tier: "player" };
// An API key carries the owner tier so the policy engine accepts it.
const API_KEY = { tier: "owner", apiKeyId: "key-1" };

test("only the Owner's own session sees host details", () => {
  assert.equal(seesHostDetails(OWNER), true);
  for (const session of [ADMIN, MODERATOR, PLAYER, API_KEY]) assert.equal(seesHostDetails(session), false);
});

test("addresses, contact addresses and host directories are replaced in text", () => {
  const text = [
    "Public mode advertises 45.33.77.99 while game UDP is bound on private host IP 192.168.77.88",
    "Backup file: /home/dune/dune-server/runtime/backups/base-1.dump",
    "Contact: ops.person@example.invalid",
    "link-local fe80::1ff:fe23:4567:890a and 2001:db8:0:0:0:0:0:7"
  ].join("\n");
  const shown = scrubHostText(text);
  for (const value of ["45.33.77.99", "192.168.77.88", "/home/dune", "ops.person@example.invalid", "fe80::1ff", "2001:db8"]) {
    assert.ok(!shown.includes(value), `${value} survived: ${shown}`);
  }
  assert.match(shown, /Backup file: base-1\.dump/);
  assert.match(shown, /\[address hidden\]/);
  assert.match(shown, /\[email hidden\]/);
});

test("text the pages parse is left alone", () => {
  const text = [
    "OK   Game server listening 7782/udp",
    "OK   Director 443/tcp  2026/12/19 10:15:30",
    "Listening on 127.0.0.1 and 0.0.0.0 and ::1",
    "GET /api/server/status 200",
    "see /homepage and /datasheet",
    "AUTO_UPDATE_TIME=04:30"
  ].join("\n");
  assert.equal(scrubHostText(text), text);
});

test("the install directory is hidden wherever it sits", () => {
  setHostRoots(["/dune-stack"]);
  try {
    assert.equal(scrubHostText("config in /dune-stack/runtime/generated/battlegroup.env"), "config in battlegroup.env");
    assert.equal(scrubHostText("C:\\Users\\ops\\dune\\runtime"), "runtime");
  } finally {
    setHostRoots([]);
  }
});

test("a command result keeps its shape: stdout, stderr and exit code, with the text scrubbed", () => {
  const body = { operation: "ports", stdout: "bound on 192.168.1.20\nOK 7782/udp", stderr: "see /var/log/dune/x.log", exitCode: 0 };
  for (const session of [ADMIN, MODERATOR, API_KEY]) {
    assert.deepEqual(bodyForHostView(session, body), {
      operation: "ports", stdout: "bound on [address hidden]\nOK 7782/udp", stderr: "see x.log", exitCode: 0
    });
  }
});

test("the Owner and a request with no session get the same object back", () => {
  const body = { stdout: "bound on 192.168.1.20", exitCode: 0 };
  assert.equal(bodyForHostView(OWNER, body), body);
  assert.equal(bodyForHostView(undefined, body), body);
});

test("the typed data parsed from the output is scrubbed too, and keeps its shape", () => {
  const body = {
    stdout: "Server IP: 45.33.77.99", stderr: "", exitCode: 0, schemaVersion: 1, ok: true,
    data: { summary: { overall: "RUNNING", serverIp: "45.33.77.99", population: { current: 3, capacity: 40 } }, containers: [{ name: "game", status: "Up" }] }
  };
  const shown = bodyForHostView(ADMIN, body);
  assert.equal(shown.data.summary.serverIp, "[address hidden]");
  assert.equal(shown.data.summary.overall, "RUNNING");
  assert.deepEqual(shown.data.summary.population, { current: 3, capacity: 40 });
  assert.deepEqual(shown.data.containers, body.data.containers);
});

test("nested command results (map status) and their data are scrubbed", () => {
  const body = {
    maps: { stdout: "host 10.1.2.3", exitCode: 0 }, services: { stdout: "ok", exitCode: 0 },
    data: { maps: [{ map: "Survival_1", note: "10.1.2.3" }] }
  };
  const shown = bodyForHostView(MODERATOR, body);
  assert.equal(shown.maps.stdout, "host [address hidden]");
  assert.equal(shown.data.maps[0].note, "[address hidden]");
  assert.equal(shown.data.maps[0].map, "Survival_1");
});

test("a body with no command output is not rewritten", () => {
  // Rows from the database are the working set of the staff tiers: a player's own text stays.
  const body = { rows: [{ character_name: "10.0.0.7", note: "/home/x" }] };
  assert.equal(bodyForHostView(ADMIN, body), body);
  assert.equal(bodyForHostView(ADMIN, [1, 2, 3]).length, 3);
});

test("the input is never changed, so a cached command result stays raw for the Owner", () => {
  const body = { stdout: "bound on 192.168.1.20", exitCode: 0, data: { ip: "192.168.1.20" } };
  const copy = structuredClone(body);
  bodyForHostView(ADMIN, body);
  assert.deepEqual(body, copy);
});

test("fields built from the output beside it (status, rows) are scrubbed too", () => {
  const body = {
    stdout: "Backup directory: /srv/dune/runtime/backups/db", stderr: "", exitCode: 0,
    status: { enabled: true, backupDirectory: "/srv/dune/runtime/backups/db", timer: "dune-backup.timer" },
    rows: [{ name: "base-1.dump", path: "/srv/dune/runtime/backups/db/base-1.dump", size: "1.2 MB" }]
  };
  const shown = bodyForHostView(ADMIN, body);
  assert.equal(shown.status.backupDirectory, "db");
  assert.equal(shown.status.timer, "dune-backup.timer");
  assert.deepEqual(shown.rows, [{ name: "base-1.dump", path: "base-1.dump", size: "1.2 MB" }]);
});

test("an install directory with pattern characters in its name matches only itself", () => {
  setHostRoots(["/stack/d.ne+x"]);
  try {
    assert.equal(scrubHostText("log in /stack/d.ne+x/runtime/out.log"), "log in out.log");
    assert.equal(scrubHostText("log in /stack/dXnee/runtime/out.log"), "log in /stack/dXnee/runtime/out.log");
    assert.equal(scrubHostText("see /stack/d.ne+xtra/file"), "see /stack/d.ne+xtra/file");
  } finally {
    setHostRoots([]);
  }
});
