import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { api, post } from "../../api/client";
import { discordHostedBotApi } from "../../api/discordHostedBotApi";
// Deliberate cross-package import, as in discordHostedBotApi.test.ts: the
// connection tests run the REAL return page the console serves to the popup.
// @ts-expect-error -- plain JS module with no type declarations.
import { autoInviteCompletePage } from "../../../../api/src/integrations/discord/autoInvite.js";
import { DiscordBotSection } from "./DiscordBotSection";
import { setConsoleAccess } from "../../lib/consoleAccess";
import { SYNTHETIC_DISCORD_ID } from "../../test/syntheticIds";

vi.mock("../../api/client", () => ({
  api: vi.fn(),
  post: vi.fn(),
}));

const exampleValue1 = crypto.randomUUID();
const exampleValue2 = crypto.randomUUID();
const exampleValue3 = crypto.randomUUID();
const exampleValue4 = crypto.randomUUID();
const exampleValue5 = crypto.randomUUID();
const exampleValue6 = crypto.randomUUID();
const mockApi = vi.mocked(api);
const mockPost = vi.mocked(post);
const CONFIRMATION_POLL_KEY = "arrakis.discordAutoInviteConfirmationPoll";

// Seeds the owned-guilds list the way the REAL OAuth callback page does --
// via sessionStorage, under the exact key
// discordHostedBotApi.readOwnedGuilds() reads -- rather than a
// `window.__hostedBotOwnedGuilds__` property, which a real browser
// navigation would have already destroyed by the time this component
// mounts. See discordHostedBotApi.test.ts for the test that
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
    // The Enable button lives on wizard step 3, not step 1 -- it must
    // not exist at all yet, not merely be disabled: the wizard must not ask
    // for role IDs/enable before any choice was even made.
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
  });

  it("shows each choice's guidance immediately, before either is picked, and advances to the role-IDs step once one is", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    // Clicking Self Hosted must not leave the operator without guidance
    // until well after Enable. Both explanations must be visible up front,
    // not gated behind a click.
    expect(screen.getByRole("button", { name: "Hosted Bot" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Self Hosted" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Self Hosted/i }));
    await screen.findByRole("heading", { name: "Access Roles" });
    expect(screen.getByLabelText(/Player role ID \(optional\)/i)).toBeInTheDocument();
  });

  // The wizard must not silently skip step 1 whenever a choice was already
  // persisted from an earlier visit -- the operator would never see the
  // "which are you using" prompt on a fresh page load, with no indication
  // anywhere of which choice had already been made for them. It must
  // ALWAYS show step 1 first on a fresh mount, with no silent skip for any
  // reason -- the persisted choice only shows up as that button already
  // being highlighted, never as a skipped step.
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

  it("renders the Enabled state directly, with existing role IDs populated, when the adapter is already configured -- never a false Disabled", async () => {
    mockApi.mockResolvedValue({
      enabled: true,
      roleIds: { player: ["111111111111111111"], moderator: [], admin: [] },
      tokenConfigured: true
    } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    // The Disabled-phase-only "Enable Bot" action must never appear once
    // genuinely enabled -- that's the guarantee this test exists for. It
    // does not also assert "Which are you using?" is absent: the
    // hosted/self-hosted toggle deliberately renders in the Enabled phase
    // too, so an already-enabled console has a way to
    // set deploymentChoice retroactively -- see the dedicated test for that
    // below.
    expect(screen.queryByRole("button", { name: /Enable Bot/i })).toBeNull();
    expect(screen.getByDisplayValue("111111111111111111")).toBeInTheDocument();
  });

  const selfHosted = {
    enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true,
    deploymentChoice: "self-hosted", hostedServiceConfigured: true
  };

  it("prevents a change to unavailable hosting without disabling local role changes", async () => {
    mockApi.mockResolvedValue({ ...selfHosted, hostedServiceConfigured: false } as never);
    render(<DiscordBotSection />);
    const hosted = await screen.findByRole("button", { name: "Hosted Bot" });
    expect(hosted).toBeDisabled();
    expect(screen.getByText("The hosted bot service is not configured on this console.")).toBeInTheDocument();
    fireEvent.click(hosted);
    expect(mockPost).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save Roles" })).toBeEnabled();
  });

  it("requires confirmation before interrupting an enabled self-hosted bot", async () => {
    mockApi.mockResolvedValue(selfHosted as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    const hosted = await screen.findByRole("button", { name: "Hosted Bot" });
    fireEvent.click(hosted);
    await screen.findByText(/your own bot will stop/i);
    expect(hosted).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(hosted).toBeEnabled());
    expect(mockPost).not.toHaveBeenCalled();
    fireEvent.click(hosted);
    fireEvent.click(await screen.findByRole("button", { name: "Switch" }));
    await waitFor(() => expect(hosted).toHaveAttribute("aria-pressed", "true"));
    expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/choice", { deploymentChoice: "hosted" });
    expect(window.localStorage.getItem("arrakis.discordAdapterChoice")).toBe("hosted");
    expect(screen.getByText(/No Discord server is connected/i)).toBeInTheDocument();
  });

  it("keeps the active mode and role edits on a failed change, even after reload with a stale wizard draft", async () => {
    window.localStorage.setItem("arrakis.discordAdapterChoice", "hosted");
    mockApi.mockResolvedValue({ ...selfHosted, deploymentChoice: null } as never);
    mockPost.mockRejectedValueOnce(new Error("Hosting unavailable")).mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    const hosted = await screen.findByRole("button", { name: "Hosted Bot" });
    expect(hosted).toHaveAttribute("aria-pressed", "false");
    const player = screen.getByLabelText(/Player Role ID/i);
    fireEvent.change(player, { target: { value: "222222222222222222" } });
    fireEvent.click(hosted);
    fireEvent.click(await screen.findByRole("button", { name: "Switch" }));
    await screen.findByText("Hosting unavailable");
    expect(hosted).toHaveAttribute("aria-pressed", "false");
    expect(player).toHaveValue("222222222222222222");
    expect(screen.queryByRole("button", { name: "Authorize" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save Roles" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/settings/discord-bot/role-ids", { playerRoleIds: "222222222222222222", adminRoleIds: "", moderatorRoleIds: "" }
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

  // Regenerating the token invalidates the very adapter token mentat's
  // registration is keyed to, so the persisted hosted-bot connection must
  // be cleared and this component's own refresh() must clear
  // connectedGuildName back to null, not only ever SET it from the server --
  // otherwise "Connected to hosted bot for X" would show forever, with the
  // only button that could start a fresh registration permanently hidden
  // behind it. This drives the real handleRegenerate() -> refresh()
  // sequence with the backend's SECOND response reporting the connection
  // already cleared (matching what
  // regenerateDiscordBotToken()/clearHostedBotConnectedGuild() do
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
    mockPost.mockResolvedValue({ ok: true, token: exampleValue1 } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Active on this console for hosted bot server My Test Guild/i);
    expect(screen.queryByRole("button", { name: /Authorize/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Regenerate Token/i }));
    await screen.findByText(/cannot be undone/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate$/i }));

    await waitFor(() => expect(screen.queryByText(/Active on this console for hosted bot server My Test Guild/i)).toBeNull());
    expect(screen.getByRole("button", { name: /Authorize/i })).toBeInTheDocument();
  });

  it("persists the hosted/self-hosted choice to localStorage so the hosted-bot connect affordance survives a reload", async () => {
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

  it("shows a Retry action (not a permanent stuck loading screen) when the initial settings fetch fails", async () => {
    mockApi.mockRejectedValue(new Error("network down"));
    render(<DiscordBotSection />);
    await screen.findByText(/Could not load Discord Bot settings/i);
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
  });

  // The error region must carry accessible-alert markup -- otherwise a
  // screen reader user is never told this error appeared.
  // `getByRole("alert")` only finds an element if it
  // genuinely carries `role="alert"` (or an implicit ARIA alert role), so
  // this fails if that markup regresses, unlike a plain text-content query.
  it("marks the initial-load failure as an accessible alert (screen readers must be told it appeared)", async () => {
    mockApi.mockRejectedValue(new Error("network down"));
    render(<DiscordBotSection />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Could not load Discord Bot settings/i);
  });

  it("points the OAuth disambiguation note in the correct direction", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Manage Discord bot commands, notifications and access to in-game data/i);
    expect(screen.queryByText(/see discord oauth below/i)).toBeNull();
  });

  it("asks for confirmation before Save Roles applies the change", async () => {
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

  it("disables the Enable button while its confirm dialog is open, guarding against a rapid double-click", async () => {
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

  it("disables Save Roles and Regenerate Token while one action's confirm dialog is open", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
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

  it("offers a Copy button for the one-time revealed token", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true } as never);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue2 } as never);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate Token/i }));
    await screen.findByText(/cannot be undone/i);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate$/i }));
    await screen.findByDisplayValue(exampleValue2);

    fireEvent.click(screen.getByRole("button", { name: /^Copy$/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(exampleValue2));
  });

  // Picking "Hosted bot" used to save the choice and enable the adapter with a
  // freshly minted token before any connection existed, so an attempt that was
  // abandoned or failed left an enabled adapter behind. Now nothing is written
  // when it is picked: the console enables the adapter when a connection is
  // started and puts that back when the attempt ends without a connection.
  it("writes nothing on the console when Hosted bot is picked: no choice, no enable, no token", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue3 } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await screen.findByText(/Add bot to Discord/i);
    await act(async () => {});
    expect(mockPost).not.toHaveBeenCalled();
    // Connect Bot is usable at once: the console enables the adapter itself
    // when the connection starts.
    expect(screen.getByRole("button", { name: /^Connect Bot$/i })).not.toBeDisabled();
    expect(screen.queryByText(/Setting up your console/i)).toBeNull();
    // Locked until a bot is actually connected.
    expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();
    // The one-time token banner never appears for a token nobody was shown.
    expect(screen.queryByText(/New Bot Token/i)).toBeNull();
  });

  it("changes nothing on the console when Hosted bot is picked and the page is left", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    const view = render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
    await screen.findByText(/Add bot to Discord/i);
    view.unmount();

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockApi.mock.calls.every(([path]) => path === "/api/settings/discord-bot")).toBe(true);
  });

  it("exposes wizard step 1's hosted/self-hosted buttons' initial unselected state to assistive tech via aria-pressed", async () => {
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

  it("exposes the Enabled-phase hosted/self-hosted toggle's selected state to assistive tech via aria-pressed", async () => {
    mockApi.mockResolvedValue({ ...selfHosted, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Enabled/i);
    const hostedButton = screen.getByRole("button", { name: /^Hosted bot$/i });
    const selfHostedButton = screen.getByRole("button", { name: /Self Hosted/i });
    expect(hostedButton).toHaveAttribute("aria-pressed", "false");
    expect(selfHostedButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(hostedButton);
    expect(selfHostedButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(await screen.findByRole("button", { name: "Switch" }));
    await waitFor(() => expect(hostedButton).toHaveAttribute("aria-pressed", "true"));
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
    // The OAuth routes check the saved choice, which picking Hosted Bot no
    // longer saves: Authorize records it, and only it, before leaving.
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/choice", { deploymentChoice: "hosted" });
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

  // discordHostedBotApi.readOwnedGuilds() deletes the sessionStorage key as
  // a side effect of reading it, which makes the ownedGuilds useState lazy
  // initializer impure.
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

  // The DOM-only assertion above is not, by itself, reliable evidence for
  // this hazard: in this specific React 19 build, StrictMode's double-invoke
  // of the lazy initializer happens to keep the *first* call's result -- so
  // a naive, unguarded `useState(() => readOwnedGuilds())` would still
  // render the real guild list here, purely by call-order luck that is an
  // implementation detail, not a documented guarantee. What IS guaranteed,
  // and what this asserts directly: readOwnedGuilds() -- which deletes the
  // sessionStorage key as it reads it -- must be invoked exactly once per
  // mount, never twice, regardless of how many times React calls the
  // surrounding initializer. A naive implementation fails this (calls it
  // twice); the ref-cache guard passes it.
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

  it("stays on the page and says why when Authorize cannot record the hosted choice", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    mockPost.mockRejectedValue(new Error("Could not save the choice."));
    const originalLocation = window.location;
    // @ts-expect-error -- test-only reassignment
    delete window.location;
    // @ts-expect-error -- test-only reassignment
    window.location = { ...originalLocation, href: "" };
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
    await screen.findByText(/Add bot to Discord/i);
    fireEvent.click(screen.getByText(/Manual Connection/i));
    fireEvent.click(screen.getByRole("button", { name: /^Authorize$/i }));
    await screen.findByText(/independently verified/i);
    fireEvent.click(screen.getByRole("button", { name: /^Connect$/i }));

    await screen.findByText(/Could not save the choice/i);
    expect(window.location.href).toBe("");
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
    await screen.findByText(/Active on this console for hosted bot server My Test Guild/i);
  });

  // The "Connected" status must be real across a page reload, not just
  // immediately after a successful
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
    await screen.findByText(/Active on this console for hosted bot server My Test Guild/i);
    expect(screen.queryByRole("button", { name: /Authorize/i })).toBeNull();
  });

  // After a /register failure (needsReauth, a 502 from mentat, etc.), the
  // guild picker must not stay rendered forever with only an error message
  // and no way to restart the flow, since "Authorize" only renders when
  // ownedGuilds is null. A failure must clear it so the operator can try
  // again.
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

  // Step 3 must not generate the token and restart without the operator's
  // input or acknowledgement: it pauses, lets the operator know a restart is
  // needed, and provides a timer and a button to restart. Minting the token
  // and restarting must also not happen in the same request, or the token
  // would only ever appear at the exact moment the restart was already under
  // way -- no real window to copy it first. /enable only persists config +
  // mints the token; a separate /restart call (triggered by the
  // countdown/button) does the actual restart. These four tests cover: the token appears immediately, the
  // restart itself is what's gated behind the countdown, the automatic
  // expiry, and the skip-ahead button -- for the Enable path specifically.
  // The identical countdown mechanism on Save Roles (no token to show
  // first, so no reordering needed there) is already exercised by the
  // "Restart Now" click threaded through the existing role-ids tests above.
  it("reveals the token immediately after confirming Enable", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    mockPost.mockResolvedValue({ token: exampleValue3 } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /Self Hosted/i }));
    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Enable Bot/i }));
    await screen.findByText(/This lets the configured Discord roles/i);
    fireEvent.click(await screen.findByRole("button", { name: /^Enable$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/api/settings/discord-bot/enable", expect.anything()));
    expect(await screen.findByDisplayValue(exampleValue3)).toBeInTheDocument();
  });

  // Disable gives the operator a way back to "never configured" after
  // Enable/Save Roles/Regenerate Token. These three tests cover the confirm gate, the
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

  // The hosted bot service has no call that unregisters a server, so Disable
  // Bot cannot tell it. The page says so, before and after, and names how to
  // remove the bot.
  describe("disabling a hosted bot", () => {
    const enabledHosted = { enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedBotConnectedGuildName: "Fleetyard" };
    const disabledState = { enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null };

    it("tells the operator before and while the bot is enabled that the hosted service is not told", async () => {
      mockApi.mockResolvedValue(enabledHosted as never);
      render(<DiscordBotSection />);
      await screen.findByText("Enabled");
      expect(screen.getByText(/no way to tell the hosted bot service/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /Disable Bot/i }));
      const dialog = await screen.findByText(/you'll go through setup again to re-enable it/i);
      // Conditional: a hosted setup that was never invited has no bot in the server to remove.
      expect(dialog.textContent).toMatch(/If the bot was added to your Discord server, it stays there until you remove it/);
      expect(dialog.textContent).not.toMatch(/The bot stays in your Discord server/);
      expect(dialog.textContent).toMatch(/Server Settings, then Integrations/);
      expect(dialog.textContent).not.toMatch(/its record|keeps a record/i);
    });

    it("shows where the bot still is after a hosted bot was disabled, without calling the hosted service", async () => {
      mockApi
        .mockResolvedValueOnce(enabledHosted as never)
        .mockResolvedValue(disabledState as never);
      mockPost.mockResolvedValue({ ok: true } as never);
      render(<DiscordBotSection />);
      await screen.findByText("Enabled");
      fireEvent.click(screen.getByRole("button", { name: /Disable Bot/i }));
      await screen.findByText(/you'll go through setup again to re-enable it/i);
      fireEvent.click(screen.getByRole("button", { name: /^Disable$/i }));

      await screen.findByText(/The bot is disabled on this console\. This console has no way to tell the hosted bot service/i);
      expect(screen.getByText(/If the bot was added to your Discord server, it is still there/i)).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/and the bot is still in your Discord server/i);
      // The page claims only what the console knows: no word on what the hosted service keeps.
      expect(document.body.textContent).not.toMatch(/its record|keeps a record/i);
      // Only the console's own disable call went out; there is no call for the
      // hosted service to receive.
      expect(mockPost.mock.calls.map(([path]) => path)).toEqual(["/api/settings/discord-bot/disable"]);
    });

    it("does not claim the bot is in the Discord server when a hosted setup was never connected to one", async () => {
      mockApi.mockResolvedValue({ ...enabledHosted, hostedBotConnectedGuildName: null } as never);
      render(<DiscordBotSection />);
      await screen.findByText("Enabled");
      expect(screen.getByText(/If the bot was added to your Discord server, it stays there/i)).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/The bot stays in your Discord server/);
    });

    it("says nothing about the hosted service when a self-hosted bot is disabled", async () => {
      mockApi
        .mockResolvedValueOnce({ ...enabledHosted, deploymentChoice: "self-hosted", hostedBotConnectedGuildName: null } as never)
        .mockResolvedValue(disabledState as never);
      mockPost.mockResolvedValue({ ok: true } as never);
      render(<DiscordBotSection />);
      await screen.findByText("Enabled");
      expect(screen.queryByText(/no way to tell the hosted bot service/i)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /Disable Bot/i }));
      const dialog = await screen.findByText(/you'll go through setup again to re-enable it/i);
      expect(dialog.textContent).not.toMatch(/hosted bot service/i);
      fireEvent.click(screen.getByRole("button", { name: /^Disable$/i }));

      await screen.findByText(/Which are you using/i);
      expect(screen.queryByText(/If the bot was added to your Discord server/i)).toBeNull();
    });

    it("drops the notice once a new connection is started", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      mockApi
        .mockResolvedValueOnce(enabledHosted as never)
        .mockResolvedValue(disabledState as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=" + SYNTHETIC_DISCORD_ID + "&state=real-state" });
        return Promise.resolve({ ok: true });
      });
      render(<DiscordBotSection />);
      await screen.findByText("Enabled");
      fireEvent.click(screen.getByRole("button", { name: /Disable Bot/i }));
      await screen.findByText(/you'll go through setup again to re-enable it/i);
      fireEvent.click(screen.getByRole("button", { name: /^Disable$/i }));
      await screen.findByText(/The bot is disabled on this console/i);

      fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
      fireEvent.click(await screen.findByRole("button", { name: /^Connect Bot$/i }));

      await screen.findByRole("button", { name: /Connecting…/i });
      expect(screen.queryByText(/The bot is disabled on this console/i)).toBeNull();
    });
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

  // The wizard must tell the operator that inviting the bot to their
  // Discord server is a separate, required, external step ("Authorize" only
  // verifies ownership and registers with mentat -- it can never add the
  // bot to a guild itself, since that needs Discord's `bot` OAuth scope,
  // not the `identify guilds` scope this component's own OAuth round trip
  // uses). These tests cover the popup opening with the real invite link,
  // and the "welcome back" acknowledgement once the operator closes it --
  // in both the wizard's step 1 and the already-enabled management view.
  // "Add to Discord" lives inside wizard step 1's "Add bot to Discord"
  // content (choice === "hosted"), not on the raw picker -- reaching it
  // requires picking "Hosted bot" first, which silently persists the choice
  // and mints the adapter token in the background before this content
  // renders.
  it("opens the real Discord bot-invite link in a popup from wizard step 1's Add bot to Discord content, and shows a welcome-back message once the operator returns", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, hostedServiceConfigured: true, autoInviteDiscordClientId: SYNTHETIC_DISCORD_ID } as never);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue3 } as never);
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
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: true, autoInviteDiscordClientId: SYNTHETIC_DISCORD_ID } as never);
    render(<DiscordBotSection />);
    expect(await screen.findByRole("button", { name: /Connect Bot/i })).toBeInTheDocument();
    expect(screen.queryByText("The hosted bot service is not configured on this console.")).toBeNull();
  });

  it("also offers Add to Discord alongside Authorize once the adapter is enabled", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: true, autoInviteDiscordClientId: SYNTHETIC_DISCORD_ID } as never);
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

  // The fully-automated auto-invite flow -- one button, one Discord consent
  // screen, no separate Discord Application to configure. Shipped
  // alongside the manual registration flow, which sits behind an
  // "Advanced" disclosure -- see the dedicated advanced-disclosure test
  // below for that half.
  describe("auto-invite flow", () => {
    async function reachStep1HostedBranch() {
      mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/settings/discord-bot/choice") return Promise.resolve({ ok: true });
        if (path === "/api/settings/discord-bot/enable") return Promise.resolve({ ok: true, token: exampleValue3 });
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=" + SYNTHETIC_DISCORD_ID + "&state=real-state" });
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

    it("shows the Connect Bot button as the primary step-1 action, with the manual flow reachable only behind Advanced", async () => {
      await reachStep1HostedBranch();
      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).toBeInTheDocument();
      // The manual flow's Client ID/Secret/Redirect URI fields are not
      // presented as part of the primary, unconditional step-1 content --
      // they're nested inside this explicit, opt-in disclosure instead.
      const advancedSummary = screen.getByText(/Manual Connection/i);
      expect(advancedSummary.closest("details")).toContainElement(screen.getByLabelText(/Client ID/i));
    });

    it("clicking Connect Bot opens a blank popup synchronously (preserving transient activation), then navigates it to the returned authorizeUrl", async () => {
      const fakePopup = { closed: false, close: vi.fn(), location: { href: "" } };
      const openSpy = vi.spyOn(window, "open").mockReturnValue(fakePopup as never);
      await reachStep1HostedBranch();

      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      // window.open() must be called SYNCHRONOUSLY with the click, before the startAutoInvite() await --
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

    it("transitions to the waiting-for-owner state when the return page reports success, and keeps Continue locked until the owner confirms", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", reclaimed: false }); });

      await screen.findByText(/Request sent. check Discord to confirm the connection\./i);
      // ok:true here means "staged, owner notified," not "connected" --
      // there is no separate invite-acknowledgement checkbox for this flow
      // (unlike the manual flow's own, since the single consent screen already
      // covers both bot-install and ownership verification).
      expect(screen.queryByText(/I've invited the bot to this Discord server/i)).toBeNull();
      // A request that was sent is not a connection: nothing is connected yet,
      // so the next step stays locked and says why.
      expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();
      expect(screen.getByText(/Continue unlocks once the bot is connected above/i)).toBeInTheDocument();
    });

    it("keeps Continue locked after Start Again, with the line under it saying why", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });
      await screen.findByText(/Request sent. check Discord to confirm the connection\./i);

      fireEvent.click(screen.getByRole("button", { name: /^Start Again$/i }));

      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();
      expect(screen.getByText(/Continue unlocks once the bot is connected above/i)).toBeInTheDocument();
    });

    // The connection that was confirmed leaves its client state behind, and
    // Disable Bot only changed the console: choosing Hosted Bot again showed
    // "Request sent" with Continue unlocked although nothing had been sent.
    it("starts the hosted step clean after Disable Bot: Connect Bot, no Request sent screen, Continue locked", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      const server = { enabled: false, roleIds: { player: [] as string[], moderator: [] as string[], admin: [] as string[] }, tokenConfigured: false, deploymentChoice: null as string | null, hostedBotConnectedGuildName: null as string | null };
      mockApi.mockImplementation((path: string) => {
        if (String(path).includes("confirmation-status")) return Promise.resolve({ status: "confirmed", guildName: "Fleetyard" } as never);
        return Promise.resolve({ ...server } as never);
      });
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=" + SYNTHETIC_DISCORD_ID + "&state=real-state" });
        if (path === "/api/settings/discord-bot/role-ids") Object.assign(server, { enabled: true, tokenConfigured: true, deploymentChoice: "hosted", hostedBotConnectedGuildName: "Fleetyard" });
        if (path === "/api/settings/discord-bot/disable") Object.assign(server, { enabled: false, tokenConfigured: false, deploymentChoice: null, hostedBotConnectedGuildName: null });
        return Promise.resolve({ ok: true });
      });
      render(<DiscordBotSection />);
      await screen.findByText(/Which are you using/i);
      fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
      await screen.findByText(/Add bot to Discord/i);
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      // The owner confirms: the wizard moves on, and the console is connected.
      vi.useFakeTimers();
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      vi.useRealTimers();
      expect(screen.getByRole("heading", { name: "Access Roles" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
      fireEvent.click(await screen.findByRole("button", { name: /^Save Roles$/i }));
      fireEvent.click(await screen.findByRole("button", { name: /^Save$/i }));
      await screen.findByText("Enabled");

      fireEvent.click(screen.getByRole("button", { name: /Disable Bot/i }));
      await screen.findByText(/you'll go through setup again to re-enable it/i);
      fireEvent.click(screen.getByRole("button", { name: /^Disable$/i }));
      await screen.findByText(/Which are you using/i);

      fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
      await screen.findByText(/Add bot to Discord/i);
      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).not.toBeDisabled();
      expect(screen.queryByText(/Request sent/i)).toBeNull();
      expect(screen.queryByText(/already connected/i)).toBeNull();
      expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();
      expect(screen.getByText(/Continue unlocks once the bot is connected above/i)).toBeInTheDocument();
      expect(window.localStorage.getItem(CONFIRMATION_POLL_KEY)).toBeNull();
    });

    // "Start over" only resets the VISIBLE state client-side -- there is no
    // cancel endpoint, so mentat's staged registration (holding a copy of
    // the adapter token) can still complete later if the owner confirms.
    // The token/console-affecting buttons must stay guarded regardless of
    // what "Start Again" does to the on-screen status, until mentat's own
    // pendingOwnerConfirmations TTL (15 minutes) would have discarded the
    // record anyway.
    it("keeps Regenerate Token/Save Roles/Disable guarded after Start Again, until mentat's own 15-minute confirmation TTL elapses", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=" + SYNTHETIC_DISCORD_ID + "&state=real-state" });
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

    // ─── The completion-signal poll: Core learning when the Discord owner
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
      expect(screen.getByText(/This server is active on this console:/i)).toBeInTheDocument();
      expect(screen.getAllByText("Fleetyard").length).toBeGreaterThan(0);
    });

    const ABANDON = "/api/integrations/discord/hosted-bot/auto-invite/abandon";
    const SETTINGS_STATE = "/api/settings/discord-bot";

    // Connects, then lets the confirmation poll answer `status`. Afterwards
    // the console reports what it did on its own side: the adapter that the
    // hosted setup turned on is off again.
    async function endAttemptWithPollStatus(status: string) {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });
      mockApi.mockImplementation((path: string) => {
        if (String(path).includes("confirmation-status")) return Promise.resolve({ status } as never);
        return Promise.resolve({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
      });
      vi.useFakeTimers();
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    }

    for (const [status, reason] of [
      ["denied", /The server owner denied the request on Discord/i],
      ["owner_changed", /ownership changed on Discord/i],
      ["timed_out", /didn't respond in time/i],
      ["failed", /could not finish the connection/i],
      ["expired", /request expired/i]
    ] as const) {
      it(`returns to step 1 with the next step named when the hosted service reports ${status}`, async () => {
        await endAttemptWithPollStatus(status);

        expect(screen.getByText(reason)).toBeInTheDocument();
        // What the operator needs next, and what may be left behind.
        expect(screen.getByText(/The bot token that was shared was replaced/i)).toBeInTheDocument();
        expect(screen.getByText(/may already be in your Discord server/i)).toBeInTheDocument();
        expect(screen.getByText(/Select Connect Bot to try again/i)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /^Connect Bot$/i })).not.toBeDisabled();
        expect(screen.queryByText(/Request sent/i)).toBeNull();
        expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();
        expect(window.localStorage.getItem(CONFIRMATION_POLL_KEY)).toBeNull();
        // The console saw the end itself, so the page does not report it again,
        // and it reads the state the console left behind.
        expect(mockPost).not.toHaveBeenCalledWith(ABANDON, expect.anything());
        expect(mockApi.mock.calls.filter(([path]) => path === SETTINGS_STATE).length).toBeGreaterThan(1);
      });
    }

    it("sends the wizard back from step 2 to step 1 when the attempt ends while the operator is already on a later step", async () => {
      // A reload in the middle of the wait restores the saved wizard step and the
      // poll that was still running.
      window.localStorage.setItem("arrakis.discordAdapterChoice", "hosted");
      window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: 2, choice: "hosted", player: "", moderator: "", admin: "" }));
      window.localStorage.setItem(CONFIRMATION_POLL_KEY, JSON.stringify({ confirmationId: "confirmation-abc", deadline: Date.now() + 20 * 60 * 1000 }));
      mockApi.mockImplementation((path: string) => {
        if (String(path).includes("confirmation-status")) return Promise.resolve({ status: "failed" } as never);
        return Promise.resolve({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: "hosted" } as never);
      });
      vi.useFakeTimers();
      render(<DiscordBotSection />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole("heading", { name: "Access Roles" })).toBeInTheDocument();

      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

      expect(screen.queryByRole("heading", { name: "Access Roles" })).toBeNull();
      expect(screen.getByText(/Select Connect Bot to try again/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).toBeInTheDocument();
    });

    it("keeps waiting while the hosted service still reports the request as pending", async () => {
      await endAttemptWithPollStatus("pending");
      expect(screen.getByText(/Request sent. check Discord to confirm the connection/i)).toBeInTheDocument();
      expect(screen.queryByText(/Select Connect Bot to try again/i)).toBeNull();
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
      expect(screen.getByText(/Select Connect Bot to try again/i)).toBeInTheDocument();
      // Only the page knows the wait ran out, so it tells the console.
      expect(mockPost).toHaveBeenCalledWith("/api/integrations/discord/hosted-bot/auto-invite/abandon", {});
    }, 20000);

    it("persists the poll across an unmount/remount (accordion collapse/reopen) so it doesn't silently revert to idle mid-wait", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      const { unmount } = render(<DiscordBotSection />);
      mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=" + SYNTHETIC_DISCORD_ID + "&state=real-state" });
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

    // "Start Again" must clear the persisted confirmation poll -- otherwise a later reload/remount
    // silently resurrects "waiting-for-owner" for a request the operator
    // explicitly abandoned on screen, contradicting "Start Again" resetting
    // this screen.
    it("Start Again clears the persisted confirmation poll so a later remount does NOT resurrect waiting-for-owner", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=" + SYNTHETIC_DISCORD_ID + "&state=real-state" });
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

    // The hosted service can fail after the operator approved on Discord. It
    // shows its own error page in the popup, which the operator then closes, and
    // the console hears nothing: the page must end the attempt itself.
    it("ends the attempt, tells the console and returns to step 1 when the operator closes the popup before any outcome arrives", async () => {
      const fakePopup = { closed: false, close: vi.fn(), location: { href: "" } };
      vi.spyOn(window, "open").mockReturnValue(fakePopup as never);
      // Fake timers are enabled only AFTER reaching step 1 -- reachStep1HostedBranch()
      // itself relies on findByText's real-timer-based polling, matching the
      // existing "opens the real Discord bot-invite link..." test's own
      // ordering for the identical reason.
      await reachStep1HostedBranch();
      vi.useFakeTimers();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole("button", { name: /Connecting…/i })).toBeInTheDocument();

      fakePopup.closed = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(500 + 1500); });

      expect(mockPost).toHaveBeenCalledWith("/api/integrations/discord/hosted-bot/auto-invite/abandon", {});
      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).not.toBeDisabled();
      expect(screen.getByText(/The Discord window was closed before the connection finished/i)).toBeInTheDocument();
      expect(screen.getByText(/Select Connect Bot to try again/i)).toBeInTheDocument();
      expect(screen.queryByText(/Could not connect/i)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("still returns to step 1 when the console cannot be told that the popup was closed", async () => {
      const fakePopup = { closed: false, close: vi.fn(), location: { href: "" } };
      vi.spyOn(window, "open").mockReturnValue(fakePopup as never);
      await reachStep1HostedBranch();
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=" + SYNTHETIC_DISCORD_ID + "&state=real-state" });
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/abandon") return Promise.reject(new Error("offline"));
        return Promise.resolve({ ok: true });
      });
      vi.useFakeTimers();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      fakePopup.closed = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(500 + 1500); });

      expect(screen.getByText(/Select Connect Bot to try again/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Connect Bot$/i })).not.toBeDisabled();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    // What the page says follows what the console answers to "the attempt was abandoned".
    async function closePopupAndAbandon(abandonAnswer: () => Promise<unknown>) {
      const fakePopup = { closed: false, close: vi.fn(), location: { href: "" } };
      vi.spyOn(window, "open").mockReturnValue(fakePopup as never);
      await reachStep1HostedBranch();
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=" + SYNTHETIC_DISCORD_ID + "&state=real-state" });
        if (path === ABANDON) return abandonAnswer() as never;
        return Promise.resolve({ ok: true });
      });
      vi.useFakeTimers();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      fakePopup.closed = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(500 + 1500); });
    }

    it("says the shared token was replaced only when the console says it replaced it", async () => {
      await closePopupAndAbandon(() => Promise.resolve({ ok: true, tokenReplaced: true, disabled: true }));
      expect(screen.getByText(/The bot token that was shared was replaced/i)).toBeInTheDocument();
    });

    it("does not claim a replacement when the console had no shared token to replace", async () => {
      await closePopupAndAbandon(() => Promise.resolve({ ok: true, tokenReplaced: false, disabled: false }));
      expect(screen.queryByText(/The bot token that was shared was replaced/i)).toBeNull();
      expect(screen.getByText(/no shared bot token to replace/i)).toBeInTheDocument();
      expect(screen.getByText(/Select Connect Bot to try again/i)).toBeInTheDocument();
    });

    it("says that nothing was changed when the console could not ask the hosted service", async () => {
      await closePopupAndAbandon(() => Promise.resolve({ ok: true, tokenReplaced: false, disabled: false, unverified: true }));
      expect(screen.queryByText(/The bot token that was shared was replaced/i)).toBeNull();
      expect(screen.getByText(/could not be reached, or gave no usable answer, to check whether the connection finished, so nothing was changed/i)).toBeInTheDocument();
    });

    it("does not claim a replacement when the console could not be told", async () => {
      await closePopupAndAbandon(() => Promise.reject(new Error("offline")));
      expect(screen.queryByText(/The bot token that was shared was replaced/i)).toBeNull();
      expect(screen.getByText(/could not be told that the attempt ended/i)).toBeInTheDocument();
    });

    it("shows no ended attempt when the console found the owner had already confirmed", async () => {
      await closePopupAndAbandon(() => Promise.resolve({ ok: true, tokenReplaced: false, disabled: false, confirmed: true }));
      expect(screen.queryByText(/Select Connect Bot to try again/i)).toBeNull();
      expect(screen.queryByText(/The Discord window was closed before the connection finished/i)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("does not end the attempt when the outcome arrives just after the popup closed itself", async () => {
      const fakePopup = { closed: false, close: vi.fn(), location: { href: "" } };
      vi.spyOn(window, "open").mockReturnValue(fakePopup as never);
      await reachStep1HostedBranch();
      vi.useFakeTimers();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      // The return page posts its outcome and closes itself a moment later.
      act(() => { finishInPopup({ ok: true, guildName: "Fleetyard", confirmationId: "confirmation-abc" }); });
      fakePopup.closed = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(500 + 1500 + 500); });

      expect(mockPost).not.toHaveBeenCalledWith("/api/integrations/discord/hosted-bot/auto-invite/abandon", expect.anything());
      expect(screen.getByText(/Request sent. check Discord to confirm the connection/i)).toBeInTheDocument();
    });

    it("re-reads the console's state after a failed outcome, which has already replaced the token", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });
      const readsBefore = mockApi.mock.calls.filter(([path]) => path === "/api/settings/discord-bot").length;

      act(() => { finishInPopup({ ok: false, reason: "discord_unreachable" }); });

      await screen.findByText(/Could not reach Discord/i);
      await waitFor(() => expect(mockApi.mock.calls.filter(([path]) => path === "/api/settings/discord-bot").length).toBeGreaterThan(readsBefore));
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

    it("the manual (advanced) flow is fully reachable and functional behind the disclosure", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      // The manual flow's own controls (renderHostedBotConnection())
      // must still exist and work.
      expect(screen.getByRole("button", { name: /^Add to Discord$/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Authorize/i })).toBeInTheDocument();
    });

    it("disables the manual flow's own Connect/Register actions while an auto-invite request is in flight", async () => {
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);
      await reachStep1HostedBranch();
      expect(screen.getByRole("button", { name: /Authorize/i })).not.toBeDisabled();

      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      // A stale-token race: mentat holds a COPY of the adapter token
      // captured when /auto-invite/start staged the request. Letting the
      // operator run the manual flow's own Connect/Register concurrently (or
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

    it("shows the already-connected indicator, not the primary CTA, when a guild is already connected via the manual flow", async () => {
      mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
      seedOwnedGuilds([{ id: "111111111111111111", name: "My Test Guild", owner: true }]);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/settings/discord-bot/choice") return Promise.resolve({ ok: true });
        if (path === "/api/settings/discord-bot/enable") return Promise.resolve({ ok: true, token: exampleValue3 });
        if (path === "/api/integrations/discord/hosted-bot/register") return Promise.resolve({ ok: true });
        return Promise.resolve({ ok: true });
      });
      render(<DiscordBotSection />);
      await screen.findByText(/Which are you using/i);
      fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));
      await screen.findByText(/Which server is this for/i);
      fireEvent.click(screen.getByText("My Test Guild"));
      fireEvent.click(screen.getByRole("button", { name: /^Register$/i }));

      await screen.findByText(/This server is active on this console:/i);
      expect(screen.queryByRole("button", { name: /^Connect Bot$/i })).toBeNull();
    });

    it("disables Regenerate Token/Save Roles/Disable in the enabled management view while a new auto-invite request is in flight", async () => {
      mockApi.mockResolvedValue({ enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted" } as never);
      mockPost.mockImplementation((path: string) => {
        if (path === "/api/integrations/discord/hosted-bot/auto-invite/start") return Promise.resolve({ authorizeUrl: "https://discord.com/oauth2/authorize?client_id=" + SYNTHETIC_DISCORD_ID + "&state=real-state" });
        return Promise.resolve({ ok: true });
      });
      vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn(), location: { href: "" } } as never);

      render(<DiscordBotSection />);
      await screen.findByRole("button", { name: /^Connect Bot$/i });
      expect(screen.getByRole("button", { name: /^Regenerate Token$/i })).not.toBeDisabled();

      fireEvent.click(screen.getByRole("button", { name: /^Connect Bot$/i }));
      await screen.findByRole("button", { name: /Connecting…/i });

      // Regenerate Token invalidates the exact adapter token this request just sent to
      // mentat as part of staging -- mentat's own pending record holds a
      // copy captured at that moment, so regenerating afterward silently
      // desyncs it. Save Roles and Disable both restart/reset the
      // console, which would also break the in-flight request.
      expect(screen.getByRole("button", { name: /^Regenerate Token$/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /^Save Roles$/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /^Disable Bot$/i })).toBeDisabled();
    });
  });

  // The hosted-bot connection's own, independent Discord Application
  // config, shown whenever choice === "hosted", deliberately separate from
  // Settings -> Discord OAuth.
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

    fireEvent.change(screen.getByPlaceholderText(/Discord application client secret/i), { target: { value: exampleValue4 } });
    fireEvent.click(screen.getByRole("button", { name: /^Save Connection$/i }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/settings/discord-bot/oauth-config",
      { clientId: "999999999999999999", redirectUri: "https://example.com/callback" }
    ));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      "/api/settings/discord-bot/oauth-secret",
      { secret: exampleValue4 }
    ));
    await screen.findByText(/^Saved\.$/i);
    // The secret field clears after a successful save -- it's never
    // echoed back, so nothing should linger in the input either.
    expect(screen.queryByDisplayValue(exampleValue4)).toBeNull();
  });

  // "Add bot to Discord" is step 1 -- this confirms the OAuth config
  // independence another way: reaching step 1's Discord-connection content
  // (and its Add to Discord / Authorize buttons) never requires the OAuth
  // app to already be configured. An unconfigured app shows as "not yet
  // configured" text, not a gate blocking the rest of the step.
  it("never requires the hosted-bot OAuth config to be filled in before the Discord-connection buttons are reachable -- the two are independent", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false } as never);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue3 } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await screen.findByText(/Add bot to Discord/i);
    expect(await screen.findByText(/Application Details/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Add to Discord$/i })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: /Authorize/i })).not.toBeDisabled();
  });

  // End-to-end coverage of the 3-step order -- 1) add bot to Discord,
  // 2) configure roles, 3) restart -- as one continuous flow, not just its
  // individual pieces.
  it("Continue on step 1 stays disabled until a guild is actually registered, then unlocks the rest of the 3-step flow", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    seedOwnedGuilds([{ id: "111111111111111111", name: "My Test Guild", owner: true }]);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue3 } as never);

    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await screen.findByText(/Which server is this for/i);
    // Continue is disabled -- no guild registered yet.
    expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();

    fireEvent.click(screen.getByText("My Test Guild"));
    fireEvent.click(screen.getByRole("button", { name: /^Register$/i }));
    await screen.findByText(/Active on this console for hosted bot server My Test Guild/i);

    const continueButton = screen.getByRole("button", { name: /^Continue$/i });
    // Continue also requires an explicit "I've invited the bot"
    // acknowledgement, not just a registered guild -- the two are
    // otherwise independent actions.
    expect(continueButton).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /invited the bot/i }));
    expect(continueButton).not.toBeDisabled();
    fireEvent.click(continueButton);

    await screen.findByRole("heading", { name: "Access Roles" });
    fireEvent.change(screen.getByLabelText(/Player role ID/i), { target: { value: "222222222222222222" } });
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));

    // Step 3 for the hosted path: "Save Roles" (updateRoleIds), not
    // "Enable Bot" -- the adapter was enabled when the
    // connection in step 1 was made.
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

  // Picking "Hosted bot" must not be a one-way door -- step 1's own content
  // switches away from the picker, so there must be a way back to it short
  // of actually completing a real Discord OAuth authorization. Confirms
  // "Change" genuinely re-shows the picker from step 1's own hosted
  // content, not just from steps 2/3 (already covered by the "Setting up
  // indicator" tests above, which only exercise the self-hosted path).
  it("Change on step 1's Add bot to Discord content genuinely returns to the picker, not just steps 2/3", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue3 } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await screen.findByText(/Add bot to Discord/i);
    expect(document.querySelector(".settings-wizard-current-choice")).toHaveTextContent("Hosted Bot");
    fireEvent.click(screen.getByRole("button", { name: /^Change$/i }));

    await screen.findByText(/Which are you using/i);
    expect(screen.queryByText(/Add bot to Discord/i)).toBeNull();
  });

  // The silent hosted-path token mint must not reveal the full
  // one-time-secret "copy it before leaving this page" banner the instant
  // "Hosted bot" is clicked -- alarming and unexplained, unlike the
  // self-hosted path's own handoff panel that actually tells the operator
  // what to do with it. The hosted path never needs the operator to see
  // this token at all (mentat's own registration call forwards it
  // server-side).
  it("does not reveal the token banner for the silent hosted-path mint", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: false, deploymentChoice: null } as never);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue5 } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Which are you using/i);
    fireEvent.click(screen.getByRole("button", { name: /^Hosted bot$/i }));

    await screen.findByText(/Add bot to Discord/i);
    expect(screen.queryByDisplayValue(exampleValue5)).toBeNull();
    expect(screen.queryByText(/copy it before leaving this page/i)).toBeNull();
  });

  // The operator shouldn't have to type the Redirect URI: the path is fixed
  // by the route's own code; only the domain varies per self-hosted install,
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

  // Every failure lands in the one alert at the top of the section, which
  // can be far above the button that caused it. The alert is scrolled into
  // view and focused when it appears.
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

  // Save Roles must give a visible result.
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

