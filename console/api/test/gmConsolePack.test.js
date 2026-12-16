import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function fixture({ notes = "# Setup\n" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gm-console-pack-"));
  const scripts = join(root, "runtime/scripts");
  const payload = join(root, "runtime/gm-console/client-files");
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(payload, "ue4ss/Mods/DuneDevModMenu"), { recursive: true });
  copyFileSync(join(repoRoot, "runtime/scripts/gm-console.sh"), join(scripts, "gm-console.sh"));
  writeFileSync(join(payload, "dwmapi.dll"), "proxy");
  writeFileSync(join(payload, ".gitignore-note"), "keep");
  writeFileSync(join(payload, "ue4ss/Mods/DuneDevModMenu/DuneGmRelay.dll"), "old relay");
  if (notes !== null) writeFileSync(join(root, "runtime/gm-console/CLIENT-SETUP-EN.md"), notes);
  const pack = () => {
    const res = spawnSync("bash", [join(scripts, "gm-console.sh"), "pack"], { cwd: root, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };
  const entries = () => {
    const res = spawnSync("python3", ["-c",
      "import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({n: z.read(n).decode() for n in z.namelist()}))",
      join(root, "runtime/generated/gm-console-client-files.zip")], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };
  return { root, pack, entries, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("pack puts the setup notes at the ZIP's root beside the payload", () => {
  const f = fixture();
  try {
    const result = f.pack();
    assert.equal(result.ok, true);
    assert.equal(result.rebuilt, true);
    assert.deepEqual(f.entries(), { "dwmapi.dll": "proxy", "CLIENT-SETUP-EN.md": "# Setup\n" });
  } finally { f.cleanup(); }
});

test("editing the setup notes rebuilds the ZIP", () => {
  const f = fixture();
  try {
    f.pack();
    assert.equal(f.pack().rebuilt, false);
    const notes = join(f.root, "runtime/gm-console/CLIENT-SETUP-EN.md");
    writeFileSync(notes, "# Setup v2\n");
    const later = new Date(Date.now() + 60_000);
    utimesSync(notes, later, later);
    assert.equal(f.pack().rebuilt, true);
    assert.equal(f.entries()["CLIENT-SETUP-EN.md"], "# Setup v2\n");
  } finally { f.cleanup(); }
});

test("pack still works without setup notes", () => {
  const f = fixture({ notes: null });
  try {
    assert.equal(f.pack().ok, true);
    assert.deepEqual(Object.keys(f.entries()), ["dwmapi.dll"]);
  } finally { f.cleanup(); }
});

test("a notes edit that keeps the old timestamp still rebuilds the ZIP", () => {
  const f = fixture();
  try {
    f.pack();
    const notes = join(f.root, "runtime/gm-console/CLIENT-SETUP-EN.md");
    const earlier = new Date(Date.now() - 3600_000);
    writeFileSync(notes, "# Setup, fixed typo\n");
    utimesSync(notes, earlier, earlier);
    assert.equal(f.pack().rebuilt, true);
    assert.equal(f.entries()["CLIENT-SETUP-EN.md"], "# Setup, fixed typo\n");
  } finally { f.cleanup(); }
});

test("removing a payload file rebuilds the ZIP without it", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.root, "runtime/gm-console/client-files/extra.txt"), "x");
    f.pack();
    assert.ok("extra.txt" in f.entries());
    rmSync(join(f.root, "runtime/gm-console/client-files/extra.txt"));
    assert.equal(f.pack().rebuilt, true);
    assert.ok(!("extra.txt" in f.entries()));
  } finally { f.cleanup(); }
});
