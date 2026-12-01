import { act, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SidebarNavIndicators, useSidebarOnlineCount } from "./App";
import { playersApi } from "./api/players";

describe("sidebar navigation indicators", () => {
  it("shows the online-player count only when players are online", () => {
    const { rerender } = render(<SidebarNavIndicators item="Players" onlinePlayerCount={0} addonUpdatesAvailable={false} />);
    expect(screen.queryByLabelText("0 players online")).not.toBeInTheDocument();

    rerender(<SidebarNavIndicators item="Players" onlinePlayerCount={3} addonUpdatesAvailable={false} />);
    const indicator = screen.getByLabelText("3 players online");
    expect(indicator).toHaveTextContent("3");
    expect(indicator).toHaveClass("sidebar-nav-count-online");
  });

  it("shows the Addons icon only when an update is available", () => {
    const { rerender } = render(<SidebarNavIndicators item="Addons" onlinePlayerCount={0} addonUpdatesAvailable />);
    expect(screen.getByLabelText("Addon Update Available")).toBeInTheDocument();

    rerender(<SidebarNavIndicators item="Addons" onlinePlayerCount={0} addonUpdatesAvailable={false} />);
    expect(screen.queryByLabelText("Addon Update Available")).not.toBeInTheDocument();
  });

  it("keeps a newer Players table count when an older sidebar request completes", async () => {
    let finishPoll!: (count: number) => void;
    const poll = vi.spyOn(playersApi, "onlineCount").mockImplementationOnce(() => new Promise((resolve) => { finishPoll = resolve; }));
    try {
      const { result } = renderHook(() => useSidebarOnlineCount(true));
      act(() => result.current.reportOnlinePlayerCount(2, performance.now()));
      await act(async () => { finishPoll(1); });
      expect(result.current.onlinePlayerCount).toBe(2);
      act(() => result.current.reportOnlinePlayerCount(0, performance.now()));
      expect(result.current.onlinePlayerCount).toBe(0);
    } finally {
      poll.mockRestore();
    }
  });
});
