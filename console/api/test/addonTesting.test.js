import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actionForRoute } from "../src/actions.js";
import { readAddonData, writeAddonData } from "../src/addonDataStore.js";
import { createAddonTesting, TEST_ADDON_ACTIONS } from "../src/services/addonTesting.js";
import { createZipArchive } from "../src/services/zipArchive.js";

const manifest = {
  id: "example-addon", name: "Example Addon", version: "1.0.0", type: "ui", entry: { path: "web/index.html" },
  permissions: ["files:addon-data", "rewards:grant"]
};

function archive(text, extra = []) {
  return createZipArchive([
    { name: "addon.json", content: JSON.stringify(manifest) },
    { name: "web/index.html", content: text },
    ...extra
  ]);
}

function fixture(t) {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-addon-testing-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  return { repoRoot };
}

test("testing stays separate from an installed addon with the same ID and rolls back validated builds", async (t) => {
  const config = fixture(t);
  const testing = createAddonTesting(config, { mayPreview: (id) => id === "fixture-session" });
  await writeAddonData(config, manifest.id, { key: "example", value: "Installed" });
  assert.equal(testing.publicState().enabled, false);
  await assert.rejects(testing.upload(() => archive("First"), null), { statusCode: 403 });
  testing.setEnabled(true);
  const first = (await testing.upload(() => archive("First"), null)).current;
  assert.deepEqual(first.previewPermissions, ["files:addon-data"]);
  assert.throws(() => testing.bridge(first.buildId), { statusCode: 404 });
  assert.throws(() => testing.approve(first.buildId, manifest.permissions), { statusCode: 400 });
  testing.approve(first.buildId, first.previewPermissions);
  const ticket = testing.openPreview(first.buildId, "fixture-session").split("/")[2];
  assert.equal(readFileSync(testing.content(ticket, "web/index.html"), "utf8"), "First");
  const bridge = testing.bridge(first.buildId);
  assert.throws(() => bridge.authorize("rewards:grant"), { statusCode: 403 });
  await writeAddonData(bridge.storageConfig, manifest.id, { key: "example", value: "Test" });

  const second = await testing.upload(() => archive("Second"), first.buildId);
  assert.equal(second.previous.buildId, first.buildId);
  assert.equal(second.current.version, first.version);
  assert.notEqual(second.current.sha256, first.sha256);
  assert.throws(() => testing.content(ticket, "web/index.html"), { statusCode: 404 });
  assert.equal(createAddonTesting(config).publicState().current.buildId, second.current.buildId);
  assert.equal(testing.rollback(second.current.buildId).current.buildId, first.buildId);
  assert.equal(readAddonData(testing.bridge(first.buildId).storageConfig, manifest.id, "example").value, "Test");

  const retired = testing.openPreview(first.buildId, "other-session").split("/")[2];
  assert.throws(() => testing.content(retired, "web/index.html"), { statusCode: 404 });
  const restored = testing.openPreview(first.buildId, "fixture-session").split("/")[2];
  testing.setEnabled(false);
  assert.throws(() => testing.content(restored, "web/index.html"), { statusCode: 404 });
  assert.throws(() => testing.bridge(first.buildId), { statusCode: 403 });
  testing.setEnabled(true);
  assert.equal(testing.publicState().current.approved, false);
  assert.equal(testing.remove(first.buildId).current, null);
  assert.equal(readAddonData(config, manifest.id, "example").value, "Installed");
  assert.deepEqual(readdirSync(join(config.repoRoot, "runtime/addons/testing/builds")), []);
});

test("preview shows packaged cover before approval, rejects replacements and restores prior art", async t => {
  const testing = createAddonTesting(fixture(t));
  testing.setEnabled(true);
  const file = readFileSync(new URL("../../web/src/features/addons/covers/leadership.webp", import.meta.url));
  const upload = (cover, content, id) => testing.upload(() => createZipArchive([
    { name: "addon.json", content: JSON.stringify({ ...manifest, cover }) },
    { name: "web/index.html", content: "Example" },
    ...(content ? [{name:"cover.webp", content}] : [])
  ]), id);
  const first = (await upload("cover.webp", file, null)).current;
  assert.equal(first.approved, false);
  assert.equal(first.cover, file.toString("base64"));
  assert.match(first.coverSha256, /^[a-f0-9]{64}$/);
  for (const [path, bytes] of [["https://example.test/image",file], ["cover.webp",null],
    ["cover.webp", Buffer.from("<svg/>")], ["cover.webp",Buffer.alloc(262145)], [undefined,file]]) {
    await assert.rejects(upload(path, bytes, first.buildId), {statusCode:400});
    assert.equal(testing.publicState().current.coverSha256, first.coverSha256);
  }
  const next = (await testing.upload(() => archive("Legacy"), first.buildId)).current;
  assert.equal(next.cover, undefined);
  assert.equal(testing.rollback(next.buildId).current.cover, first.cover);
  assert.equal(actionForRoute("/api/addons/cover","GET"), "addons:read");
});

test("failed packages and concurrent updates preserve the current test build", async (t) => {
  const config = fixture(t);
  const testing = createAddonTesting(config);
  testing.setEnabled(true);
  const first = (await testing.upload(() => archive("First"), null)).current;
  for (const invalid of [Buffer.from("broken"), archive("Duplicate", [{ name: "web/index.html", content: "Duplicate" }]),
    createZipArchive([{ name: "web/index.html", content: "No manifest" }]),
    createZipArchive([{ name: "addon.json", content: JSON.stringify(manifest) }])]) {
    await assert.rejects(testing.upload(() => invalid, first.buildId), { statusCode: 400 });
    assert.equal(testing.publicState().current.buildId, first.buildId);
  }

  let finishUpload;
  const replacement = testing.upload(() => new Promise((resolve) => { finishUpload = resolve; }), first.buildId);
  await assert.rejects(testing.upload(() => archive("Premature"), first.buildId), { statusCode: 409 });
  assert.throws(() => testing.remove(first.buildId), { statusCode: 409 });
  finishUpload(archive("Second"));
  const result = await replacement;
  await assert.rejects(testing.upload(() => archive("Stale"), first.buildId), { statusCode: 409 });
  assert.equal(testing.publicState().current.buildId, result.current.buildId);
  assert.equal(existsSync(join(config.repoRoot, "runtime/addons/installed", manifest.id)), false);
});

test("all test controls use their own authorization action and previews only expose typed actions", () => {
  assert.equal(actionForRoute("/api/addons/testing", "GET"), "addons:testing");
  assert.equal(actionForRoute("/api/addons/testing/build", "POST"), "addons:testing");
  assert.equal(actionForRoute("/api/addons/testing/build", "DELETE"), "addons:testing");
  assert.equal(actionForRoute("/api/addons/testing/preview", "POST"), "addons:testing");
  assert.equal(actionForRoute(`/api/addons/testing/${"a".repeat(36)}/bridge`, "POST"), "addons:testing");
  assert.ok(TEST_ADDON_ACTIONS.has("addon.storage.put"));
  for (const action of ["rewards.deliver", "players.message.send", "scheduler.schedule.set", "database.query", "database.execute", "admin.items.grant"]) {
    assert.equal(TEST_ADDON_ACTIONS.has(action), false);
  }
});
