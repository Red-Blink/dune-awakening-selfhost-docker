import { describe, expect, it } from "vitest";

// A module import has no file extension, and the bundler tries .ts before .tsx. On a case-insensitive file system (Windows, the
// default on macOS) two modules in one folder whose names differ only by case (or only by extension) then resolve to the wrong
// file. Linux hides the problem, so this test fails on any host when such a pair exists.
describe("source file names", () => {
  it("no two modules in a folder share a name once case and extension are ignored", () => {
    const files = Object.keys(import.meta.glob("./**/*.{ts,tsx,js,jsx}", { query: "?url" })).filter((path) => !/\.d\.ts$/.test(path));
    expect(files.length).toBeGreaterThan(100);
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const file of files) {
      const name = file.replace(/\.(ts|tsx|js|jsx)$/, "").toLowerCase();
      const earlier = seen.get(name);
      if (earlier) clashes.push(`${earlier} and ${file}`);
      else seen.set(name, file);
    }
    expect(clashes).toEqual([]);
  });
});
