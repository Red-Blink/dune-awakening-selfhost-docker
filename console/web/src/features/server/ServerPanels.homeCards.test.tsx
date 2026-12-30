import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HomePanel,
  formatFreshness,
  homeNeedsWarmRefresh,
  heroReadsGreen,
  homeOverallBadge,
  homeOverallHeading,
  homeStateDotTone,
  isStatusSampleStale,
  STALE_SAMPLE_AGE_MS,
  isHomeActionComplete,
  performanceCardStatus,
  performanceTrackTone,
  type HomeLoadResult
} from "./ServerPanels";
import { READY_READINESS, statusText } from "./homeStatusFixtures";
import { normalizeStatus } from "../../lib/display";

// The panel polls performance every 3s and the Funcom token every 10s on mount.
// Neither is what these tests are about, so both are stubbed; `performance`
// is re-pointed per test to drive the utilisation thresholds.
const performanceMock = vi.fn();
const checkFuncomTokenMock = vi.fn();

vi.mock("../../api/server", () => ({
  serverApi: {
    performance: () => performanceMock(),
    checkFuncomToken: (since: string) => checkFuncomTokenMock(since),
    start: vi.fn(),
    stop: vi.fn(),
    restart: vi.fn(),
    status: vi.fn(),
    readiness: vi.fn(),
    restartQueue: vi.fn(),
    restartHistory: vi.fn().mockResolvedValue({ rows: [], lastBattlegroupRestart: null })
  }
}));

// The pending-queue hooks each hit their own endpoint on mount; the refill note
// they feed is not under test here.
vi.mock("../../lib/usePendingRefills", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/usePendingRefills")>();
  return {
    ...actual,
    usePendingQueues: () => ({
      fuel: { pending: null },
      water: { pending: null },
      deletes: { pending: null },
      vehicleDeletes: { pending: null },
      permissions: { pending: null }
    })
  };
});

const STATUS_TEXT = [
  "Title: Kovalt",
  "Region: EU",
  "Mode: public",
  "Server IP: 10.0.0.4",
  "Battlegroup: bg-12345",
  "Population: 14"
].join("\n");

function snapshot(cpu: number | null, memoryPercent: number | null, diskPercent: number | null) {
  return {
    cpuPercent: cpu,
    memory: { usedBytes: 8e9, totalBytes: 16e9, availableBytes: 8e9, percent: memoryPercent },
    disk: { usedBytes: 4e11, totalBytes: 5e11, freeBytes: 1e11, percent: diskPercent },
    uptimeSeconds: 561600,
    uptime: "6d 12h 00m",
    sampledAt: new Date(0).toISOString()
  };
}

function loadResult(overrides: Partial<HomeLoadResult> = {}): HomeLoadResult {
  return {
    statusLoaded: true,
    readinessLoaded: true,
    statusError: "",
    readinessError: "",
    statusText: STATUS_TEXT,
    readinessText: "READY: all checks passed",
    sampledAtMs: Date.now(),
    ...overrides
  };
}

// The performance readings live in the CPU tile. The server details are already visible.
function openDetails() {
  const tile = screen.queryByRole("button", { name: "Open CPU Load" });
  if (tile) fireEvent.click(tile);
}

const openReadiness = () => fireEvent.click(screen.getByRole("button", { name: "Open Readiness" }));
function renderReadiness(props: Parameters<typeof renderHome>[0] = {}) {
  const view = renderHome(props);
  openReadiness();
  return view;
}
function pressRefresh() {
  fireEvent.click(screen.getByRole("button", { name: "Refresh Status" }));
}

function renderHome(props: Partial<Parameters<typeof HomePanel>[0]> = {}) {
  const onLoad = props.onLoad || vi.fn().mockResolvedValue(loadResult());
  const view = {
    onLoad,
    ...render(<HomePanel
      status={STATUS_TEXT}
      readiness="READY: all checks passed"
      taskResult={null}
      setTaskResult={vi.fn()}
      funcomTokenResult={null}
      setFuncomTokenResult={vi.fn()}
      runningAction=""
      restartStartObserved={false}
      setRunningAction={vi.fn()}
      onLoad={onLoad}
      confirmAction={vi.fn().mockResolvedValue(true)}
      restartGate={vi.fn()}
      {...props}
    />)
  };
  openDetails();
  return view;
}

// Find the .status-card whose title cell holds this label.
function card(label: string) {
  const title = screen.getAllByText(label).find((node) => node.closest(".home-perf-label"));
  const found = title?.closest(".home-perf-row");
  if (!found) throw new Error(`no performance row for ${label}`);
  return found as HTMLElement;
}

// App owns sampledAtMs so it outlives HomePanel unmounting on a tab switch.
// This mirrors that, which is the only way to exercise the remount behaviour.
function renderStateful(props: Partial<Parameters<typeof HomePanel>[0]> = {}) {
  let setLoad: (fn: Parameters<typeof HomePanel>[0]["onLoad"]) => void = () => undefined;
  let setMounted: (value: boolean) => void = () => undefined;

  function Harness() {
    const [sampledAtMs, setSampledAtMs] = useState(0);
    const [mounted, setMountedState] = useState(true);
    const [load, setLoadState] = useState(() => props.onLoad || vi.fn().mockResolvedValue(loadResult()));
    setLoad = (fn) => act(() => setLoadState(() => fn));
    setMounted = (value) => act(() => setMountedState(value));
    if (!mounted) return <div />;
    return <HomePanel
      status={STATUS_TEXT}
      readiness="READY: all checks passed"
      taskResult={null}
      setTaskResult={vi.fn()}
      funcomTokenResult={null}
      setFuncomTokenResult={vi.fn()}
      runningAction=""
      restartStartObserved={false}
      setRunningAction={vi.fn()}
      confirmAction={vi.fn().mockResolvedValue(true)}
      restartGate={vi.fn()}
      {...props}
      onLoad={load}
      sampledAtMs={sampledAtMs}
      setSampledAtMs={setSampledAtMs}
    />;
  }

  const view = render(<Harness />);
  openDetails();
  return {
    ...view,
    leaveHome: () => setMounted(false),
    enterHome: () => { setMounted(true); openDetails(); },
    rerenderWithLoad: (fn: Parameters<typeof HomePanel>[0]["onLoad"]) => setLoad(fn)
  };
}

