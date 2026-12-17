import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSystemBackups, validSystemArchiveName, validSystemBackupName } from "../src/services/systemBackups.js";
import { validBackupDownloadName } from "../src/services/backups.js";
import { parseBackupListRows } from "../src/statusParsers.js";
import { actionForRoute } from "../src/actions.js";
import { buildDuneArgs } from "../src/runner.js";
import { isReadAction } from "../src/apiKeyScopes.js";
import { withSecurityHeaders } from "../src/auth.js";
import { systemBackupPassphraseProblem } from "../src/services/systemBackupSchedule.js";

const ARCHIVE = "dune-system-20260830-120000-4711-9931.tar.gz.enc";
const TRAVERSAL_NAME = ["..", "..", "etc", "passwd"].join("/");
const ABSOLUTE_NAME = ["", "etc", "passwd"].join("/");
const RELATIVE_NAME = ["..", "etc", "passwd"].join("/");

function makeHost() {
  const root = mkdtempSync(join(tmpdir(), "system-backups-"));
  const directory = join(root, "runtime/backups/system");
  mkdirSync(directory, { recursive: true });
  return { root, directory, config: { repoRoot: root } };
}

test("validSystemBackupName accepts real archives and their sidecars only", () => {
  assert.equal(validSystemBackupName(ARCHIVE), true);
  assert.equal(validSystemBackupName(`${ARCHIVE}.yaml`), true);
  for (const denied of [
    `${ARCHIVE}.partial.99`,
    TRAVERSAL_NAME,
    "/etc/passwd",
    "dune-db-20260830-120000.dump",
    "evil.tar.gz.enc",
    "dune-system-20260830-120000.tar.gz.enc",
    ""
  ]) {
    assert.equal(validSystemBackupName(denied), false, denied);
  }
});

// The two namespaces must not bleed into each other: a system archive is not a
// database backup, and must not be reachable through the database download route
// or appear as a row in the database backup list.
test("a system archive is not a database backup", () => {
  assert.equal(validBackupDownloadName(ARCHIVE), false);
  assert.deepEqual(parseBackupListRows(`2026-08-30 12:00 4096 runtime/backups/system/${ARCHIVE}`), []);
});

test("listSystemBackups reads sidecars and ignores staging files", () => {
  const { directory, config } = makeHost();
  writeFileSync(join(directory, ARCHIVE), Buffer.alloc(2048));
  writeFileSync(join(directory, `${ARCHIVE}.yaml`), [
    "artifact_id: dune-system-20260830-120000-4711-9931",
    "created_at: 2026-08-30T12:00:00-04:00",
    "encryption: aes-256-ocb-gpg-aead",
    "server_title: Kovalt",
    "battlegroup_id: sh-abc-def",
    "includes_audit_log: true",
    ""
  ].join("\n"));
  writeFileSync(join(directory, "dune-system-20260901-000000-1-1.tar.gz.enc.partial.77"), "staging");
  writeFileSync(join(directory, "notes.txt"), "unrelated");

  const rows = listSystemBackups(config);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, ARCHIVE);
  assert.equal(rows[0].serverTitle, "Kovalt");
  assert.equal(rows[0].battlegroupId, "sh-abc-def");
  assert.equal(rows[0].encryption, "aes-256-ocb-gpg-aead");
  assert.equal(rows[0].hasSidecar, true);
  assert.equal(rows[0].includesAuditLog, true);
  assert.equal(rows[0].size, "2 KB");
});

// A missing field must read as false, not throw or read as truthy-string --
// this is the state of every archive from before includes_audit_log existed,
// and those archives genuinely carry no audit log.
test("listSystemBackups reads includesAuditLog as false when the sidecar predates the field", () => {
  const { directory, config } = makeHost();
  writeFileSync(join(directory, ARCHIVE), Buffer.alloc(1024));
  writeFileSync(join(directory, `${ARCHIVE}.yaml`), [
    "artifact_id: dune-system-20260830-120000-4711-9931",
    "battlegroup_id: sh-abc-def",
    ""
  ].join("\n"));

  const rows = listSystemBackups(config);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].includesAuditLog, false);
});

// Regression: sorting once fell back to the filename when created_at was absent,
// which compared "dune-system-…" against an ISO date and floated every
// sidecar-less archive to the top.
test("listSystemBackups sorts newest first even without sidecars", () => {
  const { directory, config } = makeHost();
  const names = [
    "dune-system-20260829-080000-1-1.tar.gz.enc",
    "dune-system-20260831-090000-2-2.tar.gz.enc",
    "dune-system-20260830-120000-3-3.tar.gz.enc"
  ];
  for (const name of names) writeFileSync(join(directory, name), Buffer.alloc(16));
  // Only the middle one gets a sidecar.
  writeFileSync(join(directory, `${names[1]}.yaml`), "created_at: 2026-08-31T09:00:00-04:00\n");

  assert.deepEqual(listSystemBackups(config).map((row) => row.name), [
    "dune-system-20260831-090000-2-2.tar.gz.enc",
    "dune-system-20260830-120000-3-3.tar.gz.enc",
    "dune-system-20260829-080000-1-1.tar.gz.enc"
  ]);
});

