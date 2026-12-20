// Moderator, Admin and an API key must not read the host's addresses, host
// directories or contact address in the output of the `dune` command (#1799).
// The routes below return that output as { stdout, stderr, exitCode }; the
// pages read `stdout`, so it stays, with the host details taken out.
import test from "node:test";
import assert from "node:assert/strict";

import { CANARY, KEPT_LINES, hostClassesIn } from "../test-support/hostCanaries.js";
import { STAFF_SURFACES, startStaffConsole } from "../test-support/staffSurfaces.js";

const options = { timeout: 300000 };

// The routes named in #1799, plus the log reader that shares their command path.
const RAW_OUTPUT_ROUTES = [
  "/api/server/ports", "/api/server/doctor", "/api/server/readiness", "/api/server/services",
  "/api/server/ip-change-restart", "/api/server/restart-schedule", "/api/server/shutdown-protection",
  "/api/map/status", "/api/maps", "/api/maps/mode", "/api/maps/memory", "/api/maps/autoscaler",
  "/api/sietches", "/api/sietches/dimensions", "/api/deepdesert",
  "/api/updates/auto-game", "/api/backups/auto", "/api/backups/system/auto",
  "/api/admin/history", "/api/admin/items", "/api/admin/vehicles", "/api/admin/vehicles/structured", "/api/admin/skill-modules"
];

test("Admin, Moderator and an API key read no host detail in command output; the Owner still does", options, async (t) => {
  const staff = await startStaffConsole();
  try {
    await t.test("the planted details reach the Owner on these routes", async () => {
      const text = (await Promise.all(RAW_OUTPUT_ROUTES.map((route) => staff.read("owner", route)))).map((r) => r.text).join("\n");
      for (const value of [CANARY.lanIp, CANARY.publicIp, CANARY.hostDir, CANARY.email]) {
        assert.ok(text.includes(value), `${value} never reached an Owner response`);
      }
    });

    for (const surface of STAFF_SURFACES) {
      await t.test(`${surface} reads no address, host directory or contact address`, async () => {
        assert.deepEqual(await staff.leaks(surface, RAW_OUTPUT_ROUTES), []);
      });
    }

    // The log reader and the task reader write their answers outside json(): a
    // download, a server-sent stream, a task with no stdout field (#1799 P1).
    for (const surface of ["admin", "moderator", "apikey"]) {
      await t.test(`${surface} reads no host detail in log downloads and streams`, async () => {
        const download = await staff.read(surface, "/api/logs/orchestrator/download");
        const stream = await staff.readFor(surface, "/api/logs/orchestrator/stream");
        const plain = await staff.read(surface, "/api/logs/orchestrator");
        assert.equal(download.status, 200, `${surface} download: ${download.text.slice(0, 200)}`);
        assert.equal(stream.status, 200, `${surface} stream`);
        assert.equal(plain.status, 200, `${surface} logs`);
        for (const [name, answer] of [["download", download], ["stream", stream], ["logs", plain]]) {
          assert.deepEqual(hostClassesIn(answer.text, staff.patterns), [], `${surface} ${name}: ${answer.text.slice(0, 400)}`);
          assert.match(answer.text, /LogServer: Overall status RUNNING/, `${surface} ${name} lost its kept line`);
        }
      });
    }

    await t.test("the Owner reads the log text unchanged", async () => {
      const download = await staff.read("owner", "/api/logs/orchestrator/download");
      assert.ok(download.text.includes(CANARY.playerIp) && download.text.includes(CANARY.ipv6), download.text);
    });

    await t.test("a setup task's progress, log lines and stream carry no host detail for Admin", async () => {
      const started = await staff.post("admin", "/api/server/network-bind/fix");
      assert.equal(started.status, 202, started.text);
      const id = started.json.task.id;
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const answers = [
        await staff.read("admin", `/api/setup/tasks/${id}`),
        await staff.read("admin", "/api/setup/tasks"),
        await staff.readFor("admin", `/api/setup/tasks/${id}/stream`, 4000)
      ];
      for (const [index, answer] of answers.entries()) {
        // The task stream stays open, so the read ends by timeout (status 0) with what arrived.
        assert.equal(answer.status, index === 2 ? 0 : 200, answer.text.slice(0, 200));
        assert.ok(answer.text.length > 0);
        assert.deepEqual(hostClassesIn(answer.text, staff.patterns), [], answer.text.slice(0, 600));
        assert.match(answer.text, /Overall status: RUNNING/);
      }
      const owner = await staff.read("owner", `/api/setup/tasks/${id}`);
      assert.ok(owner.text.includes(CANARY.playerIp), "the Owner's task read lost the planted line");
    });

    // The pages parse `stdout` (ports, key=value settings, status rows): the
    // lines they read must still arrive, with the host details replaced.
    await t.test("the output the pages parse is still there for Admin and Moderator", async () => {
      for (const surface of ["admin", "moderator"]) {
        for (const route of ["/api/server/ports", "/api/server/restart-schedule", "/api/updates/auto-game"]) {
          const { status, text } = await staff.read(surface, route);
          if (status === 403) continue; // a tier that may not read the route has nothing to keep
          assert.equal(status, 200, `${surface} ${route}`);
          const body = JSON.parse(text);
          assert.equal(body.exitCode, 0);
          for (const line of KEPT_LINES) assert.ok(body.stdout.includes(line), `${surface} ${route} lost "${line}"`);
          assert.match(body.stdout, /\[address hidden\]/);
        }
      }
    });
  } finally {
    await staff.stop();
  }
});
