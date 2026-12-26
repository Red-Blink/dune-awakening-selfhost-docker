import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// #1790: a leftover rollback copy of the Console (restart policy "unless-stopped")
// must not win the web port when `dune console restart|reload` replaces the live
// container, and the build that answers the port must be the one just started.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const LIVE = "redblink-dune-docker-console";
const NEW_BUILD = "aaaaaaaaaaaaaaaa";
const OLD_BUILD = "bbbbbbbbbbbbbbbb";

// A stateful docker stub. Containers are files "name" holding "state|image|policy".
// `compose up` creates the live container and decides who answers the port: any
// other container that is running with a restart policy beats it (the failure in
// #1790), otherwise the new build answers. FORCE_ANSWER overrides that, to model
// a holder that is not a container.
function fixture() {
  const scratch = mkdtempSync(join(tmpdir(), "dune-console-leftover-"));
  const root = join(scratch, "install");
  const scripts = join(root, "runtime/scripts");
  const bin = join(scratch, "bin");
  const state = join(scratch, "containers");
  mkdirSync(join(scripts, "lib"), { recursive: true });
  mkdirSync(bin);
  mkdirSync(state);
  for (const name of ["dune", "console.sh", "compose-project.sh", "lib/console-leftovers.sh"]) {
    copyFileSync(join(repoRoot, "runtime/scripts", name), join(scripts, name));
    chmodSync(join(scripts, name), 0o755);
  }
  writeFileSync(join(root, "docker-compose.web.yml"), "services: {}\n");
  writeFileSync(join(root, ".env"), "ADMIN_BIND_PORT=18088\n");
  const calls = join(scratch, "docker-calls");
  writeFileSync(join(bin, "docker"), `#!/bin/bash
printf '%s\\n' "$*" >> "$TEST_DOCKER_CALLS"
S="$TEST_STATE"
last="\${@: -1}"
rd() { IFS='|' read -r st img pol arm lab port svc proj net pub xenv < "$1"; }
wr() { printf '%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s\\n' "$st" "$img" "$pol" "$arm" "$lab" "$port" "$svc" "$proj" "$net" "$pub" "$xenv" > "$1"; }
case "$1" in
  ps)
    [ -n "\${FAIL_PS:-}" ] && exit 1
    for f in "$S"/*; do
      [ -e "$f" ] || continue
      rd "$f"
      printf '%s|%s|%s\\n' "$(basename "$f")" "$st" "$img"
    done
    [ -n "\${VANISH_AFTER_PS:-}" ] && rm -f "$S/$VANISH_AFTER_PS" ;;
  inspect)
    [ -e "$S/$last" ] || exit 1
    [ "\${FAIL_INSPECT:-}" = "$last" ] && exit 1
    rd "$S/$last"
    case "$*" in
      *RestartPolicy*Config.Env*) printf 'id-%s|%s|%s|%s|PATH=/usr/bin %s %s HOME=/root\\n' "$last" "$pol" "\${arm:-false}" "$lab" "\${port:+ADMIN_BIND_PORT=$port}" "$xenv" ;;
      *RestartPolicy*) printf 'id-%s|%s|%s|%s|%s|%s|%s|%s\\n' "$last" "$pol" "\${arm:-false}" "$lab" "$svc" "$proj" "\${net:-host}" "$pub" ;;
      *Config.Env*)
        printf 'PATH=/usr/bin\\nHOME=/root\\n'
        [ -n "$port" ] && printf 'ADMIN_BIND_PORT=%s\\n' "$port"
        [ -n "$xenv" ] && printf '%s\\n' "$xenv" ;;
    esac ;;
  update)
    [ -e "$S/$last" ] || exit 1
    [ "\${FAIL_UPDATE:-}" = "$last" ] && exit 1
    rd "$S/$last"; pol=no; wr "$S/$last" ;;
  stop)
    [ -e "$S/$last" ] || exit 1
    [ "\${VANISH_ON_STOP:-}" = "$last" ] && { rm -f "$S/$last"; exit 1; }
    [ "\${FAIL_STOP:-}" = "$last" ] && exit 1
    rd "$S/$last"; st=exited; wr "$S/$last" ;;
  rm) rm -f "$S/$last" ;;
  image) printf 'sha256:current\\n' ;;
  exec)
    n=$(cat "$TEST_ANSWER.execcount" 2>/dev/null || echo 0); echo $((n + 1)) > "$TEST_ANSWER.execcount"
    [ "$n" -lt "\${FAIL_EXEC_TIMES:-0}" ] && exit 1
    printf '%s0000  /app/web-dist/index.html\\n' "$NEW_BUILD" ;;
  compose)
    case "$*" in
      *" up "*)
        printf 'running|redblink-dune-docker-console:dev|unless-stopped|false||18088|||host||\\n' > "$S/redblink-dune-docker-console"
        answer="$NEW_BUILD"
        for f in "$S"/*; do
          [ "$(basename "$f")" = redblink-dune-docker-console ] && continue
          rd "$f"
          # Whatever its restart policy, a running container bound to the web port keeps it.
          [ "$st" = running ] && [ "$port" = 18088 ] && answer="$OLD_BUILD"
        done
        [ -n "\${FORCE_ANSWER+x}" ] && answer="$FORCE_ANSWER"
        printf '%s' "$answer" > "$TEST_ANSWER" ;;
    esac ;;
esac
exit 0
`);
  chmodSync(join(bin, "docker"), 0o755);
  const answer = join(scratch, "answer");
  const curlCalls = join(scratch, "curl-calls");
  writeFileSync(join(bin, "curl"), `#!/bin/bash
url="\${@: -1}"
printf '%s\\n' "$url" >> "$TEST_CURL_CALLS"
printf '%s\\n' "$*" >> "$TEST_CURL_CALLS.args"
[ -s "$TEST_ANSWER" ] || exit 7
a="$(cat "$TEST_ANSWER")"
asked="\${url##*build=}"
if [ "$a" = nobuildid ]; then printf '{"ok":true,"app":"console"}'
elif [ "$a" = "$asked" ]; then printf '{"ok":true,"app":"console","match":true}'
else printf '{"ok":true,"app":"console","match":false}'; fi
`);
  chmodSync(join(bin, "curl"), 0o755);
  // proj is the Compose project label, net the network mode (host unless given), pub the published host ports ("18088," form).
  const put = (name, st, img, pol, arm = "false", label = "", port = "", svc = "", xenv = "", proj = "", net = "host", pub = "") => writeFileSync(join(state, name), `${st}|${img}|${pol}|${arm}|${label}|${port}|${svc}|${proj}|${net}|${pub}|${xenv}\n`);
  put(LIVE, "running", `${LIVE}:dev`, "unless-stopped", "false", "", "18088");
  const run = (args, extra = {}) => spawnSync("bash", [join(scripts, "console.sh"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_DOCKER_CALLS: calls, TEST_STATE: state, TEST_ANSWER: answer, TEST_CURL_CALLS: curlCalls, HOSTNAME: "script-host-not-a-container",
      NEW_BUILD, OLD_BUILD, DUNE_COMPOSE_PROJECT_NAME: "fixture-project", COMPOSE_PROJECT_NAME: "fixture-project",
      ADMIN_WEB_PORT: "", ADMIN_BIND_PORT: "", DUNE_SKIP_STACK_GIT_REPAIR: "1",
      DUNE_CONSOLE_VERIFY_ATTEMPTS: "2", DUNE_CONSOLE_VERIFY_INTERVAL: "0", ...extra },
  });
  const read = name => (existsSync(join(state, name)) ? readFileSync(join(state, name), "utf8").trim().split("|").slice(0, 3).join("|") : null);
  const sourceRun = (snippet, extra = {}) => spawnSync("bash", ["-c", `. "${join(scripts, "lib/console-leftovers.sh")}"; ${snippet}`], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_DOCKER_CALLS: calls, TEST_STATE: state, TEST_ANSWER: answer, TEST_CURL_CALLS: curlCalls,
      NEW_BUILD, OLD_BUILD, HOSTNAME: "script-host-not-a-container", DUNE_CONSOLE_VERIFY_ATTEMPTS: "2", DUNE_CONSOLE_VERIFY_INTERVAL: "0", ...extra },
  });
  const setAnswer = value => writeFileSync(answer, value);
  const curlLog = () => (existsSync(curlCalls) ? readFileSync(curlCalls, "utf8").trim().split("\n") : []);
  const dockerCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
  return { root, put, run, read, sourceRun, setAnswer, curlLog, dockerCalls, names: () => readdirSync(state), cleanup() { rmSync(scratch, { recursive: true, force: true }); } };
}

