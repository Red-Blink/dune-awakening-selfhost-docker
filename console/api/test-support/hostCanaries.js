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
  `Public mode advertises ${CANARY.publicIp} while game UDP is bound on private host IP ${CANARY.lanIp}`,
  `Backup file: ${CANARY.hostDir}/backups/canary.dump`,
  `Contact: ${CANARY.email}`,
  ...KEPT_LINES
].join("\n");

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
    hostDir: detector(CANARY.hostDir, tempDir),
    email: detector(CANARY.email)
  };
}

export function hostClassesIn(text, patterns) {
  return Object.keys(patterns).filter((name) => patterns[name].test(text));
}
