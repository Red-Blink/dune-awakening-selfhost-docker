import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { basesApi, type BaseWater } from "../../api/bases";
import { BaseWaterTab, type BaseWaterAutoRefillProps } from "./BaseWaterTab";

vi.mock("../../api/bases", () => ({ basesApi: { water: vi.fn(), updateWaterCargo: vi.fn() } }));

const PAYLOAD: BaseWater = {
  supported: true,
  baseId: 1006,
  containers: [{ type: "waterCistern", name: "Water Cistern", count: 1, stored: 1250, capacity: 5000, percent: 25 }]
};

// Auto-refill is BasesPanel's state; the tab only renders what it is handed.
// Off here so these tests are about the load path and nothing else.
const AUTO_REFILL: BaseWaterAutoRefillProps = {
  supported: false,
  unavailable: false,
  enabled: false,
  saving: false,
  stalledAt: "",
  consecutiveQueues: 0,
  canToggle: false,
  tooltip: "",
  onToggle: () => {},
  onRetry: () => {}
};

// Hands back the resolve/reject of every call, so a test can settle them out of
// the order they were made.
function gatedWater() {
  const gates: Array<{ resolve: (value: BaseWater) => void; reject: (error: unknown) => void }> = [];
  vi.mocked(basesApi.water).mockImplementation(() => new Promise((resolve, reject) => {
    gates.push({ resolve, reject });
  }) as never);
  return gates;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("BaseWaterTab", () => {
  it("keeps vehicle water separate and reports a queued cargo refill", async () => {
    const cargo = {
      vehicleId: 608, name: "Carrier Ornithopter Water Container", capacity: 3000000, stored: 75150,
      percent: 3, canManage: true, queued: false, autoRefillEnabled: false, stalled: false
    };
    vi.mocked(basesApi.water)
      .mockResolvedValueOnce({ ...PAYLOAD, waterCargo: [cargo] })
      .mockResolvedValueOnce({ ...PAYLOAD, waterCargo: [{ ...cargo, queued: true }] });
    vi.mocked(basesApi.updateWaterCargo).mockResolvedValue({ supported: true, result: { ok: true, queued: true } });
    render(<BaseWaterTab baseId="1006" autoRefill={AUTO_REFILL} />);
    const section = within(await screen.findByRole("region", { name: "Vehicle Water Cargo" }));
    expect(section.getByText("75.15 / 3,000 L")).toBeInTheDocument();
    expect(screen.getByText("1.25 / 5 L")).toBeInTheDocument();
    fireEvent.click(section.getByRole("button", { name: "Fill Cargo" }));
    expect(await screen.findByRole("button", { name: "Cancel Queued Refill" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Water cargo refill queued until the map stops.");
    expect(basesApi.updateWaterCargo).toHaveBeenCalledWith("1006", 608, { operation: "refill" });
  });

  it("shows water tower volumes in liters at milliliter precision", async () => {
    vi.mocked(basesApi.water).mockResolvedValue({
      ...PAYLOAD,
      containers: [{ type: "waterTower", name: "Water Tower", count: 12, stored: 3345667, capacity: 9000000, percent: 37.2 }]
    });
    render(<BaseWaterTab baseId="1006" autoRefill={AUTO_REFILL} />);
    expect(await screen.findByText("3,345.667 / 9,000 L")).toBeInTheDocument();
    expect(screen.getByText("37.2%")).toBeInTheDocument();
  });

  // StrictMode double-invokes the load effect, so two requests are genuinely
  // open at once and whichever settles last writes state.
  it("ignores a stale response that settles after a newer one", async () => {
    const gates = gatedWater();
    render(<StrictMode><BaseWaterTab baseId="1006" autoRefill={AUTO_REFILL} /></StrictMode>);
    await waitFor(() => expect(gates.length).toBe(2));

    gates[1].resolve(PAYLOAD);
    expect(await screen.findByText("1.25 / 5 L")).toBeInTheDocument();

    // The older attempt failing afterwards must not replace the loaded levels.
    gates[0].reject(new Error("stale failure"));
    await waitFor(() => expect(screen.getByText("1.25 / 5 L")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText(/stale failure/)).toBeNull();
  });

  // Unlike the Inventory tab, this one refetches on a mounted instance:
  // BasesPanel bumps refreshToken after an immediate refill. A refill that
  // lands while the first read is still open must not be overwritten by it.
  it("keeps the refreshed levels when the request it replaced settles late", async () => {
    const gates = gatedWater();
    const { rerender } = render(
      <BaseWaterTab baseId="1006" autoRefill={AUTO_REFILL} refreshToken={0} />);
    await waitFor(() => expect(gates.length).toBe(1));

    // Refill completes and bumps the token while the first read is still open.
    rerender(<BaseWaterTab baseId="1006" autoRefill={AUTO_REFILL} refreshToken={1} />);
    await waitFor(() => expect(gates.length).toBe(2));

    gates[1].resolve({
      ...PAYLOAD,
      containers: [{ type: "waterCistern", name: "Water Cistern", count: 1, stored: 5000, capacity: 5000, percent: 100 }]
    });
    expect(await screen.findByText("5 / 5 L")).toBeInTheDocument();

    // The pre-refill read arriving late would otherwise show the old level.
    gates[0].resolve(PAYLOAD);
    await waitFor(() => expect(screen.getByText("5 / 5 L")).toBeInTheDocument());
    expect(screen.queryByText("1.25 / 5 L")).toBeNull();
  });
});

// Issue 1608: a water holder the table does not know is listed with what it holds and no invented capacity or fill bar.
describe("BaseWaterTab capacity unknown", () => {
  it("shows the stored water and 'capacity unknown' for a holder without a known capacity, and a normal card for the rest", async () => {
    vi.mocked(basesApi.water).mockResolvedValue({
      supported: true,
      baseId: 1006,
      containers: [
        { type: "waterCistern", name: "Water Cistern", count: 1, stored: 1250, capacity: 5000, percent: 25 },
        { type: "unknown:smallinsulatedcistern_placeable", name: "Small Insulated Cistern", count: 2, stored: 300, capacity: 0, percent: 0, capacityKnown: false }
      ]
    });
    render(<BaseWaterTab baseId="1006" autoRefill={AUTO_REFILL} />);

    expect(await screen.findByText("Small Insulated Cistern")).toBeInTheDocument();
    expect(screen.getByText("0.3 L (capacity unknown)")).toBeInTheDocument();
    expect(screen.queryByText("300 / 0")).toBeNull();
    // Only the known card draws a fill bar and a percent.
    expect(screen.getAllByText("Water Fill")).toHaveLength(1);
    expect(screen.getByText("1.25 / 5 L")).toBeInTheDocument();
  });
});
