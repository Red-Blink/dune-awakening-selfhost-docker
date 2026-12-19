import { randomUUID } from "node:crypto";
import { rmSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function clampInt(value, fallback, min, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return Math.min(Math.max(fallback, min), max);
  return Math.min(Math.max(n, min), max);
}

export function writeJsonAtomic(file, value, mode = 0o600, { pretty = true } = {}) {
  const json = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  writeTextAtomic(file, json + "\n", mode);
}

export function writeTextAtomic(file, text, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true });
  const temporaryPath = file + "." + process.pid + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporaryPath, text, { mode, flag: "wx" });
    renameSync(temporaryPath, file);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}
