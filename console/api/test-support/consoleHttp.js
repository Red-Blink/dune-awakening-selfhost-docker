import { spawn } from "node:child_process";

export function startTestConsole(env) {
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: new URL("../", import.meta.url),
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env, ADMIN_BIND_HOST: "127.0.0.1", ADMIN_BIND_PORT: "0" }
  });
  let output = "";
  let stdout = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => fail("Console did not report a listening address."), 20_000);
    function cleanup() {
      clearTimeout(timeout);
      child.stdout.off("data", readAddress);
      child.off("close", onClose);
    }
    function fail(message) {
      cleanup();
      reject(new Error(`${message}\n${output}`));
    }
    function onClose(code, signal) {
      fail(`Console stopped before listening (${signal ?? code}).`);
    }
    function readAddress(chunk) {
      stdout += chunk;
      const base = stdout.match(/API listening on (http:\/\/127\.0\.0\.1:\d+)\s/)?.[1];
      if (base) {
        cleanup();
        resolve(base);
      }
    }
    child.stdout.on("data", readAddress);
    child.once("close", onClose);
    child.once("error", (error) => fail(`Console failed to start: ${error.message}`));
  });

  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    try {
      await closed;
    } finally {
      clearTimeout(timeout);
    }
  }

  return { ready, stop, getOutput: () => output };
}
