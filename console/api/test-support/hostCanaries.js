// Planted host details for the tests that check what each tier may read of the
// host. A dune script prints them the way a real status, ports or backup run
// does; a canary that turns up in a response a tier may not read is a leak.
// Every value is synthetic.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const CANARY = Object.freeze({
  lanIp: "192.168.77.88",
  publicIp: "45.33.77.99",
  hostDir: "/home/canaryhost/runtime",
  // A player's public address and an IPv6 address, as a log line of the game or a command prints them.
  playerIp: "203.0.113.50",
  ipv6: "2001:db8:77::99",
  email: "canary.person@example.invalid"
});

// Lines the console's pages read (a parsed status row, a port row, a key=value
// pair) stay in the output so a test can check the pages still get their text.
export const KEPT_LINES = Object.freeze([
  "OK   Game server listening 7782/udp",
  "Overall status: RUNNING",
  "AUTO_UPDATE_ENABLED=true"
]);

const DUNE_OUTPUT = [
  "=== Dune status ===",
  "Overall: RUNNING",
  `Server IP: ${CANARY.publicIp}`,
  `Public mode advertises ${CANARY.publicIp} while game UDP is bound on private host IP ${CANARY.lanIp}`,
  `Backup file: ${CANARY.hostDir}/backups/canary.dump`,
  `Contact: ${CANARY.email}`,
  `Player joined from ${CANARY.playerIp} (peer ip:${CANARY.ipv6}) via [${CANARY.ipv6}]:7782`,
  ...KEPT_LINES
].join("\n");

// A `docker` that prints the same kind of lines as the game containers' logs.
export const DOCKER_LOG_LINES = Object.freeze([
  `LogNet: Player login from ${CANARY.playerIp} bound to ${CANARY.lanIp}`,
  `LogNet: peer ip:${CANARY.ipv6} mapped ::ffff:${CANARY.lanIp}`,
  `LogInit: data in ${CANARY.hostDir}/saves; contact ${CANARY.email}`,
  "LogServer: Overall status RUNNING"
]);

export function plantDockerStub(binDir) {
  mkdirSync(binDir, { recursive: true });
  const file = join(binDir, "docker");
  writeFileSync(file, `#!/bin/sh\ncat <<'EOF'\n${DOCKER_LOG_LINES.join("\n")}\nEOF\nexit 0\n`);
  chmodSync(file, 0o755);
}

export function plantHostFiles(tempDir) {
  const write = (relative, text, mode) => {
    const file = join(tempDir, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (mode) chmodSync(file, mode);
  };
  write("runtime/scripts/dune", `#!/bin/sh\ncat <<'EOF'\n${DUNE_OUTPUT}\nEOF\nexit 0\n`, 0o755);
  write(".env", [
    `SERVER_PUBLIC_IP=${CANARY.publicIp}`,
    `SERVER_LOCAL_IP=${CANARY.lanIp}`,
    `DUNE_DATA_DIR=${CANARY.hostDir}`,
    `ADMIN_CONTACT_EMAIL=${CANARY.email}`,
    ""
  ].join("\n"));
  write("runtime/generated/battlegroup.env", `BATTLEGROUP_HOST=${CANARY.lanIp}\nBATTLEGROUP_PATH=${CANARY.hostDir}\n`);
}

// One detector per class: it finds the planted value, and for the host
// directory also the console's own data directory (it sits under the system temp
// folder in a test). Plain substring search.
function detector(...needles) {
  return { test: (text) => needles.some((needle) => text.includes(needle)) };
}

export function hostDetectors(tempDir) {
  return {
    lanIp: detector(CANARY.lanIp),
    publicIp: detector(CANARY.publicIp),
    playerIp: detector(CANARY.playerIp),
    ipv6: detector(CANARY.ipv6),
    hostDir: detector(CANARY.hostDir, tempDir),
    email: detector(CANARY.email)
  };
}

export function hostClassesIn(text, patterns) {
  return Object.keys(patterns).filter((name) => patterns[name].test(text));
}
