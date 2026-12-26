// Ending a hosted connection (#1773): what the dialogs say, what is sent, and that each
// state is worded as what it is. Only "removed" may read as confirmed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api, post } from "../../api/client";
import { DiscordBotSection } from "./DiscordBotSection";
import { SYNTHETIC_DISCORD_ID } from "../../test/syntheticIds";

vi.mock("../../api/client", () => ({ api: vi.fn(), post: vi.fn() }));
const mockApi = vi.mocked(api);
const mockPost = vi.mocked(post);

const NAME = "A-very-long-Discord-server-name-without-any-spaces-that-has-to-wrap-on-a-small-phone-screen-somewhere";
const AT = "2027-01-15T08:00:00.000Z";
const SETTINGS = "/api/settings/discord-bot";
const HOSTED = "/api/integrations/discord/hosted-bot";
const roles = { player: [], moderator: [], admin: [] };
const connected = {
  enabled: true, roleIds: roles, tokenConfigured: true, deploymentChoice: "hosted", hostedServiceConfigured: true, hostedControlConfigured: true,
  hostedBotConnectedGuildId: SYNTHETIC_DISCORD_ID, hostedBotConnectedGuildName: NAME, hostedBotRemovals: []
};
const unconnected = { ...connected, hostedBotConnectedGuildId: null, hostedBotConnectedGuildName: null };
const disabled = { ...unconnected, enabled: false, tokenConfigured: false, deploymentChoice: null };
const removal = (more: object) => ({ id: "r1", guildName: NAME, trigger: "disable", state: "removed", requestedAt: AT, lastTryAt: AT, ...more });
const open = (more: object) => removal({ nextTryAt: AT, until: AT, ...more });

let settings: unknown;
let answer: (path: string, body: unknown) => unknown;
const sent = () => mockPost.mock.calls.map(([path, body]) => [path, body]);
const block = (container: HTMLElement) => container.querySelector(".settings-hosted-removal") as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  settings = connected;
  answer = () => ({ ok: true });
  mockApi.mockImplementation(((path: string) => Promise.resolve(path === SETTINGS ? settings : { state: "confirmed", checkedAt: AT })) as never);
  mockPost.mockImplementation(((path: string, body: unknown) => {
    try { return Promise.resolve(answer(path, body)); } catch (error) { return Promise.reject(error); }
  }) as never);
});
afterEach(() => { vi.restoreAllMocks(); });

