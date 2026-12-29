// @vitest-environment node
import { describe, expect, it } from "vitest";
import { scopeSelector, scopeStyles } from "../../scripts/frame-styles.mjs";

const FLOATING = '[data-shell-frame="floating"]';

describe("Styles of the floating frame", () => {
  it("limits a selector to a frame without adding weight", () => {
    expect(scopeSelector(".sp-card", FLOATING)).toBe(`:where(:root${FLOATING}) .sp-card`);
    expect(scopeSelector(":root", FLOATING)).toBe(`:root:where(${FLOATING})`);
  });

  it("handles lists, media queries and kept selectors, and renames keyframes", () => {
    const css = scopeStyles("@keyframes rise { from { opacity: 0; } } .a, .b { animation: rise 1s; } @media (width < 9px) { .new .a { color: red; } }", { frame: FLOATING, rename: "hz-", keep: (selector) => selector.includes(".new") });
    expect(css).toContain("@keyframes hz-rise { from {");
    expect(css).toContain(`:where(:root${FLOATING}) .a, :where(:root${FLOATING}) .b { animation: hz-rise 1s; }`);
    expect(css).toContain("{ .new .a { color: red; } }");
  });
});
