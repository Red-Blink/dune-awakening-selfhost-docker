// The Console is recreated by detached helpers that cannot decrypt a migrated
// secret themselves. These tests run the real reload script, including its
// fail-closed secret step, with only Docker replaced.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TaskManager } from "../src/tasks.js";
import { api, getFreePort, login, startConsole, stopProcess, waitForHealth } from "../test-support/consoleHarness.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const KEY = "DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET";
const SECRET = "hosted-client-secret-value";

// An installation whose hosted bot secret has been moved to the encrypted store,
// on a machine without the key to read it.
function installation({ secretsLibrary = true, migrated = true, legacySecret = null } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "dune-console-reload-secret-"));
  const root = join(scratch, "install");
  const scripts = join(root, "runtime/scripts");
  const bin = join(scratch, "bin");
  const library = secretsLibrary ? ["lib/console-secrets-env.sh"] : [];
  for (const name of ["dune", "console.sh", "compose-project.sh", "lib/console-leftovers.sh", ...library, "lib/secrets.sh", "lib/secrets_aead.py"]) {
    mkdirSync(dirname(join(scripts, name)), { recursive: true });
    copyFileSync(join(repoRoot, "runtime/scripts", name), join(scripts, name));
    chmodSync(join(scripts, name), 0o755);
  }
  mkdirSync(join(root, "runtime/generated/.secrets-migrated"), { recursive: true });
  if (migrated) writeFileSync(join(root, "runtime/generated/.secrets-migrated/discord-hosted-bot-oauth-client-secret.done"), "");
  if (legacySecret !== null) {
    mkdirSync(join(root, "runtime/secrets"), { recursive: true });
    writeFileSync(join(root, "runtime/secrets/discord-hosted-bot-oauth-client-secret.txt"), legacySecret);
  }
  // `dune start` hands over to this once the Console is up.
  writeFileSync(join(scripts, "start-all.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(root, "docker-compose.web.yml"), "services: {}\n");
  writeFileSync(join(root, "docker-compose.yml"), "services: {}\n");
  mkdirSync(bin);
  const calls = join(scratch, "docker-calls");
  writeFileSync(join(bin, "docker"), `#!/bin/sh
printf '%s\\n' "$*" >> "$TEST_DOCKER_CALLS"
case " $* " in
  *" config --services "*) printf 'orchestrator\\nredblink-dune-docker-console\\n' ;;
  *" ps "*) printf '%s\\n' $TEST_DOCKER_RUNNING ;;
  *" up "*) printf 'up_secret=%s\\n' "$${KEY}" >> "$TEST_DOCKER_CALLS" ;;
esac
`, { mode: 0o755 });
  const run = (command, env) => spawnSync("bash", ["-c", command], {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: scratch, TEST_DOCKER_CALLS: calls,
      DUNE_COMPOSE_PROJECT_NAME: "fixture-project", DUNE_SKIP_STACK_GIT_REPAIR: "1", TEST_DOCKER_RUNNING: "", ...env
    }
  });
  const dockerCalls = () => existsSync(calls) ? readFileSync(calls, "utf8") : "";
  return { run, dockerCalls, cleanup: () => rmSync(scratch, { recursive: true, force: true }) };
}

// The environment Docker gives a helper started with these arguments.
function helperEnvironment(args) {
  const env = {};
  args.forEach((arg, index) => {
    if (args[index - 1] !== "-e") return;
    const separator = arg.indexOf("=");
    if (separator < 0) env[arg] = process.env[arg];
    else env[arg.slice(0, separator)] = arg.slice(separator + 1);
  });
  return env;
}

test("a reload started from the Console gives the recreated container the migrated hosted bot secret", async () => {
  const previous = { project: process.env.DUNE_COMPOSE_PROJECT_NAME, secret: process.env[KEY] };
  process.env.DUNE_COMPOSE_PROJECT_NAME = "fixture-project";
  process.env[KEY] = SECRET;
  const install = installation();
  const calls = [];
  try {
    const manager = new TaskManager({
      repoRoot: mkdtempSync(join(tmpdir(), "dune-console-reload-task-")),
      hostRepoRoot: "/host/repo",
      taskRetention: 20,
      commandTimeoutMs: 5000
    }, {
      runDockerCommand: async (args) => {
        calls.push(args);
        return { code: 0, stdout: "helper-id\n", stderr: "" };
      }
    });
    const created = manager.create("console", "consoleReload", {});
    for (let attempt = 0; attempt < 200 && manager.get(created.id)?.status !== "succeeded"; attempt += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 5));
    }
    const helper = calls.find((args) => args[0] === "run");
    assert.ok(helper, "the reload helper was not started");
    assert.ok(!helper.some((arg) => arg.includes(SECRET)), "the secret value must not be on the command line");

    const result = install.run(helper.at(-1), helperEnvironment(helper));
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(install.dockerCalls(), new RegExp(`^up_secret=${SECRET}$`, "m"));
  } finally {
    install.cleanup();
    if (previous.project === undefined) delete process.env.DUNE_COMPOSE_PROJECT_NAME;
    else process.env.DUNE_COMPOSE_PROJECT_NAME = previous.project;
    if (previous.secret === undefined) delete process.env[KEY];
    else process.env[KEY] = previous.secret;
  }
});

