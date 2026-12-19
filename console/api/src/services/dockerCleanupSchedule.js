import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { writeJsonAtomic } from "../jsonStore.js";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const BUSY_RETRY_MS = 30 * 60 * 1000;

export function createDockerCleanupSchedule(config, { cleanup, busy, onResult, now = Date.now }) {
  const path = resolve(config.generatedDir, "docker-cleanup-schedule.json");
  let running = false;

  function read() {
    try {
      const state = JSON.parse(readFileSync(path, "utf8"));
      const enabled = state?.enabled === true && Number.isFinite(Date.parse(state.nextRunAt));
      return {
        enabled,
        nextRunAt: enabled ? state.nextRunAt : null,
        lastRunAt: Number.isFinite(Date.parse(state?.lastRunAt)) ? state.lastRunAt : null,
        lastStatus: ["succeeded", "failed"].includes(state?.lastStatus) ? state.lastStatus : null
      };
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      return { enabled: false, nextRunAt: null, lastRunAt: null, lastStatus: null };
    }
  }

  function publicState() {
    return { ...read(), running };
  }

  function setEnabled(enabled) {
    const state = read();
    if (state.enabled !== enabled) {
      writeJsonAtomic(path, {
        ...state,
        enabled,
        nextRunAt: enabled ? new Date(now() + WEEK_MS).toISOString() : null
      });
    }
    return publicState();
  }

  async function tick() {
    if (running) return;
    const state = read();
    const startedAt = now();
    if (!state.enabled || Date.parse(state.nextRunAt) > startedAt || busy()) return;
    // Record the next run before starting Docker work so a Console restart
    // cannot dispatch this week's cleanup a second time.
    const nextRunAt = new Date(startedAt + WEEK_MS).toISOString();
    writeJsonAtomic(path, { ...state, nextRunAt });
    running = true;
    try {
      const result = await cleanup();
      const latest = read();
      if (result.code === 75) {
        if (latest.nextRunAt === nextRunAt) {
          writeJsonAtomic(path, { ...latest, nextRunAt: new Date(now() + BUSY_RETRY_MS).toISOString() });
        }
        return;
      }
      const lastStatus = result.code === 0 ? "succeeded" : "failed";
      writeJsonAtomic(path, { ...latest, lastRunAt: new Date(now()).toISOString(), lastStatus });
      onResult?.({ status: lastStatus, exitCode: result.code });
    } finally {
      running = false;
    }
  }

  return { publicState, setEnabled, tick, isRunning: () => running };
}
