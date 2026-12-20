// The restart script's own /api/health?build= check (#1790) has a rate-limit bucket of its own, so a flood of
// anonymous requests that share one address (behind a local proxy the Console was not told about) cannot use up
// the script's allowance and fail a good restart. The script sends x-dune-restart-check: 1 from the host.
//
// Only a strict loopback peer qualifies. A LAN host or a Docker NAT peer is not the script: it could send the same
// header and use up the script's bucket (about two requests a second would do), so it shares the ordinary
// per-address bucket instead. The script tries 127.0.0.1 first. A request that carries any header a proxy adds
// is never the script's. This is a rate-limit bucket choice, not an authentication.
export const FORWARDING_HEADERS = [
  "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port", "x-forwarded-server", "x-forwarded-prefix",
  "x-original-forwarded-for", "x-real-ip", "x-client-ip", "x-cluster-client-ip", "forwarded", "via",
  "cf-connecting-ip", "true-client-ip", "fastly-client-ip", "x-envoy-external-address"
];

export function isLoopbackPeer(address) {
  const peer = String(address || "").replace(/^::ffff:/i, "");
  return peer === "127.0.0.1" || peer === "::1";
}

export function isRestartScriptHealthCheck(req) {
  if (req?.headers?.["x-dune-restart-check"] !== "1") return false;
  if (FORWARDING_HEADERS.some((name) => req.headers[name] !== undefined)) return false;
  return isLoopbackPeer(req.socket?.remoteAddress);
}
