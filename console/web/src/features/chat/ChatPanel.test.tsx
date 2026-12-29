import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { chatApi, type ChatHistory, type ChatRow } from "../../api/chat";
import { guildsApi } from "../../api/guilds";
import { liveMapApi } from "../../api/liveMap";
import { playersApi } from "../../api/players";
import { ChatPanel } from "./ChatPanel";

vi.mock("../../api/chat", () => ({ chatApi: { history: vi.fn(), save: vi.fn(), clear: vi.fn() } }));
vi.mock("../../api/guilds", () => ({ guildsApi: { directory: vi.fn() } }));
vi.mock("../../api/liveMap", () => ({ liveMapApi: { services: vi.fn() } }));
vi.mock("../../api/players", () => ({ playersApi: { online: vi.fn(), kick: vi.fn() } }));
vi.mock("../../api/admin", () => ({ adminApi: { history: vi.fn(), mapChat: vi.fn(), broadcast: vi.fn(), mapChatSchedules: vi.fn(), saveMapChatSchedule: vi.fn(), deleteMapChatSchedule: vi.fn(), runMapChatSchedule: vi.fn(), messageOfTheDay: vi.fn(), saveMessageOfTheDay: vi.fn(), restoreMessageOfTheDay: vi.fn(), playerAnnouncements: vi.fn(), savePlayerAnnouncements: vi.fn(), restorePlayerAnnouncements: vi.fn(), queuePlayerLoginMessage: vi.fn() } }));

const response = (extra: Partial<ChatHistory> = {}): ChatHistory => ({ settings: { enabled: false, retentionDays: 7 },
  state: "disabled", lastCheckedAt: null, maxRows: 5000, maxBytes: 10485760, channels: ["Map", "Guild", "Proximity"],
  canConfigure: true, rows: [], total: 0, page: 0, limit: 100, ...extra });
const row = (id: string, minute: number, extra: Partial<ChatRow> = {}): ChatRow => ({ id, capturedAt: new Date(Date.UTC(2026, 10, 13, 0, minute)).toISOString(), channel: "Map", sender: `FLS-${id}`, senderName: "", context: "HaggaBasin.0", contextName: "", text: `text ${id}`, ...extra });
const answer = (rows: ChatRow[], extra: Partial<ChatHistory> = {}) => vi.mocked(chatApi.history).mockImplementation(async (query) => {
  const found = rows.filter((item) => (!query.channel || item.channel === query.channel) && item.context.includes(query.context) && item.text.includes(query.q));
  return response({ rows: found.slice(query.page * query.limit, (query.page + 1) * query.limit), total: found.length, ...extra });
});
const schedule = { id: "s1", name: "Expedition", enabled: true, mapName: "HaggaBasin", dimension: 0, message: "Meet at the outpost!", frequency: "weekly" as const, daysOfWeek: [1, 3], time: "19:45", timezone: "UTC", nextRunAt: "2026-12-28T19:45:00Z", createdAt: "", updatedAt: "", lastAttemptAt: "", lastDeliveredAt: "", lastStatus: "never" as const, lastError: "", lastRecipients: 0 };
const channels = () => screen.getByRole("navigation", { name: "Channels" });
const chatAction = async (name: RegExp) => { fireEvent.click(await screen.findByRole("button", { name })); };

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  answer([]);
  vi.mocked(chatApi.save).mockResolvedValue({}); vi.mocked(chatApi.clear).mockResolvedValue({});
  vi.mocked(guildsApi.directory).mockResolvedValue({ capabilities: {}, memberLimit: null, guilds: [{ id: "1", name: "Dawn Seekers" }], players: [{ actorId: "101", guildId: "1" }] } as never);
  vi.mocked(liveMapApi.services).mockResolvedValue({ rows: [] });
  vi.mocked(playersApi.online).mockResolvedValue({ totalCount: 2, rows: [{ actor_id: "101", action_player_id: "Aster#101", character_name: "Aster Vale", fls_id: "FLS-a", map: "HaggaBasin", online_status: "Online" }, { actor_id: "102", character_name: "Nadia Stone", fls_id: "FLS-n", map: "DeepDesert", online_status: "Online" }] });
  vi.mocked(adminApi.history).mockResolvedValue({ stdout: "No admin command history found." });
  vi.mocked(adminApi.mapChatSchedules).mockResolvedValue({ version: 1, schedules: [schedule] });
  vi.mocked(adminApi.messageOfTheDay).mockResolvedValue({ settings: { enabled: true, title: "", message: "Hello", deliveryMode: "daily" } } as never);
  vi.mocked(adminApi.playerAnnouncements).mockResolvedValue({ settings: { joinEnabled: true, joinMessage: "{playerName} joined.", leaveEnabled: false, leaveMessage: "{playerName} left." } } as never);
});

