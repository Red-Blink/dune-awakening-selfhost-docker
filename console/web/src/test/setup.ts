import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { setConsoleAccess } from "../lib/consoleAccess";

// The default 1s wait for findBy*/waitFor is too tight when CI runs the whole
// suite in parallel: multi-step wizard tests timed out there while passing alone.
// A longer ceiling only costs time when a test is genuinely failing.
configure({ asyncUtilTimeout: 10000 });

// Standalone feature tests explicitly represent the local owner session.
// App tests replace this with their real /auth/me fixture during bootstrap.
beforeEach(() => setConsoleAccess("ready", { username: "owner", displayName: "Owner", tier: "owner" }, ["*"]));

afterEach(() => {
  cleanup();
  setConsoleAccess("loading");
});
