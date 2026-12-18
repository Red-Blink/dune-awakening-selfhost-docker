import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";

export class NetworkError extends Error {}
function fail(message) { throw new NetworkError(message); }

// Bind confirmation to this installation and sign-in without exposing the
// device ID or accepting a browser-selected Tailscale API destination.
export function removalTarget(container, status) {
  const id = status.Self?.ID;
  const ip = status.TailscaleIPs?.find(isIPv4) || status.Self?.TailscaleIPs?.find(isIPv4);
  if (!["Running", "Stopped"].includes(status.BackendState) || !ip ||
      typeof id !== "string" || !/^n[a-zA-Z0-9_-]{3,127}$/.test(id)) return null;
  const proof = createHash("sha256").update(JSON.stringify([container, id, ip])).digest("hex");
  return { id, ip, proof };
}

function privateFile(stat) {
  return stat.isFile() && stat.size > 0 && stat.size <= 1024 &&
    stat.nlink === 1 && !(stat.mode & 0o077) && stat.uid === process.getuid();
}
// Keep this optional file outside the directories included in system backups.
const tokenPath = root => join(root, "runtime", "private-network", "tailscale-api-token");
export async function hasServerToken(root) {
  try { return !!root && privateFile(await lstat(tokenPath(root))); }
  catch { return false; }
}

async function serverToken(root) {
  let file;
  try {
    file = await open(tokenPath(root), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (privateFile(await file.stat())) return (await file.readFile("utf8")).trim();
  } catch { /* Keep filesystem errors and token contents private. */ }
  finally { await file?.close(); }
  fail("Check the Tailscale API token file and its permissions on the server.");
}

export function secureTokenOrigin(origin) {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && url.origin === origin;
  } catch { return false; }
}

export async function deleteDevice(target, options, root, recheck, send) {
  const token = options.useServerToken === true ? await serverToken(root) : options.apiToken;
  if (typeof token !== "string" || !/^tskey-api-[A-Za-z0-9_-]{12,512}$/.test(token)) {
    fail("Use a Tailscale API access token with device removal permission.");
  }
  const url = "https://api.tailscale.com/api/v2/device/" + target.id;
  // No credentials in Docker commands, task history, redirects or errors.
  async function call(method) {
    try {
      const response = await send(url, {
        method, redirect: "error", signal: AbortSignal.timeout(10000),
        headers: { Authorization: "Basic " + Buffer.from(token + ":").toString("base64") }
      });
      if ([401, 403].includes(response.status)) fail("Tailscale denied access. Check the token and its device removal permission.");
      if (response.status === 404) fail("Device not found. Check the account in Tailscale or choose local removal.");
      if (response.status !== 200 && !(method === "DELETE" && response.status === 204)) throw new Error();
      if (method === "GET") return await response.json();
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      if (error instanceof NetworkError) throw error;
      fail(method === "GET" ? "Could not verify the device with Tailscale. Try again."
        : "Device removal could not be confirmed. Check Tailscale before retrying. The local installation was kept.");
    }
  }
  const device = await call("GET");
  if (device?.nodeId !== target.id || device.isExternal || !Array.isArray(device.addresses) ||
      !device.addresses.includes(target.ip)) {
    fail("The Tailscale device does not match this installation. Nothing was removed.");
  }
  await recheck();
  await call("DELETE");
}
