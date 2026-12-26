// An update must not open a route to a stored policy or API key that the same
// policy or key could not reach before.
//
// fixtures/routes-v1.4.70.json lists the routes in v1.4.70's tables as
// [method, path, the action that release asked for]. The stored policies come
// from fixtures/policy-v1.4.70.json.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import * as actions from "../src/actions.js";
import { DEFAULT_POLICIES, evaluate, loadPolicies } from "../src/policy.js";
import { playerMayCall } from "../src/playerScope.js";

const fixture = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8"));
const routes = fixture("routes-v1.4.70.json");
const released = fixture("policy-v1.4.70.json");
const LOWER_TIERS = ["admin", "moderator", "player"];

// Everything the gate asks of a caller for a route, or null when it is refused
// for everyone.
function asked(method, path) {
  const action = actions.actionForRoute(path, method);
  if (!action) return null;
  const earlier = actions.earlierActionForRoute?.(path, method);
  return earlier ? [action, earlier] : [action];
}

test("every v1.4.70 route still asks for the action that release asked for", () => {
  const missing = routes
    .filter(([method, path, action]) => asked(method, path) && !asked(method, path).includes(action))
    .map(([method, path, action]) => `${method} ${path}: ${action} -> ${asked(method, path).join(" + ")}`);
  assert.deepEqual(missing, []);
});

for (const name of Object.keys(released.variants)) {
  test(`updating a v1.4.70 policy file (${name}) opens no route a tier could not reach`, () => {
    const { policies, actions: before } = released.variants[name];
    const root = mkdtempSync(join(tmpdir(), "route-upgrade-"));
    mkdirSync(join(root, "runtime", "generated"), { recursive: true });
    writeFileSync(join(root, "runtime", "generated", "iam-policies.json"), JSON.stringify(policies));
    const { warn, log } = console;
    console.warn = console.log = () => {};
    try {
      loadPolicies(root);
      const opened = [];
      for (const tier of LOWER_TIERS) {
        for (const [method, path, action] of routes) {
          const needed = asked(method, path);
          if (!needed || !needed.every((entry) => evaluate({ tier }, entry))) continue;
          if (tier === "player" && !playerMayCall(method, path)) continue;
          if (!before[tier].includes(action)) opened.push(`${tier}: ${method} ${path} (${action})`);
        }
      }
      assert.deepEqual(opened, []);
    } finally {
      console.warn = warn;
      console.log = log;
      rmSync(root, { recursive: true, force: true });
      loadPolicies(join(tmpdir(), "route-upgrade-no-such-dir"));
    }
  });
}

test("the second action takes no route from a shipped tier", () => {
  const lost = [];
  for (const tier of Object.keys(DEFAULT_POLICIES)) {
    for (const [method, path] of routes) {
      const earlier = actions.earlierActionForRoute?.(path, method);
      if (!earlier || !evaluate({ tier }, actions.actionForRoute(path, method), DEFAULT_POLICIES)) continue;
      if (tier === "player" && !playerMayCall(method, path)) continue;
      if (!evaluate({ tier }, earlier, DEFAULT_POLICIES)) lost.push(`${tier}: ${method} ${path} (${earlier})`);
    }
  }
  assert.deepEqual(lost, []);
});

const PASSWORD = randomUUID();

