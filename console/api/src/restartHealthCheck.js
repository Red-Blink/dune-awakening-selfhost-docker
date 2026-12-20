export const FORWARDING_HEADERS = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "forwarded", "via", "cf-connecting-ip", "true-client-ip"];
export function isRestartScriptHealthCheck(req) {
  if (req.headers["x-dune-restart-check"] !== "1") return false;
  if (FORWARDING_HEADERS.some((name) => req.headers[name] !== undefined)) return false;
  const peer = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
  return peer === "::1" || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(peer);
}
