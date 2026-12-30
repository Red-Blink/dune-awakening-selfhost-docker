import { expect, it } from "vitest";
import { emptyLogBuffer, parseLogLine, readLogBuffer } from "./logParser";
import { logService, runningContainers, sortLogServices } from "./logServices";

const at = Date.UTC(2026, 11, 26, 17, 2, 15, 123);
it.each([
  ["[2026.12.26-17.02.15:123][ 12]LogNet: Warning: Client RTT is high", at, "warning", "LogNet", "Client RTT is high"],
  ["[2026.12.26-17.02.15:123][ 12]LogPersistence: Saved 3 actors", at, "info", "LogPersistence", "Saved 3 actors"],
  ["2026-12-26 17:02:15.123456+00:00 [error] <0.812.0> Channel error on connection", at, "error", "<0.812.0>", "Channel error on connection"],
  ["2026-12-26 17:02:15.123 UTC [44] ERROR:  relation does not exist", at, "error", "", "relation does not exist"],
  ["2026-12-26 17:02:15.123 UTC [44] LOG:  checkpoint complete", at, "info", "", "checkpoint complete"],
  ['{"level":"warn","time":"2026-12-26T17:02:15.123Z","event":"queue.slow","ms":25}', at, "warning", "queue.slow", "ms=25"],
  ['{"event":"console.request","error":null}', null, "info", "console.request", "error=null"],
  ["[Info] All services passed the readiness check.", null, "info", "", "All services passed the readiness check."],
  ["   at Object.run without a header", null, "", "", "   at Object.run without a header"],
  ["Loaded ErrorReporter plugin without errors", null, "", "", "Loaded ErrorReporter plugin without errors"]
])("splits %s", (raw, time, level, source, message) => {
  expect(parseLogLine(raw, 7)).toEqual({ id: 7, raw, at: time, level, source, message });
});

it("keeps the ids of known lines when the text grows, ends mid-line or loses its start", () => {
  const first = readLogBuffer(emptyLogBuffer, "[Info] one\n[Info] two\n[Info] thr");
  const second = readLogBuffer(first, "[Info] one\n[Info] two\n[Info] three\n[Info] four\n");
  expect(second.lines.map((line) => line.message)).toEqual(["one", "two", "three", "four"]);
  expect(second.lines.slice(0, 2).map((line) => line.id)).toEqual(first.lines.slice(0, 2).map((line) => line.id));
  const third = readLogBuffer(second, "[Info] two\n[Info] three\n[Info] four\n[Info] five\n");
  expect(third.lines.map((line) => line.message)).toEqual(["two", "three", "four", "five"]);
  expect(third.lines[0].id).toBe(second.lines[1].id);
  expect(new Set(third.lines.map((line) => line.id)).size).toBe(4);
  expect(readLogBuffer(third, "[Info] other\n").lines.map((line) => line.message)).toEqual(["other"]);
});

it("names and groups services, and reads which containers are up", () => {
  const rows = ["postgres", "gateway", "survival-1", "dune-server-sh-arrakeen", "dune-server-deepdesert-1", "dune-server-deepdesert-1-31"].map((service) => logService(service));
  expect(sortLogServices(rows).map(({ group, name }) => `${group}: ${name}`)).toEqual(["Maps: Hagga Basin", "Maps: Deep Desert", "Maps: Deep Desert (31)", "Maps: Arrakeen", "Services: Gateway", "Services: Postgres"]);
  const sietches = [{ partitionId: "1", dimension: "0", displayName: "Abbir" }, { partitionId: "32", dimension: "1", displayName: "Tabr" }];
  expect(logService("survival-1", sietches).name).toBe("Hagga Basin (Abbir)");
  expect(logService("dune-server-survival-1-32", sietches).name).toBe("Hagga Basin (Tabr)");
  expect(logService("console").container).toBe("redblink-dune-docker-console");
  expect([...runningContainers("NAMES STATUS\ndune-postgres   Up 2 days (healthy)\ndune-director   Exited (1)\n")]).toEqual(["dune-postgres"]);
});

it("reads map server lines with several numbers after the time", () => {
  const line = parseLogLine("[2026.12.27-02.39.58:126][ 35][877][1]LogSpiceField: Warning: Sequence 3 not found", 1);
  expect(line).toMatchObject({ level: "warning", source: "LogSpiceField", message: "Sequence 3 not found" });
  expect(parseLogLine("[2026.12.27-02.47.05:120][360][877][1]LogStreaming: Display: 0.1 ms", 2)).toMatchObject({ source: "LogStreaming", message: "0.1 ms" });
});
