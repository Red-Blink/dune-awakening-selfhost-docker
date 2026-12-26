// A real console with the planted host details (hostCanaries.js) and one
// signed-in caller per surface: Owner, Admin, Moderator and an API key that
// reads every namespace. `read(surface, route)` returns { status, text }.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { startDiscordConsole, OWNER_PASSWORD } from "./discordConsole.js";
import { plantDockerStub, plantHostFiles, hostDetectors, hostClassesIn } from "./hostCanaries.js";
import { selectableNamespaces } from "../src/apiKeyScopes.js";

export const STAFF_SURFACES = Object.freeze(["admin", "moderator", "apikey"]);

export async function startStaffConsole({ env = {} } = {}) {
  // A `docker` ahead of the real one on the console's PATH, so the log routes have lines to read.
  const binDir = mkdtempSync(join(tmpdir(), "host-view-bin-"));
  plantDockerStub(binDir);
  const console_ = await startDiscordConsole({ env: { PATH: `${binDir}${delimiter}${process.env.PATH || ""}`, ...env } });
  try {
    plantHostFiles(console_.tempDir);
    const login = await fetch(`${console_.base}/api/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: OWNER_PASSWORD })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.startsWith("asc_session="));
    const { csrfToken } = await (await console_.get("/api/auth/state", { cookie })).json();
    const owner = { cookie, csrf: csrfToken };

    const headers = { owner: { cookie: owner.cookie } };
    const sessions = { owner };
    for (const tier of ["admin", "moderator"]) {
      console_.discord.tier = tier;
      sessions[tier] = await console_.signIn();
      headers[tier] = { cookie: sessions[tier].cookie };
    }
    const scopes = Object.fromEntries(selectableNamespaces().map((namespace) => [namespace, "read"]));
    const created = await console_.post("/api/settings/api-keys", owner, { name: "host-view", scopes });
    const createdText = await created.text();
    assert.equal(created.status, 200, createdText);
    headers.apikey = { authorization: `Bearer ${JSON.parse(createdText).secret}` };

    const patterns = hostDetectors(console_.tempDir);
    const read = async (surface, route) => {
      try {
        const response = await fetch(console_.base + route, { headers: headers[surface], redirect: "manual", signal: AbortSignal.timeout(20000) });
        return { status: response.status, text: await response.text() };
      } catch (error) {
        return { status: 0, text: `fetch failed: ${error.message}` };
      }
    };
    // A response read until it ends or `ms` pass (a server-sent-events stream may never end).
    const readFor = async (surface, route, ms = 8000) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ms);
      let text = "";
      try {
        const response = await fetch(console_.base + route, { headers: headers[surface], redirect: "manual", signal: controller.signal });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
        return { status: response.status, text };
      } catch {
        return { status: 0, text };
      } finally {
        clearTimeout(timer);
      }
    };
    // A POST by a signed-in staff session (cookie and CSRF token); returns the parsed JSON.
    const post = async (surface, route, body = {}) => {
      const response = await console_.post(route, sessions[surface], body);
      const text = await response.text();
      return { status: response.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
    };
    // Every route the surface reads, and the canary classes found in each answer.
    const leaks = async (surface, routes) => {
      const found = [];
      for (const route of routes) {
        const { status, text } = await read(surface, route);
        const classes = hostClassesIn(text, patterns);
        if (classes.length) found.push(`${route} (${status}): ${classes.join(",")}`);
      }
      return found;
    };
    const stop = async () => { await console_.stop(); rmSync(binDir, { recursive: true, force: true }); };
    return { console_, patterns, read, readFor, post, leaks, stop };
  } catch (error) {
    await console_.stop();
    rmSync(binDir, { recursive: true, force: true });
    throw error;
  }
}
