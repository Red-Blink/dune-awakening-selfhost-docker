import test from "node:test";
import assert from "node:assert/strict";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BACKEND_ERROR, GENERIC_ERROR_MESSAGE, PUBLIC_ERROR, bodyForViewer, errorTextForViewer, isBackendError,
  markBackendError, markPublicError, publicMark
} from "../src/errorDisclosure.js";
import { submitTranslationCorrection } from "../src/services/translationSuggestions.js";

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

test("a marked error is a backend error after a rethrow that keeps only its message", () => {
  assert.equal(isBackendError(new Error(raw)), false);
  assert.equal(isBackendError(markBackendError(new Error(raw))), true);
});

test("each list entry built from a backend error is generic below admin", () => {
  const failures = [markBackendError(new Error(raw)), new Error("Select a verified entry.")];
  const entries = (session) => failures.map((error) => ({ ok: false, error: errorTextForViewer(session, error, undefined, quiet) }));
  for (const tier of ["moderator", "player"]) {
    assert.deepEqual(entries({ tier }).map((entry) => entry.error), [GENERIC_ERROR_MESSAGE, "Select a verified entry."]);
  }
  for (const session of [{ tier: "owner" }, { tier: "admin" }, undefined]) {
    assert.deepEqual(entries(session).map((entry) => entry.error), [raw, "Select a verified entry."]);
  }
});

test("only sentences written by the console are marked for any reader", () => {
  const unsupported = Object.assign(new Error("Not supported by this database."), { unsupported: true });
  for (const error of [unsupported, markPublicError(new Error("The service is restarting."))]) {
    const body = { error: error.message, ...publicMark(error) };
    assert.equal(bodyForViewer({ tier: "moderator" }, 501, body, quiet), body);
  }
  for (const error of [new Error("unlisted failure"), markBackendError(new Error(raw))]) {
    assert.deepEqual(publicMark(error), {});
  }
});

test("a translation suggestion failure keeps its message at 502", async () => {
  const dir = mkdtempSync(join(tmpdir(), "suggestion-"));
  try {
    const catalog = { sourceStrings: ["Save changes"], languages: [{ code: "DE" }] };
    const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
    const input = { lang: "DE", source: "Save changes", current: "Save changes", translation: "Speichern" };
    const error = await submitTranslationCorrection(input, { secretsDir: dir }, catalog, { fetchImpl }).catch((cause) => cause);
    assert.match(error.message, /Too many suggestions/);
    const body = { error: error.message, ...publicMark(error) };
    assert.equal(bodyForViewer({ tier: "player" }, 502, body, quiet).error, error.message);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
