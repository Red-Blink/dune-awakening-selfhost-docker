import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYNTHETIC_DISCORD_ID } from "../test-support/syntheticIds.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

test("read-only release checks have bounded curl time without changing install retries", () => {
  const source = readFileSync(join(repoRoot, "runtime/scripts/self-update.sh"), "utf8");
  const start = source.indexOf("api_curl_common_args() {");
  const end = source.indexOf("\n}", start) + 2;
  const fn = source.slice(start, end);
  const run = cmd => spawnSync("bash", ["-c", `${fn}\ngithub_curl_headers() { :; }\ncmd="$1"\napi_curl_common_args`, "test", cmd], { encoding: "utf8" });
  for (const cmd of ["check", "status"]) {
    const result = run(cmd);
    assert.equal(result.status, 0, result.stderr);
    const args = result.stdout.trim().split("\n");
    assert.equal(args[args.indexOf("--max-time") + 1], "15");
    assert.equal(args[args.indexOf("--retry") + 1], "0");
  }
  const install = run("install");
  assert.equal(install.status, 0, install.stderr);
  const args = install.stdout.trim().split("\n");
  assert.equal(args[args.indexOf("--max-time") + 1], "60");
  assert.equal(args[args.indexOf("--retry") + 1], "2");
});

test("local-state backup snapshots active audit files and keeps archive failures fatal", () => {
  const root = mkdtempSync(join(tmpdir(), "arrakis-state-snapshot-"));
  try {
    const source = readFileSync(join(repoRoot, "runtime/scripts/self-update.sh"), "utf8");
    const fn = source.slice(source.indexOf("local_state_paths() {"), source.indexOf("\nrestore_local_state_file_if_needed()"));
    const generated = join(root, "runtime/generated"), bin = join(root, "bin"), backup = join(root, "backup");
    mkdirSync(generated, { recursive: true }); mkdirSync(bin); mkdirSync(backup);
    const audit = join(generated, "care-package-grants.jsonl");
    writeFileSync(audit, '{"id":1}\n{"partial":', { mode: 0o600 });
    writeFileSync(join(generated, "care-package-grant-receipts.json"), '[{"kitId":"starter"}]', { mode: 0o600 });
    writeFileSync(join(generated, "care-package-first-online-claims.json"), '{"version":1,"players":{},"aliases":{}}', { mode: 0o600 });
    writeFileSync(join(root, ".env"), "TEST_SETTING=preserved\n", { mode: 0o600 });
    const realTar = spawnSync("which", ["tar"], { encoding: "utf8" }).stdout.trim();
    // Start an active writer only once tar is invoked: the snapshot must be isolated.
    writeFileSync(join(bin, "tar"), `#!/usr/bin/env bash
set -eu
if [ "\${FAIL_ARCHIVE:-0}" = 1 ]; then exit 2; fi
(while true; do printf '%s\\n' '{"id":2}' >> "$AUDIT"; sleep .001; done) &
writer=$!
trap 'kill "$writer" 2>/dev/null || true; wait "$writer" 2>/dev/null || true' EXIT
sleep .05
"$REAL_TAR" "$@"
`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, AUDIT: audit, REAL_TAR: realTar };
    const run = (extra={}) => spawnSync("bash", ["-c", `set -euo pipefail\n${fn}\nbackup_local_state "$1"`, "test", backup], { cwd: root, env: { ...env, ...extra }, encoding: "utf8" });
    const result = run(); assert.equal(result.status, 0, result.stderr);
    const archive = join(backup, "local-state.tgz");
    const extract = path => spawnSync(realTar, ["-xOzf", archive, path], { encoding: "utf8" });
    assert.equal(extract("runtime/generated/care-package-grants.jsonl").stdout, '{"id":1}\n');
    assert.equal(extract(".env").stdout, "TEST_SETTING=preserved\n");
    assert.equal(extract("runtime/generated/care-package-grant-receipts.json").stdout, '[{"kitId":"starter"}]');
    assert.equal(extract("runtime/generated/care-package-first-online-claims.json").stdout, '{"version":1,"players":{},"aliases":{}}');
    assert.equal(statSync(archive).mode & 0o777, 0o600);
    assert.ok(readFileSync(audit,"utf8").includes('{"id":2}'));
    assert.equal(readdirSync(backup).some(name=>name.startsWith(".local-state")), false);
    const original = readFileSync(archive);
    assert.notEqual(run({ FAIL_ARCHIVE: "1" }).status, 0);
    assert.deepEqual(readFileSync(archive), original, "failed archive cannot replace the last good backup");
    assert.equal(readdirSync(backup).some(name=>name.startsWith(".local-state")), false);
    mkdirSync(join(generated, "usersettings.json"));
    const unreadable = run();
    assert.equal(unreadable.status, 13, "unreadable state must fail the backup");
    assert.match(unreadable.stderr, /cannot preserve local state file runtime\/generated\/usersettings\.json/i);
    assert.match(unreadable.stderr, /bash runtime\/scripts\/repair-host-runtime-permissions\.sh/);
    assert.doesNotMatch(unreadable.stderr, /Traceback|PermissionError/);
    assert.deepEqual(readFileSync(archive), original);
    assert.equal(readdirSync(backup).some(name=>name.startsWith(".local-state")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("self-update preflight explains how to repair unreadable local state", () => {
  const root = mkdtempSync(join(tmpdir(), "arrakis-state-permissions-"));
  try {
    const source = readFileSync(join(repoRoot, "runtime/scripts/self-update.sh"), "utf8");
    const functions = source.slice(
      source.indexOf("local_state_paths() {"),
      source.indexOf("\nensure_self_update_preflight()")
    );
    const blocked = join(root, "runtime/generated/director-capacity.ini");
    mkdirSync(blocked, { recursive: true });
    const result = spawnSync("bash", ["-c", `${functions}\nensure_local_state_readable`], {
      cwd: root,
      encoding: "utf8"
    });

    assert.equal(result.status, 13);
    assert.match(result.stdout, /local state file is not readable by the current user/i);
    assert.match(result.stdout, /runtime\/generated\/director-capacity\.ini/);
    assert.match(result.stdout, /bash runtime\/scripts\/repair-host-runtime-permissions\.sh/);
    assert.match(result.stdout, /No release files were replaced\./);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /Traceback|PermissionError/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("self-update preflight repairs unreadable local state once before failing", () => {
  const source = readFileSync(join(repoRoot, "runtime/scripts/self-update.sh"), "utf8");
  const functions = source.slice(
    source.indexOf("local_state_paths() {"),
    source.indexOf("\nensure_self_update_preflight()")
  );
  const blockedPath = "runtime/generated/director-capacity.ini";
  // Root reads any file, so a root test run drops to an unprivileged user.
  const unprivileged = process.getuid?.() === 0 ? { uid: 65534, gid: 65534 } : {};
  const run = (repairBody, { repairMode = 0o755, blockedIsDirectory = false } = {}) => {
    const root = mkdtempSync(join(tmpdir(), "arrakis-state-repair-"));
    try {
      mkdirSync(join(root, "runtime/generated"), { recursive: true });
      mkdirSync(join(root, "runtime/scripts"), { recursive: true });
      if (blockedIsDirectory) mkdirSync(join(root, blockedPath));
      else {
        writeFileSync(join(root, blockedPath), "[Survival_1]\n");
        chmodSync(join(root, blockedPath), 0o000);
      }
      const repairScript = join(root, "runtime/scripts/repair-host-runtime-permissions.sh");
      writeFileSync(repairScript, `#!/usr/bin/env bash\nset -eu\necho ran >> repair-calls\n${repairBody}\n`);
      chmodSync(repairScript, repairMode);
      if (unprivileged.uid) assert.equal(spawnSync("chown", ["-R", "65534:65534", root]).status, 0);
      const result = spawnSync("bash", ["-c", `set -euo pipefail\n${functions}\nensure_local_state_readable\necho preflight-continued`], {
        cwd: root,
        encoding: "utf8",
        ...unprivileged
      });
      const calls = existsSync(join(root, "repair-calls")) ? readFileSync(join(root, "repair-calls"), "utf8") : "";
      return { result, calls };
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  const fix = `chmod 600 ${blockedPath}`;

  const repaired = run(fix);
  assert.equal(repaired.result.status, 0, repaired.result.stderr);
  assert.match(repaired.result.stdout, /repairing host-managed runtime ownership: runtime\/generated\/director-capacity\.ini/);
  assert.match(repaired.result.stdout, /preflight-continued/);
  assert.equal(repaired.calls, "ran\n");

  // The repair can fix the file and still fail one of its later checks.
  const repairedButFailed = run(`${fix}\nexit 1`);
  assert.equal(repairedButFailed.result.status, 0, repairedButFailed.result.stderr);
  assert.match(repairedButFailed.result.stderr, /repair reported a problem/);
  assert.equal(repairedButFailed.calls, "ran\n");

  for (const repairBody of ["exit 0", "exit 1"]) {
    const { result, calls } = run(repairBody);
    assert.equal(result.status, 13, `repair body: ${repairBody}`);
    assert.match(result.stdout, /runtime\/generated\/director-capacity\.ini/);
    assert.match(result.stdout, /No release files were replaced\./);
    assert.match(result.stdout, /automatic ownership repair was attempted/);
    assert.doesNotMatch(result.stdout, /preflight-continued/);
    assert.equal(calls, "ran\n");
  }

  // No repair is attempted when it cannot run or cannot help.
  for (const options of [{ repairMode: 0o644 }, { blockedIsDirectory: true }]) {
    const { result, calls } = run(fix, options);
    assert.equal(result.status, 13, JSON.stringify(options));
    assert.match(result.stdout, /No release files were replaced\./);
    assert.doesNotMatch(result.stdout, /repair was attempted|preflight-continued/);
    assert.equal(calls, "");
  }
});

test("self-update check prefers the official upstream release repo in fork checkouts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-self-update-"));
  mkdirSync(join(dir, "runtime", "scripts"), { recursive: true });
  copyFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), join(dir, "runtime", "scripts", "self-update.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "compose-project.sh"), join(dir, "runtime", "scripts", "compose-project.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "http-rate-limit.py"), join(dir, "runtime", "scripts", "http-rate-limit.py"));
  chmodSync(join(dir, "runtime", "scripts", "self-update.sh"), 0o700);
  writeFileSync(join(dir, "VERSION"), "v1.3.37\n");

  assert.equal(spawnSync("git", ["init", "-q"], { cwd: dir }).status, 0);
  assert.equal(spawnSync("git", ["remote", "add", "origin", "git@github.com:yacketrj/dune-awakening-selfhost-docker-WSL.git"], { cwd: dir }).status, 0);
  assert.equal(spawnSync("git", ["remote", "add", "upstream", "https://github.com/Red-Blink/dune-awakening-selfhost-docker.git"], { cwd: dir }).status, 0);

  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url || "");
    if (req.url === "/repos/Red-Blink/dune-awakening-selfhost-docker/releases/latest") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ tag_name: "v1.3.37" }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "not found" }));
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));

  try {
    const address = server.address();
    const apiBase = `http://127.0.0.1:${address.port}`;
    const result = await runProcess("bash", ["runtime/scripts/self-update.sh", "check"], {
      cwd: dir,
      timeout: 15000,
      env: { ...process.env, DUNE_SELF_UPDATE_API_BASE: apiBase, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" }
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /GitHub repo:\s+Red-Blink\/dune-awakening-selfhost-docker/);
    assert(!result.stdout.includes("yacketrj/dune-awakening-selfhost-docker-WSL"));
    assert.deepEqual(requests, ["/repos/Red-Blink/dune-awakening-selfhost-docker/releases/latest"]);
  } finally {
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
});

test("self-update check falls back to the public release redirect when the GitHub API is rate-limited", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arrakis-self-update-rate-limit-"));
  mkdirSync(join(dir, "runtime", "scripts"), { recursive: true });
  copyFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), join(dir, "runtime", "scripts", "self-update.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "compose-project.sh"), join(dir, "runtime", "scripts", "compose-project.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "http-rate-limit.py"), join(dir, "runtime", "scripts", "http-rate-limit.py"));
  chmodSync(join(dir, "runtime", "scripts", "self-update.sh"), 0o700);
  writeFileSync(join(dir, "VERSION"), "v1.3.97\n");

  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url || "");
    if (req.url?.startsWith("/repos/")) {
      res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0" });
      res.end(JSON.stringify({ message: "API rate limit exceeded" }));
      return;
    }
    if (req.url === "/Red-Blink/dune-awakening-selfhost-docker/releases/latest") {
      res.writeHead(302, { location: "/Red-Blink/dune-awakening-selfhost-docker/releases/tag/v1.3.98" });
      res.end();
      return;
    }
    if (req.url === "/Red-Blink/dune-awakening-selfhost-docker/releases/tag/v1.3.98") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("release");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));

  try {
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    const result = await runProcess("bash", ["runtime/scripts/self-update.sh", "check"], {
      cwd: dir,
      timeout: 15000,
      env: {
        ...process.env,
        DUNE_SELF_UPDATE_API_BASE: base,
        DUNE_SELF_UPDATE_WEB_BASE: base,
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost"
      }
    });

    assert.equal(result.status, 100, result.stderr || result.stdout);
    assert.match(result.stdout, /Latest release:\s+v1\.3\.98/);
    assert(requests.includes("/Red-Blink/dune-awakening-selfhost-docker/releases/latest"));
  } finally {
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
});