describe("Conversations", () => {
  it("starts with collection off, says so in the conversation and never offers whisper collection", async () => {
    render(<ChatPanel onError={vi.fn()} />);
    expect(await screen.findByText("Collection Off")).toHaveClass("sp-badge");
    expect(within(screen.getByRole("log", { name: "Chat Messages" })).getByText(/Collection is off/)).toBeVisible();
    await chatAction(/Chat Collection/);
    const collect = screen.getByRole("switch", { name: "Collect New Messages" });
    expect(collect).not.toBeChecked();
    expect(screen.queryByLabelText(/Store private whispers/)).not.toBeInTheDocument();
    fireEvent.click(collect);
    fireEvent.change(screen.getByLabelText("Retention days"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(chatApi.save).toHaveBeenCalledWith({ enabled: true, retentionDays: 9 }));
  });

  it("lists maps, guilds and proximity, and reads the chosen channel from the server", async () => {
    answer([row("b", 2, { senderName: "Mira" }), row("a", 1, { senderName: "Aster Vale" }), row("g", 0, { channel: "Guild", context: "1", contextName: "Dawn Seekers" }), row("x", 0, { context: "HaggaBasin.01" })]);
    render(<ChatPanel onError={vi.fn()} />);
    expect(await screen.findByText("text a")).toBeVisible();
    expect(screen.getAllByText(/^text /).map((node) => node.textContent)).toEqual(["text a", "text b"]);
    expect(chatApi.history).toHaveBeenCalledWith({ q: "", context: "HaggaBasin.0", channel: "Map", page: 0, limit: 100 });
    expect(within(channels()).getByRole("button", { name: "Arrakeen" })).toBeVisible();
    fireEvent.click(within(channels()).getByRole("button", { name: "Dawn Seekers" }));
    expect(await screen.findByText("text g")).toBeVisible();
    expect(chatApi.history).toHaveBeenCalledWith(expect.objectContaining({ channel: "Guild", context: "1" }));
    expect(screen.getByText(/Guild chat is read only/)).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    const people = screen.getByRole("complementary", { name: "Online Here" });
    expect(within(people).getByText("Aster Vale")).toBeVisible();
    expect(within(people).queryByText("Nadia Stone")).toBeNull();
  });

  it("counts messages that arrived in other channels until they are opened", async () => {
    window.localStorage.setItem("arrakis.chatSeen", JSON.stringify({ since: "2026-11-13T00:00:30Z", channels: {} }));
    answer([row("d", 3, { context: "DeepDesert.0" }), row("e", 2, { context: "DeepDesert.0" }), row("old", 0, { context: "DeepDesert.0" })]);
    render(<ChatPanel onError={vi.fn()} />);
    const desert = await within(channels()).findByRole("button", { name: /Deep Desert.*2 new/ });
    fireEvent.click(desert);
    await screen.findByText("text d");
    fireEvent.click(within(channels()).getByRole("button", { name: "Hagga Basin" }));
    await waitFor(() => expect(within(channels()).getByRole("button", { name: "Deep Desert" })).toBeVisible());
  });

  it("renders chat text as inert text and searches on the server", async () => {
    answer([row("h", 1, { text: "<img src=x onerror=alert(1)>", sender: "Fixture" })]);
    const { container } = render(<ChatPanel onError={vi.fn()} />);
    const message = await screen.findByText("<img src=x onerror=alert(1)>");
    expect(container.querySelector(".sp-chat-scroll img")).toBeNull();
    expect(message.closest("[data-no-translate]")).not.toBeNull();
    expect(screen.getByText("Fixture").closest("[data-no-translate]")).not.toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Messages" }), { target: { value: "hello" } });
    await waitFor(() => expect(chatApi.history).toHaveBeenCalledWith(expect.objectContaining({ q: "hello", context: "HaggaBasin.0", page: 0 })));
    expect(await screen.findByText("No Messages Found")).toBeVisible();
    await chatAction(/^All Channels/);
    await waitFor(() => expect(chatApi.history).toHaveBeenCalledWith({ q: "", context: "", channel: "", page: 0, limit: 100 }));
  });

  it("pages to earlier messages and back", async () => {
    answer(Array.from({ length: 130 }, (_, index) => row(String(index), 200 - index)));
    render(<ChatPanel onError={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Earlier Messages" }));
    expect(await screen.findByText("text 129")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Earlier Messages" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Later Messages" }));
    expect(await screen.findByText("text 0")).toBeVisible();
  });

  it("sends to the open map as Server and shows the server's answer and sent messages", async () => {
    vi.mocked(adminApi.mapChat).mockResolvedValue({ supported: true, ok: true, note: "Map chat message was sent to 1 online player." });
    render(<ChatPanel onError={vi.fn()} />);
    expect(await screen.findByText("Reaches 1 player on this map.")).toBeVisible();
    vi.mocked(adminApi.history).mockResolvedValue({ stdout: `2026-11-13T00:05:00Z\tweb-map-chat\tHaggaBasin.0\tMap Chat\trmq:chat.map\tpublished\t{"messagePreview":"Hello Hagga"}\n2026-11-13T00:06:00Z\tweb-map-chat\tDeepDesert.0\tMap Chat\trmq:chat.map\tpublished\t{"messagePreview":"Hello Desert"}` });
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: " Hello Hagga " } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Map chat message was sent to 1 online player.")).toBeVisible();
    expect(adminApi.mapChat).toHaveBeenCalledWith("HaggaBasin", 0, "Hello Hagga");
    expect((await screen.findByText("Hello Hagga")).closest("article")).toHaveTextContent("Server");
    expect(screen.queryByText("Hello Desert")).toBeNull();
    vi.mocked(adminApi.mapChat).mockRejectedValue(new Error("No online players."));
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Again" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("No online players.")).toHaveClass("sp-bad");
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Again");
  });

  it("kicks a sender only after the second confirmation", async () => {
    answer([row("a", 1, { senderName: "Aster Vale" })]);
    vi.mocked(playersApi.kick).mockResolvedValue({ task: {} } as never);
    render(<ChatPanel onError={vi.fn()} />);
    await screen.findByText("text a");
    await waitFor(() => expect(screen.getByText("Reaches 1 player on this map.")).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "Actions for Aster Vale" }));
    const kick = screen.getByRole("menuitem", { name: /Kick Player/ });
    fireEvent.click(kick);
    expect(playersApi.kick).not.toHaveBeenCalled();
    fireEvent.click(kick);
    expect(playersApi.kick).toHaveBeenCalledWith("Aster#101");
  });

  it("offers no collection settings without permission and still works without player data", async () => {
    answer([row("a", 1)], { canConfigure: false });
    vi.mocked(playersApi.online).mockRejectedValue(new Error("Access denied"));
    vi.mocked(adminApi.history).mockRejectedValue(new Error("Access denied"));
    render(<ChatPanel onError={vi.fn()} />);
    await screen.findByText("text a");
    expect(await screen.findByText("Not available with your permissions.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Chat Collection/ })).toBeNull();
  });

  it("requires explicit confirmation to clear all history", async () => {
    render(<ChatPanel onError={vi.fn()} />);
    await screen.findByText("Collection Off");
    await chatAction(/Chat Collection/);
    fireEvent.click(screen.getByRole("button", { name: "Hold to Clear" }));
    expect(chatApi.clear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Click Again to Confirm" }));
    await waitFor(() => expect(chatApi.clear).toHaveBeenCalledOnce());
  });

  it("clears displayed history when access fails", async () => {
    const onError = vi.fn();
    answer([row("a", 1)]);
    render(<ChatPanel onError={onError} />);
    await screen.findByText("text a");
    vi.mocked(chatApi.history).mockRejectedValue(new Error("Access denied"));
    await chatAction(/Reload Messages/);
    await waitFor(() => expect(onError).toHaveBeenCalledWith("Access denied"));
    expect(screen.queryByText("text a")).not.toBeInTheDocument();
  });

  it("automatically replaces Connecting with the collector's current status", async () => {
    vi.useFakeTimers();
    answer([], { settings: { enabled: true, retentionDays: 7 }, state: "starting" });
    const view = render(<ChatPanel onError={vi.fn()} />);
    try {
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText("Connecting")).toBeInTheDocument();
      answer([], { settings: { enabled: true, retentionDays: 7 }, state: "recording" });
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(screen.getByText("Collecting")).toHaveClass("ok");
      view.unmount();
      const calls = vi.mocked(chatApi.history).mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
      expect(chatApi.history).toHaveBeenCalledTimes(calls);
    } finally { view.unmount(); vi.useRealTimers(); }
  });
});

