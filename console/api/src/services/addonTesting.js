import { COVER_LIMIT, coverDigest, readPackageCover } from "./addonCover.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { normalizeAddonManifest, normalizeAddonPermissions, safeAddonRelativePath } from "../addons.js";
import { writeJsonAtomic } from "../jsonStore.js";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 80 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const MAX_PREVIEWS = 64;
const BUILD_ID = /^[a-f0-9-]{36}$/;
export const ADDON_TEST_PREVIEW_PATH = "/addon-test-preview/";
const PREVIEW_PERMISSIONS = new Set(["players:read", "ops:read", "server:status", "realtime:read", "files:addon-data"]);

// A narrow list of typed reads plus private test storage. Job, delivery, SQL
// and admin actions never enter the shared bridge dispatcher from a test frame.
export const TEST_ADDON_ACTIONS = new Set([
  "leadership.players.list", "players.summary.list", "players.identity.list", "players.progression.get",
  "ops.health.summary", "ops.health.summary.v2", "ops.health.players", "ops.health.farms", "ops.health.containers",
  "ops.activity.summary", "ops.resources.summary", "ops.combat.deaths", "ops.economy.summary",
  "server.hardware.status", "realtime.health", "realtime.objects",
  "addon.storage.get", "addon.storage.list", "addon.storage.put", "addon.storage.delete"
]);

function failure(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function readManifest(folder) {
  const path = resolve(folder, "addon.json");
  if (!existsSync(path)) throw failure(400, "Addon archive must contain addon.json at the root.");
  try {
    return normalizeAddonManifest(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    throw failure(400, error instanceof SyntaxError ? "Addon manifest is not valid JSON." : error.message);
  }
}

async function extractArchive(archive, folder) {
  const zip = await yauzl.fromBufferPromise(archive, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true });
  const seen = new Set();
  const deadline = AbortSignal.timeout(15_000);
  let expandedBytes = 0;
  try {
    if (zip.entryCount > MAX_ENTRIES) throw failure(400, "Addon archive contains too many files.");
    for await (const entry of zip.eachEntry()) {
      deadline.throwIfAborted();
      const directory = entry.fileName.endsWith("/");
      const relative = directory ? entry.fileName.slice(0, -1) : entry.fileName;
      const path = safeAddonRelativePath(relative, "zip entry");
      const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (path !== relative || /[\u0000-\u001f\u007f]/.test(path) || seen.has(path) ||
          (kind !== 0 && kind !== (directory ? 0o040000 : 0o100000))) {
        throw failure(400, "Addon archives must contain unique, safe file paths and no links or special files.");
      }
      seen.add(path);
      expandedBytes += entry.uncompressedSize;
      if (expandedBytes > MAX_EXPANDED_BYTES) throw failure(400, "Expanded addon archive exceeds 80 MB.");
      if (directory) continue;
      if (path === "cover.webp" && entry.uncompressedSize > COVER_LIMIT) throw failure(400, "Addon cover exceeds 256 KiB.");
      if (path === "addon.json" && entry.uncompressedSize > MAX_MANIFEST_BYTES) throw failure(400, "Addon manifest exceeds 64 KB.");
      if (extname(path).toLowerCase() === ".html" && entry.uncompressedSize > MAX_HTML_BYTES) throw failure(400, "Addon HTML file exceeds 2 MB.");
      const destination = resolve(folder, path);
      mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
      await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(destination, { flags: "wx", mode: 0o600 }), { signal: deadline });
    }
  } finally {
    zip.close();
  }
}

function publicBuild(build, cover = "") {
  if (!build) return null;
  const { id, name, version, permissions } = build.manifest;
  return {
    buildId: build.buildId, id, name, version, permissions,
    ...(cover ? { cover, coverSha256: build.coverSha256 } : {}),
    uploadedAt: build.uploadedAt, sha256: build.sha256, approved: build.approved,
    previewPermissions: permissions.filter((permission) => PREVIEW_PERMISSIONS.has(permission))
  };
}

