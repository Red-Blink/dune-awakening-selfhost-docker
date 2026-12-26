import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CharacterAdminUI } from "./CharacterAdminUI";
import { setConsoleAccess } from "../../lib/consoleAccess";

vi.mock("./PlayerSummary", () => ({ PlayerSummary: ({ actions }: { actions?: ReactNode }) => <div data-testid="summary">{actions}</div> }));
vi.mock("./PlayerDetailTab", () => ({ PlayerDetailTab: () => <div>Inventory</div> }));
vi.mock("./PlayerTeleportControls", () => ({ PlayerTeleportControls: () => <div>Teleport controls</div> }));

function renderAdmin() {
  render(<CharacterAdminUI detail={{ player: { online_status: "Online" }, capabilities: {} }} fallback={{}}
    dbPlayerId="1" actionPlayerId="synthetic" playerName="Test Player" onError={vi.fn()} onRefresh={vi.fn()}
    onClose={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} waitForTask={vi.fn().mockResolvedValue({ status: "succeeded" })}
    formatMutationResult={() => ""} restartGate={vi.fn()} />);
}

// test/setup.ts grants "*" to every other test; these renders use a limited role.
afterEach(() => { cleanup(); setConsoleAccess("ready", { username: "owner", displayName: "Owner", tier: "owner" }, ["*"]); });

describe("Character admin boxes follow the role's grants", () => {
  it("renders no Give Items box for a role that cannot give items", () => {
    setConsoleAccess("ready", { username: "viewer", displayName: "Viewer", tier: "moderator" }, ["players:read"]);
    renderAdmin();
    expect(screen.queryByText("Give Items")).toBeNull();
    expect(screen.queryByText("Quick Rewards")).toBeNull();
  });

  it("renders the Give Items box for a role that may give items", () => {
    setConsoleAccess("ready", { username: "ops", displayName: "Ops", tier: "admin" }, ["players:read", "players:give-item"]);
    renderAdmin();
    expect(screen.getByText("Give Items")).toBeInTheDocument();
  });
});
