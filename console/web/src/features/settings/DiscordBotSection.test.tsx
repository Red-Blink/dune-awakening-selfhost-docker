import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { api, post } from "../../api/client";
import { DiscordBotSection } from "./DiscordBotSection";

vi.mock("../../api/client", () => ({
  api: vi.fn(),
  post: vi.fn(),
}));

const exampleValue1 = crypto.randomUUID();
const exampleValue2 = crypto.randomUUID();
const mockApi = vi.mocked(api);
const mockPost = vi.mocked(post);
const EMPTY_ROLES = { player: [], moderator: [], admin: [] };

describe("DiscordBotSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("restores public role drafts after reopening without storing credentials", async () => {
    window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: 1, player: "222222222222222222", moderator: "", admin: "" }));
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    const view = render(<DiscordBotSection />);
    await screen.findByRole("heading", { name: "Access Roles" });
    expect(screen.getByLabelText(/Player Role ID/i)).toHaveValue("222222222222222222");
    fireEvent.change(screen.getByLabelText(/Moderator Role ID/i), { target: { value: "333333333333333333" } });
    view.unmount();
    render(<DiscordBotSection />);
    await screen.findByRole("heading", { name: "Access Roles" });
    expect(screen.getByLabelText(/Moderator Role ID/i)).toHaveValue("333333333333333333");
    expect(window.localStorage.getItem("dune-console:bot-setup-draft")).not.toMatch(/token|secret|password/i);
  });

  it("restores the Enable Bot step from a saved draft", async () => {
    window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: 2, player: "", moderator: "", admin: "" }));
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    expect(await screen.findByRole("button", { name: /Enable Bot/i })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Access Roles" })).toBeNull();
  });

  it("ignores a draft saved by the older three-step wizard", async () => {
    window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: 2, choice: "self-hosted", player: "222222222222222222", moderator: "", admin: "" }));
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    expect(await screen.findByRole("heading", { name: "Access Roles" })).toBeInTheDocument();
    expect(screen.getByLabelText(/Player Role ID/i)).toHaveValue("");
  });

  it("ignores malformed saved setup data", async () => {
    window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: 2, player: { invalid: true } }));
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    expect(await screen.findByRole("heading", { name: "Access Roles" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
  });

  it("renders the Disabled state's two-step wizard starting at Access Roles, with no Enable button yet and no hosting picker", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByRole("heading", { name: "Access Roles" });
    const progress = screen.getByRole("list", { name: "Bot Setup Progress" });
    expect(progress.querySelectorAll("li")).toHaveLength(2);
    expect(screen.getByLabelText(/Player role ID \(optional\)/i)).toBeInTheDocument();
    // The Enable button lives on step 2, not step 1.
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
    expect(screen.queryByRole("group", { name: "Bot Hosting" })).toBeNull();
    expect(screen.queryByText(/Which are you using/i)).toBeNull();
  });

  it("moves from Access Roles to Enable Bot and back, keeping the typed role IDs", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.change(screen.getByLabelText(/Player Role ID/i), { target: { value: "444444444444444444" } });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    await screen.findByRole("button", { name: /Enable Bot/i });
    fireEvent.click(screen.getByRole("button", { name: /^Back$/i }));
    await screen.findByRole("heading", { name: "Access Roles" });
    expect(screen.getByLabelText(/Player Role ID/i)).toHaveValue("444444444444444444");
  });

  it("renders the Enabled state directly, with existing role IDs populated, when the adapter is already configured -- never a false Disabled", async () => {
    mockApi.mockResolvedValue({
      enabled: true,
      roleIds: { player: ["111111111111111111"], moderator: [], admin: [] },
      tokenConfigured: true
    } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    // The Disabled-phase-only "Enable Bot" action must never appear once
    // genuinely enabled -- that's the guarantee this test exists for.
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
    expect(screen.getByDisplayValue("111111111111111111")).toBeInTheDocument();
  });

  it("shows the Console URL and token hand-off for the bot once enabled", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    expect(screen.getByRole("heading", { name: "Connect Your Bot" })).toBeInTheDocument();
    expect(screen.getByLabelText(/Console URL/i)).toHaveValue(window.location.origin);
    expect(screen.queryByRole("group", { name: "Bot Hosting" })).toBeNull();
  });

  it("shows a disambiguating note distinguishing this section from Discord OAuth", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Manage Discord bot commands, notifications and access to in-game data/i);
  });

  it("regenerating the token shows a real confirm dialog before calling the API, and never launches a recreate (no /enable call)", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate Token/i }));
    await screen.findByText(/cannot be undone/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate$/i }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/regenerate-token", {}));
    expect(mockPost).not.toHaveBeenCalledWith("/api/settings/discord-bot/enable", expect.anything());
  });

  it("shows a Retry action (not a permanent stuck loading screen) when the initial settings fetch fails", async () => {
    mockApi.mockRejectedValue(new Error("network down"));
    render(<DiscordBotSection />);
    await screen.findByText(/Could not load Discord Bot settings/i);
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
  });

  // The error region must carry accessible-alert markup -- otherwise a
  // screen reader user is never told this error appeared.
  it("marks the initial-load failure as an accessible alert (screen readers must be told it appeared)", async () => {
    mockApi.mockRejectedValue(new Error("network down"));
    render(<DiscordBotSection />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Could not load Discord Bot settings/i);
  });

  it("points the OAuth disambiguation note in the correct direction", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Manage Discord bot commands, notifications and access to in-game data/i);
    expect(screen.queryByText(/see discord oauth below/i)).toBeNull();
  });

  it("asks for confirmation before Save Roles applies the change", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
    mockPost.mockResolvedValue({ ok: true } as never);

    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Save Roles/i }));
    await screen.findByText(/This takes effect immediately/i);
    expect(mockPost).not.toHaveBeenCalledWith("/api/settings/discord-bot/role-ids", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/role-ids", expect.anything()));
    // Save Roles must call updateRoleIds (/role-ids), never enable
    // (/enable) -- sharing the enable path here would silently rotate the
    // live token on every role-ID edit (see updateDiscordBotRoleIds()'s own
    // comment in adapterSettings.js for why these are deliberately separate
    // functions/routes).
    expect(mockPost).not.toHaveBeenCalledWith("/api/settings/discord-bot/enable", expect.anything());
  });

  it("sends only the three role ID fields when Save Roles is confirmed", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: ["111111111111111111"], moderator: [], admin: [] }, tokenConfigured: true } as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Save Roles/i }));
    await screen.findByText(/This takes effect immediately/i);
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/role-ids", {
      playerRoleIds: "111111111111111111",
      moderatorRoleIds: "",
      adminRoleIds: ""
    }));
  });

  it("disables the Enable button while its confirm dialog is open, guarding against a rapid double-click", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));

    const enableButton = await screen.findByRole("button", { name: /Enable Bot/i });
    fireEvent.click(enableButton);
    await screen.findByText(/This lets the configured Discord roles/i);
    expect(enableButton).toBeDisabled();
  });

  it("disables Save Roles and Regenerate Token while one action's confirm dialog is open", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    const saveButton = screen.getByRole("button", { name: /Save Roles/i });
    const regenButton = screen.getByRole("button", { name: /Regenerate Token/i });
    fireEvent.click(saveButton);
    await screen.findByText(/This takes effect immediately/i);
    expect(saveButton).toBeDisabled();
    expect(regenButton).toBeDisabled();
    for (const role of ["Player", "Moderator", "Admin"]) {
      expect(screen.getByLabelText(new RegExp(role + " Role ID", "i"))).toBeDisabled();
    }
  });

  it("re-enables the trigger button after the confirm dialog is cancelled", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));

    const enableButton = await screen.findByRole("button", { name: /Enable Bot/i });
    fireEvent.click(enableButton);
    await screen.findByText(/This lets the configured Discord roles/i);
    expect(enableButton).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/i }));
    await waitFor(() => expect(enableButton).not.toBeDisabled());
    // Cancelling the confirm dialog must never reach /enable.
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("offers a Copy button for the one-time revealed token", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue1 } as never);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate Token/i }));
    await screen.findByText(/cannot be undone/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate$/i }));
    await screen.findByDisplayValue(exampleValue1);

    fireEvent.click(screen.getByRole("button", { name: /^Copy$/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(exampleValue1));
  });

  it("reveals the token immediately after confirming Enable, sending only the role IDs", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    mockPost.mockResolvedValue({ token: exampleValue2 } as never);
    render(<DiscordBotSection />);
    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Enable Bot/i }));
    await screen.findByText(/This lets the configured Discord roles/i);
    fireEvent.click(await screen.findByRole("button", { name: /^Enable$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/enable", {
      playerRoleIds: "",
      moderatorRoleIds: "",
      adminRoleIds: ""
    }));
    expect(await screen.findByDisplayValue(exampleValue2)).toBeInTheDocument();
  });

  // Disable gives the operator a way back to "never configured" after
  // Enable/Save Roles/Regenerate Token.
  it("shows a real confirm dialog before disabling, and does not call /disable until confirmed", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Disable Bot/i }));
    await screen.findByText(/you'll go through setup again to re-enable it/i);
    expect(mockPost).not.toHaveBeenCalledWith("/api/settings/discord-bot/disable", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/i }));
    await waitFor(() => expect(screen.queryByText(/you'll go through setup again to re-enable it/i)).toBeNull());
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("disabling applies immediately and lands back on a fresh wizard", async () => {
    mockApi
      .mockResolvedValueOnce({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never)
      .mockResolvedValue({ enabled: false, roleIds: EMPTY_ROLES, tokenConfigured: false } as never);
    mockPost.mockResolvedValue({ ok: true } as never);

    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Disable Bot/i }));
    await screen.findByText(/you'll go through setup again to re-enable it/i);
    fireEvent.click(screen.getByRole("button", { name: /^Disable$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/disable", {}));

    await waitFor(() => expect(screen.getByRole("heading", { name: "Access Roles" })).toBeInTheDocument(), { timeout: 5000 });
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
  });

  it("the Disable Bot confirm text names only the token and role mappings", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Disable Bot/i }));
    const message = await screen.findByText(/you'll go through setup again to re-enable it/i);
    expect(message).toHaveTextContent("This invalidates the current adapter token and clears your saved role mappings.");
  });

  describe("error alert placement", () => {
    let scrollIntoView: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView as never;
    });
    afterEach(() => {
      delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
    });

    it("scrolls the alert into view and focuses it when Regenerate Token fails", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
      mockPost.mockRejectedValue(new Error("Regeneration failed."));
      render(<DiscordBotSection />);
      await screen.findByText(/Enabled/i);
      fireEvent.click(screen.getByRole("button", { name: /Regenerate Token/i }));
      await screen.findByText(/cannot be undone/i);
      fireEvent.click(screen.getByRole("button", { name: /Regenerate$/i }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Regeneration failed.");
      await waitFor(() => expect(document.activeElement).toBe(alert));
      expect(scrollIntoView.mock.instances).toContain(alert);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    });

    it("announces a failed first load but leaves focus and scroll alone", async () => {
      mockApi.mockRejectedValue(new Error("down"));
      render(<DiscordBotSection />);
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Could not load Discord Bot settings.");
      expect(document.activeElement).not.toBe(alert);
      expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it("shows no alert and scrolls nothing when there is no error", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
      render(<DiscordBotSection />);
      await screen.findByRole("button", { name: /^Save Roles$/i });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(scrollIntoView).not.toHaveBeenCalled();
    });
  });

  // Save Roles must give a visible result.
  describe("Save Roles result", () => {
    async function saveRoles() {
      fireEvent.click(screen.getByRole("button", { name: /^Save Roles$/i }));
      await screen.findByText(/This takes effect immediately/i);
      fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    }

    it("shows a status after a successful save and clears it when a role field is edited", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: ["1"], moderator: [], admin: [] }, tokenConfigured: true } as never);
      mockPost.mockResolvedValue({ ok: true } as never);
      render(<DiscordBotSection />);
      await screen.findByLabelText(/Player Role ID/i);
      expect(screen.queryByText("Roles saved.")).toBeNull();

      await saveRoles();
      const status = await screen.findByText("Roles saved.");
      expect(status).toHaveAttribute("role", "status");

      fireEvent.change(screen.getByLabelText(/Moderator Role ID/i), { target: { value: "2" } });
      expect(screen.queryByText("Roles saved.")).toBeNull();
    });

    it("drops the old status when Regenerate Token starts, so it does not sit next to an unrelated result", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: ["1"], moderator: [], admin: [] }, tokenConfigured: true } as never);
      mockPost.mockResolvedValue({ ok: true } as never);
      render(<DiscordBotSection />);
      await screen.findByLabelText(/Player Role ID/i);
      await saveRoles();
      await screen.findByText("Roles saved.");

      fireEvent.click(screen.getByRole("button", { name: /^Regenerate Token$/i }));
      await waitFor(() => expect(screen.queryByText("Roles saved.")).toBeNull());
    });

    it("shows no success status when the save fails", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
      mockPost.mockRejectedValue(new Error("Role IDs must be numbers."));
      render(<DiscordBotSection />);
      await screen.findByLabelText(/Player Role ID/i);

      await saveRoles();
      await screen.findByRole("alert");
      expect(screen.queryByText("Roles saved.")).toBeNull();
    });
  });

  describe("status line", () => {
    it("shows the Enabled state as a status pill like the other settings sections", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: EMPTY_ROLES, tokenConfigured: true } as never);
      render(<DiscordBotSection />);
      const pill = await screen.findByText("Enabled");
      expect(pill).toHaveClass("badge", "badge-pass");
    });
  });
});