// Hosted bot path: the hosted service cannot yet confirm an unregister, a revocation or a role sync, so
// this console may only say what is active HERE, and must say plainly that the rest is not verified.
describe("DiscordBotSection hosted path is not verified end to end", () => {
  const NOT_VERIFIED = /Not verified end to end\./;
  const roles = { player: [], moderator: [], admin: [] };
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.stubGlobal("BroadcastChannel", TestChannel);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("wizard step 1 on the hosted path shows the notice", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: roles, tokenConfigured: false, deploymentChoice: "hosted", hostedServiceConfigured: true } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/Add bot to Discord/i);
    expect(screen.getByText(NOT_VERIFIED)).toBeInTheDocument();
    expect(screen.getByText(/cannot yet confirm to this console that a disconnect, a revoked access or a role change has taken effect there/i)).toBeInTheDocument();
  });

  it("the enabled hosted view shows the notice and calls the connection active here, never connected or confirmed", async () => {
    mockApi.mockResolvedValue({
      enabled: true, roleIds: roles, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: true,
      hostedBotConnectedGuildId: "111111111111111111", hostedBotConnectedGuildName: "My Test Guild"
    } as never);
    const { container } = render(<DiscordBotSection />);
    await screen.findByText(/This server is active on this console:/i);
    expect(screen.getByText(NOT_VERIFIED)).toBeInTheDocument();
    expect(screen.getAllByText(/Not confirmed by the hosted bot service\./).length).toBeGreaterThan(0);
    expect(container.textContent).not.toMatch(/already connected|Connected to hosted bot/i);
  });

  it("the manual connection also says active on this console, not confirmed", async () => {
    mockApi.mockResolvedValue({
      enabled: true, roleIds: roles, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: true,
      hostedBotConnectedGuildId: "111111111111111111", hostedBotConnectedGuildName: "My Test Guild"
    } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/This server is active on this console:/i);
    fireEvent.click(screen.getByText("Manual Connection"));
    expect(screen.getByText(/Active on this console for hosted bot server My Test Guild\. Not confirmed by the hosted bot service\./)).toBeInTheDocument();
  });

  it("the self-hosted path never shows the hosted notice", async () => {
    mockApi.mockResolvedValue({ enabled: true, roleIds: roles, tokenConfigured: true, deploymentChoice: "self-hosted", hostedServiceConfigured: true } as never);
    const { container } = render(<DiscordBotSection />);
    await screen.findByText("Enabled");
    expect(container.textContent).not.toMatch(/Not verified end to end|hosted bot service/i);
  });

  it("with no hosted service configured there is no hosted notice to show", async () => {
    mockApi.mockResolvedValue({ enabled: false, roleIds: roles, tokenConfigured: false, deploymentChoice: "hosted", hostedServiceConfigured: false } as never);
    render(<DiscordBotSection />);
    await screen.findByText(/The hosted bot service is not configured on this console/i);
    expect(screen.queryByText(NOT_VERIFIED)).toBeNull();
  });
});

