// SSH access to a source server on another host (Server Transfer Import).
//
// A CubeCoders AMP Dune instance only listens on 127.0.0.1 of its own host, so
// a Dune Docker console on another machine reaches it through an SSH tunnel:
// `ssh -N -L <local>:127.0.0.1:<DUNE_PG_PORT> user@amp-host`. The console
// image ships the OpenSSH client; nothing is installed for this.
//
// The private key is only written to a private temporary directory for the
// lifetime of one request and removed afterwards; it is never stored, logged
// or audited. Host keys are pinned trust-on-first-use in
// runtime/generated/server-transfer-known_hosts, so a changed host key is
// refused on later connections.

import { spawn } from "node:child_process";
import { createServer, createConnection } from "node:net";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ServerTransferError } from "./serverTransfer.js";

const SSH_TIMEOUT_SECONDS = 10;
const TUNNEL_READY_TIMEOUT_MS = 15000;
// Every AMP instance keeps its ports in duneawakening/server/state/ports.env.
const AMP_PORTS_GLOB = "/home/amp/.ampdata/instances/*/duneawakening/server/state/ports.env";

export function normalizeSshSettings(input) {
  if (!input || typeof input !== "object" || !String(input.host || "").trim()) return null;
  const host = String(input.host).trim();
  const port = Number(input.port ?? 22);
  const user = String(input.user || "").trim();
  const privateKey = String(input.privateKey || "").replace(/\r\n/g, "\n").trim();
  const password = input.password == null ? "" : String(input.password);
  const instance = String(input.instance || "").trim();
  if (!/^[A-Za-z0-9._:-]{1,253}$/.test(host)) throw new ServerTransferError("Invalid SSH host.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ServerTransferError("Invalid SSH port.");
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(user)) throw new ServerTransferError("Invalid SSH user.");
  if (password && privateKey) throw new ServerTransferError("Use either an SSH password or a private key, not both.");
  if (password) {
    if (password.length > 1024 || /[\r\n]/.test(password)) throw new ServerTransferError("Invalid SSH password.");
  } else if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----\n[\s\S]+\n-----END [A-Z ]*PRIVATE KEY-----$/.test(privateKey) || privateKey.length > 16384) {
    throw new ServerTransferError("Enter the SSH password, or paste the SSH private key in OpenSSH or PEM format (the whole block including the BEGIN and END lines).");
  }
  if (instance && !/^[A-Za-z0-9._-]{1,64}$/.test(instance)) throw new ServerTransferError("Invalid AMP instance name.");
  return password
    ? { host, port, user, password, instance }
    : { host, port, user, privateKey: `${privateKey}\n`, instance };
}

// Parses `grep -H DUNE_PG_PORT .../instances/<name>/.../ports.env` output.
export function parseAmpPorts(output) {
  const instances = [];
  for (const line of String(output || "").split("\n")) {
    const match = line.match(/\/instances\/([^/]+)\/duneawakening\/server\/state\/ports\.env:DUNE_PG_PORT=(\d{1,5})\s*$/);
    if (match) instances.push({ instance: match[1], port: Number(match[2]) });
  }
  return instances;
}

export function pickAmpPort(instances, wanted = "") {
  if (wanted) {
    const match = instances.find((entry) => entry.instance === wanted);
    if (!match) throw new ServerTransferError(`AMP instance "${wanted}" was not found on the SSH host.`, { statusCode: 404, code: "amp_instance_missing", details: { instances: instances.map((i) => i.instance) } });
    return match;
  }
  if (!instances.length) {
    throw new ServerTransferError("No AMP Dune instance was found on the SSH host (no readable duneawakening/server/state/ports.env). Enter the database port by hand, or use an SSH user that can read the AMP instance folders.", { statusCode: 404, code: "amp_instance_missing" });
  }
  if (instances.length > 1) {
    throw new ServerTransferError(`Several AMP Dune instances were found: ${instances.map((i) => i.instance).join(", ")}. Enter the instance name.`, { statusCode: 409, code: "amp_instance_ambiguous", details: { instances: instances.map((i) => i.instance) } });
  }
  return instances[0];
}

function freeLocalPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function portAccepts(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

// Messages from ssh that tell the operator what to fix, without echoing
// anything sensitive.
export function sshFailureMessage(stderr, ssh) {
  const text = String(stderr || "");
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(text)) {
    return `The SSH host key of ${ssh.host} does not match the one this console saw before. If the server was reinstalled, remove its line from runtime/generated/server-transfer-known_hosts.`;
  }
  if (/Permission denied/i.test(text)) {
    return ssh.password
      ? `SSH login to ${ssh.user}@${ssh.host} was refused. Check user and password, and that the SSH server allows password login for this user (PasswordAuthentication; for root also PermitRootLogin yes).`
      : `SSH login to ${ssh.user}@${ssh.host} was refused. Check the user and that the public key is in its authorized_keys. Keys with a passphrase are not supported.`;
  }
  if (/Could not resolve hostname/i.test(text)) return `The SSH host ${ssh.host} could not be resolved.`;
  if (/Connection refused|timed out|No route to host/i.test(text)) return `No SSH connection to ${ssh.host}:${ssh.port}. Check the address, the port and the firewall.`;
  if (/invalid format|error in libcrypto|load key/i.test(text)) return "The SSH private key could not be read. Paste the whole key without a passphrase.";
  return `SSH to ${ssh.host} failed.`;
}

// Key login runs in BatchMode. Password login feeds the password through
// SSH_ASKPASS (forced, no terminal) from a private 0600 file; the password is
// never on a command line or in the environment.
function sshAuthArgs(ssh, secretFile) {
  if (ssh.password) {
    return ["-o", "BatchMode=no", "-o", "PubkeyAuthentication=no", "-o", "PreferredAuthentications=password,keyboard-interactive", "-o", "NumberOfPasswordPrompts=1"];
  }
  return ["-i", secretFile, "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes"];
}

function sshBaseArgs(ssh, secretFile, knownHosts) {
  return [
    ...sshAuthArgs(ssh, secretFile),
    "-p", String(ssh.port),
    "-o", `ConnectTimeout=${SSH_TIMEOUT_SECONDS}`,
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", `UserKnownHostsFile=${knownHosts}`,
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=4",
    "-o", "LogLevel=ERROR"
  ];
}

function runSsh(args, timeoutMs, env) {
  return new Promise((resolve) => {
    const child = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"], env, detached: Boolean(env?.SSH_ASKPASS) });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(error.message) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

// Opens the tunnel and returns { port, instance, close }. `remotePort` is the
// source database port on the SSH host; when it is empty the AMP instance's
// DUNE_PG_PORT is read over the same SSH login.
export async function openSourceTunnel(ssh, { remotePort = null, knownHostsFile }) {
  const dir = mkdtempSync(join(tmpdir(), "server-transfer-"));
  chmodSync(dir, 0o700);
  const keyFile = join(dir, "key");
  let env;
  if (ssh.password) {
    writeFileSync(keyFile, `${ssh.password}\n`, { mode: 0o600 });
    const askpass = join(dir, "askpass");
    writeFileSync(askpass, `#!/bin/sh\nexec cat '${keyFile}'\n`, { mode: 0o700 });
    env = { ...process.env, SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: "force", DISPLAY: process.env.DISPLAY || "none" };
  } else {
    writeFileSync(keyFile, ssh.privateKey, { mode: 0o600 });
  }
  mkdirSync(dirname(knownHostsFile), { recursive: true });
  const base = sshBaseArgs(ssh, keyFile, knownHostsFile);
  const target = `${ssh.user}@${ssh.host}`;
  let child = null;
  const cleanup = () => {
    if (child && child.exitCode === null) child.kill("SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    let instance = null;
    let port = remotePort;
    if (!port) {
      const probe = await runSsh([...base, target, `grep -H DUNE_PG_PORT ${AMP_PORTS_GLOB} 2>/dev/null || sudo -n grep -H DUNE_PG_PORT ${AMP_PORTS_GLOB} 2>/dev/null; true`], (SSH_TIMEOUT_SECONDS + 10) * 1000, env);
      if (probe.code !== 0) throw new ServerTransferError(sshFailureMessage(probe.stderr, ssh), { statusCode: 502, code: "ssh_failed" });
      ({ instance, port } = pickAmpPort(parseAmpPorts(probe.stdout), ssh.instance));
    }
    const localPort = await freeLocalPort();
    let stderr = "";
    child = spawn("ssh", [...base, "-N", "-o", "ExitOnForwardFailure=yes", "-L", `127.0.0.1:${localPort}:127.0.0.1:${port}`, target], { stdio: ["ignore", "ignore", "pipe"], env, detached: Boolean(env) });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const deadline = Date.now() + TUNNEL_READY_TIMEOUT_MS;
    while (!(await portAccepts(localPort))) {
      if (child.exitCode !== null) throw new ServerTransferError(sshFailureMessage(stderr, ssh), { statusCode: 502, code: "ssh_failed" });
      if (Date.now() > deadline) throw new ServerTransferError(`The SSH tunnel to ${ssh.host} did not come up in time.`, { statusCode: 504, code: "ssh_failed" });
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return { port: localPort, remotePort: port, instance, close: cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
