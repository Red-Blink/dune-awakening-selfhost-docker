// Moderator and player sessions get the generic sentence where a database or
// command error would appear: in an error response, inside a successful one and
// in an event. Messages the console writes for any reader are unchanged, and so
// are admin responses.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createDb } from "../src/db.js";
import { GENERIC_ERROR_MESSAGE, isBackendError } from "../src/errorDisclosure.js";
import { runDune } from "../src/runner.js";
import { startDiscordConsole } from "../test-support/discordConsole.js";
import { databaseUrl, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

const SCHEMA = `
  create schema dune;
  create table dune.actors (id bigint primary key, class text, map text, partition_id bigint, owner_account_id bigint);
  create table dune.player_state (
    id bigint, account_id bigint, player_controller_id bigint, player_pawn_id bigint,
    character_name text, online_status text default 'Offline'
  );
  create table dune.discord_player_links (discord_user_id text primary key, player_controller_id text unique);
  create table dune.world_partition (partition_id bigint, map text, dimension_index int, label text, server_id text, blocked boolean);
  insert into dune.world_partition values (8, 'DeepDesert_1', 0, '', '', false);
  -- Every account lookup fails with a database error.
  create view dune.accounts as select (1/0)::bigint as id, ''::text as "user", ''::text as funcom_id, ''::text as platform_id, ''::text as platform_name;
`;
const USER = "222222222222222201";
const PAWN = 21;
const DOCKER_ERROR = "Error response from daemon: No such container: dune-example";
const SCRIPT_ERROR = "/srv/dune/runtime/scripts/dune: line 3: example failure";
const options = { timeout: 120000, skip: process.platform === "win32" };

function writeScript(file, line) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\necho '${line}' >&2\nexit 1\n`);
  chmodSync(file, 0o755);
}

// A console whose account lookups, dune script and Docker client all fail.
async function withConsole(t, run) {
  await withIsolatedDatabase(t, { namePrefix: "tier_error_text", unavailableLabel: "the tier error-text test" }, async (pool, database) => {
    await pool.query(SCHEMA);
    await pool.query("insert into dune.actors values ($1, 'BP_PlayerCharacter_C', 'Hagga', 1, 100)", [PAWN]);
    await pool.query("insert into dune.player_state values ($1, 100, 11, $1, 'Duncan')", [PAWN]);
    await pool.query("insert into dune.discord_player_links values ($1, '11')", [USER]);
    const bin = await mkdtemp(join(tmpdir(), "tier-error-bin-"));
    writeScript(join(bin, "docker"), DOCKER_ERROR);
    const consoleUnderTest = await startDiscordConsole({
      env: { ADMIN_DATABASE_URL: databaseUrl(database), PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` }
    });
    writeScript(join(consoleUnderTest.tempDir, "runtime/scripts/dune"), SCRIPT_ERROR);
    const as = async (tier) => { consoleUnderTest.discord.tier = tier; return consoleUnderTest.signIn(); };
    const read = async (path, session, body) => {
      const response = await (body ? consoleUnderTest.post(path, session, body) : consoleUnderTest.get(path, session));
      const text = await response.text();
      return { status: response.status, text, body: text.startsWith("{") ? JSON.parse(text) : null };
    };
    try {
      await run({ as, read });
    } finally {
      await consoleUnderTest.stop();
      await rm(bin, { recursive: true, force: true });
    }
  });
}

test("a database error is withheld from a 400 response", options, async (t) => {
  await withConsole(t, async ({ as, read }) => {
    // One handler builds its body itself, the other uses the shared payload.
    // The customizations list answers a database fault with a 5xx like its sibling player routes; the ban route answers 400.
    for (const [path, expected] of [[`/api/players/${PAWN}/customizations`, 500], [`/api/players/${PAWN}/ban`, 400]]) {
      for (const tier of ["moderator", "player"]) {
        const session = await as(tier);
        const response = await read(path, session);
        if (response.status === 403) continue;
        assert.equal(response.status, expected, `${tier} ${path}: ${response.text}`);
        assert.equal(response.body.error, GENERIC_ERROR_MESSAGE, `${tier} ${path}: ${response.text}`);
      }
      const admin = await read(path, await as("admin"));
      assert.equal(admin.status, expected, admin.text);
      assert.match(admin.body.error, /does not exist|division by zero/);
    }
  });
});

test("a database error is withheld inside a successful response", options, async (t) => {
  await withConsole(t, async ({ as, read }) => {
    // The position and marker queries need columns this schema does not have.
    const position = `/api/players/${PAWN}/position`;
    for (const tier of ["moderator", "player"]) {
      const response = await read(position, await as(tier));
      assert.equal(response.status, 200, `${tier}: ${response.text}`);
      assert.equal(response.body.error, GENERIC_ERROR_MESSAGE, `${tier}: ${response.text}`);
      assert.equal(response.body.reason, "dune.actors transform composite columns were not available");
    }
    const moderator = await as("moderator");
    const prefix = "Player marker transform query is unsupported by this schema: ";
    const markers = await read("/api/map/players?map=HaggaBasin", moderator);
    assert.equal(markers.status, 200, markers.text);
    assert.equal(markers.body.reason, prefix + GENERIC_ERROR_MESSAGE, markers.text);

    const admin = await as("admin");
    assert.match((await read(position, admin)).body.error, /does not exist|cannot|syntax/i);
    assert.match((await read("/api/map/players?map=HaggaBasin", admin)).body.reason, /does not exist/);
  });
});

