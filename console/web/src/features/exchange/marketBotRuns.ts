import { marketBotApi } from "../../api/marketBot";

// The manual runs offered by both the Market Bot dialog and the status strip on
// the Market Board, so both ask the same question and report the same result.
export type MarketBotConfirm = (message: string, options?: { title?: string; confirmLabel?: string; warning?: string; danger?: boolean }) => Promise<boolean>;

export function skippedSuffix(result: { backupSkipped?: boolean }) {
  return result.backupSkipped ? " No safety backup was taken." : "";
}

export function confirmBuybackRun(confirmAction: MarketBotConfirm, safetyBackups: boolean) {
  return confirmAction(
    `Run a buyback sweep now with the saved schedule settings? The console probes eligibility first${safetyBackups ? " and takes a database backup only when there is something to buy." : ". Safety backups are off, so no backup is taken."}`,
    { title: "Run Buyback Sweep", confirmLabel: "Run Sweep", danger: true }
  );
}

export async function executeBuybackRun() {
  const result = await marketBotApi.runBuyback();
  if (result.status === "swept") {
    return `Sweep finished: bought ${result.purchased ?? 0} listing(s), ${result.totalUnits ?? "0"} units for ${result.totalSolari ?? "0"} Solari.${skippedSuffix(result)}`;
  }
  return result.detail || "Nothing eligible; no backup was taken.";
}

export function confirmSeedRun(confirmAction: MarketBotConfirm, safetyBackups: boolean, warning?: string) {
  return confirmAction(
    `Reseed the NPC sell market now with the saved schedule settings? The console ${safetyBackups ? "takes a database backup, clears" : "clears (safety backups are off, so no backup is taken)"} the bot's own listings on that exchange, then seeds fresh from the active seed plan. Player listings are never touched.`,
    { title: "Run Market Reseed", confirmLabel: "Run Reseed", danger: true, ...(warning ? { warning } : {}) }
  );
}

export async function executeSeedRun() {
  const result = await marketBotApi.runSeed();
  return `Reseed finished: ${result.listingCount ?? "0"} listings on exchange ${result.exchangeId ?? "?"}.${skippedSuffix(result)}`;
}
