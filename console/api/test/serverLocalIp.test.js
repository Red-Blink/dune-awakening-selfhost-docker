import assert from "node:assert/strict";
import test from "node:test";
import { buildDuneArgs } from "../src/runner.js";

test("only an explicit local selection extends the existing server config command", () => {
  const args = payload => buildDuneArgs("serverConfig", payload);
  assert.deepEqual(args({ title: "Keep IP" }), ["config", "server-settings", "--title", "Keep IP", "--yes"]);
  assert.deepEqual(args({ mode: "public" }), ["config", "server-settings", "--mode", "public", "--yes"]);
  for (const localIp of ["auto", "100.100.8.50", "192.168.1.81"]) {
    assert.deepEqual(args({ mode: "local", localIp }), ["config", "server-settings", "--mode", "local", "--local-ip", localIp, "--yes"]);
    assert.throws(() => args({ mode: "public", localIp }));
    assert.throws(() => args({ localIp }));
  }
  for (const localIp of ["", "invalid", "255.0.0.300", "::1", "--no-restart", "192.168.1.2\n", null, ["auto"]]) {
    assert.throws(() => args({ mode: "local", localIp }));
  }
});