test("archive cleanup batches only preflighted files and preserves runtime state", async () => {
  const root = mkdtempSync(join(tmpdir(), "arrakis-cleanup-batch-"));
  const install = join(root, "install");
  const backup = join(root, "backup");
  mkdirSync(install);
  mkdirSync(backup);
  const names = Array.from({ length: 520 }, (_, i) => `project file ${i}.txt`);
  for (const name of names) writeFileSync(join(install, name), "managed\n");
  const archived = spawnSync("tar", ["-czf", join(backup, "project-files.tgz"), "-C", install, ...names]);
  assert.equal(archived.status, 0, archived.stderr?.toString());
  writeFileSync(join(install, "preserved.txt"), "local state\n");
  const source = readFileSync(join(repoRoot, "runtime/scripts/self-update.sh"), "utf8");
  const cleanup = source.slice(source.indexOf("remove_backed_up_project_files() {"), source.indexOf("\nbackup_local_state() {"));
  const script = `set -euo pipefail\nROOT_DIR="$1"\n${cleanup}\nrm() { printf '%s\\n' "$#" >> "$CALLS"; command rm "$@"; }\nremove_backed_up_project_files "$2"`;
  // Keep the call log outside the removal set; filenames containing spaces
  // must stay individual arguments and no directory may be recursively removed.
  const result = await runProcess("bash", ["-c", script, "cleanup", install, backup], {
    env: { ...process.env, CALLS: join(root, "calls") }
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert(names.every((name) => !existsSync(join(install, name))));
  assert.equal(readFileSync(join(install, "preserved.txt"), "utf8"), "local state\n");
  assert.deepEqual(readFileSync(join(root, "calls"), "utf8").trim().split("\n").map(Number), [258, 258, 10, 2]);
});

test("archive self-update replaces project files and preserves local state", async () => {
  const root = mkdtempSync(join(tmpdir(), "arrakis-self-update-install-"));
  const stagingDir = join(root, "staging");
  const candidate = join(stagingDir, "candidate");
  const installDir = join(root, "install");
  const fakeBin = join(root, "bin");
  const archive = join(root, "candidate.tar.gz");
  const version = readFileSync(join(repoRoot, "VERSION"), "utf8").trim();

  mkdirSync(candidate, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  // Stage only the project files exercised by this test. The source may be an
  // exported release or an installed tree with private state and backups.
  for (const file of [
    "README.md", "VERSION", "docker-compose.yml",
    "runtime/scripts/self-update.sh", "runtime/scripts/compose-project.sh", "runtime/scripts/http-rate-limit.py"
  ]) {
    const target = join(candidate, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(repoRoot, file), target);
  }
  const repackResult = spawnSync("tar", ["-czf", archive, "-C", stagingDir, "candidate"]);
  assert.equal(repackResult.status, 0, repackResult.stderr?.toString());
  cpSync(candidate, installDir, { recursive: true });
  chmodSync(join(installDir, "runtime", "scripts", "self-update.sh"), 0o700);

  writeFileSync(join(installDir, "VERSION"), "v0.0.1\n");
  writeFileSync(join(installDir, "README.md"), "stale project file\n");
  writeFileSync(join(installDir, "newer-release-only.txt"), "must be removed\n");
  const blockedProjectDir = join(installDir, "blocked-project-dir");
  mkdirSync(blockedProjectDir);
  writeFileSync(join(blockedProjectDir, "managed-file.txt"), "must not be removed during a failed preflight\n");
  const pythonCacheDir = join(installDir, "runtime", "scripts", "__pycache__");
  mkdirSync(pythonCacheDir, { recursive: true });
  writeFileSync(join(pythonCacheDir, "usersettings.cpython-test.pyc"), "disposable cache\n");
  chmodSync(pythonCacheDir, 0o555);
  copyFileSync(join(repoRoot, "runtime/scripts/read-settings.sh"), join(installDir, "runtime/scripts/read-settings.sh"));
  writeFileSync(join(installDir, ".env"), "SERVER_TITLE=Preserved Server\nADMIN_BIND_PORT=9090\n");
  mkdirSync(join(installDir, "runtime", "generated"), { recursive: true });
  mkdirSync(join(installDir, "runtime", "secrets"), { recursive: true });
  const passphraseDir = join(installDir, "runtime/system-backup");
  const passphraseFile = join(passphraseDir, "passphrase");
  const passphraseMeta = join(passphraseDir, "passphrase.json");
  const passphrase = "fixture passphrase for system backups";
  const passphraseMetadata = '{"savedAt":"2026-11-09T10:00:00.000Z"}\n';
  mkdirSync(passphraseDir, { mode: 0o700 });
  writeFileSync(passphraseFile, passphrase, { mode: 0o600 });
  writeFileSync(passphraseMeta, passphraseMetadata, { mode: 0o600 });
  writeFileSync(join(installDir, "runtime", "generated", "map-runtime-modes.json"), "{\"DeepDesert_1\":\"always-on\"}\n");
  writeFileSync(join(installDir, "runtime", "generated", "landsraad-milestones.json"), "{\"enabled\":true,\"goalAmount\":70000,\"thresholds\":[700,3500]}\n");
  writeFileSync(join(installDir, "runtime", "generated", "director-deepdesert-dual.ini"), "[DeepDesert_1]\nNumExtraServers=1\nMinServers=0\n");
  writeFileSync(join(installDir, "runtime", "generated", "public-directory-status.json"), "{\"state\":\"online\"}\n");
  writeFileSync(join(installDir, "runtime", "generated", "public-probe.env"), "DUNE_PUBLIC_PROBE_ENABLED=true\nDUNE_PUBLIC_PROBE_ADDRESS=203.0.113.42\nDUNE_PUBLIC_PROBE_ENDPOINT=https://203.0.113.42\n");
  writeFileSync(join(installDir, "runtime", "generated", "director-capacity.ini"), "[Survival_1]\nPlayerHardCap=60\nShouldUpdatePlayerCountOnFls=true\n");
  mkdirSync(join(installDir, "runtime", "director", "config"), { recursive: true });
  writeFileSync(join(installDir, "runtime", "director", "config", "director_config.ini"), "live Director configuration\n");
  writeFileSync(join(installDir, "runtime", "secrets", "funcom-token.txt"), "test-token\n");
  writeFileSync(join(installDir, "runtime", "secrets", "public-directory.json"), "{\"serverId\":\"11111111-1111-4111-8111-111111111111\",\"secret\":\"abcdefghijklmnopqrstuvwxyz123456\"}\n");
  mkdirSync(join(installDir, "runtime", "addons", "installed", "example"), { recursive: true });
  writeFileSync(join(installDir, "runtime", "addons", "installed", "example", "state.txt"), "preserved addon\n");

  writeFileSync(join(fakeBin, "docker"), `#!/usr/bin/env bash
set -e
if [ "\${1:-}" = "compose" ] && [[ " $* " == *" config --services "* ]]; then
  echo redblink-dune-docker-console
fi
exit 0
`);
  writeFileSync(join(fakeBin, "sudo"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(fakeBin, "docker"), 0o700);
  chmodSync(join(fakeBin, "sudo"), 0o700);

  const archiveBody = readFileSync(archive);
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url || "");
    if (req.url === `/repos/Red-Blink/dune-awakening-selfhost-docker/releases/tags/${version}`) {
      const address = server.address();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ tag_name: version, tarball_url: `http://127.0.0.1:${address.port}/candidate.tar.gz` }));
      return;
    }
    if (req.url === "/candidate.tar.gz") {
      res.writeHead(200, { "content-type": "application/gzip", "content-length": archiveBody.length });
      res.end(archiveBody);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "not found" }));
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));

  try {
    const address = server.address();
    if (typeof process.getuid !== "function" || process.getuid() !== 0) {
      chmodSync(blockedProjectDir, 0o555);
      const blockedResult = await runProcess("bash", ["runtime/scripts/self-update.sh", "install", version], {
        cwd: installDir,
        timeout: 60000,
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH}`,
          DUNE_SELF_UPDATE_API_BASE: `http://127.0.0.1:${address.port}`,
          DUNE_SELF_UPDATE_REPO: "Red-Blink/dune-awakening-selfhost-docker",
          NO_PROXY: "127.0.0.1,localhost",
          no_proxy: "127.0.0.1,localhost"
        }
      });

      assert.equal(blockedResult.status, 13, blockedResult.stderr || blockedResult.stdout);
      assert.match(blockedResult.stdout, /No project files were removed/);
      assert.match(blockedResult.stdout, /sudo chown -R "\d+:\d+"/);
      assert.equal(readFileSync(join(installDir, "VERSION"), "utf8"), "v0.0.1\n");
      assert.equal(readFileSync(join(installDir, "README.md"), "utf8"), "stale project file\n");
      assert.equal(readFileSync(join(blockedProjectDir, "managed-file.txt"), "utf8"), "must not be removed during a failed preflight\n");
      chmodSync(blockedProjectDir, 0o755);
      requests.length = 0;
    }

    const result = await runProcess("bash", ["runtime/scripts/self-update.sh", "install", version], {
      cwd: installDir,
      timeout: 60000,
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        DUNE_SELF_UPDATE_API_BASE: `http://127.0.0.1:${address.port}`,
        DUNE_SELF_UPDATE_REPO: "Red-Blink/dune-awakening-selfhost-docker",
        DUNE_SELF_UPDATE_RUN_ID: "123e4567-e89b-42d3-a456-426614174000",
        DUNE_SELF_UPDATE_BUILD_TIMEOUT_SECONDS: "60",
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost"
      }
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(readFileSync(join(installDir, "VERSION"), "utf8").trim(), version);
    assert.notEqual(readFileSync(join(installDir, "README.md"), "utf8"), "stale project file\n");
    assert.equal(existsSync(join(installDir, "newer-release-only.txt")), false);
    assert.equal(existsSync(join(pythonCacheDir, "usersettings.cpython-test.pyc")), true);
    const updatedEnv = readFileSync(join(installDir, ".env"), "utf8");
    assert.ok(updatedEnv.includes("SERVER_TITLE=Preserved Server\n"));
    assert.ok(updatedEnv.includes("ADMIN_BIND_PORT=9090\n"));
    assert.ok(updatedEnv.includes("DUNE_COMPOSE_PROJECT_NAME=install\n"));
    assert.ok(updatedEnv.includes("COMPOSE_PROJECT_NAME=install\n"));
    assert.equal(existsSync(join(installDir, "runtime", "scripts", "compose-project.sh")), true);
    assert.equal(readFileSync(join(installDir, "runtime", "generated", "map-runtime-modes.json"), "utf8"), "{\"DeepDesert_1\":\"always-on\"}\n");
    assert.equal(readFileSync(join(installDir, "runtime", "generated", "landsraad-milestones.json"), "utf8"), "{\"enabled\":true,\"goalAmount\":70000,\"thresholds\":[700,3500]}\n");
    assert.equal(readFileSync(join(installDir, "runtime", "generated", "director-deepdesert-dual.ini"), "utf8"), "[DeepDesert_1]\nNumExtraServers=1\nMinServers=0\n");
    assert.equal(readFileSync(join(installDir, "runtime", "generated", "public-directory-status.json"), "utf8"), "{\"state\":\"online\"}\n");
    assert.equal(readFileSync(join(installDir, "runtime", "generated", "public-probe.env"), "utf8"), "DUNE_PUBLIC_PROBE_ENABLED=true\nDUNE_PUBLIC_PROBE_ADDRESS=203.0.113.42\nDUNE_PUBLIC_PROBE_ENDPOINT=https://203.0.113.42\n");
    assert.equal(readFileSync(join(installDir, "runtime", "generated", "director-capacity.ini"), "utf8"), "[Survival_1]\nPlayerHardCap=60\nShouldUpdatePlayerCountOnFls=true\n");
    assert.equal(readFileSync(join(installDir, "runtime", "director", "config", "director_config.ini"), "utf8"), "live Director configuration\n");
    assert.equal(readFileSync(join(installDir, "runtime", "secrets", "funcom-token.txt"), "utf8"), "test-token\n");
    assert.equal(readFileSync(join(installDir, "runtime", "secrets", "public-directory.json"), "utf8"), "{\"serverId\":\"11111111-1111-4111-8111-111111111111\",\"secret\":\"abcdefghijklmnopqrstuvwxyz123456\"}\n");
    assert.equal(readFileSync(join(installDir, "runtime", "addons", "installed", "example", "state.txt"), "utf8"), "preserved addon\n");
    assert.equal(readFileSync(passphraseFile, "utf8"), passphrase);
    assert.equal(readFileSync(passphraseMeta, "utf8"), passphraseMetadata);
    assert.equal(statSync(passphraseDir).mode & 0o777, 0o700);
    assert.equal(statSync(passphraseFile).mode & 0o777, 0o600);
    assert.equal(statSync(passphraseMeta).mode & 0o777, 0o600);
    const backupRoot = join(installDir, "runtime/backups/self-update");
    const updateBackups = readdirSync(backupRoot);
    assert.ok(updateBackups.length > 0);
    for (const backup of updateBackups) {
      for (const file of ["project-files.tgz", "local-state.tgz"]) {
        const listing = spawnSync("tar", ["-tzf", join(backupRoot, backup, file)], { encoding: "utf8" });
        assert.equal(listing.status, 0, listing.stderr);
        assert.doesNotMatch(listing.stdout, /(?:^|\/)runtime\/system-backup(?:\/|$)/m);
      }
    }
    assert.ok(result.stdout.includes(`Installed stack version: ${version}`));
    const updateStatus = readFileSync(join(installDir, "runtime", "generated", "self-update-status", "123e4567-e89b-42d3-a456-426614174000.env"), "utf8");
    assert.match(updateStatus, /^state=succeeded$/m);
    assert.match(updateStatus, /^stage=complete$/m);
    assert.match(updateStatus, /^percent=100$/m);
    assert.deepEqual(requests, [
      `/repos/Red-Blink/dune-awakening-selfhost-docker/releases/tags/${version}`,
      "/candidate.tar.gz"
    ]);
  } finally {
    if (existsSync(blockedProjectDir)) chmodSync(blockedProjectDir, 0o755);
    if (existsSync(pythonCacheDir)) chmodSync(pythonCacheDir, 0o755);
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(root, { recursive: true, force: true });
  }
});

