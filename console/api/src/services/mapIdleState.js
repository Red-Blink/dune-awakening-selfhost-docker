import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const MAP_NAME = /^[A-Za-z0-9_:-]{1,80}$/;
const PARTITION_ID = /^[1-9]\d{0,18}$/;
const MAX_OBSERVATION_AGE = 30;

export function validMapIdleDelay(value) {
  return value === null || (Number.isInteger(value) && value >= 30 && value <= 3600);
}

function readText(file) {
  try { return readFileSync(file, "utf8"); }
  catch (error) {
    if (["ENOENT", "EACCES"].includes(error.code)) return "";
    throw error;
  }
}

export function readMapIdleState(repoRoot, { defaultValue, policyPath, countdownPath, now = Date.now() } = {}) {
  const seconds = Number(defaultValue);
  const defaultSeconds = /^\d+$/.test(defaultValue ?? "") && Number.isSafeInteger(seconds) ? seconds : 300;
  let policies;
  try {
    policies = JSON.parse(readText(resolve(repoRoot, policyPath || "runtime/generated/map-runtime-modes.json")))?.maps;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const overrides = Object.fromEntries(Object.entries(policies ?? {})
    .filter(([map, policy]) => MAP_NAME.test(map) && Number.isInteger(policy?.idle_seconds) && validMapIdleDelay(policy.idle_seconds))
    .map(([map, policy]) => [map, policy.idle_seconds]));

  const nowSeconds = Math.floor(now / 1000);
  const countdowns = new Map();
  for (const line of readText(resolve(repoRoot, countdownPath || "runtime/generated/autoscaler-idle.tsv")).split(/\r?\n/)) {
    const [key, , partitionId, deadlineRaw, observedRaw] = line.split("\t");
    const map = key.split("|", 1)[0];
    if (!key.includes("|") || !MAP_NAME.test(map) || !PARTITION_ID.test(partitionId ?? "") ||
        !/^\d+$/.test(deadlineRaw ?? "") || !/^\d+$/.test(observedRaw ?? "")) continue;
    const deadline = Number(deadlineRaw);
    const observedAt = Number(observedRaw);
    if (!Number.isSafeInteger(deadline) || observedAt > nowSeconds || nowSeconds - observedAt >= MAX_OBSERVATION_AGE) continue;
    // A recycled partition can briefly have both its old and new server ID
    // in the journal. Its newest observation is the only relevant timer.
    if (observedAt < (countdowns.get(partitionId)?.observedAt ?? 0)) continue;
    countdowns.set(partitionId, { map, partitionId, deadline, observedAt });
  }
  return { defaultSeconds, overrides, countdowns: [...countdowns.values()].filter(({ deadline }) => deadline > nowSeconds), now: nowSeconds };
}
