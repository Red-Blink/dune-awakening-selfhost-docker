import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LiveMapConfig } from "../../api/liveMap";
import { LiveMapHazards } from "./LiveMapHazards";
import { HAZARD_KINDS, hasLiveMapHazards, hazardShapesFor, type HazardKind } from "./liveMapHazardSet";

// Passes through; lets a test count how often the shapes are worked out.
vi.mock("./liveMapHazardSet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./liveMapHazardSet")>();
  return { ...actual, hazardShapesFor: vi.fn(actual.hazardShapesFor) };
});

const hagga = { key: "HaggaBasin", label: "Hagga Basin", actorMap: "HaggaBasin", image: "", width: 4096, height: 4096, minX: -457200, maxX: 355600, minY: -457200, maxY: 355600, flipY: false } as LiveMapConfig;

describe("hazardShapesFor", () => {
  it("has Hagga Basin's areas, and none for a map without them", () => {
    expect(hasLiveMapHazards("HaggaBasin")).toBe(true);
    expect(hasLiveMapHazards("DeepDesert")).toBe(false);
    const shapes = hazardShapesFor(hagga);
    expect(shapes.quicksand.length).toBeGreaterThan(100);
    expect(shapes.drumsand.length).toBeGreaterThan(30);
    expect(shapes["radiation-low"].length).toBeGreaterThan(0);
    expect(shapes["radiation-high"].length).toBeGreaterThan(0);
    expect(Object.values(hazardShapesFor({ ...hagga, key: "DeepDesert" })).flat()).toEqual([]);
  });

  it("places shapes in map pixels from world units", () => {
    // 812,800 uu over 4096 px: a world point maps to (v + 457200) / 198.4375.
    // The quicksand band round the edge reaches a little past the frame.
    for (const shape of Object.values(hazardShapesFor(hagga)).flat()) {
      for (const v of [shape.cx, shape.cy]) {
        expect(v).toBeGreaterThanOrEqual(-200);
        expect(v).toBeLessThanOrEqual(4296);
      }
    }
    // The first drumsand area in the game data is a circle at (154732, 14877) of 8000 uu.
    const first = hazardShapesFor(hagga).drumsand[0];
    expect(first).toEqual({ type: "circle", cx: (154732 + 457200) / 198.4375, cy: (14877 + 457200) / 198.4375, rx: 8000 / 198.4375, ry: 8000 / 198.4375 });
  });

  it("turns a box by its yaw about its own centre", () => {
    const box = Object.values(hazardShapesFor(hagga)).flat().find((shape) => shape.type === "box");
    expect(box).toBeDefined();
    if (box?.type !== "box") return;
    const mean = (i: 0 | 1) => box.points.reduce((sum, point) => sum + point[i], 0) / 4;
    expect(mean(0)).toBeCloseTo(box.cx, 9);
    expect(mean(1)).toBeCloseTo(box.cy, 9);
    // Opposite corners are equally far from the centre: a rectangle, not skewed.
    const d = (p: [number, number]) => Math.hypot(p[0] - box.cx, p[1] - box.cy);
    expect(d(box.points[0])).toBeCloseTo(d(box.points[2]), 9);
    expect(d(box.points[1])).toBeCloseTo(d(box.points[3]), 9);
  });

});

describe("LiveMapHazards", () => {
  const all = new Set<HazardKind>(HAZARD_KINDS);

  it("draws only the kinds that are switched on, with screen-constant lines", () => {
    const { container, rerender } = render(<LiveMapHazards config={hagga} zoom={2} kinds={all} />);
    const svg = container.querySelector("svg.live-map-hazards")!;
    expect(svg.getAttribute("width")).toBe("8192");
    expect([...svg.querySelectorAll("[data-kind]")].map((group) => group.getAttribute("data-kind"))).toEqual(HAZARD_KINDS);
    expect(svg.querySelector(".hazard-drumsand .edge")!.getAttribute("stroke-width")).toBe(String(6 / 2));
    // Only quicksand is striped.
    expect(svg.querySelectorAll(".stripes")).toHaveLength(1);
    rerender(<LiveMapHazards config={hagga} zoom={2} kinds={new Set<HazardKind>(["drumsand"])} />);
    expect([...container.querySelectorAll("[data-kind]")].map((group) => group.getAttribute("data-kind"))).toEqual(["drumsand"]);
  });

  it("points every mask and the stripe pattern at an element that exists", () => {
    const { container } = render(<LiveMapHazards config={hagga} zoom={1} kinds={all} />);
    const refs = [...container.querySelectorAll("[mask], [fill]")].map((el) => el.getAttribute("mask") || el.getAttribute("fill")!).filter((ref) => ref.startsWith("url("));
    expect(refs).toHaveLength(HAZARD_KINDS.length + 1);
    for (const ref of refs) {
      const id = /^url\(#(.+)\)$/.exec(ref)![1];
      expect(container.querySelector(`[id="${id}"]`)).not.toBeNull();
    }
  });

  it("keeps a non-square map's circles round", () => {
    const wide = { ...hagga, width: 8192 };
    const circle = hazardShapesFor(wide).drumsand[0];
    if (circle.type !== "circle") throw new Error("expected a circle");
    expect(circle.rx).toBeCloseTo(2 * circle.ry, 9);
  });

  it("works the shapes out again only when the map's geometry changes, not for each poll's new object", () => {
    const calls = () => vi.mocked(hazardShapesFor).mock.calls.length;
    const { rerender } = render(<LiveMapHazards config={hagga} zoom={1} kinds={all} />);
    const first = calls();
    rerender(<LiveMapHazards config={{ ...hagga }} zoom={1.5} kinds={all} />);
    expect(calls()).toBe(first);
    rerender(<LiveMapHazards config={{ ...hagga, maxX: 400000 }} zoom={1.5} kinds={all} />);
    expect(calls()).toBe(first + 1);
  });

  it("draws nothing with every kind off", () => {
    const { container } = render(<LiveMapHazards config={hagga} zoom={1} kinds={new Set()} />);
    expect(container.querySelector("svg")).toBeNull();
  });
});
