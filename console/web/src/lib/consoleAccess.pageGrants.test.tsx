import { describe, expect, it } from "vitest";
import { canOpenPage, setConsoleAccess, useConsoleAccess } from "./consoleAccess";
import { renderHook } from "@testing-library/react";

function accessFor(actions: string[]) {
  setConsoleAccess("ready", { username: "role", displayName: "Role", tier: "admin" }, actions);
  return renderHook(() => useConsoleAccess()).result.current;
}

// A grant that has a button on a page must open that page, or the button is unreachable.
describe("page grants", () => {
  it("opens Server Control for a role whose only grant there is Redeploy or storage cleanup", () => {
    expect(canOpenPage("Server Control", accessFor(["setup:write"]))).toBe(true);
    expect(canOpenPage("Server Control", accessFor(["server:storage-cleanup"]))).toBe(true);
  });

  it("keeps Server Control closed for a role with nothing on it", () => {
    expect(canOpenPage("Server Control", accessFor(["players:read"]))).toBe(false);
  });
});
