import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { promisify } from "node:util";
import { isIPv4 } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { deleteDevice, hasServerToken, NetworkError, removalTarget } from "./tailscaleDevice.js";

const run = promisify(execFile);
const name = "dune-private-tailscale";
const image = "tailscale/tailscale@sha256:72c1e19e0aedca96b8533bbb0b4368564410ff20b17e53b804eb6c1f04a31be4"; // 1.104.7
const label = "io.github.red-blink.dune-selfhost.private-network";
const launch = String.raw`set -eu
# All rules apply exclusively to this container's tunnel. Filter before
# Docker can translate a published port to a different destination.
chain=DUNE_TS_GAME
link=dunets0
[ ! -e /sys/class/net/$link ] || exit 1
clear() {
  for tool in iptables-nft ip6tables-nft; do
    "$tool" -w 5 -t raw -D PREROUTING -i "$link" -j "$chain" 2>/dev/null || :
    "$tool" -w 5 -t raw -F "$chain" 2>/dev/null || :
    "$tool" -w 5 -t raw -X "$chain" 2>/dev/null || :
  done
}
clear
trap clear EXIT
for tool in iptables-nft ip6tables-nft; do
  rule() { "$tool" -w 5 -t raw "$@"; }
  rule -N "$chain"
  if [ "$tool" = iptables-nft ]; then
    for port in "$1" "$2"; do
      rule -A "$chain" -d 100.64.0.0/10 -m addrtype --dst-type LOCAL -p tcp --dport "$port" -j RETURN
    done
    rule -A "$chain" -d 100.64.0.0/10 -m addrtype --dst-type LOCAL -p udp --dport "$3" -j RETURN
  fi
  rule -A "$chain" -j DROP
  rule -I PREROUTING 1 -i "$link" -j "$chain"
done
tailscaled --tun="$link" --statedir=/var/lib/tailscale --no-logs-no-support &
pid=$!
stop() { kill -TERM "$pid" 2>/dev/null || :; wait "$pid" || :; exit 0; }
trap stop TERM INT
wait "$pid"`;
const actions = new Set(["install", "connect", "disconnect", "remove", "remove-device", "start"]);
const managedInterface = "dunets0";

export function privateNetworkAllowed(config, session, bearer) {
  return !config.authDisabled && !config.mockMode && !bearer && session?.tier === "owner";
}

export function loginAddress(raw) {
  return typeof raw === "string" && /^https:\/\/login\.tailscale\.com\/a\/[a-zA-Z0-9_-]{5,256}$/.test(raw) ? raw : null;
}

function fail(message) { throw new NetworkError(message); }

async function docker(args, timeout = 8000) {
  // Never log command output. Tailscale status contains private account data.
  const { stdout } = await run("docker", args, { timeout, maxBuffer: 1024 * 1024 });
  return stdout.trim();
}

export function gamePorts(config) {
  const p = config.ports;
  const tcp = [p.rmqGame, p.rmqGameHttp];
  const protectedPorts = [22, 80, 443, 2375, 2376, 5432, 8088, 8797, config.port, p.postgres,
    p.rmqAdmin, p.rmqGameLocalHttp, p.director, p.textRouter, p.metricsPrometheus];
  const udp = [p.clientBase, p.clientBase + p.worldPortOffset];
  if (![...tcp, ...udp].every(v => Number.isInteger(v) && v > 0 && v <= 65535) ||
      udp[1] <= udp[0] || tcp[0] === tcp[1] || tcp.some(v => protectedPorts.includes(v))) {
    fail("Check for overlapping game and management ports before setting up Tailscale.");
  }
  return { tcp, udp };
}

