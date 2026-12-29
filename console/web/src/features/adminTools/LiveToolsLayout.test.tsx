import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { adminApi, type PlayerAnnouncementSettings } from "../../api/admin";
import { playersApi } from "../../api/players";
import { ToastStack, clearToasts } from "../../spatial/toasts";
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
  clearToasts();
  vi.mocked(adminApi.playerAnnouncements).mockResolvedValue({ settings: saved } as never);
  vi.mocked(adminApi.messageOfTheDay).mockResolvedValue({ settings: { enabled: false, title: "", message: "Hello", deliveryMode: "login" }, status: motdStatus } as never);
  vi.mocked(adminApi.history).mockResolvedValue({ stdout: "" } as never);
});

const toggle = (name: string) => screen.getByRole("switch", { name });
const row = (name: string) => screen.getByRole("button", { name: `${name} Settings` });
const dialog = () => screen.getByRole("dialog");
async function renderPanel() {
  render(<><AdminToolsPanel onError={vi.fn()} confirmAction={vi.fn(async () => true)} /><ToastStack /></>);
  await waitFor(() => expect(toggle("Join and Leave Announcements")).toBeChecked());
}
const next = () => fireEvent.click(screen.getByRole("button", { name: "Continue" }));
const type = (name: string | RegExp, value: string) => fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });

test("settings stay closed until a row is opened, and the row flags an unsaved draft", async () => {
  await renderPanel();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(row("Join and Leave Announcements"));
  type("Join Message", "Draft join");
  fireEvent.click(screen.getByRole("button", { name: "Close Details" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(within(row("Join and Leave Announcements")).getAllByText("Unsaved").length).toBeGreaterThan(0);
  expect(within(row("Message of the Day")).getAllByText("Off").length).toBeGreaterThan(0);
});

test("toggling one announcement saves only its flag and keeps the other draft", async () => {
  vi.mocked(adminApi.savePlayerAnnouncements).mockImplementation(async (settings) => ({ settings }) as never);
  await renderPanel();
  fireEvent.click(row("Join and Leave Announcements"));
  type("Join Message", "Draft join");
  fireEvent.click(toggle("Announce Leaving"));
  await waitFor(() => expect(adminApi.savePlayerAnnouncements).toHaveBeenCalledTimes(1));
  expect(adminApi.savePlayerAnnouncements).toHaveBeenCalledWith({ ...saved, leaveEnabled: false });
  await waitFor(() => expect(toggle("Announce Leaving")).not.toBeChecked());
  expect(screen.getByRole("textbox", { name: "Join Message" })).toHaveValue("Draft join");
});

test("the row switch turns both announcements off, and a failure puts it back", async () => {
  vi.mocked(adminApi.savePlayerAnnouncements).mockRejectedValueOnce(new Error("offline")).mockImplementation(async (settings) => ({ settings }) as never);
  await renderPanel();
  fireEvent.click(toggle("Join and Leave Announcements"));
  expect(await screen.findByText("offline")).toBeInTheDocument();
  expect(toggle("Join and Leave Announcements")).toBeChecked();
  await waitFor(() => expect(toggle("Join and Leave Announcements")).toBeEnabled());
  fireEvent.click(toggle("Join and Leave Announcements"));
  await waitFor(() => expect(toggle("Join and Leave Announcements")).not.toBeChecked());
  expect(adminApi.savePlayerAnnouncements).toHaveBeenLastCalledWith({ ...saved, joinEnabled: false, leaveEnabled: false });
});

test("Message of the Day saves keep newer drafts and serialize saves", async () => {
  let finishSave!: () => void;
  const pending = new Promise<void>((resolve) => { finishSave = resolve; });
  const save = vi.mocked(adminApi.saveMessageOfTheDay);
  save.mockImplementationOnce(async (settings) => { await pending; return { settings, status: motdStatus } as never; });
  await renderPanel();
  fireEvent.click(row("Message of the Day"));
  const message = screen.getByRole("textbox", { name: /^Message/ });
  const button = screen.getByRole("button", { name: "Save" });
  fireEvent.change(message, { target: { value: "First draft" } });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeDisabled());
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
  await renderPanel();
  fireEvent.click(row("Message of the Day"));
  const message = screen.getByRole("textbox", { name: /^Message/ });
  fireEvent.change(message, { target: { value: "Unsaved announcement" } });
  fireEvent.click(toggle("Active"));
  await waitFor(() => expect(toggle("Active")).toBeChecked());
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
  expect(message).toHaveValue("Unsaved announcement");
  expect(save).toHaveBeenCalledExactlyOnceWith({ enabled: true, title: "", message: "Hello", deliveryMode: "login" });
});

test("join and leave switches save settings in order", async () => {
  let finishFirstSave!: () => void;
  const firstSave = new Promise<void>((resolve) => { finishFirstSave = resolve; });
  const save = vi.mocked(adminApi.savePlayerAnnouncements);
  save.mockImplementationOnce(async (settings) => { await firstSave; return { settings } as never; }).mockImplementation(async (settings) => ({ settings }) as never);
  await renderPanel();
  fireEvent.click(row("Join and Leave Announcements"));
  fireEvent.click(toggle("Announce Joining"));
  await waitFor(() => expect(toggle("Announce Joining")).toBeDisabled());
  expect(toggle("Announce Leaving")).toBeDisabled();
  expect(save).toHaveBeenCalledTimes(1);
  finishFirstSave();
  await waitFor(() => expect(toggle("Announce Leaving")).toBeEnabled());
  fireEvent.click(toggle("Announce Leaving"));
  await waitFor(() => expect(toggle("Announce Leaving")).not.toBeChecked());
  expect(save).toHaveBeenLastCalledWith({ ...saved, joinEnabled: false, leaveEnabled: false });
  expect(toggle("Announce Joining")).not.toBeChecked();
});

test("a broadcast keeps its text after a failure, is locked while it is sent, and ends in a clear result", async () => {
  let finishSend!: () => void;
  const pending = new Promise<void>((resolve) => { finishSend = resolve; });
  const send = vi.mocked(adminApi.broadcast);
  send.mockRejectedValueOnce(new Error("offline")).mockImplementationOnce(async () => { await pending; return {} as never; });
  await renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Broadcast" }));
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  type("Title", "Title");
  type("Message", "Storm tonight");
  next();
  fireEvent.change(screen.getByRole("spinbutton", { name: "Seconds" }), { target: { value: "45" } });
  next();
  fireEvent.click(screen.getByRole("button", { name: "Send Broadcast" }));
  expect(await within(dialog()).findByRole("alert")).toHaveTextContent("offline");
  expect(screen.getByText("Storm tonight")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Send Broadcast" }));
  expect(screen.getByRole("button", { name: "Sending..." })).toBeDisabled();
  finishSend();
  expect(await screen.findByText("Broadcast Sent")).toBeInTheDocument();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith("Title", "Storm tonight", 45);
  fireEvent.click(screen.getByRole("button", { name: "Do Another" }));
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
});

test("one map gets the message in its chat", async () => {
  vi.mocked(adminApi.mapChat).mockResolvedValue({} as never);
  await renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Broadcast" }));
  type("Message", "Hello map");
  next();
  fireEvent.click(within(dialog()).getByRole("button", { name: /^Deep Desert/ }));
  next();
  fireEvent.click(screen.getByRole("button", { name: "Send to Map Chat" }));
  expect(await screen.findByText("Message Sent")).toBeInTheDocument();
  expect(adminApi.mapChat).toHaveBeenCalledWith("DeepDesert", 0, "Hello map");
  expect(adminApi.broadcast).not.toHaveBeenCalled();
});

test("a message the server refused is not shown as sent", async () => {
  vi.mocked(adminApi.broadcast).mockResolvedValue({ supported: false, reason: "No message broker." });
  await renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Broadcast" }));
  type("Message", "Hello");
  next();
  next();
  fireEvent.click(screen.getByRole("button", { name: "Send Broadcast" }));
  expect(await within(dialog()).findByRole("alert")).toHaveTextContent("No message broker.");
  expect(screen.queryByText("Broadcast Sent")).toBeNull();
});

test("gives an item to several players and keeps only those it did not reach", async () => {
  vi.mocked(adminApi.itemCatalog).mockResolvedValue({ rows: [{ id: "PlantFiber", itemId: "PlantFiber", name: "Plant Fiber", category: "resources", source: "", stackSize: 500 }] });
  const rows = [{ actor_id: "1", action_player_id: "one", character_name: "Online One", online_status: "Online" }, { actor_id: "2", action_player_id: "two", character_name: "Offline Two", online_status: "Offline" }];
  vi.mocked(playersApi.list).mockResolvedValue({ rows, totalCount: 2, totalPlayers: 2, capabilities: {} } as never);
  vi.mocked(playersApi.giveItems).mockImplementation(async (id) => (id === "one" ? { ok: true, results: [] } : { ok: false, results: [{ ok: false, error: "The backpack is full." }] }) as never);
  await renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Give Items" }));
  fireEvent.click(await screen.findByRole("button", { name: "Plant Fiber" }));
  fireEvent.change(screen.getByRole("spinbutton", { name: "Quantity" }), { target: { value: "20" } });
  next();
  fireEvent.click(await screen.findByRole("button", { name: /Online One/ }));
  fireEvent.click(screen.getByRole("button", { name: /Offline Two/ }));
  next();
  fireEvent.click(screen.getByRole("button", { name: "Give to 2 Players" }));
  expect(await within(dialog()).findByRole("alert")).toHaveTextContent(/Delivered to 1 player\. Offline Two: .*The backpack is full\./);
  const item = { itemName: "Plant Fiber", itemId: "PlantFiber", quantity: 20, quality: 0, durability: 1, augments: [] };
  const history = { historyScope: "admin-tools", historyFriendly: "Give Items" };
  // Online players get a live command; offline ones the database write under their character id.
  expect(vi.mocked(playersApi.giveItems).mock.calls).toEqual([["one", [item], history], ["2", [item], history]]);
  expect(screen.getByRole("button", { name: "Give to Offline Two" })).toBeEnabled();
});

test("hydrating and kicking everyone ask first, with the number of players", async () => {
  vi.mocked(playersApi.online).mockResolvedValue({ rows: [{ action_player_id: "one" }, { action_player_id: "two" }] } as never);
  const confirmAction = vi.fn(async () => false);
  render(<AdminToolsPanel onError={vi.fn()} confirmAction={confirmAction} />);
  fireEvent.click(screen.getByRole("button", { name: "Hydrate Everyone" }));
  await waitFor(() => expect(confirmAction).toHaveBeenLastCalledWith("Hydrate all 2 online players?"));
  expect(screen.getByRole("button", { name: "Show Full Command History" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Kick Everyone" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "More Actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Kick Everyone/ }));
  await waitFor(() => expect(confirmAction).toHaveBeenLastCalledWith("Kick 2 online players?", expect.objectContaining({ danger: true })));
  expect(playersApi.giveItems).not.toHaveBeenCalled();
  expect(adminApi.kickAllOnline).not.toHaveBeenCalled();
});
