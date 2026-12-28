import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { secureTokenOrigin } from "../src/tailscaleDevice.js";
import { createPrivateNetwork, gamePorts, loginAddress, privateNetworkAllowed } from "../src/privateNetwork.js";

const config = { ports: { clientBase: 8800, worldPortOffset: 63, rmqGame: 31982, rmqGameHttp: 31983 }, port: 8088 };
const ip = "100.88.77.66";
const login = "https://login.tailscale.com/a/example";
const id = "1".repeat(64);

test("requires an authenticated human owner even when a key has server:write-config", () => {
  const owner = { tier: "owner" };
  assert(privateNetworkAllowed(config, owner));
  assert(!privateNetworkAllowed(config, owner, { key: {} }));
  for (const settings of [{ authDisabled: true }, { mockMode: true }]) assert(!privateNetworkAllowed(settings, owner));
  for (const tier of ["admin", "viewer", undefined]) assert(!privateNetworkAllowed(config, { tier }));
});

test("accepts only Tailscale device sign-in URLs and rejects redirects and embedded data", () => {
  assert.equal(loginAddress(login), login);
  for (const value of [null, login + "?url=test", "https://login.tailscale.com.evil.invalid/a/example",
    "https://example.invalid/" + login, "https://example.invalid/?next=" + login,
    "http://login.tailscale.com/a/example", "javascript:alert(1)", login + "/../example"]) assert.equal(loginAddress(value), null);
});

test("rules follow configured gameplay ports and reject management ports", () => {
  assert.deepEqual(gamePorts(config), { tcp: [31982,31983], udp: [8800,8863] });
  for (const v of [22,8088,8797,31983,"123", -1]) assert.throws(() => gamePorts({ ...config, ports: { ...config.ports, rmqGame: v } }));
});

function setup(send = async () => { throw new Error("Unexpected request"); }, repoRoot) {
  const state = { selected: "auto", assigned: false, image: "", status: "NeedsLogin", calls: [] };
  const run = async args => {
    state.calls.push(args);
    if (args[0] === "ps" && args[1] === "-q") return "abc";
    if (args[0] === "ps") return state.image ? id + " running v1" : "";
    if (args[0] === "inspect") return args.at(-1) === "abc" ? state.gameIp || ip : state.image + " 31982-31983-8800-8863";
    if (args[0] === "run") { state.image = args.find(arg => arg.includes("@sha256:")); return id; }
    if (args.includes("status")) return JSON.stringify({ BackendState: state.status, AuthURL: login,
      TailscaleIPs: state.assigned ? [ip] : [], Self: { ID: state.node, Online: true, DNSName: "private.example" } });
    if (args[0] === "stop" && state.stopFailure) throw new Error("sensitive details");
    if (args[0] === "rm") { state.image = ""; state.assigned = false; }
    return "";
  };
  const inventory = async () => ({ selected: state.selected, addresses: state.assigned ? [{ address: ip, interface: "dunets0" }] : [] });
  state.request = createPrivateNetwork({ ...config, repoRoot }, inventory, run, async () => {}, send);
  return state;
}

const node = "nExampleCNTRL";
const testKey = type => ["tskey", type, "example".repeat(4)].join("-");
const dummy = testKey("api");
async function managed(overrides = {}, root) {
  const methods = [];
  const env = setup(async (url, init) => {
    methods.push(init.method);
    assert.equal(url, "https://api.tailscale.com/api/v2/device/" + node);
    assert.equal(init.redirect, "error");
    assert(init.signal instanceof AbortSignal);
    assert.equal(init.headers.Authorization, "Basic " + Buffer.from(dummy + ":").toString("base64"));
    assert(!env.calls.some(a => ["stop", "rm"].includes(a[0])));
    if (overrides[init.method]) return overrides[init.method](env);
    return init.method === "GET" ? Response.json({ nodeId: node, addresses: [ip] }) : new Response(null, { status: 204 });
  }, root);
  await env.request("install");
  Object.assign(env, { node, status: "Running", assigned: true, gameIp: "192.168.0.5", methods });
  const info = await env.request();
  env.options = { apiToken: dummy, removalProof: info.value.removalProof };
  assert(!JSON.stringify(info).includes(node));
  return env;
}