test("a database error is withheld from each entry of the combined map overlays", options, async (t) => {
  await withConsole(t, async ({ as, read }) => {
    const path = "/api/map/markers?map=HaggaBasin";
    const moderator = await read(path, await as("moderator"));
    assert.equal(moderator.status, 200, moderator.text);
    assert.equal(moderator.body.overlays.players, `Player marker transform query is unsupported by this schema: ${GENERIC_ERROR_MESSAGE}`, moderator.text);
    const admin = await read(path, await as("admin"));
    assert.match(admin.body.overlays.players, /does not exist/);
  });
});

test("a database error is withheld from the overlays route the same way", options, async (t) => {
  await withConsole(t, async ({ as, read }) => {
    const path = "/api/map/overlays?map=HaggaBasin";
    const moderator = await read(path, await as("moderator"));
    assert.equal(moderator.status, 200, moderator.text);
    assert.equal(moderator.body.overlays.players, `Player marker transform query is unsupported by this schema: ${GENERIC_ERROR_MESSAGE}`, moderator.text);
    const admin = await read(path, await as("admin"));
    assert.match(admin.body.overlays.players, /does not exist/);
  });
});

test("a command error is withheld from a warning in each list entry", options, async (t) => {
  await withConsole(t, async ({ as, read }) => {
    const path = "/api/maps/combat-state?map=DeepDesert_1";
    const prefix = "Combat state could not be resolved: ";
    const moderator = await read(path, await as("moderator"));
    assert.equal(moderator.status, 200, moderator.text);
    assert.deepEqual(moderator.body.partitions.map((row) => row.warnings), [[prefix + GENERIC_ERROR_MESSAGE]], moderator.text);
    const admin = await read(path, await as("admin"));
    assert.match(admin.body.partitions[0].warnings[0], /usersettings partition-combat-states .* failed with exit/);
  });
});

test("a command error is withheld, and the console's own messages are kept", options, async (t) => {
  await withConsole(t, async ({ as, read }) => {
    const broadcast = { title: "Notice", body: "Hello" };
    const moderator = await as("moderator");
    const published = await read("/api/admin/broadcast", moderator, broadcast);
    assert.equal(published.status, 400, published.text);
    assert.equal(published.body.error, GENERIC_ERROR_MESSAGE, published.text);
    assert.equal(published.body.reason, GENERIC_ERROR_MESSAGE, published.text);

    const memory = await read("/api/maps/memory/live", moderator);
    assert.equal(memory.status, 200, memory.text);
    assert.equal(memory.body.error, GENERIC_ERROR_MESSAGE, memory.text);

    const streamError = (text) => JSON.parse(text.match(/event: error\ndata: (.*)\n/)[1]).error;
    const stream = await read("/api/logs/postgres/stream", moderator);
    assert.equal(streamError(stream.text), GENERIC_ERROR_MESSAGE, stream.text);

    const invalid = await read("/api/admin/broadcast", moderator, { title: "Notice", body: "" });
    assert.equal(invalid.status, 400, invalid.text);
    assert.notEqual(invalid.body.error, GENERIC_ERROR_MESSAGE, invalid.text);

    const admin = await as("admin");
    assert.notEqual((await read("/api/admin/broadcast", admin, broadcast)).body.error, GENERIC_ERROR_MESSAGE);
    assert.match((await read("/api/maps/memory/live", admin)).body.error, /No such container/);
    assert.match(streamError((await read("/api/logs/postgres/stream", admin)).text), /failed with exit/);
  });
});

test("a 501 sentence written by the console is kept", options, async (t) => {
  await withConsole(t, async ({ as, read }) => {
    // This schema cannot list permission candidates, and the response says so.
    const unsupported = await read("/api/bases/permission-candidates", await as("moderator"));
    assert.equal(unsupported.status, 501, unsupported.text);
    assert.notEqual(unsupported.body.error, GENERIC_ERROR_MESSAGE, unsupported.text);
    assert.equal(unsupported.body.reason, unsupported.body.error);
  });
});

test("errors raised by the database layer and the command runner carry the backend mark", options, async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "tier_error_mark", unavailableLabel: "the error mark test" }, async (_pool, database) => {
    const previous = process.env.ADMIN_DATABASE_URL;
    process.env.ADMIN_DATABASE_URL = databaseUrl(database);
    const db = createDb({ repoRoot: tmpdir() });
    const failure = (pending) => pending.then(() => assert.fail("expected a failure"), (error) => error);
    try {
      assert.equal(isBackendError(await failure(db.query("select 1/0"))), true);
      assert.equal(isBackendError(await failure(db.transaction((tx) => tx.query("select 1/0")))), true);
      const own = await failure(db.transaction(async () => { throw new Error("Player must be offline."); }));
      assert.equal(own.message, "Player must be offline.");
      assert.equal(isBackendError(own), false, "the console's own message is not a backend error");
      const missing = await failure(runDune({ duneScript: join(tmpdir(), "no-such-dune-script") }, ["status"]));
      assert.equal(isBackendError(missing), true);
    } finally {
      await db.close();
      if (previous === undefined) delete process.env.ADMIN_DATABASE_URL;
      else process.env.ADMIN_DATABASE_URL = previous;
    }
  });
});