// A mock-mode console on a temporary folder, with an owner signed in.
async function withConsole(policies, run) {
  const root = mkdtempSync(join(tmpdir(), "route-upgrade-console-"));
  if (policies) {
    mkdirSync(join(root, "runtime", "generated"), { recursive: true });
    writeFileSync(join(root, "runtime", "generated", "iam-policies.json"), JSON.stringify(policies));
  }
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: resolve(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "test", DUNE_DOCKER_DIR: root,
      ADMIN_MOCK_MODE: "1", ADMIN_PASSWORD: PASSWORD, ADMIN_AUTH_DISABLED: "0",
      ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "127.0.0.1",
      ADMIN_BIND_HOST: "127.0.0.1", ADMIN_BIND_PORT: "0", ADMIN_SECURE_COOKIES: "0" }
  });
  // Wait for this child to bind its own ephemeral port. A PID-derived
  // port can already be in use, including by another test's HTTP client.
  let output = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  child.stderr.resume();
  const exited = once(child, "exit");
  try {
    let base;
    for (let i = 0; i < 200; i++) {
      base = output.match(/API listening on (http:\/\/127\.0\.0\.1:\d+)\s/)?.[1];
      if (base || child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(base, "the temporary console announced its listener");
    assert.ok((await fetch(`${base}/api/health`)).ok, "the console is healthy");
    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";", 1)[0];
    const { csrfToken } = await fetch(`${base}/api/auth/state`, { headers: { cookie } }).then((r) => r.json());
    const call = (method, path, headers = { cookie, "x-csrf-token": csrfToken }, body) => fetch(`${base}${path}`, {
      method,
      headers: { ...headers, ...(method === "GET" ? {} : { "content-type": "application/json" }) },
      ...(method === "GET" ? {} : { body: JSON.stringify(body || {}) })
    });
    await run({ call });
  } finally {
    child.kill("SIGTERM"); await exited; rmSync(root, { recursive: true, force: true });
  }
}

const REFUSED = "Your account does not have permission to access this resource.";

test("the console refuses a moved route to a stored policy that lacks the earlier action", { timeout: 60000 }, async () => {
  const policies = structuredClone(DEFAULT_POLICIES);
  policies.owner.statements.push({ Effect: "Deny", Action: ["maps:read", "players:read", "setup:write", "server:write-config"] });
  await withConsole(policies, async ({ call }) => {
    for (const [method, path] of [
      ["GET", "/api/map/bases"],
      ["GET", "/api/map/storage"],
      ["GET", "/api/map/services"],
      ["PUT", "/api/players/1/currency"],
      ["POST", "/api/setup/save-token"],
      ["POST", "/api/server/funcom-token"],
      ["GET", "/api/server/local-ips"],
      ["GET", "/api/server/private-network"],
      ["POST", "/api/server/private-network"],
      ["POST", "/api/server/ip-change-restart/check"]
    ]) {
      const response = await call(method, path);
      assert.equal(response.status, 403, `${method} ${path}`);
      assert.equal((await response.json()).error, REFUSED, `${method} ${path}`);
    }
    assert.notEqual((await call("GET", "/api/storage")).status, 403);
  });
});

test("an API key needs the map scope and the resource scope for a map layer, and a server write key cannot reach the network routes", { timeout: 60000 }, async () => {
  await withConsole(null, async ({ call }) => {
    const keyWith = async (name, scopes) => {
      const created = await call("POST", "/api/settings/api-keys", undefined, { name, scopes });
      assert.equal(created.status, 200, name);
      return { authorization: `Bearer ${(await created.json()).secret}` };
    };
    const playersOnly = await keyWith("players only", { players: "read" });
    const mapsOnly = await keyWith("maps only", { maps: "read" });
    const both = await keyWith("players and maps", { players: "read", maps: "read" });

    assert.notEqual((await call("GET", "/api/players", playersOnly)).status, 403);
    assert.equal((await call("GET", "/api/map/players", playersOnly)).status, 403);
    assert.equal((await call("GET", "/api/map/players", mapsOnly)).status, 403);
    assert.notEqual((await call("GET", "/api/map/players", both)).status, 403);

    // `server: write` reaches the config route, but choosing the advertised
    // address and the private network change who can reach the server.
    const serverWrite = await keyWith("server write", { server: "write" });
    assert.equal((await call("GET", "/api/server/local-ips", serverWrite)).status, 403);
    assert.equal((await call("GET", "/api/server/private-network", serverWrite)).status, 403);
    assert.equal((await call("POST", "/api/server/private-network", serverWrite, { action: "connect" })).status, 403);
    assert.equal((await call("POST", "/api/server/config", serverWrite, { mode: "local", localIp: "auto" })).status, 403);
    assert.notEqual((await call("POST", "/api/server/config", serverWrite, { title: "Keep IP" })).status, 403);
  });
});
