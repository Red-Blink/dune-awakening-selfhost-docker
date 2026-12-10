import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { api, post } from "../../api/client";
import { discordHostedBotApi } from "../../api/discordHostedBotApi";
// Deliberate cross-package import, as in discordHostedBotApi.test.ts: the
// connection tests run the REAL return page the console serves to the popup.
// @ts-expect-error -- plain JS module with no type declarations.
import { autoInviteCompletePage } from "../../../../api/src/integrations/discord/autoInvite.js";
import { DiscordBotSection } from "./DiscordBotSection";
import { setConsoleAccess } from "../../lib/consoleAccess";

vi.mock("../../api/client", () => ({
  api: vi.fn(),
  post: vi.fn(),
}));

const mockApi = vi.mocked(api);
const mockPost = vi.mocked(post);
const CONFIRMATION_POLL_KEY = "arrakis.discordAutoInviteConfirmationPoll";

// Final integration review (CRITICAL): seeds the owned-guilds list the way
// the REAL OAuth callback page now does -- via sessionStorage, under the
// exact key discordHostedBotApi.readOwnedGuilds() reads -- instead of the
// old, broken `window.__hostedBotOwnedGuilds__` property, which a real
// browser navigation would have already destroyed by the time this
// component mounts. See discordHostedBotApi.test.ts for the test that
// exercises the real hostedBotOAuthReturnPage() -> readOwnedGuilds()
// round trip across an actual navigation boundary.
function seedOwnedGuilds(guilds: Array<{ id: string; name: string; owner: true }>) {
  window.sessionStorage.setItem("hostedBotOwnedGuilds", JSON.stringify(guilds));
}

// An in-memory BroadcastChannel that delivers at once, so the tests can run
// with fake timers.
class TestChannel {
  static open = new Set<TestChannel>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) { TestChannel.open.add(this); }
  postMessage(data: unknown) {
    for (const other of TestChannel.open) {
      if (other !== this && other.name === this.name) other.onmessage?.(new MessageEvent("message", { data }));
    }
  }
  close() { TestChannel.open.delete(this); }
}