for (const command of ["restart", "reload"]) {
  test(`console ${command} stops a running rollback copy so it cannot take the port, and confirms the new build answers`, () => {
    const f = fixture();
    try {
      f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088");
      const result = f.run([command]);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(f.read(`${LIVE}-prev`), "exited|sha256:oldimage|no", "kept for rollback, stopped, restart policy off");
      assert.match(result.stdout, new RegExp(`Stopped leftover Console container '${LIVE}-prev'`));
      assert.match(result.stdout, /answering with the build just started/);
      const calls = f.dockerCalls();
      const stopAt = calls.findIndex(c => c === `stop ${LIVE}-prev`);
      const rmAt = calls.findIndex(c => c === `rm -f ${LIVE}`);
      assert.ok(stopAt >= 0 && rmAt > stopAt, "the leftover is stopped before the live container is removed:\n" + calls.join("\n"));
      assert.ok(calls.findIndex(c => c === `update --restart=no ${LIVE}-prev`) < stopAt);
    } finally { f.cleanup(); }
  });
}

test("a leftover that cannot be stopped is refused before the live console is touched", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088");
    const result = f.run(["restart"], { FAIL_STOP: `${LIVE}-prev` });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Refusing to replace the Console: leftover container 'redblink-dune-docker-console-prev'/);
    assert.match(result.stderr, /could not be stopped/);
    const calls = f.dockerCalls();
    assert.equal(calls.some(c => c === `rm -f ${LIVE}`), false, "the live console is left alone when a leftover cannot be stopped");
    assert.equal(calls.some(c => / up /.test(c)), false);
  } finally { f.cleanup(); }
});

