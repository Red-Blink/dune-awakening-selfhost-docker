import { fireEvent, render, screen } from "@testing-library/react";
import { Bell, Settings2 } from "lucide-react";
import { beforeEach, expect, test, vi } from "vitest";
import { PageTabBar, usePageTabs, type PageTab } from "./PageTabs";

const skin = vi.hoisted(() => ({ editMode: false }));
vi.mock("../../skins/useSkinConfig", () => ({ useSkinConfig: () => [{ id: "default" }, skin.editMode, vi.fn()] }));

const TABS: PageTab[] = [
  { id: "one", label: "First", icon: Settings2, widgets: ["w.a", "w.b"] },
  { id: "two", label: "Second", icon: Bell, widgets: ["w.c"] }
];

function Page() {
  const tabs = usePageTabs("test.pageTab", TABS);
  return <>
    {!tabs.layoutEditMode && <PageTabBar tabs={TABS} active={tabs.active} onSelect={tabs.select} label="Test sections" idPrefix="test-tab" />}
    {["w.a", "w.b", "w.c"].map((id) => tabs.shows(id) ? <p key={id}>{id}</p> : null)}
  </>;
}

beforeEach(() => {
  window.localStorage.clear();
  skin.editMode = false;
});

test("shows the first tab's widgets and switches on click", () => {
  render(<Page />);
  expect(screen.getByRole("tablist", { name: "Test sections" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "First" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByText("w.a")).toBeVisible();
  expect(screen.getByText("w.b")).toBeVisible();
  expect(screen.queryByText("w.c")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Second" }));
  expect(screen.getByRole("tab", { name: "Second" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByText("w.c")).toBeVisible();
  expect(screen.queryByText("w.a")).toBeNull();
});

test("remembers the chosen tab and ignores an unknown stored value", () => {
  const { unmount } = render(<Page />);
  fireEvent.click(screen.getByRole("tab", { name: "Second" }));
  unmount();
  render(<Page />);
  expect(screen.getByRole("tab", { name: "Second" })).toHaveAttribute("aria-selected", "true");
  window.localStorage.setItem("test.pageTab", "gone");
  render(<Page />);
  expect(screen.getAllByRole("tab", { name: "First" }).at(-1)).toHaveAttribute("aria-selected", "true");
});

test("the skin layout editor shows every widget and no tab bar", () => {
  skin.editMode = true;
  render(<Page />);
  expect(screen.queryByRole("tablist")).toBeNull();
  for (const id of ["w.a", "w.b", "w.c"]) expect(screen.getByText(id)).toBeVisible();
});
