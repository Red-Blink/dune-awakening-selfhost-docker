import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConsoleRestartHost } from "./ConsoleRestartHost";
import { askToRestartConsole, currentRestartPending, setRestartPending, settleRestartOffer } from "../../lib/consoleRestartWindow";
import { restartConsoleAndReload } from "../../lib/consoleRestart";

vi.mock("../../lib/consoleRestart", () => ({ restartConsoleAndReload: vi.fn().mockResolvedValue(undefined) }));
const me = (body: Record<string, unknown>, ok = true) => vi.fn().mockResolvedValue({ ok, json: async () => body });

describe("ConsoleRestartHost (#1786)", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); setRestartPending(null); vi.stubGlobal("fetch", me({}, false)); });
  afterEach(() => { settleRestartOffer("later"); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("counts down from 10 s and restarts by itself at zero", async () => {
    render(<ConsoleRestartHost />);
    let choice: string | undefined;
    act(() => { void askToRestartConsole("Discord sign in was disabled").then((c) => { choice = c; }); });
    expect(screen.getByRole("dialog", { name: "Console restart needed" })).toBeTruthy();
    expect(screen.getByText("Restarting in 10 s")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(screen.getByText("Restarting in 6 s")).toBeTruthy();
    expect(choice).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(choice).toBe("now");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("neither the dialog nor the banner says everyone is signed out: a restart alone keeps sessions", async () => {
    vi.stubGlobal("fetch", me({ allowedActions: ["settings:write"], consoleRestartPending: { since: "x", reason: "Discord sign in was enabled" } }));
    render(<ConsoleRestartHost />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("status").textContent).not.toMatch(/signed out/i);
    // The restart helper rebuilds the image, so "about a minute" holds for a cached build only.
    expect(screen.getByRole("status").textContent).toMatch(/unavailable while it restarts, usually about a minute, longer if it has to rebuild/);
    expect(screen.getByRole("status").textContent).not.toMatch(/unavailable for about a minute/);
    act(() => { void askToRestartConsole("Discord sign in was disabled"); });
    expect(screen.getByRole("dialog").textContent).not.toMatch(/signed out/i);
    expect(screen.getByRole("dialog").textContent).toMatch(/unavailable while it restarts, usually about a minute, longer if it has to rebuild/);
    expect(screen.getByRole("dialog").textContent).not.toMatch(/unavailable for about a minute/);
  });

  it("Restart now answers at once; Later answers later and Escape means Later", async () => {
    render(<ConsoleRestartHost />);
    let first: string | undefined; let second: string | undefined;
    act(() => { void askToRestartConsole("A").then((c) => { first = c; }); });
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(first).toBe("now");
    act(() => { void askToRestartConsole("B").then((c) => { second = c; }); });
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(second).toBe("later");
  });

  it("a second request while the window is open shares the one window", async () => {
    render(<ConsoleRestartHost />);
    act(() => { void askToRestartConsole("A"); void askToRestartConsole("B"); });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("the pending banner shows for what the server remembers, with Restart now for an administrator", async () => {
    vi.stubGlobal("fetch", me({ allowedActions: ["settings:write"], consoleRestartPending: { since: "2026-12-19T10:00:00Z", reason: "Discord sign in was enabled" } }));
    render(<ConsoleRestartHost />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("status").textContent).toMatch(/Console restart pending.*Discord sign in was enabled/);
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(restartConsoleAndReload).toHaveBeenCalledTimes(1);
  });

  it("the banner offers no restart to someone who may not write settings", async () => {
    vi.stubGlobal("fetch", me({ allowedActions: ["settings:read"], consoleRestartPending: { since: "x", reason: "Discord sign in was enabled" } }));
    render(<ConsoleRestartHost />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Restart now" })).toBeNull();
    // Nothing here can restart it (no session with settings:write, no token): the banner says how it is done.
    expect(screen.getByRole("status").textContent).toMatch(/Run dune console restart on the server/);
  });

  it("the banner does not claim the restart is impossible before the first poll has said what the session may do", async () => {
    render(<ConsoleRestartHost />);
    act(() => { setRestartPending({ since: "x", reason: "Discord sign in was enabled" }); });
    expect(screen.getByRole("status").textContent).not.toMatch(/dune console restart/);
  });

  it("the banner shows a translated reason for the known reasons and keeps the sentence whole", async () => {
    render(<ConsoleRestartHost />);
    act(() => { setRestartPending({ since: "x", reason: "The Discord connection was removed", restartToken: "t" }); });
    expect(screen.getByRole("status").textContent).toContain("The Discord connection was removed. Restart the Console to apply it.");
  });

  it("after Later with a token the banner stays on a signed-out page and restarts with the token", async () => {
    render(<ConsoleRestartHost />);
    act(() => { setRestartPending({ since: "x", reason: "Discord sign in was disabled", restartToken: "tok" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("status")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(vi.mocked(restartConsoleAndReload).mock.calls[0][1]).toMatchObject({ restartToken: "tok" });
    expect(currentRestartPending()?.restartToken).toBe("tok");
  });

  it("the banner clears when a signed-in poll finds the server has nothing pending", async () => {
    render(<ConsoleRestartHost />);
    act(() => { setRestartPending({ since: "x", reason: "R" }); });
    vi.stubGlobal("fetch", me({ allowedActions: [], consoleRestartPending: null }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("the banner can be dismissed with a message, stays hidden across polls, and a new pending change shows it again", async () => {
    window.sessionStorage.clear();
    vi.stubGlobal("fetch", me({ allowedActions: ["settings:write"], consoleRestartPending: { since: "2026-12-19T10:00:00Z", reason: "Discord sign in was enabled" } }));
    render(<ConsoleRestartHost />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("button", { name: "Restart now" })).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/banner is hidden.*dune console restart/i);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.queryByRole("status")).toBeNull();
    expect(window.sessionStorage.getItem("console-restart-banner-dismissed")).toBe("2026-12-19T10:00:00Z");
    vi.stubGlobal("fetch", me({ allowedActions: ["settings:write"], consoleRestartPending: { since: "2026-12-19T11:00:00Z", reason: "Discord sign in was disabled" } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole("status").textContent).toMatch(/Console restart pending.*disabled/);
  });

  it("a restart the server refuses shows its message and the banner can still be dismissed", async () => {
    window.sessionStorage.clear();
    vi.stubGlobal("fetch", me({ allowedActions: ["settings:write"], consoleRestartPending: { since: "s1", reason: "Discord sign in was enabled" } }));
    vi.mocked(restartConsoleAndReload).mockRejectedValueOnce(new Error("This installation cannot restart the Console from the browser."));
    render(<ConsoleRestartHost />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("alert").textContent).toMatch(/cannot restart the Console from the browser/);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("dismissing before the first poll still hides the banner once the server reports the same change", async () => {
    window.sessionStorage.clear();
    render(<ConsoleRestartHost />);
    act(() => { setRestartPending({ since: "local-time", reason: "Discord sign in was enabled" }); });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    vi.stubGlobal("fetch", me({ allowedActions: ["settings:write"], consoleRestartPending: { since: "server-time", reason: "Discord sign in was enabled" } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000 + 10_000); });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