// The updater keeps running after it replaces the project files, so its later
// steps meet whatever the installed release contains. This runs the real script
// from an installation whose hosted bot secret is migrated but cannot be read.
async function updateToRelease({ targetHasSecretsLibrary }) {
  const root = mkdtempSync(join(tmpdir(), "arrakis-self-update-target-"));
  const installDir = join(root, "install");
  const candidate = join(root, "staging", "candidate");
  const fakeBin = join(root, "bin");
  const archive = join(root, "candidate.tar.gz");
  const calls = join(root, "docker-calls");
  const target = "v0.0.2";
  const library = "runtime/scripts/lib/console-secrets-env.sh";
  const shared = [
    "docker-compose.web.yml",
    "runtime/scripts/self-update.sh",
    "runtime/scripts/compose-project.sh",
    "runtime/scripts/read-settings.sh",
    "runtime/scripts/http-rate-limit.py",
    "runtime/scripts/lib/console-leftovers.sh",
    "runtime/scripts/lib/secrets.sh",
    "runtime/scripts/lib/secrets_aead.py"
  ];
  const releases = [
    [installDir, "v0.0.1", [...shared, library]],
    [candidate, target, targetHasSecretsLibrary ? [...shared, library] : shared]
  ];
  for (const [dir, version, files] of releases) {
    for (const file of files) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      copyFileSync(join(repoRoot, file), join(dir, file));
      chmodSync(join(dir, file), 0o755);
    }
    writeFileSync(join(dir, "VERSION"), `${version}\n`);
  }
  mkdirSync(join(installDir, "runtime/generated/.secrets-migrated"), { recursive: true });
  writeFileSync(join(installDir, "runtime/generated/.secrets-migrated/discord-hosted-bot-oauth-client-secret.done"), "");
  const packed = spawnSync("tar", ["-czf", archive, "-C", join(root, "staging"), "candidate"]);
  assert.equal(packed.status, 0, packed.stderr?.toString());
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, "docker"), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$TEST_DOCKER_CALLS"
if [ "\${1:-}" = "compose" ] && [[ " $* " == *" config --services "* ]]; then
  echo redblink-dune-docker-console
