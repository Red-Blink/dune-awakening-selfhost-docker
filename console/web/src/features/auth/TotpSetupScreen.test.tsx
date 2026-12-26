import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TotpSetupScreen } from "./TotpSetupScreen";
import { post, setCsrfToken } from "../../api/client";

vi.mock("../../api/client", () => ({ post: vi.fn(), setCsrfToken: vi.fn() }));

const SETUP_RESPONSE = { secret: "A".repeat(16), otpauthUri: "otpauth://totp/x", qrCodeDataUri: "data:image/png;base64,AA==" };

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderReadyScreen(onComplete = vi.fn(), onCancel = vi.fn()) {
  vi.mocked(post).mockResolvedValueOnce(SETUP_RESPONSE);
  render(<TotpSetupScreen mode="enroll" onComplete={onComplete} onCancel={onCancel} />);
  await screen.findByAltText(/authenticator qr code/i);
  return { onComplete, onCancel };
}

async function submitCode(value: string) {
  const codeInput = screen.getByPlaceholderText("6-digit code");
  fireEvent.change(codeInput, { target: { value } });
  fireEvent.submit(codeInput.closest("form")!);
}

describe("TotpSetupScreen", () => {
  it("keeps enrollment in a dialog and completes with a verified session after saving recovery codes", async () => {
    const onComplete = vi.fn();
    vi.mocked(post).mockResolvedValueOnce(SETUP_RESPONSE);
    render(<TotpSetupScreen mode="enroll" presentation="dialog" onComplete={onComplete} onCancel={vi.fn()} />);
    await screen.findByAltText(/authenticator qr code/i);
    expect(screen.getByText("Replace any authenticator entry from an earlier setup attempt with the QR code shown here.")).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Enable 2FA" })).toBeVisible();
    vi.mocked(post).mockRejectedValueOnce(new Error("That code was not accepted."));
    await submitCode("000000");
    await screen.findByText("That code was not accepted.");
    expect(screen.getByRole("dialog")).toBeVisible();
    vi.mocked(post).mockResolvedValueOnce({ authenticated: true, csrfToken: "rotated", recoveryCodes: ["test-recovery-code"] });
    await submitCode("123456");
    const done = await screen.findByRole("button", { name: "Done" });
    expect(done).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Cancel 2FA setup" })).toBeNull();
    fireEvent.click(screen.getByLabelText(/i have saved these codes/i));
    fireEvent.click(done);
    expect(setCsrfToken).toHaveBeenCalledWith("rotated");
    expect(onComplete).toHaveBeenCalledWith(true);
  });

  it("cancels the restricted enrollment and resumes Settings with a rotated session", async () => {
    const onCancel = vi.fn();
    vi.mocked(post).mockResolvedValueOnce(SETUP_RESPONSE);
    render(<TotpSetupScreen mode="enroll" presentation="dialog" onComplete={vi.fn()} onCancel={onCancel} />);
    await screen.findByAltText(/authenticator qr code/i);
    vi.mocked(post).mockResolvedValueOnce({ authenticated: true, csrfToken: "cancel-rotated" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledWith(true));
    expect(post).toHaveBeenLastCalledWith("/api/auth/2fa/cancel");
    expect(setCsrfToken).toHaveBeenCalledWith("cancel-rotated");
  });

  it("calls /api/auth/2fa/setup on mount and shows the QR + manual secret", async () => {
    await renderReadyScreen();
    expect(screen.getByText("AAAAAAAAAAAAAAAA")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("/api/auth/2fa/setup");
  });

  it("shows the confirm error but keeps the QR/secret visible, so a mistyped code doesn't lose setup state", async () => {
    await renderReadyScreen();
    vi.mocked(post).mockRejectedValueOnce(new Error("That code was not accepted. Check your device's clock and enter the current code."));

    await submitCode("000000");

    await waitFor(() => {
      expect(screen.getByText(/that code was not accepted/i)).toBeInTheDocument();
    });
    expect(screen.getByAltText(/authenticator qr code/i)).toBeInTheDocument();
    expect(screen.getByText("AAAAAAAAAAAAAAAA")).toBeInTheDocument();
  });

  it("shows clock-skew guidance after 3 consecutive failed confirm attempts", async () => {
    await renderReadyScreen();
    vi.mocked(post).mockRejectedValue(new Error("That code was not accepted."));

    await submitCode("111111");
    await waitFor(() => expect(screen.getByText(/that code was not accepted/i)).toBeInTheDocument());
    expect(screen.queryByText(/clock/i)).not.toBeInTheDocument();

    await submitCode("222222");
    await waitFor(() => expect(screen.getByText(/that code was not accepted/i)).toBeInTheDocument());
    expect(screen.queryByText(/clock/i)).not.toBeInTheDocument();

    await submitCode("333333");
    await waitFor(() => {
      expect(screen.getByText(/clock being out of sync/i)).toBeInTheDocument();
    });
  });

  it("keeps the server's own message for a rate limit after earlier wrong codes, not the clock-skew text", async () => {
    await renderReadyScreen();
    vi.mocked(post).mockRejectedValueOnce(Object.assign(new Error("wrong"), { status: 401 }));
    await submitCode("111111");
    await waitFor(() => expect(screen.getByText("wrong")).toBeInTheDocument());
    vi.mocked(post).mockRejectedValueOnce(Object.assign(new Error("wrong again"), { status: 401 }));
    await submitCode("222222");
    await waitFor(() => expect(screen.getByText("wrong again")).toBeInTheDocument());

    vi.mocked(post).mockRejectedValueOnce(Object.assign(new Error("Too many attempts. Try again in 15 minutes."), { status: 429 }));
    await submitCode("333333");
    await waitFor(() => expect(screen.getByText("Too many attempts. Try again in 15 minutes.")).toBeInTheDocument());
    expect(screen.queryByText(/clock/i)).not.toBeInTheDocument();
  });

  it("keeps the Sign In Again button for a session error after earlier wrong codes", async () => {
    vi.mocked(post).mockResolvedValueOnce(SETUP_RESPONSE);
    render(<TotpSetupScreen mode="enroll" presentation="dialog" onComplete={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByAltText(/authenticator qr code/i);
    for (const code of ["111111", "222222"]) {
      vi.mocked(post).mockRejectedValueOnce(Object.assign(new Error("That code was not accepted."), { status: 401 }));
      await submitCode(code);
      await waitFor(() => expect(screen.getByText(/that code was not accepted/i)).toBeInTheDocument());
    }
    vi.mocked(post).mockRejectedValueOnce(Object.assign(new Error("Two-factor is already set up. Sign in again."), { status: 409 }));
    await submitCode("333333");
    await waitFor(() => expect(screen.getByText(/already set up/i)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Sign In Again" })).toBeInTheDocument();
  });

  it("does not count a network failure as a wrong code", async () => {
    await renderReadyScreen();
    for (const code of ["111111", "222222", "333333"]) {
      vi.mocked(post).mockRejectedValueOnce(new TypeError("Failed to fetch"));
      await submitCode(code);
      await waitFor(() => expect(screen.getByText("Failed to fetch")).toBeInTheDocument());
    }
    expect(screen.queryByText(/clock/i)).not.toBeInTheDocument();
  });

  it("resets the failure count after a successful confirm (no lingering clock-skew state)", async () => {
    await renderReadyScreen();
    vi.mocked(post).mockRejectedValueOnce(new Error("wrong"));
    await submitCode("000000");
    await waitFor(() => expect(screen.getByText("wrong")).toBeInTheDocument());

    vi.mocked(post).mockResolvedValueOnce({ enrolled: true, recoveryCodes: Array.from({ length: 10 }, (_, i) => `code-${i}`) });
    await submitCode("444444");

    await waitFor(() => {
      expect(screen.getByText("Save your recovery codes")).toBeInTheDocument();
    });
  });

  it("shows all 10 recovery codes once confirm succeeds, disables Continue until acknowledged, then calls onComplete", async () => {
    const { onComplete } = await renderReadyScreen();
    const codes = Array.from({ length: 10 }, (_, i) => `aaaa-bbbb-cccc-dddd-${String(i).padStart(2, "0")}`);
    vi.mocked(post).mockResolvedValueOnce({ enrolled: true, recoveryCodes: codes });

    await submitCode("123456");

    await waitFor(() => {
      expect(screen.getByText("Save your recovery codes")).toBeInTheDocument();
    });
    for (const code of codes) expect(screen.getByText(code)).toBeInTheDocument();

    const continueButton = screen.getByText("Continue to sign in") as HTMLButtonElement;
    expect(continueButton.disabled).toBe(true);

    fireEvent.click(screen.getByLabelText(/i have saved these codes/i));
    expect(continueButton.disabled).toBe(false);

    fireEvent.click(continueButton);
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it("calls onCancel from the 'Back to sign in' escape hatch", async () => {
    const { onCancel } = await renderReadyScreen();
    fireEvent.click(screen.getByText(/back to sign in/i));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("shows resetup-specific copy in resetup mode", async () => {
    vi.mocked(post).mockResolvedValueOnce(SETUP_RESPONSE);
    render(<TotpSetupScreen mode="resetup" onComplete={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByAltText(/authenticator qr code/i);
    expect(screen.getByText(/no longer work/i)).toBeInTheDocument();
  });

  it("warns on the re-setup screen, before signing out, how to come back", async () => {
    vi.mocked(post).mockResolvedValueOnce(SETUP_RESPONSE);
    render(<TotpSetupScreen mode="resetup" onComplete={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByAltText(/authenticator qr code/i);
    expect(screen.getByRole("note")).toHaveTextContent(/signing out now leaves the reset unfinished.*same recovery code/i);
  });

  it("shows no sign-out warning during first-time enrollment", async () => {
    await renderReadyScreen();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("announces a rejected code to screen readers", async () => {
    await renderReadyScreen();
    vi.mocked(post).mockRejectedValueOnce(new Error("That code was not accepted."));
    await submitCode("000000");
    expect(await screen.findByRole("alert")).toHaveTextContent("That code was not accepted.");
  });

  it("closes the setup dialog on Escape, from the code field", async () => {
    const onCancel = vi.fn();
    vi.mocked(post).mockResolvedValueOnce(SETUP_RESPONSE);
    render(<TotpSetupScreen mode="enroll" presentation="dialog" onComplete={vi.fn()} onCancel={onCancel} />);
    await screen.findByAltText(/authenticator qr code/i);
    vi.mocked(post).mockResolvedValueOnce({ csrfToken: "rotated" });
    fireEvent.keyDown(screen.getByPlaceholderText("6-digit code"), { key: "Escape" });
    await waitFor(() => expect(onCancel).toHaveBeenCalledWith(true));
    expect(post).toHaveBeenLastCalledWith("/api/auth/2fa/cancel");
  });

  it("closes the setup dialog on Escape even when focus has left it", async () => {
    const onCancel = vi.fn();
    vi.mocked(post).mockResolvedValueOnce(SETUP_RESPONSE);
    render(<TotpSetupScreen mode="enroll" presentation="dialog" onComplete={vi.fn()} onCancel={onCancel} />);
    await screen.findByAltText(/authenticator qr code/i);
    vi.mocked(post).mockResolvedValueOnce({ csrfToken: "rotated" });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(onCancel).toHaveBeenCalledWith(true));
  });

  it("does not close the recovery-codes dialog on Escape", async () => {
    vi.mocked(post).mockClear();
    const onCancel = vi.fn();
    vi.mocked(post).mockResolvedValueOnce(SETUP_RESPONSE);
    render(<TotpSetupScreen mode="enroll" presentation="dialog" onComplete={vi.fn()} onCancel={onCancel} />);
    await screen.findByAltText(/authenticator qr code/i);
    vi.mocked(post).mockResolvedValueOnce({ authenticated: true, csrfToken: "rotated", recoveryCodes: ["aaaa-bbbb"] });
    await submitCode("123456");
    await screen.findByText("aaaa-bbbb");
    expect(screen.getByRole("dialog")).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalledWith("/api/auth/2fa/cancel");
    expect(screen.getByText("aaaa-bbbb")).toBeInTheDocument();
  });
});