test("a leftover whose restart policy cannot be turned off is refused", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088");
    const result = f.run(["reload"], { FAIL_UPDATE: `${LIVE}-prev` });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /restart policy 'unless-stopped' and it could not be turned off/);
    assert.equal(f.dockerCalls().some(c => c === `rm -f ${LIVE}`), false);
  } finally { f.cleanup(); }
});

test("a stopped rollback copy that would restart (policy unless-stopped) gets its restart policy removed", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "exited", "sha256:oldimage", "unless-stopped", "false", "", "18088");
    const result = f.run(["restart"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.read(`${LIVE}-prev`), "exited|sha256:oldimage|no");
    assert.equal(f.dockerCalls().some(c => c === `stop ${LIVE}-prev`), false, "already stopped: no stop needed");
  } finally { f.cleanup(); }
});

test("a stopped copy without a restart policy and the self-update helper container are left untouched", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-old`, "exited", "sha256:oldimage", "no", "false", "", "18088");
    f.put("dune-console-self-update-1700000000", "running", `${LIVE}:dev`, "no");
    const result = f.run(["restart"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const calls = f.dockerCalls();
    assert.equal(calls.some(c => c.includes(`${LIVE}-old`) && /^(update|stop|rm)/.test(c)), false);
    assert.equal(calls.some(c => c.includes("dune-console-self-update-") && /^(update|stop|rm)/.test(c)), false);
    assert.equal(f.read("dune-console-self-update-1700000000"), `running|${LIVE}:dev|no`);
  } finally { f.cleanup(); }
});

test("an older build answering the port fails the restart, naming the build and that no container is holding it", () => {
  const f = fixture();
  try {
    const result = f.run(["restart"], { FORCE_ANSWER: OLD_BUILD });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`answering with a different build, not the build just started \\(${NEW_BUILD}\\)`));
    assert.equal(result.stderr.includes(OLD_BUILD), false, "the answering build id is never shown or read from the health route");
    assert.ok(f.curlLog().every(u => u.endsWith(`/api/health?build=${NEW_BUILD}`)), "the script sends the expected id: " + f.curlLog().join(" "));
    assert.match(result.stderr, /another process may be holding the port/);
    assert.doesNotMatch(result.stdout, /Dune Docker Console restarted\./);
  } finally { f.cleanup(); }
});

test("an answer without a match field (an image built before this check, e.g. after `dune console reload`) only warns", () => {
  const f = fixture();
  try {
    const result = f.run(["reload"], { FORCE_ANSWER: "nobuildid" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stderr, /cannot confirm its build/);
    assert.doesNotMatch(result.stderr, /different build/);
  } finally { f.cleanup(); }
});

test("a present-but-false match still fails after an earlier answer without a match", () => {
  const f = fixture();
  try {
    const result = f.run(["restart"], { FORCE_ANSWER: OLD_BUILD });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /different build/);
  } finally { f.cleanup(); }
});

test("the new build id is read again when docker exec fails at first (a container that is still starting or restarting)", () => {
  const f = fixture();
  try {
    const result = f.run(["restart"], { FORCE_ANSWER: OLD_BUILD, FAIL_EXEC_TIMES: "3" });
    assert.equal(result.status, 1, "the check ran after the retries, so the wrong build is found:\n" + result.stdout + result.stderr);
    assert.match(result.stderr, /different build/);
    const never = f.run(["restart"], { FORCE_ANSWER: OLD_BUILD, FAIL_EXEC_TIMES: "99" });
    assert.equal(never.status, 0, "unreadable id: warning only");
    assert.match(never.stderr, /could not read the build id/);
  } finally { f.cleanup(); }
});

test("a container list that cannot be read stops the restart before the live console is touched", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088");
    for (const command of ["restart", "reload"]) {
      const result = f.run([command], { FAIL_PS: "1" });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /list of containers could not be read/);
    }
    assert.equal(f.dockerCalls().some(c => c === `rm -f ${LIVE}` || / up /.test(c)), false);
  } finally { f.cleanup(); }
});

test("a second Console instance on another port is left alone; one holding the same port is stopped", () => {
  for (const command of ["restart", "reload"]) {
    const f = fixture();
    try {
      f.put(`${LIVE}-second`, "running", `${LIVE}:dev`, "unless-stopped", "false", "", "18089");
      f.put(`${LIVE}2`, "running", `${LIVE}:dev`, "unless-stopped", "false", "", "18090");
      f.put("my-console", "running", "sha256:oldimage", "unless-stopped", "false", "", "18088", LIVE);
      f.put("other-app", "running", "nginx:1", "unless-stopped", "false", "", "18088");
      // The second instances answer on their own ports, not on 18088.
      const result = f.run([command], { FORCE_ANSWER: NEW_BUILD });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(f.read(`${LIVE}-second`), `running|${LIVE}:dev|unless-stopped`);
      assert.equal(f.read(`${LIVE}2`), `running|${LIVE}:dev|unless-stopped`);
      assert.equal(f.read("my-console"), "exited|sha256:oldimage|no", "the container holding port 18088 with this Console's compose service is a leftover whatever its name");
      assert.equal(f.read("other-app"), "running|nginx:1|unless-stopped", "another application that only has the same ADMIN_BIND_PORT value is never stopped, even when the port is known");
      assert.equal(f.dockerCalls().some(c => /^(update|stop|rm) .*other-app/.test(c)), false);
      assert.equal(f.dockerCalls().some(c => /^(update|stop|rm) /.test(c) && (c.endsWith(`-second`) || c.endsWith(`${LIVE}2`))), false);
    } finally { f.cleanup(); }
  }
});

test("rollback suffixes -prev, -old, -rollback, -bak are matched; other suffixes without the port are not", () => {
  const f = fixture();
  try {
    for (const suffix of ["prev", "old", "rollback", "bak", "prev2"]) f.put(`${LIVE}-${suffix}`, "exited", "sha256:oldimage", "unless-stopped", "false", "", "18088");
    f.put(`${LIVE}-staging`, "exited", "sha256:oldimage", "unless-stopped");
    const result = f.run(["restart"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    for (const suffix of ["prev", "old", "rollback", "bak", "prev2"]) assert.equal(f.read(`${LIVE}-${suffix}`), "exited|sha256:oldimage|no", suffix);
    assert.equal(f.read(`${LIVE}-staging`), "exited|sha256:oldimage|unless-stopped");
  } finally { f.cleanup(); }
});

test("nothing answering within the checks only warns, so a slow host is not failed", () => {
  const f = fixture();
  try {
    const result = f.run(["restart"], { FORCE_ANSWER: "" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stderr, /did not answer on port 18088 after 2 checks/);
  } finally { f.cleanup(); }
});

test("status lists another Console container that could take the port", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088");
    const result = f.run(["status"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Other Console container: ${LIVE}-prev \\(running, image sha256:oldimage\\)`));
  } finally { f.cleanup(); }
});