export function createAddonTesting(config, { mayPreview = () => false } = {}) {
  const root = resolve(config.repoRoot, "runtime/addons/testing");
  const stateFile = resolve(root, "state.json");
  const builds = resolve(root, "builds");
  const maxUploadBytes = Math.min(config.maxUploadBytes ?? MAX_UPLOAD_BYTES, MAX_UPLOAD_BYTES);
  const previews = new Map();
  let uploading = false;

  function readState() {
    return existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { enabled: false, current: null, previous: null };
  }

  // The state is read for every preview file and bridge call, so the image stays a file of the build.
  function coverOf(build) {
    const file = build?.coverSha256 && resolve(builds, build.buildId, "files", "cover.webp");
    return file && existsSync(file) ? readFileSync(file).toString("base64") : "";
  }

  function publicState(state = readState()) {
    return { enabled: state.enabled, current: publicBuild(state.current, coverOf(state.current)), previous: publicBuild(state.previous), maxUploadBytes };
  }

  function checkIdle() {
    if (uploading) throw failure(409, "An addon ZIP is already being validated.");
  }

  function checkEnabled(state) {
    if (!state.enabled) throw failure(403, "Addon Testing is disabled.");
  }

  function checkCurrent(state, buildId) {
    checkEnabled(state);
    if ((state.current?.buildId ?? null) !== buildId) throw failure(409, "The test build changed. Reload Addon Testing and try again.");
  }

  function save(state) {
    writeJsonAtomic(stateFile, state);
    for (const [ticket, preview] of previews) {
      if (!state.enabled || preview.buildId !== state.current?.buildId) previews.delete(ticket);
    }
    return publicState(state);
  }

  function prune(state) {
    if (!existsSync(builds)) return;
    const retained = new Set([state.current?.buildId, state.previous?.buildId]);
    for (const key of readdirSync(builds)) {
      if (BUILD_ID.test(key) && !retained.has(key)) rmSync(resolve(builds, key), { recursive: true, force: true });
    }
  }

  function currentBuild(buildId) {
    const state = readState();
    checkEnabled(state);
    if (!BUILD_ID.test(buildId) || state.current?.buildId !== buildId || !state.current.approved) {
      throw failure(404, "Test build is unavailable. Open the current build from Addon Testing.");
    }
    return state.current;
  }

  return {
    publicState,
    setEnabled(enabled) {
      checkIdle();
      const state = readState();
      state.enabled = enabled;
      if (!enabled) {
        if (state.current) state.current.approved = false;
        if (state.previous) state.previous.approved = false;
      }
      return save(state);
    },
    async upload(readArchive, expectedBuildId) {
      checkIdle();
      const state = readState();
      checkCurrent(state, expectedBuildId);
      uploading = true;
      const buildId = randomUUID();
      const buildRoot = resolve(builds, buildId);
      const files = resolve(buildRoot, "files");
      let committed = false;
      try {
        prune(state);
        const archive = await readArchive(maxUploadBytes);
        if (!Buffer.isBuffer(archive) || !archive.length) throw failure(400, "Choose an addon ZIP file.");
        if (archive.length > maxUploadBytes) throw failure(413, "Addon ZIP exceeds the upload limit.");
        mkdirSync(files, { recursive: true, mode: 0o700 });
        try {
          await extractArchive(archive, files);
        } catch (error) {
          if (error.statusCode) throw error;
          throw failure(400, "Addon ZIP could not be unpacked. Check that it is a valid ZIP with safe file paths.");
        }
        const manifest = readManifest(files);
        const entry = resolve(files, manifest.entry.path);
        if (extname(entry) !== ".html" || !existsSync(entry) || !lstatSync(entry).isFile()) {
          throw failure(400, "Addon entry must point to an HTML file inside the ZIP.");
        }
        let cover;
        try {
          cover = readPackageCover(files, manifest.cover);
        } catch (error) {
          throw failure(400, error.message);
        }
        const next = { enabled: true, previous: state.current, current: {
          ...(cover ? { coverSha256: coverDigest(cover) } : {}),
          buildId, manifest, approved: false, uploadedAt: new Date().toISOString(),
          sha256: createHash("sha256").update(archive).digest("hex")
        } };
        const result = save(next);
        committed = true;
        prune(next);
        return result;
      } finally {
        uploading = false;
        if (!committed) rmSync(buildRoot, { recursive: true, force: true });
      }
    },
    approve(buildId, approvedPermissions) {
      checkIdle();
      const state = readState();
      checkCurrent(state, buildId);
      if (!state.current) throw failure(404, "Upload a test build first.");
      const wanted = publicBuild(state.current).previewPermissions;
      if (JSON.stringify(normalizeAddonPermissions(approvedPermissions)) !== JSON.stringify(wanted)) {
        throw failure(400, "Review the preview permissions before opening this build.");
      }
      state.current.approved = true;
      return save(state);
    },
    rollback(buildId) {
      checkIdle();
      const state = readState();
      checkCurrent(state, buildId);
      if (!state.previous) throw failure(404, "There is no previous test build.");
      return save({ enabled: true, current: state.previous, previous: state.current });
    },
    remove(buildId) {
      checkIdle();
      const state = readState();
      checkCurrent(state, buildId);
      const cleared = { enabled: true, current: null, previous: null };
      const result = save(cleared);
      prune(cleared);
      return result;
    },
    openPreview(buildId, sessionId) {
      const build = currentBuild(buildId);
      const now = Date.now();
      for (const [ticket, preview] of previews) {
        if (preview.expiresAt <= now || preview.sessionId === sessionId) previews.delete(ticket);
      }
      if (previews.size >= MAX_PREVIEWS) throw failure(429, "Too many addon previews are open.");
      const ticket = randomBytes(24).toString("hex");
      previews.set(ticket, { buildId, sessionId, expiresAt: now + PREVIEW_TTL_MS });
      const entry = build.manifest.entry.path.split("/").map(encodeURIComponent).join("/");
      return `${ADDON_TEST_PREVIEW_PATH}${ticket}/${entry}`;
    },
    content(ticket, path) {
      const preview = previews.get(ticket);
      if (!preview || preview.expiresAt <= Date.now() || !mayPreview(preview.sessionId)) {
        previews.delete(ticket);
        throw failure(404, "Addon preview expired. Open it again from Addon Testing.");
      }
      currentBuild(preview.buildId);
      const target = resolve(builds, preview.buildId, "files", safeAddonRelativePath(path, "content path"));
      if (!existsSync(target) || !lstatSync(target).isFile()) throw failure(404, "Test addon file was not found.");
      return target;
    },
    bridge(buildId) {
      const build = currentBuild(buildId);
      const id = build.manifest.id;
      return {
        id,
        storageConfig: { addonDataRoot: resolve(builds, buildId, "data") },
        authorize(permission) {
          const current = currentBuild(buildId);
          if (!PREVIEW_PERMISSIONS.has(permission) || !current.manifest.permissions.includes(permission)) {
            throw failure(403, `This test build is not approved for ${permission}.`);
          }
          return { id, permission };
        }
      };
    }
  };
}
