import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addonTestingApi, addonsApi, type AddonLifecycle, type AddonTestBuild, type AddonTestingState, type CommunityAddonSummary, type InstalledAddon } from "../../api/addons";
import { clearToasts, ToastStack } from "../../spatial/toasts";
import { AddonsPanel } from "./AddonsPanel";
import { addonUpdateAvailable, hasAddonUpdates } from "./addonVersions";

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
  act(() => clearToasts());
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

const addonCard = async (name = catalogAddon.name) => (await screen.findByRole("listitem", { name })) as HTMLElement;
const openDetails = async (name = catalogAddon.name) => {
  fireEvent.click(within(await addonCard(name)).getByRole("button", { name: `Details for ${name}` }));
  return screen.findByRole("dialog", { name });
};
const showTab = (dialog: HTMLElement, name: RegExp) => fireEvent.click(within(dialog).getByRole("tab", { name }));

it("shows addon testing only when authorized by the Console", async () => {
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId="" clearSelectedAddon={vi.fn()}
    setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn()} />);
  await addonCard();
  expect(addonTestingApi.status).toHaveBeenCalled();
  expect(screen.queryByRole("switch", { name: "Addon Testing" })).not.toBeInTheDocument();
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
  const panel = await screen.findByRole("region", { name: "Addon Testing" });
  expect(panel).toHaveTextContent("Only use files you trust.");
  expect(within(panel).queryByLabelText("Addon ZIP")).toBeNull();
  fireEvent.click(within(panel).getByRole("switch", { name: "Addon Testing" }));
  await within(panel).findByText("Drop a ZIP or Click to Upload");
  expect(addonTestingApi.setEnabled).toHaveBeenCalledWith(true);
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
  fireEvent.click(within(panel).getByRole("button", { name: "Build Actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /Restore Previous Build/ }));
  // The menu item names the previous build too, so its name alone does not prove the restore finished.
  await waitFor(() => expect(within(panel).queryByTitle("Local QA Build")).not.toBeInTheDocument());
  expect(within(panel).getByText("Previous QA Build", { exact: false })).toBeVisible();
  expect(addonTestingApi.rollback).toHaveBeenCalledWith(build.buildId);
  expect(screen.getByRole("list", { name: "Community Addons" })).toHaveTextContent(catalogAddon.name);
});

it("checks GitHub only on explicit refresh and keeps the list visible during backoff", async () => {
  const index = { schemaVersion: 1, sourceUrl: "", updatedAt: "", addons: [catalogAddon], checkedAt: "2026-11-29T12:00:00Z" };
  vi.mocked(addonsApi.community).mockResolvedValue(index);
  render(<><ToastStack /><AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn()} /></>);
  await addonCard();
  expect(addonsApi.community).toHaveBeenCalledWith(false);
  const refresh = screen.getByRole("button", { name: "Check for Updates" });
  fireEvent.click(refresh);
  await screen.findByText("Catalog Is Up to Date");
  expect(addonsApi.community).toHaveBeenLastCalledWith(true);
  vi.mocked(addonsApi.community).mockResolvedValue({ ...index, stale: true, retryAt: "2026-11-29T12:03:00Z" });
  // The button shows its check for a moment before it can be used again.
  await waitFor(() => expect(refresh).toHaveTextContent("Check for Updates"), { timeout: 3000 });
  fireEvent.click(refresh);
  await screen.findByText(/Showing the catalog last checked at .*Try again after/);
  expect(await addonCard()).toBeVisible();
});

it("shows picture, author, version, state and switch on the card and the menu pin in its details", async () => {
  const setPinnedAddons = vi.fn();
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={setPinnedAddons} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} />);
  const card = await addonCard();
  expect(within(card).getByText(`${catalogAddon.author}, 0.9.2`)).toBeVisible();
  expect(within(card).getByText("On")).toHaveClass("sp-badge", "ok");
  expect(within(card).getByRole("switch", { name: catalogAddon.name })).toBeChecked();
  const details = await openDetails();
  showTab(details, /About/);
  expect(within(details).getByRole("link", { name: "GitHub" })).toHaveAttribute("href", catalogAddon.sourceUrl);
  const pin = within(details).getByRole("switch", { name: "Pin to Menu" });
  setPinnedAddons.mockClear();
  fireEvent.click(pin);
  expect(setPinnedAddons).toHaveBeenCalledOnce();
  expect(setPinnedAddons.mock.calls[0][0]([])).toEqual([{ id: installedAddon.id, name: installedAddon.name, entryPath: installedAddon.entryPath, enabled: true }]);
});