for (const command of ["start", "manager"]) {
  test(`dune ${command} gives the Console it starts the hosted bot secret from a plaintext secret file`, () => {
    const install = installation({ migrated: false, legacySecret: SECRET });
    try {
      const result = install.run(`runtime/scripts/dune ${command}`, {});
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.match(install.dockerCalls(), new RegExp(`^up_secret=${SECRET}$`, "m"));
    } finally {
      install.cleanup();
    }
  });

  test(`dune ${command} stops before the Console is started when the migrated secret cannot be read`, () => {
    const install = installation();
    try {
      const result = install.run(`runtime/scripts/dune ${command}`, {});
      assert.notEqual(result.status, 0, result.stdout);
      assert.match(result.stderr, /refusing plaintext fallback/);
      assert.doesNotMatch(install.dockerCalls(), / up /);
    } finally {
      install.cleanup();
    }
  });

  test(`dune ${command} starts the Console in an installation without the secrets library`, () => {
    const install = installation({ secretsLibrary: false });
    try {
      const result = install.run(`runtime/scripts/dune ${command}`, {});
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.match(install.dockerCalls(), /^compose -f docker-compose\.web\.yml up -d --build /m);
    } finally {
      install.cleanup();
    }
  });
}

test("dune start stops before the orchestrator is started when the migrated secret cannot be read", () => {
  const install = installation();
  try {
    const result = install.run("runtime/scripts/dune start", {});
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /refusing plaintext fallback/);
    assert.doesNotMatch(install.dockerCalls(), / up /, "nothing may be started");
  } finally {
    install.cleanup();
  }
});

test("dune start does not need the secret when the Console is already running", () => {
  const install = installation();
  try {
    const result = install.run("runtime/scripts/dune start", { TEST_DOCKER_RUNNING: "redblink-dune-docker-console" });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stderr, /refusing plaintext fallback/);
    assert.match(install.dockerCalls(), /up -d --build orchestrator/);
    assert.doesNotMatch(install.dockerCalls(), /up -d --build redblink-dune-docker-console/);
  } finally {
    install.cleanup();
  }
});

for (const command of ["restart", "reload"]) {
  test(`console ${command} stops before the Console is removed when the migrated secret cannot be read`, () => {
    const install = installation();
    try {
      const result = install.run(`runtime/scripts/console.sh ${command}`, {});
      assert.notEqual(result.status, 0, result.stdout);
      assert.match(result.stderr, /refusing plaintext fallback/);
      assert.doesNotMatch(install.dockerCalls(), /^rm -f| up | build /m);
    } finally {
      install.cleanup();
    }
  });

  test(`console ${command} completes in an installation without the secrets library`, () => {
    const install = installation({ secretsLibrary: false });
    try {
      const result = install.run(`runtime/scripts/console.sh ${command}`, {});
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.match(install.dockerCalls(), /^compose -f docker-compose\.web\.yml up -d /m);
    } finally {
      install.cleanup();
    }
  });
}

test("the web port restart helper is handed the hosted bot client secret by name, never by value", async () => {
  const root = mkdtempSync(join(tmpdir(), "dune-web-port-secret-"));
  const bin = mkdtempSync(join(tmpdir(), "dune-web-port-secret-bin-"));
  const log = join(bin, "helper-run");
  writeFileSync(join(bin, "docker"), `#!/bin/sh
case "$*" in
  *redblink-dune-console-restart-*)
    { printf 'arg=%s\\n' "$@"; printf 'client_env=%s\\n' "$${KEY}"; echo end; } > "$TEST_HELPER_LOG" ;;
esac
`, { mode: 0o755 });
  const port = await getFreePort();
  const proc = startConsole(port, root, {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    ADMIN_BIND_HOST: "127.0.0.1",
    ADMIN_PASSWORD: "synthetic-web-port-test-password",
    ADMIN_SECURE_COOKIES: "0",
    DUNE_COMPOSE_PROJECT_NAME: "fixture-project",
    TEST_HELPER_LOG: log,
    [KEY]: SECRET
  });
  try {
    await waitForHealth(port, 15000, proc.logs);
    const owner = await login(port, { password: "synthetic-web-port-test-password" });
    const nextPort = await getFreePort();
    assert.equal((await api(port, "/api/settings/web-port", { ...owner, body: { port: nextPort } })).status, 200);
    const read = () => existsSync(log) ? readFileSync(log, "utf8") : "";
    for (let attempt = 0; attempt < 200 && !read().endsWith("end\n"); attempt += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    const lines = read().split("\n");
    const args = lines.filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
    const named = args.indexOf(KEY);
    assert.ok(named > 0, "the helper must be given the variable");
    assert.equal(args[named - 1], "-e");
    assert.ok(!args.some((arg) => arg.includes(SECRET)), "the secret value must not be on the command line");
    assert.ok(lines.includes(`client_env=${SECRET}`));
  } finally {
    await stopProcess(proc.child);
    rmSync(root, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});