test("only explicit account removal verifies and deletes the exact managed device before local removal", async () => {
  for (const status of ["Running", "Stopped"]) {
    const env = await managed();
    env.status = status;
    const result = await env.request("remove-device", env.options);
    assert.equal(result.value.state, "absent");
    assert.deepEqual(env.methods, ["GET", "DELETE"]);
    assert(env.calls.some(a => a.join(" ") === "rm -v " + id));
    assert(!JSON.stringify([result, env.calls]).includes(dummy));
  }
  const local = await managed();
  for (const action of ["disconnect", "remove"]) assert.equal((await local.request(action)).status, 200);
  assert.deepEqual(local.methods, []);
});

test("missing token, stale confirmation, active selection and invalid local identity cannot delete anything", async () => {
  for (const update of [{ node: undefined }, { node: "n../other" }, { node: "nAnother" }, { status: "NeedsLogin" },
    { assigned: false }, { selected: ip }, { gameIp: ip }, { options: {} }]) {
    const env = Object.assign(await managed(), update);
    assert.equal((await env.request("remove-device", env.options)).status, 409);
    assert.deepEqual(env.methods, []);
    assert(!env.calls.some(a => ["stop", "rm"].includes(a[0])));
  }
  const env = await managed();
  for (const apiToken of [null, "", testKey("auth"), dummy + "\r\nX: bad"]) {
    const result = await env.request("remove-device", { ...env.options, apiToken });
    assert.equal(result.status, 409);
    assert.match(result.error, /API access token/);
  }
  assert.deepEqual(env.methods, []);
  assert(!env.calls.some(a => ["stop", "rm"].includes(a[0])));
});

test("remote mismatch, changed selection, failed requests and timeouts preserve local state and redact errors", async () => {
  const cases = [
    ...[401,403,404,429,500,302].map(status => ({ GET: () => new Response(dummy, { status }) })),
    ...[{ nodeId: "nOther" }, { addresses: ["100.64.0.2"] }, { isExternal: true }].map(data =>
      ({ GET: () => Response.json({ nodeId: node, addresses: [ip], ...data }) })),
    { GET: env => { env.selected = ip; return Response.json({ nodeId: node, addresses: [ip] }); } },
    { GET: env => { env.node = "nChanged"; return Response.json({ nodeId: node, addresses: [ip] }); } },
    { GET: () => { throw new Error(dummy); } },
    { DELETE: () => { throw new Error(dummy); } },
    { DELETE: () => new Response(dummy, { status: 403 }) }
  ];
  for (const handlers of cases) {
    const env = await managed(handlers);
    const result = await env.request("remove-device", env.options);
    assert.equal(result.status, 409);
    assert.deepEqual(env.methods, handlers.DELETE ? ["GET", "DELETE"] : ["GET"]);
    assert(!env.calls.some(a => ["stop", "rm"].includes(a[0])));
    assert(!JSON.stringify(result).includes(dummy));
  }
});

test("partial success clearly distinguishes failure of local cleanup", async () => {
  const env = await managed();
  env.stopFailure = true;
  const result = await env.request("remove-device", env.options);
  assert.match(result.error, /removed from Tailscale.*retry local/);
});

