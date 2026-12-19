import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addonTestingApi, addonsApi, type AddonLifecycle, type AddonTestBuild, type AddonTestingState, type CommunityAddonSummary, type InstalledAddon } from "../../api/addons";
import { AddonsPanel } from "./AddonsPanel";
import { addonUpdateAvailable, hasAddonUpdates } from "./addonVersions";
import "../../styles.css";

vi.mock("../../api/addons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/addons")>();
  return {
    ...actual,
    addonTestingApi: {
      status: vi.fn(), setEnabled: vi.fn(), upload: vi.fn(), approve: vi.fn(), preview: vi.fn(),
      rollback: vi.fn(), remove: vi.fn(), bridge: vi.fn()
    },
    addonsApi: {
      community: vi.fn(),
      installed: vi.fn(),
      installCommunity: vi.fn(),
      updateCommunity: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      remove: vi.fn(),
      bridge: vi.fn()
    }
  };
});

const catalogAddon: CommunityAddonSummary = {
  id: "eda-exchange-bot",
  name: "EDA Exchange Bot",
  description: "Automated exchange deliveries.",
  author: "Atobo",
  version: "0.11.0",
  sourceUrl: "https://github.com/example/eda-exchange-bot",
  manifestUrl: "https://example.test/eda-exchange-bot.json",
  lifecycle: "active",
  lifecycleMessage: "",
  lifecycleUrl: "",
  permissions: ["database:read", "database:write", "scheduler:server"],
  provenance: {}
};

const installedAddon: InstalledAddon = {
  id: catalogAddon.id,
  name: catalogAddon.name,
  description: catalogAddon.description,
  author: catalogAddon.author,
  version: "0.9.2",
  type: "ui",
  status: "Enabled",
  enabled: true,
  lifecycle: "active",
  lifecycleMessage: "",
  lifecycleUrl: "",
  entryPath: "web/index.html",
  permissions: ["database:read", "database:write"],
  approvedPermissions: ["database:read", "database:write"],
  provenance: {}
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.clearAllMocks();
  vi.mocked(addonTestingApi.status).mockRejectedValue(new Error("Access denied"));
  vi.mocked(addonsApi.community).mockResolvedValue({ schemaVersion: 1, sourceUrl: "https://example.test/index.json", updatedAt: "", addons: [catalogAddon] });
  vi.mocked(addonsApi.installed).mockResolvedValue({ addons: [installedAddon] });
  vi.mocked(addonsApi.updateCommunity).mockResolvedValue({
    ok: true,
    addon: { ...installedAddon, version: catalogAddon.version, permissions: catalogAddon.permissions, approvedPermissions: catalogAddon.permissions },
    sha256: "a".repeat(64),
    previousVersion: installedAddon.version,
    preservedConfiguration: true
  });
});

afterEach(() => {
  // Flush pending React effects while their browser API stubs still exist.
  cleanup();
  vi.unstubAllGlobals();
});

it("shows addon testing only when authorized by the Console", async () => {
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId="" clearSelectedAddon={vi.fn()}
    setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn()} />);
  await screen.findByRole("link", { name: catalogAddon.name });
  expect(addonTestingApi.status).toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Addon Testing/ })).not.toBeInTheDocument();
});

