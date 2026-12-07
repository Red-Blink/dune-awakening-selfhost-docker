import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RowNameWithPicture } from "./RowNameWithPicture";
import { ITEM_PICTURE_PLACEHOLDER } from "./researchRowPictures";

const imageOf = (name: string) => screen.getByText(name).closest(".playerAdmin_rowName")?.querySelector("img") as HTMLImageElement;

describe("RowNameWithPicture", () => {
  it("shows the item picture next to the name: decorative, lazy, small and a fixed size", () => {
    render(<RowNameWithPicture src="/images/items/HarkAr5.png" name="House Karpov 38" />);
    const img = imageOf("House Karpov 38");
    expect(img.getAttribute("src")).toBe("/images/items/HarkAr5.png");
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("width")).toBe("40");
    expect(img.getAttribute("height")).toBe("40");
    expect(img.getAttribute("data-row-picture")).toBe("game");
  });

  it("shows the placeholder picture for a row without an item", () => {
    render(<RowNameWithPicture src="" name="Mystery" />);
    const img = imageOf("Mystery");
    expect(img.getAttribute("src")).toBe(ITEM_PICTURE_PLACEHOLDER);
    expect(img.getAttribute("data-row-picture")).toBe("placeholder");
    expect(img.getAttribute("alt")).toBe("");
  });

  it("falls back to the placeholder when the picture fails to load, and stops there", () => {
    render(<RowNameWithPicture src="/images/items/Gone.png" name="Gone" />);
    fireEvent.error(imageOf("Gone"));
    expect(imageOf("Gone").getAttribute("src")).toBe(ITEM_PICTURE_PLACEHOLDER);
    fireEvent.error(imageOf("Gone"));
    expect(imageOf("Gone").getAttribute("src")).toBe(ITEM_PICTURE_PLACEHOLDER);
  });

  it("starts over when the row shows another item", () => {
    const { rerender } = render(<RowNameWithPicture src="/images/items/Gone.png" name="Row" />);
    fireEvent.error(imageOf("Row"));
    rerender(<RowNameWithPicture src="/images/items/HarkAr5.png" name="Row" />);
    expect(imageOf("Row").getAttribute("src")).toBe("/images/items/HarkAr5.png");
  });
});
