// The old give, fill, add and delete routes: a deprecation notice and a call counter.
//
// POST /api/give replaces nine give, fill and add routes and, with its delete mode, seven delete routes. They keep working
// exactly as they do. Each answers with the RFC 9745 Deprecation header and a Link to the successor, is logged once per run, and
// each call is counted, so an operator can see when nothing calls them any more. The count has to outlive a restart, so it is a
// small JSON file written in batches.
//
// The count holds numbers and two timestamps per route. It never holds a request body, an item, a player, a base, a user or
// an address. A count that cannot be read or written is a warning, never an error for the call being counted.

import { readFileSync, renameSync, statSync } from "node:fs";
import { writeJsonAtomic } from "./jsonStore.js";

// The sixteen routes, as a method and a path pattern. The key is what the count and the status route show. `mode` is the mode of
// POST /api/give that replaces the route.
export const OLD_GIVE_ROUTES = [
  { key: "POST /api/bases/:baseId/containers/:containerId/give-item", method: "POST", mode: "give", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/give-item$/ },
  { key: "POST /api/bases/:baseId/containers/:containerId/give-items", method: "POST", mode: "give", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/give-items$/ },
  { key: "POST /api/bases/:baseId/containers/:containerId/fill-item", method: "POST", mode: "fill", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/fill-item$/ },
  { key: "POST /api/bases/:baseId/containers/:containerId/items", method: "POST", mode: "add", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/items$/ },
  { key: "POST /api/storage/:storageId/give-item", method: "POST", mode: "give", pattern: /^\/api\/storage\/[^/]+\/give-item$/ },
  { key: "POST /api/storage/:storageId/fill-item", method: "POST", mode: "fill", pattern: /^\/api\/storage\/[^/]+\/fill-item$/ },
  { key: "POST /api/players/:playerId/give-item", method: "POST", mode: "give", pattern: /^\/api\/players\/[^/]+\/give-item$/ },
  { key: "POST /api/players/:playerId/give-item-id", method: "POST", mode: "give", pattern: /^\/api\/players\/[^/]+\/give-item-id$/ },
  { key: "POST /api/players/:playerId/give-items", method: "POST", mode: "give", pattern: /^\/api\/players\/[^/]+\/give-items$/ },
  { key: "DELETE /api/bases/:baseId/containers/:containerId/items/:itemId", method: "DELETE", mode: "delete", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/items\/[^/]+$/ },
  { key: "DELETE /api/bases/:baseId/containers/:containerId/items", method: "DELETE", mode: "delete", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/items$/ },
  { key: "DELETE /api/bases/:baseId/containers/:containerId/all-items", method: "DELETE", mode: "delete", pattern: /^\/api\/bases\/[^/]+\/containers\/[^/]+\/all-items$/ },
  { key: "DELETE /api/vehicles/:vehicleId/storage/items/:itemId", method: "DELETE", mode: "delete", pattern: /^\/api\/vehicles\/[^/]+\/storage\/items\/[^/]+$/ },
  { key: "DELETE /api/vehicles/:vehicleId/storage/items", method: "DELETE", mode: "delete", pattern: /^\/api\/vehicles\/[^/]+\/storage\/items$/ },
  { key: "DELETE /api/vehicles/:vehicleId/storage/all-items", method: "DELETE", mode: "delete", pattern: /^\/api\/vehicles\/[^/]+\/storage\/all-items$/ },
  { key: "DELETE /api/players/:playerId/inventory/:itemId", method: "DELETE", mode: "delete", pattern: /^\/api\/players\/[^/]+\/inventory\/[^/]+$/ }
];

export function oldGiveRouteKey(method, path) {
  const found = OLD_GIVE_ROUTES.find((route) => route.method === method && route.pattern.test(path));
  return found ? found.key : null;
}