fi
exit 0
`, { mode: 0o755 });

  const archiveBody = readFileSync(archive);
  const server = createServer((req, res) => {
    if (req.url === `/repos/Red-Blink/dune-awakening-selfhost-docker/releases/tags/${target}`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ tag_name: target, tarball_url: `http://127.0.0.1:${server.address().port}/candidate.tar.gz` }));
      return;
    }
    if (req.url === "/candidate.tar.gz") {
      res.writeHead(200, { "content-type": "application/gzip", "content-length": archiveBody.length });
      res.end(archiveBody);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "not found" }));
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));

  try {
    const result = await runProcess("bash", ["runtime/scripts/self-update.sh", "install", target], {
      cwd: installDir,
      timeout: 60000,
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        TEST_DOCKER_CALLS: calls,
        DUNE_SELF_UPDATE_API_BASE: `http://127.0.0.1:${server.address().port}`,
        DUNE_SELF_UPDATE_REPO: "Red-Blink/dune-awakening-selfhost-docker",
        DUNE_SELF_UPDATE_BUILD_TIMEOUT_SECONDS: "60",
        // Rebuild in this process, whether or not the tests run in a container.
        DUNE_WEB_SELF_UPDATE_HELPER: "1",
        DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "",
        DUNE_KEK_FILE: "",
        DUNE_AGE_IDENTITY_FILE: "",
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost"
      }
    });
    return {
      result,
      target,
      installedVersion: readFileSync(join(installDir, "VERSION"), "utf8").trim(),
      libraryInstalled: existsSync(join(installDir, library)),
      dockerCalls: existsSync(calls) ? readFileSync(calls, "utf8") : ""
    };
  } finally {
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(root, { recursive: true, force: true });
  }
}

