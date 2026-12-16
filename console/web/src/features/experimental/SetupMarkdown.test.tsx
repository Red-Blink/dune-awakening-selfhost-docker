import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { SetupMarkdown } from "./SetupMarkdown";

const NOTES = [
  "# Client Setup",
  "",
  "This opens the **GM Interface** on *your* PC.",
  "It needs your `FLS ID`.",
  "",
  "> Only for **self-hosted** servers.",
  "",
  "---",
  "",
  "## 1. Copy the files",
  "",
  "1. Unzip it first:",
  "   `dwmapi.dll` and a `ue4ss\\` folder.",
  "2. Press **F8**.",
  "   - **Allowed** → it opens.",
  "   - **Not allowed** → nothing happens.",
  "",
  "- Default: `Win64\\`",
  "",
  "```",
  "-nobattleye",
  "├── dwmapi.dll",
  "```",
].join("\n");

test("renders headings, emphasis, code, lists, quotes and rules", () => {
  const { container } = render(<SetupMarkdown markdown={NOTES} />);
  expect(screen.getByRole("heading", { level: 5, name: "Client Setup" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 6, name: "1. Copy the files" })).toBeInTheDocument();
  expect(screen.getByText("GM Interface").tagName).toBe("STRONG");
  expect(screen.getByText("your").tagName).toBe("EM");
  expect(screen.getByText("FLS ID").tagName).toBe("CODE");
  expect(container.querySelector("blockquote")?.textContent).toBe("Only for self-hosted servers.");
  expect(container.querySelectorAll("hr")).toHaveLength(1);

  const ordered = container.querySelector("ol")!;
  const steps = ordered.querySelectorAll(":scope > li");
  expect(steps).toHaveLength(2);
  // The indented line continues step 1; the dashes nest under step 2.
  expect(steps[0].textContent).toBe("Unzip it first: dwmapi.dll and a ue4ss\\ folder.");
  expect(steps[1].querySelectorAll("ul > li")).toHaveLength(2);
  expect(container.querySelectorAll(":scope .gm-markdown > ul > li")).toHaveLength(1);

  expect(container.querySelector("pre")?.textContent).toBe("-nobattleye\n├── dwmapi.dll");
});

test("shows markup in the notes as text, never as HTML", () => {
  const { container } = render(<SetupMarkdown markdown={'Hi <img src=x onerror="alert(1)"> **<b>x</b>**'} />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("b")).toBeNull();
  expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
});
