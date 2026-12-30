import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Facts } from "./controls";

describe("Facts", () => {
  it("gives a long value its own line and leaves short ones in columns", () => {
    render(<Facts items={[["File", <span data-no-translate>dune-db-Dawnspire__20261230-094510.backup</span>], ["Size", "1.79 MB"], ["Empty", ""]]} />);
    expect(screen.getByText("File").parentElement).toHaveClass("long");
    expect(screen.getByText("Size").parentElement).not.toHaveClass("long");
    expect(screen.queryByText("Empty")).toBeNull();
  });
});
