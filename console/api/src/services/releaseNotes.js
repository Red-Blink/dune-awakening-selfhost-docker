import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createShortCache } from "./shortCache.js";

const MAX_NOTES = 20;

/** The changes of a release as plain text lines, without the thanks. */
export function parseReleaseNotes(markdown) {
  const text = String(markdown || "");
  const version = text.match(/^#\s+.*?(v?\d+(?:\.\d+)+\S*)/m)?.[1] || "";
  const notes = [];
  let thanks = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^#{2,}\s/.test(line)) thanks = /contribution/i.test(line);
    const item = line.match(/^[-*]\s+(.+)$/);
    if (item && !thanks && notes.length < MAX_NOTES) notes.push(item[1].replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "").trim());
  }
  return { version, notes };
}

const RELEASES_URL = "https://api.github.com/repos/Red-Blink/dune-awakening-selfhost-docker/releases";
const RELEASE_TAG = /^v?\d+(?:\.\d+){1,3}$/;
const RELEASE_LIMIT = 512 * 1024;
const NO_NOTES = { version: "", notes: [] };
const published = createShortCache({ ttlMs: 15 * 60_000 });

/** A release tag, or an empty string for anything that is not one, such as a pre-release build. */
export function releaseTag(value) {
  const tag = String(value || "").trim();
  return RELEASE_TAG.test(tag) ? `v${tag.replace(/^v/, "")}` : "";
}

/** The notes of one public release from GitHub. Without a tag, of the latest one. */
export async function fetchReleaseNotes(tag = "", fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(`${RELEASES_URL}/${tag ? `tags/${tag}` : "latest"}`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "dune-docker-console" },
    redirect: "error", signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error("Release notes are not available.");
  const text = await response.text();
  if (text.length > RELEASE_LIMIT) throw new Error("Release notes are too long.");
  const release = JSON.parse(text);
  const version = releaseTag(release?.tag_name);
  if (!version) throw new Error("Release notes are not available.");
  return { version, notes: parseReleaseNotes(release.body).notes };
}

/** Notes shipped with the Console files. They stay at an older release, so they only count for exactly that one. */
export function readReleaseNotes(repoRoot) {
  try { return parseReleaseNotes(readFileSync(resolve(repoRoot, "RELEASE_NOTES.md"), "utf8")); }
  catch { return NO_NOTES; }
}

/** The notes for a version, or for the latest release. Never those of another version when GitHub cannot be reached. */
export async function currentReleaseNotes(repoRoot, version = "", { fetchImpl, cache = published } = {}) {
  const tag = releaseTag(version);
  try { return await cache.get(() => fetchReleaseNotes(tag, fetchImpl), tag); }
  catch {
    const shipped = readReleaseNotes(repoRoot);
    return tag && releaseTag(shipped.version) === tag ? shipped : NO_NOTES;
  }
}
