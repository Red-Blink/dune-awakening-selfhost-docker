// A real console with the planted host details (hostCanaries.js) and one
// signed-in caller per surface: Owner, Admin, Moderator and an API key that
// reads every namespace. `read(surface, route)` returns { status, text }.
import assert from "node:assert/strict";

import { startDiscordConsole, OWNER_PASSWORD } from "./discordConsole.js";
import { plantHostFiles, hostDetectors, hostClassesIn } from "./hostCanaries.js";
import { selectableNamespaces } from "../src/apiKeyScopes.js";

export const STAFF_SURFACES = Object.freeze(["admin", "moderator", "apikey"]);

export async function startStaffConsole() {
  const console_ = await startDiscordConsole();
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
    for (const tier of ["admin", "moderator"]) {
      console_.discord.tier = tier;
      headers[tier] = { cookie: (await console_.signIn()).cookie };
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
    return { console_, read, leaks, stop: () => console_.stop() };
  } catch (error) {
    await console_.stop();
    throw error;
  }
}