// The signed registration read (#1852). What may be said depends only on a read made while this
// page is open, and never goes further than what the service confirmed.
describe("DiscordBotSection registration read", () => {
  const ROUTE = "/api/integrations/discord/hosted-bot/registration";
  const CHECKED_AT = "2027-01-15T08:00:00.000Z";
  const CONFIRMED = /The hosted bot service confirms that this server is registered with this console\./;
  const NOT_CONFIRMED = /Not confirmed by the hosted bot service\./;
  const NAME = "A-very-long-Discord-server-name-without-any-spaces-that-has-to-wrap-on-a-small-phone-screen-somewhere";
  const connected = {
    enabled: true, roleIds: { player: [], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: true,
    hostedControlConfigured: true, hostedBotConnectedGuildId: SYNTHETIC_DISCORD_ID, hostedBotConnectedGuildName: NAME
  };
  const confirmed = { state: "confirmed", checkedAt: CHECKED_AT, roleMappingHash: "a".repeat(64), registrationUpdatedAt: CHECKED_AT };
  const answers = (...reads: unknown[]) => {
    let settings: unknown = connected;
    let next = 0;
    mockApi.mockImplementation(((path: string) => {
      if (path !== ROUTE) return Promise.resolve(settings);
      const read = reads[Math.min(next, reads.length - 1)];
      next += 1;
      return read instanceof Error ? Promise.reject(read) : Promise.resolve(read);
    }) as never);
    return { setSettings: (value: unknown) => { settings = value; } };
  };
  const reads = () => mockApi.mock.calls.filter(([path]) => path === ROUTE).length;

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.stubGlobal("BroadcastChannel", TestChannel);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("asks nothing and keeps today's text while the control address is not set", async () => {
    answers(confirmed).setSettings({ ...connected, hostedControlConfigured: false });
    const { container } = render(<DiscordBotSection />);
    await screen.findByText(/This server is active on this console:/);
    expect(reads()).toBe(0);
    expect(screen.getAllByText(NOT_CONFIRMED).length).toBeGreaterThan(0);
    expect(container.querySelector(".settings-hosted-status")).toBeNull();
    expect(screen.getByText(/cannot yet confirm to this console that a disconnect, a revoked access or a role change has taken effect there/)).toBeInTheDocument();
  });

  it("asks nothing without a connected server or on the self-hosted path", async () => {
    answers(confirmed).setSettings({ ...connected, hostedBotConnectedGuildId: null, hostedBotConnectedGuildName: null });
    const view = render(<DiscordBotSection />);
    await screen.findByRole("button", { name: "Connect Bot" });
    view.unmount();
    answers(confirmed).setSettings({ ...connected, deploymentChoice: "self-hosted" });
    render(<DiscordBotSection />);
    await screen.findByText("Connect Your Bot");
    expect(reads()).toBe(0);
  });

  it("says not confirmed until the answer is there", async () => {
    let answer: (value: unknown) => void = () => {};
    mockApi.mockImplementation(((path: string) => path === ROUTE ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve(connected)) as never);
    render(<DiscordBotSection />);
    expect(await screen.findByText("Checking with the hosted bot service...")).toBeInTheDocument();
    expect(screen.getAllByText(NOT_CONFIRMED).length).toBeGreaterThan(0);
    await act(async () => { answer(confirmed); });
    expect(screen.getAllByText(CONFIRMED).length).toBeGreaterThan(0);
    expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
  });

  const cases: Array<[string, unknown, RegExp[], boolean]> = [
    ["confirmed", confirmed, [CONFIRMED, /This does not show that the bot can reach this console\./], false],
    ["unreachable", { state: "unreachable", reason: "timeout", checkedAt: CHECKED_AT }, [/could not be reached to confirm this\./, /Last tried:/], true],
    ["older service", { state: "older_service", checkedAt: CHECKED_AT }, [/does not support confirmation yet\./], false],
    ["register again", { state: "register_again", checkedAt: CHECKED_AT }, [/This console has no usable key for this connection\./, /select Regenerate Token, then Connect Bot\./], false],
    ["suspended", { ...confirmed, state: "suspended" }, [/says that the bot was removed from this Discord server\./, /select Regenerate Token, then Connect Bot\./], true],
    ["unregistered", { ...confirmed, state: "unregistered", roleMappingHash: null }, [/no longer has this server registered with this console\./, /select Regenerate Token, then Connect Bot\./], true],
    ["refused signature", { state: "refused", reason: "unauthorized", checkedAt: CHECKED_AT }, [/does not accept this console's signature\./, /clock of the machine this console runs on/, /another console may have registered this server since/, /select Regenerate Token, then Connect Bot\./, /Nothing was changed on this console\./], true],
    ["refused, rate limit", { state: "refused", reason: "rate_limited", checkedAt: CHECKED_AT }, [/too many requests\./], true],
    ["refused, unavailable", { state: "refused", reason: "unavailable", checkedAt: CHECKED_AT }, [/cannot handle this request right now\./], true],
    ["refused, this server not checked", { state: "refused", reason: "server_check_failed", checkedAt: CHECKED_AT }, [/is working but could not check this server\. Try again later\. If this continues, connect this server again\./, /select Regenerate Token, then Connect Bot\./], true],
    ["refused as invalid", { state: "refused", reason: "invalid_request", checkedAt: CHECKED_AT }, [/The hosted bot service refused the request\./], true],
    ["refused by the proxy", { state: "refused", reason: "proxy_refused", checkedAt: CHECKED_AT }, [/The proxy in front of the hosted bot service refused the request\./], true],
    ["another console", { state: "refused", reason: "console_mismatch", checkedAt: CHECKED_AT }, [/registered with another console address\./, /select Regenerate Token, then Connect Bot\./], true],
    ["changed meanwhile", { state: "refused", reason: "changed", checkedAt: CHECKED_AT }, [/connection changed while it was being checked\./], true],
    ["an unknown reason", { state: "refused", reason: "<b>odd</b>", checkedAt: CHECKED_AT }, [/sent an answer this console does not understand\./], true],
    ["an unknown state", { state: "brand_new", checkedAt: CHECKED_AT }, [/sent an answer this console does not understand\./], true],
    ["a failed request to this console", new Error("offline"), [/This console could not check with the hosted bot service\./], true]
  ];
  // Phone widths: 320 and 390, as in browser-tests/responsive.mjs. jsdom has no layout, so this checks
  // that no text or button depends on the width and that a long server name is allowed to wrap.
  for (const width of [320, 390, 1280]) {
    for (const [name, read, texts, retry] of cases) {
      it(`${name} at ${width}px`, async () => {
        vi.spyOn(window, "innerWidth", "get").mockReturnValue(width);
        answers(read);
        const { container } = render(<DiscordBotSection />);
        for (const text of texts) expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
        const status = container.querySelector(".settings-hosted-status") as HTMLElement;
        expect(status).toHaveAttribute("role", "status");
        expect(status.textContent).not.toMatch(/undefined|Invalid Date|<b>/);
        expect(status.querySelector("[style]")).toBeNull();
        expect(within(status).queryAllByRole("button", { name: "Retry" })).toHaveLength(retry ? 1 : 0);
        expect(container.querySelector(".settings-auto-invite-already-connected")?.textContent).toContain(NAME);
        // Only a confirmed read replaces "Not confirmed", at every place that shows the connection.
        const isConfirmed = name === "confirmed";
        expect(screen.queryAllByText(NOT_CONFIRMED)).toHaveLength(isConfirmed ? 0 : 2);
        expect(screen.queryAllByText(CONFIRMED)).toHaveLength(isConfirmed ? 2 : 0);
        // The notice stays in every state, and nothing claims a removal, a revoked access or roles.
        const notice = container.querySelector(".settings-hosted-not-verified") as HTMLElement;
        expect(notice.textContent).toMatch(/Not verified end to end\./);
        expect(notice.textContent).toMatch(/only repeats what the hosted bot service answered/);
        expect(container.textContent).not.toMatch(/fully verified|confirmed it removed|roles? (is|are|was|were) confirmed/i);
      });
    }
  }

  it("Retry asks again and replaces the text", async () => {
    answers({ state: "unreachable", reason: "timeout", checkedAt: CHECKED_AT }, confirmed);
    const { container } = render(<DiscordBotSection />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    // The button goes away while the service is asked; the keyboard focus must not go with it.
    expect(container.querySelector(".settings-hosted-status")).toHaveFocus();
    expect((await screen.findAllByText(CONFIRMED)).length).toBe(2);
    expect(reads()).toBe(2);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("does not remember a confirmation: opening the page again asks again", async () => {
    answers(confirmed, { state: "unreachable", reason: "timeout", checkedAt: CHECKED_AT });
    const view = render(<DiscordBotSection />);
    await screen.findAllByText(CONFIRMED);
    view.unmount();
    render(<DiscordBotSection />);
    expect(await screen.findByText(/could not be reached to confirm this\./)).toBeInTheDocument();
    expect(screen.queryByText(CONFIRMED)).toBeNull();
  });

  it("drops the confirmation with the connection when the token is regenerated", async () => {
    const { setSettings } = answers(confirmed);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue6 } as never);
    const { container } = render(<DiscordBotSection />);
    await screen.findAllByText(CONFIRMED);
    setSettings({ ...connected, hostedBotConnectedGuildId: null, hostedBotConnectedGuildName: null });
    fireEvent.click(screen.getByRole("button", { name: "Regenerate Token" }));
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate" }));
    await screen.findByRole("button", { name: "Connect Bot" });
    expect(screen.queryByText(CONFIRMED)).toBeNull();
    expect(container.querySelector(".settings-hosted-status")).toBeNull();
    expect(container.textContent).toMatch(/only repeats what the hosted bot service answered/);
  });

  it("drops the confirmation when the token was regenerated but the settings could not be read again", async () => {
    answers(confirmed);
    mockPost.mockResolvedValue({ ok: true, token: exampleValue6 } as never);
    render(<DiscordBotSection />);
    await screen.findAllByText(CONFIRMED);
    mockApi.mockRejectedValue(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "Regenerate Token" }));
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate" }));
    await screen.findByText("offline");
    expect(screen.queryByText(CONFIRMED)).toBeNull();
  });

  // Regenerate Token is not on the wizard's page, so the wizard says how to get to it.
  it("the setup wizard names a recovery that exists there", async () => {
    answers({ state: "refused", reason: "unauthorized", checkedAt: CHECKED_AT }).setSettings({ ...connected, enabled: false });
    render(<DiscordBotSection />);
    expect(await screen.findByText("Finish this setup first. To connect this server again after that, select Regenerate Token, then Connect Bot.")).toBeInTheDocument();
    expect(screen.queryByText("To connect this server again, select Regenerate Token, then Connect Bot.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Regenerate Token" })).toBeNull();
  });

  it("asks again after the same server was registered again, and ignores the older answer", async () => {
    const pending: Array<(value: unknown) => void> = [];
    mockApi.mockImplementation(((path: string) => path === ROUTE ? new Promise((resolve) => { pending.push(resolve); }) : Promise.resolve(connected)) as never);
    mockPost.mockResolvedValue({ ok: true } as never);
    seedOwnedGuilds([{ id: SYNTHETIC_DISCORD_ID, name: NAME, owner: true }]);
    render(<DiscordBotSection />);
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.click(screen.getByText("Manual Connection"));
    fireEvent.click(screen.getByRole("button", { name: NAME }));
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => { pending[0](confirmed); });
    expect(screen.queryByText(CONFIRMED)).toBeNull();
    await act(async () => { pending[1](confirmed); });
    expect(screen.getAllByText(CONFIRMED)).toHaveLength(2);
  });

  it("the setup wizard shows the same confirmation", async () => {
    answers(confirmed).setSettings({ ...connected, enabled: false });
    render(<DiscordBotSection />);
    await screen.findByText(/Add bot to Discord/i);
    expect(await screen.findAllByText(CONFIRMED)).toHaveLength(2);
    expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
  });
});

