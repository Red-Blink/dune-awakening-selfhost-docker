// Every place the API writes a response body must say how a caller below the
// Owner is kept from reading host details in it (#1799). The body writes are
// found in the source (res.end(body), res.write, pipe and pipeline into the
// response); each one needs a `// host-view: <kind>` comment on the same line or
// in the six lines above it:
//
//   scrubbed   the body goes through a hostDataView.js function in the 40 lines before it
//   choke      json() itself, which applies bodyForHostView to every JSON body
//   fixed      constant text, nothing from the host
//   static     files shipped with the console or an installed addon
//   public     data every caller may read (image bytes, game object positions)
//   binary     a backup archive, behind an exact grant the Owner gives
//   verbatim   a backup file that must restore exactly as exported, behind the same kind of grant
//   proxy      forwards a response the console already wrote
//
// A new route that writes outside json() fails here until its author picks one.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const KINDS = new Set(["scrubbed", "choke", "fixed", "static", "public", "binary", "verbatim", "proxy"]);
const WRITE = /\b(?:res|response)\.end\([^)]|\b(?:res|response)\.write\(|\.pipe\((?:res|response)\b|pipeline\([^)]*\b(?:res|response)\b/;
const SCRUBBERS = /bodyForHostView|textForViewer|jsonTextForViewer|sseFrameForViewer|scrubHostText/;
const MARKER = /host-view:\s*([a-z]+)/;

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".js") ? [path] : [];
  });
}

function writes() {
  const found = [];
  for (const file of sourceFiles(SRC)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (line.trim().startsWith("//") || !WRITE.test(line)) return;
      let kind = "";
      for (let at = index; at >= Math.max(0, index - 6) && !kind; at -= 1) kind = lines[at].match(MARKER)?.[1] || "";
      found.push({ where: `${relative(SRC, file).replaceAll("\\", "/")}:${index + 1}`, line: line.trim(), kind, lines, index });
    });
  }
  return found;
}

test("every response body write is marked with how host details are kept from non-Owner callers", () => {
  const all = writes();
  assert.ok(all.length > 20, "the scan found almost no writes: the pattern broke");
  const unmarked = all.filter((entry) => !KINDS.has(entry.kind)).map((entry) => `${entry.where}  ${entry.line.slice(0, 80)}`);
  assert.deepEqual(unmarked, [], "add a `// host-view: <kind>` comment (see the top of this file) or send the body through hostDataView.js");
});

test("a write marked scrubbed has a hostDataView function in the code before it", () => {
  const bad = writes().filter((entry) => entry.kind === "scrubbed")
    .filter((entry) => !SCRUBBERS.test(entry.lines.slice(Math.max(0, entry.index - 40), entry.index + 4).join("\n")))
    .map((entry) => entry.where);
  assert.deepEqual(bad, []);
});

test("json() scrubs every body for a non-Owner before it is written", () => {
  const auth = readFileSync(join(SRC, "auth.js"), "utf8");
  assert.match(auth, /bodyForHostView\(session, bodyForViewer\(session, status, body\)\)/);
});

test("the places that stream or download text name the viewer's session", () => {
  const server = readFileSync(join(SRC, "server.js"), "utf8");
  for (const needle of [
    "textForViewer(req.authSession, result.stdout || result.stderr",
    "textForViewer(req.authSession, line)",
    "sseFrameForViewer(req.authSession, data)",
    "bodyForHostView(res.req?.authSession, data)"
  ]) assert.ok(server.includes(needle), `server.js lost: ${needle}`);
});
