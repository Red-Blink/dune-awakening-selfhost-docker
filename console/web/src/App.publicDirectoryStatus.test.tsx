import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import tierActions from "./test/tierActions.json";

// Admin Tools is a lazily loaded page, and its module graph is large: the first render in a
// fresh test worker had to transform all of it, which on a busy runner took longer than the
// waits below (the cause of the timeouts that were first raised one at a time). This test
// is about the request App makes, not about the page, so the page is a stub. The test also
// lands on it, not on Home, which renders many panels that need real responses.
vi.mock("./features/adminTools/AdminToolsPanel", () => ({ AdminToolsPanel: () => <h2>Admin Tools page</h2> }));

// #1780: the app asks for the public listing status only when the session may read it
// (the route needs setup:read). A Moderator holds server:read but not setup:read, so the
// request would be a 403 on every load.
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.sessionStorage.clear(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function session(actions: string[], tier: string) {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input instanceof Request ? input.url : input);
    if (path === "/api/auth/state") return json({ authenticated: true, csrfToken: "test-csrf", config: { version: "v1.4.54", discordOAuthConfigured: true } });
    if (path === "/api/auth/me") return json({ user: { id: "u", username: "tester", displayName: "Tester", tier, guildId: "g" }, allowedActions: actions });
    if (path === "/api/setup/state") return json({ files: { complete: true }, config: {} });
    if (path === "/api/public-directory/status") return json({ mode: "public", serverId: "abc", listingClaimed: false });
    return json({ rows: [], items: [], stdout: "", exitCode: 0, data: { summary: {}, containers: [], gameServers: [], automation: {}, database: {}, rabbitmq: {}, fls: {} } });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const called = (fetch: ReturnType<typeof vi.fn>) => fetch.mock.calls.map(([path]) => String(path));

// A request made by an effect starts in that effect, so once the page for the signed-in
// session is shown and the effects of that render have been flushed, the requests the
// session makes have been made. No fixed wait is needed.
async function appShown() {
  await screen.findByRole("heading", { name: "Admin Tools page" });
  await act(async () => {});
}

describe("public listing status request", () => {
  it("is not made for a Moderator, who may not read it", async () => {
    window.sessionStorage.setItem("dune-console:active-tab", "Admin Tools");
    const fetch = session(tierActions.moderator, "moderator");
    render(<App />);
    await appShown();
    expect(called(fetch)).toContain("/api/auth/me");
    expect(called(fetch)).not.toContain("/api/public-directory/status");
  });

  it("is made for an Admin, who holds setup:read", async () => {
    window.sessionStorage.setItem("dune-console:active-tab", "Admin Tools");
    const fetch = session(tierActions.admin, "admin");
    render(<App />);
    await appShown();
    await waitFor(() => expect(called(fetch)).toContain("/api/public-directory/status"));
  });
});
