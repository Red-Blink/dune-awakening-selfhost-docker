import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { api, post, postForResult } from "../../api/client";
import { SettingsPanel } from "./SettingsPanel";
import { offerConsoleRestart } from "../../lib/consoleRestart";

// #676 §3 (tri-state Settings restructure), §6 (disable/enable/forget), §7
// (the zero-2FA guard's UI half), §8 (contextual copy for a Discord session).
vi.mock("../auth/DiscordSetupWizard", () => ({
  DiscordSetupWizard: () => <div data-testid="discord-setup-wizard-stub">wizard stub</div>,
}));
vi.mock("../../lib/consoleRestart", () => ({ offerConsoleRestart: vi.fn().mockResolvedValue("restarted") }));
vi.mock("../../api/client", () => ({
  api: vi.fn(), post: vi.fn(), postForResult: vi.fn(), setCsrfToken: vi.fn(),
}));
const mockApi = vi.mocked(api);
const mockPost = vi.mocked(post);
const mockPostForResult = vi.mocked(postForResult);
const confirmAction = vi.fn().mockResolvedValue(true);

function mockBackend(config: Record<string, unknown>, { enrolled = false }: { enrolled?: boolean } = {}) {
  mockApi.mockImplementation((path: string) => {
    if (path === "/api/auth/me") return Promise.resolve({ secondFactorEnrolled: enrolled, user: { id: "local-owner" } } as never);
    if (path === "/api/settings") return Promise.resolve({ config, publicDirectory: {}, serverConfig: {} } as never);
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

describe("SettingsPanel: Account Security precedes Discord for each connection state", () => {
  beforeEach(() => { vi.clearAllMocks(); confirmAction.mockResolvedValue(true); window.localStorage.setItem("arrakis.settingsTab", "security"); });

  it("not configured: Login Password renders before Discord Sign In", async () => {
    mockBackend({});
    const { container } = render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    await screen.findByLabelText("Collapse Login Password");
    const headers = [...container.querySelectorAll(".playerAdmin_toggleHeader span:first-of-type, .playerAdmin_toggleHeader span")].map((el) => el.textContent);
    const loginIndex = headers.findIndex((t) => t === "Login Password");
    const discordIndex = headers.findIndex((t) => t === "Discord Sign In");
    expect(loginIndex).toBeGreaterThanOrEqual(0);
    expect(discordIndex).toBeGreaterThanOrEqual(0);
    expect(loginIndex).toBeLessThan(discordIndex);
  });

  it("configured and active: Login Password precedes the expanded Discord Sign In section", async () => {
    mockBackend({ discordOAuthConfigured: true });
    const { container } = render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    await screen.findByTestId("discord-setup-wizard-stub");
    const headers = [...container.querySelectorAll(".playerAdmin_toggleHeader span")].map((el) => el.textContent);
    const loginIndex = headers.findIndex((t) => t?.startsWith("Login Password"));
    const discordIndex = headers.findIndex((t) => t === "Discord Sign In");
    expect(discordIndex).toBeGreaterThanOrEqual(0);
    expect(loginIndex).toBeLessThan(discordIndex);
    // Open by default -- the wizard stub is already rendered without a click.
    expect(screen.getByTestId("discord-setup-wizard-stub")).toBeTruthy();
  });

  it("configured and active: Login Password is labeled (fallback) and the break-glass reminder is shown", async () => {
    mockBackend({ discordOAuthConfigured: true });
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    await screen.findByTestId("discord-setup-wizard-stub");
    expect(await screen.findByText("Login Password")).toBeTruthy();
    expect(screen.queryByText("Login Password (fallback)")).toBeNull();
    expect(screen.getByText(/Keep your Console password available/i)).toBeTruthy();
  });

  it("not configured: no (fallback) label and no reminder", async () => {
    mockBackend({});
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    await screen.findByLabelText("Collapse Login Password");
    expect(screen.queryByText("Login Password (fallback)")).toBeNull();
    expect(screen.getByText("Login Password")).toBeTruthy();
    expect(screen.queryByText(/break-glass fallback/i)).toBeNull();
  });

  it("soft-disabled: Login Password precedes the disabled Discord banner", async () => {
    mockBackend({ discordOAuthDisabled: true });
    const { container } = render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    await screen.findByText("Discord Sign In");
    const headers = [...container.querySelectorAll(".playerAdmin_toggleHeader span, .settings-discord-disabled-banner strong")].map((el) => el.textContent);
    const loginIndex = headers.findIndex((t) => t?.startsWith("Login Password"));
    const disabledIndex = headers.findIndex((t) => t === "Discord Sign In");
    expect(loginIndex).toBeGreaterThanOrEqual(0);
    expect(disabledIndex).toBeGreaterThanOrEqual(0);
    expect(loginIndex).toBeLessThan(disabledIndex);
    // The wizard itself must not render in this state.
    expect(screen.queryByTestId("discord-setup-wizard-stub")).toBeNull();
  });
});

describe("SettingsPanel: Discord OAuth disable/enable/forget (#676 §6)", () => {
  beforeEach(() => { vi.clearAllMocks(); confirmAction.mockResolvedValue(true); window.localStorage.setItem("arrakis.settingsTab", "security"); });

  it("Re-enable posts to /api/settings/discord-oauth/enable with no body fields required", async () => {
    mockBackend({ discordOAuthDisabled: true });
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByText("Enable Discord Sign In"));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-oauth/enable", {}));
  });

  // #1789: Enable restarts the Console, so it asks first and cannot be re-armed mid-restart.
  it("Enable asks for confirmation and does nothing when it is declined", async () => {
    mockBackend({ discordOAuthDisabled: true });
    confirmAction.mockResolvedValue(false);
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByText("Enable Discord Sign In"));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][1]).toMatchObject({ title: "Enable Discord Sign In?", confirmLabel: "Enable" });
    // It says a restart is needed, not that one will happen at once: the restart window that
    // follows (#1786) lets the owner choose Later, so two prompts in a row must not contradict.
    expect(confirmAction.mock.calls[0][0]).toMatch(/needs a Console restart/);
    expect(confirmAction.mock.calls[0][0]).not.toMatch(/will restart/);
    // A restart alone does not end password sessions (they are persisted), so the text must not say everyone is signed out.
    expect(confirmAction.mock.calls[0][0]).not.toMatch(/signed out/i);
    // The restart helper rebuilds the image, so "about a minute" holds for a cached build only.
    expect(confirmAction.mock.calls[0][0]).toMatch(/unavailable while it restarts, usually about a minute, longer if it has to rebuild/);
    expect(confirmAction.mock.calls[0][0]).not.toMatch(/unavailable for about a minute/);
    expect(mockPost).not.toHaveBeenCalledWith("/api/settings/discord-oauth/enable", expect.anything());
    expect(vi.mocked(offerConsoleRestart)).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Enable Discord Sign In" })).not.toBeDisabled();
  });

  it("Enable stays disarmed after a good save while the page waits to reload", async () => {
    mockBackend({ discordOAuthDisabled: true });
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByText("Enable Discord Sign In"));
    await waitFor(() => expect(vi.mocked(offerConsoleRestart)).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Enabling..." })).toBeDisabled());
  });

  it("Enable stays disarmed when the restart is postponed with Later, and says it is saved", async () => {
    mockBackend({ discordOAuthDisabled: true });
    mockPost.mockResolvedValue({ ok: true, restartToken: "tok" } as never);
    vi.mocked(offerConsoleRestart).mockResolvedValueOnce("later");
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByText("Enable Discord Sign In"));
    await screen.findByText(/Saved\. Restart The Console To Apply It/i);
    expect(screen.getByRole("button", { name: "Enabling..." })).toBeDisabled();
    expect(vi.mocked(offerConsoleRestart).mock.calls[0][1]).toMatchObject({ reason: "Discord sign in was enabled", restartToken: "tok" });
  });

  it("Enable is armed again after a failed save", async () => {
    mockBackend({ discordOAuthDisabled: true });
    mockPost.mockRejectedValue(new Error("boom"));
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByText("Enable Discord Sign In"));
    await screen.findByText(/Enable Failed/);
    expect(screen.getByRole("button", { name: "Enable Discord Sign In" })).not.toBeDisabled();
  });

  it("Remove sits below a separator, and its toggle is disabled while Enable is running", async () => {
    mockBackend({ discordOAuthDisabled: true });
    mockPost.mockResolvedValue({ ok: true } as never);
    const { container } = render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    const enable = await screen.findByRole("button", { name: "Enable Discord Sign In" });
    const separator = container.querySelector(".settings-discord-remove-separator");
    const remove = screen.getByRole("button", { name: "Remove Discord Connection" });
    expect(separator).toBeTruthy();
    expect(enable.compareDocumentPosition(separator as Element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((separator as Element).compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(remove).not.toBeDisabled();
    fireEvent.click(enable);
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove Discord Connection" })).toBeDisabled());
  });

  it("Forget stays disabled until \"forget\" is typed exactly, and requires a password", async () => {
    mockBackend({ discordOAuthDisabled: true });
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByText("Remove Discord Connection"));
    const forgetButton = screen.getByRole("button", { name: "Remove Discord Connection" });
    expect(forgetButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/type.*forget.*to confirm/i), { target: { value: "not quite" } });
    expect(forgetButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/type.*forget.*to confirm/i), { target: { value: "forget" } });
    expect(forgetButton).toBeDisabled(); // still needs a password

    fireEvent.change(screen.getByLabelText(/Current Console Password/i), { target: { value: "the-password" } });
    expect(forgetButton).not.toBeDisabled();
  });

  it("Forget posts the typed-confirmed password to /api/settings/discord-oauth/forget", async () => {
    mockBackend({ discordOAuthDisabled: true });
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByText("Remove Discord Connection"));
    fireEvent.change(screen.getByLabelText(/type.*forget.*to confirm/i), { target: { value: "forget" } });
    fireEvent.change(screen.getByLabelText(/Current Console Password/i), { target: { value: "the-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove Discord Connection" }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-oauth/forget", { currentPassword: "the-password" }));
  });

  it("Disable Discord Sign In (active state) shows a danger confirmation before posting, and is disabled until a password is entered", async () => {
    mockBackend({ discordOAuthConfigured: true });
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    await screen.findByTestId("discord-setup-wizard-stub"); // Discord is primary/open by default
    fireEvent.click(screen.getByText("Disable Discord Sign In"));
    const disableButtons = screen.getAllByText("Disable Discord Sign In");
    const submitButton = disableButtons[disableButtons.length - 1];
    expect(submitButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Current Console Password/i), { target: { value: "the-password" } });
    expect(submitButton).not.toBeDisabled();

    fireEvent.click(submitButton);
    await waitFor(() => expect(confirmAction).toHaveBeenCalled());
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-oauth/disable", { currentPassword: "the-password" }));
  });
});