test("self-update's console rebuild stops a rollback copy before replacing the live container and verifies the build", () => {
  const source = readFileSync(join(repoRoot, "runtime/scripts/self-update.sh"), "utf8");
  const start = source.indexOf("rebuild_web_console_now() {");
  const body = source.slice(start, source.indexOf("\n}\n", start));
  assert.ok(body.indexOf("console_quiesce_leftovers") > 0);
  assert.ok(body.indexOf("console_quiesce_leftovers") < body.indexOf('docker rm -f "$service"'));
  assert.ok(body.indexOf("console_finish_verify") > body.indexOf("up -d --force-recreate"));
  assert.match(body, /verify_known=0/, "a guessed port is flagged so a mismatch only warns");
});

const HELPERS = [
  ["dune-console-reload-1700000000", "no"],
  ["dune-web-self-update-1700000000", "no"],
  ["redblink-dune-console-restart-1700000000", "no"],
  ["dune-system-backup", "no"],
  ["dune-restart-schedule-run", "no"],
  ["dune-ip-change-restart-run", "no"],
  ["another-console-instance", "unless-stopped"],
];

test("helper and unrelated containers on the Console image are not stopped, even with a restart policy (reload and web self-update helpers run these scripts)", () => {
  for (const command of ["restart", "reload"]) {
    const f = fixture();
    try {
      for (const [name, policy] of HELPERS) f.put(name, "running", `${LIVE}:dev`, policy);
      f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088");
      // The helpers are not holders of the web port in this model: only the build answers.
      const result = f.run([command], { FORCE_ANSWER: NEW_BUILD });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const calls = f.dockerCalls();
      for (const [name, policy] of HELPERS) {
        assert.equal(calls.some(c => c.split(" ").includes(name) && /^(update|stop|rm)/.test(c)), false, `${name} was touched:\n${calls.join("\n")}`);
        assert.equal(f.read(name), `running|${LIVE}:dev|${policy}`);
      }
      assert.equal(f.read(`${LIVE}-prev`), "exited|sha256:oldimage|no", "the real leftover is still handled");
    } finally { f.cleanup(); }
  }
});