test("listSystemBackups tolerates a missing directory and an unreadable sidecar", () => {
  assert.deepEqual(listSystemBackups({ repoRoot: mkdtempSync(join(tmpdir(), "empty-")) }), []);

  const { directory, config } = makeHost();
  writeFileSync(join(directory, ARCHIVE), Buffer.alloc(8));
  writeFileSync(join(directory, `${ARCHIVE}.yaml`), "  not yaml at all");
  const rows = listSystemBackups(config);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].serverTitle, "Unknown");
});

// A GET is invisible to the mutating-route parity test, so this route's action
// assignment is the only thing keeping the archive -- which contains every
// credential on the host -- off a read-only grant.
test("the system backup routes carry their own write-shaped actions", () => {
  const download = actionForRoute(`/api/backups/system/${ARCHIVE}/download`, "GET");
  const create = actionForRoute("/api/backups/system/create", "POST");

  assert.equal(download, "backups:download-system");
  assert.equal(create, "backups:create-system");
  assert.equal(isReadAction(download), false);
  assert.equal(isReadAction(create), false);
  assert.notEqual(download, "backups:read");

  // A database archive and a system archive have independent permissions.
  assert.equal(actionForRoute("/api/backups/dune-db-20260830-120000.dump/download", "GET"), "backups:download-database");
  // And listing system backups is a genuine read.
  assert.equal(actionForRoute("/api/backups/system", "GET"), "backups:read");
});

// Deleting one of these destroys the only copy of the credentials inside it, so
// it gets its own action rather than sharing the database backups' backups:delete.
test("the system delete routes carry their own write-shaped action", () => {
  const one = actionForRoute(`/api/backups/system/${ARCHIVE}`, "DELETE");
  const selected = actionForRoute("/api/backups/system/delete-selected", "POST");
  const all = actionForRoute("/api/backups/system/delete-all", "POST");

  for (const action of [one, selected, all]) {
    assert.equal(action, "backups:delete-system");
    assert.equal(isReadAction(action), false);
  }
  // The database backup delete is a separate grant and must be unaffected.
  assert.equal(actionForRoute("/api/backups/dune-db-20260830-120000.dump", "DELETE"), "backups:delete");
});

test("system delete operations build the right dune arguments", () => {
  assert.deepEqual(buildDuneArgs("backupSystemDelete", { backup: ARCHIVE }), ["db", "delete-system", ARCHIVE]);
  assert.deepEqual(buildDuneArgs("backupSystemDeleteAll", {}), ["db", "delete-system", "--all"]);
  assert.deepEqual(
    buildDuneArgs("backupSystemDeleteSelected", { backups: [ARCHIVE, ARCHIVE] }),
    ["db", "delete-system", ARCHIVE]
  );
});

test("system delete refuses names that are not system archives", () => {
  for (const bad of [TRAVERSAL_NAME, ABSOLUTE_NAME, "dune-db-20260830-120000.dump", `${ARCHIVE}.partial.9`, ""]) {
    assert.equal(validSystemBackupName(bad), false, bad);
  }
  assert.throws(() => buildDuneArgs("backupSystemDelete", { backup: RELATIVE_NAME }), /Invalid backup name/);
});

// Download serves the sidecar too, but delete must not: a sidecar name used to
// pass the HTTP gate and only fail in the shell, surfacing as a failed task
// rather than a 400.
test("the delete gate rejects sidecar names the download gate accepts", () => {
  assert.equal(validSystemBackupName(`${ARCHIVE}.yaml`), true);
  assert.equal(validSystemArchiveName(`${ARCHIVE}.yaml`), false);

  // The archive itself passes both.
  assert.equal(validSystemBackupName(ARCHIVE), true);
  assert.equal(validSystemArchiveName(ARCHIVE), true);

  // And everything the download gate rejects, the delete gate rejects too.
  for (const bad of [TRAVERSAL_NAME, ABSOLUTE_NAME, "dune-db-20260830-120000.dump", `${ARCHIVE}.partial.9`, ""]) {
    assert.equal(validSystemArchiveName(bad), false, bad);
  }
});