describe("Announcements", () => {
  const openTab = async () => { render(<ChatPanel onError={vi.fn()} />); fireEvent.click(screen.getByRole("tab", { name: "Announcements" })); return screen.findByRole("list", { name: "Scheduled" }); };

  it("switches and edits a scheduled message with its full record", async () => {
    vi.mocked(adminApi.saveMapChatSchedule).mockResolvedValue({ ok: true, schedule, schedules: [{ ...schedule, enabled: false }] });
    const list = await openTab();
    fireEvent.click(within(list).getByRole("switch", { name: "Expedition" }));
    const draft = { id: "s1", name: "Expedition", enabled: false, mapName: "HaggaBasin", dimension: 0, message: "Meet at the outpost!", frequency: "weekly", daysOfWeek: [1, 3], time: "19:45", timezone: "UTC" };
    await waitFor(() => expect(adminApi.saveMapChatSchedule).toHaveBeenLastCalledWith(draft));
    expect(await within(list).findByText("Turned Off")).toBeVisible();
    fireEvent.click(within(list).getByRole("button", { name: "Expedition" }));
    const dialog = await screen.findByRole("dialog", { name: "Expedition" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Fri" }));
    fireEvent.change(within(dialog).getByLabelText("Message"), { target: { value: "New text" } });
    expect(within(dialog).getByRole("button", { name: "Send Now" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(adminApi.saveMapChatSchedule).toHaveBeenLastCalledWith({ ...draft, message: "New text", daysOfWeek: [1, 3, 5] }));
  });

  it("changes automatic messages without touching the others", async () => {
    vi.mocked(adminApi.savePlayerAnnouncements).mockResolvedValue({ ok: true, settings: { joinEnabled: true, joinMessage: "{playerName} joined.", leaveEnabled: true, leaveMessage: "{playerName} left." } } as never);
    vi.mocked(adminApi.saveMessageOfTheDay).mockResolvedValue({ ok: true, settings: { enabled: true, title: "", message: "Hi", deliveryMode: "map" } } as never);
    await openTab();
    const autos = await screen.findByRole("list", { name: "Automatic Messages" });
    fireEvent.click(await within(autos).findByRole("switch", { name: "Player Leaves" }));
    await waitFor(() => expect(adminApi.savePlayerAnnouncements).toHaveBeenCalledWith({ joinEnabled: true, joinMessage: "{playerName} joined.", leaveEnabled: true, leaveMessage: "{playerName} left." }));
    fireEvent.click(within(autos).getByRole("button", { name: "Message of the Day" }));
    const dialog = await screen.findByRole("dialog", { name: "Message of the Day" });
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Hi" } });
    fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "map" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(adminApi.saveMessageOfTheDay).toHaveBeenCalledWith({ enabled: true, title: "", message: "Hi", deliveryMode: "map" }));
  });

  it("broadcasts now, or schedules a map message", async () => {
    vi.mocked(adminApi.broadcast).mockResolvedValue({ supported: true, ok: true });
    vi.mocked(adminApi.saveMapChatSchedule).mockResolvedValue({ ok: true, schedule, schedules: [schedule] });
    render(<ChatPanel onError={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "New Announcement" }));
    let dialog = await screen.findByRole("dialog", { name: "New Announcement" });
    expect(within(dialog).getByRole("button", { name: "Send Now" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Restart Soon" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Send Now" }));
    await waitFor(() => expect(adminApi.broadcast).toHaveBeenCalledWith("Scheduled Restart", "Server maintenance starts in 15 minutes. Find a safe place.", 30));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "New Announcement" }));
    dialog = await screen.findByRole("dialog", { name: "New Announcement" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Repeat" }));
    fireEvent.change(within(dialog).getByLabelText("Message"), { target: { value: "Storm tonight. Hide." } });
    fireEvent.change(within(dialog).getByLabelText("Map"), { target: { value: "AllMaps.0" } });
    fireEvent.change(within(dialog).getByLabelText("Timezone"), { target: { value: "UTC" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Schedule" }));
    await waitFor(() => expect(adminApi.saveMapChatSchedule).toHaveBeenCalledWith({ name: "Storm tonight", enabled: true, mapName: "AllMaps", dimension: 0, message: "Storm tonight. Hide.", frequency: "daily", daysOfWeek: [1, 3, 5], time: "19:45", timezone: "UTC" }));
    expect(adminApi.mapChat).not.toHaveBeenCalled();
  });
});
