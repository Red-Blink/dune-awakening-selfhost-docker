import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const COVER_LIMIT = 256 * 1024;
export const COVER_DIGEST = /^[a-f0-9]{64}$/;
export const coverDigest = bytes => createHash("sha256").update(bytes).digest("hex");
export function checkCover(bytes) {
  // One plain VP8 key frame. Exclude extended containers, metadata and animation.
  const size = bytes.length;
  const chunk = size >= 30 ? bytes.readUInt32LE(16) : 0;
  if (size < 32 || size > COVER_LIMIT ||
      bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.readUInt32LE(4) !== size - 8 ||
      bytes.toString("latin1", 8, 16) !== "WEBPVP8 " || chunk + 20 + (chunk & 1) !== size ||
      (bytes[20] & 17) !== 16 || bytes.readUIntBE(23, 3) !== 0x9d012a ||
      bytes.readUInt16LE(26) !== 960 || bytes.readUInt16LE(28) !== 320) {
    throw new Error("Use a static 960 × 320 lossy WebP cover without metadata, up to 256 KiB.");
  }
  return bytes;
}

export function readPackageCover(folder, declared) {
  const path = join(folder, "cover.webp");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!declared && !stat) return null;
  if (declared !== "cover.webp" || !stat?.isFile() || stat.size > COVER_LIMIT) {
    throw new Error("Declare cover.webp in addon.json and include it at the ZIP root (up to 256 KiB).");
  }
  return checkCover(readFileSync(path));
}

// The catalog mirror is a reviewed copy of the packaged bytes. Never follow
// author-supplied image URLs or download executable packages just to browse cards.
export async function fetchApprovedCover(digest, fetchImpl = globalThis.fetch) {
  if (!COVER_DIGEST.test(digest)) throw new Error("Invalid cover digest.");
  const response = await fetchImpl(`https://raw.githubusercontent.com/Red-Blink/dune-docker-addons/main/covers/${digest}.webp`, {
    redirect: "error", signal: AbortSignal.timeout(6000)
  });
  if (!response.ok || !response.body) throw new Error("Cover unavailable.");
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > COVER_LIMIT) throw new Error("Cover exceeds 256 KiB.");
    parts.push(part);
  }
  const bytes = checkCover(Buffer.concat(parts));
  if (coverDigest(bytes) !== digest) throw new Error("Cover does not match the reviewed image.");
  return bytes;
}
