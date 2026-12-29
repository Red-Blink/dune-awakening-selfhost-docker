import { fireEvent, screen } from "@testing-library/react";

const SECTION: Record<string, string> = {
  Crafting: "Progress", Research: "Progress", Skills: "Progress", Journey: "Progress", "Building Sets": "Progress", Customizations: "Progress",
  Blueprints: "Assets", Bases: "Assets", Vehicles: "Assets", Combat: "Overview", "Quick Rewards": "Inventory"
};

/** Test helper: opens a section of the player dossier and the folded tool in it, like an admin does. */
export function openSection(name: string) {
  fireEvent.click(screen.getByRole("tab", { name: SECTION[name] || name }));
  if (name === "Quick Rewards") fireEvent.click(screen.getByRole("button", { name }));
  const tool = document.querySelector<HTMLDetailsElement>(`[data-tool="${name === "Admin" ? "Repairs" : name}"]`);
  if (tool && !tool.open) fireEvent.click(tool.querySelector("summary")!);
}
