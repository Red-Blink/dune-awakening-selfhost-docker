import test from "node:test";
import assert from "node:assert/strict";
import {
  AppearanceError,
  BASE_DYE_CAP,
  BASE_GROUP_CAP,
  baseAppearance,
  createBaseAppearanceReader,
  isStatementTimeout,
  playerAppearance,
  readSnapshot,
  vehicleAppearance
} from "../src/appearance.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";
import { assertClean } from "../test-support/appearanceWalker.js";
import {
  BARE_VEHICLE, BASE_1, BASE_2, BASE_BIG, BASE_BROKEN, BASE_EMPTY, BASE_STORED, BUGGY, NOT_A_STRING_LOOK, ODD_LOOK,
  ORNI, ORPHAN_PAWN, PLACEABLE_OF_BASE_2, PLAYER_A, PLAYER_B, SANDBIKE, SCHEMA, SEED, STORED_BACKUP, STORED_BOTH,
  STORED_NULL_LOOK, STORED_RECOVERED, bigBaseSql
} from "../test-support/appearanceFixture.js";

// Real PostgreSQL, because every case below is decided by SQL (grouping, joins,
// JSON guards, ordering): a stub that answers by SQL substring cannot fail on
// wrong SQL. Fixtures and their provenance: test-support/appearanceFixture.js.

async function withDatabase(t, run, { prepare } = {}) {
  return withIsolatedDatabase(t, {
    namePrefix: "dune_appearance",
    unavailableLabel: "the appearance integration test"
  }, async (pool) => {
    await pool.query(SCHEMA);
    await pool.query(SEED);
    if (prepare) await prepare(pool);
    return run(pgTransactionalDb(pool), pool);
  });
}