test("a container with the self-update-helper label or started with --rm is never stopped", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-helper`, "running", `${LIVE}:dev`, "unless-stopped", "false", "self-update-helper");
    f.put(`${LIVE}-tmp`, "running", `${LIVE}:dev`, "unless-stopped", "true");
    const result = f.run(["reload"], { FORCE_ANSWER: NEW_BUILD });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.dockerCalls().some(c => /^(update|stop|rm) /.test(c) && /-(helper|tmp)$/.test(c)), false);
    assert.equal(f.read(`${LIVE}-helper`), `running|${LIVE}:dev|unless-stopped`);
    assert.equal(f.read(`${LIVE}-tmp`), `running|${LIVE}:dev|unless-stopped`);
  } finally { f.cleanup(); }
});

test("the container running the script is never stopped (matched by name or by the start of its id)", () => {
  for (const hostname of [`${LIVE}-runner`, "id-" + LIVE + "-runne"]) {
    const f = fixture();
    try {
      f.put(`${LIVE}-runner`, "running", `${LIVE}:dev`, "unless-stopped");
      const result = f.run(["reload"], { HOSTNAME: hostname, FORCE_ANSWER: NEW_BUILD });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(f.dockerCalls().some(c => /^(update|stop|rm) /.test(c) && c.endsWith(`${LIVE}-runner`)), false, hostname);
      assert.equal(f.read(`${LIVE}-runner`), `running|${LIVE}:dev|unless-stopped`);
    } finally { f.cleanup(); }
  }
});

test("a Console-named container with restart policy no is left alone", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-manual`, "running", "sha256:oldimage", "no");
    const result = f.run(["restart"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.dockerCalls().some(c => /^(update|stop) /.test(c)), false);
  } finally { f.cleanup(); }
});

test("a container that disappears while the leftovers are handled does not refuse the restart", () => {
  for (const extra of [{ VANISH_ON_STOP: `${LIVE}-prev` }, { VANISH_AFTER_PS: `${LIVE}-prev` }]) {
    const f = fixture();
    try {
      f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088");
      f.put(`${LIVE}-prev2`, "running", "sha256:oldimage2", "unless-stopped", "false", "", "18088");
      const result = f.run(["restart"], extra);
      assert.equal(result.status, 0, JSON.stringify(extra) + result.stdout + result.stderr);
      assert.equal(f.read(`${LIVE}-prev2`), "exited|sha256:oldimage2|no", "the others are still handled");
    } finally { f.cleanup(); }
  }
});

test("status lists only containers that could take the port: not helpers, not policy no", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088");
    f.put(`${LIVE}-manual`, "running", "sha256:oldimage", "no");
    f.put("dune-console-reload-1700000000", "running", `${LIVE}:dev`, "no");
    const result = f.run(["status"]);
    const listed = result.stdout.split("\n").filter(line => line.startsWith("Other Console container:"));
    assert.equal(listed.length, 1, listed.join("\n"));
    assert.match(listed[0], new RegExp(`^Other Console container: ${LIVE}-prev `));
  } finally { f.cleanup(); }
});

