export function formatPermissionPart(value: string) {
  return value.replaceAll("-", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

export function formatPermissionLabel(permission: string) {
  const [scope, action] = String(permission || "").split(":");
  if (!scope || !action) return permission;
  return `${formatPermissionPart(scope)} ${formatPermissionPart(action)}`;
}

export function normalizeAddonBridgeRequest(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.type !== "dune-addon-request") return null;
  const addonId = typeof record.addonId === "string" ? record.addonId : "";
  const requestId = typeof record.requestId === "string" ? record.requestId : "";
  const action = typeof record.action === "string" ? record.action : "";
  if (!addonId || !requestId || !action) return null;
  const payload = record.payload && typeof record.payload === "object" && !Array.isArray(record.payload) ? record.payload as Record<string, unknown> : {};
  return { addonId, requestId, action, payload };
}

export function formatAddonError(value: unknown) {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return "Action failed.";
  }
}