test("a running update rebuilds and restarts a release that has no Console secrets library", async () => {
  const update = await updateToRelease({ targetHasSecretsLibrary: false });
  assert.equal(update.result.status, 0, update.result.stderr || update.result.stdout);
  assert.equal(update.installedVersion, update.target);
  assert.equal(update.libraryInstalled, false);
  assert.match(update.dockerCalls, /^compose -f docker-compose\.web\.yml build redblink-dune-docker-console$/m);
  assert.match(update.dockerCalls, /^compose -f docker-compose\.web\.yml up -d --force-recreate redblink-dune-docker-console$/m);
  assert.match(update.result.stdout, /Dune Docker Console was rebuilt successfully\./);
});

test("a running update stops before rebuilding when the release's secrets library cannot read a migrated secret", async () => {
  const update = await updateToRelease({ targetHasSecretsLibrary: true });
  assert.notEqual(update.result.status, 0, update.result.stdout);
  assert.match(update.result.stderr, /refusing plaintext fallback/);
  assert.doesNotMatch(update.dockerCalls, / build | up |^rm -f/m);
});

test("self-update preserves a confirmed GitHub limit across the parent exit trap", async () => {
  const root = mkdtempSync(join(tmpdir(), "arrakis-self-update-http-limit-"));
  const runId = "123e4567-e89b-42d3-a456-426614174005";
  mkdirSync(join(root, "runtime/scripts"), { recursive: true });
  for (const file of ["self-update.sh", "compose-project.sh", "http-rate-limit.py"]) {
    copyFileSync(join(repoRoot, "runtime/scripts", file), join(root, "runtime/scripts", file));
  }
  writeFileSync(join(root, "VERSION"), "v1.4.12\n");
  const server = createServer((_req, res) => {
    res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "4102444800" });
    res.end(JSON.stringify({ message: "API rate limit exceeded", secret: "never-display-this" }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const result = await runProcess("bash", ["runtime/scripts/self-update.sh", "check"], {
      cwd: root,
      env: { ...process.env, DUNE_SELF_UPDATE_API_BASE: base, DUNE_SELF_UPDATE_WEB_BASE: base,
        DUNE_SELF_UPDATE_RUN_ID: runId, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" }
    });
    assert.equal(result.status, 2, result.stderr || result.stdout);
    assert.match(result.stderr, /GitHub request limit reached\. Try again after 2100-01-01 00:00:00 UTC\./);
    const status = readFileSync(join(root, "runtime/generated/self-update-status", `${runId}.env`), "utf8");
    assert.match(status, /^state=failed$/m);
    assert.match(status, /^message=GitHub request limit reached\. Try again after 2100-01-01 00:00:00 UTC\.$/m);
    assert.doesNotMatch(result.stdout + result.stderr + status, /never-display-this/);
    assert.equal(readFileSync(join(root, "VERSION"), "utf8"), "v1.4.12\n");
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

test("archive self-update times out a stalled download before changing installed files", async () => {
  const root = mkdtempSync(join(tmpdir(), "arrakis-self-update-download-timeout-"));
  const fakeBin = join(root, "bin");
  const runId = "123e4567-e89b-42d3-a456-426614174004";
  mkdirSync(join(root, "runtime", "scripts"), { recursive: true });
  mkdirSync(fakeBin);
  copyFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), join(root, "runtime", "scripts", "self-update.sh"));
  copyFileSync(join(repoRoot, "runtime/scripts/read-settings.sh"), join(root, "runtime/scripts/read-settings.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "compose-project.sh"), join(root, "runtime", "scripts", "compose-project.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "http-rate-limit.py"), join(root, "runtime", "scripts", "http-rate-limit.py"));
  chmodSync(join(root, "runtime", "scripts", "self-update.sh"), 0o700);
  writeFileSync(join(root, "VERSION"), "v1.4.12\n");
  writeFileSync(join(fakeBin, "docker"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o700 });

  const server = createServer((req, res) => {
    if (req.url === "/repos/Red-Blink/dune-awakening-selfhost-docker/releases/tags/v1.4.16") {
      const address = server.address();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ tag_name: "v1.4.16", tarball_url: `http://127.0.0.1:${address.port}/stalled.tar.gz` }));
      return;
    }
    if (req.url === "/stalled.tar.gz") {
      res.writeHead(200, { "content-type": "application/gzip" });
      res.write("partial archive data");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));

  try {
    const address = server.address();
    const result = await runProcess("bash", ["runtime/scripts/self-update.sh", "install", "v1.4.16"], {
      cwd: root,
      timeout: 10000,
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        DUNE_SELF_UPDATE_API_BASE: `http://127.0.0.1:${address.port}`,
        DUNE_SELF_UPDATE_REPO: "Red-Blink/dune-awakening-selfhost-docker",
        DUNE_SELF_UPDATE_RUN_ID: runId,
        DUNE_SELF_UPDATE_DOWNLOAD_TIMEOUT_SECONDS: "2",
        DUNE_SELF_UPDATE_PROGRESS_INTERVAL_SECONDS: "1",
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost"
      }
    });

    assert.equal(result.status, 124, result.stderr || result.stdout);
    assert.match(result.stderr, /Downloading console release v1\.4\.16 timed out after 2 seconds/);
    assert.equal(readFileSync(join(root, "VERSION"), "utf8"), "v1.4.12\n");
    assert.deepEqual(readdirSync(join(root, "runtime", "backups", "self-update")), []);
    const status = readFileSync(join(root, "runtime", "generated", "self-update-status", `${runId}.env`), "utf8");
    assert.match(status, /^state=failed$/m);
    assert.match(status, /^stage=downloading$/m);
    assert.match(status, /^percent=20$/m);
    assert.match(status, /^message=Downloading console release v1\.4\.16 timed out after 2 seconds\. Check the server's connection to GitHub, then retry\.$/m);
  } finally {
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(root, { recursive: true, force: true });
  }
});

test("self-update refuses a concurrent install and records a durable busy result", async () => {
  const root = mkdtempSync(join(tmpdir(), "arrakis-self-update-lock-"));
  const runId = "123e4567-e89b-42d3-a456-426614174001";
  mkdirSync(join(root, "runtime", "scripts"), { recursive: true });
  mkdirSync(join(root, "runtime", "generated"), { recursive: true });
  copyFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), join(root, "runtime", "scripts", "self-update.sh"));
  copyFileSync(join(repoRoot, "runtime/scripts/read-settings.sh"), join(root, "runtime/scripts/read-settings.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "compose-project.sh"), join(root, "runtime", "scripts", "compose-project.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "http-rate-limit.py"), join(root, "runtime", "scripts", "http-rate-limit.py"));
  writeFileSync(join(root, "VERSION"), "v0.0.1\n");

  const holder = spawn("flock", [join(root, "runtime", "generated", "self-update.lock"), "sleep", "10"], { stdio: "ignore" });
  try {
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    const result = await runProcess("bash", ["runtime/scripts/self-update.sh", "install", "v0.0.2"], {
      cwd: root,
      env: { ...process.env, DUNE_SELF_UPDATE_RUN_ID: runId }
    });
    assert.equal(result.status, 75, result.stderr || result.stdout);
    assert.match(result.stderr, /Another console update is already running/);
    const status = readFileSync(join(root, "runtime", "generated", "self-update-status", `${runId}.env`), "utf8");
    assert.match(status, /^state=failed$/m);
    assert.match(status, /^stage=busy$/m);
  } finally {
    holder.kill("SIGKILL");
    await new Promise((resolveClose) => holder.once("close", resolveClose));
    rmSync(root, { recursive: true, force: true });
  }
});

