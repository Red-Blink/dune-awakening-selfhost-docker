import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { logsApi } from "../../api/logs";
import { LogsPanel } from "./LogsPanel";

vi.mock("../../api/logs", () => ({ logsApi: {
  services: vi.fn().mockResolvedValue({ services: ["director", "console", "survival-1"] }),
  get: vi.fn(async (service: string) => ({ stdout: service === "console"
    ? '{"event":"console.request","durationMs":25}\n{"event":"memory.limit","outcome":"applied"}' : "[Info] Director log\n" })),
  streamUrl: (service: string) => `/api/logs/${service}/stream`,
  downloadUrl: (service: string) => `/api/logs/${service}/download`
} }));
vi.mock("../../api/maps", () => ({ mapsApi: { sietchDimensions: vi.fn().mockResolvedValue({ stdout: "" }) } }));
vi.mock("../../api/server", () => ({ serverApi: { services: vi.fn().mockResolvedValue({ stdout: "dune-director   Up 2 days\nredblink-dune-docker-console   Up 2 days" }) } }));

type Source = { url: string; onerror?: () => void; onmessage?: (event: { data: string }) => void; close: ReturnType<typeof vi.fn> };
let sources: Source[] = [];
beforeEach(() => {
  sources = [];
  vi.stubGlobal("EventSource", class { close = vi.fn(); url: string; constructor(url: string) { this.url = url; sources.push(this as unknown as Source); } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const onError = vi.fn();
function Viewer({ start = "director" }: { start?: string }) {
  const [service, setService] = useState(start);
  const [text, setText] = useState("");
  return <LogsPanel selectedService={service} setSelectedService={setService} text={text} setText={setText} onError={onError} />;
}
const send = (source: Source, line: string) => source.onmessage?.({ data: JSON.stringify({ line }) });
const messages = () => [...document.querySelectorAll(".sp-logs-line .msg")].map((node) => node.textContent);

it("reads and filters Console diagnostics through the existing Logs controls", async () => {
  render(<Viewer />);
  const services = screen.getByRole("navigation", { name: "Services" });
  fireEvent.click(await within(services).findByRole("button", { name: "Console" }));
  await waitFor(() => expect(logsApi.get).toHaveBeenCalledWith("console"));
  expect(await screen.findByText("console.request")).toBeVisible();
  expect(screen.getByText("memory.limit")).toBeVisible();
  expect(screen.getByRole("link", { name: "Download Log" })).toHaveAttribute("href", "/api/logs/console/download");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Log" }), { target: { value: "memory.limit" } });
  expect(screen.queryByText("console.request")).not.toBeInTheDocument();
  expect(screen.getByText("memory.limit")).toBeInTheDocument();
});

it("groups the services, marks the selected one, shows its container and filters the list from the menu", async () => {
  render(<Viewer />);
  const services = screen.getByRole("navigation", { name: "Services" });
  expect(await within(services).findByRole("button", { name: "Dune Director" })).toHaveAttribute("aria-current", "true");
  expect(within(services).getByRole("button", { name: "Console" })).not.toHaveAttribute("aria-current");
  expect(within(services).getByRole("heading", { name: "Maps" }).parentElement).toHaveTextContent("Hagga Basin");
  await waitFor(() => expect(within(services).getByRole("button", { name: "Hagga Basin" })).toHaveAttribute("title", "dune-server-survival-1 · Not Running"));
  expect(screen.getByRole("heading", { name: "Dune Director" }).parentElement).toHaveTextContent("dune-director");
  fireEvent.click(screen.getByRole("button", { name: "Filter Services", pressed: false }));
  fireEvent.change(within(services).getByRole("textbox", { name: "Filter services" }), { target: { value: "cons" } });
  expect(within(services).queryByRole("button", { name: "Dune Director" })).toBeNull();
  fireEvent.change(within(services).getByRole("textbox", { name: "Filter services" }), { target: { value: "nothing" } });
  expect(within(services).getByText("No service matches.")).toBeVisible();
});

it("shows only the lines of the chosen level", async () => {
  vi.mocked(logsApi.get).mockResolvedValueOnce({ stdout: "LogNet: Warning: slow client\nLogRMQ: Error: publish failed\nLogInit: ready" });
  render(<Viewer />);
  expect(await screen.findByText("slow client")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Errors1" }));
  expect(messages()).toEqual(["publish failed"]);
  fireEvent.click(screen.getByRole("tab", { name: "Info" }));
  expect(messages()).toEqual(["ready"]);
});

it("follows the log live from the start; the repeated history does not appear twice", async () => {
  render(<Viewer />);
  await screen.findByText("Director log");
  expect(screen.getByText("Live")).toBeVisible();
  expect(sources[0].url).toBe("/api/logs/director/stream");
  send(sources[0], "[Info] Director log\n");
  send(sources[0], "[Info] and more\n");
  await waitFor(() => expect(messages()).toEqual(["Director log", "and more"]));
  fireEvent.click(screen.getByRole("button", { name: "Pause Live Log" }));
  expect(sources[0].close).toHaveBeenCalled();
  expect(screen.getByText("Paused")).toBeVisible();
  expect(messages()).toEqual(["Director log", "and more"]);
  fireEvent.click(screen.getByRole("button", { name: "Resume Live Log" }));
  expect(sources).toHaveLength(2);
});

it("stops claiming to be live when the stream breaks, and closes it on unmount", async () => {
  const view = render(<Viewer />);
  await screen.findByText("Director log");
  act(() => sources[0].onerror?.());
  expect(screen.queryByText("Live")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Resume Live Log" }));
  view.unmount();
  expect(sources.at(-1)?.close).toHaveBeenCalled();
});

it("opens the next stream when a long running one ends", async () => {
  const view = render(<Viewer />);
  await screen.findByText("Director log");
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
  act(() => sources[0].onerror?.());
  expect(sources).toHaveLength(2);
  expect(screen.getByText("Live")).toBeVisible();
  view.unmount();
  vi.restoreAllMocks();
});
