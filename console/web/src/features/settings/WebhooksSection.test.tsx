import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { WebhooksSection } from "./WebhooksSection";

vi.mock("../../api/client", () => ({ api: vi.fn(), post: vi.fn(), friendlyApiError: (error: unknown) => (error instanceof Error ? error.message : String(error)) }));

import { api, post } from "../../api/client";

const mockedApi = vi.mocked(api);
const mockedPost = vi.mocked(post);
// Built at runtime: an 18-digit literal next to "discord" trips the CI secret
// scan (gitleaks discord-client-id), although it is only a test value.
const ROLE_ID = "9".repeat(18);

const CATEGORIES = [
  { id: "landsraad", label: "Landsraad" }, { id: "dungeon", label: "Dungeon" }, { id: "story", label: "Story" },
  { id: "deepDesert", label: "Deep Desert" }, { id: "socialHub", label: "Social Hub" }, { id: "overland", label: "Overland" },
  { id: "event", label: "Event" }, { id: "other", label: "Other" }
];

function settings(webhooks: unknown[] = []) {
  return { updateCheckMinutes: 60, webhooks, limits: { maxWebhooks: 5, updateCheckMinutes: { min: 30, max: 1440 } }, mapCategories: CATEGORIES };
}

const saved = {
  id: "hook-1", name: "Ops", type: "discord", enabled: true, events: ["serverRestart", "gameUpdate", "consoleUpdate"],
  restartScopes: ["battlegroup"], restartTriggers: ["manual", "automatic"], restartFailuresOnly: false,
  mapCategories: CATEGORIES.map((category) => category.id), mapTriggers: ["manual", "automatic"],
  dailyReportTime: "09:00", dailyReportTimezone: "",
  discordMentionRoleId: "", discordMentionOn: "never",
  hasUrl: true, urlHint: "discord.com/…abcd", hasSigningSecret: false, lastDelivery: null
};
const generic = { ...saved, type: "generic", urlHint: "hooks.example.com/…hook" };

function lastSavedHooks() {
  const call = mockedPost.mock.calls.filter(([path]) => path === "/api/settings/webhooks").at(-1);
  return (call?.[1] as { webhooks: Record<string, unknown>[] }).webhooks;
}

beforeEach(() => {
  vi.resetAllMocks();
});

/** Opens a saved webhook; its controls live in the opened row. */
async function openHook(name = "Ops") {
  fireEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("dialog", { name });
}
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
const type = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));