it("opens approved test builds in a sandbox, reports errors and restores the previous build", async () => {
  const disabled: AddonTestingState = { enabled: false, current: null, previous: null, maxUploadBytes: 20 * 1024 * 1024 };
  const enabled = { ...disabled, enabled: true };
  const build: AddonTestBuild = {
    buildId: "latest", id: installedAddon.id, name: "Local QA Build", version: installedAddon.version,
    permissions: ["files:addon-data", "rewards:grant"], previewPermissions: ["files:addon-data"],
    uploadedAt: "2026-12-07T12:00:00Z", approved: false, sha256: "a".repeat(64)
  };
  const previous = { ...build, name: "Previous QA Build", buildId: "previous", approved: true };
  const uploaded = { ...enabled, current: build, previous };
  const approved = { ...uploaded, current: { ...build, approved: true } };
  vi.mocked(addonTestingApi.status).mockResolvedValue(disabled);
  vi.mocked(addonTestingApi.setEnabled).mockResolvedValue(enabled);
  vi.mocked(addonTestingApi.upload).mockResolvedValue(uploaded);
  vi.mocked(addonTestingApi.approve).mockResolvedValue(approved);
  vi.mocked(addonTestingApi.preview).mockResolvedValue({ src: "/addon-test-preview/example/web/index.html" });
  vi.mocked(addonTestingApi.bridge).mockRejectedValue(new Error("This action is unavailable in Addon Testing."));
  vi.mocked(addonTestingApi.rollback).mockResolvedValue({ ...approved, current: previous, previous: approved.current });

  const confirmAction = vi.fn().mockResolvedValue(true);
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId="" clearSelectedAddon={vi.fn()}
    setAddonUpdateAvailable={vi.fn()} confirmAction={confirmAction} />);
  fireEvent.click(await screen.findByRole("button", { name: "Enable Addon Testing" }));
  const panel = await screen.findByRole("region", { name: "Addon Testing" });
  const zip = new File(["fixture"], "test-addon.zip", { type: "application/zip" });
  fireEvent.change(within(panel).getByLabelText("Addon ZIP"), { target: { files: [zip] } });
  await within(panel).findByText("Local QA Build", { exact: false });
  expect(addonTestingApi.upload).toHaveBeenCalledWith(zip, null);
  expect(within(panel).getByText("Unavailable in Preview")).toBeVisible();
  expect(within(panel).queryByTitle("Local QA Build")).not.toBeInTheDocument();
  fireEvent.click(within(panel).getByRole("button", { name: "Approve & Open Preview" }));
  const iframe = await within(panel).findByTitle("Local QA Build") as HTMLIFrameElement;
  expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
  expect(addonTestingApi.approve).toHaveBeenCalledWith(build);
  expect(addonTestingApi.preview).toHaveBeenCalledWith(build.buildId);

  await act(async () => window.dispatchEvent(new MessageEvent("message", {
    source: iframe.contentWindow, origin: "null",
    data: { type: "dune-addon-request", requestId: "1", addonId: build.id, action: "rewards.deliver" }
  })));
  await within(panel).findByText(/rewards\.deliver.*unavailable in Addon Testing/);
  expect(addonTestingApi.bridge).toHaveBeenCalledWith(build.buildId, "rewards.deliver", {});
  expect(addonsApi.bridge).not.toHaveBeenCalled();
  fireEvent.click(within(panel).getByRole("button", { name: "Restore Previous Build" }));
  await within(panel).findByText("Previous QA Build", { exact: false });
  expect(addonTestingApi.rollback).toHaveBeenCalledWith(build.buildId);
  expect(within(panel).queryByTitle("Local QA Build")).not.toBeInTheDocument();
  expect(screen.getByRole("table", { name: "Addons" })).toHaveTextContent(catalogAddon.name);
});

it("checks GitHub only on explicit refresh and keeps the list visible during backoff", async () => {
  const index = { schemaVersion: 1, sourceUrl: "", updatedAt: "", addons: [catalogAddon], checkedAt: "2026-11-29T12:00:00Z" };
  vi.mocked(addonsApi.community).mockResolvedValue(index);
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn()} />);
  await screen.findByRole("link", { name: catalogAddon.name });
  expect(addonsApi.community).toHaveBeenCalledWith(false);
  const refresh = screen.getByRole("button", { name: "Refresh Addons" });
  fireEvent.click(refresh);
  await screen.findByText("Catalog Is Up to Date.");
  expect(addonsApi.community).toHaveBeenLastCalledWith(true);
  vi.mocked(addonsApi.community).mockResolvedValue({ ...index, stale: true, retryAt: "2026-11-29T12:03:00Z" });
  fireEvent.click(refresh);
  await screen.findByText(/Showing the catalog last checked at .*Try again after/);
  expect(screen.getByRole("link", { name: catalogAddon.name })).toBeVisible();
});

