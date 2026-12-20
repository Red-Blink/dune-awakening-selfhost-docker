// Admin, Moderator and an API key read the server status and the backups list
// without host details (#1797): no address, no host directory, and a backup
// entry that is a name, a time, a size and a kind.
import test from "node:test";
import assert from "node:assert/strict";

import { CANARY } from "../test-support/hostCanaries.js";
import { STAFF_SURFACES, startStaffConsole } from "../test-support/staffSurfaces.js";

const options = { timeout: 300000 };
const ROUTES = ["/api/server/status", "/api/server/status?raw=0", "/api/backups"];
const ROW_FIELDS = new Set(["name", "backupName", "battlegroupId", "created", "createdSort", "size", "sizeBytes", "type", "source"]);

test("the status and backups bodies carry no host detail for staff, and the Owner still reads them", options, async (t) => {
  const staff = await startStaffConsole();
  try {
    await t.test("the planted details reach the Owner", async () => {
      const text = (await Promise.all(ROUTES.map((route) => staff.read("owner", route)))).map((r) => r.text).join("\n");
      for (const value of [CANARY.lanIp, CANARY.publicIp, CANARY.hostDir]) assert.ok(text.includes(value), `${value} never reached an Owner response`);
    });

    for (const surface of STAFF_SURFACES) {
      await t.test(`${surface} reads no address, host directory or contact address`, async () => {
        assert.deepEqual(await staff.leaks(surface, ROUTES), []);
      });
    }

    for (const surface of ["admin", "moderator"]) {
      await t.test(`${surface} still gets the structured status`, async () => {
        const { status, text } = await staff.read(surface, "/api/server/status");
        assert.equal(status, 200);
        const body = JSON.parse(text);
        assert.equal(body.schemaVersion, 1);
        assert.ok(body.data?.summary, "data.summary is missing");
        assert.equal(body.data.summary.overall, "RUNNING");
        assert.equal(body.data.summary.serverIp, null);
        assert.match(body.stdout, /Overall status: RUNNING/);
      });
    }

    for (const surface of ["admin", "apikey"]) {
      await t.test(`${surface} gets backup entries of name, time, size and kind only`, async () => {
        const { status, text } = await staff.read(surface, "/api/backups");
        assert.equal(status, 200);
        const body = JSON.parse(text);
        assert.equal(body.stdout, "");
        assert.ok(body.rows.length > 0, "the planted backup is not listed");
        assert.equal(body.rows[0].name, "canary.dump");
        for (const row of body.rows) assert.deepEqual(Object.keys(row).filter((key) => !ROW_FIELDS.has(key)), []);
      });
    }
  } finally {
    await staff.stop();
  }
});

test("the backups list in mock mode is reduced for staff like the real one", options, async () => {
  const staff = await startStaffConsole({ env: { ADMIN_MOCK_MODE: "1" } });
  try {
    for (const surface of ["admin", "apikey"]) {
      const { status, text } = await staff.read(surface, "/api/backups");
      assert.equal(status, 200, text.slice(0, 200));
      const body = JSON.parse(text);
      assert.equal(body.stdout, "", `${surface} mock backups kept the command text`);
      assert.equal(body.stderr, "");
    }
  } finally {
    await staff.stop();
  }
});
