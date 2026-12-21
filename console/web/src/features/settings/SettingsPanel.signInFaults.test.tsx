import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { api } from "../../api/client";
import { SettingsPanel } from "./SettingsPanel";

vi.mock("../../api/client", () => ({ api: vi.fn(), post: vi.fn(), postForResult: vi.fn() }));
const mockApi = vi.mocked(api);

// #1785: what a signed-out visitor is not told is shown to the Owner here, with the
// reference codes the sign-in pages showed.
function backend(signInFaults?: unknown) {
  mockApi.mockImplementation((path: string) => {
    if (path === "/api/auth/me") return Promise.resolve({ secondFactorEnrolled: false } as never);
    return Promise.resolve({ config: { port: 8088 }, publicDirectory: {}, serverConfig: {}, ...(signInFaults ? { signInFaults } : {}) } as never);
  });
}

describe("SettingsPanel sign-in faults", () => {
  beforeEach(() => { vi.clearAllMocks(); window.localStorage.setItem("arrakis.settingsTab", "security"); });

  it("shows each current fault and the recent reference codes", async () => {
    backend({
      heading: "Sign-in problems visitors are not told about",
      recentLabel: "Reference codes shown to visitors recently:",
      conditions: [{ kind: "role_mapping_unsound", text: "One role is mapped to two access levels." }],
      recent: [{ ref: "KQDM-XPTR" }, { ref: "ABCD-EFGH" }]
    });
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} onTotpEnrollmentStarted={vi.fn()} />);
    expect(await screen.findByText("Sign-in problems visitors are not told about")).toBeTruthy();
    expect(screen.getByText("One role is mapped to two access levels.")).toBeTruthy();
    expect(screen.getByText(/KQDM-XPTR, ABCD-EFGH/)).toBeTruthy();
  });

  it("shows nothing when there is no fault list or it is empty", async () => {
    backend({ heading: "Sign-in problems visitors are not told about", recentLabel: "x", conditions: [], recent: [] });
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} onTotpEnrollmentStarted={vi.fn()} />);
    await screen.findByLabelText("Collapse Login Password");
    expect(screen.queryByText("Sign-in problems visitors are not told about")).toBeNull();
  });
});
