import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { redact } from "../redact.js";

let cache = null;
let reported = "";

export function loadJourneyTagsData(repoRoot) {
  const file = join(repoRoot, "runtime", "data", "journey-tags.json");
  try {
    const mtimeMs = statSync(file).mtimeMs;
    if (cache && cache.file === file && cache.mtimeMs === mtimeMs) return cache.data;
    const data = JSON.parse(readFileSync(file, "utf8"));
    cache = { file, mtimeMs, data };
    reported = "";
    return data;
  } catch (error) {
    const message = redact(String(error?.message || "unknown error"));
    if (message !== reported) console.error(`Journey catalog could not be loaded: ${message}`);
    reported = message;
    return { journey_node_tags: {} };
  }
}
