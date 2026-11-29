import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceBlocks } from "./VoiceBlocks";
import { VoiceNotices } from "./VoiceNotices";
import { VoiceBlockDialog } from "../players/VoiceBlockDialog";

vi.mock("../../api/client", () => ({ api: vi.fn(), post: vi.fn() }));
import { api, post } from "../../api/client";

const mockedApi = vi.mocked(api);
const mockedPost = vi.mocked(post);
const yes = () => vi.fn().mockResolvedValue(true);
const block = (over = {}) => ({ flsId: "254A06043E9F0B16", characterName: "Vixen", funcomId: "", reason: "Shouting", by: "admin", createdAt: "2026-11-29T18:00:00Z", until: "", ...over });

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.useRealTimers());

describe("Voice Blocks", () => {
  it("lists blocks and removes one by account after a confirm", async () => {
    mockedApi.mockImplementation(async (path: string) => (path === "/api/players/voice-blocks"
      ? { blocks: [block(), block({ flsId: "ABCDEF1234567890", characterName: "", reason: "", until: "2026-11-29T19:00:00Z" })] }
      : { ok: true, wasBlocked: true, enforced: true, notice: "sent" }) as never);
    const confirm = yes();
    render(<VoiceBlocks confirmAction={confirm} />);
    const rows = await screen.findAllByRole("listitem");
    expect(within(rows[0]).getByText(/Until removed \(admin\)/)).toBeVisible();
    expect(within(rows[0]).getByText("Shouting")).toBeVisible();
    expect(within(rows[1]).getByText("ABCDEF1234567890")).toBeVisible();
    expect(within(rows[1]).getByText("No reason given")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Remove the voice block on Vixen" }));
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith("/api/players/voice-blocks/254A06043E9F0B16", { method: "DELETE" }));
    expect(confirm.mock.calls[0][0]).toContain("Vixen");
    expect(await screen.findByText("Voice block removed.")).toBeVisible();
  });

  it("does nothing without the confirm, and says when the relay wasn't updated", async () => {
    mockedApi.mockImplementation(async (path: string) => (path === "/api/players/voice-blocks" ? { blocks: [block()] } : { ok: true, wasBlocked: true, enforced: false, notice: "none" }) as never);
    const { unmount } = render(<VoiceBlocks confirmAction={vi.fn().mockResolvedValue(false)} />);
    fireEvent.click(await screen.findByRole("button", { name: /Remove the voice block/ }));
    await act(async () => {});
    expect(mockedApi).not.toHaveBeenCalledWith(expect.stringContaining("254A"), expect.anything());
    unmount();
    render(<VoiceBlocks confirmAction={yes()} />);
    fireEvent.click(await screen.findByRole("button", { name: /Remove the voice block/ }));
    expect((await screen.findByText(/rules could not be updated/)).closest("[role]")).toHaveAttribute("role", "alert");
  });

  it("shows an unreadable list as an error, not as empty", async () => {
    mockedApi.mockRejectedValue(new Error("The voice block list could not be read."));
    render(<VoiceBlocks confirmAction={yes()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be read");
    expect(screen.queryByText(/Nobody is blocked/)).toBeNull();
  });

  it("refreshes, and stops after unmount", async () => {
    vi.useFakeTimers();
    mockedApi.mockResolvedValue({ blocks: [] } as never);
    const { unmount } = render(<VoiceBlocks confirmAction={yes()} />);
    await act(async () => {});
    expect(screen.getByText(/Nobody is blocked/)).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mockedApi).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(mockedApi).toHaveBeenCalledTimes(2);
  });
});

describe("Player Notices", () => {
  const settings = { joined: "first", tipEnabled: false, tipText: "Setup: {url}", url: "https://example.com/x" };
  const notices = (over = {}) => ({ settings, defaults: { ...settings, tipText: "Default {url}" }, maxTipLength: 400, tipsSent: 2, optedOut: 0, canReply: false, ...over });

  it("loads only when opened, and saves what was changed", async () => {
    mockedApi.mockResolvedValue(notices() as never);
    mockedPost.mockImplementation(async (_path, body) => notices({ settings: (body as { settings: object }).settings }) as never);
    render(<VoiceNotices confirmAction={yes()} />);
    expect(mockedApi).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Expand Player Notices" }));
    expect(await screen.findByRole("radio", { name: "First join and recoveries" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Every login" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Send a setup tip" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore Default Text" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/voice-relay/notices",
      { settings: { joined: "every", tipEnabled: true, tipText: "Default {url}", url: "https://example.com/x" } }));
    expect(await screen.findByText("Player notices saved.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("keeps the edits when the server refuses them", async () => {
    mockedApi.mockResolvedValue(notices() as never);
    mockedPost.mockRejectedValue(new Error("Enter a setup address that starts with https://"));
    render(<VoiceNotices confirmAction={yes()} />);
    fireEvent.click(screen.getByRole("button", { name: "Expand Player Notices" }));
    fireEvent.change(await screen.findByLabelText("Setup address"), { target: { value: "http://bad" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByText(/starts with https/)).closest("[role]")).toHaveAttribute("role", "alert");
    expect(screen.getByLabelText("Setup address")).toHaveValue("http://bad");
  });

  it("sends the tip again only after a confirm, and keeps unsaved edits", async () => {
    mockedApi.mockResolvedValue(notices() as never);
    mockedPost.mockResolvedValue(notices({ tipsSent: 0 }) as never);
    render(<VoiceNotices confirmAction={yes()} />);
    fireEvent.click(screen.getByRole("button", { name: "Expand Player Notices" }));
    fireEvent.click(await screen.findByRole("radio", { name: "Off" }));
    expect(screen.getByText("Sent to 2 players")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Send Tip Again" }));
    await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/voice-relay/notices", { resetTips: true }));
    expect(await screen.findByText("Sent to 0 players")).toBeVisible();
    expect(screen.getByRole("radio", { name: "Off" })).toBeChecked();
    expect(screen.queryByRole("button", { name: "Send Tip Again" })).toBeNull();
  });

  it("clears opt-outs after a confirm, and offers no resend while replies work", async () => {
    mockedApi.mockResolvedValue(notices({ canReply: true, optedOut: 3 }) as never);
    mockedPost.mockResolvedValue(notices({ canReply: true }) as never);
    render(<VoiceNotices confirmAction={yes()} />);
    fireEvent.click(screen.getByRole("button", { name: "Expand Player Notices" }));
    expect(await screen.findByText(/Sent to 2 players, 3 opted out/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Send Tip Again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear Opt-Outs" }));
    await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/voice-relay/notices", { clearOptOuts: true }));
    expect(await screen.findByText("Opt-outs cleared.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Clear Opt-Outs" })).toBeNull();
  });
});

describe("Block Voice dialog", () => {
  it("sends the chosen time and the trimmed reason", () => {
    const submit = vi.fn();
    render(<VoiceBlockDialog playerName="Vixen" onClose={vi.fn()} onSubmit={submit} />);
    expect(screen.getByRole("radio", { name: "1 hour" })).toBeChecked();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Shouting " } });
    fireEvent.click(screen.getByRole("button", { name: "Block Voice" }));
    fireEvent.click(screen.getByRole("radio", { name: "15 minutes" }));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    fireEvent.click(screen.getByRole("radio", { name: "Until removed" }));
    fireEvent.click(screen.getByRole("button", { name: "Block Voice" }));
    expect(submit.mock.calls).toEqual([[60, "Shouting"], [15, "Shouting"], [null, "Shouting"]]);
  });

  it("closes on Escape, Cancel and the scrim, and gives focus back", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const close = vi.fn();
    const { unmount } = render(<VoiceBlockDialog playerName="Vixen" onClose={close} onSubmit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(close).toHaveBeenCalledTimes(3);
    const last = screen.getByRole("button", { name: "Block Voice" });
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });
});
