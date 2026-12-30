import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { UpdatesPanel } from "./UpdatesPanel";
import { fetchConsoleAuthState } from "../../api/client";
import { updatesApi } from "../../api/updates";
vi.mock("../../api/client", () => ({ fetchConsoleAuthState: vi.fn() }));
vi.mock("../../api/updates", () => ({ updatesApi: {
  status: vi.fn(), checkStack: vi.fn(), applyStack: vi.fn(), autoGameStatus: vi.fn(), saveAutoGame: vi.fn(), autoStackStatus: vi.fn(), qaStatus: vi.fn()
} }));
vi.stubGlobal("EventSource", class { close() {} });

const parseKeyValueText = (text: string) => {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([^:=]{2,80}):\s*(.*)$/);
    if (match) out[match[1].trim().toLowerCase().replace(/\s+/g, "_")] = match[2].trim();
  }
  return out;
};
const status = (extra: string) => ({ exitCode: 0, stdout: [
  "Auto updates enabled: 1", "Check interval minutes: 10", "Apply updates:        1", "Notify players:       0",
  "Notify minutes:       15,10,5,1", "Wait until empty:     0", "Max wait minutes:     360", extra,
  "systemd_timer: active"].join("\n") });

beforeEach(() => {
  vi.clearAllMocks(); window.localStorage.clear(); window.sessionStorage.clear();
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: { consoleAccessReviewRequired: false } });
  vi.mocked(updatesApi.saveAutoGame).mockResolvedValue({ task: { status: "succeeded" } } as never);
});

function mount() {
  render(<UpdatesPanel confirmAction={async () => true} waitForTask={async (task) => task}
    parseKeyValueText={parseKeyValueText} formatTimerStatus={(s) => s}
    commandStatusSummary={() => ({ status: "", reason: "" })} taskTechnicalDetails={() => ""}
    formatResultTitle={(s) => String(s)} formatResultMessage={(s) => String(s)} />);
}
async function settingSwitch(name: string) {
  const control = await screen.findByRole("switch", { name });
  await waitFor(() => expect(screen.getByRole("switch", { name: "Automatic Game Updates" })).toBeEnabled());
  return control;
}

test("Tank protection is automatic while Console updates remain optional", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status("Update Console:       0\nManage Regis Tanks:   0"));
  mount();
  const consoleToggle = await settingSwitch("Update the Console Too");
  expect(screen.queryByRole("switch", { name: /Regis Tanks/i })).toBeNull();
  expect(screen.getByText(/compatible updates keep them enabled/i)).toBeVisible();
  expect(consoleToggle).not.toBeChecked();
  fireEvent.click(consoleToggle);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(updatesApi.saveAutoGame).toHaveBeenCalledWith(expect.objectContaining({
    enabled: true, updateConsole: true, manageTanks: false, confirmation: "SAVE AUTO GAME UPDATES"
  })));
});

test("saved options are shown without opening a section", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status("Update Console:       1\nManage Regis Tanks:   1"));
  mount();
  await waitFor(() => expect(screen.getByRole("switch", { name: "Update the Console Too" })).toBeChecked());
  expect(screen.queryByRole("switch", { name: /Regis Tanks/i })).toBeNull();
});

test("a pending Regis Tanks restore is reported", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status(
    "Manage Regis Tanks:   1\nRegis Tanks restore:  pending (disabled for game build 2162777-0-shipping, waiting for a Dune Docker update after v1.4.52)"));
  mount();
  expect(await screen.findByText(/Regis Tanks restore: pending/)).toBeVisible();
});

test("an older Console that reports neither option leaves both off", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status(""));
  mount();
  const consoleToggle = await settingSwitch("Update the Console Too");
  expect(consoleToggle).not.toBeChecked();
  fireEvent.click(screen.getByRole("switch", { name: "Wait for an Empty Server" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(updatesApi.saveAutoGame).toHaveBeenCalledWith(expect.objectContaining({ updateConsole: false, manageTanks: false })));
});

test("the save bar appears only with changes and Discard restores the stored settings", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status(""));
  mount();
  const wait = await settingSwitch("Wait for an Empty Server");
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  fireEvent.click(wait);
  expect(screen.getByText("1 Unsaved Change")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(wait).not.toBeChecked();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(updatesApi.saveAutoGame).not.toHaveBeenCalled();
});

test("turning auto updates off waits for Save, locks the settings and drops their edits", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status(""));
  mount();
  fireEvent.click(await settingSwitch("Wait for an Empty Server"));
  fireEvent.click(screen.getByRole("switch", { name: "Automatic Game Updates" }));
  expect(updatesApi.saveAutoGame).not.toHaveBeenCalled();
  expect(screen.getByRole("switch", { name: "Install and Restart" })).toBeDisabled();
  expect(screen.getByText("1 Unsaved Change")).toBeVisible();
  expect(screen.queryByText("Active")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(updatesApi.saveAutoGame).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, waitUntilEmpty: false })));
});

test("steps that depend on applying updates are locked while it is off", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status(""));
  mount();
  fireEvent.click(await settingSwitch("Install and Restart"));
  for (const name of ["Warn Players", "Wait for an Empty Server", "Update the Console Too"]) {
    expect(screen.getByRole("switch", { name })).toBeDisabled();
  }
  expect(screen.getAllByText("Active")).toHaveLength(1);
});