// The archive is downloadable, so a degenerate passphrase is trivially
// crackable offline regardless of the KDF. This is a floor, not a policy.
test("the passphrase floor rejects degenerate input but allows real passphrases", () => {
  assert.match(systemBackupPassphraseProblem("aaaaaaaaaaaa"), /5 different characters/);
  assert.match(systemBackupPassphraseProblem("abababababab"), /5 different characters/);
  assert.match(systemBackupPassphraseProblem("short1234"), /at least 12/);
  assert.match(systemBackupPassphraseProblem("x".repeat(1025)), /too long/);
  // gpg's --passphrase-fd stops at a line break, so the rest would be ignored.
  assert.match(systemBackupPassphraseProblem("correct horse\nbattery staple"), /line breaks/);
  assert.match(systemBackupPassphraseProblem(undefined), /at least 12/);
  assert.equal(systemBackupPassphraseProblem("correct horse battery staple"), "");
  assert.equal(systemBackupPassphraseProblem("Tr0ub4dor&3xyz"), "");
});

test("the schedule and passphrase routes carry the intended actions", () => {
  assert.equal(actionForRoute("/api/backups/system/auto", "GET"), "backups:read");
  assert.equal(actionForRoute("/api/backups/system/auto", "POST"), "backups:write-config");
  for (const method of ["PUT", "DELETE"]) {
    const action = actionForRoute("/api/backups/system/passphrase", method);
    assert.equal(action, "backups:set-system-passphrase");
    assert.equal(isReadAction(action), false);
  }
  // The archive-delete regex must not swallow the passphrase route.
  assert.notEqual(actionForRoute("/api/backups/system/passphrase", "DELETE"), "backups:delete-system");
});

test("scheduled system backup operations build the right dune arguments", () => {
  assert.deepEqual(
    buildDuneArgs("backupSystemAutoEnable", { time: "03:15", intervalHours: 12, keep: 9 }),
    ["db", "auto-system", "enable", "03:15", "12", "9"]
  );
  // Defaults are explicit too: omitted CLI arguments would keep the saved policy.
  assert.deepEqual(buildDuneArgs("backupSystemAutoEnable", {}), ["db", "auto-system", "enable", "04:30", "24", "7"]);
  // A bare disable keeps the saved policy; one with fields saves them while off.
  assert.deepEqual(buildDuneArgs("backupSystemAutoDisable", {}), ["db", "auto-system", "disable"]);
  assert.deepEqual(
    buildDuneArgs("backupSystemAutoDisable", { time: "02:00", intervalHours: 48, keep: 3 }),
    ["db", "auto-system", "disable", "02:00", "48", "3"]
  );
  assert.throws(() => buildDuneArgs("backupSystemAutoDisable", { time: "02:00", intervalHours: 24, keep: 0 }));
  assert.deepEqual(buildDuneArgs("backupSystemAutoStatus", {}), ["db", "auto-system", "status"]);
  for (const bad of [{ keep: 0 }, { keep: 366 }, { intervalHours: 0 }, { intervalHours: 169 }, { time: "25:00" }]) {
    assert.throws(() => buildDuneArgs("backupSystemAutoEnable", bad), undefined, JSON.stringify(bad));
  }
});

test("listSystemBackups reports which passphrase opens each archive", () => {
  const { directory, config } = makeHost();
  writeFileSync(join(directory, ARCHIVE), "x");
  writeFileSync(join(directory, `${ARCHIVE}.yaml`), "backup_origin: automatic\npassphrase_source: saved\npassphrase_saved_at: 2026-11-09T10:00:00.000Z\n");
  const older = "dune-system-20260801-120000-1-2.tar.gz.enc";
  writeFileSync(join(directory, older), "x");
  writeFileSync(join(directory, `${older}.yaml`), "backup_origin: manual\n");

  const [scheduled, legacy] = listSystemBackups(config);
  assert.equal(scheduled.type, "Automatic Backup");
  assert.equal(scheduled.passphraseSource, "saved");
  assert.equal(scheduled.passphraseSavedAt, "2026-11-09T10:00:00.000Z");
  assert.equal(legacy.passphraseSource, "");
  assert.equal(legacy.passphraseSavedAt, "");
});

// db.sh backup_is_automatic falls back to an `origin:` key; the listing must
// agree, or the keep preview and the prune would count different archives.
test("listSystemBackups reads a legacy origin key the way the prune does", () => {
  const { directory, config } = makeHost();
  writeFileSync(join(directory, ARCHIVE), "x");
  writeFileSync(join(directory, `${ARCHIVE}.yaml`), "origin: automatic\n");
  assert.equal(listSystemBackups(config)[0].type, "Automatic Backup");
});

test("system backup downloads carry the standard security headers", () => {
  // The archive holds every credential on the host; it must not be served
  // without nosniff / frame / referrer protection the way json() applies them.
  const headers = withSecurityHeaders({ "content-type": "application/octet-stream" });
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.equal(headers["content-type"], "application/octet-stream");
});

