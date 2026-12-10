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

  // Every Maps load starts with GET /api/maps (maps:read), so a write grant on
  // its own would open a page that only shows errors. The built-in tiers always
  // pair the write grants with maps:read; this pins the rule.
  it("opens Maps only with maps:read, whatever write grants the role also holds", () => {
    expect(canOpenPage("Maps", accessFor(["maps:read"]))).toBe(true);
    expect(canOpenPage("Maps", accessFor(["sietches:write", "deepdesert:write", "maps:spawn"]))).toBe(false);
    expect(canOpenPage("Maps", accessFor(["maps:read", "sietches:write"]))).toBe(true);
  });
});
