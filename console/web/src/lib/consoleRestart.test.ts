import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, post, setCsrfToken } from "../api/client";
import { offerConsoleRestart, restartConsoleAndReload } from "./consoleRestart";

vi.mock("../api/client", async (original) => ({ ...await original<typeof import("../api/client")>(), post: vi.fn() }));

describe("Console restart readiness", () => {
  const replace = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.defineProperty(window, "location", { configurable: true, value: { replace } });
    vi.mocked(post).mockResolvedValue({ ok: true });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const state = (instanceId: string, enabled = true) => ({ ok: true, json: async () => ({ instanceId, config: { enabled } }) });

  it("ignores the old process, proxy downtime, and a new process with stale configuration", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(state("old"))
      .mockResolvedValueOnce(state("old"))
      .mockResolvedValueOnce({ ok: false, status: 502 })
      .mockRejectedValueOnce(new TypeError("network unavailable"))
      .mockResolvedValueOnce(state("new", false))
      .mockResolvedValueOnce(state("new", true));
    vi.stubGlobal("fetch", fetch);
    const done = restartConsoleAndReload(config => config.enabled === true);
    await vi.advanceTimersByTimeAsync(8000);
    expect(replace).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(replace).toHaveBeenCalledExactlyOnceWith("/");
    expect(post).toHaveBeenCalledExactlyOnceWith("/api/setup/discord-restart", {});
  });

  it("shows a server rejection without polling or pretending a restart started", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(state("old")));
    vi.mocked(post).mockRejectedValue(new ApiError("Password required", 403));
    await expect(restartConsoleAndReload(() => true)).rejects.toThrow("Password required");
    expect(replace).not.toHaveBeenCalled();
  });

  it("keeps the page open and explains an unfinished build", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(state("old")));
    const onTimeout = vi.fn();
    const done = restartConsoleAndReload(() => true, { onTimeout });
    await vi.advanceTimersByTimeAsync(600000);
    await done;
    expect(replace).not.toHaveBeenCalled();
    expect(onTimeout).toHaveBeenCalledWith(expect.stringMatching(/taking longer.*rebuild/i));
  });
});

describe("Console restart window offer (#1786)", () => {
  const replace = vi.fn();
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.defineProperty(window, "location", { configurable: true, value: { replace } });
    vi.mocked(post).mockResolvedValue({ ok: true });
    const { setRestartPending } = await import("./consoleRestartWindow");
    setRestartPending(null);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const state = (instanceId: string) => ({ ok: true, json: async () => ({ instanceId, config: {} }) });

  it("with no window mounted it restarts at once, as restartConsoleAndReload did", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(state("old")).mockResolvedValue(state("new"));
    vi.stubGlobal("fetch", fetch);
    const done = offerConsoleRestart(() => true, { reason: "A setting changed" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await done).toBe("restarted");
    expect(post).toHaveBeenCalledExactlyOnceWith("/api/setup/discord-restart", {});
  });

  it("Later restarts nothing and leaves the pending state, with the token, for the banner", async () => {
    const { registerRestartHost, currentRestartOffer, currentRestartPending, settleRestartOffer } = await import("./consoleRestartWindow");
    const unregister = registerRestartHost();
    const fetch = vi.fn().mockResolvedValue(state("old"));
    vi.stubGlobal("fetch", fetch);
    const done = offerConsoleRestart(() => true, { reason: "A setting changed", restartToken: "tok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentRestartOffer()?.reason).toBe("A setting changed");
    settleRestartOffer("later");
    expect(await done).toBe("later");
    expect(post).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(currentRestartPending()).toMatchObject({ reason: "A setting changed", restartToken: "tok" });
    unregister();
  });

  it("with a restart token the request goes out with the token header and the session's CSRF header, not through post()", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(state("old"))
      .mockResolvedValueOnce({ ok: true, status: 202, text: async () => JSON.stringify({ ok: true }) })
      .mockResolvedValue(state("new"));
    vi.stubGlobal("fetch", fetch);
    setCsrfToken("csrf-1");
    const done = restartConsoleAndReload(() => true, { restartToken: "tok" });
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    setCsrfToken(null);
    expect(post).not.toHaveBeenCalled();
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe("/api/setup/discord-restart");
    expect(init.method).toBe("POST");
    expect(init.headers.get("x-console-restart-token")).toBe("tok");
    expect(init.headers.get("x-csrf-token")).toBe("csrf-1");
    expect(replace).toHaveBeenCalledWith("/");
  });

  it("a rejected token is shown and nothing is polled", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(state("old"))
      .mockResolvedValueOnce({ ok: false, status: 403, text: async () => JSON.stringify({ error: "That restart request is no longer valid." }) });
    vi.stubGlobal("fetch", fetch);
    await expect(restartConsoleAndReload(() => true, { restartToken: "stale" })).rejects.toThrow("no longer valid");
    expect(replace).not.toHaveBeenCalled();
  });
});
