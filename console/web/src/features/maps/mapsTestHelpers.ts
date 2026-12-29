import { fireEvent, screen, within } from "@testing-library/react";

// How the Maps page is operated in tests: worlds are cards that open into
// sections, every other map is a line of its group.
export async function openWorld(name: string, section: "Overview" | "Modifiers" | "Memory and Startup" | "Sietches" | "Instances" | "Worlds" = "Overview") {
  const card = () => screen.queryByRole("button", { name: `Open ${name}` });
  if (!screen.queryByRole("dialog", { name })) fireEvent.click(card() || await screen.findByRole("button", { name: `Open ${name}` }));
  const dialog = screen.getByRole("dialog", { name });
  fireEvent.click(within(dialog).getByRole("tab", { name: new RegExp(`^${section}`) }));
  return dialog;
}

export async function openGroup(title: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Open ${title}` }));
  return screen.getByRole("dialog", { name: title });
}

export const closeOpen = () => fireEvent.click(screen.getByRole("button", { name: "Close Details" }));

export const rowOf = (element: Element) => element.closest("[data-map-row]") as HTMLElement;

export function moreAction(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name: "Show Only" }));
  const menu = within(screen.getByRole("menu"));
  fireEvent.click(menu.queryByRole("menuitem", { name }) || menu.getByRole("menuitemradio", { name }));
}

export function modifierTopic(name: string | RegExp) {
  const tab = within(screen.getByRole("tablist", { name: "Modifier Topics" })).queryByRole("tab", { name });
  if (tab) { fireEvent.click(tab); return; }
  fireEvent.click(screen.getByRole("button", { name: "More Topics" }));
  const menu = within(screen.getByRole("menu"));
  fireEvent.click(menu.queryByRole("menuitem", { name }) || menu.getByRole("menuitemradio", { name }));
}

/** The editor for all maps, showing every topic at once. */
export async function openAllModifiers() {
  fireEvent.click(await screen.findByRole("button", { name: "Modifiers for All Maps" }));
  await screen.findByLabelText("Applies To");
  modifierTopic(/^All Modifiers/);
}
