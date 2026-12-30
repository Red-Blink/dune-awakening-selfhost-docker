// The daily report of webhooks: what the restart and map journals recorded in
// the 24 hours before the report.
import { friendlyMapName } from "./mapCatalog.js";
import { readRestartRows } from "./restartHistory.js";
import { readMapInstanceRows } from "./mapInstanceHistory.js";

const DAY_MS = 24 * 60 * 60_000;
const TOP_MAPS = 3;

export function dailyReportEvent({ restartHistoryFile, mapInstanceHistoryFile, until }) {
  const inPeriod = (value) => { const at = Date.parse(value); return at >= until - DAY_MS && at < until; };
  const restarts = readRestartRows(restartHistoryFile).filter((row) => inPeriod(row.finishedAt));
  const maps = readMapInstanceRows(mapInstanceHistoryFile).filter((row) => inPeriod(row.at));
  const started = maps.filter((row) => row.action === "started");
  const counts = new Map();
  for (const { map } of started) counts.set(friendlyMapName(map), (counts.get(friendlyMapName(map)) || 0) + 1);
  const data = {
    from: new Date(until - DAY_MS).toISOString(),
    to: new Date(until).toISOString(),
    mapsStarted: started.length,
    restarts: restarts.filter((row) => row.result === "Succeeded").length,
    failures: restarts.filter((row) => row.result !== "Succeeded").length + maps.filter((row) => row.action === "start-failed").length,
    topMaps: [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, TOP_MAPS)
  };
  return {
    type: "dailyReport",
    title: "Daily report",
    message: "Server activity in the last 24 hours.",
    fields: [
      { name: "Map starts", value: String(data.mapsStarted) },
      { name: "Restarts", value: String(data.restarts) },
      { name: "Failures", value: String(data.failures) }
    ],
    timestamp: data.to,
    id: `dailyReport:${data.to}`,
    data
  };
}