test("a mismatching answer after a self-update rebuild fails only when the port is known, otherwise it warns", () => {
  const f = fixture();
  try {
    f.setAnswer(OLD_BUILD);
    const known = f.sourceRun(`console_finish_verify ${LIVE} 18088 1`);
    assert.equal(known.status, 1, known.stdout + known.stderr);
    assert.match(known.stderr, /different build/);
    const guessed = f.sourceRun(`console_finish_verify ${LIVE} 8088 0`);
    assert.equal(guessed.status, 0, guessed.stdout + guessed.stderr);
    assert.match(guessed.stderr, /only a guess/);
    f.setAnswer(NEW_BUILD);
    assert.equal(f.sourceRun(`console_finish_verify ${LIVE} 18088 1`).status, 0);
  } finally { f.cleanup(); }
});

// Third review round (#1790).
test("after a rebuild, an answer without a match field fails: a leftover older build is still serving; reload (no rebuild) only warns", () => {
  const f = fixture();
  try {
    const restart = f.run(["restart"], { FORCE_ANSWER: "nobuildid" });
    assert.equal(restart.status, 1, restart.stdout + restart.stderr);
    assert.match(restart.stderr, /answered without a build match after a rebuild/);
    assert.doesNotMatch(restart.stdout, /Dune Docker Console restarted\./);
    const reload = f.run(["reload"], { FORCE_ANSWER: "nobuildid" });
    assert.equal(reload.status, 0, reload.stdout + reload.stderr);
    assert.match(reload.stderr, /cannot confirm its build/);
  } finally { f.cleanup(); }
});

test("self-update's rebuild treats a missing match as a failure only when the port is known; a call without the rebuilt flag only warns", () => {
  const f = fixture();
  try {
    f.setAnswer("nobuildid");
    const known = f.sourceRun(`console_finish_verify ${LIVE} 18088 1 "" 1`);
    assert.equal(known.status, 1, known.stdout + known.stderr);
    assert.match(known.stderr, /answered without a build match after a rebuild/);
    const guessed = f.sourceRun(`console_finish_verify ${LIVE} 8088 0 "" 1`);
    assert.equal(guessed.status, 0, guessed.stdout + guessed.stderr);
    assert.match(guessed.stderr, /only a guess/);
    const noRebuild = f.sourceRun(`console_finish_verify ${LIVE} 18088 1`);
    assert.equal(noRebuild.status, 0, noRebuild.stdout + noRebuild.stderr);
    assert.match(noRebuild.stderr, /cannot confirm its build/);
  } finally { f.cleanup(); }
  const source = readFileSync(join(repoRoot, "runtime/scripts/self-update.sh"), "utf8");
  assert.match(source, /console_finish_verify "\$service" "\$verify_port" "\$verify_known" "" 1/, "self-update passes the rebuilt flag");
});

test("a running rollback copy with restart policy no that holds the web port is stopped too", () => {
  for (const command of ["restart", "reload"]) {
    const f = fixture();
    try {
      f.put(`${LIVE}-old`, "running", "sha256:oldimage", "no", "false", "", "18088");
      const result = f.run([command]);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(f.read(`${LIVE}-old`), "exited|sha256:oldimage|no");
      assert.match(result.stdout, new RegExp(`Stopped leftover Console container '${LIVE}-old'`));
      const calls = f.dockerCalls();
      assert.equal(calls.some(c => c === `update --restart=no ${LIVE}-old`), false, "no policy change is needed");
      assert.ok(calls.some(c => c === `stop ${LIVE}-old`));
    } finally { f.cleanup(); }
  }
});

test("an environment value that contains a space cannot forge a port match", () => {
  const f = fixture();
  try {
    f.put("unrelated-service", "running", "sha256:other", "unless-stopped", "false", "", "", "", "NOTE=a ADMIN_BIND_PORT=18088");
    f.put("real-holder", "running", "sha256:oldimage", "unless-stopped", "false", "", "18088", LIVE);
    const result = f.run(["restart"], { FORCE_ANSWER: NEW_BUILD });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.read("unrelated-service"), "running|sha256:other|unless-stopped", "the forged token did not match");
    assert.equal(f.read("real-holder"), "exited|sha256:oldimage|no", "a real ADMIN_BIND_PORT entry still matches");
  } finally { f.cleanup(); }
});

