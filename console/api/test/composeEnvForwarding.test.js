import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { poolLimits } from "../src/db.js";
import { consoleTimers } from "../src/config.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const compose = readFileSync(join(REPO_ROOT, "docker-compose.web.yml"), "utf8");
const envExample = readFileSync(join(REPO_ROOT, ".env.example"), "utf8");

// Settings the Console reads that are deliberately absent from the compose
// environment. Add one only with the reason it does not need forwarding.
const NOT_FORWARDED = {
  DUNE_DOCKER_DIR: "always /repo in the container",
  SERVER_IP_MODE: "read from the mounted .env",
  SERVER_REGION: "read from the mounted .env",
  SERVER_TITLE: "read from the mounted .env",
  STEAM_APP_ID: "read from the mounted .env",
  DUNE_ALWAYS_ON_STARTUP_PARALLELISM: "read from the mounted .env",
  DUNE_ANONYMOUS_SERVER_COUNT_ENABLED: "read from the mounted .env",
  DUNE_PUBLIC_DIRECTORY_DISCORD_INVITE: "read from the mounted .env",
  DUNE_PUBLIC_DIRECTORY_ENABLED: "read from the mounted .env",
  DUNE_DISCORD_WRITES_ENABLED: "forwarding would turn on broadcasts where .env already sets it",
  DUNE_SYSTEMD_HELPER_IMAGE: "known gap",
  METRICS_PROMETHEUS_PORT: "known gap"
};

function documentedSettings() {
  return new Set([...envExample.matchAll(/^(?:# ?)?([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1]));
}

function settingsReadByConsole() {
  const srcDir = join(REPO_ROOT, "console/api/src");
  const names = new Set();
  for (const file of readdirSync(srcDir, { recursive: true })) {
    if (!file.endsWith(".js")) continue;
    const source = readFileSync(join(srcDir, file), "utf8");
    for (const match of source.matchAll(/\benv\??\.([A-Z][A-Z0-9_]+)/g)) names.add(match[1]);
  }
  return names;
}

function forwardedSettings() {
  const block = compose.match(/^    environment:\n((?: {6}.*\n)+)/m);
  assert.ok(block, "docker-compose.web.yml has no environment map");
  return new Map([...block[1].matchAll(/^ {6}([A-Z][A-Z0-9_]+): *(.*)$/gm)].map((match) => [match[1], match[2]]));
}

// The value Compose produces when .env does not set the variable.
function composeDefault(name) {
  const match = String(forwardedSettings().get(name)).match(/^"\$\{([A-Z0-9_]+):-([^{}]*)\}"$/);
  assert.equal(match?.[1], name, `${name} is not forwarded from the variable of the same name`);
  return match[2];
}

test("every Console setting documented in .env.example is forwarded into the container", () => {
  const read = settingsReadByConsole();
  // A setting may be forwarded under another name, as ADMIN_ALLOWED_IPS is.
  const sources = new Set([...forwardedSettings().values()].flatMap((value) => [...value.matchAll(/\$\{([A-Z0-9_]+)/g)].map((match) => match[1])));
  const documented = [...documentedSettings()].filter((name) => read.has(name));
  assert.ok(documented.length > 40, `only ${documented.length} documented settings found; the parsing is broken`);

  const missing = documented.filter((name) => !sources.has(name) && !NOT_FORWARDED[name]);
  assert.deepEqual(missing, [], "add these to environment: in docker-compose.web.yml");

  const stale = Object.keys(NOT_FORWARDED).filter((name) => sources.has(name) || !documented.includes(name));
  assert.deepEqual(stale, [], "remove these from NOT_FORWARDED");
});

test("compose defaults equal the built-in defaults", () => {
  const limits = poolLimits({});
  assert.equal(Number(composeDefault("ADMIN_DB_POOL_SIZE")), limits.max);
  assert.equal(Number(composeDefault("ADMIN_DB_CONNECT_TIMEOUT_MS")), limits.connectionTimeoutMillis);
  assert.equal(Number(composeDefault("ADMIN_DB_QUERY_TIMEOUT_MS")), limits.query_timeout);
  assert.equal(Number(composeDefault("ADMIN_DB_STATEMENT_TIMEOUT_MS")), limits.statement_timeout);

  const timers = consoleTimers({});
  assert.equal(Number(composeDefault("ADMIN_STATUS_CACHE_MS")), timers.statusCacheMs);
  assert.equal(Number(composeDefault("ADMIN_REFILL_FLUSH_INTERVAL_MS")), timers.refillFlushIntervalMs);

  const duneDb = readFileSync(join(REPO_ROOT, "console/api/src/duneDb.js"), "utf8");
  for (const name of [
    "ADMIN_REFILL_DOWN_DWELL_MS", "ADMIN_REFILL_MAX_AGE_MS", "ADMIN_REFILL_RETRY_DELAY_MS",
    "ADMIN_BASE_DELETE_MAX_AGE_MS", "ADMIN_BASE_DELETE_RETRY_DELAY_MS"
  ]) {
    const fallback = duneDb.match(new RegExp(`envInteger\\(process\\.env\\.${name}, ([\\d *]+),`));
    assert.ok(fallback, `${name} fallback not found in duneDb.js`);
    assert.equal(Number(composeDefault(name)), fallback[1].split("*").reduce((product, factor) => product * Number(factor), 1), name);
  }
});

test("unusable database settings fall back or clamp instead of breaking the pool", () => {
  const limitsFor = (pool, timeout) => Object.values(poolLimits({
    ADMIN_DB_POOL_SIZE: pool,
    ADMIN_DB_CONNECT_TIMEOUT_MS: timeout,
    ADMIN_DB_QUERY_TIMEOUT_MS: timeout,
    ADMIN_DB_STATEMENT_TIMEOUT_MS: timeout
  }));
  assert.deepEqual(limitsFor("", ""), [12, 3000, 15000, 15000]);
  assert.deepEqual(limitsFor("many", "15s"), [12, 3000, 15000, 15000]);
  assert.deepEqual(limitsFor("-5", "0"), [1, 0, 0, 0]);
  assert.deepEqual(limitsFor("20", "4000"), [20, 4000, 4000, 4000]);
  assert.deepEqual(limitsFor("  ", "  "), [12, 3000, 15000, 15000]);
  assert.deepEqual(limitsFor("1.5", "-1"), [12, 3000, 15000, 15000]);
  assert.deepEqual(limitsFor("101", "2592000000"), [100, 2147483647, 2147483647, 2147483647]);
});

test("an invalid polling interval cannot start a 1 ms queue loop", () => {
  for (const input of ["", "  ", "-1", "0", "0.5", "3s", "2147483648", "2592000000"]) {
    assert.equal(consoleTimers({ ADMIN_REFILL_FLUSH_INTERVAL_MS: input }).refillFlushIntervalMs, 5000);
  }
  assert.equal(consoleTimers({ ADMIN_REFILL_FLUSH_INTERVAL_MS: "2147483647" }).refillFlushIntervalMs, 2147483647);
  assert.deepEqual(consoleTimers({ ADMIN_REFILL_FLUSH_INTERVAL_MS: " 2000 ", ADMIN_STATUS_CACHE_MS: "0" }),
    { refillFlushIntervalMs: 2000, statusCacheMs: 0 });
  assert.equal(consoleTimers({ ADMIN_STATUS_CACHE_MS: "  " }).statusCacheMs, 5000);
  assert.equal(consoleTimers({ ADMIN_STATUS_CACHE_MS: "150000" }).statusCacheMs, 120000);
});
