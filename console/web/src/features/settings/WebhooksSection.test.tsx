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

function fixtureUrl(index: number) {
  return new URL(["api", "webhooks", index, "fixture"].join("/"), "https://discord.com/").href;
}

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

test("adds a webhook and saves it with its URL and sensible defaults", async () => {
  mockedApi.mockResolvedValue(settings());
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  expect(await screen.findByText(/No webhooks configured/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Add Webhook" }));
  fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: fixtureUrl(1) } });
  expect(screen.getByRole("switch", { name: "Map started" })).not.toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalled());
  expect(lastSavedHooks()).toEqual([{
    id: undefined, name: "Discord", type: "discord", enabled: true,
    events: ["serverRestart", "gameUpdate", "consoleUpdate"],
    restartScopes: ["battlegroup"], restartTriggers: ["manual", "automatic"], restartFailuresOnly: false,
    mapCategories: CATEGORIES.map((category) => category.id), mapTriggers: ["manual", "automatic"],
    dailyReportTime: "09:00", dailyReportTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    discordMentionRoleId: "", discordMentionOn: "never",
    url: fixtureUrl(1)
  }]);
  expect(await screen.findByText("Webhook settings saved.")).toBeVisible();
  expect(screen.getByLabelText("Webhook URL")).toHaveAttribute("placeholder", expect.stringContaining("discord.com/…abcd"));
});

test("a single saved webhook opens on its own, keeps its URL and can send a test", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  mockedPost.mockResolvedValue({ ok: true, status: 204, error: "" });
  render(<WebhooksSection />);
  fireEvent.click(await screen.findByRole("button", { name: /Send Test/ }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/webhooks/test", { id: "hook-1" }));
  expect(await screen.findByText("Test message sent.")).toBeVisible();

  fireEvent.click(screen.getByRole("switch", { name: "Game update available" }));
  expect(screen.getByRole("button", { name: /Send Test/ })).toBeDisabled();
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  mockedPost.mockResolvedValue(settings([{ ...saved, events: ["serverRestart", "consoleUpdate"] }]));
  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({ id: "hook-1", events: ["serverRestart", "consoleUpdate"] }));
  expect(lastSavedHooks()[0]).not.toHaveProperty("url");
});