// The day the routes were deprecated. RFC 9745 wants a date, not "true". Sunset is a different promise (the day the route stops
// working) and is left out until someone sets one.
// The day the old routes are deprecated, in UTC at midnight: the first date the release carrying this change is published (or
// later). The Deprecation header is derived from it. A test refuses the epoch placeholder this constant used to be.
export const GIVE_ROUTE_DEPRECATION_DATE = "2026-12-21T00:00:00Z";

// The notice for an old route: a header value for each of Deprecation and Link, nothing in the body of the answer.
export function deprecationHeaders() {
  return {
    Deprecation: `@${Math.floor(Date.parse(GIVE_ROUTE_DEPRECATION_DATE) / 1000)}`,
    Link: '</api/give>; rel="successor-version"'
  };
}

const emptyEntry = () => ({ calls: 0, firstCallAt: null, lastCallAt: null });

function cleanEntry(raw) {
  const calls = Number(raw?.calls);
  if (!Number.isSafeInteger(calls) || calls < 0) return emptyEntry();
  const stamp = (value) => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null);
  return { calls, firstCallAt: stamp(raw.firstCallAt), lastCallAt: stamp(raw.lastCallAt) };
}

// The writes are synchronous (a few hundred bytes every flushMs while calls come in, and once more when the Console stops), so
// the Console needs no asynchronous writer and a stop cannot leave a write half done.
// A count file is a few kilobytes; one over this size is not one this module wrote.
const MAX_COUNT_FILE_BYTES = 1024 * 1024;

// What the status route and the log say about a failed write or read: the kind of error (its code, such as EACCES or ENOSPC), never
// the message, which names the folder the Console runs from.
const errorKind = (error, fallback) => (typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(error.code) ? error.code : fallback);

// One log line per old route per run, so the log shows which old routes are still in use without a line for every call. The line
// names the route and its successor; it never carries a body, item, player or address. A logger that throws never fails a call.
export function createOldRouteWarner(warn = (line) => console.warn(line)) {
  const warned = new Set();
  return (key) => {
    if (warned.has(key)) return;
    warned.add(key);
    try { warn(`Deprecated route called: ${key} (use POST /api/give instead).`); } catch { /* logging never fails a call */ }
  };
}

const mergeEntry = (held, loaded) => ({
  calls: held.calls + loaded.calls,
  firstCallAt: [held.firstCallAt, loaded.firstCallAt].filter(Boolean).sort()[0] ?? null,
  lastCallAt: [held.lastCallAt, loaded.lastCallAt].filter(Boolean).sort().at(-1) ?? null
});