test("adds a webhook and saves it with its URL and sensible defaults", async () => {
  mockedApi.mockResolvedValue(settings());
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  expect(await screen.findByText("No Webhooks Yet")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Add Webhook" }));
  const dialog = await screen.findByRole("dialog", { name: "Add Webhook" });
  expect(within(dialog).getByRole("button", { name: "Add Webhook" })).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText(/Webhook URL/), { target: { value: "https://discord.com/api/webhooks/1/abcd" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add Webhook" }));
  expect(mockedPost).not.toHaveBeenCalled();
  save();
  await waitFor(() => expect(mockedPost).toHaveBeenCalled());
  expect(lastSavedHooks()).toEqual([{
    id: undefined, name: "Discord", type: "discord", enabled: true,
    events: ["serverRestart", "gameUpdate", "consoleUpdate"],
    restartScopes: ["battlegroup"], restartTriggers: ["manual", "automatic"], restartFailuresOnly: false,
    mapCategories: CATEGORIES.map((category) => category.id), mapTriggers: ["manual", "automatic"],
    dailyReportTime: "09:00", dailyReportTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    discordMentionRoleId: "", discordMentionOn: "never",
    url: "https://discord.com/api/webhooks/1/abcd"
  }]);
  expect(await screen.findByText("Webhook settings saved.")).toBeVisible();
  expect(screen.getByText("discord.com/…abcd")).toBeVisible();
  await openHook();
  expect(screen.getByLabelText("Webhook URL")).toHaveValue("");
  expect(screen.getByLabelText("Webhook URL")).toHaveAttribute("placeholder", "Saved. Leave empty to keep it.");
  expect(screen.getByRole("switch", { name: "Map Started" })).not.toBeChecked();
});

test("an opened webhook keeps its URL and can send a test", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  mockedPost.mockResolvedValue({ ok: true, status: 204, error: "" });
  render(<WebhooksSection />);
  await openHook();
  fireEvent.click(screen.getByRole("button", { name: /Send Test/ }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/webhooks/test", { id: "hook-1" }));
  expect(await screen.findByText("Test message sent.")).toBeVisible();

  fireEvent.click(screen.getByRole("switch", { name: "Game Update Available" }));
  expect(screen.getByRole("button", { name: /Send Test/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: "1 Unsaved Change" })).toBeVisible();
  mockedPost.mockResolvedValue(settings([{ ...saved, events: ["serverRestart", "consoleUpdate"] }]));
  save();
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({ id: "hook-1", events: ["serverRestart", "consoleUpdate"] }));
  expect(lastSavedHooks()[0]).not.toHaveProperty("url");
});

test("webhooks are rows that open one at a time", async () => {
  mockedApi.mockResolvedValue(settings([saved, { ...saved, id: "hook-2", name: "Second" }]));
  render(<WebhooksSection />);
  const list = await screen.findByRole("list", { name: "Webhooks" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  expect(screen.queryByLabelText("Webhook URL")).toBeNull();
  const dialog = await openHook("Second");
  expect(within(dialog).getByLabelText("Webhook URL")).toBeVisible();
  expect(within(dialog).getByLabelText("Name")).toHaveValue("Second");
});

test("the row switch and a removal are saved with the rest, and each change can be undone alone", async () => {
  mockedApi.mockResolvedValue(settings([saved, { ...saved, id: "hook-2", name: "Second" }]));
  mockedPost.mockResolvedValue(settings([]));
  render(<WebhooksSection />);
  fireEvent.click(await screen.findByRole("switch", { name: "Ops" }));
  await openHook("Second");
  fireEvent.click(screen.getByRole("button", { name: "Remove Webhook" }));
  fireEvent.click(await screen.findByRole("button", { name: "2 Unsaved Changes" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Webhook: Ops" }));
  expect(screen.getByRole("switch", { name: "Ops" })).toBeChecked();
  save();
  await waitFor(() => expect(lastSavedHooks()).toHaveLength(1));
  expect(lastSavedHooks()[0]).toMatchObject({ id: "hook-1", enabled: true });
});

test("the update check interval keeps an unusual value and allows a custom one", async () => {
  mockedApi.mockResolvedValue({ ...settings(), updateCheckMinutes: 45 });
  mockedPost.mockResolvedValue({ ...settings(), updateCheckMinutes: 90 });
  render(<WebhooksSection />);
  const select = await screen.findByRole("combobox", { name: "Update Check Interval" });
  expect(select).toHaveDisplayValue("Every 45 Minutes");
  fireEvent.change(select, { target: { value: "custom" } });
  fireEvent.change(screen.getByLabelText("Minutes"), { target: { value: "90" } });
  save();
  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/webhooks", { updateCheckMinutes: 90, webhooks: [] }));
});

test("restart and map filters are saved per webhook", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await openHook();
  const restarts = screen.getByRole("group", { name: "Restart Filters" });
  fireEvent.click(within(within(restarts).getByRole("group", { name: "Scope" })).getByRole("button", { name: "Maps" }));
  fireEvent.click(within(within(restarts).getByRole("group", { name: "Trigger" })).getByRole("button", { name: "Manual" }));
  fireEvent.click(within(restarts).getByRole("switch", { name: "Only Failed Restarts" }));

  expect(screen.queryByRole("group", { name: "Map Types" })).toBeNull();
  fireEvent.click(screen.getByRole("switch", { name: "Map Stopped" }));
  const types = screen.getByRole("group", { name: "Map Types" });
  for (const keep of ["Landsraad", "Dungeon"]) expect(within(types).getByRole("button", { name: keep })).toHaveAttribute("aria-pressed", "true");
  for (const drop of ["Story", "Deep Desert", "Social Hub", "Overland", "Event", "Other"]) fireEvent.click(within(types).getByRole("button", { name: drop }));

  save();
  await waitFor(() => expect(mockedPost).toHaveBeenCalled());
  expect(lastSavedHooks()[0]).toMatchObject({
    events: ["serverRestart", "mapStopped", "gameUpdate", "consoleUpdate"],
    restartScopes: ["battlegroup", "map"],
    restartTriggers: ["automatic"],
    restartFailuresOnly: true,
    mapCategories: ["landsraad", "dungeon"]
  });
});

test("a warning shows when a filter would let nothing through", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await openHook();
  const restarts = screen.getByRole("group", { name: "Restart Filters" });
  fireEvent.click(within(within(restarts).getByRole("group", { name: "Scope" })).getByRole("button", { name: "Battlegroup" }));
  expect(within(restarts).getByText(/no restart is sent/)).toBeVisible();
});

test("Discord webhooks can mention a role; the mode needs a role ID first", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await openHook();
  const mode = screen.getByRole("combobox", { name: "Mention the Role" });
  expect(mode).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Mention Role"), { target: { value: `<@&${ROLE_ID}>` } });
  expect(screen.getByLabelText("Mention Role")).toHaveValue(ROLE_ID);
  fireEvent.change(mode, { target: { value: "failures" } });
  save();
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({ discordMentionRoleId: ROLE_ID, discordMentionOn: "failures" }));
});

test("edits made while a test message is sending are kept", async () => {
  mockedApi.mockResolvedValue(settings([saved, { ...saved, id: "hook-2", name: "Second" }]));
  let finishTest: (value: unknown) => void = () => {};
  mockedPost.mockReturnValue(new Promise((done) => { finishTest = done; }));
  render(<WebhooksSection />);
  await openHook();
  fireEvent.click(screen.getByRole("button", { name: /Send Test/ }));
  fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: "https://discord.com/api/webhooks/2/typed" } });
  mockedApi.mockResolvedValue(settings([
    { ...saved, lastDelivery: { at: "2026-11-28T10:00:00Z", event: "test", ok: true, status: 204, error: "" } },
    { ...saved, id: "hook-2", name: "Second" }
  ]));
  finishTest({ ok: true, status: 204, error: "" });
  expect(await screen.findAllByText(/^Delivered /)).not.toHaveLength(0);
  expect(screen.getByLabelText("Webhook URL")).toHaveValue("https://discord.com/api/webhooks/2/typed");
  expect(screen.getByRole("button", { name: "Save Webhooks" })).toBeEnabled();
});

test("the Save button does not read Saving... while a test message is sending", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  let finishTest: (value: unknown) => void = () => {};
  mockedPost.mockReturnValue(new Promise((done) => { finishTest = done; }));
  render(<WebhooksSection />);
  await openHook();
  fireEvent.click(screen.getByRole("button", { name: /Send Test/ }));
  expect(screen.queryByRole("button", { name: "Saving..." })).toBeNull();
  finishTest({ ok: true, status: 204, error: "" });
  expect(await screen.findByText("Test message sent.")).toBeVisible();
});

