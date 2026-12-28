import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { VoiceRelaySection } from "./VoiceRelaySection";

vi.mock("../../api/client", () => ({ api: vi.fn(), post: vi.fn() }));
vi.mock("./VoiceBlocks", () => ({ VoiceBlocks: ({ onCount }: { onCount: (count: number) => void }) => <button onClick={() => onCount(2)}>Load blocks</button> }));
vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../server/restartQueueGuard", () => ({ runGatedRestart: vi.fn(), serviceRestartTarget: vi.fn(() => undefined) }));

import { api, post } from "../../api/client";
import { copyText } from "../../lib/clipboard";
import { runGatedRestart } from "../server/restartQueueGuard";

const mockedApi = vi.mocked(api);
const mockedPost = vi.mocked(post);
const FP = "00112233445566778899aabbccddeeff";

function status(over: Record<string, unknown> = {}) {
  return { available: true, enabled: true, running: true, state: "running", health: "healthy", port: 19790, maxRange: 10000,
    fingerprint: FP, directorRunning: true, restartNeeded: false, signedTokens: true, paused: false, tokenTtlHours: 24, battleye: false,
    stoppedReason: "", busy: "", ...over };
}

const confirmYes = () => vi.fn().mockResolvedValue(true);
const openTab = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("tab", { name }));
const switchState = () => screen.getByRole("status", { name: "Voice Relay Status" });

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  mockedApi.mockResolvedValue(status());
  vi.mocked(copyText).mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

test("shows status, settings and the identity fingerprint, and copies it", async () => {
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await waitFor(() => expect(switchState()).toHaveTextContent("Running"));
  expect(screen.getByRole("checkbox", { name: /enable voice relay/i })).toBeChecked();
  expect(screen.getByText("100 m")).toBeVisible();
  expect(screen.getByText("Signed")).toBeVisible();
  expect(screen.getByText(/starts and stops with the battlegroup/)).toBeVisible();
  expect(screen.getByText(FP)).not.toBeVisible();
  await openTab("Settings");
  expect(screen.getByText("Signed")).not.toBeVisible();
  expect(screen.getByText(FP)).toBeVisible();
  expect(screen.getByText(/Forward UDP 19790 on your router/)).toBeVisible();
  expect(screen.getByLabelText("UDP Port")).toHaveValue(19790);
  fireEvent.click(screen.getByRole("button", { name: /copy relay identity/i }));
  await waitFor(() => expect(copyText).toHaveBeenCalledWith(FP));
  // The accessible name says it was copied too, not only the visible text.
  await waitFor(() => expect(screen.getByRole("button", { name: "Relay identity copied" })).toHaveTextContent("Copied"));
});

