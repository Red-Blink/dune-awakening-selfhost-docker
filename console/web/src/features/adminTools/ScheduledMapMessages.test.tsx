import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi, type ScheduledMapMessage } from "../../api/admin";
import { useState } from "react";
import { ToastStack, clearToasts } from "../../spatial/toasts";
import { PlannedMessages, ScheduleFlow, useMapSchedules } from "./ScheduledMapMessages";

vi.mock("../../api/admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/admin")>();
  return {
    ...actual,
    adminApi: {
      ...actual.adminApi,
      mapChatSchedules: vi.fn(),
      saveMapChatSchedule: vi.fn(),
      deleteMapChatSchedule: vi.fn(),
      runMapChatSchedule: vi.fn()
    }
  };
});

const mapOptions = [{ key: "HaggaBasin|0", label: "HaggaBasin (Sietch New)", chatRegion: "HaggaBasin", dimension: 0 }];

function savedSchedule(): ScheduledMapMessage {
  return {
    id: "schedule-1234",
    name: "Morning Report",
    enabled: true,
    mapName: "HaggaBasin",
    dimension: 0,
    message: "Dawn over Hagga Basin.",
    frequency: "daily",
    daysOfWeek: [],
    time: "09:00",
    timezone: "UTC",
    nextRunAt: "2026-08-24T09:00:00.000Z",
    createdAt: "2026-08-23T08:00:00.000Z",
    updatedAt: "2026-08-23T08:00:00.000Z",
    lastAttemptAt: "",
    lastDeliveredAt: "",
    lastStatus: "never",
    lastError: "",
    lastRecipients: 0
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearToasts();
  vi.mocked(adminApi.mapChatSchedules).mockResolvedValue({ version: 1, schedules: [] });
});

function Harness() {
  const schedules = useMapSchedules();
  const [flow, setFlow] = useState<{ schedule?: ScheduledMapMessage } | null>(null);
  return <><button onClick={() => setFlow({})}>New</button>
    <PlannedMessages schedules={schedules.schedules} scheduleError={schedules.error} busy={schedules.busy} login={[]} loginError="" mapOptions={mapOptions} showFinished={false} onSave={schedules.save} onRemove={schedules.remove} onSend={schedules.send} onEdit={(schedule) => setFlow({ schedule })} onCancelLogin={vi.fn()} />
    {flow && <ScheduleFlow schedule={flow.schedule} mapOptions={mapOptions} origin={null} onSave={schedules.save} onClose={() => setFlow(null)} />}<ToastStack /></>;
}
const next = () => fireEvent.click(screen.getByRole("button", { name: "Continue" }));
function write(name: string, message: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Schedule Name" }), { target: { value: name } });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: message } });
}