export function createGiveRouteCounter({ file, flushMs = 30000, writeJsonSync = writeJsonAtomic, warn = (line) => console.warn(line), now = () => new Date(), readText = (path) => readFileSync(path, "utf8") }) {
  const routes = Object.fromEntries(OLD_GIVE_ROUTES.map((route) => [route.key, emptyEntry()]));
  let dirty = false;
  let timer = null;
  let lastWriteError = null;
  let warnedWrite = false;
  // Set when the file exists but could not be read (not corrupt: the read itself failed): the counts held in memory are added to
  // the file's when it can be read, and nothing is written over it until then.
  let loadPending = false;

  const say = (line) => { try { warn(line); } catch { /* a broken logger must not break a call */ } };

  const moveAside = (reason) => {
    const aside = `${file}.corrupt-${now().toISOString().replace(/[:.]/g, "-")}`;
    try {
      renameSync(file, aside);
      say(`give-route call count could not be used (${reason}); the file was moved aside and counting starts again from zero.`);
    } catch (moveError) {
      say(`give-route call count could not be used (${reason}) and could not be moved aside (${errorKind(moveError, "rename_failed")}); counting starts again from zero in memory.`);
    }
  };

  // What the file at the counter path is, before it is read: nothing there (`absent`), something this module cannot have written (a
  // directory, or a file over the cap: `unusable`), or a file to read. A failure to even look is `failed`.
  const inspect = () => {
    let info;
    try {
      info = statSync(file);
    } catch (error) {
      return error?.code === "ENOENT" ? { absent: true } : { failed: errorKind(error, "read_failed") };
    }
    if (!info.isFile()) return { unusable: "not a file" };
    if (info.size > MAX_COUNT_FILE_BYTES) return { unusable: "the file is too large" };
    return {};
  };

  // Reads the counts the file holds. A file that is gone is nothing to merge (`absent`). A directory, a file over the cap or one
  // that is not what this module wrote is unusable (moved aside by the caller). A read that fails (the disk, a busy file) is tried
  // once more and, if it still fails, is left alone: the file is not moved, and the counts held in memory wait to be added to it.
  const readCounts = () => {
    const found = inspect();
    if (found.absent || found.unusable || found.failed) return found;
    let text;
    try {
      try { text = readText(file); } catch { text = readText(file); }
    } catch (error) {
      return error?.code === "ENOENT" ? { absent: true } : { failed: errorKind(error, "read_failed") };
    }
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || !parsed.routes || typeof parsed.routes !== "object" || Array.isArray(parsed.routes)) throw new Error("wrong shape");
      const loaded = {};
      for (const key of Object.keys(routes)) if (parsed.routes[key]) loaded[key] = cleanEntry(parsed.routes[key]);
      return { loaded };
    } catch (error) {
      return { unusable: error instanceof SyntaxError ? "not valid JSON" : error.message };
    }
  };

  const load = () => {
    const result = readCounts();
    if (result.loaded) Object.assign(routes, result.loaded);
    else if (result.unusable) moveAside(result.unusable);
    else if (result.failed) {
      loadPending = true;
      lastWriteError = "read_failed";
      say(`give-route call count could not be read (${result.failed}); the file is left as it is, and counting goes on in memory.`);
    }
  };
  load();

  // A held count meets the file's when the file can be read at last: the two are added, so neither is lost. A file that is gone has
  // nothing to add; one that is unusable now is moved aside as it would have been at the start.
  const settlePending = () => {
    const result = readCounts();
    if (result.failed) return false;
    loadPending = false;
    if (result.loaded) for (const [key, entry] of Object.entries(result.loaded)) routes[key] = mergeEntry(routes[key], entry);
    else if (result.unusable) moveAside(result.unusable);
    return true;
  };

  // Writes the counts if there are new ones. Returns true when there is nothing to write or the write worked, false when it
  // failed (a warning, once per run of failures; the counts stay in memory and the timer tries again).
  const arm = () => {
    if (flushMs > 0 && !timer) {
      timer = setTimeout(() => { timer = null; flush(); }, flushMs);
      timer.unref?.();
    }
  };

  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!dirty) return true;
    if (loadPending && !settlePending()) {
      lastWriteError = "read_failed";
      arm();
      return false;
    }
    try {
      writeJsonSync(file, { version: 1, routes: JSON.parse(JSON.stringify(routes)) }, 0o600);
      dirty = false;
      lastWriteError = null;
      warnedWrite = false;
      return true;
    } catch (error) {
      lastWriteError = errorKind(error, "write_failed");
      if (!warnedWrite) {
        warnedWrite = true;
        say(`give-route call count could not be written (${lastWriteError}); counting continues in memory.`);
      }
      arm();
      return false;
    }
  };

  return {
    record(key) {
      try {
        const entry = routes[key];
        if (!entry) return;
        const stamp = now().toISOString();
        entry.calls += 1;
        entry.firstCallAt ??= stamp;
        entry.lastCallAt = stamp;
        dirty = true;
        arm();
      } catch { /* counting must never fail a call */ }
    },
    flush,
    close() { if (timer) { clearTimeout(timer); timer = null; } },
    snapshot() {
      return { routes: JSON.parse(JSON.stringify(routes)), persisted: !dirty && lastWriteError === null, lastWriteError };
    }
  };
}
