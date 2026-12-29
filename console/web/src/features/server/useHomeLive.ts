import { finishedTask } from "../../lib/tasks";
import { useCallback, useEffect, useState } from "react";
import { fetchConsoleAuthState } from "../../api/client";
import { backupsApi } from "../../api/backups";
import { mapsApi, type LiveMapMemoryRow } from "../../api/maps";
import { playersApi } from "../../api/players";
import { serverApi, type PerformanceHistory, type RestartQueueEntry } from "../../api/server";
import { setupApi, type Task } from "../../api/setup";
import { updatesApi } from "../../api/updates";
import { parseUpdateTask, sameUpdateVersion } from "../updates/updateUtils";
import { dockerCleanupFinding } from "./homeGlanceData";

type Row = Record<string, unknown>;
// undefined = still loading, null = this account or host cannot read it.
export type HomeLive = {
  players?: { rows: Row[]; online: number } | null;
  memory?: LiveMapMemoryRow[] | null;
  schedule?: string | null;
  queue?: RestartQueueEntry[];
  backups?: Row[] | null;
  autoBackup?: Row | null;
  history?: PerformanceHistory | null;
  game?: { installed: string; latest: string } | null;
  console?: string | null;
  docker?: { title: string } | null;
};
const attempt = async <T,>(read: () => Promise<T>): Promise<T | null> => { try { return await read(); } catch { return null; } };

/** Everything Home shows beside the server status. Each value comes from the endpoint of the page it belongs to. */
export function useHomeLive(enabled: () => boolean) {
  const [data, setData] = useState<HomeLive>({});
  const [started, setStarted] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!enabled()) return undefined;
    let active = true, inFlight = false;
    const keep = (next: HomeLive) => { if (active) setData((current) => ({ ...current, ...next })); };
    async function live() {
      if (document.hidden || inFlight) return;
      inFlight = true;
      await Promise.all([
        attempt(() => playersApi.list({ status: "online", page: 0, pageSize: 8 })).then((result) => keep({ players: Array.isArray(result?.rows) ? { rows: result.rows as Row[], online: result.statusCounts?.online ?? result.rows.length } : null })),
        attempt(() => mapsApi.liveMemory()).then((result) => keep({ memory: Array.isArray(result?.rows) && !result.error ? result.rows.filter((row) => row.map !== "gateway").sort((a, b) => b.usedBytes - a.usedBytes) : null })),
        attempt(() => serverApi.restartQueue()).then((result) => keep({ queue: result?.state?.entries || [] }))
      ]);
      inFlight = false;
    }
    // These start a script on the host, and none of them changes within minutes.
    const sometimes = () => {
      if (document.hidden) return;
      void attempt(() => backupsApi.list()).then((result) => keep({ backups: result ? result.rows || [] : null }));
      void attempt(() => backupsApi.autoStatus()).then((result) => keep({ autoBackup: result?.status || null }));
      void attempt(() => serverApi.restartSchedule()).then((result) => keep({ schedule: result && !result.exitCode ? result.stdout || "" : null }));
      void attempt(() => serverApi.performanceHistory()).then((result) => keep({ history: Array.isArray(result?.samples) ? result : null }));
    };
    // The update answer is cached by the server for half an hour; Doctor is the slowest check of all.
    const rarely = () => {
      if (document.hidden) return;
      void attempt(() => fetchConsoleAuthState()).then((state) => keep({ console: state?.config?.version || null }));
      void attempt(async () => parseUpdateTask(await finishedTask((await updatesApi.checkGame()).task))).then((result) => keep({
        game: result && /^\d+$/.test(result.current) ? { installed: result.current, latest: /^\d+$/.test(result.latest) && !sameUpdateVersion(result.current, result.latest) ? result.latest : "" } : null
      }));
      void attempt(() => serverApi.doctor()).then((result) => keep({ docker: result ? dockerCleanupFinding(result.stdout || "") : null }));
    };
    // A tab opened in the background should start its first reads as soon
    // as it is shown, not wait for the next (up to 30 minute) polling interval.
    function start() {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", start);
      setStarted(true);
      void live(); sometimes(); rarely();
    }
    document.addEventListener("visibilitychange", start);
    start();
    const timers = [window.setInterval(() => { void live(); }, 20000), window.setInterval(sometimes, 300000), window.setInterval(rarely, 1800000)];
    return () => { active = false; document.removeEventListener("visibilitychange", start); timers.forEach((timer) => window.clearInterval(timer)); };
  }, [round]);
  // Null means a read finished without usable data. The next poll leaves
  // existing values in place and never re-enters the initial loading state.
  const loading = started && [data.players, data.memory, data.schedule, data.queue, data.backups, data.autoBackup, data.history, data.console].includes(undefined);
  const checking = started && (data.game === undefined || data.docker === undefined);
  return { data, loading, checking, reload: useCallback(() => setRound((value) => value + 1), []) };
}
