import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

// Finishing a recovery re-setup used to land on the sign-in page with the red
// "login session expired" error. The confirm call ends the setup session on the
// server, so the best-effort logout that follows gets a 401, and the shared
// client treated that 401 as an expired session.
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function json(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

describe("Finishing a recovery re-setup", () => {
  it("returns to sign-in without a session-expired error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((input: string | URL | Request) => {
      const path = String(input instanceof Request ? input.url : input);
      if (path.includes("/api/auth/state")) return json(200, { authenticated: true, csrfToken: "csrf", scope: "resetup", config: {} });
      if (path.includes("/api/auth/2fa/setup")) return json(200, { secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/x", qrCodeDataUri: "data:image/png;base64,AAAA" });
      if (path.includes("/api/auth/2fa/confirm")) return json(200, { reconfigured: true, recoveryCodes: ["aaaa-bbbb", "cccc-dddd"] });
      if (path.includes("/api/auth/logout")) return json(401, { error: "Your browser login session expired. Sign in again to continue." });
      return json(200, {});
    }));
    render(<App />);
    const input = await screen.findByPlaceholderText("6-digit code");
    fireEvent.change(input, { target: { value: "123456" } });
    fireEvent.submit(input.closest("form")!);
    fireEvent.click(await screen.findByLabelText(/i have saved these codes/i));
    fireEvent.click(screen.getByRole("button", { name: "Continue to sign in" }));
    await screen.findByLabelText("Admin password");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([p]) => String(p).includes("/api/auth/logout"))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/login session expired/i)).toBeNull();
  });
});
