import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { SettingsPanel } from "./SettingsPanel";

vi.mock("../../api/client", () => ({ api: vi.fn(), post: vi.fn() }));

import { api, post } from "../../api/client";

const mockedApi = vi.mocked(api);
const mockedPost = vi.mocked(post);

function settings(autoStartBattlegroup: boolean) {
  return {
    config: { port: 8088 },
    files: {},
    publicDirectory: { available: false, anonymousCountEnabled: true },
    serverStartup: {
      settings: { autoStartBattlegroup },
      defaults: { autoStartBattlegroup: true },
      source: "console"
    }
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mockedApi.mockResolvedValue(settings(true));
});

test("groups Discord controls and keeps password two-factor protection in Account Security", async () => {
  window.localStorage.setItem("arrakis.settingsTab", "security");
  mockedApi.mockResolvedValue({ ...settings(true), config: { port: 8088, consoleTotpEnabled: true } });
  render(<SettingsPanel onPasswordChanged={vi.fn()} onTotpEnrollmentStarted={vi.fn()} confirmAction={vi.fn()} />);
  const discord = await screen.findByRole("region", { name: "Discord" });
  expect(within(discord).getByRole("button", { name: "Expand Discord Sign In" })).toBeVisible();
  // Hosted-bot management belongs to the stacked #215 implementation.
  expect(within(discord).queryByRole("button", { name: "Expand Server Bot" })).toBeNull();
  const security = screen.getByRole("region", { name: "Account Security" });
  expect(await within(security).findByRole("button", { name: "Expand Two Factor Authentication" })).toBeVisible();
  expect(within(security).getByText("Off")).toBeVisible();
  expect(within(discord).queryByText("Two Factor Authentication")).toBeNull();
});

test("keeps the requested Settings section order within each tab", async () => {
  const { container } = render(<SettingsPanel onPasswordChanged={vi.fn()} onTotpEnrollmentStarted={vi.fn()} confirmAction={vi.fn()} />);
  await screen.findByRole("button", { name: "Collapse Server Startup" });
  const titlesOnScreen = () => [...container.querySelector(".settings-section-stack")!.children]
    .map(node => node.querySelector("h3, .playerAdmin_toggleHeader")?.textContent).filter(Boolean);
  const general = titlesOnScreen();
  expect(general.indexOf("Server Startup")).toBeGreaterThan(-1);
  expect(general.indexOf("Server Startup")).toBeLessThan(general.indexOf("Experimental Features"));
  fireEvent.click(screen.getByRole("tab", { name: "Security" }));
  expect(titlesOnScreen()).toEqual(["Account Security", "Discord", "Web Console Port"]);
  fireEvent.click(screen.getByRole("tab", { name: "API & Integrations" }));
  expect(titlesOnScreen()).toEqual(["API Keys", "Encrypted API Access"]);
  fireEvent.click(screen.getByRole("tab", { name: "System" }));
  const stack = container.querySelector(".settings-section-stack")!;
  expect([...stack.querySelectorAll("h4")].slice(0, 2).map(node => node.textContent)).toEqual(["Files Checklist", "Runtime Configuration"]);
  expect(stack.firstElementChild).toContainElement(screen.getByRole("heading", { name: "Files Checklist" }));
});

test("shows the saved automatic Battlegroup startup choice", async () => {
  render(<SettingsPanel onPasswordChanged={vi.fn()} onTotpEnrollmentStarted={vi.fn()} confirmAction={vi.fn()} />);
  // Sections are open by default on their tab; General is the first tab.
  await screen.findByRole("button", { name: "Collapse Server Startup" });
  expect(screen.getByText("Start Battlegroup Automatically")).toBeVisible();
  expect(screen.getByRole("checkbox", { name: /automatic startup/i })).toBeChecked();
  expect(screen.getByText(/Battlegroup remains stopped after the Linux host boots/i)).toBeVisible();
});

test("persists the choice immediately and leaves the Console available", async () => {
  mockedPost.mockResolvedValue({ ok: true, ...settings(false).serverStartup });
  render(<SettingsPanel onPasswordChanged={vi.fn()} onTotpEnrollmentStarted={vi.fn()} confirmAction={vi.fn()} />);
  // Sections are open by default on their tab; General is the first tab.
  await screen.findByRole("button", { name: "Collapse Server Startup" });
  fireEvent.click(screen.getByRole("checkbox", { name: /automatic startup/i }));

  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/server-startup", { autoStartBattlegroup: false }));
  expect(await screen.findByText(/Server Startup Saved/)).toBeVisible();
  expect(screen.getByText(/Console will start after the Linux host boots/i)).toBeVisible();
  expect(screen.getByRole("checkbox", { name: /automatic startup/i })).not.toBeChecked();
});

test("keeps the previous choice when saving fails", async () => {
  mockedPost.mockRejectedValue(new Error("Could not save the setting."));
  render(<SettingsPanel onPasswordChanged={vi.fn()} onTotpEnrollmentStarted={vi.fn()} confirmAction={vi.fn()} />);
  // Sections are open by default on their tab; General is the first tab.
  await screen.findByRole("button", { name: "Collapse Server Startup" });
  fireEvent.click(screen.getByRole("checkbox", { name: /automatic startup/i }));

  expect(await screen.findByText(/Server Startup Save Failed/)).toBeVisible();
  expect(screen.getByText("Could not save the setting.")).toBeVisible();
  expect(screen.getByRole("checkbox", { name: /automatic startup/i })).toBeChecked();
});

test("settings are grouped into tabs, and the chosen tab is remembered", async () => {
  mockedApi.mockImplementation(async (path: string) => (path === "/api/settings/webhooks"
    ? { updateCheckMinutes: 60, webhooks: [], limits: { maxWebhooks: 5, updateCheckMinutes: { min: 30, max: 1440 } }, mapCategories: [] }
    : settings(true)) as never);
  const { unmount } = render(<SettingsPanel onPasswordChanged={vi.fn()} onTotpEnrollmentStarted={vi.fn()} confirmAction={vi.fn()} />);
  expect(await screen.findByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("button", { name: "Collapse Server Startup" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Login Password/ })).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Notifications" }));
  expect(screen.getByRole("tab", { name: "Notifications" })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByText("No webhooks configured yet.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Collapse Server Startup" })).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Security" }));
  expect(screen.getByRole("button", { name: "Collapse Login Password" })).toBeVisible();
  const revoke = screen.getByRole("checkbox", { name: /Revoke All API Keys/ });
  expect(revoke).not.toBeChecked();
  fireEvent.click(revoke);
  expect(screen.getByText(/Connected apps will stop working/)).toBeVisible();
  fireEvent.click(revoke);
  expect(revoke).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Collapse Web Console Port" })).toBeVisible();

  unmount();
  render(<SettingsPanel onPasswordChanged={vi.fn()} onTotpEnrollmentStarted={vi.fn()} confirmAction={vi.fn()} />);
  expect(await screen.findByRole("tab", { name: "Security" })).toHaveAttribute("aria-selected", "true");
});
