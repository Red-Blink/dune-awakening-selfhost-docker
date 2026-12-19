import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { adminApi, type PlayerAnnouncementSettings } from "../../api/admin";
import { AdminToolsPanel } from "./AdminToolsPanel";

// Any API the panel loads on mount fails unless a test sets it; the panel treats that as unavailable.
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

const saved: PlayerAnnouncementSettings = { joinEnabled: true, joinMessage: "Saved join", leaveEnabled: true, leaveMessage: "Saved leave" };
const motdStatus = { lastAttemptAt: "", lastSent: 0, lastFailed: 0, lastError: "", lastScanAt: "", lastScanError: "" };

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.mocked(adminApi.playerAnnouncements).mockResolvedValue({ settings: saved } as never);
  vi.mocked(adminApi.messageOfTheDay).mockResolvedValue({ settings: { enabled: false, title: "", message: "Hello", deliveryMode: "login" }, status: motdStatus } as never);
  vi.mocked(adminApi.history).mockResolvedValue({ stdout: "" } as never);
});

async function openAnnouncements() {
  render(<AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Announcements" }));
  const group = document.getElementById("live-tools-announcements")!;
  await waitFor(() => expect(within(group).getByRole("checkbox", { name: "Enable Join Announcements" })).toBeChecked());
  return group;
}

test("announcement rows stay collapsed until opened and flag an unsaved draft", async () => {
  const group = await openAnnouncements();
  expect(within(group).queryByRole("textbox")).toBeNull();
  fireEvent.click(within(group).getByRole("button", { name: /^Join Message/ }));
  fireEvent.change(within(group).getByRole("textbox", { name: "Join Message" }), { target: { value: "Draft join" } });
  const statuses = [...group.querySelectorAll(".live-announcement-status")].map((node) => node.textContent);
  expect(statuses).toEqual(["Disabled", "Unsaved", "Enabled"]);
});

test("toggling an announcement saves only its flag and keeps another row's draft", async () => {
  vi.mocked(adminApi.savePlayerAnnouncements).mockImplementation(async (settings) => ({ settings }) as never);
  const group = await openAnnouncements();
  fireEvent.click(within(group).getByRole("button", { name: /^Join Message/ }));
  fireEvent.change(within(group).getByRole("textbox", { name: "Join Message" }), { target: { value: "Draft join" } });

  fireEvent.click(within(group).getByRole("checkbox", { name: "Enable Leave Announcements" }));
  await waitFor(() => expect(adminApi.savePlayerAnnouncements).toHaveBeenCalledTimes(1));
  expect(adminApi.savePlayerAnnouncements).toHaveBeenCalledWith({ ...saved, leaveEnabled: false });
  await waitFor(() => expect(within(group).getByRole("checkbox", { name: "Enable Leave Announcements" })).not.toBeChecked());
  expect(within(group).getByRole("textbox", { name: "Join Message" })).toHaveValue("Draft join");
});

test("a failed toggle puts the switch back", async () => {
  vi.mocked(adminApi.savePlayerAnnouncements).mockRejectedValue(new Error("offline"));
  const group = await openAnnouncements();
  const leave = within(group).getByRole("checkbox", { name: "Enable Leave Announcements" });
  fireEvent.click(leave);
  await waitFor(() => expect(adminApi.savePlayerAnnouncements).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(leave).toBeChecked());
});

test("Message of the Day saves keep newer drafts and serialize saves", async () => {
  let finishSave!: () => void;
  const pending = new Promise<void>((resolve) => { finishSave = resolve; });
  const save = vi.mocked(adminApi.saveMessageOfTheDay);
  save.mockImplementationOnce(async (settings) => {
    await pending;
    return { settings, status: motdStatus } as never;
  });
  const group = await openAnnouncements();
  fireEvent.click(within(group).getByRole("button", { name: /^Message of the Day/ }));
  const message = within(group).getByRole("textbox", { name: "Message" });
  const button = within(group).getByRole("button", { name: "Save MOTD" });
  fireEvent.change(message, { target: { value: "First draft" } });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  fireEvent.click(button);
  fireEvent.change(message, { target: { value: "Next draft" } });
  finishSave();
  await waitFor(() => expect(button).toBeEnabled());
  expect(message).toHaveValue("Next draft");
  expect(save).toHaveBeenCalledExactlyOnceWith({ enabled: false, title: "", message: "First draft", deliveryMode: "login" });
});

test("turning Message of the Day on saves only its flag", async () => {
  const save = vi.mocked(adminApi.saveMessageOfTheDay);
  save.mockImplementationOnce(async (settings) => ({ settings, status: motdStatus }) as never);
  const group = await openAnnouncements();
  fireEvent.click(within(group).getByRole("button", { name: /^Message of the Day/ }));
  const message = within(group).getByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: "Unsaved announcement" } });
  const toggle = within(group).getByRole("checkbox", { name: "Message of the Day" });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  expect(message).toHaveValue("Unsaved announcement");
  expect(within(group).getByRole("button", { name: "Save MOTD" })).toBeEnabled();
  expect(save).toHaveBeenCalledExactlyOnceWith({ enabled: true, title: "", message: "Hello", deliveryMode: "login" });
});