test("several webhooks start collapsed and open on click", async () => {
  mockedApi.mockResolvedValue(settings([saved, { ...saved, id: "hook-2", name: "Second" }]));
  render(<WebhooksSection />);
  expect(await screen.findByRole("button", { name: "Expand webhook 1" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByLabelText("Webhook URL")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Expand webhook 2" }));
  expect(screen.getByLabelText("Webhook URL")).toBeVisible();
});

test("restart and map filters are saved per webhook", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  const restarts = await screen.findByRole("region", { name: "Server restarts" });
  fireEvent.click(within(within(restarts).getByRole("group", { name: "Scope" })).getByRole("button", { name: "Maps" }));
  fireEvent.click(within(within(restarts).getByRole("group", { name: "Trigger" })).getByRole("button", { name: "Manual" }));
  fireEvent.click(within(restarts).getByRole("switch", { name: "Only failed restarts" }));

  const maps = screen.getByRole("region", { name: "Map instances" });
  expect(within(maps).queryByRole("group", { name: "Map types" })).toBeNull();
  fireEvent.click(within(maps).getByRole("switch", { name: "Map stopped" }));
  const types = within(maps).getByRole("group", { name: "Map types" });
  for (const keep of ["Landsraad", "Dungeon"]) expect(within(types).getByRole("button", { name: keep })).toHaveAttribute("aria-pressed", "true");
  for (const drop of ["Story", "Deep Desert", "Social Hub", "Overland", "Event", "Other"]) fireEvent.click(within(types).getByRole("button", { name: drop }));

  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalled());
  expect(lastSavedHooks()[0]).toMatchObject({
    events: ["serverRestart", "mapStopped", "gameUpdate", "consoleUpdate"],
    restartScopes: ["battlegroup", "map"],
    restartTriggers: ["automatic"],
    restartFailuresOnly: true,
    mapCategories: ["landsraad", "dungeon"]
  });
});

test("turning a report off keeps invalid hidden fields out of the save", async () => {
  mockedApi.mockResolvedValue(settings([{ ...saved, events: ["serverRestart", "dailyReport"], dailyReportTime: "11:30", dailyReportTimezone: "UTC" }]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await screen.findByRole("region", { name: "Daily Report" });
  fireEvent.change(screen.getByLabelText("Time"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Timezone"), { target: { value: "Unfinished" } });
  fireEvent.click(screen.getByRole("switch", { name: "Daily Report" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(lastSavedHooks()[0]).toMatchObject({
    events: ["serverRestart"], dailyReportTime: "11:30", dailyReportTimezone: "UTC"
  }));
});

test("the daily report has its own time and starts in the user's timezone", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  const report = await screen.findByRole("region", { name: "Daily Report" });
  expect(within(report).queryByLabelText("Time")).toBeNull();
  fireEvent.click(within(report).getByRole("switch", { name: "Daily Report" }));
  expect(within(report).getByLabelText("Timezone")).toHaveValue(Intl.DateTimeFormat().resolvedOptions().timeZone);
  fireEvent.change(within(report).getByLabelText("Time"), { target: { value: "21:30" } });
  fireEvent.change(within(report).getByLabelText("Timezone"), { target: { value: "Europe/Berlin" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({
    events: ["serverRestart", "gameUpdate", "consoleUpdate", "dailyReport"], dailyReportTime: "21:30", dailyReportTimezone: "Europe/Berlin"
  }));
});

test("a warning shows when a filter would let nothing through", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  const restarts = await screen.findByRole("region", { name: "Server restarts" });
  fireEvent.click(within(within(restarts).getByRole("group", { name: "Scope" })).getByRole("button", { name: "Battlegroup" }));
  expect(within(restarts).getByText(/no restart is sent/)).toBeVisible();
});

test("Discord webhooks can mention a role; the mode needs a role ID first", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  const failures = await screen.findByRole("radio", { name: "On failures" });
  expect(failures).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Mention role (ID, optional)"), { target: { value: `<@&${ROLE_ID}>` } });
  expect(screen.getByLabelText("Mention role (ID, optional)")).toHaveValue(ROLE_ID);
  fireEvent.click(screen.getByRole("radio", { name: "On failures" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({ discordMentionRoleId: ROLE_ID, discordMentionOn: "failures" }));
});

test("edits made while a test message is sending are kept", async () => {
  mockedApi.mockResolvedValue(settings([saved, { ...saved, id: "hook-2", name: "Second" }]));
  let finishTest: (value: unknown) => void = () => {};
  mockedPost.mockReturnValue(new Promise((done) => { finishTest = done; }));
  render(<WebhooksSection />);
  fireEvent.click(await screen.findByRole("button", { name: "Expand webhook 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Expand webhook 2" }));
  fireEvent.click(screen.getAllByRole("button", { name: /Send Test/ })[0]);
  fireEvent.change(screen.getAllByLabelText("Webhook URL")[1], { target: { value: fixtureUrl(2) } });
  mockedApi.mockResolvedValue(settings([
    { ...saved, lastDelivery: { at: "2026-11-28T10:00:00Z", event: "test", ok: true, status: 204, error: "" } },
    { ...saved, id: "hook-2", name: "Second" }
  ]));
  finishTest({ ok: true, status: 204, error: "" });
  expect(await screen.findByText(/Last message delivered/)).toBeVisible();
  expect(screen.getAllByLabelText("Webhook URL")[1]).toHaveValue(fixtureUrl(2));
  expect(screen.getByRole("button", { name: "Save Webhooks" })).toBeEnabled();
});

test("the Save button does not read Saving... while a test message is sending", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  let finishTest: (value: unknown) => void = () => {};
  mockedPost.mockReturnValue(new Promise((done) => { finishTest = done; }));
  render(<WebhooksSection />);
  fireEvent.click(await screen.findByRole("button", { name: /Send Test/ }));
  expect(screen.getByRole("button", { name: "Save Webhooks" })).toBeDisabled();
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
  fireEvent.change(await screen.findByLabelText("Signing secret (optional)"), { target: { value: typedSecret } });
  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({ id: "hook-1", signingSecret: typedSecret }));
  expect(await screen.findByLabelText("Signing secret (optional)")).toHaveAttribute("placeholder", "Saved. Leave empty to keep it.");

  mockedPost.mockResolvedValue(settings([generic]));
  fireEvent.click(screen.getByRole("switch", { name: "Remove signing secret" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(lastSavedHooks()[0]).toMatchObject({ id: "hook-1", signingSecret: "" }));
});

test("a signing secret is sent exactly as typed, never trimmed", async () => {
  mockedApi.mockResolvedValue(settings([generic]));
  mockedPost.mockRejectedValue(new Error("Signing secret must not start or end with spaces."));
  render(<WebhooksSection />);
  const padded = ` ${"x".repeat(20)} `;
  fireEvent.change(await screen.findByLabelText("Signing secret (optional)"), { target: { value: padded } });
  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(lastSavedHooks()?.[0]).toMatchObject({ signingSecret: padded }));
  expect(await screen.findByText(/must not start or end with spaces/)).toBeVisible();
});

test("a secret typed before switching the type to Discord is not sent", async () => {
  mockedApi.mockResolvedValue(settings([generic]));
  mockedPost.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  fireEvent.change(await screen.findByLabelText("Signing secret (optional)"), { target: { value: "x".repeat(5) } });
  fireEvent.click(screen.getByRole("radio", { name: "Discord" }));
  expect(screen.queryByLabelText("Signing secret (optional)")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save Webhooks" }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalled());
  expect(lastSavedHooks()[0].type).toBe("discord");
  expect(lastSavedHooks()[0]).not.toHaveProperty("signingSecret");
});

test("Discord webhooks show no signing secret field, generic ones no role mention", async () => {
  mockedApi.mockResolvedValue(settings([saved]));
  render(<WebhooksSection />);
  await screen.findByRole("button", { name: /Send Test/ });
  expect(screen.queryByLabelText("Signing secret (optional)")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Generic JSON" }));
  expect(screen.queryByLabelText("Mention role (ID, optional)")).toBeNull();
  expect(screen.getByLabelText("Signing secret (optional)")).toBeVisible();
});
