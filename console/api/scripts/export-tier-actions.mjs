// Writes the effective action list of each default tier (what /api/auth/me returns for a
// session of that tier) to console/web/src/test/tierActions.json. The web tests use it, so
// they follow console/api/src/policy.js instead of holding a copy that can drift.
// `--check` fails when the committed file is out of date (the API suite runs it).
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { resolveAllowedActions } from "../src/policy.js";

export function tierActions() {
  const tiers = {};
  for (const tier of ["owner", "admin", "moderator", "player"]) tiers[tier] = [...resolveAllowedActions(tier)].sort();
  return tiers;
}

export const tierActionsFile = new URL("../../web/src/test/tierActions.json", import.meta.url);
export const tierActionsText = () => `${JSON.stringify(tierActions(), null, 2)}\n`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = tierActionsText();
  if (process.argv.includes("--check")) {
    if (!fs.existsSync(tierActionsFile) || fs.readFileSync(tierActionsFile, "utf8") !== text) {
      throw new Error("Run node console/api/scripts/export-tier-actions.mjs to update console/web/src/test/tierActions.json.");
    }
  } else fs.writeFileSync(tierActionsFile, text);
}
