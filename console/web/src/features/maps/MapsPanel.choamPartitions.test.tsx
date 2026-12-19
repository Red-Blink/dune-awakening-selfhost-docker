import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../api/maps", () => ({ mapsApi: {} }));
vi.mock("../../api/players", () => ({ playersApi: { online: () => Promise.resolve({ rows: [] }) } }));

import { ChoamTerminalsEditor } from "./MapsPanel";
import { setConsoleAccess } from "../../lib/consoleAccess";

const TRANSFORM = { x: -89034.6, y: -38629.5, z: 10539.03, qx: 0, qy: 0, qz: 0.7352, qw: 0.6778 };
const POLAR_INSTANCES = [
  { partition_id: "42", dimension_index: 0, label: "PolarCap_1_0" },
  { partition_id: "45", dimension_index: 1, label: "PolarCap_1_1" }
];
const POLAR = {
  key: "polar-cap-trade-post",
  name: "Polar Cap Trade Post",
  mapName: "Polar Cap",
  transform: TRANSFORM,
  defaultTransform: TRANSFORM,
  custom: false,
  instances: POLAR_INSTANCES,
  instanceCount: 2
};
const PLACEMENT = {
  trade_center_key: "polar-cap-trade-post",
  trade_center_name: "Polar Cap Trade Post",
  dimension_index: 1,
  partition_id: "45",
  actor_id: "900",
  source_player_id: "",
  created_at: "",
  actor_present: true
};

function renderEditor() {
  const onInstall = vi.fn();
  const onRemove = vi.fn();
  render(<ChoamTerminalsEditor
    // Three Hagga Basin sietches: coverage must not be counted against these.
    overview={{
      supported: true,
      tradeCenters: [POLAR],
      sietches: [{ partition_id: "1", dimension_index: 0, label: "A" }, { partition_id: "2", dimension_index: 1, label: "B" }, { partition_id: "3", dimension_index: 2, label: "C" }],
      placements: [PLACEMENT],
      positionLimits: { radiusUu: 5000, verticalUu: 2000 }
    }}
    savingKey=""
    result={null}
    onInstall={onInstall}
    onRemove={onRemove}
    onSavePosition={vi.fn()}
    onResetPosition={vi.fn()}
  />);
  return { onInstall, onRemove };
}

describe("CHOAM terminal partitions", () => {
  it("counts coverage against the post's own map and shows the map name", () => {
    renderEditor();
    expect(screen.getByText("1 / 2 Sietches")).toBeInTheDocument();
    expect(screen.getByText("Polar Cap")).toBeInTheDocument();
  });

  it("installs or removes one partition at a time", () => {
    const { onInstall, onRemove } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Partitions" }));
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);

    fireEvent.click(within(items[0]).getByRole("button", { name: "Install" }));
    expect(onInstall).toHaveBeenCalledWith(expect.objectContaining({ key: "polar-cap-trade-post" }), POLAR_INSTANCES[0]);

    fireEvent.click(within(items[1]).getByRole("button", { name: "Remove" }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ key: "polar-cap-trade-post" }), POLAR_INSTANCES[1]);
  });

  it("offers no install, remove or position controls to someone who may only read maps", () => {
    setConsoleAccess("ready", { username: "viewer", displayName: "Viewer", tier: "viewer" }, ["maps:read"]);
    renderEditor();
    expect(screen.getByText("Polar Cap Trade Post")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Partitions" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Position/ })).toBeNull();
  });
});
