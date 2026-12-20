import { redactValue } from "../../redact.js";

export const DISCORD_AUDIT_EVIDENCE_MARKER = "audit event";

export function discordAuditEvent({ actor, action, capability, risk = "low", targetType = "none", targetId = "", confirmationRequired = false, confirmationPassed = false, result = "unknown", detail = {} } = {}) {
  return redactValue({
    source: "discord",
    discordGuildId: actor?.guildId || "",
    discordChannelId: actor?.channelId || "",
    discordUserId: actor?.userId || "",
    discordUsername: actor?.username || "",
    command: actor?.commandName || "",
    action: String(action || ""),
    capability: String(capability || ""),
    risk: String(risk || "low"),
    targetType: String(targetType || "none"),
    targetId: String(targetId || ""),
    confirmationRequired: Boolean(confirmationRequired),
    confirmationPassed: Boolean(confirmationPassed),
    result: String(result || "unknown"),
    detail
  });
}

export function discordBlockedAuditEvent({ actor, action, capability, reason, detail = {} } = {}) {
  return discordAuditEvent({
    actor,
    action,
    capability,
    risk: "medium",
    result: "blocked",
    detail: {
      reason: String(reason || "blocked"),
      ...detail
    }
  });
}

// Bounds how many audit rows one actor can write per window for an action that
// anyone allowed to call a route can trigger (refused or failed lookups). The
// first `limit` rows of a window are written; later ones are counted, not
// written, and the next window's first row carries the count so the log still
// says that rows were left out. Bounded: the oldest key is dropped when full.
export function createAuditLimiter({ limit, windowMs = 60 * 1000, maxKeys = 2000, now = Date.now }) {
  const windows = new Map();
  return {
    // { write, suppressedBefore, lastInWindow }
    admit(key) {
      const t = now();
      const current = windows.get(key);
      if (!current || t - current.start >= windowMs) {
        windows.delete(key);
        windows.set(key, { start: t, written: 1, suppressed: 0 });
        if (windows.size > maxKeys) windows.delete(windows.keys().next().value);
        return { write: true, suppressedBefore: current?.suppressed || 0, lastInWindow: limit <= 1 };
      }
      if (current.written < limit) {
        current.written += 1;
        return { write: true, suppressedBefore: 0, lastInWindow: current.written >= limit };
      }
      current.suppressed += 1;
      return { write: false, suppressedBefore: 0, lastInWindow: false };
    },
    reset() {
      windows.clear();
    }
  };
}
