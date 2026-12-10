import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function json(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

describe("Sign-in errors", () => {
  it("are announced to screen readers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((input: string | URL | Request) => {
      const path = String(input instanceof Request ? input.url : input);
      if (path.includes("/api/auth/state")) return json(200, { authenticated: false, csrfToken: null, config: {} });
      if (path.includes("/api/auth/login")) return json(401, { error: "Incorrect password." });
      return json(200, {});
    }));
    render(<App />);
    const field = await screen.findByLabelText("Admin password");
    fireEvent.change(field, { target: { value: "wrong" } });
    fireEvent.submit(field.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Incorrect password.");
  });
});