test("web console rebuild stops at the configured build timeout", async () => {
  const root = mkdtempSync(join(tmpdir(), "arrakis-self-update-timeout-"));
  const fakeBin = join(root, "bin");
  const runId = "123e4567-e89b-42d3-a456-426614174002";
  mkdirSync(join(root, "runtime", "scripts", "lib"), { recursive: true });
  mkdirSync(join(root, "runtime", "generated"), { recursive: true });
  mkdirSync(fakeBin);
  copyFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), join(root, "runtime", "scripts", "self-update.sh"));
  copyFileSync(join(repoRoot, "runtime/scripts/read-settings.sh"), join(root, "runtime/scripts/read-settings.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "compose-project.sh"), join(root, "runtime", "scripts", "compose-project.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "http-rate-limit.py"), join(root, "runtime", "scripts", "http-rate-limit.py"));
  // dune-awakening-selfhost-docker#901: prepare_web_console_rebuild_env()
  // (called by rebuild_web_console_now(), exercised below) now sources
  // console-secrets-env.sh, a new real dependency of self-update.sh this
  // isolated fixture didn't carry before -- without it, self-update.sh
  // fails on the missing file before ever reaching the `timeout` command
  // this test is actually exercising.
  copyFileSync(join(repoRoot, "runtime", "scripts", "lib", "console-secrets-env.sh"), join(root, "runtime", "scripts", "lib", "console-secrets-env.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "lib", "secrets.sh"), join(root, "runtime", "scripts", "lib", "secrets.sh"));
  copyFileSync(join(repoRoot, "runtime", "scripts", "lib", "secrets_aead.py"), join(root, "runtime", "scripts", "lib", "secrets_aead.py"));
  writeFileSync(join(root, "VERSION"), "v0.0.1\n");
  writeFileSync(join(root, "docker-compose.web.yml"), "services: {}\n");
  writeFileSync(join(fakeBin, "docker"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o700 });
  writeFileSync(join(fakeBin, "timeout"), "#!/usr/bin/env bash\nexit 124\n", { mode: 0o700 });

  try {
    const result = await runProcess("bash", ["runtime/scripts/self-update.sh", "rebuild-web-console", "redblink-dune-docker-console"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        DUNE_SELF_UPDATE_RUN_ID: runId,
        DUNE_SELF_UPDATE_BUILD_TIMEOUT_SECONDS: "60"
      }
    });
    assert.equal(result.status, 124, result.stderr || result.stdout);
    assert.match(result.stderr, /build timed out after 60 seconds/);
    const status = readFileSync(join(root, "runtime", "generated", "self-update-status", `${runId}.env`), "utf8");
    assert.match(status, /^state=failed$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// self-update.sh is an entrypoint that runs its full case-statement
// dispatch on execution/sourcing (no `[ "${BASH_SOURCE[0]}" = "$0" ]`
// guard), so following baseContainerMutationRoutes.test.js's precedent for
// entrypoint-only files, this extracts a REAL shipped shell function body
// verbatim from the script and executes it for real in an isolated bash
// process -- proving the actual shipped behavior, not a reimplemented copy
// of it. Used below by the migrate_discord_role_ids_env tests.
function extractShellFunction(source, name) {
  const startMarker = `${name}() {`;
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `${name}() not found in self-update.sh`);
  const end = source.indexOf("\n}\n", start);
  assert.notEqual(end, -1, `could not find the end of ${name}()`);
  return source.slice(start, end + 2);
}

function runShellFunction(functionsSource, callExpression, cwd) {
  const script = `#!/usr/bin/env bash\nset -euo pipefail\ncd ${JSON.stringify(cwd)}\n${functionsSource}\n${callExpression}\n`;
  const result = spawnSync("bash", ["-c", script]);
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout.toString();
}

test("the detached rebuild helper is handed the hosted bot client secret by name, never by value", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const functionsSource = [
    // The Console already holds the secret, so preparing the environment keeps it.
    "prepare_web_console_rebuild_env() { :; }",
    "self_update_build_timeout_seconds() { echo 60; }",
    // Records the argument list, then the value Docker would copy for a bare -e NAME.
    "docker() { printf 'arg=%s\\n' \"$@\"; printf 'client_env=%s\\n' \"$(printenv DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET)\"; }",
    extractShellFunction(source, "rebuild_web_console_with_helper")
  ].join("\n");

  const output = runShellFunction(functionsSource, [
    "export DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET=hosted-client-secret-value",
    "DUNE_COMPOSE_PROJECT_NAME=dune-test HOST_ROOT_DIR=/host/repo rebuild_web_console_with_helper redblink-dune-docker-console"
  ].join("\n"), repoRoot);

  const args = output.split("\n").filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
  const named = args.indexOf("DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET");
  assert.ok(named > 0, "the helper must be given the variable");
  assert.equal(args[named - 1], "-e");
  assert.ok(!args.some((arg) => arg.includes("hosted-client-secret-value")), "the secret value must not be on the command line");
  assert.match(output, /^client_env=hosted-client-secret-value$/m);
});

test("the detached rebuild helper is handed the update run id so it can record the result", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const functionsSource = [
    "prepare_web_console_rebuild_env() { :; }",
    "self_update_build_timeout_seconds() { echo 60; }",
    "docker() { printf 'arg=%s\\n' \"$@\"; }",
    extractShellFunction(source, "rebuild_web_console_with_helper")
  ].join("\n");
  const call = "DUNE_COMPOSE_PROJECT_NAME=dune-test HOST_ROOT_DIR=/host/repo rebuild_web_console_with_helper redblink-dune-docker-console";
  const argsFor = (setup) => runShellFunction(functionsSource, `${setup}\n${call}`, repoRoot)
    .split("\n").filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
  const withRun = argsFor("SELF_UPDATE_RUN_ID=123e4567-e89b-42d3-a456-426614174009");
  const at = withRun.indexOf("DUNE_SELF_UPDATE_RUN_ID=123e4567-e89b-42d3-a456-426614174009");
  assert.ok(at > 0, "the helper must be given the run id");
  assert.equal(withRun[at - 1], "-e");
  assert.ok(!argsFor("SELF_UPDATE_RUN_ID=").some((arg) => arg.startsWith("DUNE_SELF_UPDATE_RUN_ID")), "a run without an id passes none");
});