test("warning times are sorted, unique and required", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status(""));
  mount();
  fireEvent.click(await settingSwitch("Warn Players"));
  const input = screen.getByRole("spinbutton", { name: "New Warning Time in Minutes" });
  const add = (value: string) => { fireEvent.change(input, { target: { value } }); fireEvent.click(screen.getByRole("button", { name: "Add Warning Time" })); };
  add("5");
  expect(screen.getByRole("alert")).toHaveTextContent("already in the list");
  add("30");
  expect(screen.getAllByRole("button", { name: /^Remove/ }).map((chip) => chip.textContent)).toEqual(["30 Min", "15 Min", "10 Min", "5 Min", "1 Min"]);
  for (const minutes of [30, 15, 10, 5, 1]) fireEvent.click(screen.getByRole("button", { name: `Remove ${minutes} min` }));
  expect(screen.getByRole("alert")).toHaveTextContent("Add at least one warning time.");
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  add("20");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(updatesApi.saveAutoGame).toHaveBeenCalledWith(expect.objectContaining({ notifyEnabled: true, notifyMinutes: "20" })));
});

test("an enabled policy without a running timer is reported and can be installed", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue({ exitCode: 0, stdout: status("").stdout.replace("systemd_timer: active", "Systemd timer: not installed") });
  mount();
  await settingSwitch("Automatic Game Updates");
  expect(screen.getByText(/update timer is not running/)).toBeVisible();
  expect(screen.queryByText("Active")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Install Timer" }));
  await waitFor(() => expect(updatesApi.saveAutoGame).toHaveBeenCalledWith(expect.objectContaining({ enabled: true })));
  expect(await screen.findByText("Timer Install Failed")).toBeVisible();
});

test("a failed save keeps the edits for another attempt", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status(""));
  vi.mocked(updatesApi.saveAutoGame).mockRejectedValue(new Error("Host timer is unavailable."));
  mount();
  const wait = await settingSwitch("Wait for an Empty Server");
  fireEvent.click(wait);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Host timer is unavailable.")).toBeVisible();
  expect(wait).toBeChecked();
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
});

test("a failed disable can be retried although the stored preference already changed", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValueOnce(status("")).mockResolvedValue({ exitCode: 0, stdout: status("").stdout.replace("Auto updates enabled: 1", "Auto updates enabled: 0") });
  mount();
  fireEvent.click(await settingSwitch("Automatic Game Updates"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("The Last Save Failed")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(updatesApi.saveAutoGame).toHaveBeenCalledTimes(2));
  expect(updatesApi.saveAutoGame).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
});

test("an active timer without a next check is reported and can be repaired", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status("WARN Auto-update timer has no future check scheduled. Save Auto Game Updates again to repair it."));
  mount();
  await settingSwitch("Automatic Game Updates");
  expect(screen.getByText("The update timer needs a repair.")).toBeVisible();
  expect(screen.queryByText("Active")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Repair Timer" }));
  await waitFor(() => expect(updatesApi.saveAutoGame).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, intervalMinutes: 10 })));
  // The host still reports a stalled timer after a successful command.
  expect(await screen.findByText("Timer Install Failed")).toBeVisible();
  expect(screen.queryByText("Auto Updates Saved Successfully")).toBeNull();
});

test("a failed settings check cannot enable default values over the stored policy", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockRejectedValueOnce(new Error("Host unavailable")).mockResolvedValue(status(""));
  mount();
  const retry = await screen.findByRole("button", { name: "Retry Status Check" });
  expect(screen.getByRole("switch", { name: "Automatic Game Updates" })).toBeDisabled();
  expect(screen.queryByText(/Off. Your server/)).toBeNull();
  fireEvent.click(retry);
  expect(await settingSwitch("Automatic Game Updates")).toBeChecked();
  expect(screen.getByLabelText("Check for Updates Every")).toHaveValue(10);
  expect(updatesApi.saveAutoGame).not.toHaveBeenCalled();
});

test("a stale readback keeps the draft and retry verifies the actual stored settings", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status(""));
  mount();
  const wait = await settingSwitch("Wait for an Empty Server");
  fireEvent.click(wait);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Auto Updates Save Failed")).toBeVisible();
  expect(wait).toBeChecked();
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status("Wait until empty: 1"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Auto Updates Saved Successfully")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

test("repair cannot silently save unrelated edits", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status("WARN Auto-update timer has no future check scheduled."));
  mount();
  fireEvent.click(await settingSwitch("Wait for an Empty Server"));
  expect(screen.queryByRole("button", { name: "Repair Timer" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(screen.getByRole("button", { name: "Repair Timer" })).toBeEnabled();
  expect(updatesApi.saveAutoGame).not.toHaveBeenCalled();
});

test("a listed interval is chosen from the list and any other stays possible through Custom", async () => {
  vi.mocked(updatesApi.autoGameStatus).mockResolvedValue(status("Check interval minutes: 30"));
  mount();
  await settingSwitch("Automatic Game Updates");
  const list = screen.getByRole("combobox", { name: "Check for Updates Every" });
  expect(list).toHaveValue("30");
  fireEvent.change(list, { target: { value: "custom" } });
  fireEvent.change(screen.getByRole("spinbutton", { name: "Check for Updates Every" }), { target: { value: "3" } });
  expect(screen.getByRole("alert")).toHaveTextContent("Enter a whole number from 5 to 1440.");
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  fireEvent.change(screen.getByRole("spinbutton", { name: "Check for Updates Every" }), { target: { value: "45" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(updatesApi.saveAutoGame).toHaveBeenCalledWith(expect.objectContaining({ intervalMinutes: 45 })));
});
