import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const MAX_NOTES = 12;

/** The patch notes shipped with the installed Console files, as plain text lines. */
export function parseReleaseNotes(markdown) {
  const text = String(markdown || "");
  const version = text.match(/^#\s+.*?(v?\d+(?:\.\d+)+\S*)/m)?.[1] || "";
  const notes = [];
  let thanks = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^#{2,}\s/.test(line)) thanks = /contribution/i.test(line);
    const item = line.match(/^[-*]\s+(.+)$/);
    if (item && !thanks && notes.length < MAX_NOTES) notes.push(item[1].replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "").trim());
  }
  return { version, notes };
}

export function readReleaseNotes(repoRoot) {
  try { return parseReleaseNotes(readFileSync(resolve(repoRoot, "RELEASE_NOTES.md"), "utf8")); }
  catch { return { version: "", notes: [] }; }
}
