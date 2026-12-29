// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_SKIN_PRESETS, createDefaultSkinProfile } from "./skinDefaults";
import { applySkinProfile, clearSkinDomOverrides, hasDefaultNavigation, hasDefaultPage, isDefaultSkin, sanitizeSkinProfile, saveAndApplySkin } from "./skinEngine";
import { startLivelyMotion } from "./livelyMotion";
import { useSkinConfig } from "./useSkinConfig";
import { SpatialShell } from "../spatial/Shell";

const preset = (id: string) => structuredClone(BUILTIN_SKIN_PRESETS.find((skin) => skin.id === id)!);
const root = document.documentElement;

beforeEach(() => { window.localStorage.clear(); clearSkinDomOverrides(); root.removeAttribute("style"); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

describe("Dune Horizon presets", () => {
  it("sets the floating frame and removes it again with the standard skin", () => {
    saveAndApplySkin(preset("dune-horizon"));
    expect(root.dataset.shellFrame).toBe("floating");
    expect(root.dataset.motion).toBeUndefined();
    saveAndApplySkin(createDefaultSkinProfile());
    expect(root.dataset.shellFrame).toBeUndefined();
    expect(root.getAttribute("style") ?? "").toBe("");
  });

  it("marks movement only for the preset that asks for it", () => {
    applySkinProfile(preset("dune-horizon-motion"));
    expect(root.dataset.motion).toBe("lively");
    applySkinProfile(preset("dune-horizon"));
    expect(root.dataset.motion).toBeUndefined();
  });

  it("keeps older saved skins and unknown values on the standard frame", () => {
    const { frame: _frame, ...shell } = createDefaultSkinProfile().shell;
    expect(sanitizeSkinProfile({ ...createDefaultSkinProfile(), shell }).shell.frame).toBe("workspace");
    expect(sanitizeSkinProfile({ shell: { frame: "x" }, design: { motion: 3 } })).toMatchObject({ shell: { frame: "workspace" }, design: { motion: "calm" } });
    expect(isDefaultSkin(sanitizeSkinProfile({ shell: { frame: "floating" } }))).toBe(false);
  });

  it("leaves the frame alone when a skin moves the navigation", () => {
    const skin = preset("dune-horizon");
    skin.shell.position = "top-nav";
    applySkinProfile(skin);
    expect(root.dataset.shellFrame).toBeUndefined();
  });

  it("keeps the six sections and the standard pages until the skin changes them", () => {
    const skin = sanitizeSkinProfile(preset("dune-horizon"));
    expect(hasDefaultNavigation(skin)).toBe(true);
    expect(hasDefaultPage(skin, "Home")).toBe(true);
    skin.pages.Home.widgets[0].hidden = true;
    skin.navigation[0].items.reverse();
    expect(hasDefaultPage(skin, "Home")).toBe(false);
    expect(hasDefaultPage(skin, "Backups")).toBe(true);
    expect(hasDefaultNavigation(skin)).toBe(false);
    expect(hasDefaultNavigation(sanitizeSkinProfile(preset("harkonnen-brutalist-right")))).toBe(false);
  });

  it("puts the page tabs into the top bar", () => {
    const page = (id: string) => ({ id, label: id, icon: null, onOpen: () => {} });
    const shell = (floating: boolean) => <SpatialShell floating={floating} spaces={[{ id: "world", label: "World", icon: null, pages: [page("Maps"), page("Bases")] }]} activePage="Maps" status={{ label: "Ready", tone: "ok" }}
      onOpenStatus={() => {}} onOpenUpdates={() => {}} onLanguage={() => {}} languageOpen={false} onSignOut={() => {}} onHome={() => {}} brandTitle="Console" version="v1" updateAvailable={false} power={[]} launchers={null}
      links={{ discord: "", support: "", docs: "", builder: "" }} footer={null}><p>Content</p></SpatialShell>;
    const { container, rerender } = render(shell(true));
    expect(container.querySelector(".sp-topbar")?.contains(screen.getByRole("tab", { name: "Maps" }))).toBe(true);
    rerender(shell(false));
    expect(container.querySelector(".sp-topbar")?.contains(screen.getByRole("tab", { name: "Maps" }))).toBe(false);
  });
});

describe("Lively movement", () => {
  const move = (target: Element, x: number, time: number) => {
    const event = new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: 10 });
    Object.defineProperties(event, { pointerType: { value: "mouse" }, timeStamp: { value: time } });
    target.dispatchEvent(event);
  };
  function scene() {
    document.body.innerHTML = '<div class="sp-shell"><div class="sp-sky"></div><article class="sp-maps-card"></article></div>';
    return { sky: document.querySelector<HTMLElement>(".sp-sky")!, card: document.querySelector<HTMLElement>(".sp-maps-card")! };
  }

  it("moves sky and cards with the pointer and restores them when it ends", async () => {
    const { sky, card } = scene();
    const stop = startLivelyMotion();
    move(card, 10, 1000); move(card, 60, 1016);
    await waitFor(() => expect(card.style.transform).toContain("rotateY"));
    expect(sky.style.getPropertyValue("--sp-px")).not.toBe("");
    stop();
    expect(card.style.transform).toBe("");
    expect(sky.style.getPropertyValue("--sp-px")).toBe("");
  });

  it("stays still when the system asks for reduced motion", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const { sky, card } = scene();
    const stop = startLivelyMotion();
    move(card, 10, 1000); move(card, 60, 1016);
    await new Promise((done) => setTimeout(done, 40));
    expect(card.style.transform).toBe("");
    expect(sky.style.getPropertyValue("--sp-px")).toBe("");
    stop();
  });

  it("starts once although several pages read the skin", async () => {
    const add = vi.spyOn(window, "addEventListener");
    saveAndApplySkin(preset("dune-horizon-motion"));
    const Probe = () => { useSkinConfig(); return null; };
    const { unmount } = render(<><Probe /><Probe /><Probe /></>);
    await waitFor(() => expect(add.mock.calls.some(([type]) => type === "pointermove")).toBe(true));
    await new Promise((done) => setTimeout(done, 20));
    expect(add.mock.calls.filter(([type]) => type === "pointermove")).toHaveLength(1);
    unmount();
  });
});