test("join and leave switches save settings in order", async () => {
  let finishFirstSave!: () => void;
  const firstSave = new Promise<void>((resolve) => { finishFirstSave = resolve; });
  const save = vi.mocked(adminApi.savePlayerAnnouncements);
  save.mockImplementationOnce(async (settings) => {
    await firstSave;
    return { settings } as never;
  }).mockImplementation(async (settings) => ({ settings }) as never);

  const group = await openAnnouncements();
  const join = within(group).getByRole("checkbox", { name: "Enable Join Announcements" });
  const leave = within(group).getByRole("checkbox", { name: "Enable Leave Announcements" });
  fireEvent.click(join);
  expect(join).toBeDisabled();
  expect(leave).toBeDisabled();
  expect(save).toHaveBeenCalledTimes(1);
  finishFirstSave();
  await waitFor(() => expect(leave).toBeEnabled());
  fireEvent.click(leave);
  await waitFor(() => expect(leave).not.toBeChecked());
  expect(save).toHaveBeenLastCalledWith({ ...saved, joinEnabled: false, leaveEnabled: false });
  expect(join).not.toBeChecked();
});

test("the Send Now form switches between a server broadcast and map chat", async () => {
  render(<AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Broadcasts" }));
  const group = document.getElementById("live-tools-broadcasts")!;
  expect(within(group).getByRole("textbox", { name: "Broadcast Title" })).toBeInTheDocument();
  expect(within(group).queryByRole("combobox", { name: "Choose Map" })).toBeNull();

  fireEvent.click(within(group).getByRole("radio", { name: "Map Chat" }));
  expect(within(group).getByRole("combobox", { name: "Choose Map" })).toBeInTheDocument();
  expect(within(group).queryByRole("textbox", { name: "Broadcast Title" })).toBeNull();
  expect(within(group).getByRole("button", { name: "Send Message" })).toBeInTheDocument();
});

test("broadcasts keep a failed draft and only reset the draft that was sent", async () => {
  let finishSend!: () => void;
  const pending = new Promise<void>((resolve) => { finishSend = resolve; });
  const send = vi.mocked(adminApi.broadcast);
  send.mockRejectedValueOnce(new Error("offline"))
    .mockImplementationOnce(async () => { await pending; return {} as never; })
    .mockResolvedValueOnce({} as never);
  render(<AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Broadcasts" }));
  const group = within(document.getElementById("live-tools-broadcasts")!);
  const title = group.getByRole("textbox", { name: "Broadcast Title" });
  const body = group.getByRole("textbox", { name: "Broadcast Body" });
  const duration = group.getByRole("spinbutton", { name: "Duration Seconds" });
  const button = group.getByRole("button", { name: "Send Broadcast" });
  fireEvent.change(title, { target: { value: "Title" } });
  fireEvent.change(body, { target: { value: "First draft" } });
  fireEvent.change(duration, { target: { value: "45" } });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
  expect(body).toHaveValue("First draft");
  fireEvent.click(button);
  expect(button).toBeDisabled();
  fireEvent.change(body, { target: { value: "Next draft" } });
  finishSend();
  await waitFor(() => expect(button).toBeEnabled());
  expect(body).toHaveValue("Next draft");
  expect(title).toHaveValue("Title");
  fireEvent.click(button);
  await waitFor(() => expect(body).toHaveValue(""));
  expect(title).toHaveValue("");
  expect(duration).toHaveValue(30);
});

test("changing map chat destinations clears the previous draft and a successful send clears only its message", async () => {
  vi.mocked(adminApi.mapChat).mockResolvedValue({} as never);
  render(<AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Broadcasts" }));
  const group = within(document.getElementById("live-tools-broadcasts")!);
  fireEvent.click(group.getByRole("radio", { name: "Map Chat" }));
  const target = group.getByRole<HTMLSelectElement>("combobox", { name: "Choose Map" });
  const message = group.getByRole("textbox", { name: "Message" });
  const nextMap = target.options[1].value;
  fireEvent.change(message, { target: { value: "First map" } });
  fireEvent.change(target, { target: { value: nextMap } });
  expect(message).toHaveValue("");
  fireEvent.change(message, { target: { value: "Second map" } });
  fireEvent.click(group.getByRole("button", { name: "Send Message" }));
  await waitFor(() => expect(message).toHaveValue(""));
  expect(target).toHaveValue(nextMap);
});