it("groups addon identity and submenu controls into five clear columns", async () => {
  const setPinnedAddons = vi.fn();
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={setPinnedAddons} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} />);
  const table = await screen.findByRole("table", { name: "Addons" });
  expect(within(table).getAllByRole("columnheader").map((heading) => heading.textContent)).toEqual(["Addon", "Version", "Permissions", "Status", "Actions"]);
  const identity = within(table).getByRole("link", { name: catalogAddon.name }).closest("td")!;
  expect(within(identity).getByText(catalogAddon.author)).toBeInTheDocument();
  const pin = within(table).getByRole("checkbox", { name: /Sub-Menu/ });
  expect(pin.closest("td")).toHaveClass("addon-actions-column");
  setPinnedAddons.mockClear();
  fireEvent.click(pin);
  expect(setPinnedAddons).toHaveBeenCalledOnce();
  expect(setPinnedAddons.mock.calls[0][0]([])).toEqual([{ id: installedAddon.id, name: installedAddon.name, entryPath: installedAddon.entryPath, enabled: true }]);
});

it.each<{ lifecycle: AddonLifecycle; status: string; installable: boolean }>([
  { lifecycle: "active", status: "Available", installable: true },
  { lifecycle: "deprecated", status: "Available", installable: true },
  { lifecycle: "unsupported", status: "Unsupported", installable: false },
  { lifecycle: "blocked", status: "Blocked", installable: false }
])("shows $status in the Status column for an uninstalled $lifecycle addon", async ({ lifecycle, status, installable }) => {
  vi.mocked(addonsApi.community).mockResolvedValue({ schemaVersion: 1, sourceUrl: "https://example.test/index.json", updatedAt: "", addons: [{ ...catalogAddon, lifecycle }] });
  vi.mocked(addonsApi.installed).mockResolvedValue({ addons: [] });
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} />);
  const table = await screen.findByRole("table", { name: "Addons" });
  const row = within(table).getByRole("link", { name: catalogAddon.name }).closest("tr")!;
  const statusCell = within(row).getAllByRole("cell")[3];
  expect(statusCell).toHaveTextContent(new RegExp(`^${status}$`));
  const install = within(row).getByRole("button", { name: "Install" });
  if (installable) {
    expect(install).toBeEnabled();
  } else {
    expect(install).toBeDisabled();
    expect(within(row).queryByText("Available")).not.toBeInTheDocument();
    expect(within(row).getAllByText(status)).toHaveLength(1);
  }
});

it("keeps full addon descriptions available from an accessible disclosure", async () => {
  let resize: (() => void) | undefined;
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} });
  const description = "A detailed addon description that is longer than the compact preview and remains available on demand.";
  vi.mocked(addonsApi.community).mockResolvedValue({ schemaVersion: 1, sourceUrl: "https://example.test/index.json", updatedAt: "", addons: [{ ...catalogAddon, description }] });
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} />);
  await screen.findByTitle(description);
  expect(screen.queryByRole("button", { name: "More" })).not.toBeInTheDocument();
  const measure = document.querySelector(".addon-description-measure")!;
  Object.defineProperties(measure, { scrollWidth: { configurable: true, value: 600 }, clientWidth: { configurable: true, value: 200 } });
  act(() => resize?.());
  const toggle = await screen.findByRole("button", { name: "More" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByTitle(description)).toHaveTextContent(description);
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByTitle(description)).toBeVisible();
  expect(toggle).toHaveTextContent("Less");
  Object.defineProperty(measure, "clientWidth", { configurable: true, value: 800 });
  act(() => resize?.());
  expect(screen.queryByRole("button", { name: "Less" })).not.toBeInTheDocument();
});

