// Public numbers from the DuneDocker.app server directory, shown on the setup
// wizard's welcome step. The directory sends no CORS headers, so the browser
// cannot ask it directly; the console fetches it here instead.
//
// Read-only and anonymous: nothing about this host is sent, and a failure is
// reported as `available: false` so the welcome step simply hides the panel.

const DEFAULT_DIRECTORY_URL = "https://dunedocker.app/api/v1/servers";
const PAGE_SIZE = 100;
// 2000 servers; past that the online and player sums say how many they cover.
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 10 * 60 * 1000;
// A failure is remembered too, so a directory outage does not make every
// welcome page wait for the request timeout again.
const FAILURE_TTL_MS = 2 * 60 * 1000;
const FEATURED_COUNT = 4;

function directoryUrl() {
  return String(process.env.DUNE_PUBLIC_DIRECTORY_URL || DEFAULT_DIRECTORY_URL).replace(/\/+$/, "");
}

async function fetchPage(fetchImpl, page) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${directoryUrl()}?page=${page}&pageSize=${PAGE_SIZE}`, {
      headers: { accept: "application/json" },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Directory answered ${response.status}`);
    const body = await response.json();
    if (!body || !Array.isArray(body.servers)) throw new Error("Directory response has no server list");
    return body;
  } finally {
    clearTimeout(timer);
  }
}

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export function summarizeDirectory(pages) {
  const servers = pages.flatMap((page) => page.servers);
  const first = pages[0] || {};
  const online = servers.filter((server) => server.status === "online");
  const regions = {};
  for (const server of online) {
    const region = String(server.region || "Other");
    regions[region] = (regions[region] || 0) + 1;
  }
  return {
    available: true,
    total: toNumber(first.total) || servers.length,
    counted: servers.length,
    online: online.length,
    playersOnline: online.reduce((sum, server) => sum + toNumber(server.playersOnline), 0),
    regions,
    featured: online
      .slice()
      .sort((a, b) => toNumber(b.playersOnline) - toNumber(a.playersOnline))
      .slice(0, FEATURED_COUNT)
      .map((server) => ({
        name: String(server.name || "").slice(0, 80),
        region: String(server.region || ""),
        playersOnline: toNumber(server.playersOnline),
        capacity: toNumber(server.capacity)
      })),
    updatedAt: first.updatedAt || new Date().toISOString(),
    directoryUrl: "https://dunedocker.app/#servers"
  };
}

export function createCommunityStats({ fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  let cached = null;
  let cachedAt = 0;
  let failedAt = null;
  let inFlight = null;

  async function load() {
    const pages = [await fetchPage(fetchImpl, 1)];
    const totalPages = Math.min(MAX_PAGES, toNumber(pages[0].totalPages) || 1);
    for (let page = 2; page <= totalPages; page++) {
      pages.push(await fetchPage(fetchImpl, page));
    }
    return summarizeDirectory(pages);
  }

  return {
    async get() {
      if (cached && now() - cachedAt < CACHE_TTL_MS) return cached;
      if (failedAt !== null && now() - failedAt < FAILURE_TTL_MS) return cached || { available: false };
      if (!inFlight) {
        inFlight = load()
          .then((result) => {
            cached = result;
            cachedAt = now();
            failedAt = null;
            return result;
          })
          .catch(() => {
            failedAt = now();
            return cached || { available: false };
          })
          .finally(() => { inFlight = null; });
      }
      return inFlight;
    }
  };
}