// What the console says about the roles at the hosted bot service (#1774). "Holds the same roles"
// is shown only for the state `synced`, and never as proof that the bot works.
describe("DiscordBotSection hosted role sync", () => {
  const READ = "/api/integrations/discord/hosted-bot/registration";
  const SEND = "/api/integrations/discord/hosted-bot/roles/sync";
  const SAVE = "/api/settings/discord-bot/role-ids";
  const CHECKED_AT = "2027-01-15T08:00:00.000Z";
  const SAME = /The hosted bot service holds the same Player, Moderator and Admin roles as this console\./;
  const AGAIN = "Send Roles Again";
  const connected = {
    enabled: true, roleIds: { player: ["900000000000000001"], moderator: [], admin: [] }, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: true,
    hostedControlConfigured: true, hostedBotConnectedGuildId: SYNTHETIC_DISCORD_ID, hostedBotConnectedGuildName: "Fleetyard"
  };
  const read = (roleSync: unknown, more = {}) => ({ state: "confirmed", checkedAt: CHECKED_AT, roleMappingHash: "a".repeat(64), registrationUpdatedAt: CHECKED_AT, roleSync, ...more });
  // The reads answer in turn; the last one is repeated.
  const setup = (answers: unknown[], settings: unknown = connected) => {
    let next = 0;
    mockApi.mockImplementation(((path: string) => {
      if (path !== READ) return Promise.resolve(settings);
      const answer = answers[Math.min(next, answers.length - 1)];
      next += 1;
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    }) as never);
  };
  const posts = (replies: Record<string, unknown>) => mockPost.mockImplementation(((path: string) => {
    const reply = replies[path] ?? { ok: true };
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  }) as never);
  const reads = () => mockApi.mock.calls.filter(([path]) => path === READ).length;
  const status = (container: HTMLElement) => container.querySelector(".settings-hosted-roles") as HTMLElement;
  const save = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Save Roles" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.stubGlobal("BroadcastChannel", TestChannel);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    mockPost.mockReset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  const cases: Array<[string, unknown, RegExp[], boolean]> = [
    ["synced", { state: "synced", checkedAt: CHECKED_AT }, [SAME], false],
    ["synced, no roles", { state: "synced", noRoles: true }, [SAME, /No roles are set, so the bot may refuse everyone\./], false],
    ["synced, unknown roles", { state: "synced", unknownRoles: 1 }, [SAME, /did not find every one of these roles in the Discord server.*Check the role IDs\./], false],
    ["synced, not checked", { state: "synced", rolesNotChecked: true }, [SAME, /could not see the Discord server's roles.*not checked\./], false],
    ["sending", { state: "pending", reason: "sending", recheckInSeconds: 5 }, [/The roles are being sent to the hosted bot service\./], false],
    ["pending", { state: "pending", reason: "unanswered", recheckInSeconds: 240 }, [/Not confirmed yet\./, /got no answer from the hosted bot service and may still take effect\./, /checks again by itself in a few minutes\./], false],
    ["drift", { state: "differs" }, [/The hosted bot service holds other roles than this console\./], true],
    ["not checked", { state: "unconfirmed", reason: "timeout" }, [/could not check which roles the hosted bot service holds\./], false],
    ["conflict", { state: "conflict" }, [/the same role has more than one access level\. Give each role one level, then select Save Roles\./], false],
    ["drift, no roles here", { state: "differs", noRoles: true }, [/No roles are set on this console\. Set them, then select Save Roles\./], false],
    ["failed, unreachable", { state: "failed", reason: "timeout", checkedAt: CHECKED_AT }, [/The hosted bot service did not confirm that it took the roles saved on this console, so it may hold other ones\./, /could not be reached\./], true],
    ["failed, busy", { state: "failed", reason: "rate_limited" }, [/too many requests\. Try again in a minute\./], true],
    ["failed, signature", { state: "failed", reason: "unauthorized" }, [/does not accept this console's signature\./, /select Regenerate Token, then Connect Bot\./], true],
    ["failed, everyone", { state: "failed", reason: "everyone_role" }, [/cannot be a Moderator or Admin role/], false],
    ["failed, role id", { state: "failed", reason: "invalid_role_id" }, [/17 to 20 digits/], false],
    ["failed, too many", { state: "failed", reason: "too_many_roles" }, [/more than 250 roles/], false],
    ["failed, other roles stored", { state: "failed", reason: "hash_mismatch" }, [/answered that it holds other roles\./], true],
    ["failed here", { state: "failed", reason: "internal" }, [/This console could not send the roles\./], true],
    ["failed, unknown reason", { state: "failed", reason: "<b>odd</b>" }, [/sent an answer this console does not understand\./], true],
    ["older service", { state: "older_service" }, [/cannot take roles from this console\. Set the bot's roles on that service's own setup page\./], false],
    ["register again", { state: "register_again" }, [/The roles cannot be sent, because this console has no usable key for this connection\./], false],
    ["an unknown state", { state: "brand_new" }, [/could not check which roles the hosted bot service holds\./], false]
  ];
  for (const width of [320, 390, 1280]) {
    for (const [name, roleSync, texts, again] of cases) {
      it(`${name} at ${width}px`, async () => {
        vi.spyOn(window, "innerWidth", "get").mockReturnValue(width);
        setup([read(roleSync)]);
        const { container } = render(<DiscordBotSection />);
        await waitFor(() => expect(status(container)).not.toBeNull());
        for (const text of texts) expect(status(container).textContent).toMatch(text);
        expect(status(container)).toHaveAttribute("role", "status");
        expect(status(container).textContent).not.toMatch(/undefined|Invalid Date|<b>/);
        expect(status(container).querySelector("[style]")).toBeNull();
        expect(within(status(container)).queryAllByRole("button", { name: AGAIN })).toHaveLength(again ? 1 : 0);
        expect(SAME.test(container.textContent || "")).toBe(name.startsWith("synced"));
        // The notice stays, whatever the roles are.
        expect(container.querySelector(".settings-hosted-not-verified")?.textContent).toMatch(/Not verified end to end\./);
        expect(container.textContent).toMatch(/This does not show that the bot can reach this console\./);
      });
    }
  }

  it("Save Roles says that the roles were saved here, and what became of them at the service", async () => {
    setup([read({ state: "synced" })]);
    posts({ [SAVE]: { ok: true, roleSync: { state: "failed", reason: "timeout", checkedAt: CHECKED_AT } } });
    const { container } = render(<DiscordBotSection />);
    await screen.findByText(SAME);
    fireEvent.click(screen.getByRole("button", { name: "Save Roles" }));
    expect(await screen.findByText(/The roles are then sent to the hosted bot service and replace the ones it holds\. That can take some seconds\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Roles saved on this console.")).toBeInTheDocument();
    expect(status(container).textContent).toMatch(/did not confirm that it took the roles saved on this console/);
    expect(screen.queryByText(SAME)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Send Roles Again asks the console once and shows the new state", async () => {
    setup([read({ state: "differs" })]);
    let answer: (value: unknown) => void = () => {};
    mockPost.mockImplementation((() => new Promise((resolve) => { answer = resolve; })) as never);
    const { container } = render(<DiscordBotSection />);
    const button = await screen.findByRole("button", { name: AGAIN });
    button.focus();
    fireEvent.click(button);
    expect(status(container)).toHaveFocus();
    expect(status(container).textContent).toMatch(/The roles are being sent/);
    expect(screen.getByRole("button", { name: "Save Roles" })).toBeDisabled();
    await act(async () => { answer({ roleSync: { state: "synced" } }); });
    expect(await screen.findByText(SAME)).toBeInTheDocument();
    expect(mockPost.mock.calls.map(([path]) => path)).toEqual([SEND]);
    expect(screen.getByRole("button", { name: "Save Roles" })).toBeEnabled();
  });

  it("a Send Roles Again that fails leaves the difference and the button", async () => {
    setup([read({ state: "differs" })]);
    posts({ [SEND]: new Error("offline") });
    render(<DiscordBotSection />);
    fireEvent.click(await screen.findByRole("button", { name: AGAIN }));
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    expect(screen.getByRole("button", { name: AGAIN })).toBeEnabled();
    expect(screen.queryByText(SAME)).toBeNull();
  });

  it("a pending state is asked about again when the console has checked it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup([read({ state: "pending", reason: "unanswered", recheckInSeconds: 240 }), read({ state: "synced" })]);
    render(<DiscordBotSection />);
    await screen.findByText("Not confirmed yet.");
    await act(async () => { await vi.advanceTimersByTimeAsync(239_000); });
    expect(reads()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(reads()).toBe(2);
    expect(await screen.findByText(SAME)).toBeInTheDocument();
  });

  it("a pending state after Save Roles is asked about again too", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup([read({ state: "synced" })]);
    posts({ [SAVE]: { ok: true, roleSync: { state: "pending", reason: "unanswered", recheckInSeconds: 240 } } });
    render(<DiscordBotSection />);
    await screen.findByText(SAME);
    await save();
    await screen.findByText("Not confirmed yet.");
    await act(async () => { await vi.advanceTimersByTimeAsync(250_000); });
    expect(reads()).toBe(2);
    expect(await screen.findByText(SAME)).toBeInTheDocument();
  });

  it("a read that ends while the Save dialog is open does not hide the answer of the save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup([read({ state: "pending", reason: "unanswered", recheckInSeconds: 20 }), read({ state: "synced" })]);
    posts({ [SAVE]: { ok: true, roleSync: { state: "conflict" } } });
    const { container } = render(<DiscordBotSection />);
    await screen.findByText("Not confirmed yet.");
    fireEvent.click(screen.getByRole("button", { name: "Save Roles" }));
    const confirm = await screen.findByRole("button", { name: "Save" });
    await act(async () => { await vi.advanceTimersByTimeAsync(26_000); });
    expect(reads()).toBe(2);
    fireEvent.click(confirm);
    await screen.findByText("Roles saved on this console.");
    expect(status(container).textContent).toMatch(/more than one access level/);
    expect(screen.queryByText(SAME)).toBeNull();
  });

  it("a read that started before a save and ends after it does not hide the answer of the save", async () => {
    let answerRead: (value: unknown) => void = () => {};
    mockApi.mockImplementation(((path: string) => (path === READ ? new Promise((resolve) => { answerRead = resolve; }) : Promise.resolve(connected))) as never);
    posts({ [SAVE]: { ok: true, roleSync: { state: "conflict" } } });
    const { container } = render(<DiscordBotSection />);
    await save();
    await screen.findByText("Roles saved on this console.");
    await act(async () => { answerRead(read({ state: "synced" })); });
    expect(status(container).textContent).toMatch(/more than one access level/);
    expect(screen.queryByText(SAME)).toBeNull();
  });

  it("the reason of a failed save stays when the settings are loaded again and the service holds other roles", async () => {
    let settings: unknown = { ...connected, hostedBotConnectedGuildId: null };
    mockApi.mockImplementation(((path: string) => Promise.resolve(path === READ ? read({ state: "differs" }) : settings)) as never);
    mockPost.mockImplementation((() => { settings = connected; return Promise.resolve({ ok: true, roleSync: { state: "failed", reason: "rate_limited" } }); }) as never);
    const { container } = render(<DiscordBotSection />);
    await screen.findByRole("button", { name: AGAIN });
    await save();
    await screen.findByText("Roles saved on this console.");
    await waitFor(() => expect(reads()).toBe(2));
    expect(status(container).textContent).toMatch(/too many requests/);
  });

  it("the roles line stays, and is asked about again, while and after this console cannot be read", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup([read({ state: "pending", reason: "sending", recheckInSeconds: 5 }), new Error("offline"), read({ state: "synced" })]);
    const { container } = render(<DiscordBotSection />);
    await screen.findByText(/The roles are being sent/);
    const line = status(container);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(reads()).toBe(2);
    expect(status(container)).toBe(line);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(reads()).toBe(3);
    expect(await screen.findByText(SAME)).toBeInTheDocument();
    expect(status(container)).toBe(line);
  });

  it("the confirmed registration does not flicker while the page asks about the roles", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let next = 0;
    mockApi.mockImplementation(((path: string) => (path !== READ ? Promise.resolve(connected)
      : next++ ? new Promise(() => {}) : Promise.resolve(read({ state: "pending", reason: "sending", recheckInSeconds: 5 })))) as never);
    render(<DiscordBotSection />);
    await screen.findByText(/The roles are being sent/);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(reads()).toBe(2);
    expect(screen.getAllByText("The hosted bot service confirms that this server is registered with this console.").length).toBeGreaterThan(0);
    expect(screen.queryByText("Checking with the hosted bot service...")).toBeNull();
  });

  it("saving no roles at all says that the service then has none either", async () => {
    setup([read({ state: "differs", noRoles: true })], { ...connected, roleIds: { player: [], moderator: [], admin: [] } });
    render(<DiscordBotSection />);
    await screen.findByText(/No roles are set on this console\./);
    fireEvent.click(screen.getByRole("button", { name: "Save Roles" }));
    expect(await screen.findByText(/No roles are entered\. Saving also removes every role the hosted bot service holds\./)).toBeInTheDocument();
  });

  it("a conflict that was corrected elsewhere does not stay on the page", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup([read({ state: "conflict" }, { state: "suspended" }), read({ state: "differs" })]);
    const { container } = render(<DiscordBotSection />);
    await waitFor(() => expect(status(container)?.textContent).toMatch(/more than one access level/));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: AGAIN })).toBeInTheDocument();
    expect(status(container).textContent).not.toMatch(/more than one access level/);
  });

  it("an answer that the console could not use is asked about again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup([read({ state: "unconfirmed", reason: "changed", recheckInSeconds: 5 }), read({ state: "synced" })]);
    render(<DiscordBotSection />);
    await screen.findByText(/could not check which roles the hosted bot service holds/);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(reads()).toBe(2);
    expect(await screen.findByText(SAME)).toBeInTheDocument();
  });

  it("fields with nothing but separators count as no roles", async () => {
    setup([read({ state: "differs" })], { ...connected, roleIds: { player: [], moderator: [], admin: [] } });
    render(<DiscordBotSection />);
    await screen.findByRole("button", { name: AGAIN });
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: " , ," } });
    fireEvent.click(screen.getByRole("button", { name: "Save Roles" }));
    expect(await screen.findByText(/No roles are entered\./)).toBeInTheDocument();
  });

  it("the setup wizard shows the roles next to the connection", async () => {
    setup([read({ state: "differs" })], { ...connected, enabled: false });
    const { container } = render(<DiscordBotSection />);
    await screen.findByRole("button", { name: AGAIN });
    expect(container.querySelectorAll(".settings-hosted-roles")).toHaveLength(1);
  });

  it("with no control address it says where the bot's own roles are set, and Save Roles is as before", async () => {
    setup([], { ...connected, hostedControlConfigured: false });
    posts({ [SAVE]: { ok: true } });
    const { container } = render(<DiscordBotSection />);
    expect(await screen.findByText("Save Roles changes the roles on this console only. The hosted bot uses its own: set them on the hosted bot service's setup page.")).toBeInTheDocument();
    await save();
    expect(await screen.findByText("Roles saved.")).toBeInTheDocument();
    expect(status(container)).toBeNull();
    expect(reads()).toBe(0);
  });

  it("the self-hosted path says nothing about the service's roles", async () => {
    setup([read({ state: "synced" })], { ...connected, deploymentChoice: "self-hosted" });
    const { container } = render(<DiscordBotSection />);
    await screen.findByText("Connect Your Bot");
    expect(status(container)).toBeNull();
    expect(container.textContent).not.toMatch(/hosted bot service/);
  });
});
