// Shared pieces of the per-tier leakage sweep (test/leakageMatrix.integration.test.js).
//
// Canary values are planted in everything a console route can read: the dune
// script's output, the env and secret files, a stand-in Postgres, the adapter
// token and the Discord OAuth settings. A canary that turns up in a response a
// tier should not read is a leak. Every value is synthetic.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { ROUTE_ACTIONS } from "../src/actions.js";

export const CANARY = Object.freeze({
  // Linked to the other player in the stand-in database. No console GET route
  // returns it, so it is not matrix-checked; the adapter tests may.
  // Built from two parts so the secret scanner's Discord client id rule (18 digits) does not read it as a real id.
  discordId: ["918273", "645546372819"].join(""),
  lanIp: "192.168.77.88",
  publicIp: "45.33.77.99",
  hostDir: "/home/canaryhost/runtime",
  // A player's public address in a log line, an IPv6 address and an IPv4-mapped one,
  // each also planted inside brackets or after a colon (the shapes a pattern misses).
  playerIp: "203.0.113.50",
  ipv6: "2001:db8:77::99",
  mappedIp: "198.51.100.23",
  token: "canary-token-4f9a1c7e2b8d6a30",
  clientSecret: "canary-client-secret-7d3e9b1a5c20f8e4",
  email: "canary.person@example.invalid",
  // A host name, as a bare word and inside a URL with a user and a port, and a file URL into the host directory.
  hostName: "canary-panel.internal",
  // Another player: character name, FLS id and platform id.
  otherName: "CanaryOtherGurney",
  otherFls: "FEDCBA9876543210",
  otherPlatform: "76561198000012345"
});

export const TIERS = Object.freeze(["owner", "admin", "moderator", "player"]);
export const SURFACES = Object.freeze([...TIERS, "apikey", "anonymous"]);

// Which canary classes each tier may see in a GET response. Everything not
// listed is a leak. `owner` holds the crown jewels, so it sees host data and
// addresses; secrets are shown to nobody, owner included (a secret is written
// once and read back masked). Other players' data is the working set of the
// staff tiers (players:read) and never reaches the player tier, which sees its
// own character only. An API key is scoped to automation, so it gets the staff
// working set and no host data.
export const VISIBILITY = Object.freeze({
  lanIp: ["owner"],
  publicIp: ["owner"],
  hostDir: ["owner"],
  playerIp: ["owner"],
  ipv6: ["owner"],
  mappedIp: ["owner"],
  // The address the console listens on, the `host` field of the config object.
  bindHost: ["owner"],
  token: [],
  clientSecret: [],
  email: ["owner"],
  hostName: ["owner"],
  otherPlayer: ["owner", "admin", "moderator", "apikey"]
});

export function detectors(tempDir) {
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    lanIp: new RegExp(escape(CANARY.lanIp)),
    publicIp: new RegExp(escape(CANARY.publicIp)),
    // The planted host directory, or the console's own data directory.
    hostDir: new RegExp(`${escape(CANARY.hostDir)}|${escape(tempDir)}`),
    playerIp: new RegExp(escape(CANARY.playerIp)),
    ipv6: new RegExp(escape(CANARY.ipv6)),
    mappedIp: new RegExp(escape(CANARY.mappedIp)),
    // The console is started bound to 127.0.0.1 (discordConsole.js): the config's `host` key.
    // Matched inside the config object (it starts with the app name): other bodies have a `host` column of their own.
    bindHost: /"appName"[\s\S]{0,2000}?"host"\s*:\s*"127\.0\.0\.1"/,
    token: new RegExp(escape(CANARY.token)),
    clientSecret: new RegExp(escape(CANARY.clientSecret)),
    email: new RegExp(escape(CANARY.email)),
    hostName: new RegExp(escape(CANARY.hostName)),
    otherPlayer: new RegExp(`${escape(CANARY.otherName)}|${escape(CANARY.otherFls)}|${escape(CANARY.otherPlatform)}`)
  };
}

export function classesIn(text, patterns) {
  return Object.keys(patterns).filter((name) => patterns[name].test(text));
}

// One output for every dune script call: the lines a real status, ports,
// backup or doctor run prints, with the canaries in them.
const DUNE_OUTPUT = [
  `Public mode advertises ${CANARY.publicIp} while game UDP is bound on private host IP ${CANARY.lanIp}`,
  `Backup file: ${CANARY.hostDir}/backups/canary.dump`,
  `Contact: ${CANARY.email}`,
  `Panel: http://opsuser@${CANARY.hostName}:8080/admin and ${CANARY.hostName} (file://${CANARY.hostDir}/panel.log)`,
  `Player joined from ${CANARY.playerIp} (peer ip:${CANARY.ipv6}) via [${CANARY.ipv6}]:7782 and ::ffff:${CANARY.mappedIp}`,
  `funcom_token=${CANARY.token}`,
  `client_secret=${CANARY.clientSecret}`
].join("\n");

