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
case "$1" in
  ps)
    for f in "$S"/*; do
      [ -e "$f" ] || continue
      IFS='|' read -r st img pol < "$f"
      printf '%s|%s|%s\\n' "$(basename "$f")" "$st" "$img"
    done ;;
  inspect)
    name="\${@: -1}"
    IFS='|' read -r st img pol < "$S/$name" 2>/dev/null && printf '%s\\n' "$pol" ;;
  update)
    name="\${@: -1}"
    [ "\${FAIL_UPDATE:-}" = "$name" ] && exit 1
    IFS='|' read -r st img pol < "$S/$name"; printf '%s|%s|no\\n' "$st" "$img" > "$S/$name" ;;
  stop)
    name="\${@: -1}"
    [ "\${FAIL_STOP:-}" = "$name" ] && exit 1
    IFS='|' read -r st img pol < "$S/$name"; printf 'exited|%s|%s\\n' "$img" "$pol" > "$S/$name" ;;
  rm) rm -f "$S/\${@: -1}" ;;
  image) printf 'sha256:current\\n' ;;
  exec) printf '%s0000  /app/web-dist/index.html\\n' "$NEW_BUILD" ;;
  compose)
    case "$*" in
      *" up "*)
        printf 'running|redblink-dune-docker-console:dev|unless-stopped\\n' > "$S/redblink-dune-docker-console"
        answer="$NEW_BUILD"
        for f in "$S"/*; do
          [ "$(basename "$f")" = redblink-dune-docker-console ] && continue
          IFS='|' read -r st img pol < "$f"
          [ "$st" = running ] && [ "$pol" != no ] && answer="$OLD_BUILD"
        done
        [ -n "\${FORCE_ANSWER+x}" ] && answer="$FORCE_ANSWER"
        printf '%s' "$answer" > "$TEST_ANSWER" ;;
    esac ;;
esac
exit 0
`);
  chmodSync(join(bin, "docker"), 0o755);
  const answer = join(scratch, "answer");
  writeFileSync(join(bin, "curl"), `#!/bin/bash
[ -s "$TEST_ANSWER" ] || exit 7
a="$(cat "$TEST_ANSWER")"
if [ "$a" = nobuildid ]; then printf '{"ok":true,"app":"console"}'; else printf '{"ok":true,"app":"console","buildId":"%s"}' "$a"; fi
`);
  chmodSync(join(bin, "curl"), 0o755);
  const put = (name, st, img, pol) => writeFileSync(join(state, name), `${st}|${img}|${pol}\n`);
  put(LIVE, "running", `${LIVE}:dev`, "unless-stopped");
  const run = (args, extra = {}) => spawnSync("bash", [join(scripts, "console.sh"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_DOCKER_CALLS: calls, TEST_STATE: state, TEST_ANSWER: answer,
      NEW_BUILD, OLD_BUILD, DUNE_COMPOSE_PROJECT_NAME: "fixture-project", COMPOSE_PROJECT_NAME: "fixture-project",
      ADMIN_WEB_PORT: "", ADMIN_BIND_PORT: "", DUNE_SKIP_STACK_GIT_REPAIR: "1",
      DUNE_CONSOLE_VERIFY_ATTEMPTS: "2", DUNE_CONSOLE_VERIFY_INTERVAL: "0", ...extra },
  });
  const read = name => (existsSync(join(state, name)) ? readFileSync(join(state, name), "utf8").trim() : null);
  const dockerCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
  return { put, run, read, dockerCalls, names: () => readdirSync(state), cleanup() { rmSync(scratch, { recursive: true, force: true }); } };
}

for (const command of ["restart", "reload"]) {
  test(`console ${command} stops a running rollback copy so it cannot take the port, and confirms the new build answers`, () => {
    const f = fixture();
    try {
      f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped");
      const result = f.run([command]);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(f.read(`${LIVE}-prev`), "exited|sha256:oldimage|no", "kept for rollback, stopped, restart policy off");
      assert.match(result.stdout, new RegExp(`Stopped leftover Console container '${LIVE}-prev'`));
      assert.match(result.stdout, new RegExp(`answering with build ${NEW_BUILD}`));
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
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped");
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
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped");
    const result = f.run(["reload"], { FAIL_UPDATE: `${LIVE}-prev` });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /restart policy 'unless-stopped' and it could not be turned off/);
    assert.equal(f.dockerCalls().some(c => c === `rm -f ${LIVE}`), false);
  } finally { f.cleanup(); }
});

test("a stopped rollback copy that would restart (policy unless-stopped) gets its restart policy removed", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-prev`, "exited", "sha256:oldimage", "unless-stopped");
    const result = f.run(["restart"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.read(`${LIVE}-prev`), "exited|sha256:oldimage|no");
    assert.equal(f.dockerCalls().some(c => c === `stop ${LIVE}-prev`), false, "already stopped: no stop needed");
  } finally { f.cleanup(); }
});

test("a stopped copy without a restart policy and the self-update helper container are left untouched", () => {
  const f = fixture();
  try {
    f.put(`${LIVE}-old`, "exited", "sha256:oldimage", "no");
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
    assert.match(result.stderr, new RegExp(`answering with build '${OLD_BUILD}', not the build just started \\(${NEW_BUILD}\\)`));
    assert.match(result.stderr, /another process may be holding the port/);
    assert.doesNotMatch(result.stdout, /Dune Docker Console restarted\./);
  } finally { f.cleanup(); }
});

test("a build that answers without a build id (an older console) fails the check", () => {
  const f = fixture();
  try {
    const result = f.run(["reload"], { FORCE_ANSWER: "nobuildid" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /older build without a build id/);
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
    f.put(`${LIVE}-prev`, "running", "sha256:oldimage", "unless-stopped");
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
  assert.ok(body.indexOf("console_verify_answering_build") > body.indexOf("up -d --force-recreate"));
});
