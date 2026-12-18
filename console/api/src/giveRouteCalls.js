// The old give, fill, add and delete routes: a deprecation notice and a call counter.
//
// POST /api/give replaces nine give, fill and add routes and, with its delete mode, seven delete routes. They keep working
// exactly as they do. Each answers with the RFC 9745 Deprecation header and a Link to the successor, is logged once per run, and
// each call is counted, so an operator can see when nothing calls them any more. The count has to outlive a restart, so it is a
// small JSON file written in batches.
//
// The count holds numbers and two timestamps per route. It never holds a request body, an item, a player, a base, a user or
// an address. A count that cannot be read or written is a warning, never an error for the call being counted.

import { existsSync, readFileSync, renameSync } from "node:fs";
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
// PLACEHOLDER: this is the Unix epoch, a value nobody would mistake for a real date. It is set to the release date of the
// release that carries this change before the pull request is marked ready.
export const GIVE_ROUTE_DEPRECATION_DATE = "1970-01-01T00:00:00Z";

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
export function createGiveRouteCounter({ file, flushMs = 30000, writeJsonSync = writeJsonAtomic, warn = (line) => console.warn(line), now = () => new Date() }) {
  const routes = Object.fromEntries(OLD_GIVE_ROUTES.map((route) => [route.key, emptyEntry()]));
  let dirty = false;
  let timer = null;
  let lastWriteError = null;
  let warnedWrite = false;

  const say = (line) => { try { warn(line); } catch { /* a broken logger must not break a call */ } };

  const load = () => {
    if (!existsSync(file)) return;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || !parsed.routes || typeof parsed.routes !== "object" || Array.isArray(parsed.routes)) throw new Error("wrong shape");
      for (const key of Object.keys(routes)) if (parsed.routes[key]) routes[key] = cleanEntry(parsed.routes[key]);
    } catch (error) {
      const aside = `${file}.corrupt-${now().toISOString().replace(/[:.]/g, "-")}`;
      try {
        renameSync(file, aside);
        say(`give-route call count could not be read (${error.message}); the file was moved aside and counting starts again from zero.`);
      } catch (moveError) {
        say(`give-route call count could not be read (${error.message}) and could not be moved aside (${moveError.message}); counting starts again from zero in memory.`);
      }
    }
  };
  load();

  // Writes the counts if there are new ones. Returns true when there is nothing to write or the write worked, false when it
  // failed (a warning, once per run of failures; the counts stay in memory and the next flush tries again).
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!dirty) return true;
    try {
      writeJsonSync(file, { version: 1, routes: JSON.parse(JSON.stringify(routes)) }, 0o600);
      dirty = false;
      lastWriteError = null;
      warnedWrite = false;
      return true;
    } catch (error) {
      lastWriteError = error?.message || "write failed";
      if (!warnedWrite) {
        warnedWrite = true;
        say(`give-route call count could not be written (${lastWriteError}); counting continues in memory.`);
      }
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
        if (flushMs > 0 && !timer) {
          timer = setTimeout(() => { timer = null; flush(); }, flushMs);
          timer.unref?.();
        }
      } catch { /* counting must never fail a call */ }
    },
    flush,
    close() { if (timer) { clearTimeout(timer); timer = null; } },
    snapshot() {
      return { routes: JSON.parse(JSON.stringify(routes)), persisted: !dirty && lastWriteError === null, lastWriteError };
    }
  };
}
