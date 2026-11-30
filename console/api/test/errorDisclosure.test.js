import test from "node:test";
import assert from "node:assert/strict";

import { BACKEND_ERROR, GENERIC_ERROR_MESSAGE, PUBLIC_ERROR, bodyForViewer, isBackendError } from "../src/errorDisclosure.js";

const quiet = () => {};
const raw = "relation \"dune.example\" does not exist";

test("a 5xx body is generic below admin, and the real text is logged", () => {
  for (const tier of ["moderator", "player"]) {
    const logged = [];
    const shown = bodyForViewer({ tier }, 500, { supported: false, error: raw, reason: raw }, (line) => logged.push(line));
    assert.deepEqual(shown, { supported: false, error: GENERIC_ERROR_MESSAGE, reason: GENERIC_ERROR_MESSAGE });
    assert.match(logged.join("\n"), /dune\.example/);
  }
});

test("owner, admin and unauthenticated responses are unchanged", () => {
  const body = { error: raw };
  for (const session of [{ tier: "owner" }, { tier: "admin" }, undefined]) {
    assert.equal(bodyForViewer(session, 500, body, quiet), body);
  }
});

test("a 4xx message is kept unless it came from a backend or command error", () => {
  const authored = { error: "pageSize must be between 1 and 200" };
  assert.equal(bodyForViewer({ tier: "moderator" }, 400, authored, quiet), authored);
  const backend = { error: raw, [BACKEND_ERROR]: true };
  assert.equal(bodyForViewer({ tier: "moderator" }, 400, { supported: false, ...backend }, quiet).error, GENERIC_ERROR_MESSAGE);
});

test("a message written for any reader is kept at 5xx", () => {
  const body = { error: "The database is starting.", [PUBLIC_ERROR]: true };
  assert.equal(bodyForViewer({ tier: "player" }, 503, body, quiet), body);
});

test("the error text of a failed command inside a successful response is withheld", () => {
  const body = { checks: { maps: { exitCode: 1, stdout: "", stderr: "/srv/dune/runtime/scripts/dune: line 3" }, ok: { exitCode: 0, stdout: "fine", stderr: "note" } } };
  const shown = bodyForViewer({ tier: "moderator" }, 200, body, quiet);
  assert.equal(shown.checks.maps.stderr, GENERIC_ERROR_MESSAGE);
  assert.deepEqual(shown.checks.ok, body.checks.ok);
  assert.equal(body.checks.maps.stderr.startsWith("/srv/"), true, "the original object is not altered");
});

test("database, system and command errors are recognised; validation errors are not", () => {
  assert.equal(isBackendError(Object.assign(new Error(raw), { severity: "ERROR", code: "42P01" })), true);
  assert.equal(isBackendError(Object.assign(new Error("open failed"), { errno: -2, syscall: "open" })), true);
  assert.equal(isBackendError(Object.assign(new Error("Command failed"), { stderr: "x" })), true);
  assert.equal(isBackendError(new Error("pageSize must be between 1 and 200")), false);
});
