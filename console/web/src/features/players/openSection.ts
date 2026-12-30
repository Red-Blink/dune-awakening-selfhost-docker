import { fireEvent, screen } from "@testing-library/react";

const SECTION: Record<string, string> = {
  Crafting: "Progress", Research: "Progress", Skills: "Progress", Journey: "Progress", "Building Sets": "Progress", Customizations: "Progress",
  Blueprints: "Assets", Bases: "Assets", Vehicles: "Assets", Combat: "Overview", "Quick Rewards": "Inventory"
};

/** Test helper: opens a section of the player dossier and the tool in it, like an admin does. */
export function openSection(name: string) {
  fireEvent.click(screen.getByRole("tab", { name: SECTION[name] || name }));
  const tool = document.querySelector<HTMLButtonElement>(`button[data-tool="${name}"]`);
  if (tool && tool.getAttribute("aria-expanded") !== "true") fireEvent.click(tool);
}
