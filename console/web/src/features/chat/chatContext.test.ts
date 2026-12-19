import { describe, expect, it } from "vitest";
import { chatContextLines } from "./chatContext";

describe("chatContextLines", () => {
  it("renders preview messages with a region but no instance name", () => {
    expect(chatContextLines({ channel: "Map", context: "HaggaBasin.0" }))
      .toEqual(["Hagga Basin", "HaggaBasin.0"]);
  });
  it.each([
    ["Guild", "1", "Spicy Sand", ["Spicy Sand", "Guild 1"]],
    ["Guild", "1", "", ["Guild 1"]],
    ["Map", "HaggaBasin.0", "Abbir", ["Hagga Basin · Abbir", "HaggaBasin.0"]],
    ["Map", "DeepDesert.1", "PvE", ["Deep Desert · PvE", "DeepDesert.1"]],
    ["Map", "HaggaBasin.0", "", ["Hagga Basin", "HaggaBasin.0"]],
    ["Map", "Arrakeen.0", "Arrakeen_0", ["Arrakeen", "Arrakeen.0"]],
    ["Map", "Overland_S_07.0", "TheRuinsOfTsimpo_0", ["Overland_S_07 · TheRuinsOfTsimpo", "Overland_S_07.0"]],
    ["Map", "Overland.0", "Overland",["Overland", "Overland.0"]],
    ["Proximity", "", "", []]
  ])("%s %s labelled %s", (channel, context, contextName, expected) => {
    expect(chatContextLines({ channel, context, contextName })).toEqual(expected);
  });
});