it("filters by installation state, update and text", async () => {
  vi.mocked(addonsApi.community).mockResolvedValue({ schemaVersion: 1, sourceUrl: "", updatedAt: "", addons: [catalogAddon, { ...catalogAddon, id: "other", name: "Storm Clock" }] });
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn()} />);
  await addonCard("Storm Clock");
  fireEvent.click(screen.getByRole("tab", { name: "Updates1" }));
  expect(screen.getAllByRole("listitem", { name: /^(EDA Exchange Bot|Storm Clock)$/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole("tab", { name: "All2" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Addons" }), { target: { value: "storm" } });
  expect(screen.queryByRole("listitem", { name: catalogAddon.name })).toBeNull();
  expect(screen.getByRole("listitem", { name: "Storm Clock" })).toBeVisible();
});

it.each<{ lifecycle: AddonLifecycle; status: string; installable: boolean }>([
  { lifecycle: "active", status: "Available", installable: true },
  { lifecycle: "deprecated", status: "Deprecated", installable: true },
  { lifecycle: "unsupported", status: "Unsupported", installable: false },
  { lifecycle: "blocked", status: "Blocked", installable: false }
])("shows $status for an uninstalled $lifecycle addon", async ({ lifecycle, status, installable }) => {
  vi.mocked(addonsApi.community).mockResolvedValue({ schemaVersion: 1, sourceUrl: "https://example.test/index.json", updatedAt: "", addons: [{ ...catalogAddon, lifecycle }] });
  vi.mocked(addonsApi.installed).mockResolvedValue({ addons: [] });
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} />);
  const row = await addonCard();
  expect(within(row).getByText(status)).toBeVisible();
  if (installable) {
    expect(within(row).getByRole("button", { name: "Install" })).toBeEnabled();
  } else {
    expect(within(row).queryByRole("button", { name: "Install" })).toBeNull();
    expect(within(row).getByText("Cannot be installed")).toBeVisible();
    expect(within(row).queryByText("Available")).not.toBeInTheDocument();
  }
});

it("names the requested access before installing, sends exactly that, and leaves the addon off", async () => {
  vi.mocked(addonsApi.installed).mockResolvedValue({ addons: [] });
  vi.mocked(addonsApi.installCommunity).mockResolvedValue({ ok: true, addon: { ...installedAddon, version: "0.11.0", enabled: false } } as never);
  vi.mocked(addonsApi.enable).mockResolvedValue({ ok: true, addon: installedAddon } as never);
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn()} />);
  fireEvent.click(within(await addonCard()).getByRole("button", { name: "Install" }));
  const dialog = await screen.findByRole("dialog", { name: `Install ${catalogAddon.name}` });
  expect(within(dialog).getAllByRole("listitem").map((row) => row.querySelector("strong")?.textContent)).toEqual(["Database Read", "Database Write", "Scheduler Server"]);
  expect(addonsApi.installCommunity).not.toHaveBeenCalled();
  vi.mocked(addonsApi.installCommunity).mockRejectedValueOnce(new Error("Checksum mismatch."));
  fireEvent.click(within(dialog).getByRole("button", { name: "Approve and Install" }));
  expect(await within(dialog).findByText("Checksum mismatch.")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Approve and Install" }));
  expect(await within(dialog).findByText("It is still turned off.")).toBeVisible();
  expect(addonsApi.installCommunity).toHaveBeenLastCalledWith(catalogAddon.id, catalogAddon.permissions);
  expect(addonsApi.enable).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Turn On" }));
  await waitFor(() => expect(addonsApi.enable).toHaveBeenCalledWith(catalogAddon.id));
});

it("keeps full addon descriptions available from the details", async () => {
  const description = "A detailed addon description that is longer than the compact preview and remains available on demand.";
  vi.mocked(addonsApi.community).mockResolvedValue({ schemaVersion: 1, sourceUrl: "https://example.test/index.json", updatedAt: "", addons: [{ ...catalogAddon, description }] });
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} />);
  const text = within(await openDetails()).getByText(description);
  expect(text.closest(".sp-addon-grid")).toBeNull();
  expect(text).toBeVisible();
});

it("explains companion and database removal before uninstalling Airdrop", async () => {
  const notice = "This stops the companion and deletes its reward queues and database triggers.";
  vi.mocked(addonsApi.installed).mockResolvedValue({ addons: [{ ...installedAddon, uninstallNotice: notice }] });
  const confirmAction = vi.fn().mockResolvedValue(false);
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={confirmAction} />);
  fireEvent.click(within(await openDetails()).getByRole("button", { name: "Uninstall" }));
  expect(confirmAction).toHaveBeenCalledWith(expect.stringContaining(notice), { danger: true, confirmLabel: "Uninstall" });
  expect(addonsApi.remove).not.toHaveBeenCalled();
});

