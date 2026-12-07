import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mapsApi } from "../../api/maps";
import { MapsPanel } from "./MapsPanel";

// The map editors keep the facts the overview table does not show: when the
// map or Sietch last restarted and whether a Sietch has a password.

vi.mock("../../api/maps", () => ({
  mapsApi: new Proxy({} as Record<string, unknown>, {
    get: (target, prop: string) => {
      if (!target[prop]) {
        target[prop] = vi.fn().mockResolvedValue({
          stdout: "", exitCode: 0,
          rows: [], placements: [], tradeCenters: [], partitions: [], fields: [],
          partition: [], game: [], engine: [], global: [],
          capabilities: {}, values: {}, sampledAt: ""
        });
      }
      return target[prop];
    }
  })
}));
vi.mock("../../api/players", () => ({
  playersApi: {
    online: vi.fn().mockResolvedValue({ rows: [
      { partitionMap: "Survival_1", partition_id: 1 },
      { partitionMap: "Survival_1", partition_id: 31 },
      { partitionMap: "Survival_1", partition_id: 31 },
      { partitionMap: "SH_Arrakeen", partition_id: 40 }
    ] })
  }
}));
vi.mock("../../api/setup", () => ({ setupApi: new Proxy({} as Record<string, unknown>, {
  get: (target, prop: string) => {
    if (!target[prop]) target[prop] = vi.fn().mockResolvedValue({});
    return target[prop];
  }
}) }));
// runGatedRestart reads the queue status and the pending-write queues before it
// shows the dialog; none of them may reach the network from a component test.
vi.mock("../../api/server", () => ({
  serverApi: {
    restartQueue: vi.fn().mockResolvedValue(null),
    restart: vi.fn().mockResolvedValue({}),
    restartHistory: vi.fn().mockResolvedValue({ lastBattlegroupRestart: null, rows: [
      { scope: "map", result: "Succeeded", map: "Survival_1", partitionId: "31", finishedAt: "2026-12-01T10:30:00Z" }
    ] })
  }
}));
vi.mock("../../api/bases", () => ({ basesApi: new Proxy({} as Record<string, unknown>, {
  get: (target, prop: string) => {
    if (!target[prop]) target[prop] = vi.fn().mockResolvedValue(null);
    return target[prop];
  }
}) }));
vi.mock("../../api/vehicles", () => ({ vehiclesApi: new Proxy({} as Record<string, unknown>, {
  get: (target, prop: string) => {
    if (!target[prop]) target[prop] = vi.fn().mockResolvedValue(null);
    return target[prop];
  }
}) }));
vi.mock("../../lib/usePendingRefills", () => ({
  usePendingRefills: () => ({ pending: null, refresh: () => {} }),
  usePendingQueues: () => ({
    fuel: { pending: null, refresh: () => {} },
    water: { pending: null, refresh: () => {} },
    deletes: { pending: null, refresh: () => {} },
    vehicleDeletes: { pending: null, refresh: () => {} },
    permissions: { pending: null, refresh: () => {} }
  }),
  pendingRefillCountForMap: () => 0,
  pendingRefillCountForPartition: () => 0,
  vehicleDeleteCountForMap: () => 0,
  vehicleDeleteCountForPartition: () => 0,
  childAccessPieceCountForMap: () => 0,
  childAccessPieceCountForPartition: () => 0
}));

const TABLE = [
  "DIMENSION  DISPLAY NAME                     PASSWORD",
  "0          Hagga Basin                      (unset)",
  "1          Sietch Abbir                     (set)"
].join("\n");

it("shows Last Restart and the Sietch password state in the map editors", async () => {
  localStorage.removeItem("arrakis.mapsTab");
  localStorage.setItem("arrakis.mapsOpenGroups", JSON.stringify(["core"]));
  const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
  api.memory.mockResolvedValue({ stdout: "" });
  api.liveMemory.mockResolvedValue({ rows: [] });
  api.status.mockResolvedValue({
    maps: { stdout: JSON.stringify({ maps: [{ map: "Survival_1", status: "Ready", mode: "Core Map", memory: "12 GB" }] }) },
    services: { stdout: "1 | Survival_1 | 0 | Hagga Basin | survival-1 | 7781 | 7891 | t | t\n31 | Survival_1 | 1 | Sietch Abbir | survival-1-31 | 7782 | 7892 | t | t" },
    readiness: { stdout: "" }
  });
  api.sietchDimensions.mockImplementation((_map?: string, ids?: boolean) => Promise.resolve({ stdout: ids ? "1\n31\n" : TABLE, exitCode: 0 }));
  render(<MapsPanel onError={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} confirmSettingsRestart={vi.fn().mockResolvedValue("immediate")}
    waitForTaskWithUpdates={vi.fn()} taskTechnicalDetails={vi.fn().mockReturnValue("")} restartGate={vi.fn().mockResolvedValue("immediate")} />);
  // The fact tiles only, not the editor's own Password field.
  const fact = (editor: HTMLElement, label: string) => [...editor.querySelectorAll(".key-value-item")].find((item) => item.querySelector("span")?.textContent === label) as HTMLElement;
  const rows = () => [...document.querySelectorAll("tr")] as HTMLElement[];
  await waitFor(() => expect(rows().some((row) => row.classList.contains("sietch-child-row") && row.textContent?.includes("Sietch Abbir"))).toBe(true));

  // Hagga Basin's primary Sietch: no restart recorded, no password.
  const hagga = rows().find((row) => !row.classList.contains("sietch-child-row") && !row.classList.contains("maps-group-row") && row.textContent?.includes("Survival_1")) as HTMLElement;
  fireEvent.click(within(hagga).getByRole("button", { name: "Edit" }));
  let editor = document.querySelector(".inline-edit-panel") as HTMLElement;
  expect(fact(editor, "Last Restart")).toHaveTextContent("Not Recorded Yet");
  expect(fact(editor, "Password")).toHaveTextContent("Not Set");
  fireEvent.click(within(hagga).getByRole("button", { name: "Close" }));

  // Sietch Abbir: the recorded restart of partition 31 and a set password.
  const abbir = rows().find((row) => row.classList.contains("sietch-child-row") && row.textContent?.includes("Sietch Abbir")) as HTMLElement;
  fireEvent.click(within(abbir).getByRole("button", { name: "Edit" }));
  editor = document.querySelector(".inline-edit-panel") as HTMLElement;
  const restarted = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date("2026-12-01T10:30:00Z"));
  await waitFor(() => expect(fact(editor, "Last Restart")).toHaveTextContent(restarted));
  expect(fact(editor, "Password")).toHaveTextContent(/^PasswordSet$/);
});
