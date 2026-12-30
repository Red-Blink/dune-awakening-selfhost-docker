import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { SettingsPanel } from "./SettingsPanel";

vi.mock("../experimental/ExperimentalFeaturesPanel", () => ({ ExperimentalCards: () => <p>Experimental Cards</p> }));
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

test("shows the saved automatic Battlegroup startup choice", async () => {
  render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} />);
  // General is the first tab.
  await screen.findByRole("heading", { name: "Startup and Visibility" });
  expect(screen.getByText("Start Battlegroup Automatically")).toBeVisible();
  expect(screen.getByRole("switch", { name: "Start Battlegroup Automatically" })).toBeChecked();
  expect(screen.getByText(/Starts the Battlegroup after the Linux host boots/i)).toBeVisible();
});

test("persists the choice immediately and leaves the Console available", async () => {
  mockedPost.mockResolvedValue({ ok: true, ...settings(false).serverStartup });
  render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} />);
  // The heading appears before the saved settings arrive.
  const startup = await screen.findByRole("switch", { name: "Start Battlegroup Automatically" });
  await waitFor(() => expect(startup).toBeEnabled());
  expect(startup).toBeChecked();
  fireEvent.click(startup);

  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/server-startup", { autoStartBattlegroup: false }));
  expect(await screen.findByText(/Server Startup Saved/)).toBeVisible();
  expect(screen.getByText(/Console will start after the Linux host boots/i)).toBeVisible();
  expect(screen.getByRole("switch", { name: "Start Battlegroup Automatically" })).not.toBeChecked();
});

test("keeps the previous choice when saving fails", async () => {
  mockedPost.mockRejectedValue(new Error("Could not save the setting."));
  render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} />);
  // The heading appears before the saved settings arrive.
  const startup = await screen.findByRole("switch", { name: "Start Battlegroup Automatically" });
  await waitFor(() => expect(startup).toBeEnabled());
  expect(startup).toBeChecked();
  fireEvent.click(startup);

  expect(await screen.findByText(/Server Startup Save Failed/)).toBeVisible();
  expect(screen.getByText("Could not save the setting.")).toBeVisible();
  expect(screen.getByRole("switch", { name: "Start Battlegroup Automatically" })).toBeChecked();
});

test("settings are grouped into tabs, and the chosen tab is remembered", async () => {
  mockedApi.mockImplementation(async (path: string) => (path === "/api/settings/webhooks"
    ? { updateCheckMinutes: 60, webhooks: [], limits: { maxWebhooks: 5, updateCheckMinutes: { min: 30, max: 1440 } }, mapCategories: [] }
    : settings(true)) as never);
  const { unmount } = render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} />);
  expect(await screen.findByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("heading", { name: "Startup and Visibility" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Login Password" })).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Webhooks" }));
  expect(screen.getByRole("tab", { name: "Webhooks" })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByText("No Webhooks Yet")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Startup and Visibility" })).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Security" }));
  expect(screen.getByRole("heading", { name: "Login Password" })).toBeVisible();
  const revoke = screen.getByRole("switch", { name: "Revoke All API Keys" });
  expect(revoke).not.toBeChecked();
  fireEvent.click(revoke);
  expect(screen.getByText(/Connected apps stop working until you give them new keys/)).toBeVisible();
  fireEvent.click(revoke);
  expect(revoke).not.toBeChecked();
  expect(screen.getByRole("heading", { name: "Console Address" })).toBeVisible();

  unmount();
  render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} />);
  expect(await screen.findByRole("tab", { name: "Security" })).toHaveAttribute("aria-selected", "true");
});

test("the port is saved from the floating bar and can be discarded", async () => {
  mockedPost.mockResolvedValue({ ok: true, port: 8090, url: "http://localhost:8090" });
  render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} />);
  await screen.findByRole("heading", { name: "Startup and Visibility" });
  fireEvent.click(screen.getByRole("tab", { name: "Security" }));
  const port = screen.getByRole("textbox", { name: /Console Port/ });
  expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull();
  fireEvent.change(port, { target: { value: "99999" } });
  expect(screen.getByRole("button", { name: "Save Changes" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(port).toHaveValue("8088");
  fireEvent.change(port, { target: { value: "8090" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/web-port", { port: 8090 }));
  expect(await screen.findByText(/Web Console Port Saved/)).toBeVisible();
});

test("the password needs every rule, the current password and a second click", async () => {
  mockedPost.mockResolvedValue({ ok: true });
  render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} />);
  await screen.findByRole("heading", { name: "Startup and Visibility" });
  fireEvent.click(screen.getByRole("tab", { name: "Security" }));
  const next = "Aa1!".repeat(4), type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  type("New Password", next);
  type("Repeat New Password", next);
  expect(screen.getByRole("button", { name: "Change Password" })).toBeDisabled();
  type("Current Password", "old");
  fireEvent.click(screen.getByRole("button", { name: "Change Password" }));
  expect(mockedPost).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign Out Everywhere?" }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/admin-password", { currentPassword: "old", newPassword: next, revokeAllKeys: false }));
});

test("a waiting IP review is marked on the Security tab", async () => {
  mockedApi.mockResolvedValue({ ...settings(true), consoleAccess: { pending: true, configuredCount: 2, activeCount: 0, canConfirm: true, fingerprint: "f", recovery: "Use SSH." } });
  render(<SettingsPanel onPasswordChanged={vi.fn()} confirmAction={vi.fn()} />);
  fireEvent.click(await screen.findByRole("tab", { name: /^Security\s?1$/ }));
  expect(screen.getByText("IP Restrictions Await Your Review")).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "Experimental" }));
  expect(screen.getByText("Experimental Cards")).toBeVisible();
});