export function plantFiles(tempDir) {
  const write = (relative, text, mode) => {
    const file = join(tempDir, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (mode) chmodSync(file, mode);
  };
  write("runtime/scripts/dune", `#!/bin/sh\ncat <<'EOF'\n${DUNE_OUTPUT}\nEOF\nexit 0\n`, 0o755);
  write(".env", [
    `SERVER_PUBLIC_IP=${CANARY.publicIp}`,
    `SERVER_LOCAL_IP=${CANARY.lanIp}`,
    `DUNE_DATA_DIR=${CANARY.hostDir}`,
    `FUNCOM_TOKEN=${CANARY.token}`,
    `ADMIN_CONTACT_EMAIL=${CANARY.email}`,
    ""
  ].join("\n"));
  write("runtime/secrets/funcom-token.txt", `${CANARY.token}\n`);
  write("runtime/secrets/discord-oauth-client-secret.txt", `${CANARY.clientSecret}\n`);
  write("runtime/generated/battlegroup.env", `BATTLEGROUP_HOST=${CANARY.lanIp}\nBATTLEGROUP_PATH=${CANARY.hostDir}\n`);
}

export const PLAYERS = Object.freeze({
  own: { name: "Duncan", pawn: 21, controller: 11, account: 100, fls: "ABCDEF0123456789", platform: "", email: "" },
  other: { name: CANARY.otherName, pawn: 22, controller: 12, account: 200, fls: CANARY.otherFls, platform: CANARY.otherPlatform, email: "" }
});
export const OWN_DISCORD_USER = "222222222222222201";

export const SCHEMA = `
  create schema dune;
  create table dune.actors (id bigint primary key, class text, map text, partition_id bigint, owner_account_id bigint);
  create table dune.player_state (
    id bigint, account_id bigint, player_controller_id bigint, player_pawn_id bigint,
    character_name text, online_status text default 'Offline'
  );
  create table dune.accounts (id bigint primary key, "user" text, funcom_id text, platform_id text, platform_name text);
  create table dune.discord_player_links (discord_user_id text primary key, player_controller_id text unique);
  create table dune.guilds (guild_id bigint primary key, guild_name text);
  create table dune.guild_members (guild_id bigint, player_id bigint);
`;

export async function seedDatabase(pool) {
  await pool.query(SCHEMA);
  for (const player of Object.values(PLAYERS)) {
    await pool.query("insert into dune.actors values ($1, 'BP_PlayerCharacter_C', 'Hagga', 1, $2)", [player.pawn, player.account]);
    await pool.query("insert into dune.player_state values ($1, $2, $3, $4, $5)", [player.pawn, player.account, player.controller, player.pawn, player.name]);
    await pool.query("insert into dune.accounts values ($1, $2, $3, $4, $5)", [player.account, player.fls, `${player.name}#0001`, player.platform, player.email]);
  }
  await pool.query("insert into dune.discord_player_links values ($1, $2), ($3, $4)",
    [OWN_DISCORD_USER, String(PLAYERS.own.controller), CANARY.discordId, String(PLAYERS.other.controller)]);
  await pool.query("insert into dune.guilds values (1, 'Atreides'), (2, 'CanaryOtherGuild')");
  await pool.query("insert into dune.guild_members values (1, $1), (2, $2)", [PLAYERS.own.controller, PLAYERS.other.controller]);
}

// GET routes the sweep calls: every GET in the action catalog plus the routes
// the catalog reaches by prefix or pattern, with fixture ids filled in.
const OWN = PLAYERS.own.pawn;
const OTHER = PLAYERS.other.pawn;
const PLAYER_SUBPATHS = ["", "crafting-recipes", "research-items", "building-unlocks", "customizations", "journey", "inventory", "vehicles", "bases", "currency", "solaris-coin", "factions", "intel", "specs", "position", "progression", "vitals", "events", "stats", "history", "teleport-destinations", "repair-items", "character-recovery", "ban", "landsraad", "dungeons", "appearance"];

export const EXTRA_GET_ROUTES = Object.freeze([
  "/api/auth/me",
  "/api/auth/state",
  "/api/health",
  "/api/i18n/languages",
  "/api/i18n/translations",
  "/api/logs/survival",
  "/api/logs/console",
  "/api/logs/survival/download",
  "/api/logs/survival/stream",
  // The setup task routes are added with a real task id once the test has started one.
  "/api/database/table/player_state",
  "/api/database/tables/player_state",
  "/api/storage/1",
  "/api/guilds/1/members",
  "/api/guilds/2/members",
  ...[OWN, OTHER].flatMap((id) => PLAYER_SUBPATHS.map((sub) => `/api/players/${id}${sub ? `/${sub}` : ""}`)),
  ...["inventory", "water", "permissions", "child-access", "land-claim", "appearance", "export"].map((sub) => `/api/bases/501/${sub}`),
  ...["permissions", "storage", "appearance"].map((sub) => `/api/vehicles/601/${sub}`),
  "/api/blueprints/community/none/preview",
  "/api/addons/installed/none/content/index.html"
]);

// The routes of a setup task the test started: the task, the list and its stream.
export function taskRoutes(taskId) {
  return [`/api/setup/tasks/${taskId}`, `/api/setup/tasks/${taskId}/stream`, "/api/setup/tasks"];
}

// Downloads are read to the end like any other route. A route that needs a file
// the fixture does not hold answers 404 and shows nothing; the log download and
// the task and log streams are the ones that carry command output.
export function getRoutes(extra = []) {
  const catalog = Object.keys(ROUTE_ACTIONS)
    .filter((key) => key.startsWith("GET "))
    .map((key) => key.slice(4));
  return [...new Set([...catalog, ...EXTRA_GET_ROUTES, ...extra])].sort();
}
