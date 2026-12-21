import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

// #1796: the signed-out state route carries no version, so the page learns the
// version from the sign-in response and still shows it once signed in.
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); window.sessionStorage.clear(); });

function json(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

describe("version after sign-in", () => {
  it("shows the installed version taken from the sign-in response when the signed-out state has none", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((input: string | URL | Request, init?: RequestInit) => {
      const path = String(input instanceof Request ? input.url : input);
      if (path.includes("/api/auth/state")) return json(200, { authenticated: false, csrfToken: null, config: { appName: "Console", passwordSignInEnabled: true, discordOAuthConfigured: false } });
      if (path.includes("/api/auth/login") && init?.method === "POST") {
        return json(200, { authenticated: true, csrfToken: "csrf", serverActivity: false, config: { version: "v9.9.9", qaPreviewSha: "", ports: {}, port: 8088 } });
      }
      if (path.includes("/api/auth/me")) return json(200, { user: { id: "o", username: "owner", displayName: "Owner", tier: "owner", guildId: "" }, allowedActions: ["server:read"], secondFactorEnrolled: true });
      return json(200, { rows: [], totalCount: 0 });
    }));
    render(<App />);
    const field = await screen.findByLabelText("Admin password");
    expect(screen.queryByText("v9.9.9")).not.toBeInTheDocument();
    fireEvent.change(field, { target: { value: "correct-password" } });
    fireEvent.submit(field.closest("form")!);
    expect(await screen.findByText("v9.9.9")).toBeInTheDocument();
  });
});
