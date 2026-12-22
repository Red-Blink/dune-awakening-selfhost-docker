// A real console process wired to a stand-in Discord, for tests that need a
// signed-in Discord session of a chosen tier.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cookieFrom, getFreePort, stopProcess, waitForHealth } from "./consoleHarness.js";
import { SYNTHETIC_DISCORD_ID } from "./syntheticIds.js";

const apiRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

export const GUILD_ID = "111111111111111111";
export const ROLE_IDS = Object.freeze({
  admin: "400000000000000002",
  moderator: "400000000000000003",
  player: "400000000000000004"
});
export const OWNER_PASSWORD = "correct-password";

// `discord` is mutable: change tier, userId or guildOwner between sign-ins.
export async function startDiscordConsole({ env = {} } = {}) {
  const tempDir = mkdtempSync(join(tmpdir(), "discord-console-"));
  const discord = { tier: "player", userId: "222222222222222201", guildOwner: false };
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    const reply = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (path === "/oauth2/token") { req.resume(); req.on("end", () => reply({ access_token: "token", token_type: "Bearer", expires_in: 604800 })); return; }
    if (path === "/users/@me") return reply({ id: discord.userId, username: "member", mfa_enabled: true });
    if (path === "/users/@me/guilds") return reply([{ id: GUILD_ID, name: "Guild", owner: discord.guildOwner }]);
    if (path === `/users/@me/guilds/${GUILD_ID}/member`) return reply({ user: { id: discord.userId }, roles: ROLE_IDS[discord.tier] ? [ROLE_IDS[discord.tier]] : [] });
    return reply({}, 404);
  });
  const discordPort = await getFreePort();
  await new Promise((resolve) => server.listen(discordPort, "127.0.0.1", resolve));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server.js"], {
    cwd: apiRoot,
    env: {
      PATH: process.env.PATH || dirname(process.execPath), HOME: tempDir, DUNE_DOCKER_DIR: tempDir,
      ADMIN_BIND_HOST: "127.0.0.1", ADMIN_BIND_PORT: String(port), ADMIN_PASSWORD: OWNER_PASSWORD, ADMIN_SECURE_COOKIES: "0",
      DISCORD_OAUTH_CLIENT_ID: SYNTHETIC_DISCORD_ID, DISCORD_OAUTH_CLIENT_SECRET: "client-secret",
      DISCORD_OAUTH_REDIRECT_URI: `${base}/api/auth/discord/callback`,
      DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discordPort}`,
      DISCORD_HOME_GUILD_ID: GUILD_ID, DISCORD_CONSOLE_ADMIN_ROLE_IDS: ROLE_IDS.admin,
      DISCORD_CONSOLE_MODERATOR_ROLE_IDS: ROLE_IDS.moderator, DISCORD_CONSOLE_PLAYER_ROLE_IDS: ROLE_IDS.player,
      ...env
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });
  const stop = async () => {
    await stopProcess(child);
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
    rmSync(tempDir, { recursive: true, force: true });
  };
  try {
    await waitForHealth(port, 20000, () => logs);
  } catch (error) {
    await stop();
    throw error;
  }

  const get = (path, session) => fetch(base + path, { redirect: "manual", headers: session ? { cookie: session.cookie } : {} });
  const post = (path, session, body = {}) => fetch(base + path, {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/json", cookie: session.cookie, "x-csrf-token": session.csrf },
    body: JSON.stringify(body)
  });
  // Signs in through the stand-in Discord as the current `discord` identity.
  const signIn = async () => {
    const start = await fetch(`${base}/api/auth/discord/start`, { redirect: "manual" });
    // The state cookie is sent back under whatever name the console gave it.
    const stateCookie = (start.headers.getSetCookie() || []).map((value) => value.split(";")[0]).find((pair) => pair.includes("discord_oauth_state="));
    const state = stateCookie?.slice(stateCookie.indexOf("=") + 1) || "";
    const callback = await fetch(`${base}/api/auth/discord/callback?code=code&state=${encodeURIComponent(state)}`, { redirect: "manual", headers: { cookie: stateCookie || "" } });
    const session = cookieFrom(callback);
    if (!session) throw new Error(`Discord sign-in failed (${callback.status}): ${await callback.text()}\n${logs}`);
    const cookie = `asc_session=${session}`;
    const authState = await (await get("/api/auth/state", { cookie })).json();
    return { cookie, csrf: authState.csrfToken };
  };
  return { base, tempDir, discord, get, post, signIn, logs: () => logs, stop };
}
