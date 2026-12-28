import test from "node:test";
import assert from "node:assert/strict";
import { knownServices, parseServiceNames } from "../src/services/serviceDiscovery.js";

const PS = `NAMES                        STATUS          PORTS
dune-director                Up 2 hours      127.0.0.1:11717->11717/tcp
dune-server-survival-1       Up 2 hours
dune-voice-relay             Up 5 minutes (healthy)
redblink-dune-docker-console Up 3 hours
dune-unrelated-thing         Up 1 hour
`;

test("dune ps output maps to log service names, the voice relay included", () => {
  assert.deepEqual(parseServiceNames(PS), ["director", "survival-1", "voice-relay", "console"]);
});

test("the voice relay is only listed while its container exists", () => {
  assert.equal(knownServices().includes("voice-relay"), false);
  assert.equal(parseServiceNames("NAMES\ndune-director Up\n").includes("voice-relay"), false);
});
