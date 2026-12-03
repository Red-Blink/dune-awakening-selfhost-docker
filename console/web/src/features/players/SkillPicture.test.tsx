import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SkillPicture } from "./SkillPicture";

describe("SkillPicture", () => {
  it("renders a fixed-size lazy picture named after the skill", () => {
    render(<SkillPicture src="/images/skills/T_UI_IconAbilityEnergyCapsule_D.png" alt="Energy Capsule" />);
    const image = screen.getByRole("img", { name: "Energy Capsule" });
    expect(image).toHaveAttribute("src", "/images/skills/T_UI_IconAbilityEnergyCapsule_D.png");
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveAttribute("width", "40");
    expect(image).toHaveAttribute("height", "40");
  });

  it("renders a smaller school picture without a name (the heading beside it names the school)", () => {
    const { container } = render(<SkillPicture src="/images/skills/schools/T_UI_SkilltreeNavMentat_D.png" alt="" size="school" />);
    const image = container.querySelector("img");
    expect(image).toHaveAttribute("alt", "");
    expect(image).toHaveAttribute("width", "32");
    expect(container.querySelector(".playerAdmin_skillPicture--school")).not.toBeNull();
  });

  it("renders nothing when the skill has no picture", () => {
    const { container } = render(<SkillPicture src={null} alt="Energy Capsule" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the picture file fails to load", () => {
    const { container } = render(<SkillPicture src="/images/skills/missing.png" alt="Energy Capsule" />);
    fireEvent.error(screen.getByRole("img", { name: "Energy Capsule" }));
    expect(container).toBeEmptyDOMElement();
  });
});
