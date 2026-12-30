import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { basesApi, type BaseLandClaim } from "../../api/bases";
import { BaseLandClaimTab } from "./BaseLandClaimTab";

vi.mock("../../api/bases", () => ({
  basesApi: {
    landClaim: vi.fn(),
    updateLandClaim: vi.fn()
  }
}));

const claim: BaseLandClaim = {
  supported: true,
  baseId: 31573,
  totemId: "459",
  map: "HaggaBasin",
  partitionId: 1,
  yaw: 90,
  verticalLevel: 1,
  maxVerticalLevel: 5,
  maxSegments: null,
  segments: [{ x: 1, y: 0, rowCount: 1 }],
  segmentCount: 1,
  duplicateCoordinates: 0
};

function renderEditor(overrides: Partial<Parameters<typeof BaseLandClaimTab>[0]> = {}) {
  const props = {
    baseId: "31573",
    baseName: "Kovalt Main",
    confirmAction: vi.fn().mockResolvedValue(true),
    onError: vi.fn(),
    ...overrides
  };
  render(<BaseLandClaimTab {...props} />);
  return props;
}

beforeEach(() => vi.clearAllMocks());

describe("BaseLandClaimTab", () => {
  it("shows the resolved totem, orientation, current grid, and restart requirement", async () => {
    vi.mocked(basesApi.landClaim).mockResolvedValue(claim);
    renderEditor();
    expect(await screen.findByText("459")).toBeInTheDocument();
    expect(screen.getByText("90°")).toBeInTheDocument();
    expect(screen.getByText(/Restart HaggaBasin after saving/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply Changes" })).toBeDisabled();
    expect(screen.getByLabelText("Sub-Fief origin")).toBeInTheDocument();
    expect(screen.getByLabelText("Existing segment 1, 0")).toBeInTheDocument();
    const north = screen.getByRole("img", { name: "World North, fixed at the top" });
    expect(north.querySelector(".land-claim-north-arrow")).not.toHaveAttribute("style");
    expect(screen.getByTestId("land-claim-world-grid")).toHaveAttribute("transform", "rotate(90 0 0)");
  });

  it("keeps the editor mounted while a manual reload is in progress", async () => {
    let finishReload!: (value: BaseLandClaim) => void;
    vi.mocked(basesApi.landClaim)
      .mockResolvedValueOnce(claim)
      .mockImplementationOnce(() => new Promise((resolve) => { finishReload = resolve; }));
    renderEditor();
    expect(await screen.findByText("459")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    expect(screen.getByText("459")).toBeInTheDocument();
    expect(screen.getByLabelText("Existing segment 1, 0")).toBeInTheDocument();
    expect(screen.queryByText(/Loading Land Claim/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reloading land claim" })).toBeDisabled();

    await act(async () => finishReload({ ...claim, segmentCount: 2 }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Reload" })).toBeEnabled());
  });

  it("keeps the last good claim visible when a manual reload fails", async () => {
    vi.mocked(basesApi.landClaim)
      .mockResolvedValueOnce(claim)
      .mockRejectedValueOnce(new Error("Database is restarting."));
    renderEditor();
    expect(await screen.findByText("459")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    expect(await screen.findByText("Database is restarting.")).toBeInTheDocument();
    expect(screen.getByText("459")).toBeInTheDocument();
    expect(screen.getByLabelText("Existing segment 1, 0")).toBeInTheDocument();
  });

  it("adds only adjacent cells and saves them with a capped vertical level", async () => {
    vi.mocked(basesApi.landClaim).mockResolvedValue(claim);
    vi.mocked(basesApi.updateLandClaim).mockResolvedValue({
      supported: true,
      backupCreated: true,
      result: {
        ...claim,
        ok: true,
        added: 1,
        verticalChanged: true,
        verticalLevel: 5,
        segmentCount: 2,
        segments: [...claim.segments, { x: 2, y: 0, rowCount: 1 }]
      }
    });
    const props = renderEditor();
    const cell = await screen.findByLabelText("Add segment 2, 0");
    fireEvent.click(cell);
    expect(screen.getByLabelText("Remove selected segment 2, 0")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Vertical Level"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply Changes" }));
    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      "Apply these land claim changes to Kovalt Main?",
      expect.objectContaining({ title: "Edit Land Claim" })
    ));
    await waitFor(() => expect(basesApi.updateLandClaim).toHaveBeenCalledWith("31573", [{ x: 2, y: 0 }], 5));
    const result = await screen.findByText(/A safety backup was created/);
    const banner = result.closest(".inline-task-result");
    expect(banner).toHaveClass("result-ok");
  });

  it("removing a selected bridge also removes selected cells that depend on it", async () => {
    vi.mocked(basesApi.landClaim).mockResolvedValue(claim);
    renderEditor();
    fireEvent.click(await screen.findByLabelText("Add segment 2, 0"));
    fireEvent.click(screen.getByLabelText("Add segment 3, 0"));
    expect(screen.getByLabelText("Remove selected segment 3, 0")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Remove selected segment 2, 0"));
    expect(screen.queryByLabelText("Remove selected segment 3, 0")).not.toBeInTheDocument();
  });

  it("only offers vertical expansion up to level two for a new Polar Sink claim", async () => {
    vi.mocked(basesApi.landClaim).mockResolvedValue({
      ...claim,
      map: "PolarCap_1",
      verticalLevel: 0,
      maxVerticalLevel: 2,
      maxSegments: 0,
      segments: [],
      segmentCount: 0
    });
    renderEditor();
    expect(await screen.findByText("Horizontal expansion is unavailable on this map.")).toBeInTheDocument();
    expect(screen.getByLabelText("Sub-Fief origin")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Add segment/)).not.toBeInTheDocument();
    const verticalLevel = screen.getByRole("combobox", { name: "Vertical Level" });
    expect(Array.from(verticalLevel.querySelectorAll("option"), (option) => option.value)).toEqual(["0", "1", "2"]);
    fireEvent.change(verticalLevel, { target: { value: "2" } });
    expect(screen.getByRole("button", { name: "Apply Changes" })).toBeEnabled();
  });

  it("still displays existing Polar Sink extensions that exceed the map limit", async () => {
    vi.mocked(basesApi.landClaim).mockResolvedValue({ ...claim, map: "PolarCap_1", maxVerticalLevel: 2, maxSegments: 0 });
    renderEditor();
    expect(await screen.findByText("This claim already exceeds a limit for this map.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Add segment 2, 0")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Existing segment 1, 0")).toBeInTheDocument();
  });

  it("offers one cell on a map allowing one more segment, then no more", async () => {
    vi.mocked(basesApi.landClaim).mockResolvedValue({ ...claim, segmentCount: 0, segments: [], maxSegments: 1 });
    renderEditor();
    fireEvent.click(await screen.findByLabelText("Add segment 1, 0"));
    expect(screen.getByLabelText("Remove selected segment 1, 0")).toBeInTheDocument();
    expect(screen.queryByLabelText("Add segment 2, 0")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Remove selected segment 1, 0"));
    expect(screen.getByLabelText("Add segment 1, 0")).toBeInTheDocument();
  });
});

describe("BaseLandClaimTab on the Bases page", () => {
  it("adds a segment and a level with the same confirmation and payload", async () => {
    vi.mocked(basesApi.landClaim).mockResolvedValue(claim);
    vi.mocked(basesApi.updateLandClaim).mockResolvedValue({ supported: true, backupCreated: true, result: { ...claim, ok: true, added: 1, verticalChanged: true, verticalLevel: 2 } } as never);
    const props = renderEditor({ page: true });
    fireEvent.click(await screen.findByRole("button", { name: "Add segment 2, 0" }));
    expect(screen.getByRole("button", { name: "Lower Level" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Raise Level" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply Land Claim" }));
    await waitFor(() => expect(basesApi.updateLandClaim).toHaveBeenCalledWith("31573", [{ x: 2, y: 0 }], 2));
    expect(props.confirmAction).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ warning: expect.stringContaining("database backup first") }));
  });
});