describe("ending a hosted connection", () => {
  it("Disable says that the service is asked first, and shows the confirmed removal", async () => {
    const { container } = render(<DiscordBotSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Disable Bot" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/first asks the hosted bot service to remove this console/);
    expect(dialog.textContent).toMatch(/bot then leaves your Discord server/);
    expect(dialog.textContent).toMatch(/also when the service does not answer/);
    answer = () => { settings = { ...disabled, hostedBotRemovals: [removal({ bot: "left" })] }; return { ok: true, removal: removal({ bot: "left" }) }; };
    fireEvent.click(within(dialog).getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(block(container)?.textContent).toMatch(/confirms that this server was removed/));
    expect(sent()).toEqual([[`${SETTINGS}/disable`, {}]]);
    expect(container.textContent).not.toMatch(/no way to tell the hosted bot service/);
  });

  it("Disable on This Console Only asks the service nothing", async () => {
    render(<DiscordBotSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Disable Bot" }));
    fireEvent.click(await screen.findByRole("button", { name: "Disable on This Console Only" }));
    await waitFor(() => expect(sent()).toEqual([[`${SETTINGS}/disable`, { localOnly: true }]]));
  });

  it("with nothing connected there is nothing to ask, and no such button", async () => {
    settings = unconnected;
    render(<DiscordBotSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Disable Bot" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).not.toMatch(/first asks the hosted bot service/);
    expect(within(dialog).queryByRole("button", { name: "Disable on This Console Only" })).toBeNull();
  });

  it("Regenerate Token says that it ends the hosted connection", async () => {
    const { container } = render(<DiscordBotSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate Token" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/first asks the hosted bot service to remove this console/);
    expect(dialog.textContent).toMatch(/connect the server again/);
    answer = () => { settings = { ...unconnected, hostedBotRemovals: [open({ trigger: "rotate", state: "pending", reason: "timeout" })] }; return { ok: true, token: "synthetic", removal: open({ state: "pending", reason: "timeout" }) }; };
    fireEvent.click(within(dialog).getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(block(container)?.textContent).toMatch(/Not confirmed yet\./));
  });

  it("Self Hosted asks first when a server is connected; Cancel changes nothing", async () => {
    render(<DiscordBotSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Self Hosted" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toEqual([]);
    expect(screen.getByRole("button", { name: "Hosted Bot" })).toHaveAttribute("aria-pressed", "true");

    answer = () => { settings = { ...unconnected, deploymentChoice: "self-hosted", hostedBotRemovals: [removal({ bot: "left" })] }; return { ok: true, tokenReplaced: true, removal: removal({ bot: "left" }) }; };
    fireEvent.click(screen.getByRole("button", { name: "Self Hosted" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Switch" }));
    expect(await screen.findByText(/confirms that this server was removed/)).toBeInTheDocument();
    expect(sent()).toEqual([[`${SETTINGS}/choice`, { deploymentChoice: "self-hosted" }]]);
  });

  it("a switch that failed shows the hosted choice again", async () => {
    render(<DiscordBotSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Self Hosted" }));
    answer = () => { throw new Error("disk full"); };
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Switch" }));
    expect(await screen.findByText("disk full")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Hosted Bot" })).toHaveAttribute("aria-pressed", "true"));
  });

  it("says that the service is being asked while it is", async () => {
    let finish: (value: unknown) => void = () => {};
    answer = () => new Promise((resolve) => { finish = resolve; });
    render(<DiscordBotSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Disable Bot" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Disable" }));
    expect(await screen.findByText(/Asking the hosted bot service to remove this console/)).toBeInTheDocument();
    settings = disabled;
    finish({ ok: true });
    await waitFor(() => expect(screen.queryByText(/Asking the hosted bot service to remove this console/)).toBeNull());
  });

  it("Try Again and Stop Trying send the removal's id; the focus stays in the notice", async () => {
    settings = { ...disabled, hostedBotRemovals: [open({ state: "pending", reason: "unreachable" })] };
    const { container } = render(<DiscordBotSection />);
    answer = (path) => ({ hostedBotRemovals: [path.endsWith("/retry") ? open({ state: "failed", reason: "unauthorized" }) : removal({ state: "local_only" })] });
    fireEvent.click(await screen.findByRole("button", { name: "Try Again" }));
    expect(block(container)).toHaveFocus();
    await screen.findByText(/does not accept this console's signature/);
    fireEvent.click(screen.getByRole("button", { name: "Stop Trying" }));
    await screen.findByText(/removed on this console only/);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(sent()).toEqual([
      [`${HOSTED}/unregister/retry`, { id: "r1" }], [`${HOSTED}/unregister/forget`, { id: "r1" }], [`${HOSTED}/unregister/forget`, { id: "r1" }]
    ]));
  });

  it("an attempt that could not be put on file is shown although the settings do not list it", async () => {
    const { container } = render(<DiscordBotSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Disable Bot" }));
    answer = () => { settings = disabled; return { ok: true, removal: removal({ state: "failed", reason: "not_saved" }) }; };
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(block(container)?.textContent).toMatch(/does not try again/));
    expect(within(block(container)).queryByRole("button", { name: "Try Again" })).toBeNull();
  });
});

describe("the states of a removal", () => {
  const BY_HAND = /open Server Settings in Discord, then Integrations, and remove the bot there/;
  const cases: Array<[string, object, RegExp[], string[]]> = [
    ["removed, bot left", removal({ bot: "left" }), [/confirms that this server was removed/, /The bot left the Discord server\./], ["Dismiss"]],
    ["removed, bot was gone", removal({ bot: "already_absent" }), [/confirms that/, /was not in the Discord server any more/], ["Dismiss"]],
    ["removed, bot stuck", removal({ bot: "failed" }), [/confirms that/, /could not leave the Discord server/, BY_HAND], ["Dismiss"]],
    ["removed, bot kept", removal({ bot: "kept" }), [/confirms that/, /is still in the Discord server/, BY_HAND], ["Dismiss"]],
    ["pending", open({ state: "pending", reason: "timeout" }), [/Not confirmed yet\./, /could not be reached/, /tries again by itself until/, BY_HAND], ["Try Again", "Stop Trying"]],
    ["pending, no proof", open({ state: "pending", reason: "not_verified" }), [/Not confirmed yet\./, /answered, but/], ["Try Again", "Stop Trying"]],
    ["still running", open({ state: "pending", reason: "unregister_in_progress" }), [/Not confirmed yet\./, /still working on it/], ["Try Again", "Stop Trying"]],
    ["refused", open({ state: "failed", reason: "console_mismatch" }), [/did not remove this server/, /another console address/, /tries again by itself until/, BY_HAND], ["Try Again", "Stop Trying"]],
    ["older service", open({ state: "failed", reason: "unsupported" }), [/did not remove this server/, /does not support this yet/], ["Try Again", "Stop Trying"]],
    ["this console only", removal({ state: "local_only" }), [/removed on this console only/, /may still have it registered/, BY_HAND], ["Dismiss"]],
    ["expired", removal({ state: "expired" }), [/never confirmed/, /has stopped trying/, BY_HAND], ["Dismiss"]],
    ["no key", removal({ state: "not_asked", reason: "no_key" }), [/could not ask/, BY_HAND], ["Dismiss"]],
    ["unknown state", removal({ state: "brand_new" }), [/does not understand/, BY_HAND], ["Dismiss"]],
    ["own part unfinished", open({ state: "pending", reason: "timeout", unfinished: true }), [/This console has not finished its own part/], ["Try Again"]]
  ];
  for (const width of [320, 390, 1280]) {
    for (const [name, entry, texts, buttons] of cases) {
      it(`${name} at ${width}px`, async () => {
        vi.spyOn(window, "innerWidth", "get").mockReturnValue(width);
        settings = { ...disabled, hostedBotRemovals: [entry] };
        const { container } = render(<DiscordBotSection />);
        await waitFor(() => expect(block(container)).not.toBeNull());
        const shown = block(container);
        for (const text of texts) expect(shown.textContent).toMatch(text);
        expect(shown.textContent).toContain(NAME);
        expect(shown.textContent).not.toMatch(/undefined|Invalid Date/);
        expect(shown).toHaveAttribute("role", "status");
        expect(shown.querySelector("[style]")).toBeNull();
        expect(within(shown).getAllByRole("button").map((button) => button.textContent)).toEqual(buttons);
        if (!/^removed/.test(name)) expect(shown.textContent).not.toMatch(/confirms/);
        // Never while this console may still accept the bot.
        expect(/can no longer use this console/.test(shown.textContent || "")).toBe(name !== "own part unfinished");
      });
    }
  }
});

describe("hosted chosen with nothing connected", () => {
  it("says that every request is refused, and what to do", async () => {
    settings = unconnected;
    render(<DiscordBotSection />);
    expect(await screen.findByText(/No Discord server is connected, so this console refuses every request from a bot/)).toBeInTheDocument();
  });
  it("not with a connected server, and not on the self-hosted path", async () => {
    for (const other of [connected, { ...unconnected, deploymentChoice: "self-hosted" }]) {
      settings = other;
      const view = render(<DiscordBotSection />);
      await screen.findByText("Enabled");
      expect(screen.queryByText(/refuses every request from a bot/)).toBeNull();
      view.unmount();
      window.localStorage.clear();
    }
  });
});

it("the notice claims no more than an answer of the service", async () => {
  const { container } = render(<DiscordBotSection />);
  await screen.findByText("Enabled");
  const notice = container.querySelector(".settings-hosted-not-verified") as HTMLElement;
  expect(notice.textContent).toMatch(/Not verified end to end\./);
  expect(notice.textContent).toMatch(/only repeats what the hosted bot service answered/);
  expect(notice.textContent).toMatch(/cannot check the Discord server itself/);
});

it("a server that the console cannot name is not claimed to be registered", async () => {
  settings = { ...disabled, hostedBotRemovals: [removal({ guildName: "", trigger: "attempt", state: "unknown" })] };
  const { container } = render(<DiscordBotSection />);
  await waitFor(() => expect(block(container)?.textContent).toMatch(/An earlier connection attempt/));
  expect(block(container).textContent).toMatch(/does not know whether/);
  expect(block(container).textContent).not.toMatch(/confirms/);
  expect(within(block(container)).getByRole("button", { name: "Dismiss" })).toBeTruthy();
});

it("with nothing connected it says what to do about a token that was handed over by hand", async () => {
  settings = unconnected;
  const { container } = render(<DiscordBotSection />);
  await waitFor(() => expect(container.textContent).toMatch(/select Regenerate Token as well/));
});

it("a server that another one replaced is not said to have lost an old token", async () => {
  settings = { ...connected, hostedBotRemovals: [removal({ guildName: "First", trigger: "other_server", bot: "left" })] };
  const { container } = render(<DiscordBotSection />);
  await waitFor(() => expect(block(container)?.textContent).toMatch(/refuses requests from this Discord server/));
  expect(block(container).textContent).not.toMatch(/old token/);
});

describe("an own bot that this console refuses (#1856)", () => {
  it("with nothing connected it names Self Hosted, and when a new token is needed too", async () => {
    settings = unconnected;
    const { container } = render(<DiscordBotSection />);
    await waitFor(() => expect(container.textContent).toMatch(/also from your own/));
    expect(container.textContent).toMatch(/To use your own bot, select Self Hosted/);
    expect(container.textContent).toMatch(/If a connection attempt has ended, the token was replaced/);
  });

  it("settings that could not be read: says so and reads them again", async () => {
    settings = { ...unconnected, deploymentChoice: "self-hosted", settingsUnreadable: true };
    render(<DiscordBotSection />);
    expect(await screen.findByText(/could not read its saved settings/)).toBeInTheDocument();
    answer = () => { throw new Error("still not readable"); };
    fireEvent.click(screen.getByRole("button", { name: "Read Settings Again" }));
    expect(await screen.findByText("still not readable")).toBeInTheDocument();
    answer = () => { settings = { ...unconnected, deploymentChoice: "self-hosted", settingsUnreadable: false }; return { ok: true, applied: true }; };
    fireEvent.click(screen.getByRole("button", { name: "Read Settings Again" }));
    await waitFor(() => expect(screen.queryByText(/could not read its saved settings/)).toBeNull());
    expect(screen.getByText("The saved settings were read.")).toBeInTheDocument();
    expect(sent()).toEqual([[`${SETTINGS}/restart`, {}], [`${SETTINGS}/restart`, {}]]);
  });

  it("reading them again waits while an invite waits for the owner: it would end the invite", async () => {
    window.localStorage.setItem("arrakis.discordAutoInviteConfirmationPoll", JSON.stringify({ confirmationId: "abc", deadline: Date.now() + 600_000 }));
    settings = { ...unconnected, settingsUnreadable: true };
    render(<DiscordBotSection />);
    expect(await screen.findByRole("button", { name: "Read Settings Again" })).toBeDisabled();
  });

  it("no such notice when they were read", async () => {
    render(<DiscordBotSection />);
    await screen.findByText("Enabled");
    expect(screen.queryByRole("button", { name: "Read Settings Again" })).toBeNull();
  });
});

describe("an attempt whose end is not known, while a server is connected (#1856)", () => {
  it("an attempt that was given up is not said to have ended the token, which the connection uses", async () => {
    settings = { ...connected, hostedBotRemovals: [removal({ trigger: "attempt", state: "failed", reason: "refused" })] };
    render(<DiscordBotSection />);
    expect(await screen.findByText(/did not remove this server/)).toBeInTheDocument();
    expect(screen.queryByText(/with the old token/)).toBeNull();
  });

  it("does not say that the token was replaced, nor to remove the connected server's bot", async () => {
    settings = { ...connected, hostedBotRemovals: [removal({ guildName: "", trigger: "attempt", state: "unknown" })] };
    render(<DiscordBotSection />);
    expect(await screen.findByText(/Do not remove it from the server that is connected now/)).toBeInTheDocument();
    expect(screen.queryByText(/with the old token/)).toBeNull();
  });
});