describe("scheduled map messages", () => {
  it("creates a daily schedule from the clean empty state", async () => {
    const schedule = savedSchedule();
    vi.mocked(adminApi.saveMapChatSchedule).mockResolvedValue({ ok: true, schedule, schedules: [schedule] });
    render(<Harness />);
    expect(await screen.findByText("Nothing Planned")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    write("Morning Report", "Dawn over Hagga Basin.");
    next();
    fireEvent.change(screen.getByRole("combobox", { name: "Map" }), { target: { value: "HaggaBasin|0" } });
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "09:00" } });
    next();
    fireEvent.click(screen.getByRole("button", { name: "Start Schedule" }));
    expect(await screen.findByText("Schedule Running")).toBeInTheDocument();
    expect(adminApi.saveMapChatSchedule).toHaveBeenCalledWith(expect.objectContaining({ name: "Morning Report", message: "Dawn over Hagga Basin.", mapName: "HaggaBasin", dimension: 0, frequency: "daily", time: "09:00", enabled: true }));
    expect(screen.getByRole("switch", { name: "Morning Report" })).toBeChecked();
  });

  it("becomes weekly as soon as a day is left out, and needs at least one day", async () => {
    vi.mocked(adminApi.saveMapChatSchedule).mockResolvedValue({ ok: true, schedule: savedSchedule(), schedules: [] });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    write("Weekdays", "Hello");
    next();
    for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) fireEvent.click(screen.getByRole("button", { name: day }));
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Mon" }));
    fireEvent.click(screen.getByRole("button", { name: "Sun" }));
    next();
    fireEvent.click(screen.getByRole("button", { name: "Start Schedule" }));
    await waitFor(() => expect(adminApi.saveMapChatSchedule).toHaveBeenCalledWith(expect.objectContaining({ frequency: "weekly", daysOfWeek: [0, 1] })));
  });

  it("locks the steps while saving and keeps the draft after a failed save", async () => {
    let failSave!: (error: Error) => void;
    vi.mocked(adminApi.saveMapChatSchedule).mockImplementationOnce(() => new Promise((_resolve, reject) => { failSave = reject; }));
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    write("Pending schedule", "Pending draft");
    next();
    next();
    fireEvent.click(screen.getByRole("button", { name: "Start Schedule" }));
    expect(screen.getByRole("button", { name: /What Should It Say/ })).toBeDisabled();
    await act(async () => failSave(new Error("Write failed")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Write failed");
    fireEvent.click(screen.getByRole("button", { name: /What Should It Say/ }));
    expect(screen.getByRole("textbox", { name: "Schedule Name" })).toHaveValue("Pending schedule");
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Pending draft");
  });

  it("does not replace a changed schedule with an older list response", async () => {
    const schedule = savedSchedule();
    let finishList!: (response: { version: 1; schedules: ScheduledMapMessage[] }) => void;
    vi.mocked(adminApi.mapChatSchedules).mockImplementationOnce(() => new Promise((resolve) => { finishList = resolve; }));
    vi.mocked(adminApi.saveMapChatSchedule).mockResolvedValue({ ok: true, schedule, schedules: [schedule] });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    write(schedule.name, schedule.message);
    next();
    next();
    fireEvent.click(screen.getByRole("button", { name: "Start Schedule" }));
    expect(await screen.findByRole("switch", { name: schedule.name })).toBeInTheDocument();
    await act(async () => finishList({ version: 1, schedules: [] }));
    expect(screen.getByRole("switch", { name: schedule.name })).toBeInTheDocument();
  });

  it("pauses, sends and deletes a schedule, and Undo creates it again", async () => {
    const schedule = savedSchedule();
    vi.mocked(adminApi.mapChatSchedules).mockResolvedValue({ version: 1, schedules: [schedule] });
    vi.mocked(adminApi.saveMapChatSchedule).mockImplementation(async (draft) => ({ ok: true, schedule, schedules: [{ ...schedule, enabled: draft.enabled }] }));
    vi.mocked(adminApi.runMapChatSchedule).mockResolvedValue({ ok: true, schedules: [schedule], result: {} });
    vi.mocked(adminApi.deleteMapChatSchedule).mockResolvedValue({ ok: true, removed: schedule.id, schedules: [] });
    render(<Harness />);
    fireEvent.click(await screen.findByRole("switch", { name: schedule.name }));
    await waitFor(() => expect(screen.getByRole("switch", { name: schedule.name })).not.toBeChecked());
    expect(adminApi.saveMapChatSchedule).toHaveBeenLastCalledWith(expect.objectContaining({ id: schedule.id, enabled: false }));
    fireEvent.click(screen.getByRole("button", { name: `Actions for ${schedule.name}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Send Now" }));
    await waitFor(() => expect(adminApi.runMapChatSchedule).toHaveBeenCalledWith(schedule.id));
    clearToasts();
    await waitFor(() => expect(screen.getByRole("button", { name: `Actions for ${schedule.name}` })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: `Actions for ${schedule.name}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByText("Schedule Deleted")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(vi.mocked(adminApi.saveMapChatSchedule).mock.lastCall![0]).not.toHaveProperty("id"));
    expect(vi.mocked(adminApi.saveMapChatSchedule).mock.lastCall![0]).toMatchObject({ name: schedule.name, message: schedule.message, time: schedule.time });
  });
});
