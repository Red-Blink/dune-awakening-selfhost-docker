import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildDuneArgs, runDune } from "./runner.js";
import { liveItemGrantAwaitingVerification, liveItemGrantWarning } from "./grantResults.js";
import { checkLiveGrantCapacity } from "./liveGrantCapacity.js";
import { deliverPlayerItem } from "./playerItemDelivery.js";

const MAX_ADDON_GRANT_QUANTITY = 1000;
const MAX_RECEIPTS_PER_ADDON = 10000;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const addonQueues = new Map();

export function normalizeAddonItemGrant(payload = {}) {
  const requestId = String(payload.requestId || "").trim();
  if (!REQUEST_ID_PATTERN.test(requestId)) throw new Error("Addon item grant requestId must be 1-128 letters, numbers, dots, colons, underscores, or hyphens.");

  const playerId = String(payload.playerId || "").trim();
  if (playerId === "*") throw new Error("Addon item grants must target one player.");

  const quantity = Number(payload.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ADDON_GRANT_QUANTITY) {
    throw new Error(`Addon item grant quantity must be an integer from 1 to ${MAX_ADDON_GRANT_QUANTITY}.`);
  }

  const quality = Number(payload.quality ?? payload.grade ?? 0);
  const command = buildDuneArgs("adminGiveItemId", {
    playerId,
    itemId: payload.itemId,
    quantity,
    quality
  });

  return {
    requestId,
    playerId: command[2],
    itemId: command[3],
    quantity: Number(command[4]),
    quality: Number(command[6]),
    command
  };
}

// checkCapacity: the shared backpack capacity check, called with the normalized grant after the receipt lookup and before the
// live command; it throws the shared refusal text when the item does not fit. A refusal sends nothing and writes no receipt,
// so the add-on may retry the same requestId once there is room.
// addonGrantCapacityCheck builds the check the Console wires into the bridge call from what the server has: how to find the
// player's backpack actor, the shared check, the database. It is the lenient shared check (liveGrantCapacity.js): only a real
// capacity refusal blocks. A player the Console cannot resolve, a backpack that cannot be read, and mock mode never block, so
// an id the player list does not know behaves as it did before the check existed.
export function addonGrantCapacityCheck({ resolveTarget, check, db, mockMode, warn }) {
  return async (grant) => {
    if (mockMode) return;
    let target = null;
    try {
      target = await resolveTarget(grant.playerId);
    } catch {
      try { (warn || console.warn)("Add-on grant capacity check skipped because the player could not be resolved."); } catch { /* logging is optional */ }
      return;
    }
    await checkLiveGrantCapacity({ check, db, mockMode, target, templateId: grant.itemId, quantity: grant.quantity, warn });
  };
}

// deliverItem: the entry point every delivery goes through (playerItemDelivery.js); a test may pass its own.
// capacity: the policy the caller chose from what it knows, "lenient" or "none" ("in-write" has no meaning here). The Console
// passes "lenient" with its check (it has the database and a way to resolve the player). The word is never inferred from the
// check: "lenient" without a check, and a check without "lenient", are errors here, before the receipt is read or anything is
// sent (fail closed). With no `capacity` and no check the policy is "none": that is for callers that give no capacity context at
// all, such as a script or a test.
export function grantAddonItem(config, addonId, payload, { runDuneImpl = runDune, now = () => new Date(), checkCapacity = null, deliverItem = deliverPlayerItem, capacity = undefined } = {}) {
  const grant = normalizeAddonItemGrant(payload);
  // Only "lenient" and "none" mean something here: the add-on has no database write of its own ("in-write"), and a check goes with
  // "lenient" only.
  if (capacity !== undefined && capacity !== "lenient" && capacity !== "none") throw new TypeError(`The add-on grant capacity must be "lenient" or "none", not ${JSON.stringify(capacity)}; nothing was granted.`);
  const policy = capacity ?? "none";
  if (policy === "lenient" && typeof checkCapacity !== "function") throw new TypeError("The add-on grant capacity check is missing; nothing was granted.");
  if (policy === "none" && checkCapacity) throw new TypeError('The add-on grant has a capacity check but its policy is not "lenient"; nothing was granted.');
  const previous = addonQueues.get(addonId) || Promise.resolve();
  const current = previous
    .catch(() => {})
    .then(() => executeGrant(config, addonId, grant, runDuneImpl, now, policy === "lenient" ? checkCapacity : null, deliverItem, policy));
  addonQueues.set(addonId, current);
  return current.finally(() => {
    if (addonQueues.get(addonId) === current) addonQueues.delete(addonId);
  });
}

async function executeGrant(config, addonId, grant, runDuneImpl, now, checkCapacity, deliverItem, policy) {
  const receiptPath = addonReceiptPath(config, addonId);
  const receipts = readReceipts(receiptPath);
  const existing = receipts.find((receipt) => receipt.requestId === grant.requestId);
  if (existing) {
    assertSameGrant(existing, grant);
    return publicReceipt(existing, true);
  }

  let verificationWarning;
  if (!config.mockMode) {
    const result = await deliverItem({
      capacity: policy,
      check: checkCapacity ? () => checkCapacity(grant) : null,
      send: () => runDuneImpl(config, grant.command)
    });
    const warning = liveItemGrantWarning(result);
    if (liveItemGrantAwaitingVerification(result)) verificationWarning = warning;
    else if (warning) throw new Error(warning);
  }

  const receipt = {
    requestId: grant.requestId,
    playerId: grant.playerId,
    itemId: grant.itemId,
    quantity: grant.quantity,
    quality: grant.quality,
    ...(verificationWarning ? { verificationWarning } : {}),
    grantedAt: now().toISOString()
  };
  writeReceipts(receiptPath, [...receipts, receipt].slice(-MAX_RECEIPTS_PER_ADDON));
  return publicReceipt(receipt, false);
}

function addonReceiptPath(config, addonId) {
  return resolve(config.repoRoot, "runtime/addons/grant-receipts", `${addonId}.json`);
}

function readReceipts(path) {
  if (!existsSync(path)) return [];
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("Addon item grant receipts are unreadable; refusing to risk a duplicate grant.");
  }
  if (!Array.isArray(value)) throw new Error("Addon item grant receipts are invalid; refusing to risk a duplicate grant.");
  return value;
}

function writeReceipts(path, receipts) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(receipts, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporaryPath, path);
}

function assertSameGrant(receipt, grant) {
  if (receipt.playerId !== grant.playerId || receipt.itemId !== grant.itemId || Number(receipt.quantity) !== grant.quantity || Number(receipt.quality) !== grant.quality) {
    throw new Error("Addon item grant requestId was already used with different grant details.");
  }
}

function publicReceipt(receipt, duplicate) {
  return {
    ok: true,
    duplicate,
    requestId: receipt.requestId,
    playerId: receipt.playerId,
    itemId: receipt.itemId,
    quantity: Number(receipt.quantity),
    quality: Number(receipt.quality),
    ...(receipt.verificationWarning ? { inventoryVerified: false, warning: receipt.verificationWarning } : {}),
    grantedAt: receipt.grantedAt
  };
}
