import { createReadStream, readFileSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { withSecurityHeaders } from "../auth.js";
import { contentTypeForPath } from "./staticFiles.js";
import { ADDON_TEST_PREVIEW_PATH } from "../services/addonTesting.js";

const DIAGNOSTICS = `<script>
(() => {
  const report = (message) => {
    parent.postMessage({ type: "dune-addon-test-diagnostic", message: String(message).slice(0, 600) }, location.origin);
  };
  addEventListener("error", (event) => {
    report(event.message || "Could not load an addon resource.");
  }, true);
  addEventListener("unhandledrejection", (event) => {
    report(event.reason?.message || event.reason || "An addon promise was rejected.");
  });
  addEventListener("securitypolicyviolation", (event) => {
    report("The preview blocked a resource under " + event.violatedDirective + ".");
  });
  const consoleError = console.error.bind(console);
  console.error = (...args) => {
    report(args.map((value) => value?.message || String(value)).join(" "));
    consoleError(...args);
  };
})();
</script>`;

export async function serveAddonTestContent(req, res, ticket, target) {
  const contentType = contentTypeForPath(target);
  const host = String(req.headers.host || "");
  // The sandbox has an opaque origin, so ES modules need CORS. Limit asset
  // sources to this ticket's paths, including through a TLS reverse proxy.
  const assetSources = /^[a-z0-9.:[\]-]+$/i.test(host)
    ? ["http", "https"].map((scheme) => `${scheme}://${host}${ADDON_TEST_PREVIEW_PATH}${ticket}/`).join(" ")
    : "'self'";
  const headers = withSecurityHeaders({
    "content-type": contentType,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-frame-options": "SAMEORIGIN",
    "content-security-policy": `default-src 'none'; script-src ${assetSources} 'unsafe-inline'; style-src ${assetSources} 'unsafe-inline'; img-src ${assetSources} data: blob:; font-src ${assetSources} data:; media-src ${assetSources} blob:; frame-ancestors 'self'; form-action 'none'; base-uri 'none'; sandbox allow-scripts`,
    "access-control-allow-origin": "null"
  });
  if (contentType.startsWith("text/html")) {
    const html = readFileSync(target, "utf8");
    const doctype = /^\s*<!doctype\s+html\s*>/i.exec(html);
    res.writeHead(200, headers);
    // host-view: static (addon test page)
    res.end(`<!doctype html>${DIAGNOSTICS}${doctype ? html.slice(doctype[0].length) : html}`);
    return;
  }
  res.writeHead(200, headers);
  await pipeline(createReadStream(target), res).catch((error) => {
    res.destroy(error);
  });
}
