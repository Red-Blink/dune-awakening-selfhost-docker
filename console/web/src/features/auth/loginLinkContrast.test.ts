import { describe, expect, it } from "vitest";
import stylesheet from "../../styles.css?raw";

// The sign-in secondary links ("Lost access to your authenticator?", "Back to
// sign in", the dialog Cancel) are the only way into the recovery flow. They
// sat at 12.5px in #817763, about 4.2:1 on the panel, under the 4.5:1 that
// small text needs.
function luminance(hex: string) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}
function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe(".login-password-toggle", () => {
  const rule = stylesheet.match(/\.login-password-toggle\s*\{([^}]*)\}/)?.[1] ?? "";

  it("is readable on the sign-in panel and on the dialog panel", () => {
    const colour = rule.match(/color:\s*(#[0-9a-f]{6})/i)?.[1] ?? "";
    expect(colour).not.toBe("");
    expect(contrast(colour, "#111316")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colour, "#171a1d")).toBeGreaterThanOrEqual(4.5);
  });

  it("is at least 14px", () => {
    expect(rule).toMatch(/font-size:\s*14px/);
  });
});