describe("SettingsPanel: zero-2FA guard UI (#676 §7)", () => {
  beforeEach(() => { vi.clearAllMocks(); confirmAction.mockResolvedValue(true); window.localStorage.setItem("arrakis.settingsTab", "security"); });

  async function openTwoFactorDisable() {
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText("Expand Two Factor Authentication"));
    fireEvent.change(screen.getByPlaceholderText("Your login password"), { target: { value: "the-password" } });
    fireEvent.change(screen.getByPlaceholderText("Current 6-digit code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Disable Two Factor Authentication" }));
  }

  it("a 409 zeroFactorWarning response shows the inline warning with an override, not a plain failure toast", async () => {
    mockBackend({ discordOAuthConfigured: true }, { enrolled: true });
    mockPostForResult.mockResolvedValue({ status: 409, body: { zeroFactorWarning: true, error: "no other factor" } });
    await openTwoFactorDisable();

    expect(await screen.findByText(/no two-factor authentication anywhere/i)).toBeTruthy();
    expect(screen.getByText("Disable anyway")).toBeTruthy();
    expect(screen.queryByText("Disable Failed")).toBeNull();
  });

  it("\"Disable anyway\" resubmits with acknowledgeNoOtherFactor:true", async () => {
    mockBackend({ discordOAuthConfigured: true }, { enrolled: true });
    mockPostForResult.mockResolvedValueOnce({ status: 409, body: { zeroFactorWarning: true } });
    mockPostForResult.mockResolvedValueOnce({ status: 200, body: { ok: true, sessionsRevoked: 0 } });
    await openTwoFactorDisable();
    await screen.findByText("Disable anyway");

    fireEvent.click(screen.getByText("Disable anyway"));

    await waitFor(() => expect(mockPostForResult).toHaveBeenCalledWith("/api/auth/2fa/disable", expect.objectContaining({ acknowledgeNoOtherFactor: true })));
  });

  it("\"Disable anyway\" needs the shared password and code, so it cannot outlive them", async () => {
    mockBackend({ discordOAuthConfigured: true }, { enrolled: true });
    mockPostForResult.mockResolvedValue({ status: 409, body: { zeroFactorWarning: true } });
    await openTwoFactorDisable();
    const anyway = await screen.findByRole("button", { name: "Disable anyway" });
    expect((anyway as HTMLButtonElement).disabled).toBe(false);

    fireEvent.change(screen.getByPlaceholderText("Current 6-digit code"), { target: { value: "" } });
    expect((screen.getByRole("button", { name: "Disable anyway" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("starting Regenerate closes the zero-factor warning", async () => {
    mockBackend({ discordOAuthConfigured: true }, { enrolled: true });
    mockPostForResult.mockResolvedValue({ status: 409, body: { zeroFactorWarning: true } });
    mockPost.mockResolvedValue({ ok: true, recoveryCodes: ["aaaa-bbbb"] } as never);
    await openTwoFactorDisable();
    await screen.findByRole("button", { name: "Disable anyway" });

    fireEvent.click(screen.getByRole("button", { name: "Regenerate Recovery Codes" }));

    await waitFor(() => expect(screen.queryByText("Disable anyway")).toBeNull());
  });

  it("no warning when the response is a plain success (Discord not configured, or its MFA already covers this tier)", async () => {
    mockBackend({}, { enrolled: true });
    mockPostForResult.mockResolvedValue({ status: 200, body: { ok: true, sessionsRevoked: 0 } });
    await openTwoFactorDisable();

    await waitFor(() => expect(screen.queryByText(/no two-factor authentication anywhere/i)).toBeNull());
  });
});

describe("SettingsPanel: contextual copy for a Discord-authenticated session (#676 §8)", () => {
  beforeEach(() => { vi.clearAllMocks(); confirmAction.mockResolvedValue(true); window.localStorage.setItem("arrakis.settingsTab", "security"); });

  it("shows where to find the admin password on the Enable-TOTP form when the acting session is Discord-authenticated", async () => {
    mockApi.mockImplementation((path: string) => {
      if (path === "/api/auth/me") return Promise.resolve({ secondFactorEnrolled: false, user: { id: "222222222222222222" } } as never);
      if (path === "/api/settings") return Promise.resolve({ config: { consoleTotpEnabled: true }, publicDirectory: {}, serverConfig: {} } as never);
      return Promise.reject(new Error(`unexpected api call: ${path}`));
    });
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText("Expand Two Factor Authentication"));
    expect(await screen.findByText(/runtime\/secrets\/admin-web-password\.txt/i)).toBeTruthy();
  });

  it("does not show that copy for a plain password session", async () => {
    mockBackend({ consoleTotpEnabled: true });
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText("Expand Two Factor Authentication"));
    await screen.findByText("Enable 2FA");
    expect(screen.queryByText(/runtime\/secrets\/admin-web-password\.txt/i)).toBeNull();
  });
});

describe("SettingsPanel: Discord changes use the shared restart window (#1786)", () => {
  beforeEach(() => { vi.clearAllMocks(); confirmAction.mockResolvedValue(true); window.localStorage.setItem("arrakis.settingsTab", "security"); });

  it("Disable hands the saved restart token to the restart window, and a Later shows it is saved", async () => {
    mockBackend({ discordOAuthConfigured: true });
    mockPost.mockResolvedValue({ ok: true, restartRequired: true, restartToken: "disable-token" } as never);
    vi.mocked(offerConsoleRestart).mockResolvedValueOnce("later");
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByText("Disable Discord Sign In"));
    fireEvent.change(screen.getByLabelText("Current Console Password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Disable Discord Sign In" }));
    await screen.findByText(/Saved\. Restart The Console To Apply It/i);
    const [, options] = vi.mocked(offerConsoleRestart).mock.calls[0];
    expect(options).toMatchObject({ reason: "Discord sign in was disabled", restartToken: "disable-token" });
    expect(vi.mocked(offerConsoleRestart).mock.calls[0][0]({ discordOAuthDisabled: true })).toBe(true);
  });

  it("Forget hands the saved restart token to the restart window", async () => {
    mockBackend({ discordOAuthDisabled: true });
    mockPost.mockResolvedValue({ ok: true, restartRequired: true, restartToken: "forget-token" } as never);
    render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={confirmAction} onTotpEnrollmentStarted={vi.fn()} />);
    fireEvent.click(await screen.findByText("Remove Discord Connection"));
    fireEvent.change(screen.getByLabelText("Current Console Password"), { target: { value: "pw" } });
    fireEvent.change(screen.getByLabelText(/type.*forget.*to confirm/i), { target: { value: "forget" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove Discord Connection" }));
    await waitFor(() => expect(vi.mocked(offerConsoleRestart)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(offerConsoleRestart).mock.calls[0][1]).toMatchObject({ reason: "The Discord connection was removed", restartToken: "forget-token" });
  });
});
