// Admin, Moderator and an API key read no install directory or host path in the
// setup state, the settings, the character transfer settings or an error body
// (#1800). The Owner keeps them.
import test from "node:test";
import assert from "node:assert/strict";

import { STAFF_SURFACES, startStaffConsole } from "../test-support/staffSurfaces.js";

const options = { timeout: 300000 };
const ROUTES = [
  "/api/setup/state", "/api/settings", "/api/admin/character-transfer-settings",
  "/api/admin/items/catalog", "/api/exchange/market/items/catalog", "/api/players/21/building-unlocks",
  "/api/maps/userengine", "/api/maps/usergame?map=Survival_1"
];

test("staff read no host path in setup, settings or error bodies; the Owner still does", options, async (t) => {
  const staff = await startStaffConsole();
  try {
    await t.test("the install directory reaches the Owner", async () => {
      const { status, text } = await staff.read("owner", "/api/setup/state");
      assert.equal(status, 200);
      assert.ok(typeof JSON.parse(text).config.repoRoot === "string" && JSON.parse(text).config.repoRoot.length > 1);
      assert.ok(typeof JSON.parse(text).config.host === "string", "the bound host address is part of the Owner's config");
    });

    for (const surface of STAFF_SURFACES) {
      await t.test(`${surface} reads no host directory on these routes`, async () => {
        assert.deepEqual(await staff.leaks(surface, ROUTES), []);
      });
    }

    // A route a surface may not read answers 403; where it answers, the body keeps
    // its settings and file checks and has no install directory.
    let answered = 0;
    for (const surface of STAFF_SURFACES) {
      await t.test(`${surface} still gets the settings it may read, without the install directory`, async () => {
        for (const route of ["/api/setup/state", "/api/settings"]) {
          const { status, text } = await staff.read(surface, route);
          if (status === 403) continue;
          assert.equal(status, 200, `${surface} ${route}`);
          const body = JSON.parse(text);
          assert.ok(body.config.appName.length > 0, `${surface} ${route} lost appName`);
          assert.equal("repoRoot" in body.config, false, `${surface} ${route} has repoRoot`);
          assert.equal("host" in body.config, false, `${surface} ${route} has the bound host`);
          assert.ok(body.files, `${surface} ${route} lost files`);
          answered += 1;
        }
      });
    }
    await t.test("Admin reads the setup state (the route the issue names)", async () => {
      assert.equal((await staff.read("admin", "/api/setup/state")).status, 200);
      assert.ok(answered > 0);
    });

    await t.test("the character transfer settings keep their values and show the file by name", async () => {
      const { status, text } = await staff.read("admin", "/api/admin/character-transfer-settings");
      assert.equal(status, 200);
      const body = JSON.parse(text);
      assert.ok(body.settings && typeof body.settings === "object");
      assert.equal(body.path, "director-character-transfer.ini");
    });
  } finally {
    await staff.stop();
  }
});
