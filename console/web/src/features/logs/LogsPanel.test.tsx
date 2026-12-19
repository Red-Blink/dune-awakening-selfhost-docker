import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { logsApi } from "../../api/logs";
import { LogsPanel } from "./LogsPanel";

vi.mock("../../api/logs", () => ({ logsApi: {
  services: vi.fn().mockResolvedValue({ services: ["director", "console"] }),
  get: vi.fn(async (service: string) => ({ stdout: service === "console"
    ? '{"event":"console.request","durationMs":25}\n{"event":"memory.limit","outcome":"applied"}' : "Director log" })),
  downloadUrl: (service: string) => `/api/logs/${service}/download`
} }));
vi.mock("../../api/maps", () => ({ mapsApi: { sietchDimensions: vi.fn().mockResolvedValue({ stdout: "" }) } }));
const onError = vi.fn();
function Viewer() {
  const [service, setService] = useState("director");
  const [text, setText] = useState("");
  return <LogsPanel selectedService={service} setSelectedService={setService} text={text} setText={setText} onError={onError} />;
}

it("reads and filters Console diagnostics through the existing Logs controls", async () => {
  render(<Viewer />);
  const services = screen.getByRole("navigation", { name: "Services" });
  fireEvent.click(await within(services).findByRole("button", { name: "Console" }));
  await waitFor(() => expect(logsApi.get).toHaveBeenCalledWith("console"));
  expect(await screen.findByText(/console.request/)).toHaveTextContent("memory.limit");
  expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute("href", "/api/logs/console/download");
  fireEvent.change(screen.getByPlaceholderText("Search Logs"), { target: { value: "memory.limit" } });
  await waitFor(() => expect(screen.queryByText(/console.request/)).not.toBeInTheDocument());
  expect(screen.getByText(/memory.limit/)).toBeInTheDocument();
});

it("lists the services on the left, marks the selected one and filters the list", async () => {
  render(<Viewer />);
  const services = screen.getByRole("navigation", { name: "Services" });
  expect(await within(services).findByRole("button", { name: "Dune Director" })).toHaveAttribute("aria-current", "true");
  expect(within(services).getByRole("button", { name: "Console" })).not.toHaveAttribute("aria-current");
  expect(screen.getByText("Dune Director", { selector: ".logs-main-title strong" })).toBeVisible();
  fireEvent.change(within(services).getByRole("textbox", { name: "Filter services" }), { target: { value: "cons" } });
  expect(within(services).queryByRole("button", { name: "Dune Director" })).toBeNull();
  fireEvent.change(within(services).getByRole("textbox", { name: "Filter services" }), { target: { value: "nothing" } });
  expect(within(services).getByText("No service matches.")).toBeVisible();
});
