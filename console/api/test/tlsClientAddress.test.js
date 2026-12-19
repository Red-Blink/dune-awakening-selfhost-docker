import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tlsClientAddress } from "../src/services/tlsClientAddress.js";

test("the stock Console deployment transports its allowlist for explicit review", () => {
  const compose = readFileSync(new URL("../../../docker-compose.web.yml", import.meta.url), "utf8");
  assert.match(compose, /^\s+DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "\$\{ADMIN_ALLOWED_IPS:-\}"$/m);
  assert.doesNotMatch(compose, /^\s+ADMIN_ALLOWED_IPS:/m);
});

test("the encrypted API image and Compose default to a non-root user", () => {
  const dockerfile = readFileSync(new URL("../../../runtime/tls-front/Dockerfile", import.meta.url), "utf8");
  const compose = readFileSync(new URL("../../../docker-compose.tls-front.yml", import.meta.url), "utf8");
  assert.match(dockerfile, /^USER 1000:1000$/m);
  assert.match(compose, /user: "\$\{DUNE_HOST_UID:-1000\}:\$\{DUNE_HOST_GID:-1000\}"/);
});

test("only signed local TLS forwarding identities can affect the IP allowlist", () => {
  const root = mkdtempSync(join(tmpdir(), "tls-client-address-"));
  const key = randomBytes(32);
  const now = Date.parse("2026-10-02T12:00:00Z");
  const timestamp = String(now / 1000);
  mkdirSync(join(root, "runtime/generated/tls-front"), { recursive: true });
  writeFileSync(join(root, "runtime/generated/tls-front/proxy-key"), key, { mode: 0o600 });
  const req = { method: "GET", url: "/api/server/status?view=1",
    socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1" }, headers: {} };
  try {
    assert.equal(tlsClientAddress(req, root, now), "127.0.0.1");
    req.headers["x-forwarded-for"] = "203.0.113.9";
    assert.equal(tlsClientAddress(req, root, now), "127.0.0.1");
    req.headers["x-dune-tls-client"] = "203.0.113.9";
    req.headers["x-dune-tls-time"] = timestamp;
    req.headers["x-dune-tls-signature"] = createHmac("sha256", key)
      .update(`${timestamp}\n203.0.113.9\nGET\n${req.url}`).digest("hex");
    assert.equal(tlsClientAddress(req, root, now), "203.0.113.9");
    assert.equal(tlsClientAddress(req, root, now + 61000), null);
    assert.equal(tlsClientAddress({ ...req, url: "/api/other" }, root, now), null);
    assert.equal(tlsClientAddress({ ...req, method: "POST" }, root, now), null);
    assert.equal(tlsClientAddress({ ...req, socket: { remoteAddress: "203.0.113.8", localAddress: "127.0.0.1" } }, root, now), null);
    req.socket = { remoteAddress: "192.168.1.20", localAddress: "192.168.1.20" };
    assert.equal(tlsClientAddress(req, root, now), "203.0.113.9");
    req.headers["x-dune-tls-client"] = "203.0.113.8";
    assert.equal(tlsClientAddress(req, root, now), null);
    assert.equal(tlsClientAddress(req, join(root, "missing"), now), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a relayed managed HTTPS request has no client address", () => {
  const relayed = (headers, socket = { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1" }) =>
    tlsClientAddress({ method: "GET", url: "/api/health", socket, headers }, join(tmpdir(), "missing"));
  assert.equal(relayed({ "x-dune-console-proxy": "1" }), "");
  assert.equal(relayed({ "x-dune-console-proxy": "1" }, { remoteAddress: "::ffff:192.168.1.20", localAddress: "192.168.1.20" }), "");
  // The marker means nothing from another host, or behind a reverse proxy.
  assert.equal(relayed({ "x-dune-console-proxy": "1" }, { remoteAddress: "203.0.113.8", localAddress: "192.168.1.20" }), "203.0.113.8");
  assert.equal(relayed({ "x-dune-console-proxy": "1", "x-forwarded-for": "203.0.113.8" }), "127.0.0.1");
  // It cannot carry a signed address of its own.
  assert.equal(relayed({ "x-dune-console-proxy": "1", "x-dune-tls-client": "203.0.113.9" }), null);
});

test("Console port changes and deployment paths reconcile the optional TLS front", () => {
  const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const restart = server.slice(server.indexOf("function scheduleConsoleRestart"), server.indexOf("function scheduleConsoleRestart") + 4000);
  assert.match(restart, /tls-front\.sh reconcile/);
  for (const script of ["console.sh", "self-update.sh"]) {
    assert.match(readFileSync(new URL(`../../../runtime/scripts/${script}`, import.meta.url), "utf8"), /tls-front\.sh reconcile/);
  }
});
