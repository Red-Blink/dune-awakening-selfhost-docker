import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PlayerCategoryIconRail } from "./PlayerCategoryIconRail";

describe("PlayerCategoryIconRail", () => {
  it("shows the Polar category as text because it has no icon picture", () => {
    const onChange = vi.fn();
    render(<PlayerCategoryIconRail options={["Combat", "Polar", "Uniques"]} value="" onChange={onChange} />);
    const polar = screen.getByTitle("Polar");
    expect(polar.querySelector("img")).toBeNull();
    expect(polar.textContent).toBe("Polar");
    expect(screen.getByTitle("Combat").querySelector("img")).not.toBeNull();
    fireEvent.click(polar);
    expect(onChange).toHaveBeenCalledWith("Polar");
  });
});
