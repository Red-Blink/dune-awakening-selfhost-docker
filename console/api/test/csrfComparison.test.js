import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

// The CSRF header must be compared with csrfTokenMatches (constant time), never
// with a strict equality operator. This scans every source file under
// console/api/src for the header name followed by === or !== on the same
// statement, ignoring comments.

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "node_modules") out.push(...sourceFiles(full));
    } else if (/\.(js|mjs|cjs)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

const HEADER_THEN_STRICT = /x-csrf-token[^;\n]{0,160}?[!=]==/i;
const STRICT_THEN_HEADER = /[!=]==[^;\n]{0,160}?x-csrf-token/i;

test("no source file compares the CSRF header with a strict equality operator", () => {
  const offenders = [];
  for (const file of sourceFiles(srcRoot)) {
    const lines = stripComments(readFileSync(file, "utf8")).split("\n");
    lines.forEach((line, index) => {
      if (HEADER_THEN_STRICT.test(line) || STRICT_THEN_HEADER.test(line)) {
        offenders.push(`${relative(srcRoot, file)}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, [], "compare the CSRF header with csrfTokenMatches, not === or !==");
});

test("the CSRF scan pattern catches the comparisons it is meant to catch", () => {
  for (const bad of [
    'if (req.headers["x-csrf-token"] !== session.csrfToken) return;',
    'const ok = req.headers["x-csrf-token"] === token;',
    "if (token !== req.headers['x-csrf-token']) deny();",
  ]) {
    assert.ok(HEADER_THEN_STRICT.test(bad) || STRICT_THEN_HEADER.test(bad), bad);
  }
  assert.equal(HEADER_THEN_STRICT.test(stripComments("// x-csrf-token !== foo")), false);
  assert.equal(HEADER_THEN_STRICT.test('csrfTokenMatches(req.headers["x-csrf-token"], t)'), false);
});