test("a rollback-looking name is a leftover only with this Console's port or compose service label", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-old`, "running", "sha256:unrelated", "unless-stopped");
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "", LIVE);
    f.put(`${LIVE}-bak`, "running", "sha256:elsewhere", "unless-stopped", "false", "", "18089", LIVE);
    const result = f.run(["restart"], { FORCE_ANSWER: NEW_BUILD });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.read(`${LIVE}-old`), "running|sha256:unrelated|unless-stopped", "similar name alone is not enough");
    assert.equal(f.read(`${LIVE}-prev`), "exited|sha256:oldimage|no", "the Console's own compose service label is");
    assert.equal(f.read(`${LIVE}-bak`), "running|sha256:elsewhere|unless-stopped", "another port is not a competitor");
  } finally { f.cleanup(); }
});

// When the web port is not known (no ADMIN_WEB_PORT, ADMIN_BIND_PORT or .env entry) it falls back to 8088. Another
// container that happens to be configured with ADMIN_BIND_PORT=8088 is then not necessarily this Console's.
test("a container holding the port is a leftover only if it is this Console's image, compose service or rollback name, whether the port is known or guessed", () => {
  const f = fixture();
  try {
    f.put("other-app", "running", "nginx:1", "unless-stopped", "false", "", "8088");
    f.put("other-app-2", "running", "sha256:unrelated", "unless-stopped", "false", "", "8088", "web");
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "8088");
    f.put("rollback-by-service", "running", "sha256:oldimage", "unless-stopped", "false", "", "8088", LIVE);
    f.put("rollback-by-image", "running", `${LIVE}:old`, "unless-stopped", "false", "", "8088");
    const listed = f.sourceRun(`console_other_containers ${LIVE} 8088 | cut -d'|' -f1 | LC_ALL=C sort`);
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(listed.stdout.trim(), `${LIVE}-prev\nrollback-by-image\nrollback-by-service`);
    const quiesce = f.sourceRun(`console_quiesce_leftovers ${LIVE} 8088`);
    assert.equal(quiesce.status, 0, quiesce.stderr);
    assert.equal(f.read("other-app"), "running|nginx:1|unless-stopped");
    assert.equal(f.read("other-app-2"), "running|sha256:unrelated|unless-stopped");
  } finally { f.cleanup(); }
});

test("a restart with no known port does not stop an unrelated container configured with port 8088", () => {
  for (const command of ["restart", "reload"]) {
    const f = fixture();
    try {
      writeFileSync(join(f.root, ".env"), "SOMETHING=1\n");
      f.put(`${LIVE}`, "running", `${LIVE}:dev`, "unless-stopped", "false", "", "8088");
      f.put("other-app", "running", "nginx:1", "unless-stopped", "false", "", "8088");
      const result = f.run([command], { FORCE_ANSWER: NEW_BUILD });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(f.read("other-app"), "running|nginx:1|unless-stopped", "not this Console's: left alone");
      assert.equal(f.dockerCalls().some(c => /^(update|stop|rm) .*other-app/.test(c)), false);
    } finally { f.cleanup(); }
  }
});

// P3 review finding: console.sh failed on a mismatch even when the port was only the 8088 default, while self-update.sh
// only warned. Both now use console_finish_verify.
test("a mismatching answer on a guessed port only warns in dune console restart and reload, and names no unrelated container", () => {
  for (const command of ["restart", "reload"]) {
    const f = fixture();
    try {
      writeFileSync(join(f.root, ".env"), "SOMETHING=1\n");
      f.put("other-app", "running", "nginx:1", "unless-stopped", "false", "", "8088");
      f.put("other-app-2", "running", "sha256:unrelated", "no", "false", "", "8088", "web");
      const result = f.run([command], { FORCE_ANSWER: OLD_BUILD });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stderr, /only a guess/);
      assert.match(result.stderr, /only the default/);
      assert.equal(result.stderr.includes("other-app"), false, "unrelated containers that merely use port 8088 are not named");
      assert.doesNotMatch(result.stdout, /answering with the build just started/);
    } finally { f.cleanup(); }
  }
});

test("a mismatching answer on a configured port still fails dune console restart", () => {
  const f = fixture();
  try {
    const result = f.run(["restart"], { FORCE_ANSWER: OLD_BUILD });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.doesNotMatch(result.stderr, /only a guess|only the default/);
  } finally { f.cleanup(); }
});

// P3 review finding: a stopped copy whose restart policy was only changed was reported as "Stopped ... was exited".
test("a stopped copy whose restart policy was only turned off is not reported as stopped", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "exited", "sha256:oldimage", "unless-stopped", "false", "", "18088");
    const result = f.run(["restart"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, /Stopped leftover Console container[^\n]*was exited/);
    assert.match(result.stdout, new RegExp(`Leftover Console container '${LIVE}-prev' \\(image sha256:oldimage\\) was already exited and is left stopped; its restart policy 'unless-stopped' is now 'no'`));
    assert.equal(f.dockerCalls().some(c => c === `stop ${LIVE}-prev`), false);
  } finally { f.cleanup(); }
});

test("the restart script's own build check carries the marker the Console exempts from the shared per-address bucket", () => {
  const f = fixture();
  try {
    f.setAnswer(NEW_BUILD);
    const result = f.sourceRun(`console_health_body 18088 "" ${NEW_BUILD}`);
    assert.equal(result.status, 0, result.stderr);
    const args = readFileSync(`${join(f.root, "..", "curl-calls")}.args`, "utf8");
    assert.match(args, /x-dune-restart-check: 1/);
  } finally { f.cleanup(); }
});

test("a container that cannot be inspected is reported, not silently skipped", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088");
    const result = f.run(["restart"], { FAIL_INSPECT: `${LIVE}-prev`, FORCE_ANSWER: NEW_BUILD });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stderr, new RegExp(`could not inspect container '${LIVE}-prev'`));
  } finally { f.cleanup(); }
});

test("status lists a running rollback copy with restart policy no that holds the port", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-old`, "running", "sha256:oldimage", "no", "false", "", "18088");
    const result = f.run(["status"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Other Console container: ${LIVE}-old \\(running, image sha256:oldimage\\)`));
  } finally { f.cleanup(); }
});

// A second, independent Compose deployment can run the same Console image with the same internal
// port (ADMIN_BIND_PORT) on its own Docker network. It does not belong to this deployment and cannot
// take this deployment's host port, so replacing this Console must leave it running.
test("another Compose deployment with the same image and internal port is left alone; the real rollback copy is still stopped", () => {
  const PROJECT = "dune-awakening-selfhost-docker";
  for (const command of ["restart", "reload"]) {
    const f = fixture();
    try {
      // The real rollback copy: the live Console's own project, host network, same port.
      f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088", LIVE, "", PROJECT, "host");
      // Another deployment: a different Compose project, same image, same internal port, own bridge network, publishing nothing.
      f.put("other-stack-console-1", "running", `${LIVE}:dev`, "unless-stopped", "false", "", "18088", LIVE, "", "other-stack", "other-stack_default");
      // The same, but also on the host network: still another deployment, so still not ours.
      f.put("third-stack-console-1", "running", `${LIVE}:dev`, "unless-stopped", "false", "", "18088", LIVE, "", "third-stack", "host");
      // This deployment's own rollback copy on a bridge network that publishes nothing: it cannot take the host port.
      f.put(`${LIVE}-bak`, "running", `${LIVE}:old`, "unless-stopped", "false", "", "18088", LIVE, "", PROJECT, "bridge");
      // A non-compose copy named like a rollback of the live one but on another network than the live one's.
      f.put(`${LIVE}-old`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088", "", "", "", "other_net");
      const result = f.run([command], { FORCE_ANSWER: NEW_BUILD });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(f.read(`${LIVE}-prev`), "exited|sha256:oldimage|no", "the rollback copy of this deployment is stopped");
      assert.equal(f.read("other-stack-console-1"), `running|${LIVE}:dev|unless-stopped`, "a separate deployment on its own network is left alone");
      assert.equal(f.read("third-stack-console-1"), `running|${LIVE}:dev|unless-stopped`, "a separate Compose project is left alone even on the host network");
      assert.equal(f.read(`${LIVE}-bak`), `running|${LIVE}:old|unless-stopped`, "a bridge copy that publishes nothing cannot take the host port");
      assert.equal(f.read(`${LIVE}-old`), "running|sha256:oldimage|unless-stopped", "a rollback-named copy on another network than the live one is not ours");
      assert.equal(f.dockerCalls().some((c) => /^(update|stop|rm) .*(other-stack|third-stack)/.test(c)), false);
    } finally { f.cleanup(); }
  }
});

test("a copy of this deployment on a bridge network is a leftover when it publishes the web port", () => {
  const PROJECT = "dune-awakening-selfhost-docker";
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped", "false", "", "18088", LIVE, "", PROJECT, "bridge", "18088,");
    f.put("other-stack-console-1", "running", `${LIVE}:dev`, "unless-stopped", "false", "", "18088", LIVE, "", "other-stack", "bridge", "18088,");
    const listed = f.sourceRun(`console_other_containers ${LIVE} 18088 ${PROJECT} | cut -d'|' -f1 | LC_ALL=C sort`);
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(listed.stdout.trim(), `${LIVE}-prev`);
  } finally { f.cleanup(); }
});
