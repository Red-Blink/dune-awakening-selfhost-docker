import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function supportsBloodAndIce(repoRoot) {
  try {
    const tags = readFileSync(resolve(repoRoot, "runtime/generated/image-tags.env"), "utf8");
    const match = tags.match(/^DUNE_WORLD_IMAGE_TAG=(\d+)-\d+-shipping[ \t]*$/m);
    return Boolean(match && Number(match[1]) >= 2194562);
  } catch {
    return false;
  }
}