it("reports failed cleanup and keeps the addon visible and disabled for retry", async () => {
  vi.mocked(addonsApi.remove).mockRejectedValue(new Error("Companion cleanup failed. Retry Uninstall."));
  vi.mocked(addonsApi.installed).mockResolvedValueOnce({ addons: [installedAddon] })
    .mockResolvedValue({ addons: [{ ...installedAddon, enabled: false, status: "Disabled" }] });
  render(<><ToastStack /><AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} /></>);
  fireEvent.click(within(await openDetails()).getByRole("button", { name: "Uninstall" }));
  expect(await screen.findByText("Uninstall Failed")).toBeInTheDocument();
  expect(screen.getByText("Companion cleanup failed. Retry Uninstall.")).toBeInTheDocument();
  expect(within(await addonCard()).getByRole("switch", { hidden: true })).not.toBeChecked();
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
  it("lists each permission and marks what an update adds", async () => {
    render(<AddonsPanel
      pinnedAddons={[]}
      setPinnedAddons={vi.fn()}
      selectedAddonId=""
      clearSelectedAddon={vi.fn()}
      setAddonUpdateAvailable={vi.fn()}
      confirmAction={vi.fn().mockResolvedValue(true)}
    />);

    const details = await openDetails();
    showTab(details, /Access/);
    expect(within(details).getByText("Database Write").closest("li")).toContainElement(within(details).getAllByLabelText("Approved")[1]);
    expect(within(details).getByText("Scheduler Server").closest("li")).toHaveTextContent("New in 0.11.0");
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
    render(<><ToastStack /><AddonsPanel
      pinnedAddons={[]}
      setPinnedAddons={vi.fn()}
      selectedAddonId=""
      clearSelectedAddon={vi.fn()}
      setAddonUpdateAvailable={vi.fn()}
      confirmAction={confirmAction}
    /></>);

    fireEvent.click(within(await addonCard()).getByRole("button", { name: "Update to 0.11.0" }));
    const dialog = await screen.findByRole("dialog", { name: `Update ${catalogAddon.name}` });
    expect(addonsApi.updateCommunity).not.toHaveBeenCalled();
    expect(within(dialog).getByText("Scheduler Server").closest("li")).toHaveTextContent("New in 0.11.0");
    expect(dialog).toHaveTextContent("Existing addon settings, schedules, enabled state, and browser preferences will be preserved.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve and Update" }));
    await waitFor(() => expect(addonsApi.updateCommunity).toHaveBeenCalledWith(catalogAddon.id, catalogAddon.permissions));
    expect(await screen.findByText(/Existing configuration was preserved/)).toBeInTheDocument();
  });

  it("updates directly when no new access is requested", async () => {
    vi.mocked(addonsApi.installed).mockResolvedValue({ addons: [{ ...installedAddon, approvedPermissions: catalogAddon.permissions }] });
    render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId="" clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn()} />);
    fireEvent.click(within(await addonCard()).getByRole("button", { name: "Update to 0.11.0" }));
    await waitFor(() => expect(addonsApi.updateCommunity).toHaveBeenCalledWith(catalogAddon.id, catalogAddon.permissions));
    expect(screen.queryByRole("dialog")).toBeNull();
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

    await addonCard();
    expect(screen.queryByRole("button", { name: /^Update/ })).not.toBeInTheDocument();
    expect(within(await addonCard()).getByText("Up to date")).toBeVisible();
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

it("runs an addon in its details and keeps the sandboxed frame while sections and the list change", async () => {
  render(<AddonsPanel pinnedAddons={[]} setPinnedAddons={vi.fn()} selectedAddonId=""
    clearSelectedAddon={vi.fn()} setAddonUpdateAvailable={vi.fn()} confirmAction={vi.fn()} />);
  await addonCard();
  expect(screen.queryByTitle(installedAddon.name)).toBeNull();
  const details = await openDetails();
  const frame = await within(details).findByTitle(installedAddon.name);
  expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  showTab(details, /Access/);
  showTab(details, /Preview/);
  fireEvent.click(screen.getByRole("button", { name: "Check for Updates", hidden: true }));
  await waitFor(() => expect(addonsApi.community).toHaveBeenLastCalledWith(true));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByTitle(installedAddon.name)).toBe(frame);
  vi.mocked(addonsApi.bridge).mockResolvedValue({ ok: true, result: {} });
  window.dispatchEvent(new MessageEvent("message", { data: { type: "dune-addon-request", addonId: installedAddon.id, requestId: "1", action: "leadership.players.list", payload: {} }, origin: "null", source: (frame as HTMLIFrameElement).contentWindow }));
  await waitFor(() => expect(addonsApi.bridge).toHaveBeenCalledWith(installedAddon.id, "leadership.players.list", {}));
  fireEvent.click(within(details).getByRole("button", { name: "Close Details" }));
  expect(screen.queryByTitle(installedAddon.name)).toBeNull();
});