test("generic webhooks can set, keep and remove a signing secret", async () => {
  // Low-entropy on purpose: a key-like literal in source trips the CI secret scan.
  const typedSecret = "x".repeat(24);
  mockedApi.mockResolvedValue(settings([generic]));
  mockedPost.mockResolvedValue(settings([{ ...generic, hasSigningSecret: true }]));
  render(<WebhooksSection />);
  await openHook();
  fireEvent.change(screen.getByLabelText("Signing Secret"), { target: { value: typedSecret } });
  save();
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({ id: "hook-1", signingSecret: typedSecret }));
  expect(await screen.findByLabelText("Signing Secret")).toHaveAttribute("placeholder", "Saved. Leave empty to keep it.");

  mockedPost.mockResolvedValue(settings([generic]));
  fireEvent.click(screen.getByRole("switch", { name: "Remove Signing Secret" }));
  save();
  await waitFor(() => expect(lastSavedHooks()[0]).toMatchObject({ id: "hook-1", signingSecret: "" }));
});

test("a signing secret is sent exactly as typed, never trimmed", async () => {
  mockedApi.mockResolvedValue(settings([generic]));
  mockedPost.mockRejectedValue(new Error("Signing secret must not start or end with spaces."));
  render(<WebhooksSection />);
  const padded = ` ${"x".repeat(20)} `;
  await openHook();
  fireEvent.change(screen.getByLabelText("Signing Secret"), { target: { value: padded } });
  save();
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({ signingSecret: padded }));
  expect(await screen.findByText(/must not start or end with spaces/)).toBeVisible();
});

