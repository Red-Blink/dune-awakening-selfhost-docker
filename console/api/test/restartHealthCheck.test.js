import test from "node:test";
import assert from "node:assert/strict";
import { isRestartScriptHealthCheck } from "../src/restartHealthCheck.js";

// #1790: the restart script's /api/health?build= check has a rate-limit bucket of its own. Only a strict loopback
// peer may use it; a LAN host or a Docker NAT peer that sends the same header would otherwise be able to use up
// the script's allowance (two requests a second is enough) and make the post-rebuild check fail.
const req = (remoteAddress, headers = { "x-dune-restart-check": "1" }) => ({ headers, socket: { remoteAddress } });

test("a loopback peer with the marker header and no forwarding header is the restart script", () => {
  for (const peer of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.equal(isRestartScriptHealthCheck(req(peer)), true, peer);
});

test("a private-range or other non-loopback peer is never the restart script, whatever it sends", () => {
  for (const peer of ["10.0.0.5", "192.168.1.20", "172.17.0.2", "172.31.255.1", "::ffff:10.0.0.5", "::ffff:192.168.1.20", "fd00::1", "127.0.0.2", "198.51.100.7", "", undefined]) {
    assert.equal(isRestartScriptHealthCheck(req(peer)), false, String(peer));
  }
});

test("the marker header must be exactly 1", () => {
  for (const value of [undefined, "0", "true", "1 ", "11"]) {
    const headers = value === undefined ? {} : { "x-dune-restart-check": value };
    assert.equal(isRestartScriptHealthCheck(req("127.0.0.1", headers)), false, String(value));
  }
});

test("any header a proxy adds takes the request out of the script's bucket", () => {
  for (const name of ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port", "x-original-forwarded-for", "x-real-ip", "x-client-ip", "forwarded", "via", "cf-connecting-ip", "true-client-ip"]) {
    assert.equal(isRestartScriptHealthCheck(req("127.0.0.1", { "x-dune-restart-check": "1", [name]: "198.51.100.7" })), false, name);
  }
});
