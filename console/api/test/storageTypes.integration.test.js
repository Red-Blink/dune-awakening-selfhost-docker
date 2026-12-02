import test from "node:test";
import assert from "node:assert/strict";
import { listStorage, liveMapStorage, storageBuildingTypeKeys } from "../src/duneDb.js";
import { pgTransactionalDb, withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

// Only the columns the two storage queries touch (the list also reads the inventory capacity and item volume columns).
const SCHEMA = `
  create schema dune;
  create type dune.vector as (x double precision, y double precision, z double precision);
  create type dune.transform as (location dune.vector);
  create table dune.actors (id bigint primary key, map text, partition_id int, class text, transform dune.transform, owner_account_id bigint);
  create table dune.placeables (id bigint primary key, building_type text, is_hologram boolean default false, owner_entity_id bigint default 7);
  create table dune.permission_actor (actor_id bigint primary key, actor_name text);
  create table dune.permission_actor_rank (permission_actor_id bigint, player_id bigint, rank int);
  create table dune.inventories (id bigint primary key, actor_id bigint, max_item_count int, max_item_volume real);
  create table dune.items (id bigint primary key, inventory_id bigint, volume_override real);
  create table dune.actor_fgl_entities (entity_id bigint, actor_id bigint);
  create table dune.player_state (account_id bigint, character_name text);
`;

const STORED = [
  "SpiceSilo_Placeable",
  "GenericContainer_Placeable",
  "StorageContainer_Placeable",
  "MediumStorageContainer_Placeable",
  "Developer_StorageContainer_Placeable",
  "SmallStorageContainer_Placeable",
  "AmmoContainer_Placeable",
  "C4ComponentsContainer_Placeable",
  "MedicalContainer_Placeable",
  "C4OreContainer_Placeable",
  "SandContainer_Placeable",
  "C4SchematicContainer_Placeable"
];

test("real PostgreSQL: the storage list and live-map markers match every storage type, and only those", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_storage_types" }, async (pool) => {
    await pool.query(SCHEMA);
    const types = [...STORED, "OreContainer_Placeable", "Fabricator_Placeable", "SmallOreRefinery_Placeable"];
    for (const [index, type] of types.entries()) {
      const id = index + 1;
      await pool.query("insert into dune.actors values ($1, $2, 1, 'x', row(row(1, 2, 3))::dune.transform)", [id, id % 2 ? "Survival_1" : "DeepDesert"]);
      await pool.query("insert into dune.placeables (id, building_type) values ($1, $2)", [id, type]);
    }
    // A named container keeps its own name.
    await pool.query("insert into dune.permission_actor values (3, 'Water store')");
    const db = pgTransactionalDb(pool);

    const list = await listStorage(db);
    const listed = new Set(list.rows.map((row) => row.class));
    for (const type of STORED) assert.ok(listed.has(type), `${type} missing from the storage list`);
    assert.ok(!listed.has("Fabricator_Placeable") && !listed.has("SmallOreRefinery_Placeable"), "non-storage placeables must not be listed");
    assert.equal(list.rows.length, STORED.length + 1);
    assert.equal(list.rows.find((row) => Number(row.id) === 3).name, "Water store");
    assert.equal(list.rows.find((row) => row.class === "C4OreContainer_Placeable").name, "Mineral Vault");

    const markers = await liveMapStorage(db);
    assert.equal(markers.capabilities.storage, true, markers.reason);
    assert.equal(markers.rows.length, STORED.length + 1);
    const deep = await liveMapStorage(db, "DeepDesert");
    assert.ok(deep.rows.length > 0);
    assert.ok(deep.rows.every((row) => row.map === "DeepDesert"), "the map filter must still apply next to the bound type list");
    assert.equal(deep.rows.length, markers.rows.filter((row) => row.map === "DeepDesert").length);

    // Every type the Bases inventory table knows is a storage type here.
    assert.equal(storageBuildingTypeKeys().length, 18);
  });
});