test("the rebuild helper records the update as succeeded and keeps the run's start time", async () => {
  const root = mkdtempSync(join(tmpdir(), "arrakis-self-update-helper-ok-"));
  const fakeBin = join(root, "bin");
  const runId = "123e4567-e89b-42d3-a456-426614174003";
  const statusDir = join(root, "runtime", "generated", "self-update-status");
  mkdirSync(join(root, "runtime", "scripts", "lib"), { recursive: true });
  mkdirSync(statusDir, { recursive: true });
  mkdirSync(fakeBin);
  for (const file of ["self-update.sh", "compose-project.sh", "http-rate-limit.py"]) copyFileSync(join(repoRoot, "runtime", "scripts", file), join(root, "runtime", "scripts", file));
  for (const file of ["console-leftovers.sh", "console-secrets-env.sh", "secrets.sh", "secrets_aead.py"]) copyFileSync(join(repoRoot, "runtime", "scripts", "lib", file), join(root, "runtime", "scripts", "lib", file));
  writeFileSync(join(root, "VERSION"), "v0.0.1\n");
  writeFileSync(join(root, "docker-compose.web.yml"), "services: {}\n");
  writeFileSync(join(fakeBin, "docker"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o700 });
  writeFileSync(join(fakeBin, "timeout"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o700 });
  // What the web update left behind when its Console was replaced mid-run.
  writeFileSync(join(statusDir, `${runId}.env`), `run_id=${runId}\nstate=running\nstage=installed\npercent=75\nmessage=installed\nstarted_at=2026-12-09T10:00:00-08:00\nupdated_at=2026-12-09T10:05:00-08:00\nfinished_at=\n`);

  try {
    const result = await runProcess("bash", ["runtime/scripts/self-update.sh", "rebuild-web-console", "redblink-dune-docker-console"], {
      cwd: root,
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, DUNE_SELF_UPDATE_RUN_ID: runId, DUNE_SELF_UPDATE_BUILD_TIMEOUT_SECONDS: "60" }
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const status = readFileSync(join(statusDir, `${runId}.env`), "utf8");
    assert.match(status, /^state=succeeded$/m);
    assert.match(status, /^percent=100$/m);
    assert.match(status, /^started_at=2026-12-09T10:00:00-08:00$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [label, docker, succeeds] of [
  ["the rebuild helper succeeds", 'case "$1" in run) echo helper-id ;; wait) echo 0 ;; esac', true],
  ["the rebuild helper fails", 'case "$1" in run) echo helper-id ;; wait) echo 1 ;; esac', false],
  ["the rebuild helper cannot be started", 'case "$1" in run) return 125 ;; wait) echo 0 ;; esac', false],
  ["the rebuild helper's result is unknown", 'case "$1" in run) echo helper-id ;; wait) return 1 ;; esac', false]
]) {
  test(`an update run inside a container ${succeeds ? "succeeds" : "fails"} when ${label}`, () => {
    const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
    const dir = mkdtempSync(join(tmpdir(), "arrakis-nested-rebuild-"));
    try {
      const script = [
        "set -euo pipefail",
        `cd ${JSON.stringify(dir)}`,
        "web_console_service_name() { echo redblink-dune-docker-console; }",
        "prepare_web_console_rebuild_env() { :; }",
        "self_update_build_timeout_seconds() { echo 60; }",
        `docker() { ${docker}; }`,
        extractShellFunction(source, "rebuild_web_console_with_helper"),
        extractShellFunction(source, "rebuild_web_console_after_update"),
        "rebuild_web_console_after_update",
        // Stands for the caller recording the update as successful.
        "echo update-recorded-as-successful"
      ].join("\n");
      const result = spawnSync("bash", ["-c", script], {
        encoding: "utf8",
        timeout: 30000,
        env: { ...process.env, DUNE_CONTAINER_REPO_ROOT: "/repo", DUNE_WEB_SELF_UPDATE_HELPER: "0", DUNE_COMPOSE_PROJECT_NAME: "dune-test", HOST_ROOT_DIR: "/host/repo" }
      });
      assert.equal(result.status === 0, succeeds, result.stdout + result.stderr);
      assert.equal(result.stdout.includes("update-recorded-as-successful"), succeeds, result.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// migrate_discord_role_ids_env() must copy a legacy-only DISCORD_OBSERVER_ROLE_IDS value into the new
// DISCORD_PLAYER_ROLE_IDS key in .env, once, so an existing operator who
// upgrades does not silently lose that role mapping (docker-compose.web.yml's
// own interpolated environment: entry always sets DISCORD_PLAYER_ROLE_IDS in
// the container -- even as an empty string -- so the JS-side
// `!== undefined` legacy fallback in discordRoleMappingFromEnv() can never
// fire inside a real deployed container without this migration).
test("migrate_discord_role_ids_env copies a legacy-only DISCORD_OBSERVER_ROLE_IDS value into DISCORD_PLAYER_ROLE_IDS", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const functionsSource = [
    extractShellFunction(source, "read_env_file_value"),
    extractShellFunction(source, "persist_env_file_value"),
    extractShellFunction(source, "migrate_discord_role_ids_env")
  ].join("\n");

  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-role-migration-"));
  try {
    writeFileSync(join(dir, ".env"), "DISCORD_OBSERVER_ROLE_IDS=" + SYNTHETIC_DISCORD_ID + "\n");

    runShellFunction(functionsSource, "migrate_discord_role_ids_env", dir);

    const envContent = readFileSync(join(dir, ".env"), "utf8");
    assert.match(envContent, new RegExp(`^DISCORD_PLAYER_ROLE_IDS=${SYNTHETIC_DISCORD_ID}$`, "m"), "the legacy role IDs must be copied into the new key so the container sees them regardless of Compose interpolation behavior");
    assert.match(envContent, new RegExp(`^DISCORD_OBSERVER_ROLE_IDS=${SYNTHETIC_DISCORD_ID}$`, "m"), "the legacy key itself must be left untouched, not deleted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrate_discord_role_ids_env never overwrites an already-present DISCORD_PLAYER_ROLE_IDS -- including a deliberately-cleared empty value", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const functionsSource = [
    extractShellFunction(source, "read_env_file_value"),
    extractShellFunction(source, "persist_env_file_value"),
    extractShellFunction(source, "migrate_discord_role_ids_env")
  ].join("\n");

  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-role-migration-noop-"));
  try {
    writeFileSync(join(dir, ".env"), "DISCORD_OBSERVER_ROLE_IDS=999999999999999999\nDISCORD_PLAYER_ROLE_IDS=\n");

    runShellFunction(functionsSource, "migrate_discord_role_ids_env", dir);

    const envContent = readFileSync(join(dir, ".env"), "utf8");
    assert.match(envContent, /^DISCORD_PLAYER_ROLE_IDS=$/m, "an operator who deliberately cleared DISCORD_PLAYER_ROLE_IDS to revoke access must not have it silently repopulated from the stale legacy value");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrate_discord_role_ids_env is a no-op when there is no legacy value to migrate", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const functionsSource = [
    extractShellFunction(source, "read_env_file_value"),
    extractShellFunction(source, "persist_env_file_value"),
    extractShellFunction(source, "migrate_discord_role_ids_env")
  ].join("\n");

  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-role-migration-nothing-"));
  try {
    writeFileSync(join(dir, ".env"), "SOME_OTHER_KEY=untouched\n");

    runShellFunction(functionsSource, "migrate_discord_role_ids_env", dir);

    const envContent = readFileSync(join(dir, ".env"), "utf8");
    assert.doesNotMatch(envContent, /DISCORD_PLAYER_ROLE_IDS/, "nothing to migrate means no new key should be written at all");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrate_discord_role_ids_env skips a legacy value that is not a plain role ID list and never stops the update", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const functionsSource = [
    extractShellFunction(source, "read_env_file_value"),
    extractShellFunction(source, "persist_env_file_value"),
    extractShellFunction(source, "migrate_discord_role_ids_env")
  ].join("\n");
  for (const legacy of ["123 # mods", "12/34", "12&34", "12;34", "12\\34", ",", ",12", "12,", "12,,34"]) {
    const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-role-migration-invalid-"));
    try {
      const original = `DISCORD_OBSERVER_ROLE_IDS=${legacy}\nOTHER=kept\n`;
      writeFileSync(join(dir, ".env"), original);
      runShellFunction(functionsSource, "migrate_discord_role_ids_env", dir);
      assert.equal(readFileSync(join(dir, ".env"), "utf8"), original, `a legacy value of "${legacy}" must leave .env untouched`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const ROLE_MIGRATION_FUNCTIONS = (source) => [
  extractShellFunction(source, "read_env_file_value"),
  extractShellFunction(source, "persist_env_file_value"),
  extractShellFunction(source, "migrate_discord_role_ids_env")
].join("\n");

function runShellWithStderr(functionsSource, callExpression, cwd) {
  const script = `#!/usr/bin/env bash\nset -euo pipefail\ncd ${JSON.stringify(cwd)}\n${functionsSource}\n${callExpression}\n`;
  const result = spawnSync("bash", ["-c", script]);
  assert.equal(result.status, 0, result.stderr?.toString());
  return { stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test("migrate_discord_role_ids_env warns about, and skips, a value that is only commas or has an empty entry", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  for (const legacy of [",", ",,", "12,,34", "12,"]) {
    const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-role-migration-commas-"));
    try {
      const original = `DISCORD_OBSERVER_ROLE_IDS=${legacy}\n`;
      writeFileSync(join(dir, ".env"), original);
      const { stderr } = runShellWithStderr(ROLE_MIGRATION_FUNCTIONS(source), "migrate_discord_role_ids_env", dir);
      assert.match(stderr, /not a plain list of role IDs/, `"${legacy}" must be reported`);
      assert.equal(readFileSync(join(dir, ".env"), "utf8"), original, `"${legacy}" must leave .env untouched`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("migrate_discord_role_ids_env copies a comma separated list and a CRLF .env value without the carriage return", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  for (const [written, expected] of [["123,456\n", "123,456"], ["123\r\n", "123"]]) {
    const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-role-migration-list-"));
    try {
      writeFileSync(join(dir, ".env"), `DISCORD_OBSERVER_ROLE_IDS=${written}`);
      const { stderr } = runShellWithStderr(ROLE_MIGRATION_FUNCTIONS(source), "migrate_discord_role_ids_env", dir);
      const migrated = readFileSync(join(dir, ".env"), "utf8");
      assert.ok(migrated.includes(`\nDISCORD_PLAYER_ROLE_IDS=${expected}\n`), JSON.stringify(migrated));
      assert.ok(!migrated.includes("DISCORD_PLAYER_ROLE_IDS=" + expected + "\r"), "no carriage return is copied into the new key");
      assert.doesNotMatch(stderr, /Warning/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("migrate_discord_role_ids_env warns and carries on when the copy cannot be written", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-role-migration-copyfail-"));
  try {
    const original = "DISCORD_OBSERVER_ROLE_IDS=" + SYNTHETIC_DISCORD_ID + "\n";
    writeFileSync(join(dir, ".env"), original);
    // The real persist_env_file_value is replaced by one that fails.
    const functionsSource = [ROLE_MIGRATION_FUNCTIONS(source), "persist_env_file_value() { return 1; }"].join("\n");
    const { stdout, stderr } = runShellWithStderr(functionsSource, "migrate_discord_role_ids_env", dir);
    assert.match(stderr, /could not copy DISCORD_OBSERVER_ROLE_IDS into DISCORD_PLAYER_ROLE_IDS/);
    assert.doesNotMatch(stdout, /Migrated/);
    assert.equal(readFileSync(join(dir, ".env"), "utf8"), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Root can read any file, so there is nothing to check when the suite runs as root.
test("migrate_discord_role_ids_env says so when .env exists but cannot be read", { skip: process.getuid?.() === 0 }, () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const dir = mkdtempSync(join(tmpdir(), "arrakis-discord-role-migration-unreadable-"));
  try {
    writeFileSync(join(dir, ".env"), "DISCORD_OBSERVER_ROLE_IDS=" + SYNTHETIC_DISCORD_ID + "\n");
    chmodSync(join(dir, ".env"), 0o000);
    const { stdout, stderr } = runShellWithStderr(ROLE_MIGRATION_FUNCTIONS(source), "migrate_discord_role_ids_env", dir);
    assert.match(stderr, /role ID migration was skipped because \.env could not be read/);
    assert.equal(stderr.trim().split("\n").length, 1, "one warning line");
    assert.doesNotMatch(stdout, /Migrated/);
    chmodSync(join(dir, ".env"), 0o600);
    assert.equal(readFileSync(join(dir, ".env"), "utf8"), "DISCORD_OBSERVER_ROLE_IDS=" + SYNTHETIC_DISCORD_ID + "\n");
  } finally {
    try { chmodSync(join(dir, ".env"), 0o600); } catch { /* already gone */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("persist_env_file_value keeps a restrictive file mode such as 0640 when it rewrites an existing key", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const functionsSource = extractShellFunction(source, "persist_env_file_value");
  for (const mode of [0o640, 0o600]) {
    const dir = mkdtempSync(join(tmpdir(), "arrakis-persist-env-mode-"));
    try {
      writeFileSync(join(dir, ".env"), "A=1\nKEY=old\n", { mode });
      chmodSync(join(dir, ".env"), mode);
      runShellFunction(functionsSource, "persist_env_file_value KEY new", dir);
      assert.equal(readFileSync(join(dir, ".env"), "utf8"), "A=1\nKEY=new\n");
      assert.equal(statSync(join(dir, ".env")).mode & 0o777, mode);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("persist_env_file_value writes any value verbatim and keeps the file mode", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const functionsSource = extractShellFunction(source, "persist_env_file_value");
  const dir = mkdtempSync(join(tmpdir(), "arrakis-persist-env-"));
  try {
    writeFileSync(join(dir, ".env"), "A=1\nKEY=old\nB=2\n", { mode: 0o644 });
    chmodSync(join(dir, ".env"), 0o644);
    runShellFunction(functionsSource, `persist_env_file_value KEY 'a/b&c\\d#e f'`, dir);
    assert.equal(readFileSync(join(dir, ".env"), "utf8"), "A=1\nKEY=a/b&c\\d#e f\nB=2\n");
    assert.equal(statSync(join(dir, ".env")).mode & 0o777, 0o644);
    assert.deepEqual(readdirSync(dir).sort(), [".env"], "no temp file may be left behind");
    runShellFunction(functionsSource, "persist_env_file_value NEWKEY 1,2", dir);
    assert.match(readFileSync(join(dir, ".env"), "utf8"), /\nNEWKEY=1,2\n$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("self_update_write_status keeps the optional extra line on one line", () => {
  const source = readFileSync(join(repoRoot, "runtime", "scripts", "self-update.sh"), "utf8");
  const dir = mkdtempSync(join(tmpdir(), "arrakis-status-extra-"));
  try {
    const functionsSource = [
      "self_update_status_enabled() { return 0; }",
      `SELF_UPDATE_STATUS_DIR=${JSON.stringify(dir)}`,
      "SELF_UPDATE_RUN_ID=run1",
      "SELF_UPDATE_STATUS_STARTED_AT=",
      extractShellFunction(source, "self_update_write_status")
    ].join("\n");
    runShellFunction(functionsSource, `self_update_write_status running stage 5 "message" "" $'extra_a=1\\nINJECTED=yes\\rmore=2'`, dir);
    const lines = readFileSync(join(dir, "run1.env"), "utf8").split("\n");
    assert.ok(!lines.includes("INJECTED=yes"), "a newline in the extra line must not start a new status field");
    assert.ok(lines.includes("extra_a=1 INJECTED=yes more=2"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const { timeout = 15000, ...spawnOptions } = options;
    const child = spawn(command, args, spawnOptions);
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${command} ${args.join(" ")} timed out\n${stdout}\n${stderr}`));
    }, timeout);

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr });
    });
  });
}
