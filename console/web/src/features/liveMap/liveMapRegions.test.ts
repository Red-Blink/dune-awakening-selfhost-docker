import { describe, expect, it } from "vitest";
import type { LiveMapConfig } from "../../api/liveMap";
import { regionShapesFor } from "./liveMapRegions";

const config: LiveMapConfig = {
  key: "PolarCap", label: "Polar Sink", actorMap: "PolarCap_1", image: "", width: 400, height: 400,
  minX: -200, maxX: 200, minY: -200, maxY: 200, flipY: false, defaultPartitionId: 0,
  regions: [{ areaId: 1, name: "Ice Cap", label: [0, 100], points: [[-100, 0], [100, 0], [0, 150]] }]
};

describe("regionShapesFor", () => {
  it("projects outlines and labels into map pixels", () => {
    expect(regionShapesFor(config)).toEqual([{ name: "Ice Cap", points: "100,200 300,200 200,350", px: 200, py: 300 }]);
  });

  it("follows a map drawn with Y pointing up", () => {
    expect(regionShapesFor({ ...config, flipY: true })[0]).toMatchObject({ points: "100,200 300,200 200,50", py: 100 });
  });

  it("has nothing for a map without regions, and skips an outline it cannot draw", () => {
    expect(regionShapesFor({ ...config, regions: undefined })).toEqual([]);
    expect(regionShapesFor({ ...config, regions: [{ areaId: 1, name: "X", label: [0, 0], points: [[0, 0], [1, 1]] }] })).toEqual([]);
  });
});