test("server token is optional, private and never exposed in status or command arguments", async t => {
  const root = mkdtempSync(join(tmpdir(), "private-network-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "runtime", "private-network");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "tailscale-api-token");
  const env = await managed({}, root);
  const options = { removalProof: env.options.removalProof, useServerToken: true };
  writeFileSync(file + "-other", dummy, { mode: 0o600 });
  symlinkSync(file + "-other", file);
  assert.equal((await env.request("remove-device", options)).status, 409);
  rmSync(file);
  writeFileSync(file, dummy);
  chmodSync(file, 0o644);
  assert.equal((await env.request()).value.serverToken, false);
  assert.equal((await env.request("remove-device", options)).status, 409);
  assert.deepEqual(env.methods, []);
  chmodSync(file, 0o600);
  const info = await env.request();
  assert.equal(info.value.serverToken, true);
  assert.equal((await env.request("remove-device", options)).status, 200);
  assert(!JSON.stringify([info, env.calls]).includes(dummy));
});

test("local removal returns the verified previous address only once and makes no Tailscale requests", async () => {
  const env = await managed();
  const result = await env.request("remove", { removedIp: "100.64.0.42", useServerToken: true });
  assert.equal(result.value.state, "absent");
  assert.equal(result.value.ip, null);
  assert.equal(result.value.removedIp, ip);
  assert.equal((await env.request()).value.removedIp, undefined);
  assert.deepEqual(env.methods, []);
  const noAddress = setup();
  await noAddress.request("install");
  assert.equal((await noAddress.request("remove")).value.removedIp, null);
});

test("neither local nor account removal interrupts a map that is still bound to the tunnel", async () => {
  const env = await managed();
  env.gameIp = ip;
  for (const action of ["remove", "disconnect", "remove-device"]) {
    assert.equal((await env.request(action, env.options)).status, 409);
  }
  assert.deepEqual(env.methods, []);
  assert(!env.calls.some(a => ["stop", "rm"].includes(a[0])));
});

test("automatic account removal requires an HTTPS origin", () => {
  for (const url of ["https://console.example", "https://192.168.1.1:8443"]) assert(secureTokenOrigin(url));
  for (const url of ["http://localhost:8088", "http://127.0.0.1", "http://[::1]", "http://192.168.1.1", "https://user@console.example", "null", undefined]) assert(!secureTokenOrigin(url));
});

test("installation is pinned and exposes sign-in only after an explicit request", async () => {
  const env = setup();
  assert.equal((await env.request("install")).value.state,"login");
  const args = env.calls.find(a => a[0] === "run");
  assert(!args.includes("--privileged"));
  assert(!args.some(arg => arg.includes("docker.sock")));
  assert(args.includes("unless-stopped") && args.includes("8800:8863"));
  assert.match(env.image, /@sha256:[a-f0-9]{64}$/);
  assert.equal((await env.request("install")).status,409);
  assert.equal((await env.request("connect")).value.loginUrl, login);
  // A normal status request must return only public fields, even immediately after sign-in starts.
  assert.deepEqual(await env.request(), {
    status: 200,
    value: {
      state: "login", ip: null, selected: "auto", managed: true, busy: false,
      ports: gamePorts(config), outdated: false
    }
  });
  env.status = "Running";
  assert.equal((await env.request()).value.state,"waiting");
  env.assigned = true;
  const result = await env.request();
  assert.equal(result.value.binding, "matched");
  assert.equal(result.value.state, "connected");
  assert(!JSON.stringify(result).includes("private.example"));
  env.selected = ip;
  for (const action of ["remove","disconnect"]) assert.equal((await env.request(action)).status,409);
  env.assigned = false;
  assert.equal((await env.request("remove")).status,409);
  env.selected = "auto";
  assert.equal((await env.request("remove")).value.state,"absent");
});

test("rejects unrecognized actions, foreign containers and duplicate writes", async () => {
  const env = setup();
  assert.equal((await env.request("run")).status,400);
  const installing = env.request("install");
  assert.equal((await env.request("remove")).status,409);
  await installing;
  env.image = "other";
  assert.equal((await env.request("remove")).status,409);
  assert(!env.calls.some(args => args[0] === "rm"));
});

test("preserves external installations and never returns raw errors", async () => {
  const service = createPrivateNetwork(config, async () => ({ selected: "auto", addresses: [{ address: ip, interface: "tailscale0" }] }), async () => "");
  assert.equal((await service()).value.state, "external");
  assert.equal((await service("remove")).status, 409);
  assert.equal((await service("install")).status, 409);
  const bad = createPrivateNetwork(config, async () => ({}), async () => { throw new Error(login); });
  assert.deepEqual(await bad(), {
    status: 503,
    error: "Could not reach the private network service. Check Docker and try again."
  });
});
