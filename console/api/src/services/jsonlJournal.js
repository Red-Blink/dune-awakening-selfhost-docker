// Shared reader for the append-only JSONL journals the runtime scripts write
// (restart-history.jsonl, map-instance-history.jsonl). The scripts append from
// outside this process, so following the file is the one mechanism that sees
// every entry.
import { existsSync, readFileSync, statSync } from "node:fs";

// strict (the default) lets a failed read throw. With strict: false an
// unreadable file reads as empty, for pages that must not turn a root-owned
// history file into a 500.
export function readJournalRows(file, normalize, { strict = true } = {}) {
  if (!existsSync(file)) return [];
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (strict) throw error;
    return [];
  }
  return text.split(/\r?\n/).filter(Boolean).flatMap((line) => {
    try { return [normalize(JSON.parse(line))]; } catch { return []; }
  });
}

// Incremental reader for consumers that follow a journal (webhooks). The cursor
// holds the last row's key ("<id>|<ISO time>") plus the file's size and mtime:
// an unchanged file is not re-read, and the scripts' in-place trim (the newest
// 500 rows are rewritten) is handled by locating the last key rather than a byte
// offset. A first call returns no rows, so a new consumer never replays history.
export function readJournalRowsSince(file, cursor = {}, { normalize, keyOf, timeOf, maxRows = 20 }) {
  let size = 0;
  let mtimeMs = 0;
  try { ({ size, mtimeMs } = statSync(file)); } catch {}
  if (typeof cursor.lastKey === "string" && cursor.size === size && cursor.mtimeMs === mtimeMs) return { rows: [], cursor };
  // strict: an unreadable file must not move the cursor, or every retained
  // entry would be announced again once the file can be read.
  const all = readJournalRows(file, normalize, { strict: true });
  const next = { lastKey: all.length ? keyOf(all[all.length - 1]) : "", size, mtimeMs };
  if (typeof cursor.lastKey !== "string") return { rows: [], cursor: next };
  let rows = all;
  if (cursor.lastKey) {
    const index = all.findLastIndex((row) => keyOf(row) === cursor.lastKey);
    // A long outage may outlast journal retention. Recover the newest
    // retained rows; avoid replaying older entries from a restored journal.
    const cutoff = Date.parse(cursor.lastKey.slice(cursor.lastKey.lastIndexOf("|") + 1));
    rows = index >= 0 ? all.slice(index + 1) : all.filter((row) => Date.parse(timeOf(row)) >= cutoff);
  }
  return { rows: rows.slice(-maxRows), cursor: next };
}
