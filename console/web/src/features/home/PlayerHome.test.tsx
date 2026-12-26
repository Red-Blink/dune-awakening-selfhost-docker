import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { api } from "../../api/client";
import { PlayerHome } from "./PlayerHome";

vi.mock("../../api/client", () => ({ api: vi.fn() }));
const mockApi = vi.mocked(api);

describe("PlayerHome (UI-1)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the server summary in the same key/value tiles and status pill as the admin Home", async () => {
    mockApi.mockResolvedValue({
      data: {
        summary: { overall: "Ready", title: "Arrakis Test", region: "Europe", mode: "PvE", population: { current: 3, max: 20 } },
        gameServers: [{ map: "Survival_1", status: "Running", uptime: "2h" }],
      },
    } as never);
    const { container } = render(<PlayerHome />);
    expect(await screen.findByText("Arrakis Test")).toBeTruthy();
    expect(container.querySelector("dl")).toBeNull();
    const tiles = [...container.querySelectorAll(".key-value-grid .key-value-item")].map((tile) => tile.textContent);
    expect(tiles).toEqual(["StatusReady", "RegionEurope", "ModePvE", "Players Online3 / 20"]);
    expect(container.querySelector(".key-value-item .badge.badge-pass")?.textContent).toBe("Ready");
    expect(screen.getByText("Survival_1")).toBeTruthy();
  });

  it("leaves out tiles the server did not report and shows a bare count when there is no maximum", async () => {
    mockApi.mockResolvedValue({ data: { summary: { overall: "Starting", population: { current: 0 } } } } as never);
    const { container } = render(<PlayerHome />);
    await screen.findByText("Starting");
    const tiles = [...container.querySelectorAll(".key-value-item")].map((tile) => tile.textContent);
    expect(tiles).toEqual(["StatusStarting", "Players Online0"]);
    expect(container.querySelector(".badge-warn")).toBeTruthy();
  });

  it("says so when the status cannot be loaded", async () => {
    mockApi.mockRejectedValue(new Error("down"));
    render(<PlayerHome />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Server status is unavailable right now.");
  });
});
