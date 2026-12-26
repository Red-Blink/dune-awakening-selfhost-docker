// A real console process connected to stand-ins for Discord and for the hosted
// bot service. After each test it checks that no key, token or signature was
// shown, logged or audited.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditLogPath, cookieFrom, getFreePort, login, startConsole, stopProcess, waitForHealth } from "./consoleHarness.js";
import { startFakeHostedBotService } from "./fakeHostedBotService.js";

const PASSWORD = "correct-password";
const CONSOLE_URL = "https://console.example.test";
const HOSTED = "/api/integrations/discord/hosted-bot";
export const GUILD = "333333333333333333";

export async function withHostedConsole(env, run) {
  const service = await startFakeHostedBotService();
  const discord = createServer((req, res) => {
    req.resume();
    const body = {
      "/oauth2/token": { access_token: "discord-access", token_type: "Bearer", expires_in: 604800 },
      "/users/@me": { id: "222222222222222222", username: "owner" },
      "/users/@me/guilds": [{ id: GUILD, name: "Fleetyard", owner: true }]
    }[new URL(req.url, "http://localhost").pathname];
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body || {}));
  });
  await new Promise((resolve) => discord.listen(0, "127.0.0.1", resolve));
  const port = await getFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), "hosted-registration-routes-"));
  const child = startConsole(port, tempDir, {
    ADMIN_PASSWORD: PASSWORD, ...service.env(),
    DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID: "client-id", DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET: "client-secret",
    DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI: `http://127.0.0.1:${port}${HOSTED}/oauth/callback`,
    DISCORD_OAUTH_BASE_URL: `http://127.0.0.1:${discord.address().port}`, ...env
  });
  const shown = [];
  try {
    await waitForHealth(port, 20000, child.logs);
    const session = await login(port, { password: PASSWORD });
    const call = async (path, { body, cookies = "", headers = {}, signedIn = true } = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: body ? "POST" : "GET", redirect: "manual",
        headers: { ...(signedIn ? { cookie: `asc_session=${session.cookie}${cookies ? `; ${cookies}` : ""}`, "x-csrf-token": session.csrf } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined
      });
      const text = await res.text();
      shown.push(`${JSON.stringify([...res.headers])}${text}`);
      return { status: res.status, res, text, json: () => JSON.parse(text) };
    };
    const register = async ({ playerRoleIds = "900000000000000001" } = {}) => {
      await call("/api/settings/discord-bot/enable", { body: { deploymentChoice: "hosted", playerRoleIds } });
      const start = await call(`${HOSTED}/oauth/start`);
      const state = cookieFrom(start.res, "hosted_bot_oauth_state");
      const callback = await call(`${HOSTED}/oauth/callback?code=ok&state=${encodeURIComponent(state)}`, { cookies: `hosted_bot_oauth_state=${state}` });
      const handle = cookieFrom(callback.res, "hosted_bot_registration_handle");
      const answer = await call(`${HOSTED}/register`, { cookies: `hosted_bot_registration_handle=${handle}`, body: { guildId: GUILD, guildName: "Fleetyard", consoleUrl: CONSOLE_URL } });
      assert.equal(answer.status, 200, answer.text);
    };
    const rows = (action = "hosted-bot.registration.read") => readFileSync(auditLogPath(tempDir), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((row) => row.action === action);
    await run({ service, call, register, rows, tempDir, logs: child.logs });

    const secrets = [...service.requestsTo("register"), ...service.requestsTo("start")].flatMap(({ body }) => { const { controlKey, adapterToken } = JSON.parse(body); return [controlKey, adapterToken]; })
      .concat(service.requests.flatMap(({ headers }) => [headers["x-mentat-console-signature"], headers["x-mentat-console-nonce"]])).filter(Boolean);
    // Enable and Regenerate Token show the new token once, in a field of its own.
    const answers = shown.filter((text) => text.includes('"checkedAt"') || text.includes('"state"')).map((text) => text.replace(/"token":"[0-9a-f]+"/, ""));
    const written = [...answers, child.logs(), readFileSync(auditLogPath(tempDir), "utf8")].join("\n");
    assert.ok(secrets.length > 0, "nothing to look for");
    for (const secret of secrets) assert.equal(written.includes(secret), false, "a secret was shown or logged");
  } finally {
    await stopProcess(child.child);
    await service.close();
    discord.closeAllConnections?.();
    await new Promise((resolve) => discord.close(resolve));
    rmSync(tempDir, { recursive: true, force: true });
  }
}