it("explains companion and database removal before uninstalling Airdrop", async () => {
  const notice = "This stops the companion and deletes its reward queues and database triggers.";
  vi.mocked(addonsApi.installed).mockResolvedValue({ addons: [{ ...installedAddon, uninstallNotice: notice }] });
  const confirmAction = vi.fn().mockResolvedValue(false);
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={confirmAction} />);
  fireEvent.click(await screen.findByRole("button", { name: "Uninstall" }));
  expect(confirmAction).toHaveBeenCalledWith(expect.stringContaining(notice), { danger: true, confirmLabel: "Uninstall" });
  expect(addonsApi.remove).not.toHaveBeenCalled();
});

it("reports failed cleanup and keeps the addon visible and disabled for retry", async () => {
  vi.mocked(addonsApi.remove).mockRejectedValue(new Error("Companion cleanup failed. Retry Uninstall."));
  vi.mocked(addonsApi.installed).mockResolvedValueOnce({ addons: [installedAddon] })
    .mockResolvedValue({ addons: [{ ...installedAddon, enabled: false, status: "Disabled" }] });
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} />);
  fireEvent.click(await screen.findByRole("button", { name: "Uninstall" }));
  expect(await screen.findByText(/^Uninstall Failed\./)).toBeInTheDocument();
  expect(screen.getByText("Companion cleanup failed. Retry Uninstall.")).toBeInTheDocument();
  expect(screen.getByText("Disabled")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Uninstall" })).toBeEnabled();
  expect(screen.queryByText(/^Addon Uninstalled/)).not.toBeInTheDocument();
});

