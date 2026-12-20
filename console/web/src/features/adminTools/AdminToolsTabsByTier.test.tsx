import { render, screen, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { canOpenPage, setConsoleAccess, useConsoleAccess } from "../../lib/consoleAccess";
import { AdminToolsPanel } from "./AdminToolsPanel";
import tierActions from "../../test/tierActions.json";

// Any API the panel loads fails unless a test sets it; the panel treats that as unavailable.
function apiStub() {
  const fns: Record<string, ReturnType<typeof vi.fn>> = {};
  return new Proxy(fns, { get: (target, key: string) => (target[key] ??= vi.fn(async () => { throw new Error("not stubbed"); })) });
}
vi.mock("../../api/admin", () => ({ adminApi: apiStub() }));
vi.mock("../../api/server", () => ({ serverApi: apiStub() }));
vi.mock("../../api/players", () => ({ playersApi: apiStub() }));
vi.mock("../../api/liveMap", () => ({ liveMapApi: apiStub() }));
vi.mock("../../api/maps", () => ({ mapsApi: apiStub() }));
vi.mock("../../api/setup", () => ({ setupApi: apiStub() }));

// The effective action list /api/auth/me returns for each default tier, generated from
// console/api/src/policy.js by console/api/scripts/export-tier-actions.mjs (the API suite
// fails when this file is stale). The web derives what to show from these lists; it holds
// no tier table of its own, and neither does this test.
const ACTIONS = tierActions as Record<string, string[]>;
const MODERATOR = ACTIONS.moderator;

const TIERS: Record<string, { actions: string[]; tabs: string[] }> = {
  owner: { actions: ACTIONS.owner, tabs: ["Live Tools", "Restart Schedule", "Character Transfer", "Command History"] },
  admin: { actions: ACTIONS.admin, tabs: ["Live Tools", "Restart Schedule", "Character Transfer", "Command History"] },
  moderator: { actions: ACTIONS.moderator, tabs: ["Live Tools"] },
  player: { actions: ACTIONS.player, tabs: [] }
};
const ALL_TABS = ["Live Tools", "Restart Schedule", "Character Transfer", "Command History"];

function signIn(tier: string, actions: string[]) {
  setConsoleAccess("ready", { username: tier, displayName: tier, tier }, actions);
}
function Probe() {
  const access = useConsoleAccess();
  return <output data-testid="page">{String(canOpenPage("Admin Tools", access))}</output>;
}
const renderPanel = () => render(<><Probe /><AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} /></>);
const shownTabs = () => screen.queryAllByRole("tab").map((tab) => tab.textContent);

beforeEach(() => { window.localStorage.clear(); vi.clearAllMocks(); });
afterEach(() => setConsoleAccess("loading"));

describe("Admin Tools shows only the tabs the signed-in tier can use", () => {
  for (const [tier, { actions, tabs }] of Object.entries(TIERS)) {
    test(`${tier}: tabs ${tabs.length ? tabs.join(", ") : "none, and the page itself is hidden"}`, () => {
      signIn(tier, actions);
      renderPanel();
      expect(shownTabs()).toEqual(tabs);
      for (const hidden of ALL_TABS.filter((name) => !tabs.includes(name))) expect(screen.queryByRole("tab", { name: hidden })).toBeNull();
      expect(screen.getByTestId("page")).toHaveTextContent(tabs.length ? "true" : "false");
    });
  }

  test("a Moderator sees Live Tools open, and no blank Restart Schedule or Character Transfer page", () => {
    signIn("moderator", MODERATOR);
    renderPanel();
    expect(screen.getByRole("tab", { name: "Live Tools" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText("Schedule Server Restart & Queue")).toBeNull();
    expect(screen.queryByText("Character Transfer Settings")).toBeNull();
  });

  test("a saved tab the tier cannot use is not opened; the page opens on the first allowed tab", () => {
    window.localStorage.setItem("arrakis.adminToolsTab", "transfer");
    signIn("moderator", MODERATOR);
    renderPanel();
    expect(screen.getByRole("tab", { name: "Live Tools" })).toHaveAttribute("aria-selected", "true");
  });

  test("an operator-widened policy makes the hidden tab appear, and a narrowed one removes it", () => {
    signIn("moderator", MODERATOR);
    const { rerender } = renderPanel();
    expect(shownTabs()).toEqual(["Live Tools"]);
    signIn("moderator", [...MODERATOR, "admin:history:read"]);
    rerender(<><Probe /><AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} /></>);
    expect(shownTabs()).toEqual(["Live Tools", "Command History"]);
    fireEvent.click(screen.getByRole("tab", { name: "Command History" }));
    expect(screen.getByRole("tab", { name: "Command History" })).toHaveAttribute("aria-selected", "true");
    signIn("moderator", MODERATOR);
    rerender(<><Probe /><AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} /></>);
    expect(shownTabs()).toEqual(["Live Tools"]);
    expect(screen.getByRole("tab", { name: "Live Tools" })).toHaveAttribute("aria-selected", "true");
  });

  test("a grant of only server:restart shows the Restart Schedule tab and keeps the page entry visible (it was missing from the page entry before)", () => {
    signIn("moderator", ["server:restart"]);
    renderPanel();
    expect(shownTabs()).toEqual(["Restart Schedule"]);
    expect(screen.getByTestId("page")).toHaveTextContent("true");
  });

  test("an admin-style grant of only the transfer read shows only Character Transfer", () => {
    signIn("moderator", ["admin:transfer-settings:read"]);
    renderPanel();
    expect(shownTabs()).toEqual(["Character Transfer"]);
    expect(screen.getByTestId("page")).toHaveTextContent("true");
  });
});
