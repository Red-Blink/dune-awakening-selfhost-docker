// A one-time copy of a state file, taken before the console first rewrites it in
// a way that loses content, so an operator can put the file back.

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

export function originalCopyPath(file) {
  return `${file}.original`;
}

// Copies `file` to originalCopyPath(file), readable by its owner only, and
// returns that path. Returns "" when there is nothing to copy or a copy already
// exists, which is never replaced. Throws when the copy cannot be made, so the
// caller does not go on to rewrite the file.
export function keepOriginalCopy(file) {
  const target = originalCopyPath(file);
  if (!existsSync(file) || existsSync(target)) return "";
  const temporaryPath = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temporaryPath, readFileSync(file), { mode: 0o600, flag: "wx", flush: true });
    chmodSync(temporaryPath, 0o600);
    try {
      // A hard link appears complete or not at all, and fails if the name is taken.
      linkSync(temporaryPath, target);
    } catch (error) {
      if (error.code === "EEXIST") return "";
      // Some mounted filesystems have no hard links.
      renameSync(temporaryPath, target);
    }
    return target;
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}