async function rejectsWith(promise, statusCode, label) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof AppearanceError, `${label}: expected an AppearanceError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.statusCode, statusCode, label);
    return true;
  });
}

// ------------------------------------------------------------------ player

test("real PostgreSQL: player appearance returns the two pawn flags and the worn and loadout pieces only", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await playerAppearance(db, String(PLAYER_A.pawn));
    assert.deepEqual(body.capabilities, { helmetShown: true, eyesOfIbadVisible: true, worn: true });
    assert.equal(body.capabilityReasons, undefined);
    assert.equal(body.helmetShown, true);
    assert.equal(body.eyesOfIbadVisible, false);

    const byTemplate = Object.fromEntries(body.worn.map((entry) => [entry.template, entry]));
    // variant and dye applied
    assert.deepEqual(byTemplate.Stillsuit_Chest_T2, { source: "worn", template: "Stillsuit_Chest_T2", variant: "MTX_Atre_CaladanTrenchcoat_Top", swatch: "StillSCharDyepackWydras" });
    // variant only: SwatchId {} is "no dye"
    assert.deepEqual(byTemplate.Stillsuit_Boots_T2, { source: "worn", template: "Stillsuit_Boots_T2", variant: "MTX_Atre_CaladanTrenchcoat_Boots", swatch: null });
    // "none" in another casing is no variant
    assert.deepEqual(byTemplate.Stillsuit_Gloves_T2, { source: "worn", template: "Stillsuit_Gloves_T2", variant: null, swatch: "StillSCharDyepackWydras" });
    // nothing applied, group short, group absent, group not an array, empty string and non-string values
    for (const template of ["Stillsuit_Helmet_T2", "Stillsuit_Pants_T2", "Stillsuit_Cloak_T2", "Stillsuit_Belt_T2", "Stillsuit_Ring_T2"]) {
      assert.deepEqual(byTemplate[template], { source: "worn", template, variant: null, swatch: null }, template);
    }
    // values that are not safe names are not served (slashes; a 16-digit run)
    assert.deepEqual(byTemplate.Stillsuit_Mask_T2, { source: "worn", template: "Stillsuit_Mask_T2", variant: null, swatch: null });
    // loadout
    assert.deepEqual(byTemplate.Sword_T3, { source: "loadout", template: "Sword_T3", variant: "MTX_Sword_Skin", swatch: "BladeDyeBlue" });
    // other inventory types and other players never appear
    assert.equal(byTemplate.Emote_Wave, undefined, "an emote container leaked in");
    assert.equal(byTemplate.Spice_Item, undefined, "an unrelated inventory leaked in");
    assert.equal(byTemplate.Atre_Cape_T4, undefined, "another player's piece leaked in");
    assert.equal(body.worn.length, 10);
    assert.deepEqual(body.worn.map((entry) => entry.source).filter((source) => source === "loadout").length, 1);
    assertClean(assert, body, "player appearance");
  });
});

test("real PostgreSQL: player appearance reads the other player's own flags and nothing of player A", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await playerAppearance(db, String(PLAYER_B.pawn));
    assert.equal(body.helmetShown, false);
    assert.equal(body.eyesOfIbadVisible, true);
    assert.deepEqual(body.worn, [{ source: "worn", template: "Atre_Cape_T4", variant: "MTX_OtherPlayer_Variant", swatch: "OtherPlayerDye" }]);
  });
});

test("real PostgreSQL: identifier-shaped template, customization and stored look values stay private", async (t) => {
  await withDatabase(t, async (db, pool) => {
    await pool.query(`
      update dune.items
      set template_id = '42',
          stats = '{"FCustomizationStats":[[],{"VariantId":"deadbeefDEADBEEF","SwatchId":"4 2"}]}'::jsonb
      where template_id = 'Atre_Cape_T4';
      update dune.recovered_vehicles set customization_id = 'deadbeefDEADBEEF'
      where vehicle_id = ${STORED_RECOVERED};
    `);
    const player = await playerAppearance(db, String(PLAYER_B.pawn));
    assert.deepEqual(player.worn, [{ source: "worn", template: null, variant: null, swatch: null }]);
    assert.equal((await vehicleAppearance(db, String(STORED_RECOVERED))).look, null);
  });
});

test("real PostgreSQL: a missing key or a non-boolean flag is null with the capability still true", async (t) => {
  await withDatabase(t, async (db, pool) => {
    await pool.query(`update dune.actors set properties = '{"BP_DunePlayerCharacter_C":{"m_bShowHelmet":"yes"}}'::jsonb where id = ${PLAYER_A.pawn}`);
    await pool.query(`update dune.actors set properties = null where id = ${PLAYER_B.pawn}`);
    const a = await playerAppearance(db, String(PLAYER_A.pawn));
    assert.equal(a.capabilities.helmetShown, true);
    assert.equal(a.helmetShown, null);
    assert.equal(a.eyesOfIbadVisible, null);
    const b = await playerAppearance(db, String(PLAYER_B.pawn));
    assert.equal(b.helmetShown, null);
    assert.equal(b.eyesOfIbadVisible, null);
  });
});

test("real PostgreSQL: player appearance answers like an unknown id for every other kind of actor", async (t) => {
  await withDatabase(t, async (db) => {
    const others = { vehicle: BUGGY, placeable: PLACEABLE_OF_BASE_2, "pawn without player state": ORPHAN_PAWN, "controller id": PLAYER_A.controller, unknown: 424242 };
    for (const [label, id] of Object.entries(others)) await rejectsWith(playerAppearance(db, String(id)), 404, label);
    await rejectsWith(playerAppearance(db, "abc"), 400, "malformed");
    await rejectsWith(playerAppearance(db, "0"), 400, "zero");
    await rejectsWith(playerAppearance(db, "-5"), 400, "negative");
    await rejectsWith(playerAppearance(db, "1.5"), 400, "fraction");
    await rejectsWith(playerAppearance(db, ""), 400, "empty");
    await rejectsWith(playerAppearance(db, "99999999999999999"), 404, "above the safe integer range");
  });
});

test("real PostgreSQL: a missing items.stats column makes the worn section unsupported, not an error", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await playerAppearance(db, String(PLAYER_A.pawn));
    assert.equal(body.capabilities.worn, false);
    assert.equal(body.worn, undefined, "an unsupported section is omitted, never null or []");
    assert.match(body.capabilityReasons.worn, /dune\.items\.stats/);
    // The flags are unaffected.
    assert.equal(body.capabilities.helmetShown, true);
    assert.equal(body.helmetShown, true);
  }, { prepare: (pool) => pool.query("alter table dune.items drop column stats") });
});

test("real PostgreSQL: a missing inventories table makes only the worn section unsupported", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await playerAppearance(db, String(PLAYER_A.pawn));
    assert.deepEqual(body.capabilities, { helmetShown: true, eyesOfIbadVisible: true, worn: false });
    assert.match(body.capabilityReasons.worn, /dune\.inventories/);
  }, { prepare: (pool) => pool.query("drop table dune.items; drop table dune.inventories") });
});

// -------------------------------------------------------------------- read-only

test("real PostgreSQL: the snapshot is read-only, repeatable-read and time-limited; a write inside it fails and changes nothing", async (t) => {
  await withDatabase(t, async (db, pool) => {
    const settings = await readSnapshot(db, async (tx) => ({
      readOnly: (await tx.query("show transaction_read_only")).rows[0].transaction_read_only,
      isolation: (await tx.query("show transaction_isolation")).rows[0].transaction_isolation,
      timeout: (await tx.query("show statement_timeout")).rows[0].statement_timeout
    }));
    assert.deepEqual(settings, { readOnly: "on", isolation: "repeatable read", timeout: "5s" });

    await assert.rejects(
      readSnapshot(db, (tx) => tx.query(`update dune.actors set class = 'tampered' where id = ${BUGGY}`)),
      /read-only transaction/i
    );
    const { rows } = await pool.query(`select class from dune.actors where id = ${BUGGY}`);
    assert.notEqual(rows[0].class, "tampered");
  });
});

test("real PostgreSQL: a statement timeout surfaces in a form the route recognises", async (t) => {
  await withDatabase(t, async (db) => {
    const error = await readSnapshot(db, async (tx) => {
      await tx.query("set local statement_timeout = 100");
      await tx.query("select pg_sleep(2)");
    }).then(() => null, (caught) => caught);
    assert.ok(error, "the slow statement was not cancelled");
    assert.equal(isStatementTimeout(error), true, `not recognised as a timeout: ${error.message}`);
  });
});

// ------------------------------------------------------------------ vehicle

test("real PostgreSQL: vehicle look comes from the world copy, with None, missing and odd values as null", async (t) => {
  await withDatabase(t, async (db) => {
    const look = async (id) => (await vehicleAppearance(db, String(id))).look;
    assert.equal(await look(BUGGY), "MTX_Buggy_Nomad");
    assert.equal(await look(SANDBIKE), null, "None is no look");
    assert.equal(await look(BARE_VEHICLE), null, "missing key is null");
    assert.equal(await look(ODD_LOOK), null, "a value that is not a safe name is not served");
    assert.equal(await look(NOT_A_STRING_LOOK), null, "a non-string value is not served");
    assert.equal(await look(ORNI), "MTX_WaterS_Light_Orni", "component keyed differently from the class name");
    const body = await vehicleAppearance(db, String(BARE_VEHICLE));
    assert.equal(body.capabilities.look, true);
    assert.equal(body.look, null);
  });
});

test("real PostgreSQL: a stored vehicle takes its look from the stored tables, recovered before backup, newest first", async (t) => {
  await withDatabase(t, async (db) => {
    const look = async (id) => (await vehicleAppearance(db, String(id))).look;
    assert.equal(await look(STORED_RECOVERED), "MTX_Stored_Recovered", "the stored row wins over the world copy");
    assert.equal(await look(STORED_BACKUP), "MTX_Stored_Backup");
    assert.equal(await look(STORED_BOTH), "MTX_Stored_Both_New", "recovered wins over backup, newest recovered row first");
    assert.equal(await look(STORED_NULL_LOOK), null, "a stored row with no look is no look, not the world copy");
  });
});

test("real PostgreSQL: a stored table without the look column falls back to the world copy and says so", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await vehicleAppearance(db, String(STORED_RECOVERED));
    assert.equal(body.look, "WorldLook_A");
    assert.equal(body.capabilities.look, true);
    assert.match(body.capabilityReasons.look, /stored/i);
    // A vehicle that is not stored carries no note.
    const plain = await vehicleAppearance(db, String(BUGGY));
    assert.equal(plain.capabilityReasons, undefined);
  }, { prepare: (pool) => pool.query("alter table dune.recovered_vehicles drop column customization_id; alter table dune.backup_vehicles drop column customization_id") });
});

test("real PostgreSQL: part dyes are counted per dye; parts without a dye are not listed", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await vehicleAppearance(db, String(BUGGY));
    assert.deepEqual(body.partDyes, [{ swatch: "VehicleDyeSand", parts: 2 }, { swatch: "VehicleDyeRed", parts: 1 }]);
    assertClean(assert, body, "vehicle appearance");
    // The sandbike's own dyed part is its own; the buggy's count did not include it.
    assert.deepEqual((await vehicleAppearance(db, String(SANDBIKE))).partDyes, [{ swatch: "VehicleDyeRed", parts: 1 }]);
    // No modules at all: supported, nothing to list.
    const bare = await vehicleAppearance(db, String(BARE_VEHICLE));
    assert.deepEqual(bare.partDyes, []);
    assert.equal(bare.capabilities.partDyes, true);
  });
});

test("real PostgreSQL: vehicle appearance answers like an unknown id for every other kind of actor", async (t) => {
  await withDatabase(t, async (db) => {
    const others = { "player pawn": PLAYER_A.pawn, placeable: PLACEABLE_OF_BASE_2, "base claim": BASE_1 + 1000, unknown: 424242 };
    for (const [label, id] of Object.entries(others)) await rejectsWith(vehicleAppearance(db, String(id)), 404, label);
    await rejectsWith(vehicleAppearance(db, "x1"), 400, "malformed");
  });
});

test("real PostgreSQL: a missing vehicle_modules table turns off part dyes only", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await vehicleAppearance(db, String(BUGGY));
    assert.deepEqual(body.capabilities, { look: true, partDyes: false });
    assert.equal(body.partDyes, undefined);
    assert.match(body.capabilityReasons.partDyes, /dune\.vehicle_modules/);
    assert.equal(body.look, "MTX_Buggy_Nomad");
  }, { prepare: (pool) => pool.query("drop table dune.vehicle_modules") });
});

// --------------------------------------------------------------------- base

test("real PostgreSQL: base appearance groups dyed pieces by building and dye, in SQL", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await baseAppearance(db, String(BASE_1));
    assert.deepEqual(body.capabilities, { dyed: true, dyes: true });
    assert.equal(body.stored, false);
    assert.deepEqual(body.dyed, [
      { name: "Fabricator_Placeable", swatch: "PlaceableDyePackHarkonnen", count: 2 },
      { name: "CustomDoor_Placeable", swatch: "PlaceableDyePackAlexin", count: 1 },
      { name: "Fabricator_Placeable", swatch: "PlaceableDyePackAtreides", count: 1 },
      { name: "SpiceSilo_Placeable", swatch: "PlaceableDyePackHarkonnen", count: 1 },
      { name: "SpiceSilo_Placeable", swatch: "Watershippers Global", count: 1 }
    ]);
    assert.deepEqual(body.dyes, [
      { swatch: "PlaceableDyePackHarkonnen", count: 3 },
      { swatch: "PlaceableDyePackAlexin", count: 1 },
      { swatch: "PlaceableDyePackAtreides", count: 1 },
      { swatch: "Watershippers Global", count: 1 }
    ]);
    assert.equal(body.dyedTruncated, false);
    assert.equal(body.dyesTruncated, false);
    assertClean(assert, body, "base appearance");
    // Not dyed, or not a dye: None in any casing, absent key, null properties, a number, an unsafe name.
    const text = JSON.stringify(body);
    for (const absent of ["PlaceableDyePackOtherBase", "PlaceableDyePackHologram", "PlaceableDyePackTotem", "dye/with slash", "a b c d e", "two  spaces", "trailing ", "1234 5678 9012", "x".repeat(129)]) {
      assert.ok(!text.includes(absent), `${absent} must not appear`);
    }
  });
});

test("real PostgreSQL: another base's dyed piece appears only on its own base", async (t) => {
  await withDatabase(t, async (db) => {
    const two = await baseAppearance(db, String(BASE_2));
    assert.deepEqual(two.dyed, [{ name: "Fabricator_Placeable", swatch: "PlaceableDyePackOtherBase", count: 1 }]);
    assert.deepEqual(two.dyes, [{ swatch: "PlaceableDyePackOtherBase", count: 1 }]);
  });
});

test("real PostgreSQL: a base with no pieces, and a building with a broken link, answer empty with a reason", async (t) => {
  await withDatabase(t, async (db) => {
    const empty = await baseAppearance(db, String(BASE_EMPTY));
    assert.deepEqual([empty.dyed, empty.dyes, empty.capabilityReasons], [[], [], undefined]);
    assert.equal(empty.capabilities.dyed, true);
    const broken = await baseAppearance(db, String(BASE_BROKEN));
    assert.deepEqual([broken.dyed, broken.dyes], [[], []]);
    assert.match(broken.capabilityReasons.dyed, /no building link/i);
  });
});

test("real PostgreSQL: a picked-up base is answered and flagged", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await baseAppearance(db, String(BASE_STORED));
    assert.equal(body.stored, true);
    assert.deepEqual(body.dyed, [{ name: "Fabricator_Placeable", swatch: "PlaceableDyePackAtreides", count: 1 }]);
  });
});

test("real PostgreSQL: base appearance answers like an unknown id for every other kind of actor", async (t) => {
  await withDatabase(t, async (db) => {
    const others = { "player pawn": PLAYER_A.pawn, vehicle: BUGGY, "another base's piece": PLACEABLE_OF_BASE_2, "the claim actor": BASE_1 + 1000, unknown: 424242 };
    for (const [label, id] of Object.entries(others)) await rejectsWith(baseAppearance(db, String(id)), 404, label);
    await rejectsWith(baseAppearance(db, "../1"), 400, "malformed");
  });
});

test("real PostgreSQL: the group cap holds at the limit and truncates one over; the dye list stays complete", async (t) => {
  await withDatabase(t, async (db) => {
    // Exactly the cap: 500 types x 1 dye.
    const atLimit = await baseAppearance(db, String(BASE_BIG));
    assert.equal(atLimit.dyed.length, BASE_GROUP_CAP);
    assert.equal(atLimit.dyedTruncated, false);
    assert.deepEqual(atLimit.dyes, [{ swatch: "GenDye1", count: BASE_GROUP_CAP }]);
    assert.equal(atLimit.dyesTruncated, false);
  }, { prepare: (pool) => pool.query(bigBaseSql({ types: BASE_GROUP_CAP, dyes: 1 })) });

  await withDatabase(t, async (db) => {
    // One over: 501 types, two dyes on the first type so dyes[] has 2 entries.
    const overBy = await baseAppearance(db, String(BASE_BIG));
    assert.equal(overBy.dyed.length, BASE_GROUP_CAP);
    assert.equal(overBy.dyedTruncated, true);
    assert.deepEqual(overBy.dyes.map((entry) => entry.swatch), ["GenDye1"]);
    assert.equal(overBy.dyes[0].count, BASE_GROUP_CAP + 1, "dyes[] counts every piece even when dyed[] is truncated");
    assert.equal(overBy.dyesTruncated, false);
  }, { prepare: (pool) => pool.query(bigBaseSql({ types: BASE_GROUP_CAP + 1, dyes: 1 })) });
});

test("real PostgreSQL: the dye cap holds at the limit and truncates one over", async (t) => {
  await withDatabase(t, async (db) => {
    const atLimit = await baseAppearance(db, String(BASE_BIG));
    assert.equal(atLimit.dyes.length, BASE_DYE_CAP);
    assert.equal(atLimit.dyesTruncated, false);
    assert.equal(atLimit.dyedTruncated, false);
  }, { prepare: (pool) => pool.query(bigBaseSql({ types: 1, dyes: BASE_DYE_CAP })) });

  await withDatabase(t, async (db) => {
    const over = await baseAppearance(db, String(BASE_BIG));
    assert.equal(over.dyes.length, BASE_DYE_CAP);
    assert.equal(over.dyesTruncated, true);
    assert.equal(over.dyed.length, BASE_DYE_CAP + 1, "dyed[] is complete while dyes[] truncates");
    assert.equal(over.dyedTruncated, false);
  }, { prepare: (pool) => pool.query(bigBaseSql({ types: 1, dyes: BASE_DYE_CAP + 1 })) });
});

test("real PostgreSQL: a schema without placeables.is_hologram turns the base leaf off instead of counting holograms", async (t) => {
  await withDatabase(t, async (db) => {
    const body = await baseAppearance(db, String(BASE_1));
    assert.deepEqual(body.capabilities, { dyed: false, dyes: false });
    assert.equal(body.dyed, undefined);
    assert.match(body.capabilityReasons.dyed, /is_hologram/);
    await rejectsWith(baseAppearance(db, "424242"), 404, "unknown id still 404");
  }, { prepare: (pool) => pool.query("alter table dune.placeables drop column is_hologram") });
});

test("real PostgreSQL: missing identity and ordering columns degrade the affected sections", async (t) => {
  await withDatabase(t, async (db, pool) => {
    await pool.query("alter table dune.buildings rename column id to legacy_id; alter table dune.items rename column id to legacy_id");
    const base = await baseAppearance(db, String(BASE_1));
    assert.deepEqual(base.capabilities, { dyed: false, dyes: false });
    assert.match(base.capabilityReasons.dyed, /dune\.buildings\.id/);
    const player = await playerAppearance(db, String(PLAYER_A.pawn));
    assert.deepEqual(player.capabilities, { helmetShown: true, eyesOfIbadVisible: true, worn: false });
    assert.match(player.capabilityReasons.worn, /dune\.items\.id/);
  });
});

// ---------------------------------------------------------- single flight and cache

test("real PostgreSQL: the base reader shares one query per base, never serves one base's answer for another, and does not cache errors", async (t) => {
  await withDatabase(t, async (db, pool) => {
    let transactions = 0;
    const counting = {
      query: (...args) => db.query(...args),
      transaction: (...args) => { transactions += 1; return db.transaction(...args); }
    };
    let clock = 1000;
    const read = createBaseAppearanceReader({ ttlMs: 30000, now: () => clock });

    const [first, second] = await Promise.all([read(counting, String(BASE_1)), read(counting, String(BASE_1))]);
    assert.equal(first, second, "concurrent callers share one answer");
    assert.equal(transactions, 1);
    assert.equal((await read(counting, String(BASE_1))).dyed.length, 5);
    assert.equal(transactions, 1, "served from the cache inside the window");

    const other = await read(counting, String(BASE_2));
    assert.equal(other.dyed[0].swatch, "PlaceableDyePackOtherBase", "a second base is never served the first base's answer");
    assert.equal(transactions, 2);

    clock += 30001;
    await read(counting, String(BASE_1));
    assert.equal(transactions, 3, "refreshed after the window");

    // An error is not remembered: the next call runs again and succeeds. A column
    // of the wrong type passes the table and column probes and fails in the query.
    await pool.query("alter table dune.actors alter column properties type text using properties::text");
    clock += 30001;
    await assert.rejects(read(counting, String(BASE_EMPTY)));
    await pool.query("alter table dune.actors alter column properties type jsonb using properties::jsonb");
    assert.deepEqual((await read(counting, String(BASE_EMPTY))).dyed, []);

    // A bad id never creates an entry or touches the database.
    const before = transactions;
    assert.throws(() => read(counting, "nope"), AppearanceError);
    assert.equal(transactions, before);
  });
});
