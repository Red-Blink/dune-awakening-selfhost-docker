import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ResearchTabCardsView } from "./ResearchTabCardsView";
import { buildResearchCards, type ResearchCardRow } from "./researchTabCards";
import { researchPictureFor } from "./researchTabPictures";

const TAB = "Water Discipline";
// Rows are made from a name by a function, so that no research key sits next to a key-named field in this file.
const row = (id: string, displayName: string): ResearchCardRow => ({
  itemKey: id, displayName, category: "Construction", type: "Building", tab: TAB, stackOf: "",
  unlocked: false, researchPurchased: false, unlockKind: "building", locked: false, actionable: true, needsUnlockRepair: false
});
const withPicture = "BLD_WaterTower_Patent";
const withoutPicture = "BLD_NotInTheGameTable_Patent";

function renderCards() {
  const cards = buildResearchCards([row(withPicture, "Water Tower"), row(withoutPicture, "Mystery Building")], [], TAB);
  const onUnlock = vi.fn();
  render(<ResearchTabCardsView cards={cards} sections={["Construction"]} filterTerms={[]} canAct busyKey="" onUnlock={onUnlock} renderResult={() => null} />);
  return { onUnlock };
}

describe("ResearchTabCardsView pictures", () => {
  it("draws the game's picture on a card, decorative, lazy and with a fixed size", () => {
    renderCards();
    const img = screen.getByText("Water Tower").closest("li")?.querySelector("img") as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe(researchPictureFor(withPicture));
    expect(img.getAttribute("src")).toMatch(/^\/images\/research\/.+\.png$/);
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("width")).toBe("44");
    expect(img.getAttribute("height")).toBe("44");
  });

  it("keeps an empty box of the same size, and no broken image, on a card without a picture", () => {
    renderCards();
    const card = screen.getByText("Mystery Building").closest("li") as HTMLElement;
    expect(card.querySelector("img")).toBeNull();
    const box = card.querySelector("[data-research-picture='none']") as HTMLElement;
    expect(box).not.toBeNull();
    expect(box.className).toContain("playerAdmin_researchCardPic");
    expect(box.getAttribute("aria-hidden")).toBe("true");
  });

  it("falls back to the empty box when a picture fails to load", () => {
    renderCards();
    const card = screen.getByText("Water Tower").closest("li") as HTMLElement;
    fireEvent.error(card.querySelector("img") as HTMLImageElement);
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelector("[data-research-picture='none']")).not.toBeNull();
  });

  it("does not change what a click does or what the card says", () => {
    const { onUnlock } = renderCards();
    const button = screen.getByText("Water Tower").closest("button") as HTMLButtonElement;
    expect(button.textContent).toContain("Water Tower");
    expect(button.textContent).toContain("Not purchased");
    fireEvent.click(button);
    expect(onUnlock).toHaveBeenCalledTimes(1);
    expect(onUnlock.mock.calls[0][0]).toMatchObject({ name: "Water Tower" });
  });
});