describe("DiscordBotSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    TestChannel.open.clear();
    vi.stubGlobal("BroadcastChannel", TestChannel);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("restores public role drafts and the current setup step after reopening without storing credentials", async () => {
    window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: 2, choice: "self-hosted", player: "222222222222222222", moderator: "", admin: "" }));
    mockApi.mockResolvedValue({ enabled: false, deploymentChoice: "self-hosted", roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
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

  it("ignores malformed saved setup data", async () => {
    window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: 2, choice: "self-hosted", player: { invalid: true } }));
    mockApi.mockResolvedValue({ enabled: false, deploymentChoice: null, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    expect(await screen.findByRole("button", { name: "Self Hosted" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Access Roles" })).toBeNull();
  });

  it("renders the Disabled state's wizard step 1 (hosted-or-self-hosted) before anything else, with no Enable button visible yet", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    // The Enable button now lives on wizard step 3, not step 1 -- it must
    // not exist at all yet, not merely be disabled, matching the real UAT
    // complaint this wizard exists to fix (asked for role IDs/enable before
    // any choice was even made).
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
  });

  it("shows each choice's guidance immediately, before either is picked, and advances to the role-IDs step once one is", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    // Usability finding: clicking Self Hosted used to show zero guidance
    // until well after Enable. Both explanations must be visible up front,
    // not gated behind a click.
    expect(screen.getByRole("button", { name: "Hosted Bot" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Self Hosted" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Self Hosted/i }));
    await screen.findByRole("heading", { name: "Access Roles" });
    expect(screen.getByLabelText(/Player role ID \(optional\)/i)).toBeInTheDocument();
  });

  // Usability finding: an earlier version of this wizard silently skipped
  // step 1 whenever a choice was already persisted from an earlier visit
  // -- the operator never saw the "which are you using" prompt at all on
  // a fresh page load, with no indication anywhere of which choice had
  // already been made for them. The wizard must now ALWAYS show step 1
  // first on a fresh mount, with no silent skip for any reason -- the
  // persisted choice only shows up as that button already being
  // highlighted, never as a skipped step.
  it("always shows step 1 first on a fresh mount, even when a choice was already persisted from an earlier visit -- with that choice already highlighted", async () => {
    window.localStorage.setItem("arrakis.discordAdapterChoice", "self-hosted");
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    expect(screen.getByRole("button", { name: /Self Hosted/i })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/Role mappings/i)).toBeNull();
  });

  // The "Setting up: X (Change)" indicator itself is still needed once the
  // operator actually reaches step 2 or 3 -- via normal navigation, not a
  // skip -- since a returning session could still lose track of which
  // choice they're mid-setup with (e.g. a Retry, which also now resets to
  // step 1 -- see the dedicated Retry test below -- so this covers the
  // plain forward-navigation case directly).
  it("shows a Setting up indicator once step 2 is actually reached via normal navigation", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /Self Hosted/i }));
    await screen.findByRole("heading", { name: "Access Roles" });
    expect(document.querySelector(".settings-wizard-current-choice")).toHaveTextContent("Self Hosted");
    expect(screen.getByText("Self Hosted")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Change$/i }));
    await screen.findByText(/Which are you using/i);
  });

  it("renders the Enabled state directly, with existing role IDs populated, when the adapter is already configured -- never a false Disabled (audit finding #7)", async () => {
    mockApi.mockResolvedValue({
      enabled: true,
      roleIds: { player: ["111111111111111111"], moderator: [], admin: [] },
      tokenConfigured: true
    } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    // The Disabled-phase-only "Enable Bot" action must
    // never appear once genuinely enabled -- that's the real finding #7
    // guarantee this test exists for. It no longer also asserts "Which are
    // you using?" is absent: the final integration review (Important #2)
    // deliberately made that hosted/self-hosted toggle render in the
    // Enabled phase too (wired to Save Roles), so an already-enabled
    // console has a way to set deploymentChoice retroactively -- see the
    // dedicated test for that below.
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
    expect(screen.getByDisplayValue("111111111111111111")).toBeInTheDocument();
  });

  // Final integration review (Important #2): an operator whose console was
  // already enabled before this branch shipped previously had NO UI to
  // ever set deploymentChoice server-side once past the Disabled phase --
  // the toggle only rendered there. Confirms it now renders in Enabled
  // too, and that picking "Hosted bot" there and saving persists it the
  // same way the Disabled-phase toggle already does (via
  // handleUpdateRoleIds' own deploymentChoice: choice payload).
  it("renders the hosted/self-hosted toggle in the Enabled phase too, and Save Roles persists a choice made there", async () => {
    mockApi.mockResolvedValue({
      enabled: true,
      roleIds: { player: [], moderator: [], admin: [] },
      tokenConfigured: true,
      deploymentChoice: null
    } as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    expect(screen.getByRole("group", { name: "Bot Hosting" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save Roles/i }));
    await screen.findByText(/This takes effect immediately/i);
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/settings/discord-bot/role-ids",
      expect.objectContaining({ deploymentChoice: "hosted" })
    ));
  });

  // Layer 3 audit finding (HIGH): clicking a choice button in the Enabled
  // phase used to only touch local state/localStorage -- the "Connect to
  // hosted bot" UI (gated on that same local `choice` value) appeared
  // immediately, well before deploymentChoice was actually saved server-
  // side (only Save Roles did that). An operator who clicked through in
  // that window hit a real 403 from /oauth/start's server-side gate, which
  // reads the real persisted value, not what the UI just showed. Confirms
  // the choice is now persisted immediately on click, with no separate
  // Save Roles step required first.
  it("persists the choice server-side immediately when picked in the Enabled phase, before Save Roles is ever clicked", async () => {
    mockApi.mockResolvedValue({
      enabled: true,
      roleIds: { player: [], moderator: [], admin: [] },
      tokenConfigured: true,
      deploymentChoice: null
    } as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);

    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/settings/discord-bot/choice",
      { deploymentChoice: "hosted" }
    ));
  });

  it("shows a disambiguating note distinguishing this section from Discord OAuth", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Manage Discord bot commands, notifications and access to in-game data/i);
  });

  it("regenerating the token shows a real confirm dialog before calling the API, and never launches a recreate (no /enable call)", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate Token/i }));
    await screen.findByText(/cannot be undone/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate$/i }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/regenerate-token", {}));
    expect(mockPost).not.toHaveBeenCalledWith("/api/settings/discord-bot/enable", expect.anything());
  });

  // Fix round 2 (final-review re-review, Priority 2): before this fix,
  // adapterSettings.js persisted the hosted-bot connection but never
  // cleared it, and this component's own refresh() only ever SET
  // connectedGuildName from the server, never cleared it back to null --
  // so regenerating the token (which invalidates the very adapter token
  // mentat's registration is keyed to) left "Connected to hosted bot for
  // X" showing forever, with the only button that could start a fresh
  // registration permanently hidden behind it. This drives the real
  // handleRegenerate() -> refresh() sequence with the backend's SECOND
  // response reporting the connection already cleared (matching what
  // regenerateDiscordBotToken()/clearHostedBotConnectedGuild() now do
  // server-side) and asserts the UI actually reflects that.
  it("regenerating the token clears a persisted hosted-bot connection and re-shows Authorize", async () => {
    mockApi
      .mockResolvedValueOnce({
        enabled: true,
        roleIds: { player: [], moderator: [], admin: [] },
        tokenConfigured: true,
        deploymentChoice: "hosted",
        hostedBotConnectedGuildId: "111111111111111111",
        hostedBotConnectedGuildName: "My Test Guild"
      } as never)
      .mockResolvedValueOnce({
        enabled: true,
        roleIds: { player: [], moderator: [], admin: [] },
        tokenConfigured: true,
        deploymentChoice: "hosted",
        hostedBotConnectedGuildId: null,
        hostedBotConnectedGuildName: null
      } as never);
    mockPost.mockResolvedValue({ ok: true, token: "new-token-value" } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Connected to hosted bot for My Test Guild/i);
    expect(screen.queryByRole("button", { name: /Authorize/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Regenerate Token/i }));
    await screen.findByText(/cannot be undone/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate$/i }));

    await waitFor(() => expect(screen.queryByText(/Connected to hosted bot for My Test Guild/i)).toBeNull());
    expect(screen.getByRole("button", { name: /Authorize/i })).toBeInTheDocument();
  });

  it("persists the hosted/self-hosted choice to localStorage so the hosted-bot connect affordance survives a reload (finding 1)", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    const { unmount } = render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /Hosted bot/i }));
    expect(window.localStorage.getItem("arrakis.discordAdapterChoice")).toBe("hosted");
    unmount();

    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    expect(screen.getByRole("button", { name: /Authorize/i })).toBeInTheDocument();
  });

  it("shows a Retry action (not a permanent stuck loading screen) when the initial settings fetch fails (finding 2)", async () => {
    mockApi.mockRejectedValue(new Error("network down"));
    render(<DiscordBotSection />);
    await screen.findByText(/Could not load Discord Bot settings/i);
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
  });

  // Maintainer review finding (upstream PR #215): the error region had no
  // accessible-alert markup at all -- a screen reader user was never told
  // this error appeared. `getByRole("alert")` only finds an element if it
  // genuinely carries `role="alert"` (or an implicit ARIA alert role), so
  // this fails if that markup regresses, unlike a plain text-content query.
  it("marks the initial-load failure as an accessible alert (screen readers must be told it appeared)", async () => {
    mockApi.mockRejectedValue(new Error("network down"));
    render(<DiscordBotSection />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Could not load Discord Bot settings/i);
  });

  it("points the OAuth disambiguation note in the correct direction (finding 6)", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Manage Discord bot commands, notifications and access to in-game data/i);
    expect(screen.queryByText(/see discord oauth below/i)).toBeNull();
  });

  it("asks for confirmation before Save Roles applies the change (finding 3)", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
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

  it("disables the Enable button while its confirm dialog is open, guarding against a rapid double-click (finding 5)", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /Self Hosted/i }));
    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));

    const enableButton = await screen.findByRole("button", { name: /Enable Bot/i });
    fireEvent.click(enableButton);
    await screen.findByText(/This lets the configured Discord roles/i);
    expect(enableButton).toBeDisabled();
  });

  it("disables Save Roles and Regenerate Token while one action's confirm dialog is open (finding 5)", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    const saveButton = screen.getByRole("button", { name: /Save Roles/i });
    const regenButton = screen.getByRole("button", { name: /Regenerate Token/i });
    fireEvent.click(saveButton);
    await screen.findByText(/This takes effect immediately/i);
    expect(saveButton).toBeDisabled();
    expect(regenButton).toBeDisabled();
  });

  it("re-enables the trigger button after the confirm dialog is cancelled (finding 5 cancel path)", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /Self Hosted/i }));
    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));

    const enableButton = await screen.findByRole("button", { name: /Enable Bot/i });
    fireEvent.click(enableButton);
    await screen.findByText(/This lets the configured Discord roles/i);
    expect(enableButton).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/i }));
    await waitFor(() => expect(enableButton).not.toBeDisabled());
    // Self Hosted's own choice-persist call (a legitimate side effect of
    // picking it earlier in this test) is expected -- cancelling the
    // confirm dialog must specifically never reach /enable.
    expect(mockPost).not.toHaveBeenCalledWith("/api/settings/discord-bot/enable", expect.anything());
  });

  it("offers a Copy button for the one-time revealed token (finding 7)", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
    mockPost.mockResolvedValue({ ok: true, token: "the-plaintext-token" } as never);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate Token/i }));
    await screen.findByText(/cannot be undone/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate$/i }));
    await screen.findByDisplayValue("the-plaintext-token");

    fireEvent.click(screen.getByRole("button", { name: /^Copy$/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("the-plaintext-token"));
  });

  // Usability finding: 3-step wizard redesign -- picking
  // "Hosted bot" now persists deploymentChoice AND silently mints the
  // adapter token immediately (no separate step-3 "Enable" click for the
  // hosted path at all -- step 3 is "Save & Restart" instead, see the
  // dedicated test below), so /oauth/start's gate and /register's
  // tokenConfigured precondition are both already satisfied by the time
  // step 1's "Add bot to Discord" content renders.
  it("persists the choice and silently mints the adapter token the moment Hosted bot is picked, with no restart or confirm dialog", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true, token: "abc" } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/choice", { deploymentChoice: "hosted" }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/settings/discord-bot/enable",
      expect.objectContaining({ deploymentChoice: "hosted", playerRoleIds: "", moderatorRoleIds: "", adminRoleIds: "" })
    ));
    // No confirm dialog and no restart countdown for this silent mint --
    // unlike step 3's own Enable/Save & Restart actions.
    expect(screen.queryByText(/will restart to apply this change/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Restart Now$/i })).toBeNull();
    await screen.findByText(/Add bot to Discord/i);
  });

  it("does not re-mint the token if Hosted bot is already configured (e.g. returning to step 1 via Change)", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/choice", { deploymentChoice: "hosted" }));
    await screen.findByText(/Add bot to Discord/i);
    expect(mockPost).not.toHaveBeenCalledWith("/api/settings/discord-bot/enable", expect.anything());
  });

  it("exposes wizard step 1's hosted/self-hosted buttons' initial unselected state to assistive tech via aria-pressed (finding 8)", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    // The wizard now advances off step 1 the moment a choice is picked, so
    // there's no "pressed" state to observe on these particular buttons
    // afterward -- confirmed unpressed here; the toggle that stays mounted
    // long enough to show a "true" transition is the Enabled-phase one,
    // covered by the test below.
    expect(screen.getByRole("button", { name: /Hosted bot/i })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: /Self Hosted/i })).toHaveAttribute("aria-pressed", "false");
  });

  it("exposes the Enabled-phase hosted/self-hosted toggle's selected state to assistive tech via aria-pressed (finding 8)", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: null } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    const hostedButton = screen.getByRole("button", { name: /^Hosted bot$/i });
    const selfHostedButton = screen.getByRole("button", { name: /Self Hosted/i });
    expect(hostedButton).toHaveAttribute("aria-pressed", "false");
    expect(selfHostedButton).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(hostedButton);
    expect(hostedButton).toHaveAttribute("aria-pressed", "true");
    expect(selfHostedButton).toHaveAttribute("aria-pressed", "false");
  });

  it("shows Authorize only when choice is hosted, never for self-hosted", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "self-hosted" } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    expect(screen.queryByRole("button", { name: /Authorize/i })).toBeNull();
  });

  it("clicking Authorize navigates to the OAuth start route after an explicit disclosure confirm", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
    const originalLocation = window.location;
    // @ts-expect-error -- test-only reassignment
    delete window.location;
    // @ts-expect-error -- test-only reassignment
    window.location = { ...originalLocation, href: "" };
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Authorize/i }));
    await screen.findByText(/independently verified/i);
    fireEvent.click(screen.getByRole("button", { name: /^Connect$/i }));
    await waitFor(() => expect(window.location.href).toBe("/api/integrations/discord/hosted-bot/oauth/start"));
    // @ts-expect-error -- test-only restoration, same reassignment pattern as above
    window.location = originalLocation;
  });

  it("renders the owned-guilds picker from sessionStorage on mount when present", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
    seedOwnedGuilds([{ id: "111111111111111111", name: "My Test Guild", owner: true }]);
    render(<DiscordBotSection />);
    await screen.findByText(/Which server is this for/i);
    expect(screen.getByText("My Test Guild")).toBeInTheDocument();
  });

  // discordHostedBotApi.readOwnedGuilds() (Task 7; renamed from
  // readOwnedGuildsFromWindow in the final integration review's CRITICAL
  // fix) deletes the sessionStorage key as a side effect of reading it,
  // which makes the ownedGuilds useState lazy initializer impure.
  // React.StrictMode (main.tsx) deliberately double-invokes an impure
  // initializer to surface exactly this hazard -- a naive implementation's
  // first invocation would read and delete the real list, and a second
  // invocation would read nothing, silently losing the guild list. Same
  // hazard class BaseWaterTab.test.tsx/BaseInventoryTab.test.tsx guard
  // against for their load effects via a StrictMode-wrapped render.
  it("survives a StrictMode double-invoke of the owned-guilds lazy initializer without losing the real guild list", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
    seedOwnedGuilds([{ id: "111111111111111111", name: "My Test Guild", owner: true }]);
    render(<StrictMode><DiscordBotSection /></StrictMode>);
    await screen.findByText(/Which server is this for/i);
    expect(screen.getByText("My Test Guild")).toBeInTheDocument();
  });

  // The DOM-only assertion above is not, by itself, reliable RED/GREEN
  // evidence for this hazard: verified directly (a throwaway diagnostic
  // build against the pre-fix code, since removed) that in this specific
  // React 19 build, StrictMode's double-invoke of the lazy initializer
  // happens to keep the *first* call's result -- so a naive, unguarded
  // `useState(() => readOwnedGuilds())` still renders the real guild list
  // here, purely by call-order luck that is an implementation detail, not
  // a documented guarantee. What IS guaranteed, and what this asserts
  // directly: readOwnedGuilds() -- which deletes the sessionStorage key as
  // it reads it (Task 7) -- must be invoked exactly once per mount, never
  // twice, regardless of how many times React calls the surrounding
  // initializer. A naive implementation fails this (calls it twice --
  // confirmed against the pre-fix code during this fix round); the
  // ref-cache guard passes it.
  it("reads the owned-guilds sessionStorage key exactly once under a StrictMode double-invoke, even though the DOM would look correct either way", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
    seedOwnedGuilds([{ id: "111111111111111111", name: "My Test Guild", owner: true }]);
    const readSpy = vi.spyOn(discordHostedBotApi, "readOwnedGuilds");
    render(<StrictMode><DiscordBotSection /></StrictMode>);
    await screen.findByText(/Which server is this for/i);
    expect(readSpy).toHaveBeenCalledTimes(1);
    readSpy.mockRestore();
  });

  it("does not navigate when the Authorize disclosure is cancelled, and re-enables the button afterward", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
    const originalLocation = window.location;
    // @ts-expect-error -- test-only reassignment
    delete window.location;
    // @ts-expect-error -- test-only reassignment
    window.location = { ...originalLocation, href: "" };
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);

    const connectButton = screen.getByRole("button", { name: /Authorize/i });
    fireEvent.click(connectButton);
    await screen.findByText(/independently verified/i);
    expect(connectButton).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/i }));
    await waitFor(() => expect(connectButton).not.toBeDisabled());
    expect(window.location.href).toBe("");
    expect(mockPost).not.toHaveBeenCalled();

    // @ts-expect-error -- test-only restoration, same reassignment pattern as above
    window.location = originalLocation;
  });

  it("registering a picked guild calls discordHostedBotApi.register (including the guild name for Core's own persisted-display record) and shows Connected status immediately", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
    seedOwnedGuilds([{ id: "111111111111111111", name: "My Test Guild", owner: true }]);
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which server is this for/i);
    fireEvent.click(screen.getByText("My Test Guild"));
    fireEvent.click(screen.getByRole("button", { name: /^Register$/i }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/integrations/discord/hosted-bot/register",
      expect.objectContaining({ guildId: "111111111111111111", guildName: "My Test Guild" })
    ));
    await screen.findByText(/Connected to hosted bot for My Test Guild/i);
  });

  // Final integration review (Important #5): the "Connected" status must be
  // real across a page reload, not just immediately after a successful
  // Register click above -- this simulates a fresh mount (a reload) where
  // the backend's own GET already reports a previously-persisted
  // connection (adapterSettings.js's persistHostedBotConnectedGuild(),
  // written by a PRIOR successful /register call in an earlier session),
  // with no register interaction in this test at all.
  it("shows Connected status on a fresh mount when the backend reports a previously-persisted hosted-bot connection", async () => {
    mockApi.mockResolvedValue({
      enabled: true,
      roleIds: { player: [], moderator: [], admin: [] },
      tokenConfigured: true,
      deploymentChoice: "hosted",
      hostedBotConnectedGuildId: "111111111111111111",
      hostedBotConnectedGuildName: "My Test Guild"
    } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Connected to hosted bot for My Test Guild/i);
    expect(screen.queryByRole("button", { name: /Authorize/i })).toBeNull();
  });

  // Final integration review (Important #6): after a /register failure
  // (needsReauth, a 502 from mentat, etc.), the guild picker used to stay
  // rendered forever with only an error message and no way to restart the
  // flow, since "Authorize" only renders when ownedGuilds is
  // null. A failure must clear it so the operator can try again.
  it("clears the guild picker and re-shows Authorize after a /register failure", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
    seedOwnedGuilds([{ id: "111111111111111111", name: "My Test Guild", owner: true }]);
    mockPost.mockRejectedValue(new Error("Reconnecting to Discord to confirm this is still you -- go back to Settings and connect to the hosted bot again."));
    render(<DiscordBotSection />);
    await screen.findByText(/Which server is this for/i);
    fireEvent.click(screen.getByText("My Test Guild"));
    fireEvent.click(screen.getByRole("button", { name: /^Register$/i }));
    await screen.findByText(/Reconnecting to Discord/i);
    expect(screen.queryByText(/Which server is this for/i)).toBeNull();
    expect(screen.getByRole("button", { name: /Authorize/i })).toBeInTheDocument();
  });

  // Usability finding: "step 3 generated the token and just
  // restarted without my input or acknowledge[ment] -- I think it should
  // pause, let user know that a restart is needed and start a timer to
  // restart as well as provide a button to restart." Follow-up usability finding,
  // same day: minting the token and restarting used to happen in the same
  // request, so the token could only ever appear at the exact moment the
  // restart was already under way -- no real window to copy it first.
  // /enable now only persists config + mints the token; a separate
  // /restart call (triggered by the countdown/button) does the actual
  // restart. These four tests cover: the token appears immediately, the
  // restart itself is what's gated behind the countdown, the automatic
  // expiry, and the skip-ahead button -- for the Enable path specifically.
  // The identical countdown mechanism on Save Roles (no token to show
  // first, so no reordering needed there) is already exercised by the
  // "Restart Now" click threaded through the existing role-ids tests above.
  it("reveals the token immediately after confirming Enable", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    mockPost.mockResolvedValue({ token: "abc" } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /Self Hosted/i }));
    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Enable Bot/i }));
    await screen.findByText(/This lets the configured Discord roles/i);
    fireEvent.click(await screen.findByRole("button", { name: /^Enable$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/enable", expect.anything()));
    expect(await screen.findByDisplayValue("abc")).toBeInTheDocument();
  });

  // Usability finding: "I see no path to remove the bot" -- this
  // feature had Enable/Save Roles/Regenerate Token but no way back to
  // "never configured." These three tests cover the confirm gate, the
  // countdown-then-restart sequencing (same pattern as Save Roles -- no
  // token to reveal here, so no reordering benefit the way Enable needed),
  // and that a successful disable really does land back on a fresh wizard.
  it("shows a real confirm dialog before disabling, and does not call /disable until confirmed", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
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
      .mockResolvedValueOnce({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never)
      .mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true } as never);

    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Disable Bot/i }));
    await screen.findByText(/you'll go through setup again to re-enable it/i);
    fireEvent.click(screen.getByRole("button", { name: /^Disable$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/disable", {}));

    await waitFor(() => expect(screen.getByText(/Which are you using/i)).toBeInTheDocument(), { timeout: 5000 });
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
  });

  it("says that connecting shares the bot token, and that the token was replaced after switching to Self Hosted", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
    mockPost.mockResolvedValue({ ok: true, tokenReplaced: true } as never);

    render(<DiscordBotSection />);
    expect(await screen.findByText(/Connecting sends this console's bot token to the hosted bot service/i)).toBeInTheDocument();
    expect(screen.queryByText(/shared with the hosted bot service was replaced/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Self Hosted/i }));

    expect(await screen.findByText(/shared with the hosted bot service was replaced/i)).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/choice", { deploymentChoice: "self-hosted" });
  });

  // Usability finding: "why can't we add [inviting the bot] to
  // the wizard? click the button, a window pops, add to discord happens,
  // window closes and back to wizard?" -- nothing in this wizard ever told
  // the operator that inviting the bot to their Discord server is a
  // separate, required, external step ("Authorize" only
  // verifies ownership and registers with mentat -- it can never add the
  // bot to a guild itself, since that needs Discord's `bot` OAuth scope,
  // not the `identify guilds` scope this component's own OAuth round trip
  // uses). These tests cover the popup opening with the real invite link,
  // and the "welcome back" acknowledgement once the operator closes it --
  // in both the wizard's step 1 and the already-enabled management view.
  // Usability finding: "Add to Discord" now lives inside wizard
  // step 1's "Add bot to Discord" content (choice === "hosted"), not on the
  // raw picker -- reaching it requires picking "Hosted bot" first, which
  // silently persists the choice and mints the adapter token in the
  // background before this content renders.
  it("opens the real Discord bot-invite link in a popup from wizard step 1's Add bot to Discord content, and shows a welcome-back message once the operator returns", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, hostedServiceConfigured: true, autoInviteDiscordClientId: "123456789012345678" } as never);
    mockPost.mockResolvedValue({ ok: true, token: "abc" } as never);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    vi.useFakeTimers();

    render(<DiscordBotSection />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("group", { name: "Bot Hosting" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => {}); // flush the silent enable() call's own await chain
    expect(screen.getByText(/Add bot to Discord/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Add to Discord$/i }));
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining("https://discord.com/oauth2/authorize?client_id="),
      "_blank",
      expect.stringContaining("noopener")
    );
    expect(screen.queryByText(/Welcome back/i)).toBeNull();

    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByText(/Welcome back/i)).toBeInTheDocument();
  });

  it("says the hosted bot service is not configured, instead of offering a hosted action, when the console reports it so", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: false } as never);
    render(<DiscordBotSection />);
    expect(await screen.findByText("The hosted bot service is not configured on this console.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Connect Bot/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add to Discord$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Authorize/i })).toBeNull();
  });

  it("does not show the not-configured note when the hosted bot service is configured", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: true, autoInviteDiscordClientId: "123456789012345678" } as never);
    render(<DiscordBotSection />);
    expect(await screen.findByRole("button", { name: /Connect Bot/i })).toBeInTheDocument();
    expect(screen.queryByText("The hosted bot service is not configured on this console.")).toBeNull();
  });

  it("also offers Add to Discord alongside Authorize once the adapter is enabled", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: true, autoInviteDiscordClientId: "123456789012345678" } as never);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    vi.useFakeTimers();

    render(<DiscordBotSection />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("button", { name: /Authorize/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Add to Discord$/i }));
    expect(openSpy).toHaveBeenCalled();

    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByText(/Welcome back/i)).toBeInTheDocument();
  });

  // Phase 6 (dune-awakening-selfhost-docker#832/#865): the new,
  // fully-automated auto-invite flow -- one button, one Discord consent
  // screen, no separate Discord Application to configure. Shipped
  // alongside (not replacing) the OLD flow, which moves behind an
  // "Advanced" disclosure -- see the dedicated advanced-disclosure test
  // below for that half.
  describe("Phase 6 auto-invite flow", () => {
    async function reachStep1HostedBranch() {
      mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/settings/discord-bot/choice") return Promise.resolve({ ok: true });
        if (path === "/api/settings/discord-bot/enable") return Promise.resolve({ ok: true, token: "abc" });
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=123456789012345678&state=real-state" });
        return Promise.resolve({ ok: true });
      });
      render(<DiscordBotSection />);
      await screen.findByText(/Which are you using/i);
      fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
      await screen.findByText(/Add bot to Discord/i);
      await act(async () => {}); // flush the silent enable() call's own await chain
    }

    // Runs the script of the real return page the way the popup does: with no
    // window.opener, since the console cuts that link before the popup leaves.
    function finishInPopup(result: { ok: boolean; guildName?: string; reason?: string; reclaimed?: boolean; confirmationId?: string }) {
      const page = new DOMParser().parseFromString(autoInviteCompletePage(result), "text/html");
      const script = page.querySelector("script:not([type])")!.textContent!;
      // nosemgrep: javascript.browser.security.eval-detected.eval-detected
      new Function("document", "window", "setTimeout", script)(page, { opener: null, close: () => {} }, () => 0);
    }

    it("shows the new Connect Bot button as the primary step-1 action, with the old flow reachable only behind Advanced", async () => {
      await reachStep1HostedBranch();
      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).toBeInTheDocument();
      // The real UAT complaint this whole redesign exists to fix: the old
      // form's Client ID/Secret/Redirect URI fields are no longer presented
      // as part of the primary, unconditional step-1 content -- they're
      // nested inside this explicit, opt-in disclosure instead.
      const advancedSummary = screen.getByText(/Manual Connection/i);
      expect(advancedSummary.closest("details")).toContainElement(screen.getByLabelText(/Client ID/i));
    });

    it("clicking Connect Bot opens a blank popup synchronously (preserving transient activation), then navigates it to the returned authorizeUrl", async () => {
      const fakePopup = { closed: false, close: vi.fn(), location: { href: "" } };
      const openSpy = vi.spyOn(window, "open").mockReturnValue(fakePopup as never);
      await reachStep1HostedBranch();

      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      // Automated review finding, PR #868: window.open() must be called
      // SYNCHRONOUSLY with the click, before the startAutoInvite() await --
      // otherwise the call loses the click's transient activation and
      // browsers block it as if it were programmatic. Asserting the blank
      // open happens with no prior await (no waitFor needed here) locks
      // in that ordering.
      expect(openSpy).toHaveBeenCalledWith("", "_blank", expect.any(String));
      await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
        "/api/integrations/discord/hosted-bot/auto-invite/start",
        { consoleUrl: window.location.origin }
      ));
      await waitFor(() => expect(fakePopup.location.href).toContain("https://discord.com/oauth2/authorize"));
      expect(await screen.findByRole("button", { name: /Connecting…/i })).toBeInTheDocument();
    });

    it("transitions to the waiting-for-owner state when the return page reports success, and unlocks Continue without the old flow's checkbox", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", reclaimed: false }); });

      await screen.findByText(/Request sent. check Discord to confirm the connection\./i);
      // ok:true here means "staged, owner notified," not "connected" --
      // there is no separate invite-acknowledgement checkbox for this flow
      // (unlike the old flow's own, since the single consent screen already
      // covers both bot-install and ownership verification).
      expect(screen.queryByText(/I've invited the bot to this Discord server/i)).toBeNull();
      expect(screen.getByRole("button", { name: /^Continue$/i })).not.toBeDisabled();
    });

    // Automated review finding (PR #868, real/normal severity): "Start
    // over" only resets the VISIBLE state client-side -- there is no
    // cancel endpoint, so mentat's staged registration (holding a copy of
    // the adapter token) can still complete later if the owner confirms.
    // The token/console-affecting buttons must stay guarded regardless of
    // what "Start Again" does to the on-screen status, until mentat's own
    // pendingOwnerConfirmations TTL (15 minutes) would have discarded the
    // record anyway.
    it("keeps Regenerate Token/Save Roles/Disable guarded after Start Again, until mentat's own 15-minute confirmation TTL elapses", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=123456789012345678&state=real-state" });
        return Promise.resolve({ ok: true });
      });
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);

      render(<DiscordBotSection />);
      await screen.findByRole("button", { name: /^Connect Bot$/i });
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      // Fake timers are enabled only now -- everything above relies on
      // findBy's real-timer-based polling, matching this file's own
      // established convention (see the "opens the real Discord
      // bot-invite link..." test) -- so that the 15-minute block set by
      // the result delivered below is scheduled against the SAME fake clock
      // advanceTimersByTimeAsync controls, not a real setTimeout that
      // would be unaffected by it.
      vi.useFakeTimers();
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", reclaimed: false }); });
      expect(screen.getByText(/Request sent. check Discord to confirm the connection\./i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Regenerate Token$/i })).toBeDisabled();

      fireEvent.click(screen.getByRole("button", { name: /^Start Again$/i }));
      // The visible flow really did reset...
      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).toBeInTheDocument();
      // ...but the guard must NOT have lifted just because the operator
      // clicked "Start Again" -- mentat's own staged request is still live.
      expect(screen.getByRole("button", { name: /^Regenerate Token$/i })).toBeDisabled();

      await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60 * 1000 - 1000); });
      expect(screen.getByRole("button", { name: /^Regenerate Token$/i })).toBeDisabled();

      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(screen.getByRole("button", { name: /^Regenerate Token$/i })).not.toBeDisabled();
    });

    it("shows the reclaimed notice when a different console previously owned this guild", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", reclaimed: true }); });

      await screen.findByText(/previously connected to a different console/i);
    });

    it("shows an explicit, reason-specific message on a failed outcome, and Continue stays locked", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      act(() => { finishInPopup({ ok: false, reason: "not_owner" }); });

      await screen.findByText(/Discord says you don't own this server/i);
      expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();
    });

    // ─── Round 4 (dune-awakening-selfhost-docker#876, design doc §13):
    // the completion-signal poll -- Core learning when the Discord owner
    // actually confirms, instead of "waiting-for-owner" being a permanent
    // dead end. ──────────────────────────────────────────────────────────

    it("polls confirmation-status and auto-advances to step 2 once the owner confirms", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      mockApi.mockImplementation((path: string) => {
        if (String(path).includes("confirmation-status")) {
          return Promise.resolve({ status: "confirmed", guildName: "Fleetyard" } as never);
        }
        return Promise.resolve({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
      });

      vi.useFakeTimers();
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });
      expect(screen.getByText(/Request sent. check Discord to confirm the connection\./i)).toBeInTheDocument();

      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

      expect(screen.getByRole("heading", { name: "Access Roles" })).toBeInTheDocument();
      expect(screen.queryByText(/Add bot to Discord/i)).toBeNull();
    });

    it("does NOT auto-advance if the Advanced disclosure is open when the owner confirms", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      // Open the "Advanced" <details> the same way a real user would.
      const summary = screen.getByText(/Manual Connection/i);
      fireEvent.click(summary);
      expect((summary.closest("details") as HTMLDetailsElement).open).toBe(true);

      mockApi.mockImplementation((path: string) => {
        if (String(path).includes("confirmation-status")) {
          return Promise.resolve({ status: "confirmed", guildName: "Fleetyard" } as never);
        }
        return Promise.resolve({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
      });

      vi.useFakeTimers();
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

      // Still on step 1 -- confirmed, but auto-advance was skipped because
      // the operator has the Advanced fallback open.
      expect(screen.getByText(/Add bot to Discord/i)).toBeInTheDocument();
      expect(screen.getByText(/This server is already connected:/i)).toBeInTheDocument();
      expect(screen.getAllByText("Fleetyard").length).toBeGreaterThan(0);
    });

    it("shows a distinct message and re-enables Start Again when the owner denies the request", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      mockApi.mockImplementation((path: string) => {
        if (String(path).includes("confirmation-status")) return Promise.resolve({ status: "denied" } as never);
        return Promise.resolve({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      });

      vi.useFakeTimers();
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

      expect(screen.getByText(/The server owner denied the request on Discord/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /^Start Again$/i }));
      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).toBeInTheDocument();
    });

    it("gives up with an actionable message after the poll's own ~20-minute budget, without polling forever", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      mockApi.mockImplementation((path: string) => {
        if (String(path).includes("confirmation-status")) return Promise.resolve({ status: "pending" } as never);
        return Promise.resolve({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      });

      vi.useFakeTimers();
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });

      // 20 minutes at a 10-second interval -- still pending throughout,
      // must not give up early.
      for (let i = 0; i < 119; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- each tick must fully
        // settle before the next, matching this file's own established
        // pattern for the sibling settings-apply poll test.
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      }
      expect(screen.getByText(/Request sent. check Discord to confirm the connection/i)).toBeInTheDocument();

      // The 120th tick crosses the ~20-minute budget.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(screen.getByText(/Didn't hear back in time/i)).toBeInTheDocument();
    }, 20000);

    it("persists the poll across an unmount/remount (accordion collapse/reopen) so it doesn't silently revert to idle mid-wait", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      const { unmount } = render(<DiscordBotSection />);
      mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=123456789012345678&state=real-state" });
        return Promise.resolve({ ok: true });
      });
      await screen.findByText(/Which are you using/i);
      fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
      await screen.findByText(/Add bot to Discord/i);
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });
      await screen.findByText(/Request sent. check Discord to confirm the connection\./i);

      expect(window.localStorage.getItem(CONFIRMATION_POLL_KEY)).toBeTruthy();

      unmount();
      render(<DiscordBotSection />);

      // A fresh mount must resume "waiting-for-owner" from the persisted
      // poll, not silently revert to the idle "Which are you using?" step.
      await screen.findByText(/Request sent. check Discord to confirm the connection\./i);
    });

    // Layer 2 audit finding (round 4, PR #891): "Start Again" must clear
    // the persisted confirmation poll -- otherwise a later reload/remount
    // silently resurrects "waiting-for-owner" for a request the operator
    // explicitly abandoned on screen, contradicting "Start Again" resetting
    // this screen.
    it("Start Again clears the persisted confirmation poll so a later remount does NOT resurrect waiting-for-owner", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=123456789012345678&state=real-state" });
        return Promise.resolve({ ok: true });
      });
      const { unmount } = render(<DiscordBotSection />);
      await screen.findByText(/Which are you using/i);
      fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
      await screen.findByText(/Add bot to Discord/i);
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });
      await screen.findByText(/Request sent. check Discord to confirm the connection\./i);
      expect(window.localStorage.getItem(CONFIRMATION_POLL_KEY)).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: /^Start Again$/i }));
      expect(window.localStorage.getItem(CONFIRMATION_POLL_KEY)).toBeNull();

      unmount();
      render(<DiscordBotSection />);
      // Must NOT resurrect "waiting-for-owner" -- Start Again genuinely
      // reset this screen. `choice` persists independently (CHOICE_KEY),
      // so the fresh mount correctly lands back on step 1's hosted branch
      // showing the initial "Connect Bot" button again, not the
      // "waiting for owner" text.
      await screen.findByRole("button", { name: /^Connect Bot$/i });
      expect(screen.queryByText(/Request sent. check Discord to confirm the connection\./i)).toBeNull();
    });

    it("ignores a window message: the outcome only arrives on this origin's channel", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      // Any page holding a reference to this window can send it a message.
      act(() => {
        for (const origin of [window.location.origin, "https://other.example.com"]) {
          window.dispatchEvent(new MessageEvent("message", {
            origin,
            data: { type: "hosted-bot-auto-invite-complete", result: { ok: true, guildName: "Other" } }
          }));
        }
      });

      expect(screen.getByRole("button", { name: /Connecting…/i })).toBeInTheDocument();
    });

    it("cuts the popup's link to this tab before sending it to Discord", async () => {
      let openerWhenNavigated: unknown = "never navigated";
      const popup = {
        opener: window as unknown,
        closed: false,
        close: vi.fn(),
        location: { set href(_url: string) { openerWhenNavigated = popup.opener; } }
      };
      vi.spyOn(window, "open").mockReturnValue(popup as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      expect(openerWhenNavigated).toBeNull();
    });

    it("resets to idle, with no error, when the operator closes the popup before any outcome arrives (abandonment, not a failure)", async () => {
      const fakePopup = { closed: false, close: vi.fn(), location: { href: "" } };
      vi.spyOn(window, "open").mockReturnValue(fakePopup as never);
      // Fake timers are enabled only AFTER reaching step 1 -- reachStep1HostedBranch()
      // itself relies on findByText's real-timer-based polling, matching the
      // existing "opens the real Discord bot-invite link..." test's own
      // ordering for the identical reason.
      await reachStep1HostedBranch();
      vi.useFakeTimers();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByRole("button", { name: /Connecting…/i })).toBeInTheDocument();

      fakePopup.closed = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });

      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).toBeInTheDocument();
      expect(screen.queryByText(/Could not connect/i)).toBeNull();
    });

    it("shows a click-through link when the popup is blocked by the browser", async () => {
      vi.spyOn(window, "open").mockReturnValue(null);
      await reachStep1HostedBranch();

      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await waitFor(() => expect(screen.getByText(/Your browser blocked the popup/i)).toBeInTheDocument());
      const link = screen.getByRole("link", { name: /Click here to continue in a new tab/i });
      expect(link).toHaveAttribute("href", expect.stringContaining("https://discord.com/oauth2/authorize"));
      expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));

      // A page opened from that link has no opener either, and still reports.
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard" }); });
      await screen.findByText(/Request sent. check Discord to confirm the connection\./i);
      expect(screen.queryByText(/Your browser blocked the popup/i)).toBeNull();
    });

    it("the old, advanced flow is still fully reachable and functional behind the disclosure", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      // The old flow's own controls (unchanged renderHostedBotConnection())
      // must still exist and work -- design doc §9 Option B, not removed
      // in this phase.
      expect(screen.getByRole("button", { name: /^Add to Discord$/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Authorize/i })).toBeInTheDocument();
    });

    // Layer 2 audit findings, PR #868.
    it("disables the old flow's own Connect/Register actions while a new auto-invite request is in flight", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      expect(screen.getByRole("button", { name: /Authorize/i })).not.toBeDisabled();

      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      // A stale-token race: mentat holds a COPY of the adapter token
      // captured when /auto-invite/start staged the request. Letting the
      // operator run the OLD flow's own Connect/Register concurrently (or
      // Regenerate Token, covered in the enabled-view test below) could
      // desync that copy from Core's real, live value.
      expect(screen.getByRole("button", { name: /Authorize/i })).toBeDisabled();
    });

    it("clears a previous failure message before a retry, so a popup-blocked retry never shows both messages at once", async () => {
      const openSpy = vi.spyOn(window, "open");
      await reachStep1HostedBranch();

      openSpy.mockReturnValueOnce({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });
      act(() => { finishInPopup({ ok: false, reason: "not_owner" }); });
      await screen.findByText(/Discord says you don't own this server/i);

      openSpy.mockReturnValueOnce(null);
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByText(/Your browser blocked the popup/i);
      expect(screen.queryByText(/Discord says you don't own this server/i)).toBeNull();
    });

    it("shows the already-connected indicator, not the primary CTA, when a guild is already connected via the old flow", async () => {
      mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      seedOwnedGuilds([{ id: "111111111111111111", name: "My Test Guild", owner: true }]);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/settings/discord-bot/choice") return Promise.resolve({ ok: true });
        if (path === "/api/settings/discord-bot/enable") return Promise.resolve({ ok: true, token: "abc" });
        if (path === "/api/integrations/discord/hosted-bot/register") return Promise.resolve({ ok: true });
        return Promise.resolve({ ok: true });
      });
      render(<DiscordBotSection />);
      await screen.findByText(/Which are you using/i);
      fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
      await screen.findByText(/Which server is this for/i);
      fireEvent.click(screen.getByText("My Test Guild"));
      fireEvent.click(screen.getByRole("button", { name: /^Register$/i }));

      await screen.findByText(/This server is already connected:/i);
      expect(screen.queryByRole("button", { name: /^Connect Bot$/i })).toBeNull();
    });

    it("disables Regenerate Token/Save Roles/Disable in the enabled management view while a new auto-invite request is in flight", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=123456789012345678&state=real-state" });
        return Promise.resolve({ ok: true });
      });
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);

      render(<DiscordBotSection />);
      await screen.findByRole("button", { name: /^Connect Bot$/i });
      expect(screen.getByRole("button", { name: /^Regenerate Token$/i })).not.toBeDisabled();

      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      // Layer 2 audit finding (HIGH, PR #868): Regenerate Token
      // invalidates the exact adapter token this request just sent to
      // mentat as part of staging -- mentat's own pending record holds a
      // copy captured at that moment, so regenerating afterward silently
      // desyncs it. Save Roles and Disable both restart/reset the
      // console, which would also break the in-flight request.
      expect(screen.getByRole("button", { name: /^Regenerate Token$/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /^Save Roles$/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /^Disable Bot$/i })).toBeDisabled();
    });
  });

  // Usability finding: "we have OAuth without bot and bot
  // without OAuth" -- the hosted-bot connection's own, independent
  // Discord Application config, shown whenever choice === "hosted",
  // deliberately separate from Settings -> Discord OAuth.
  it("shows the hosted-bot connection's own OAuth config form, pre-filled from server state, and saves config + secret separately", async () => {
    mockApi.mockResolvedValue({
      enabled: true,
      roleIds: { player: [], moderator: [], admin: [] },
      tokenConfigured: true,
      deploymentChoice: "hosted",
      hostedBotOAuthConfigured: false,
      hostedBotOAuthClientId: "999999999999999999",
      hostedBotOAuthRedirectUri: "https://example.com/callback"
    } as never);
    mockPost.mockResolvedValue({ ok: true } as never);

    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    expect(screen.getByText(/Application Details/i)).toBeInTheDocument();
    expect(screen.getByDisplayValue("999999999999999999")).toBeInTheDocument();
    expect(screen.getByDisplayValue("https://example.com/callback")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/Discord application client secret/i), { target: { value: "a-real-looking-client-secret-value" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save Connection$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/settings/discord-bot/oauth-config",
      { clientId: "999999999999999999", redirectUri: "https://example.com/callback" }
    ));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/settings/discord-bot/oauth-secret",
      { secret: "a-real-looking-client-secret-value" }
    ));
    await screen.findByText(/^Saved\.$/i);
    // The secret field clears after a successful save -- it's never
    // echoed back, so nothing should linger in the input either.
    expect(screen.queryByDisplayValue("a-real-looking-client-secret-value")).toBeNull();
  });

  // Usability finding: the wizard redesign moved "Add bot to
  // Discord" to step 1 -- this now confirms the same independence a
  // different way: reaching step 1's Discord-connection content (and its
  // Add to Discord / Authorize buttons) never requires the
  // OAuth app to already be configured. An unconfigured app shows as
  // "not yet configured" text, not a gate blocking the rest of the step.
  it("never requires the hosted-bot OAuth config to be filled in before the Discord-connection buttons are reachable -- the two are independent", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    mockPost.mockResolvedValue({ ok: true, token: "abc" } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await screen.findByText(/Add bot to Discord/i);
    expect(await screen.findByText(/Application Details/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Add to Discord$/i })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: /Authorize/i })).not.toBeDisabled();
  });

  // Usability finding: end-to-end coverage of the redesigned
  // 3-step order the operator asked for directly -- "1) add bot to
  // discord, 2) configure roles, 3) restart" -- as one continuous flow,
  // not just its individual pieces.
  it("Continue on step 1 stays disabled until a guild is actually registered, then unlocks the rest of the 3-step flow", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    seedOwnedGuilds([{ id: "111111111111111111", name: "My Test Guild", owner: true }]);
    mockPost.mockResolvedValue({ ok: true, token: "abc" } as never);

    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await screen.findByText(/Which server is this for/i);
    // Continue is disabled -- no guild registered yet.
    expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();

    fireEvent.click(screen.getByText("My Test Guild"));
    fireEvent.click(screen.getByRole("button", { name: /^Register$/i }));
    await screen.findByText(/Connected to hosted bot for My Test Guild/i);

    const continueButton = screen.getByRole("button", { name: /^Continue$/i });
    // Independent UI/UX review (HIGH H1): Continue also requires an
    // explicit "I've invited the bot" acknowledgement, not just a
    // registered guild -- the two are otherwise independent actions.
    expect(continueButton).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /invited the bot/i }));
    expect(continueButton).not.toBeDisabled();
    fireEvent.click(continueButton);

    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.change(screen.getByLabelText(/Player role ID/i), { target: { value: "222222222222222222" } });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));

    // Step 3 for the hosted path: "Save Roles" (updateRoleIds), not
    // "Enable Bot" -- the adapter was already silently
    // enabled back in step 1.
    const finishButton = await screen.findByRole("button", { name: /^Save Roles$/i });
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
    fireEvent.click(finishButton);
    await screen.findByText(/This takes effect immediately/i);
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/settings/discord-bot/role-ids",
      expect.objectContaining({ playerRoleIds: "222222222222222222", deploymentChoice: "hosted" })
    ));
  });

  // Independent UI/UX hat review (2026-09-10, CRITICAL C1): picking
  // "Hosted bot" used to be a one-way door -- step 1's own content
  // switched away from the picker with no way back to it short of
  // actually completing a real Discord OAuth authorization. Confirms
  // "Change" now genuinely re-shows the picker from step 1's own hosted
  // content, not just from steps 2/3 (already covered by the "Setting up
  // indicator" tests above, which only exercise the self-hosted path).
  it("Change on step 1's Add bot to Discord content genuinely returns to the picker, not just steps 2/3", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true, token: "abc" } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await screen.findByText(/Add bot to Discord/i);
    expect(document.querySelector(".settings-wizard-current-choice")).toHaveTextContent("Hosted Bot");
    fireEvent.click(screen.getByRole("button", { name: /^Change$/i }));

    await screen.findByText(/Which are you using/i);
    expect(screen.queryByText(/Add bot to Discord/i)).toBeNull();
  });

  // Independent UI/UX hat review (2026-09-10, CRITICAL C2): the silent
  // hosted-path token mint used to also reveal the full one-time-secret
  // "copy it before leaving this page" banner the instant "Hosted bot"
  // was clicked -- alarming and unexplained, unlike the self-hosted
  // path's own handoff panel that actually tells the operator what to do
  // with it. The hosted path never needs the operator to see this token
  // at all (mentat's own registration call forwards it server-side).
  it("does not reveal the token banner for the silent hosted-path mint", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true, token: "should-not-be-shown" } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await screen.findByText(/Add bot to Discord/i);
    expect(screen.queryByDisplayValue("should-not-be-shown")).toBeNull();
    expect(screen.queryByText(/copy it before leaving this page/i)).toBeNull();
  });

  // Usability finding: "why are we asking for Redirect URI --
  // we're hosting the bot, we know the redirect URL." The path is fixed by
  // the route's own code; only the domain varies per self-hosted install,
  // and the browser's current origin already is that domain in the common
  // case -- pre-fill instead of leaving this blank.
  it("pre-fills the hosted-bot Redirect URI field from the page's own origin when nothing is saved yet", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedBotOAuthRedirectUri: null } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    expect(screen.getByDisplayValue(`${window.location.origin}/api/integrations/discord/hosted-bot/oauth/callback`)).toBeInTheDocument();
  });

  it("does not override an already-saved hosted-bot Redirect URI with the computed default", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedBotOAuthRedirectUri: "https://reverse-proxy.example.com/api/integrations/discord/hosted-bot/oauth/callback" } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    expect(screen.getByDisplayValue("https://reverse-proxy.example.com/api/integrations/discord/hosted-bot/oauth/callback")).toBeInTheDocument();
  });

  // The settings it reads are for the owner only.
  it.each([
    ["an admin", "admin", ["settings:read", "updates:read"]],
    ["a moderator", "moderator", ["players:read"]],
  ])("shows nothing and requests nothing for %s", async (_label, tier, actions) => {
    setConsoleAccess("ready", { username: "member", displayName: "Member", tier }, actions);
    const { container } = render(<DiscordBotSection />);
    await act(async () => { await Promise.resolve(); });
    expect(container).toBeEmptyDOMElement();
    expect(mockApi).not.toHaveBeenCalled();
    expect(screen.queryByText(/Could not load Discord Bot settings/i)).toBeNull();
  });

  // Visual pass finding UI-2: every failure lands in the one alert at the top
  // of the section, which can be far above the button that caused it. The
  // alert is now scrolled into view and focused when it appears.
  describe("error alert placement", () => {
    let scrollIntoView: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView as never;
    });
    afterEach(() => {
      delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
    });

    it("scrolls the alert into view and focuses it when Save Connection fails", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedBotOAuthClientId: "999999999999999999", hostedBotOAuthRedirectUri: "https://example.com/callback" } as never);
      mockPost.mockRejectedValue(new Error("Client secret is too short."));
      render(<DiscordBotSection />);
      await screen.findByText(/Application Details/i);
      fireEvent.change(screen.getByPlaceholderText(/Discord application client secret/i), { target: { value: "short" } });
      fireEvent.click(screen.getByRole("button", { name: /^Save Connection$/i }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Client secret is too short.");
      await waitFor(() => expect(document.activeElement).toBe(alert));
      expect(scrollIntoView.mock.instances).toContain(alert);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    });

    it("refuses to save an empty Client ID and sends nothing", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedBotOAuthConfigured: false, hostedBotOAuthRedirectUri: "https://example.com/callback" } as never);
      render(<DiscordBotSection />);
      await screen.findByText(/Application Details/i);
      mockPost.mockClear();
      fireEvent.click(screen.getByRole("button", { name: /^Save Connection$/i }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Enter the Client ID before saving the connection.");
      expect(mockPost).not.toHaveBeenCalled();
      expect(screen.queryByText(/^Saved\.$/i)).toBeNull();
    });

    it("refuses a first-time save with an empty Client Secret", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedBotOAuthConfigured: false, hostedBotOAuthClientId: "999999999999999999", hostedBotOAuthRedirectUri: "https://example.com/callback" } as never);
      render(<DiscordBotSection />);
      await screen.findByText(/Application Details/i);
      mockPost.mockClear();
      fireEvent.click(screen.getByRole("button", { name: /^Save Connection$/i }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Enter the Client Secret before saving the connection.");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("lets an already-stored secret stay blank when only the redirect changes", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedBotOAuthConfigured: true, hostedBotOAuthClientId: "999999999999999999", hostedBotOAuthRedirectUri: "https://example.com/callback" } as never);
      mockPost.mockResolvedValue({ ok: true } as never);
      render(<DiscordBotSection />);
      await screen.findByText(/Application Details/i);
      mockPost.mockClear();
      fireEvent.click(screen.getByRole("button", { name: /^Save Connection$/i }));

      await screen.findByText(/^Saved\.$/i);
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/oauth-config", { clientId: "999999999999999999", redirectUri: "https://example.com/callback" });
    });

    it("does the same when Connect Bot fails", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
      mockPost.mockRejectedValue(new Error("Console URL must use https://."));
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      render(<DiscordBotSection />);
      fireEvent.click(await screen.findByRole("button", { name: /^Connect Bot$/i }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Console URL must use https://.");
      await waitFor(() => expect(document.activeElement).toBe(alert));
      expect(scrollIntoView.mock.instances).toContain(alert);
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
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
      render(<DiscordBotSection />);
      await screen.findByRole("button", { name: /^Connect Bot$/i });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(scrollIntoView).not.toHaveBeenCalled();
    });
  });

  // Visual pass finding UI-3: Save Roles used to give no result at all.
  describe("Save Roles result", () => {
    async function saveRoles() {
      fireEvent.click(screen.getByRole("button", { name: /^Save Roles$/i }));
      await screen.findByText(/This takes effect immediately/i);
      fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    }

    it("shows a status after a successful save and clears it when a role field is edited", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: ["1"], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "self-hosted" } as never);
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
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: ["1"], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "self-hosted" } as never);
      mockPost.mockResolvedValue({ ok: true } as never);
      render(<DiscordBotSection />);
      await screen.findByLabelText(/Player Role ID/i);
      await saveRoles();
      await screen.findByText("Roles saved.");

      fireEvent.click(screen.getByRole("button", { name: /^Regenerate Token$/i }));
      await waitFor(() => expect(screen.queryByText("Roles saved.")).toBeNull());
    });

    it("shows no success status when the save fails", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "self-hosted" } as never);
      mockPost.mockRejectedValue(new Error("Role IDs must be numbers."));
      render(<DiscordBotSection />);
      await screen.findByLabelText(/Player Role ID/i);

      await saveRoles();
      await screen.findByRole("alert");
      expect(screen.queryByText("Roles saved.")).toBeNull();
    });

    it("shows the status after the hosted wizard's final Save Roles too", async () => {
      mockApi
        .mockResolvedValueOnce({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never)
        .mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
      mockPost.mockResolvedValue({ ok: true } as never);
      window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: 3, choice: "hosted", player: "", moderator: "", admin: "" }));
      render(<DiscordBotSection />);
      await screen.findByRole("button", { name: /^Save Roles$/i });
      await saveRoles();
      await screen.findByText("Roles saved.");
    });
  });

  describe("status line", () => {
    it("shows the Enabled state as a status pill like the other settings sections", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
      render(<DiscordBotSection />);
      const pill = await screen.findByText("Enabled");
      expect(pill).toHaveClass("badge", "badge-pass");
    });
  });
});