// The two tables should read alike: Type and Source use the same vocabulary
// and the same sidecar field as enrichBackupRows does for database backups.
test("listSystemBackups derives Type and Source the way the database table does", () => {
  const { directory, config } = makeHost();
  const cases = [
    ["dune-system-20260904-120000-1-1.tar.gz.enc", "manual", "Manual Backup", "Local"],
    ["dune-system-20260903-120000-1-2.tar.gz.enc", "automatic", "Automatic Backup", "Local"],
    ["dune-system-20260902-120000-1-3.tar.gz.enc", "external", "Imported Backup", "External"],
    ["dune-system-20260905-120000-1-5.tar.gz.enc", "imported", "Imported Backup", "External"]
  ];
  for (const [name, origin] of cases) {
    writeFileSync(join(directory, name), Buffer.alloc(16));
    writeFileSync(join(directory, `${name}.yaml`), `backup_origin: ${origin}
`);
  }
  // No sidecar at all: nothing is known, so nothing is asserted.
  const orphan = "dune-system-20260901-120000-1-4.tar.gz.enc";
  writeFileSync(join(directory, orphan), Buffer.alloc(16));

  const byName = new Map(listSystemBackups(config).map((row) => [row.name, row]));
  for (const [name, , type, source] of cases) {
    assert.equal(byName.get(name).type, type, name);
    assert.equal(byName.get(name).source, source, name);
  }
  assert.equal(byName.get(orphan).type, "Unknown");
  // Local is the honest default: an archive only becomes External when
  // something writes backup_origin: external, which no import path does yet.
  assert.equal(byName.get(orphan).source, "Local");
});

// The most destructive route in the namespace: it rewrites this host's
// configuration, secrets and database from an archive.
test("the restore route carries its own write-shaped action", () => {
  const action = actionForRoute(`/api/backups/system/${ARCHIVE}/restore`, "POST");
  assert.equal(action, "backups:restore-system");
  assert.equal(isReadAction(action), false);
  assert.notEqual(action, "backups:read");
  assert.notEqual(action, "backups:restore");
});

test("restore previews by default and only applies when asked", () => {
  const preview = buildDuneArgs("backupSystemRestore", { backup: ARCHIVE });
  assert.deepEqual(preview, ["db", "restore-system", ARCHIVE, "--dry-run"]);

  const applied = buildDuneArgs("backupSystemRestore", { backup: ARCHIVE, apply: true });
  assert.ok(!applied.includes("--dry-run"), "apply must drop the dry-run flag");
  assert.deepEqual(applied, ["db", "restore-system", ARCHIVE]);
});

test("restore passes the Battlegroup identity choice through to import_db", () => {
  assert.deepEqual(
    buildDuneArgs("backupSystemRestore", { backup: ARCHIVE, apply: true, identityMode: "adopt-backup" }),
    ["db", "restore-system", ARCHIVE, "--adopt-backup-battlegroup"]
  );
  assert.deepEqual(
    buildDuneArgs("backupSystemRestore", { backup: ARCHIVE, apply: true, identityMode: "keep-current" }),
    ["db", "restore-system", ARCHIVE, "--keep-current-battlegroup"]
  );
  // An unrecognised value must not become a flag.
  assert.deepEqual(
    buildDuneArgs("backupSystemRestore", { backup: ARCHIVE, apply: true, identityMode: "nonsense" }),
    ["db", "restore-system", ARCHIVE]
  );
});

test("restore passes the audit-log choice through, independent of identity", () => {
  assert.deepEqual(
    buildDuneArgs("backupSystemRestore", { backup: ARCHIVE, apply: true, auditLogMode: "adopt-backup" }),
    ["db", "restore-system", ARCHIVE, "--adopt-backup-audit-log"]
  );
  assert.deepEqual(
    buildDuneArgs("backupSystemRestore", { backup: ARCHIVE, apply: true, auditLogMode: "keep-current" }),
    ["db", "restore-system", ARCHIVE, "--keep-current-audit-log"]
  );
  // An unrecognised value must not become a flag.
  assert.deepEqual(
    buildDuneArgs("backupSystemRestore", { backup: ARCHIVE, apply: true, auditLogMode: "nonsense" }),
    ["db", "restore-system", ARCHIVE]
  );
  // Both axes can be answered on the same restore -- a migration adopting
  // both the Battlegroup identity and the audit history at once.
  assert.deepEqual(
    buildDuneArgs("backupSystemRestore", { backup: ARCHIVE, apply: true, identityMode: "adopt-backup", auditLogMode: "adopt-backup" }),
    ["db", "restore-system", ARCHIVE, "--adopt-backup-battlegroup", "--adopt-backup-audit-log"]
  );
});

test("restore refuses a name that is not a system archive", () => {
  assert.throws(() => buildDuneArgs("backupSystemRestore", { backup: "../etc/passwd" }), /Invalid backup name/);
  assert.equal(validSystemArchiveName(`${ARCHIVE}.yaml`), false);
});