export function createPrivateNetwork(config, inventory, execute = docker, wait = delay, send = fetch) {
  let busy = false;
  const cli = (id, ...args) => execute(["exec", id, "tailscale", ...args]);
  async function gameBinding(address) {
    try {
      const ids = await execute(["ps", "-q", "--filter", "name=^/dune-server-(survival-1|overmap)$"]);
      if (!ids) return "stopped";
      const values = await execute(["inspect", "-f",
        '{{range .Config.Env}}{{if eq (index (split . "=") 0) "POD_IP"}}{{println (index (split . "=") 1)}}{{end}}{{end}}',
        ...ids.split("\n")]);
      const ips = values.split(/\s+/);
      if (ips.length !== ids.split("\n").length || !ips.every(isIPv4)) return "unknown";
      if (ips.every(ip => ip === address)) return "matched";
      return ips.includes(address) ? "partial" : "different";
    } catch { return "unknown"; }
  }
  async function inspect() {
    const rows = await execute(["ps", "-a", "--no-trunc", "--filter", "name=^/" + name + "$",
      "--format", '{{.ID}} {{.State}} {{.Label "' + label + '"}}']);
    if (!rows) return null;
    const [id, state, marker] = rows.split(" ");
    if (!/^[a-f0-9]{64}$/.test(id) || marker !== "v1") fail("A different container is using the Tailscale service name. It has been left untouched.");
    const metadata = await execute(["inspect", "-f", '{{.Config.Image}} {{index .Config.Labels "dune.network.ports"}}', id]);
    const [ref, ports] = metadata.split(" ");
    if (ref !== image) fail("The existing Tailscale service has a different image. Check it on the host.");
    return { id, state, ports };
  }

  async function read(client, includeLogin = false, captureTarget) {
    const { addresses, selected } = await inventory();
    const external = addresses.find(item => /^tailscale\d*$/i.test(item.interface));
    const assigned = addresses.find(item => item.interface === managedInterface);
    const ports = gamePorts(config);
    const stamp = [...ports.tcp, ...ports.udp].join("-");
    const service = { state: "absent", ip: null, selected, managed: !!client, busy, ports };
    if (!client) {
      if (external) return { ...service, state: "external", ip: external.address, binding: await gameBinding(external.address) };
      if (assigned || readdirSync("/sys/class/net").some(dev => /^(tailscale\d*|dunets0)$/i.test(dev))) {
        return { ...service, state: "external" };
      }
      return service;
    }
    service.outdated = client.ports !== stamp;
    if (client.state !== "running") return { ...service, state: client.state === "restarting" ? "failed" : "stopped" };
    let status;
    try {
      status = JSON.parse(await cli(client.id, "status", "--json", "--peers=false"));
    } catch {
      return { ...service, state: "starting" };
    }
    const ip = status.TailscaleIPs?.find(v => isIPv4(v)) || null;
    const ready = ip && ip === assigned?.address && status.Self?.Online !== false;
    const states = { NeedsLogin: "login", NeedsMachineAuth: "approval", Stopped: "offline",
      Starting: "starting", Running: ready ? "connected" : "waiting" };
    service.state = states[status.BackendState] || "failed";
    service.ip = ip;
    const target = removalTarget(client.id, status);
    if (target) {
      service.removalProof = target.proof;
      service.serverToken = await hasServerToken(config.repoRoot);
      service.ip ||= target.ip;
      captureTarget?.(target);
    }
    if (ready || target) service.binding = await gameBinding(service.ip);
    if (includeLogin && service.state === "login") service.loginUrl = loginAddress(status.AuthURL);
    return service;
  }

  async function mutate(action, options) {
    const client = await inspect();
    let target;
    const info = await read(client, false, value => { target = value; });
    if (action === "install") {
      if (client || info.state !== "absent") fail("An existing Tailscale installation was detected. Manage it on the server.");
      const { tcp, udp } = info.ports;
      try {
        await execute(["run", "-d", "--name", name, "--network", "host", "--restart", "unless-stopped",
          "--label", label + "=v1", "--label", "dune.network.ports=" + [...tcp, ...udp].join("-"),
          "--device", "/dev/net/tun", "--cap-add", "NET_ADMIN", "--log-driver", "none",
          "--volume", "/var/lib/tailscale", "--entrypoint", "sh", image,
          "-ec", launch, "dune-network", ...tcp.map(String), udp.join(":")], 120000);
      } catch {
        fail("Could not start Tailscale. Check Docker Hub access, host networking and /dev/net/tun on the Linux server.");
      }
      await wait(600);
      return read(await inspect());
    }
    if (!client) fail("Set up Tailscale on the server first.");
    if (action === "start") {
      if (info.state !== "stopped") fail("Refresh the service status before starting it.");
      await execute(["start", client.id]);
    } else if (action === "connect") {
      if (info.outdated) fail("Game ports have changed. Reinstall the managed connection before connecting.");
      if (!["login", "offline", "approval"].includes(info.state)) fail("Refresh the connection status before signing in.");
      if (info.state === "approval") return info;
      await execute(["exec", "-d", client.id, "tailscale", "up", "--json", "--timeout=5m",
        "--accept-dns=false", "--accept-routes=false", "--netfilter-mode=off", "--hostname=dune-server"]);
      for (let i = 0; i < 16; i++) {
        await wait(500);
        const next = await read(client, true);
        if (next.loginUrl || ["connected", "approval"].includes(next.state)) return next;
      }
      fail("Sign-in is taking longer than expected. Check the server connection and try again.");
    } else {
      const mayBeSelected = info.selected !== "auto" && (info.selected === info.ip ||
        (!info.ip && /^100\./.test(info.selected)));
      if (mayBeSelected) fail("Switch Local IP to Automatic or another address before disconnecting Tailscale.");
      if (info.binding === "matched" || info.binding === "partial") {
        fail("Game servers are still using Tailscale. Wait for the restart to finish, then check the connection.");
      }
      if (action === "disconnect") {
        await cli(client.id, "down");
      } else if (action === "remove" || action === "remove-device") {
        if (action === "remove-device") {
          if (!target || options.removalProof !== target.proof) fail("Check the connection and confirm the current device again.");
          const safe = state => ["different", "stopped"].includes(state.binding);
          if (!safe(info)) fail("Verify that the running game servers have switched away from Tailscale first.");
          await deleteDevice(target, options, config.repoRoot, async () => {
            const current = await read(await inspect());
            if (current.removalProof !== target.proof || current.selected === target.ip || !safe(current)) {
              fail("The device or server address changed. Check the connection before removing it.");
            }
          }, send);
        }
        try {
          if (client.state !== "exited" && client.state !== "created") await execute(["stop", "--time", "12", client.id], 20000);
          await execute(["rm", "-v", client.id]);
        } catch (error) {
          if (action === "remove-device") fail("The device was removed from Tailscale. Check the connection and retry local removal.");
          throw error;
        }
      }
    }
    const next = await read(await inspect());
    // Report the address observed immediately before local removal, never a
    // client-supplied address or an IP from a newly discovered installation.
    if (action === "remove") next.removedIp = info.ip;
    return next;
  }

  return async function request(action, options = {}) {
    const write = action !== undefined;
    if (write && !actions.has(action)) return { status: 400, error: "Unknown private network action." };
    if (write && busy) return { status: 409, error: "A private network change is already in progress." };
    if (write) busy = true;
    try {
      const value = write ? await mutate(action, options) : await read(await inspect());
      return { status: 200, value: { ...value, busy: !write && busy } };
    } catch (error) {
      return { status: error instanceof NetworkError ? 409 : 503, error: error instanceof NetworkError
        ? error.message : "Could not reach the private network service. Check Docker and try again." };
    } finally {
      if (write) busy = false;
    }
  };
}