describe("AddonsPanel updates", () => {
  it("only bridges messages from the active sandboxed addon frame", async () => {
    vi.mocked(addonsApi.bridge).mockResolvedValue({ ok: true, result: {} });
    // Finish the asynchronous addon load and its message-listener effect before
    // sending an event. Seeing the iframe alone does not flush passive effects.
    await act(async () => {
      render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId={installedAddon.id} clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} />);
    });
    const frame = await screen.findByTitle(installedAddon.name) as HTMLIFrameElement;
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
    const data = { type: "dune-addon-request", addonId: installedAddon.id, requestId: "test-request", action: "leadership.players.list", payload: {} };
    window.dispatchEvent(new MessageEvent("message", { data, origin: window.location.origin, source: window }));
    expect(addonsApi.bridge).not.toHaveBeenCalled();
    window.dispatchEvent(new MessageEvent("message", { data, origin: "null", source: frame.contentWindow }));
    await waitFor(() => expect(addonsApi.bridge).toHaveBeenCalledWith(installedAddon.id, data.action, {}));
  });
  it("keeps multiple permission labels contained beside addon status", async () => {
    render(<AddonsPanel
      pinnedAddons={[]}
      setPinnedAddons={vi.fn()}
      selectedAddonId=""
      clearSelectedAddon={vi.fn()}
      setAddonUpdateAvailable={vi.fn()}
      confirmAction={vi.fn().mockResolvedValue(true)}
    />);

    const permission = await screen.findByText("Database Read & Write");
    const cell = permission.closest("td");
    expect(cell).toHaveClass("addon-permissions-cell");
    expect(getComputedStyle(cell as HTMLElement).overflow).toBe("hidden");
    expect(getComputedStyle(permission).whiteSpace).toBe("normal");
    expect(getComputedStyle(permission).overflowWrap).toBe("anywhere");
    expect(screen.getByText("Scheduler Server")).toBeInTheDocument();
    expect(screen.getByText("Enabled").closest("td")).not.toBe(cell);
  });

  it("detects newer semantic versions but not equal, older, or malformed versions", () => {
    expect(addonUpdateAvailable("0.9.2", "0.11.0")).toBe(true);
    expect(addonUpdateAvailable("1.0.0-rc.2", "1.0.0")).toBe(true);
    expect(addonUpdateAvailable("1.0.0", "1.0.0")).toBe(false);
    expect(addonUpdateAvailable("1.1.0", "1.0.0")).toBe(false);
    expect(addonUpdateAvailable("old", "new")).toBe(false);
  });

  it("shows an update action and requires approval for newly requested permissions", async () => {
    const confirmAction = vi.fn().mockResolvedValue(true);
    render(<AddonsPanel
      pinnedAddons={[]}
      setPinnedAddons={vi.fn()}
      selectedAddonId=""
      clearSelectedAddon={vi.fn()}
      setAddonUpdateAvailable={vi.fn()}
      confirmAction={confirmAction}
    />);

    expect(await screen.findByLabelText("Update available: 0.9.2 to 0.11.0")).toBeInTheDocument();
    expect(screen.getByText("0.9.2")).toBeInTheDocument();
    expect(screen.getByText("0.11.0")).toBeInTheDocument();
    expect(screen.getByText("Database Read & Write")).toBeInTheDocument();
    expect(screen.queryByText("Database Read")).not.toBeInTheDocument();
    expect(screen.queryByText("Database Write")).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Description" })).not.toBeInTheDocument();
    const updateButton = screen.getByRole("button", { name: "Update" });
    const actionGroup = updateButton.closest(".service-actions");
    expect(actionGroup).not.toBeNull();
    expect(within(actionGroup as HTMLElement).getByRole("button", { name: "Open" })).toBeInTheDocument();
    expect(within(actionGroup as HTMLElement).getByRole("button", { name: "Uninstall" })).toBeInTheDocument();
    fireEvent.click(updateButton);

    await waitFor(() => expect(confirmAction).toHaveBeenCalledOnce());
    expect(confirmAction.mock.calls[0][0]).toMatch(/additional access: scheduler server/i);
    expect(confirmAction.mock.calls[0][0]).toMatch(/settings, schedules, enabled state, and browser preferences will be preserved/i);
    await waitFor(() => expect(addonsApi.updateCommunity).toHaveBeenCalledWith(catalogAddon.id, catalogAddon.permissions));
    expect(await screen.findByText(/Existing configuration was preserved/)).toBeInTheDocument();
  });

  it("does not offer an update when installed and catalog versions match", async () => {
    vi.mocked(addonsApi.installed).mockResolvedValue({ addons: [{ ...installedAddon, version: catalogAddon.version }] });
    render(<AddonsPanel
      pinnedAddons={[]}
      setPinnedAddons={vi.fn()}
      selectedAddonId=""
      clearSelectedAddon={vi.fn()}
      setAddonUpdateAvailable={vi.fn()}
      confirmAction={vi.fn().mockResolvedValue(true)}
    />);

    await screen.findByText(catalogAddon.name);
    expect(screen.queryByLabelText(/Update available:/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Update" })).not.toBeInTheDocument();
  });

  it("does not display addons flagged as removed", async () => {
    const removedAddon = { ...catalogAddon, lifecycle: "removed" as const };
    vi.mocked(addonsApi.community).mockResolvedValue({ schemaVersion: 1, sourceUrl: "https://example.test/index.json", updatedAt: "", addons: [removedAddon] });
    vi.mocked(addonsApi.installed).mockResolvedValue({ addons: [] });
    render(<AddonsPanel
      pinnedAddons={[]}
      setPinnedAddons={vi.fn()}
      selectedAddonId=""
      clearSelectedAddon={vi.fn()}
      setAddonUpdateAvailable={vi.fn()}
      confirmAction={vi.fn().mockResolvedValue(true)}
    />);

    await waitFor(() => expect(addonsApi.community).toHaveBeenCalledOnce());
    expect(screen.queryByText(removedAddon.name)).not.toBeInTheDocument();
    expect(screen.queryByText(/Removed:/)).not.toBeInTheDocument();
  });

  it("reports whether any installed addon has a catalog update", () => {
    expect(hasAddonUpdates([catalogAddon], [installedAddon])).toBe(true);
    expect(hasAddonUpdates([{ ...catalogAddon, lifecycle: "removed" }], [installedAddon])).toBe(false);
    expect(hasAddonUpdates([catalogAddon], [{ ...installedAddon, version: catalogAddon.version }])).toBe(false);
    expect(hasAddonUpdates([catalogAddon], [])).toBe(false);
  });
});
