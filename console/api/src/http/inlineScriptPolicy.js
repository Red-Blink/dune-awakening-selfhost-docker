import { createHash } from "node:crypto";
import { SECURITY_HEADERS } from "../auth.js";

// The response headers for a page that carries one fixed inline script: the
// standard policy, plus permission for exactly that script by its hash. Values
// that differ per response belong in a type="application/json" block, which the
// script reads, so the script itself never changes.
export function inlineScriptHeaders(script) {
  const hash = createHash("sha256").update(script, "utf8").digest("base64");
  const policy = SECURITY_HEADERS["content-security-policy"].replace("script-src 'self'", `script-src 'self' 'sha256-${hash}'`);
  return { "content-security-policy": policy };
}