test("Save while the relay is off says nothing was stored", async () => {
  mockedApi.mockResolvedValue(status({ enabled: false, running: false }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await openTab("Settings");
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  const note = await screen.findByText(/Not saved yet/);
  expect(note.closest("[role]")).toHaveAttribute("role", "status");
  expect(mockedPost).not.toHaveBeenCalled();
});

test("the client-file requirement is shown whether the relay is on or off", async () => {
  mockedApi.mockResolvedValue(status({ enabled: false, running: false, fingerprint: "" }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  const note = await screen.findByRole("note", { name: "Client requirement" });
  expect(note).toHaveTextContent("Players need a client file");
  expect(note).toHaveTextContent("gme-voice-shim");
  expect(note).toHaveTextContent("-nobattleye");
});

test("an installation without the relay says so and offers no controls", async () => {
  mockedApi.mockResolvedValue(status({ available: false, enabled: false, running: false, fingerprint: "" }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  expect(await screen.findByText("Not Available")).toBeVisible();
  expect(screen.getByText(/does not include the voice relay/i)).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /rotate key/i })).toBeNull();
  expect(screen.getByRole("note", { name: "Client requirement" })).toBeVisible();
  expect(screen.queryByRole("tab")).toBeNull();
});

test("turning it on asks first, mentions the client file, and sends the port and range", async () => {
  mockedApi.mockResolvedValue(status({ enabled: false, running: false, state: "", health: "", fingerprint: "" }));
  mockedPost.mockResolvedValue(status({ restartNeeded: true }));
  const confirm = confirmYes();
  render(<VoiceRelaySection confirmAction={confirm} />);
  const range = await screen.findByLabelText("Voice Range (cm)");
  fireEvent.change(range, { target: { value: "15000" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /enable voice relay/i }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/voice-relay", { enabled: true, port: 19790, maxRange: 15000 }));
  expect(confirm.mock.calls[0][0]).toMatch(/gme-voice-shim client file/);
  expect(await screen.findByText(/Restart the Director to apply/)).toBeVisible();
  expect(screen.getByText("Restart Needed")).toBeVisible();
});

test("a declined confirm changes nothing", async () => {
  mockedApi.mockResolvedValue(status({ enabled: false, running: false }));
  render(<VoiceRelaySection confirmAction={vi.fn().mockResolvedValue(false)} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /enable voice relay/i }));
  await act(async () => {});
  expect(mockedPost).not.toHaveBeenCalled();
});

test("out-of-range port or range is refused before anything is sent", async () => {
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await openTab("Settings");
  const portInput = await screen.findByLabelText("UDP Port");
  fireEvent.change(portInput, { target: { value: "80" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Enter a UDP port from 1024 to 65535/)).toBeVisible();
  fireEvent.change(portInput, { target: { value: "19790" } });
  fireEvent.change(screen.getByLabelText("Voice Range (cm)"), { target: { value: "60000" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Enter a voice range from 1000 to 50000 cm/)).toBeVisible();
  expect(mockedPost).not.toHaveBeenCalled();
});

test("Save applies new values while the relay is on", async () => {
  mockedPost.mockResolvedValue(status({ port: 19795, maxRange: 20000 }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await openTab("Settings");
  fireEvent.change(await screen.findByLabelText("UDP Port"), { target: { value: "19795" } });
  fireEvent.change(screen.getByLabelText("Voice Range (cm)"), { target: { value: "20000" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/voice-relay", { enabled: true, port: 19795, maxRange: 20000 }));
  expect(await screen.findByText("Voice relay settings saved.")).toBeVisible();
  await openTab("Status");
  expect(screen.getByText("200 m")).toBeVisible();
});

test("rotating the key needs a confirm", async () => {
  mockedPost.mockResolvedValue(status({ restartNeeded: true }));
  const declined = vi.fn().mockResolvedValue(false);
  const { unmount } = render(<VoiceRelaySection confirmAction={declined} />);
  await openTab("Settings");
  fireEvent.click(await screen.findByRole("button", { name: /rotate key/i }));
  await act(async () => {});
  expect(mockedPost).not.toHaveBeenCalled();
  unmount();
  const confirm = confirmYes();
  render(<VoiceRelaySection confirmAction={confirm} />);
  await openTab("Settings");
  fireEvent.click(await screen.findByRole("button", { name: /rotate key/i }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/voice-relay/rotate-key", { confirmed: true }));
  expect(confirm.mock.calls[0][1]).toMatchObject({ danger: true });
});

test("rotating the key keeps unsaved port and range edits", async () => {
  mockedPost.mockResolvedValue(status({ restartNeeded: true }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await openTab("Settings");
  const range = await screen.findByLabelText("Voice Range (cm)");
  fireEvent.change(range, { target: { value: "20000" } });
  fireEvent.click(screen.getByRole("button", { name: /rotate key/i }));
  await waitFor(() => expect(mockedPost).toHaveBeenCalledWith("/api/settings/voice-relay/rotate-key", { confirmed: true }));
  await act(async () => {});
  expect(screen.getByLabelText("Voice Range (cm)")).toHaveValue(20000);
});

test("the restart notice only shows when the Director needs a restart, and restarts it through the gate", async () => {
  const gate = vi.fn();
  vi.mocked(runGatedRestart).mockResolvedValue({ outcome: "dispatched", task: undefined });
  const { unmount } = render(<VoiceRelaySection confirmAction={confirmYes()} restartGate={gate} />);
  await waitFor(() => expect(switchState()).toHaveTextContent("Running"));
  expect(screen.queryByRole("button", { name: "Restart Director" })).toBeNull();
  unmount();
  mockedApi.mockResolvedValue(status({ restartNeeded: true }));
  render(<VoiceRelaySection confirmAction={confirmYes()} restartGate={gate} />);
  fireEvent.click(await screen.findByRole("button", { name: "Restart Director" }));
  await waitFor(() => expect(runGatedRestart).toHaveBeenCalledWith(expect.objectContaining({ restartGate: gate, label: "Director" })));
  expect(await screen.findByText(/Restarting the Director/)).toBeVisible();
  // No second restart while the first one is under way.
  expect(screen.getByRole("button", { name: "Restarting..." })).toBeDisabled();
});

test("the restart message clears with the notice once the Director is back", async () => {
  vi.useFakeTimers();
  vi.mocked(runGatedRestart).mockResolvedValue({ outcome: "dispatched", task: undefined });
  mockedApi.mockResolvedValue(status({ restartNeeded: true }));
  render(<VoiceRelaySection confirmAction={confirmYes()} restartGate={vi.fn()} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Restart Director" }));
  await act(async () => {});
  expect(screen.getByText(/Restarting the Director/)).toBeVisible();
  mockedApi.mockResolvedValue(status({ restartNeeded: false }));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.queryByText(/Restarting the Director/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Restart/ })).toBeNull();
});

// runGatedRestart's real order: ask, then dispatch.
function gatedRestart(response: Record<string, unknown>) {
  vi.mocked(runGatedRestart).mockImplementation(async ({ dispatch }) => {
    const sent = await dispatch({ immediate: false });
    return sent.queued ? { outcome: "queued", online: 1, state: sent.state } : { outcome: "dispatched", task: sent.task };
  });
  mockedPost.mockResolvedValue(response);
}

const task = (state: string) => ({ id: "t1", status: state, logLines: [] });

test("a failed Director restart says so and can be tried again", async () => {
  vi.useFakeTimers();
  gatedRestart({ task: task("running") });
  mockedApi.mockImplementation(async (path: string) => (path.includes("/tasks/") ? { task: task("failed") } : status({ restartNeeded: true })) as never);
  render(<VoiceRelaySection confirmAction={confirmYes()} restartGate={vi.fn()} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Restart Director" }));
  await act(async () => {});
  expect(screen.getByRole("button", { name: "Restarting..." })).toBeDisabled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText(/The Director restart failed/).closest("[role]")).toHaveAttribute("role", "alert");
  expect(screen.getByRole("button", { name: "Restart Director" })).not.toBeDisabled();
  // The message stays while the notice does.
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.getByText(/The Director restart failed/)).toBeVisible();
  // Gone once the Director has been restarted some other way.
  mockedApi.mockResolvedValue(status());
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.queryByText(/The Director restart failed/)).toBeNull();
});

test("a change made during the restart needs, and can have, another one", async () => {
  vi.useFakeTimers();
  gatedRestart({ task: task("running") });
  mockedApi.mockImplementation(async (path: string) => (path.includes("/tasks/") ? { task: task("succeeded") } : status({ restartNeeded: true })) as never);
  render(<VoiceRelaySection confirmAction={confirmYes()} restartGate={vi.fn()} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Restart Director" }));
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.queryByText(/Restarting the Director/)).toBeNull();
  expect(screen.getByRole("button", { name: "Restart Director" })).not.toBeDisabled();
});

test("a queued restart keeps the button off until it leaves the queue", async () => {
  vi.useFakeTimers();
  let entries = [{ id: "q1" }];
  gatedRestart({ queued: true, entryId: "q1" });
  mockedApi.mockImplementation(async (path: string) => (path.includes("/restart-queue") ? { state: { entries } } : status({ restartNeeded: true })) as never);
  render(<VoiceRelaySection confirmAction={confirmYes()} restartGate={vi.fn()} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Restart Director" }));
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.getByRole("button", { name: "Restart Queued" })).toBeDisabled();
  entries = []; // cancelled in Admin Tools
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.getByRole("button", { name: "Restart Director" })).not.toBeDisabled();
  expect(screen.queryByText(/Restart queued/)).toBeNull();
});

test("a paused relay isn't styled as a fault", async () => {
  mockedApi.mockResolvedValue(status({ paused: true, running: false, fingerprint: "" }));
  const { container } = render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await waitFor(() => expect(switchState()).toHaveTextContent("Paused"));
  expect(container.querySelector(".needs-attention")).toBeNull();
});

test("a failed toggle is reported next to the switch as an alert", async () => {
  mockedApi.mockResolvedValue(status({ enabled: false, running: false }));
  mockedPost.mockRejectedValue(new Error("The voice relay could not be started."));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /enable voice relay/i }));
  const message = await screen.findByText(/could not be started/i);
  expect(message.closest("[role]")).toHaveAttribute("role", "alert");
});

test("with BattlEye on, the relay can't be turned on and the section explains why", async () => {
  mockedApi.mockResolvedValue(status({ enabled: false, running: false, fingerprint: "", battleye: true, stoppedReason: "battleye" }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  const warning = await screen.findByRole("alert", { name: "BattlEye warning" });
  expect(warning).toHaveTextContent("BattlEye is not compatible with the Voice Relay.");
  expect(warning).toHaveTextContent("needs BattlEye to be disabled");
  expect(screen.getByRole("checkbox", { name: /enable voice relay/i })).toBeDisabled();
  expect(screen.getByText("The Voice Relay was stopped because BattlEye was turned on.")).toBeVisible();
});

test("BattlEye turned on while the relay runs: it says the relay stops at the next restart, and it can still be turned off", async () => {
  mockedApi.mockResolvedValue(status({ battleye: true }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  expect(await screen.findByRole("alert", { name: "BattlEye warning" })).toHaveTextContent("stops at the next battlegroup restart");
  expect(screen.getByRole("checkbox", { name: /enable voice relay/i })).not.toBeDisabled();
});

test("the server's BattlEye refusal is shown as the error", async () => {
  mockedApi.mockResolvedValue(status({ enabled: false, running: false }));
  mockedPost.mockRejectedValue(new Error("BattlEye is not compatible with the Voice Relay. Disable BattlEye in User Settings > Server Security, then restart the battlegroup, to use it."));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /enable voice relay/i }));
  expect(await screen.findByText(/BattlEye is not compatible with the Voice Relay\. Disable BattlEye/)).toBeVisible();
});

test("a stale status response cannot undo a completed toggle", async () => {
  vi.useFakeTimers();
  const off = status({ enabled: false, running: false, health: "", fingerprint: "" });
  mockedApi.mockResolvedValueOnce(off);
  let resolveOld!: (value: ReturnType<typeof status>) => void;
  mockedApi.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
  mockedPost.mockResolvedValue(status());
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  fireEvent.click(screen.getByRole("checkbox", { name: /enable voice relay/i }));
  await act(async () => {});
  await act(async () => { resolveOld(off); });
  expect(screen.getByRole("checkbox", { name: /enable voice relay/i })).toBeChecked();
  expect(within(switchState()).getByText("Running")).toBeVisible();
});

test("keeps polling, notices external stops, and stops after unmount", async () => {
  vi.useFakeTimers();
  const { unmount } = render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await act(async () => {});
  expect(switchState()).toHaveTextContent("Running");
  mockedApi.mockResolvedValue(status({ running: false, state: "exited", health: "" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(switchState()).toHaveTextContent("Stopped");
  const calls = mockedApi.mock.calls.length;
  unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(mockedApi).toHaveBeenCalledTimes(calls);
});

test("a temporary status error retries", async () => {
  vi.useFakeTimers();
  mockedApi.mockRejectedValueOnce(new Error("Connection interrupted."));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await act(async () => {});
  expect(screen.getByRole("alert")).toHaveTextContent("Retrying automatically");
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(switchState()).toHaveTextContent("Running");
});

test("the Voice Tokens tile says when tokens are unsigned or voice is paused", async () => {
  mockedApi.mockResolvedValue(status({ signedTokens: false }));
  const { unmount } = render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await waitFor(() => expect(screen.getByText("Restart Needed")).toBeVisible());
  unmount();
  mockedApi.mockResolvedValue(status({ paused: true, running: false }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await waitFor(() => expect(switchState()).toHaveTextContent("Paused"));
});

test("a stopped Director shows Director Stopped, not a restart the section can't offer", async () => {
  mockedApi.mockResolvedValue(status({ running: false, directorRunning: false, signedTokens: false, fingerprint: "" }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await waitFor(() => expect(screen.getByText("Director Stopped")).toBeVisible());
  expect(screen.queryByText("Restart Needed")).toBeNull();
  expect(screen.queryByText(/Restart the Director to apply/)).toBeNull();
});

test("the Presence tile follows the feed, and a stale one is explained", async () => {
  mockedApi.mockResolvedValue(status({ presence: "live" }));
  const { unmount } = render(<VoiceRelaySection confirmAction={confirmYes()} />);
  expect(await screen.findByText("Live")).toBeVisible();
  expect(screen.queryByText(/isn't getting player updates/)).toBeNull();
  unmount();
  mockedApi.mockResolvedValue(status({ presence: "stale" }));
  const second = render(<VoiceRelaySection confirmAction={confirmYes()} />);
  expect(await screen.findByText("Stale")).toHaveClass("voice-relay-warn");
  expect(screen.getByText(/isn't getting player updates/)).toBeVisible();
  second.unmount();
  mockedApi.mockResolvedValue(status({ presence: "stale", running: false }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await waitFor(() => expect(switchState()).toHaveTextContent("Stopped"));
  expect(screen.queryByText(/isn't getting player updates/)).toBeNull();
});

test("the relay log is fetched only while its tab is shown", async () => {
  vi.useFakeTimers();
  mockedApi.mockImplementation(async (path: string) =>
    (path.startsWith("/api/logs/") ? { stdout: "joined voiceId=\"10005\" room=\"bg_0_Survival_1\"\n" } : status()) as never);
  const logCalls = () => mockedApi.mock.calls.filter(([path]) => String(path).startsWith("/api/logs/"));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await act(async () => {});
  expect(logCalls()).toHaveLength(0);
  fireEvent.click(screen.getByRole("tab", { name: "Log" }));
  await act(async () => {});
  expect(screen.getByText(/joined voiceId="10005"/)).toBeVisible();
  expect(mockedApi).toHaveBeenCalledWith("/api/logs/voice-relay");
  expect(screen.getByRole("link", { name: /download/i })).toHaveAttribute("href", "/api/logs/voice-relay/download");
  fireEvent.click(screen.getByRole("tab", { name: "Status" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(logCalls()).toHaveLength(1);
});

test("the Log tab says the relay is off instead of fetching a log", async () => {
  mockedApi.mockResolvedValue(status({ enabled: false, running: false, fingerprint: "" }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await openTab("Log");
  expect(screen.getByText(/The relay is off/)).toBeVisible();
  expect(mockedApi.mock.calls.some(([path]) => String(path).startsWith("/api/logs/"))).toBe(false);
});

test("unsaved edits survive a look at another tab, and the last tab is remembered", async () => {
  const { unmount } = render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await openTab("Settings");
  fireEvent.change(screen.getByLabelText("UDP Port"), { target: { value: "19795" } });
  await openTab("Status");
  expect(screen.getByLabelText("UDP Port")).not.toBeVisible();
  await openTab("Settings");
  expect(screen.getByLabelText("UDP Port")).toBeVisible();
  expect(screen.getByLabelText("UDP Port")).toHaveValue(19795);
  unmount();
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  expect(await screen.findByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Settings");
});

test("turning it on with a bad port opens the Settings tab, where the error is", async () => {
  mockedApi.mockResolvedValue(status({ enabled: false, running: false }));
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  fireEvent.change(await screen.findByLabelText("UDP Port"), { target: { value: "80" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /enable voice relay/i }));
  expect(await screen.findByText(/Enter a UDP port from 1024 to 65535/)).toBeVisible();
  expect(screen.getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
  expect(mockedPost).not.toHaveBeenCalled();
});

test("warnings and the restart button show on every tab", async () => {
  mockedApi.mockResolvedValue(status({ battleye: true, restartNeeded: true, presence: "stale" }));
  render(<VoiceRelaySection confirmAction={confirmYes()} restartGate={vi.fn()} />);
  for (const name of ["Status", "Settings", "Player Notices", "Voice Blocks", "Log"]) {
    await openTab(name);
    expect(screen.getByRole("alert", { name: "BattlEye warning" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Restart Director" })).toBeVisible();
    expect(screen.getByText(/isn't getting player updates/)).toBeVisible();
  }
});

test("the Voice Blocks tab shows how many players are blocked", async () => {
  render(<VoiceRelaySection confirmAction={confirmYes()} />);
  await openTab("Voice Blocks");
  fireEvent.click(screen.getByRole("button", { name: "Load blocks" }));
  expect(screen.getByRole("tab", { name: /Voice Blocks/ })).toHaveTextContent("Voice Blocks2");
});