test("a secret typed before switching the type to Discord is not sent", async () => {
  mockedApi.mockResolvedValue(settings([generic]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await openHook();
  fireEvent.change(screen.getByLabelText("Signing Secret"), { target: { value: "short" } });
  type("Discord");
  expect(screen.queryByLabelText("Signing Secret")).toBeNull();
  save();
  await waitFor(() => expect(mockedPost).toHaveBeenCalled());
  expect(lastSavedHooks()[0].type).toBe("discord");
  expect(lastSavedHooks()[0]).not.toHaveProperty("signingSecret");
});

test("Discord webhooks show no signing secret field, generic ones no role mention", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await openHook();
  expect(screen.queryByLabelText("Signing Secret")).toBeNull();
  type("Generic JSON");
  expect(screen.queryByLabelText("Mention Role")).toBeNull();
  expect(screen.getByLabelText("Signing Secret")).toBeVisible();
});

test("Discard Changes restores the saved webhooks without a request", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await openHook();
  fireEvent.click(screen.getByRole("switch", { name: "Game Update Available" }));
  expect(screen.getByRole("switch", { name: "Game Update Available" })).not.toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(screen.getByRole("switch", { name: "Game Update Available" })).toBeChecked();
  expect(screen.queryByRole("button", { name: "Save Webhooks" })).toBeNull();
  expect(mockedPost).not.toHaveBeenCalled();
});

test("turning a report off keeps invalid hidden fields out of the save", async () => {
  mockedApi.mockResolvedValue(settings([{ ...saved, events: ["serverRestart", "dailyReport"], dailyReportTime: "11:30", dailyReportTimezone: "UTC" }]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await openHook();
  fireEvent.change(screen.getByLabelText("Time"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Timezone"), { target: { value: "Unfinished" } });
  fireEvent.click(screen.getByRole("switch", { name: "Daily Report" }));
  save();
  await waitFor(() => expect(lastSavedHooks()[0]).toMatchObject({ events: ["serverRestart"], dailyReportTime: "11:30", dailyReportTimezone: "UTC" }));
});

test("the daily report has its own time and starts in the user's timezone", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await openHook();
  expect(screen.queryByLabelText("Time")).toBeNull();
  fireEvent.click(screen.getByRole("switch", { name: "Daily Report" }));
  expect(screen.getByLabelText("Timezone")).toHaveValue(Intl.DateTimeFormat().resolvedOptions().timeZone);
  fireEvent.change(screen.getByLabelText("Time"), { target: { value: "21:30" } });
  fireEvent.change(screen.getByLabelText("Timezone"), { target: { value: "Europe/Berlin" } });
  save();
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({
    events: ["serverRestart", "gameUpdate", "consoleUpdate", "dailyReport"], dailyReportTime: "21:30", dailyReportTimezone: "Europe/Berlin"
  }));
});
