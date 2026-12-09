import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function installedWorldBuild(repoRoot) {
  try {
    const tags = readFileSync(resolve(repoRoot, "runtime/generated/image-tags.env"), "utf8");
    const match = tags.match(/^DUNE_WORLD_IMAGE_TAG=(\d+)-\d+-shipping[ \t]*$/m);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

export function supportsBloodAndIce(repoRoot) {
  return installedWorldBuild(repoRoot) >= 2194562;
}