beforeEach(() => {
  performanceMock.mockResolvedValue(snapshot(30, 40, 50));
  checkFuncomTokenMock.mockResolvedValue({ ok: true, mismatch: false, checkedSince: "10m" });
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("performanceCardStatus", () => {
  // Before this the badge was `performance ? "OK" : "INFO"`, so a disk at 96%
  // showed the same green pill as one at 4% and the band could never report a
  // problem at all.
  it("grades a reading against its own value, not merely whether a sample arrived", () => {
    expect(performanceCardStatus(30, true)).toBe("OK");
    expect(performanceCardStatus(74.9, true)).toBe("OK");
    expect(performanceCardStatus(75, true)).toBe("WARN");
    expect(performanceCardStatus(90, true)).toBe("WARN");
    expect(performanceCardStatus(90.1, true)).toBe("CRIT");
    expect(performanceCardStatus(96.7, true)).toBe("CRIT");
  });

  // The API returns null routinely, not exceptionally -- cpuPercent is null on
  // the first sample after every API start, because it needs two samples for a
  // delta. Reporting that as OK is the exact failure this function exists to
  // prevent, and the card literal used to collapse it to 0 before this guard.
  it("reports INFO for a missing or nonsensical reading, never OK", () => {
    expect(performanceCardStatus(30, false)).toBe("INFO");
    expect(performanceCardStatus(null, true)).toBe("INFO");
    expect(performanceCardStatus(null, false)).toBe("INFO");
    expect(performanceCardStatus(Number.NaN, true)).toBe("INFO");
    expect(performanceCardStatus(-5, true)).toBe("INFO");
  });

  it("moves the bar tone with the badge so the two cannot disagree", () => {
    expect(performanceTrackTone(30, true)).toBe("");
    expect(performanceTrackTone(85, true)).toBe("metric-track-warn");
    expect(performanceTrackTone(95, true)).toBe("metric-track-fail");
  });
});

describe("homeOverallHeading", () => {
  it("passes ordinary readings through", () => {
    expect(homeOverallHeading("Stopped")).toBe("Stopped");
    expect(homeOverallHeading("Starting")).toBe("Starting");
    expect(homeOverallHeading("Needs Review")).toBe("Needs Review");
    expect(homeOverallHeading(undefined)).toBe("Unknown");
  });

  // summarizeHomeStatus yields "Restarting Battlegroup" mid-restart, which
  // under the "Battlegroup Status:" prefix would say Battlegroup twice.
  it("drops the redundant word the heading prefix already supplies", () => {
    expect(homeOverallHeading("Restarting Battlegroup")).toBe("Restarting");
  });

  // isHomeActionComplete matches the summary value with /^OK$/, so the rename
  // has to stay in the render layer. This pins that it is display-only.
  it("reads a healthy battlegroup as Ready rather than OK", () => {
    expect(homeOverallHeading("OK")).toBe("Ready");
    expect(homeOverallHeading("ok")).toBe("Ready");
  });
});

describe("homeOverallBadge", () => {
  it("keeps the readings that were already correct", () => {
    expect(normalizeStatus(homeOverallBadge("OK"))).toBe("pass");
    expect(normalizeStatus(homeOverallBadge("Stopped"))).toBe("warn");
    expect(normalizeStatus(homeOverallBadge("Starting"))).toBe("warn");
    expect(normalizeStatus(homeOverallBadge("Stopping"))).toBe("warn");
    expect(normalizeStatus(homeOverallBadge("Restarting Battlegroup"))).toBe("warn");
    expect(normalizeStatus(homeOverallBadge("Unknown"))).toBe("info");
    expect(normalizeStatus(homeOverallBadge("Checking"))).toBe("info");
  });

  // "Readiness checked" is only ever the label for a readiness run that did
  // not pass -- a passing one reads "OK". inferStatus matched the word
  // "checked" against its pass list, so the dot went green at the exact moment
  // readiness had failed.
  it("does not report a failed readiness check as healthy", () => {
    expect(normalizeStatus(homeOverallBadge("Readiness checked"))).toBe("warn");
  });

  // Previously fell through to Info, the same neutral grey as "Unknown", so a
  // flagged subsystem looked identical to nothing being known yet.
  it("distinguishes a flagged subsystem from an unknown state", () => {
    expect(normalizeStatus(homeOverallBadge("Needs Review"))).toBe("warn");
    expect(normalizeStatus(homeOverallBadge("Needs Review"))).not.toBe(normalizeStatus(homeOverallBadge("Unknown")));
  });

  // Reachable as a hero value only since applyHeroHealthFloor mirrors the worst
  // row up. inferStatus matches none of its keywords, so the badge read
  // "Unknown" -- indistinguishable from "no reading yet" for a rejected Funcom
  // credential, which is the most actionable state Home can report.
  it("badges a rejected Funcom token as a failure, not as no-reading-yet", () => {
    expect(normalizeStatus(homeOverallBadge("Token Mismatch Detected"))).toBe("fail");
    expect(normalizeStatus(homeOverallBadge("Token Mismatch Detected"))).not.toBe(normalizeStatus(homeOverallBadge("Unknown")));
  });

  // The gate can only downgrade, so heroReadsGreen must not start treating this
  // as green -- and the dot must stay red whether or not the row is present.
  it("keeps a token mismatch out of the green path", () => {
    expect(heroReadsGreen("Token Mismatch Detected")).toBe(false);
    expect(homeStateDotTone("Token Mismatch Detected", [])).not.toBe("ok");
  });
});

describe("homeStateDotTone", () => {
  const healthy = [{ status: "Ready" }, { status: "Ready" }];
  const failed = [{ status: "Ready" }, { status: "FAILED" }];

  it("separates in-motion states from the ones that need a human", () => {
    // All four of these were the same amber as "Needs Review" before.
    expect(homeStateDotTone("Starting", healthy)).toBe("motion");
    expect(homeStateDotTone("Stopping", healthy)).toBe("motion");
    expect(homeStateDotTone("Restarting Battlegroup", healthy)).toBe("motion");
    expect(homeStateDotTone("Needs Review", healthy)).toBe("attention");
    expect(homeStateDotTone("Readiness checked", healthy)).toBe("attention");
  });

  it("reports a stopped battlegroup at full severity", () => {
    expect(homeStateDotTone("Stopped", healthy)).toBe("failed");
  });

  it("distinguishes having no reading from having a bad one", () => {
    expect(homeStateDotTone("Checking", healthy)).toBe("loading");
    expect(homeStateDotTone("Unknown", healthy)).toBe("nodata");
    expect(homeStateDotTone("Status loaded", healthy)).toBe("nodata");
    expect(homeStateDotTone("", healthy)).toBe("attention");
  });

  it("stays green only when nothing is wrong", () => {
    expect(homeStateDotTone("OK", healthy)).toBe("ok");
  });

  // summarizeHomeStatus's token-mismatch branch overrides its own ready
  // override, so "OK" can be reported while Funcom/FLS is FAILED right beside
  // it. The dot has to reflect the worst thing on screen, not just the word.
  it("escalates past the heading word when a subsystem has failed", () => {
    expect(homeStateDotTone("OK", failed)).toBe("failed");
    expect(homeStateDotTone("Needs Review", failed)).toBe("failed");
  });

  // A stop or restart takes the subsystems down on purpose; going red there
  // would cry wolf on an action the operator just triggered.
  it("does not escalate mid-action, when subsystems are down on purpose", () => {
    expect(homeStateDotTone("Restarting Battlegroup", failed)).toBe("motion");
    expect(homeStateDotTone("Stopping", failed)).toBe("motion");
  });

  // Stopped is already the top severity, so a failed subsystem cannot make it
  // worse -- but it must not downgrade it either.
  it("keeps a stopped battlegroup at failed regardless of subsystem state", () => {
    expect(homeStateDotTone("Stopped", failed)).toBe("failed");
  });
});

describe("formatFreshness", () => {
  it("counts seconds, then minutes, then hours", () => {
    const base = 1_000_000;
    expect(formatFreshness(base, base + 8_000)).toBe("8s ago");
    expect(formatFreshness(base, base + 59_000)).toBe("59s ago");
    expect(formatFreshness(base, base + 61_000)).toBe("1m ago");
    expect(formatFreshness(base, base + 3_600_000)).toBe("1h 0m ago");
    expect(formatFreshness(base, base + 5_400_000)).toBe("1h 30m ago");
  });

  it("renders nothing before the first successful load", () => {
    expect(formatFreshness(0, 1_000_000)).toBe("");
  });
});

describe("HomePanel performance block", () => {
  it("badges each utilisation row from its own reading", async () => {
    performanceMock.mockResolvedValue(snapshot(30, 85, 95));
    renderHome();
    await waitFor(() => expect(within(card("CPU Usage")).getByText("OK")).toBeTruthy());
    expect(within(card("Memory")).getByText("WARN")).toBeTruthy();
    expect(within(card("Disk")).getByText("CRIT").className).toContain("badge-fail");
    expect(within(card("Disk")).queryByText("FAILED")).toBeNull();
  });

  it("tones the meter bar to match", async () => {
    performanceMock.mockResolvedValue(snapshot(30, 85, 95));
    renderHome();
    await waitFor(() => expect(card("Disk").querySelector(".metric-track span")).toBeTruthy());
    expect(card("CPU Usage").querySelector(".metric-track span")?.className).toBe("");
    expect(card("Memory").querySelector(".metric-track span")?.className).toBe("metric-track-warn");
    expect(card("Disk").querySelector(".metric-track span")?.className).toBe("metric-track-fail");
  });

  it("gives Uptime no badge or bar at all -- it is not a utilisation figure", async () => {
    renderHome();
    // Wait for the loaded state specifically: an absent badge is also true before
    // the snapshot arrives, so waiting on the card merely existing would let this
    // pass without ever exercising the case where a badge could wrongly appear.
    await waitFor(() => expect(card("CPU Usage").textContent).toContain("30.0%"));
    expect(card("Uptime").querySelector(".badge")).toBeNull();
    expect(card("Uptime").querySelector(".metric-track")).toBeNull();
  });

  // Regression: the card literal read `performance?.cpuPercent ?? 0`, which
  // collapsed a null reading to 0 before performanceCardStatus could see it,
  // so an unmeasured CPU rendered a green OK pill beside the text "Sampling...".
  it("does not badge an unmeasured metric as OK", async () => {
    performanceMock.mockResolvedValue(snapshot(null, 40, 50));
    renderHome();
    // Wait on a value that ONLY exists once the snapshot has resolved. "Sampling..."
    // is not one: the CPU card shows it both when the whole snapshot is still null
    // and when only cpuPercent is, so waiting on it passes on first paint and the
    // assertions below then race an unloaded panel.
    await waitFor(() => expect(card("Memory").textContent).toContain("40.0%"));
    expect(card("CPU Usage").textContent).toContain("Sampling");
    expect(within(card("CPU Usage")).getByText("INFO")).toBeTruthy();
    expect(within(card("CPU Usage")).queryByText("OK")).toBeNull();
    // No bar either -- a 0%-wide track would read as "measured, and idle".
    expect(card("CPU Usage").querySelector(".metric-track")).toBeNull();
    // The metrics that did report still grade normally.
    expect(within(card("Memory")).getByText("OK")).toBeTruthy();
  });
});

describe("HomePanel server identity", () => {
  it("leads with the overall verdict as the hero heading", async () => {
    const { container } = renderHome();
    await waitFor(() => expect(document.querySelector(".sp-home-title")).toBeTruthy());
    // One sentence made of the server's own name and its state, and the page's only h1.
    expect(document.querySelector(".sp-home-title")?.textContent).toBe("Kovalt Is Ready");
    expect(document.querySelector(".sp-home-title > span:last-child")?.textContent).toBe("Is Ready");
    expect(document.querySelectorAll("h1")).toHaveLength(1);
  });

  it("summarises the identity values on one line under the state", async () => {
    const { container } = renderHome();
    await waitFor(() => expect(document.querySelector(".home-hero-identity")).toBeTruthy());
    const line = document.querySelector(".home-hero-identity")?.textContent || "";
    expect(line).toContain("Kovalt");
    expect(line).toContain("EU");
    expect(line).toContain("Public");
    expect(line).toContain("14 Online");
  });

  // The Server Identity band was the only renderer of Population's WARN, so
  // folding population into the plain summary string dropped the signal that
  // the count could not be read.
  it("marks an unreadable player count instead of printing it as fact", async () => {
    const status = "Title: Kovalt\nPopulation: 14 / ?";
    const { container } = renderHome({ status, onLoad: vi.fn().mockResolvedValue(loadResult({ statusText: status })) });
    await waitFor(() => expect(document.querySelector(".home-hero-identity")).toBeTruthy());
    const warn = document.querySelector(".home-population-warn");
    expect(warn).not.toBeNull();
    expect(warn?.textContent).toContain("?");
  });

  it("shows zero players and capacity with a capitalized Online label", async () => {
    const status = "Title: Kovalt\nPopulation: 0/60";
    const { container } = renderHome({ status, onLoad: vi.fn().mockResolvedValue(loadResult({ statusText: status })) });
    await waitFor(() => expect(document.querySelector(".home-hero-identity")).toBeTruthy());
    expect(document.querySelector(".home-population-warn")).toBeNull();
    expect(document.querySelector(".home-hero-identity")?.textContent).toContain("0/60 Online");
  });

  // The Performance block carries Uptime on its own row; the hero line said it
  // a second time.
  it("leaves uptime to the Performance block", async () => {
    const { container } = renderHome();
    // The uptime value comes from the performance snapshot, so wait for that --
    // the identity line renders straight from props and is present before it.
    await waitFor(() => expect(card("Uptime").textContent).toContain("6d 12h 00m"));
    expect(document.querySelector(".home-hero-identity")?.textContent).not.toContain("6d 12h 00m");
  });

  it("carries Server IP and Battlegroup as labelled reference values in the hero", async () => {
    const { container } = renderHome();
    await waitFor(() => expect(document.querySelector(".sp-home-hero .sp-facts")).toHaveTextContent("Not Recorded Yet"));
    const pairs = Array.from(document.querySelectorAll(".sp-home-hero .sp-facts > div")).map((node) => [
      node.querySelector("dt")?.textContent,
      node.querySelector("dd")?.textContent
    ]);
    expect(pairs).toEqual([["Server IP", "10.0.0.4"], ["Battlegroup", "bg-12345"], ["Last Battlegroup Restart", "Not Recorded Yet"]]);
  });

  // These two are now the only place those values appear, so an absent one has
  // to read "Unknown" rather than silently vanish from the panel.
  it("still names Server IP and Battlegroup when the status text omits them", async () => {
    const onLoad = vi.fn().mockResolvedValue(loadResult({ statusText: "Title: Kovalt" }));
    const { container } = renderHome({ status: "Title: Kovalt", onLoad });
    await waitFor(() => expect(container.querySelector(".sp-home-hero .sp-facts")).toHaveTextContent("Not Recorded Yet"));
    const pairs = Array.from(document.querySelectorAll(".sp-home-hero .sp-facts > div")).map((node) => [
      node.querySelector("dt")?.textContent,
      node.querySelector("dd")?.textContent
    ]);
    expect(pairs).toEqual([["Server IP", "Unknown"], ["Battlegroup", "Unknown"], ["Last Battlegroup Restart", "Not Recorded Yet"]]);
  });

  // The Server Identity band repeated Title/Region/Mode/Population, which the
  // hero summary line already carries. Only the performance cards remain.
  it("no longer renders a Server Identity band", async () => {
    const { container } = renderHome();
    await waitFor(() => expect(document.querySelector(".sp-home-hero .sp-facts")).toBeTruthy());
    expect(document.querySelector(".home-health")).toBeNull();
    expect(screen.queryByText("Server Identity")).toBeNull();
    const cardLabels = Array.from(document.querySelectorAll(".home-perf-label")).map((node) => node.textContent);
    expect(cardLabels).toEqual(["CPU Usage", "Memory", "Disk", "Uptime"]);
  });

  it("states each identity value exactly once", async () => {
    const { container } = renderHome();
    await waitFor(() => expect(document.querySelector(".sp-home-hero .sp-facts")).toBeTruthy());
    const text = document.querySelector(".sp-home-hero")?.textContent || "";
    for (const value of ["Kovalt", "10.0.0.4", "bg-12345"]) {
      expect(text.split(value).length - 1).toBe(1);
    }
  });
});

describe("HomePanel subsystem rows", () => {
  const SUBSYSTEMS = ["Database", "Messaging", "Battlegroup Services", "Game Servers", "Funcom/FLS"];

  it("updates both the header and FLS count for a transient token mismatch despite a cached all-ready snapshot", async () => {
    vi.useFakeTimers();
    const snapshot = statusText();
    checkFuncomTokenMock.mockResolvedValue({ ok: false, mismatch: true, details: "Invalid Authorization to manage SelfHosted Battlegroup", checkedSince: "10m" });
    const props = {
      status: snapshot, readiness: READY_READINESS, taskResult: null, setTaskResult: vi.fn(),
      runningAction: "" as const, restartStartObserved: false, setRunningAction: vi.fn(),
      onLoad: vi.fn().mockResolvedValue(loadResult({ statusText: snapshot, readinessText: READY_READINESS })),
      confirmAction: vi.fn(), restartGate: vi.fn()
    };
    function TokenProbeHome() {
      const [result, setResult] = useState<Parameters<typeof HomePanel>[0]["funcomTokenResult"]>(null);
      return <HomePanel {...props} funcomTokenResult={result} setFuncomTokenResult={setResult} />;
    }
    const view = await act(async () => render(<TokenProbeHome />));
    openReadiness();
    const fls = within(document.querySelector<HTMLElement>(".home-subsystems")!).getByText("Funcom/FLS").closest(".home-subsystem-row") as HTMLElement;
    expect(document.querySelector(".sp-home-title > span:last-child")).toHaveTextContent("Token Mismatch Detected");
    expect(within(fls).getByText("3 of 4")).toBeVisible();
    expect(within(fls).queryByText("4 of 4")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Funcom/FLS details" }));
    const detail = document.getElementById("home-detail-fls")!;
    expect(within(detail).getByText("Token Mismatch Detected")).toHaveClass("bad");
    const heartbeat = within(detail).getByText("Director heartbeat").closest(".home-detail-row")!;
    expect(within(heartbeat as HTMLElement).queryByText("OK")).toBeNull();

    checkFuncomTokenMock.mockResolvedValue({ ok: true, mismatch: false, checkedSince: "10m" });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(document.querySelector(".sp-home-title > span:last-child")).toHaveTextContent("Ready");
    expect(within(fls).getByText("4 of 4")).toBeVisible();
    expect(within(fls).queryByText("3 of 4")).toBeNull();
    expect(within(detail).queryByText("Token Mismatch Detected")).toBeNull();
    expect(within(heartbeat as HTMLElement).getByText("OK")).toHaveClass("good");
  });

  it("lists every readiness subsystem", async () => {
    const { container } = renderReadiness();
    await waitFor(() => expect(document.querySelectorAll(".home-subsystems .home-subsystem-row").length).toBe(5));
    const labels = Array.from(document.querySelectorAll(".home-subsystems .home-subsystem-label")).map((node) => node.textContent);
    expect(labels).toEqual(SUBSYSTEMS);
  });

  it("routes an unhealthy subsystem to the tab that can fix it", async () => {
    const onNavigate = vi.fn();
    const { container } = renderReadiness({ onNavigate });
    await waitFor(() => expect(document.querySelectorAll(".home-subsystems .home-subsystem-button").length).toBe(5));
    const rowFor = (label: string) => {
      const node = Array.from(document.querySelectorAll(".home-subsystem-label")).find((item) => item.textContent === label);
      return node?.closest("button") as HTMLButtonElement;
    };
    // Every row lands on Server Control: these report health, and that is where
    // health is diagnosed. Database deliberately included -- the Database tab is
    // for data, not for whether Postgres is up.
    for (const label of ["Database", "Messaging", "Battlegroup Services", "Game Servers", "Funcom/FLS"]) {
      onNavigate.mockClear();
      rowFor(label).click();
      expect(onNavigate, `${label} should route to Server Control`).toHaveBeenCalledWith("Server Control");
    }
  });

  it("renders plain rows, not buttons to nowhere, when no navigation is wired", async () => {
    const { container } = renderReadiness();
    await waitFor(() => expect(document.querySelectorAll(".home-subsystems .home-subsystem-row").length).toBe(5));
    expect(document.querySelectorAll(".home-subsystems .home-subsystem-button").length).toBe(0);
    expect(document.querySelectorAll(".home-subsystems .home-subsystem-static").length).toBe(5);
  });
});

describe("HomePanel status freshness", () => {
  it("clears a transient fetch error after a successful background poll", async () => {
    vi.useFakeTimers();
    const failed = loadResult({ statusLoaded: false, readinessLoaded: false, statusError: "Failed to fetch", sampledAtMs: 0 });
    const onLoad = vi.fn()
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(failed)
      .mockImplementation(async () => loadResult({ sampledAtMs: Date.now() }));
    const { container } = renderStateful({ onLoad });
    await act(async () => {});
    expect(screen.getByText("Failed to fetch")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(screen.getByText("Failed to fetch")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(onLoad.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("Failed to fetch")).toBeNull();
    expect(document.querySelector(".home-freshness")?.textContent).toMatch(/^Updated /);
  });
  it("dates the values from the sample once a load succeeds", async () => {
    const { container } = renderStateful();
    await waitFor(() => expect(document.querySelector(".home-freshness")).toBeTruthy());
    expect(document.querySelector(".home-freshness")?.textContent).toMatch(/^Updated \d+s ago$/);
    expect(document.querySelector(".home-freshness.stale")).toBeNull();
  });

  // The API caches status for ~15s, so a cache hit carries an older sampledAt.
  // Dating the fetch instead would make a 12s-old snapshot claim to be current.
  it("reports the age of the sample, not of the fetch", async () => {
    // Rendering a busy dashboard can take a second. Hold the sampling clock steady.
    vi.useFakeTimers({ toFake: ["Date"] });
    const sampledAtMs = Date.now() - 12_000;
    const { container } = renderStateful({ onLoad: vi.fn().mockResolvedValue(loadResult({ sampledAtMs })) });
    await waitFor(() => expect(container.querySelector(".home-freshness")?.textContent).toBe("Updated 12s ago"));
  });

  // No failed poll anywhere in this test: age alone is the signal now, which is
  // what makes it survive a remount and a hidden tab.
  it("warns on a sample older than the threshold with no failed poll", async () => {
    const sampledAtMs = Date.now() - (STALE_SAMPLE_AGE_MS + 5_000);
    const { container } = renderStateful({ onLoad: vi.fn().mockResolvedValue(loadResult({ sampledAtMs })) });
    await waitFor(() => expect(document.querySelector(".home-freshness.stale")).toBeTruthy());
    expect(document.querySelector(".home-freshness")?.textContent).toMatch(/^Status may be stale/);
    // The last good values stay on screen -- the point is to date them, not
    // blank the panel.
    expect(document.querySelector(".home-hero-identity")?.textContent).toContain("Kovalt");
    expect(document.querySelector(".sp-home-hero .sp-facts")?.textContent).toContain("10.0.0.4");
  });

  // The assertion that actually pins the fix: with the old component-state
  // counter both the age and the warning reset to zero on every remount, so
  // leaving Home during an outage and coming back hid the problem.
  it("keeps the age and the warning across leaving Home and coming back", async () => {
    const sampledAtMs = Date.now() - (STALE_SAMPLE_AGE_MS + 5_000);
    const onLoad = vi.fn().mockResolvedValue(loadResult({ sampledAtMs }));
    const view = renderStateful({ onLoad });
    await waitFor(() => expect(document.querySelector(".home-freshness.stale")).toBeTruthy());

    view.leaveHome();
    expect(document.querySelector(".home-freshness")).toBeNull();

    view.enterHome();
    // Present immediately on return, before any new load resolves.
    expect(document.querySelector(".home-freshness.stale")).toBeTruthy();
    expect(document.querySelector(".home-freshness")?.textContent).toMatch(/^Status may be stale/);
  });

  it("clears the warning once a fresh sample arrives", async () => {
    const stale = Date.now() - (STALE_SAMPLE_AGE_MS + 5_000);
    const onLoad = vi.fn().mockResolvedValue(loadResult({ sampledAtMs: stale }));
    const { container, rerenderWithLoad } = renderStateful({ onLoad });
    await waitFor(() => expect(document.querySelector(".home-freshness.stale")).toBeTruthy());

    // Swapping the prop alone changes nothing -- the mount effect has already
    // run. Clear it the way an operator would, via Refresh Status.
    rerenderWithLoad(vi.fn().mockResolvedValue(loadResult({ sampledAtMs: Date.now() })));
    pressRefresh();

    await waitFor(() => expect(document.querySelector(".home-freshness.stale")).toBeNull());
    expect(document.querySelector(".home-freshness")?.textContent).toMatch(/^Updated /);
  });
});

// The API caches status/readiness for ~15s. Anything driving the restart
// lifecycle must bypass that cache, or isHomeActionComplete can be handed a
// pre-restart snapshot; anything merely displaying it should not.
describe("HomePanel cache bypass", () => {
  const freshFlags = (onLoad: ReturnType<typeof vi.fn>) =>
    onLoad.mock.calls.map(([opts]) => Boolean(opts?.fresh));

  it("accepts a cached read on mount -- the visit that used to cost ~4s", async () => {
    const onLoad = vi.fn().mockResolvedValue(loadResult());
    renderHome({ onLoad });
    await waitFor(() => expect(onLoad).toHaveBeenCalled());
    expect(freshFlags(onLoad)).toEqual([false]);
  });

  it("forces a fresh read when the operator asks for one", async () => {
    const onLoad = vi.fn().mockResolvedValue(loadResult());
    renderHome({ onLoad });
    await waitFor(() => expect(onLoad).toHaveBeenCalled());
    await act(async () => {});
    onLoad.mockClear();

    pressRefresh();
    await waitFor(() => expect(onLoad).toHaveBeenCalled());
    expect(freshFlags(onLoad).every(Boolean)).toBe(true);
  });

  it("forces fresh reads while the battlegroup is warming", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const warming = ["Overall: WARMING", "Title: Kovalt", "", "Game servers", "Survival_1 WARMING"].join("\n");
    const onLoad = vi.fn().mockResolvedValue(loadResult({ statusText: warming, readinessText: "", readinessLoaded: false }));
    renderHome({ onLoad, status: warming, readiness: "" });
    await vi.waitFor(() => expect(onLoad).toHaveBeenCalled());
    onLoad.mockClear();

    // One tick of the 5s warm poll.
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(onLoad).toHaveBeenCalled();
    expect(freshFlags(onLoad).every(Boolean)).toBe(true);
  });
});

// A stopped battlegroup used to report six rows of "Needs Review" -- there is
// nothing to review, everything is simply off.
describe("HomePanel when the battlegroup is stopped", () => {
  const STOPPED_STATUS = [
    "Overall: STOPPED",
    "Title: Kovalt",
    "",
    "Containers",
    "dune-postgres missing",
    "dune-rmq-admin missing",
    "dune-rmq-game missing",
    "dune-text-router missing",
    "dune-director missing",
    "dune-server-gateway missing",
    "dune-server-survival-1 missing",
    "dune-server-overmap missing"
  ].join("\n");

  const renderStopped = () => renderReadiness({
    status: STOPPED_STATUS,
    readiness: "",
    onLoad: vi.fn().mockResolvedValue(loadResult({ statusText: STOPPED_STATUS, readinessText: "", readinessLoaded: false }))
  });

  it("says every subsystem is stopped rather than needing review", async () => {
    const { container } = renderStopped();
    await waitFor(() => expect(document.querySelectorAll(".home-subsystems .home-subsystem-row").length).toBe(5));
    const values = Array.from(document.querySelectorAll(".home-subsystem-value")).map((node) => node.textContent);
    expect(values.every((text) => text?.includes("Stopped"))).toBe(true);
    expect(values.some((text) => text?.includes("Needs Review"))).toBe(false);
  });

  it("badges them FAILED, not WARN", async () => {
    const { container } = renderStopped();
    await waitFor(() => expect(document.querySelectorAll(".home-subsystems .home-subsystem-row .badge").length).toBe(5));
    const badges = Array.from(document.querySelectorAll(".home-subsystems .home-subsystem-row .badge"));
    expect(badges.every((b) => b.className.includes("badge-fail"))).toBe(true);
  });

  // Population is unknowable while the battlegroup is down, so reporting it as
  // "population unavailable" in amber flagged an expected consequence as if it
  // were a problem.
  it("says nothing about population, rather than warning it is unavailable", async () => {
    const { container } = renderStopped();
    await waitFor(() => expect(document.querySelector(".home-hero-identity")).toBeTruthy());
    const line = document.querySelector(".home-hero-identity")?.textContent || "";
    expect(line).not.toMatch(/population/i);
    expect(line).not.toMatch(/online/i);
    expect(document.querySelector(".home-population-warn")).toBeNull();
    // The rest of the identity line survives -- this drops one segment, not the line.
    expect(line).toContain("Kovalt");
  });

  it("carries the same severity in the heading dot", async () => {
    const { container } = renderStopped();
    await waitFor(() => expect(document.querySelector(".sp-home-title")).toBeTruthy());
    expect(document.querySelector(".sp-home-title")).toHaveAttribute("data-tone", "failed");
  });

  // Reported live: the Stop banner appeared while all six rows stayed "Ready".
  // status and readiness are separate reads, so status flipped to STOPPED while
  // readiness was still the previous "READY:", and the readiness all-clear was
  // winning. Every fixture above passes an empty readiness, which is why none of
  // them caught it.
  it("believes an observed stop over a readiness reading left over from before it", async () => {
    const { container } = renderReadiness({
      status: STOPPED_STATUS,
      readiness: "READY: all checks passed",
      taskResult: { status: "stopped", title: "Battlegroup Stopped" },
      onLoad: vi.fn().mockResolvedValue(loadResult({ statusText: STOPPED_STATUS, readinessText: "READY: all checks passed" }))
    });
    await waitFor(() => expect(document.querySelectorAll(".home-subsystems .home-subsystem-row").length).toBe(5));
    const values = Array.from(document.querySelectorAll(".home-subsystem-value")).map((node) => node.textContent);
    expect(values.every((text) => text?.includes("Stopped"))).toBe(true);
    expect(document.querySelector(".sp-home-title > span:last-child")?.textContent).toBe("Is Stopped");
    expect(document.querySelector(".sp-home-title")).toHaveAttribute("data-tone", "failed");
  });

  it("says that nobody can join and offers the start as the main action", async () => {
    renderStopped();
    await waitFor(() => expect(document.querySelector(".sp-home-sentence")).toHaveTextContent("Nobody can join until you start the Battlegroup."));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start Battlegroup" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Restart Battlegroup" })).toBeNull();
  });

  // The same override fires for a failed start/restart. Claiming "Stopped"
  // there would be a false statement about what happened.
  it("does not claim stopped when an action merely failed", async () => {
    const { container } = renderReadiness({
      status: "Title: Kovalt",
      readiness: "",
      taskResult: { status: "failed", title: "Battlegroup Start Failed" },
      onLoad: vi.fn().mockResolvedValue(loadResult({ statusText: "Title: Kovalt", readinessText: "", readinessLoaded: false }))
    });
    await waitFor(() => expect(document.querySelectorAll(".home-subsystems .home-subsystem-row").length).toBe(5));
    const values = Array.from(document.querySelectorAll(".home-subsystem-value")).map((node) => node.textContent);
    expect(values.every((text) => text?.includes("Needs Review"))).toBe(true);
    expect(values.some((text) => text?.includes("Stopped"))).toBe(false);
  });
});

// Population is unknowable whenever the battlegroup is not serving -- stopped,
// or moving to or from stopped. summarizeHomeStatus reports "Unavailable" and
// flags it WARN in all of them, which put an amber warning beside the server
// name for an expected condition.

describe("isStatusSampleStale", () => {
  const now = 1_000_000_000;
  it("is not stale inside the window and stale outside it", () => {
    expect(isStatusSampleStale(now - (STALE_SAMPLE_AGE_MS - 1), now)).toBe(false);
    expect(isStatusSampleStale(now - (STALE_SAMPLE_AGE_MS + 1), now)).toBe(true);
  });

  it("treats a never-sampled panel as not stale rather than alarming on first paint", () => {
    expect(isStatusSampleStale(0, now)).toBe(false);
  });
});

// Regression guard for the constraint that made this refactor safe.
// summarizeHomeStatus is not only a view model: its health/identity arrays
// drive the restart lifecycle. Removing the Readiness & Health *band* must not
// remove the health *entries*. Emptying that array makes the first case here
// fail, which is exactly the accident this guards.
describe("summarizeHomeStatus consumers still see identity and health entries", () => {
  const WARMING_STATUS = ["Overall: WARMING", "Title: Kovalt", "", "Game servers", "Survival_1 WARMING"].join("\n");

  it("treats a READY readiness as a completed action via the health array", () => {
    // No required-signal lines, so isHomeReadinessOperational is false and the
    // verdict has to come from summary.health being fully OK.
    expect(isHomeActionComplete("Title: Kovalt", "READY: all checks passed")).toBe(true);
  });

  it("still reports an incomplete action when nothing is ready", () => {
    expect(isHomeActionComplete("", "")).toBe(false);
  });

  it("reads Overall and Game Servers to pick the warm poll cadence", () => {
    expect(homeNeedsWarmRefresh(WARMING_STATUS, "")).toBe(true);
    expect(homeNeedsWarmRefresh("Title: Kovalt", "READY: all checks passed")).toBe(false);
  });

  // Seen on dune2: after a stop, the Game servers rows read WAIT and Home ran a
  // fresh status read every 5s until the battlegroup was started again.
  it("leaves a stopped battlegroup on the idle poll even though its maps read WAIT", () => {
    const stopped = statusText({ overall: "STOPPED", downContainers: 8, maps: [["Survival_1", "WAIT"], ["Overmap", "WAIT"]] });
    expect(homeNeedsWarmRefresh(stopped, "")).toBe(false);
    expect(homeNeedsWarmRefresh(stopped.replace("Overall:     STOPPED", "Overall:     WARMING"), "")).toBe(true);
  });

  it("keeps the fresh poll while an always-on map is queued for the autoscaler", () => {
    const queued = statusText({ maps: [["Survival_1", "READY"], ["Overmap", "READY"], ["SH_Arrakeen", "QUEUED"]] });
    expect(homeNeedsWarmRefresh(queued, READY_READINESS)).toBe(true);
  });
});

// The Readiness & Health rows now carry how much of each subsystem is ready.
// The view-model side is covered in ServerPanels.healthCounts.test.ts; this is
// the assertion that the count actually reaches the DOM, since the row markup
// previously rendered label, value and pill only and dropped detail entirely.
const SECTIONED_STATUS = [
  "Title: Kovalt",
  "Population: 14",
  "",
  "=== Containers ===",
  "SERVICE                    STATUS",
  ...[
    "dune-postgres",
    "dune-rmq-admin",
    "dune-rmq-game",
    "dune-text-router",
    "dune-director",
    "dune-server-gateway",
    "dune-server-survival-1"
  ].map((name) => `${name.padEnd(26)} Up 15 hours`),
  `${"dune-server-overmap".padEnd(26)} missing`,
  "",
  "=== Game servers ===",
  "MAP                      STATE         UPTIME",
  `${"Survival_1".padEnd(24)} ${"READY".padEnd(13)} Up 5 hours`,
  `${"Overmap".padEnd(24)} ${"WARMING".padEnd(13)} Up 9 seconds`,
  ""
].join("\n");

describe("HomePanel readiness counts", () => {
  it("renders how much of each subsystem is ready beside the pill", async () => {
    const { container } = renderReadiness({
      status: SECTIONED_STATUS,
      onLoad: vi.fn().mockResolvedValue(loadResult({ statusText: SECTIONED_STATUS }))
    });
    await waitFor(() => expect(document.querySelector(".home-subsystem-count")).toBeTruthy());

    const rows = Array.from(document.querySelectorAll(".home-subsystems .home-subsystem-row"));
    const rowFor = (label: string) =>
      rows.find((row) => row.querySelector(".home-subsystem-label")?.textContent === label);

    expect(rowFor("Messaging")?.querySelector(".home-subsystem-count")?.textContent).toBe("3 of 3");
    expect(rowFor("Game Servers")?.querySelector(".home-subsystem-count")?.textContent).toBe("1 of 2");
  });

  // A row with nothing countable must not render an empty element, which would
  // otherwise show up as a stray gap in the flex row.
  it("renders no count element for a subsystem with no figures", async () => {
    const { container } = renderReadiness();
    await waitFor(() => expect(document.querySelector(".home-subsystems .home-subsystem-row")).toBeTruthy());
    expect(document.querySelector(".home-subsystem-count")).toBeNull();
  });

  // The count is part of the accessible name, so it is not sighted-only.
  it("includes the count in the row's accessible name", async () => {
    const { container } = renderReadiness({
      status: SECTIONED_STATUS,
      onLoad: vi.fn().mockResolvedValue(loadResult({ statusText: SECTIONED_STATUS })),
      onNavigate: vi.fn()
    });
    await waitFor(() => expect(document.querySelector(".home-subsystems .home-subsystem-button")).toBeTruthy());
    const labels = Array.from(document.querySelectorAll(".home-subsystems .home-subsystem-button")).map((node) =>
      node.getAttribute("aria-label") || ""
    );
    expect(labels.some((label) => label.includes("1 of 2"))).toBe(true);
  });
});

// Seen on dune2: "Starting. Starting battlegroup services." repeated the status
// block's own Starting, so an in-flight action is one line under the status and
// the result card is kept for outcomes.
describe("Home action progress and outcome", () => {
  it("shows an in-flight action as a line under the status, not a result card", async () => {
    const { container } = renderHome({ taskResult: { status: "running", title: "Starting", message: "Starting battlegroup services." } });
    await waitFor(() => expect(document.querySelector(".sp-home-sentence")).toHaveTextContent("Starting battlegroup services"));
    expect(document.querySelector(".home-task-result")).toBeNull();
  });

  it("shows the outcome as a result card and clears the progress line", async () => {
    const { container } = renderHome({ taskResult: { status: "failed", title: "Battlegroup Start Failed", message: "Start command exited with an error.", details: "exit 1" } });
    await waitFor(() => expect(document.querySelector(".home-task-result")).toHaveTextContent(/start failed/i));
    expect(document.querySelector(".sp-home-sentence")).not.toHaveTextContent("Start command exited with an error.");
  });
});
